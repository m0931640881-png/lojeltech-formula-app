import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  PermissionsAndroid,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { SafeAreaView } from "react-native-safe-area-context";
import { SvgXml } from "react-native-svg";
import * as QRCode from "qrcode";
import { useLojelData } from "@/src/data/use-lojel-data";
import { readSecureSetting, writeSecureSetting } from "@/src/data/secure-settings";
import { exportBackup, importBackup } from "@/src/data/backup-file";
import { applyTransactions, buildIssueTransactions, getRecipeTitle, mapOcrDraft, normalizeWeight, returnIssueTransactions, roundUpToHalfHand, scaleAmount, toRecipe } from "@/src/domain/logic";
import { PROCESS_TYPES, ZONE_LABEL, type AppData, type Ingredient, type Permission, type RecipeDraft, type StockTransaction } from "@/src/domain/model";

type PrinterTransport = "usb" | "bluetooth" | "tcp";
type PrinterProfile = "escpos-80mm" | "tspl-label";
type PairedBluetoothDevice = { name: string; address: string };
type UsbHostDevice = { deviceId: number; vendorId: number; productId: number; name: string; hasPermission: boolean };
type LanHostStatus = { running: boolean; port: number; ips: string[]; token?: string; qrUrl?: string };

const C = { green: "#1E4D45", green2: "#2F6B60", mint: "#E7F1ED", canvas: "#F5F7F6", white: "#FFFFFF", ink: "#20312D", muted: "#6F7D79", line: "#DEE5E1", amber: "#B66B10", amberBg: "#FFF4E2", red: "#B33D36", redBg: "#FCECEA", teal: "#D6E9E3" };
const QUICK_MATERIALS = ["LJ685", "EWM85A11B", "樹脂A劑", "硬化劑B", "架橋劑"];
const QUICK_PIGMENTS = ["PA", "G666", "紅色色漿", "螢光增白劑", "消光色粉"];
const PERMISSIONS: [Permission, string][] = [["query", "查詢配方與計算手數"], ["print", "列印配方單與標籤"], ["create", "新增原料與配方"], ["editRecipe", "修改配方明細"], ["manageStock", "入庫、盤點與退料回補"], ["backup", "Excel 匯出備份與匯入"], ["admin", "打印機設定、連線與人員管理"]];

type Mode = "query" | "new" | "stock" | "admin";
type Dialog = "login" | "stock" | "ingredient" | "newtype" | null;
const today = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; };
const idFor = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const fmt = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
const formatDate = (iso: string) => iso ? iso.slice(0, 10) : "—";
const initialDraft = (typeCode = "TPU"): RecipeDraft => ({ typeCode, createdDate: today(), customer: "", fabric: "", thickness: "", width: "", color: "", incomingYards: "", yardsPerHand: "1000", basisHands: 1, ingredients: [] });

function Field({ label, value, onChangeText, placeholder, keyboardType, wide = false }: { label: string; value: string; onChangeText: (value: string) => void; placeholder?: string; keyboardType?: "default" | "numeric" | "decimal-pad"; wide?: boolean }) {
  return <View style={[styles.field, wide && styles.fieldWide]}><Text style={styles.fieldLabel}>{label}</Text><TextInput value={value} onChangeText={onChangeText} placeholder={placeholder ?? "輸入"} placeholderTextColor="#9BA6A2" keyboardType={keyboardType ?? "default"} style={styles.input} /></View>;
}

function Button({ title, onPress, tone = "outline", small = false, disabled = false }: { title: string; onPress: () => void; tone?: "primary" | "outline" | "soft" | "danger"; small?: boolean; disabled?: boolean }) {
  const backgroundColor = tone === "primary" ? C.green : tone === "soft" ? C.mint : tone === "danger" ? C.redBg : C.white;
  const color = tone === "primary" ? C.white : tone === "danger" ? C.red : C.green;
  return <Pressable disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, { backgroundColor, borderColor: tone === "primary" ? C.green : tone === "danger" ? "#F1C7C4" : C.line, paddingVertical: small ? 9 : 13, opacity: disabled ? 0.48 : pressed ? 0.82 : 1 }]}><Text style={[styles.buttonText, { color, fontSize: small ? 13 : 15 }]}>{title}</Text></Pressable>;
}

function Stat({ label, value, caption, tone = "normal" }: { label: string; value: string; caption?: string; tone?: "normal" | "warning" }) {
  return <View style={[styles.stat, tone === "warning" && { borderColor: "#F0C6C2", backgroundColor: C.redBg }]}><Text style={styles.statLabel}>{label}</Text><Text style={[styles.statValue, tone === "warning" && { color: C.red }]}>{value}</Text>{caption ? <Text style={styles.mutedSmall}>{caption}</Text> : null}</View>;
}

export default function HomeScreen() {
  const { width } = useWindowDimensions();
  const wide = width >= 1020;
  const tablet = width >= 720;
  const { data, ready, storageError, commit, replaceData } = useLojelData();
  const [mode, setMode] = useState<Mode>("query");
  const [typeCode, setTypeCode] = useState("TPU");
  const [selectedId, setSelectedId] = useState("recipe-sample-tpu-20261230");
  const [fabricSearch, setFabricSearch] = useState("");
  const [thicknessSearch, setThicknessSearch] = useState("");
  const [colorSearch, setColorSearch] = useState("");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [month, setMonth] = useState(() => new Date());
  const [calculator, setCalculator] = useState<{ recipeId: string; yards: string; standard: string; hands: number } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [pin, setPin] = useState("");
  const [admin, setAdmin] = useState(false);
  const [toast, setToast] = useState("");
  const [draft, setDraft] = useState<RecipeDraft>(initialDraft);
  const [draftName, setDraftName] = useState("");
  const [draftAmount, setDraftAmount] = useState("");
  const [draftZone, setDraftZone] = useState<"material" | "pigment">("material");
  const [editingIngredient, setEditingIngredient] = useState<Ingredient | null>(null);
  const [editingAmount, setEditingAmount] = useState("");
  const [editingUnit, setEditingUnit] = useState<"KG" | "g">("KG");
  const [stockItem, setStockItem] = useState<AppData["inventory"][number] | null>(null);
  const [stockAmount, setStockAmount] = useState("");
  const [stockAction, setStockAction] = useState<"receive" | "adjust">("receive");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<{ configured: boolean; provider?: string; model?: string } | null>(null);
  const [staffName, setStaffName] = useState("主管");
  const [staffPin, setStaffPin] = useState("");
  const [staffPermissions, setStaffPermissions] = useState<Permission[]>([...PERMISSIONS.map(([key]) => key)]);
  const [ocrKey, setOcrKey] = useState("");
  const [ocrApiUrl, setOcrApiUrl] = useState(process.env.EXPO_PUBLIC_API_BASE_URL || "");
  const [adminPinDraft, setAdminPinDraft] = useState("");
  const [customType, setCustomType] = useState("");
  const [clientLabel, setClientLabel] = useState("LOJEL 平板");
  const [printerTransport, setPrinterTransport] = useState<PrinterTransport>("bluetooth");
  const [bluetoothAddress, setBluetoothAddress] = useState("");
  const [pairedDevices, setPairedDevices] = useState<PairedBluetoothDevice[]>([]);
  const [usbDevices, setUsbDevices] = useState<UsbHostDevice[]>([]);
  const [usbDeviceId, setUsbDeviceId] = useState<number | null>(null);
  const [tcpHost, setTcpHost] = useState("");
  const [tcpPort, setTcpPort] = useState("9100");
  const [printerMessage, setPrinterMessage] = useState("");
  const [printBusy, setPrintBusy] = useState(false);
  const [hostStatus, setHostStatus] = useState<LanHostStatus | null>(null);
  const [hostMessage, setHostMessage] = useState("");
  const [hostQrSvg, setHostQrSvg] = useState("");

  useEffect(() => {
    Promise.all([readSecureSetting("lojel_ocr_api_key"), readSecureSetting("lojel_ocr_api_url")]).then(([key, url]) => { setOcrKey(key ?? ""); if (url) setOcrApiUrl(url); }).catch(() => setOcrKey(""));
  }, []);

  useEffect(() => {
    Promise.all([
      readSecureSetting("lojel_printer_transport"), readSecureSetting("lojel_printer_bluetooth_address"),
      readSecureSetting("lojel_printer_usb_device_id"), readSecureSetting("lojel_printer_tcp_host"),
      readSecureSetting("lojel_printer_tcp_port"),
    ]).then(([transport, address, deviceId, host, port]) => {
      if (transport === "usb" || transport === "bluetooth" || transport === "tcp") setPrinterTransport(transport);
      if (address) setBluetoothAddress(address);
      if (deviceId && Number.isFinite(Number(deviceId))) setUsbDeviceId(Number(deviceId));
      if (host) setTcpHost(host);
      if (port) setTcpPort(port);
    }).catch(() => setPrinterMessage("無法讀取安全保存的印表機設定。"));
  }, []);

  useEffect(() => {
    if (mode !== "admin" || Platform.OS !== "android") return;
    let alive = true;
    import("@lojeltech/lojel-hardware").then(({ LojelHardware }) => LojelHardware.getLanHostStatus()).then((status) => {
      if (!alive) return;
      setHostStatus(status);
      if (status.qrUrl) return QRCode.toString(status.qrUrl, { type: "svg", margin: 1, width: 220 }).then(setHostQrSvg);
      setHostQrSvg("");
    }).catch((error) => { if (alive) setHostMessage(error instanceof Error ? error.message : "無法讀取 LAN 主機狀態。"); });
    return () => { alive = false; };
  }, [mode]);

  useEffect(() => {
    if (mode !== "new") return;
    const base = ocrApiUrl.trim();
    if (Platform.OS !== "web" && !base) return;
    fetch(`${base}/api/lojel/ocr/status`).then((response) => response.json()).then((payload) => setOcrStatus({ ...payload, configured: Boolean(payload.configured || ocrKey) })).catch(() => setOcrStatus({ configured: Boolean(ocrKey) }));
  }, [mode, ocrKey, ocrApiUrl]);

  const allTypes = useMemo(() => [...PROCESS_TYPES, ...data.customTypes], [data.customTypes]);
  const matchedRecipes = useMemo(() => data.recipes.filter((recipe) =>
    recipe.typeCode === typeCode && (!fabricSearch || recipe.fabric.toLowerCase().includes(fabricSearch.toLowerCase())) && (!thicknessSearch || recipe.thickness.toLowerCase().includes(thicknessSearch.toLowerCase())) && (!colorSearch || recipe.color.toLowerCase().includes(colorSearch.toLowerCase())) && (!selectedDate || recipe.createdDate === selectedDate || recipe.updatedAt.slice(0, 10) === selectedDate),
  ), [data.recipes, typeCode, fabricSearch, thicknessSearch, colorSearch, selectedDate]);
  const selectedRecipe = matchedRecipes.find((recipe) => recipe.id === selectedId) ?? matchedRecipes[0] ?? null;
  const lowStockCount = data.inventory.filter((item) => item.quantity <= item.safetyStock).length;

  const calculatorIsCurrent = !!selectedRecipe && calculator?.recipeId === selectedRecipe.id;
  const yardValue = calculatorIsCurrent ? calculator.yards : String(selectedRecipe?.incomingYards ?? 0);
  const standardValue = calculatorIsCurrent ? calculator.standard : String(selectedRecipe?.yardsPerHand ?? 1000);
  const hands = calculatorIsCurrent ? calculator.hands : roundUpToHalfHand(selectedRecipe?.incomingYards ?? 0, selectedRecipe?.yardsPerHand ?? 1000);
  const writeCalculator = (yards: string, standard: string, nextHands: number) => {
    if (selectedRecipe) setCalculator({ recipeId: selectedRecipe.id, yards, standard, hands: nextHands });
  };
  const setYardValue = (value: string) => writeCalculator(value, standardValue, Number(value) >= 0 ? roundUpToHalfHand(Number(value), Number(standardValue)) : hands);
  const setStandardValue = (value: string) => writeCalculator(yardValue, value, Number(value) > 0 ? roundUpToHalfHand(Number(yardValue), Number(value)) : hands);
  const setHands = (value: number) => writeCalculator(yardValue, standardValue, value);

  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(""), 3600);
  };
  const openAdmin = () => { if (admin) setMode("admin"); else setDialog("login"); };
  const login = async () => {
    const storedPin = await readSecureSetting("lojel_admin_pin");
    if (pin === (storedPin ?? "8888")) { setAdmin(true); setPin(""); setDialog(null); setMode("admin"); notify("管理員模式已解鎖"); }
    else { setPin(""); notify("密碼不正確，請重試"); }
  };
  const requireAdmin = (permission: Permission, action: () => void) => {
    if (permission === "query" || permission === "print") { action(); return; }
    if (admin) { action(); return; }
    setMode("admin");
    setDialog("login");
  };
  const updateDraft = (key: keyof RecipeDraft, value: string | number | Ingredient[]) => setDraft((current) => ({ ...current, [key]: value }));
  const clearFilters = () => { setFabricSearch(""); setThicknessSearch(""); setColorSearch(""); setSelectedDate(null); };

  const choosePhoto = async (source: "camera" | "library") => {
    try {
      const permission = source === "camera" ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) { notify("尚未取得相機/相簿權限，可到系統設定允許後再試。"); return; }
      const result = source === "camera"
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1, allowsMultipleSelection: false });
      const asset = result.canceled ? null : result.assets[0];
      if (!asset) return;
      const factor = Math.min(1, 1280 / Math.max(asset.width || 1, asset.height || 1));
      const compressed = await ImageManipulator.manipulateAsync(asset.uri, [{ resize: { width: Math.max(1, Math.round((asset.width || 1280) * factor)), height: Math.max(1, Math.round((asset.height || 1280) * factor)) } }], { compress: 0.75, format: ImageManipulator.SaveFormat.JPEG, base64: true });
      if (!compressed.base64) { notify("圖片壓縮失敗，請改用相簿重新選取。"); return; }
      if (!ocrKey.trim() && !ocrStatus?.configured) {
        notify("請先在系統管理輸入 OCR API Key，或由伺服器管理員設定金鑰。");
        return;
      }
      setOcrBusy(true);
      const base = ocrApiUrl.trim();
      if (Platform.OS !== "web" && !base) throw new Error("請在系統設定填入可由平板連線的 HTTPS OCR API URL。");
      if (ocrKey.trim() && base && !base.startsWith("https://")) throw new Error("為保護 OCR API Key，服務網址必須使用 HTTPS。");
      const response = await fetch(`${base}/api/lojel/ocr/parse`, { method: "POST", headers: { "Content-Type": "application/json", ...(ocrKey.trim() ? { "x-lojel-ocr-api-key": ocrKey.trim() } : {}) }, body: JSON.stringify({ imageBase64: compressed.base64, mimeType: "image/jpeg" }) });
      const resultJson = await response.json();
      if (!response.ok) throw new Error(resultJson.message || "OCR 辨識失敗");
      const parsed = mapOcrDraft(resultJson.data);
      setDraft((current) => ({ ...current, ...parsed, ingredients: parsed.ingredients ?? current.ingredients }));
      if (parsed.typeCode) setTypeCode(parsed.typeCode);
      setMode("new");
      notify("辨識結果已帶入草稿，請逐欄核對後再儲存。");
    } catch (error) {
      notify(error instanceof Error ? error.message : "拍照辨識失敗，請手動建立配方。");
    } finally {
      // Drop the compressed base64 reference immediately after the network request completes.
      setOcrBusy(false);
    }
  };

  const addDraftIngredient = (name = draftName) => {
    if (!name.trim() || Number(draftAmount) <= 0) { notify("請輸入原料名稱及大於 0 的重量。"); return; }
    const item: Ingredient = { id: idFor("ingredient"), name: name.trim(), perHand: Number(draftAmount), unit: draftZone === "pigment" ? "g" : "KG", zone: draftZone };
    updateDraft("ingredients", [...draft.ingredients, item]);
    setDraftName(""); setDraftAmount("");
  };

  const saveRecipe = () => {
    if (!draft.customer.trim() || !draft.fabric.trim() || !draft.color.trim()) { notify("請至少填寫客戶、布種及顏色。"); return; }
    const recipe = toRecipe(draft);
    commit((previous) => {
      const inventory = [...previous.inventory];
      for (const item of recipe.ingredients) if (!inventory.some((stock) => stock.name.toLowerCase() === item.name.toLowerCase())) inventory.push({ name: item.name, unit: item.unit, quantity: 0, safetyStock: 0 });
      const audit = [{ id: idFor("audit"), at: new Date().toISOString(), actor: admin ? "管理員" : "現場人員", source: clientLabel, action: "新增配方", detail: getRecipeTitle(recipe) }, ...previous.audit];
      return { ...previous, inventory, recipes: [recipe, ...previous.recipes], audit };
    });
    setTypeCode(recipe.typeCode); setSelectedId(recipe.id); setDraft(initialDraft(recipe.typeCode)); setMode("query"); notify("配方已存入本機資料庫。");
  };

  const requestBluetoothPermission = async () => {
    if (Platform.OS !== "android" || Number(Platform.Version) < 31) return true;
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
    if (result !== PermissionsAndroid.RESULTS.GRANTED) throw new Error("需要 Android「附近裝置 / BLUETOOTH_CONNECT」權限；不需要位置權限。");
    return true;
  };
  const loadPairedDevices = async () => {
    if (Platform.OS !== "android") { setPrinterMessage("藍牙配對裝置清單僅支援 Android 原生平板。"); return; }
    try {
      await requestBluetoothPermission();
      const { LojelHardware } = await import("@lojeltech/lojel-hardware");
      const devices = await LojelHardware.getPairedBluetoothDevices();
      setPairedDevices(devices);
      setPrinterMessage(devices.length ? `找到 ${devices.length} 個已配對藍牙裝置。` : "Android 尚無已配對藍牙裝置；請先在系統藍牙設定配對。");
    } catch (error) { setPrinterMessage(error instanceof Error ? error.message : "讀取藍牙配對清單失敗。"); }
  };
  const loadUsbDevices = async () => {
    if (Platform.OS !== "android") { setPrinterMessage("USB Host 裝置清單僅支援 Android 原生平板。"); return; }
    try {
      const { LojelHardware } = await import("@lojeltech/lojel-hardware");
      const devices = await LojelHardware.listUsbDevices();
      setUsbDevices(devices);
      setPrinterMessage(devices.length ? `找到 ${devices.length} 個 USB Host 裝置。` : "未偵測到 USB 裝置，請檢查 OTG 與線材。");
    } catch (error) { setPrinterMessage(error instanceof Error ? error.message : "列出 USB 裝置失敗。"); }
  };
  const selectUsbDevice = async (device: UsbHostDevice) => {
    if (Platform.OS !== "android") return;
    try {
      const { LojelHardware } = await import("@lojeltech/lojel-hardware");
      const granted = device.hasPermission || await LojelHardware.requestUsbPermission(device.deviceId);
      if (!granted) { setPrinterMessage("未取得此 USB 裝置權限，請重新插拔或允許系統提示。"); return; }
      setUsbDeviceId(device.deviceId);
      setUsbDevices((current) => current.map((item) => item.deviceId === device.deviceId ? { ...item, hasPermission: true } : item));
      await writeSecureSetting("lojel_printer_usb_device_id", String(device.deviceId));
      setPrinterMessage(`已選擇並授權 USB 裝置：${device.name}`);
    } catch (error) { setPrinterMessage(error instanceof Error ? error.message : "USB 權限請求失敗。"); }
  };
  const savePrinterSettings = async () => {
    try {
      await Promise.all([
        writeSecureSetting("lojel_printer_transport", printerTransport),
        writeSecureSetting("lojel_printer_bluetooth_address", bluetoothAddress.trim()),
        writeSecureSetting("lojel_printer_usb_device_id", usbDeviceId === null ? "" : String(usbDeviceId)),
        writeSecureSetting("lojel_printer_tcp_host", tcpHost.trim()),
        writeSecureSetting("lojel_printer_tcp_port", tcpPort.trim()),
      ]);
      setPrinterMessage("印表機設定已安全保存於此裝置。配方單使用 ESC/POS 80 mm，標籤使用 TSPL。");
    } catch (error) { setPrinterMessage(error instanceof Error ? error.message : "無法安全保存印表機設定。"); }
  };
  const updateHostStatus = async (action: "status" | "start" | "stop") => {
    if (Platform.OS !== "android") { setHostMessage("LAN host 僅能在安裝原生模組的 Android 平板啟動或停止。"); return; }
    try {
      const { LojelHardware } = await import("@lojeltech/lojel-hardware");
      const status = action === "start" ? await LojelHardware.startLanHost() : action === "stop" ? await LojelHardware.stopLanHost() : await LojelHardware.getLanHostStatus();
      setHostStatus(status);
      setHostQrSvg(status.qrUrl ? await QRCode.toString(status.qrUrl, { type: "svg", margin: 1, width: 220 }) : "");
      setHostMessage(status.running ? "主機已啟動。使用下方網址與 192-bit bearer token 配對；token 僅在主機運行時有效。" : "主機目前已停止。");
    } catch (error) { setHostMessage(error instanceof Error ? error.message : "LAN host 操作失敗。"); }
  };

  const startPrint = async (kind: "recipe" | "label") => {
    if (!selectedRecipe || printBusy) return;
    const token = Platform.OS === "web" && typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("token")?.trim() : null;
    if (Platform.OS !== "android" && !token) { notify("列印需要 Android 原生平板；Web 僅能透過 Android LAN host 的授權 token 遠端送出。"); return; }
    setPrintBusy(true);
    const jobId = idFor("job");
    const now = new Date().toISOString();
    const actor = admin ? "管理員" : "現場人員";
    const profile: PrinterProfile = kind === "recipe" ? "escpos-80mm" : "tspl-label";
    const recipeTitle = getRecipeTitle(selectedRecipe);
    const lines = [
      "LOJELTECH INC.", `類型：${selectedRecipe.typeCode}`, `客戶：${selectedRecipe.customer}`, `日期：${selectedRecipe.createdDate}`,
      `布種：${selectedRecipe.fabric}`, `厚度：${selectedRecipe.thickness}`, `幅寬：${selectedRecipe.width || "—"}`,
      `顏色：${selectedRecipe.color}`, `投產：${fmt(hands)} 手`, "原料用量：",
      ...selectedRecipe.ingredients.map((item) => `${item.zone === "material" ? "原料" : "色料"} ${item.name}：${fmt(scaleAmount(item.perHand, hands))} ${item.unit}`),
    ];
    const labelFields = {
      類型: selectedRecipe.typeCode, 客戶: selectedRecipe.customer, 日期: selectedRecipe.createdDate,
      布種: selectedRecipe.fabric, 厚度: selectedRecipe.thickness, 幅寬: selectedRecipe.width || "—",
      顏色: selectedRecipe.color, 投產手數: `${fmt(hands)} 手`,
      原料用量: selectedRecipe.ingredients.map((item) => `${item.name} ${fmt(scaleAmount(item.perHand, hands))} ${item.unit}`).join(" / ") || "—",
    };
    const transactions = kind === "recipe" ? buildIssueTransactions(selectedRecipe, hands, data.inventory, actor, new Date(now), jobId) : [];
    const shortage = transactions.find((transaction) => (data.inventory.find((item) => item.name.toLowerCase() === transaction.ingredient.toLowerCase())?.quantity ?? 0) < transaction.quantity);
    if (shortage) { setPrintBusy(false); notify(`${shortage.ingredient} 庫存不足；已取消送印與扣帳，請先完成盤點/入庫。`); return; }
    const request = {
      kind, profile, text: lines.join("\n"), lines, ...(kind === "label" ? { labelFields } : {}),
      transport: printerTransport, address: bluetoothAddress.trim() || undefined, host: tcpHost.trim() || undefined,
      port: Number(tcpPort) || 9100, deviceId: usbDeviceId ?? undefined,
      recipeId: selectedRecipe.id, recipeTitle, hands,
    };
    try {
      let result: { status?: string; ok?: boolean; sentBytes?: number; note?: string };
      if (token && Platform.OS === "web") {
        const response = await fetch("/api/lojel/print-jobs", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(request) });
        result = await response.json();
        if (!response.ok) throw new Error((result as { error?: string }).error || `LAN host 列印請求失敗 (${response.status})`);
      } else {
        if (printerTransport === "bluetooth") await requestBluetoothPermission();
        if (printerTransport === "usb") {
          if (usbDeviceId === null) throw new Error("請先列出並選擇 USB 裝置、完成權限提示。");
          const device = usbDevices.find((item) => item.deviceId === usbDeviceId);
          if (!device?.hasPermission) {
            const { LojelHardware } = await import("@lojeltech/lojel-hardware");
            if (!await LojelHardware.requestUsbPermission(usbDeviceId)) throw new Error("未取得 USB 裝置權限。");
          }
        }
        const { LojelHardware } = await import("@lojeltech/lojel-hardware");
        result = await LojelHardware.submitPrintJob(request);
      }
      if (result.status !== "data-sent" || result.ok === false) throw new Error("送印結果未確認為 data-sent；未扣庫存。請檢查連線後查看失敗紀錄。");
      const job = { id: jobId, kind, recipeId: selectedRecipe.id, recipeTitle, hands, at: now, source: clientLabel, status: "data-sent" as const, stockTransactionIds: transactions.map((transaction) => transaction.id) };
      commit((previous) => ({ ...previous, inventory: applyTransactions(previous.inventory, transactions), transactions: [...transactions, ...previous.transactions], printJobs: [job, ...previous.printJobs], audit: [{ id: idFor("audit"), at: now, actor, source: clientLabel, action: kind === "recipe" ? "配方單資料送出／領料扣帳" : "標籤資料送出", detail: `${recipeTitle} · ${hands} 手 · 狀態 data-sent（非紙本確認） · ${Number(result.sentBytes ?? 0)} bytes` }, ...previous.audit] }));
      notify(`資料已送至列印傳輸介面（${Number(result.sentBytes ?? 0)} bytes）；未確認印表機出紙。${transactions.length ? "已按成功送出結果扣帳。" : ""}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "列印提交失敗。";
      const failedJob = { id: jobId, kind, recipeId: selectedRecipe.id, recipeTitle, hands, at: now, source: clientLabel, status: "failed" as const, stockTransactionIds: [] };
      commit((previous) => ({ ...previous, printJobs: [failedJob, ...previous.printJobs], audit: [{ id: idFor("audit"), at: now, actor, source: clientLabel, action: "列印提交失敗", detail: `${recipeTitle} · ${kind} · ${message}` }, ...previous.audit] }));
      notify(`列印未成功確認，已記錄失敗工作且未扣庫存：${message}`);
    } finally { setPrintBusy(false); }
  };

  const voidJob = (jobId: string) => {
    const job = data.printJobs.find((row) => row.id === jobId);
    if (!job || job.kind !== "recipe" || !job.stockTransactionIds.length) { notify("此佇列工作沒有可回補的領料紀錄。"); return; }
    const txns = data.transactions.filter((row) => job.stockTransactionIds.includes(row.id));
    if (txns.some((row) => row.voided) || data.transactions.some((row) => row.id.startsWith("void-") && job.stockTransactionIds.includes(row.id.slice(5)))) { notify("這筆列印領料已作廢回補，不可重複操作。"); return; }
    const { inventory, returns } = returnIssueTransactions(data.inventory, txns);
    commit((previous) => ({ ...previous, inventory, transactions: [...returns, ...previous.transactions.map((row) => job.stockTransactionIds.includes(row.id) ? { ...row, voided: true } : row)], audit: [{ id: idFor("audit"), at: new Date().toISOString(), actor: admin ? "管理員" : "現場人員", source: clientLabel, action: "作廢退料回補", detail: job.recipeTitle }, ...previous.audit] }));
    notify("已建立退料回補異動。");
  };

  const saveIngredientEdit = () => {
    if (!selectedRecipe || !editingIngredient || Number(editingAmount) < 0) return;
    const oldValue = editingIngredient;
    const normalized = normalizeWeight(Number(editingAmount), editingUnit, oldValue.unit);
    const updated = { ...oldValue, perHand: normalized };
    commit((previous) => ({ ...previous, recipes: previous.recipes.map((recipe) => recipe.id === selectedRecipe.id ? { ...recipe, ingredients: recipe.ingredients.map((item) => item.id === oldValue.id ? updated : item), updatedAt: new Date().toISOString() } : recipe), audit: [{ id: idFor("audit"), at: new Date().toISOString(), actor: "管理員", source: clientLabel, action: "修改配方明細", detail: `${oldValue.name}: ${oldValue.perHand} ${oldValue.unit} → ${normalized} ${oldValue.unit}` }, ...previous.audit] }));
    setEditingIngredient(null); notify("配方更新並記錄至稽核紀錄。");
  };

  const openStock = (item: AppData["inventory"][number]) => { setStockItem(item); setStockAmount(""); setStockAction("receive"); setDialog("stock"); };
  const saveStockChange = () => {
    if (!stockItem || Number(stockAmount) < 0) return;
    const amount = normalizeWeight(Number(stockAmount) || 0, stockItem.unit, stockItem.unit);
    const delta = stockAction === "receive" ? amount : amount - stockItem.quantity;
    const transaction: StockTransaction = { id: idFor("txn"), kind: stockAction, ingredient: stockItem.name, quantity: amount, unit: stockItem.unit, delta, at: new Date().toISOString(), actor: "管理員", note: stockAction === "receive" ? "進料入庫" : "盤點校正" };
    commit((previous) => ({ ...previous, inventory: applyTransactions(previous.inventory, [transaction]), transactions: [transaction, ...previous.transactions], audit: [{ id: idFor("audit"), at: transaction.at, actor: "管理員", source: clientLabel, action: stockAction === "receive" ? "進料入庫" : "盤點校正", detail: `${stockItem.name} ${amount} ${stockItem.unit}` }, ...previous.audit] }));
    setDialog(null); notify("庫存異動已保存。");
  };

  const addCustomType = () => {
    const value = customType.trim().toUpperCase();
    if (!value) return;
    commit((previous) => ({ ...previous, customTypes: [...new Set([...previous.customTypes, value])] }));
    setTypeCode(value); setCustomType(""); setDialog(null);
  };

  const saveStaff = async () => {
    if (!staffName.trim() || !staffPin.trim()) { notify("請填入帳號姓名及密碼。"); return; }
    const staff = { id: idFor("staff"), name: staffName.trim(), permissions: [...staffPermissions] };
    try {
      await writeSecureSetting(`staff_pin_${staff.id}`, staffPin.trim());
      commit((previous) => ({ ...previous, staff: [staff, ...(previous.staff ?? [])], audit: [{ id: idFor("audit"), at: new Date().toISOString(), actor: "管理員", source: clientLabel, action: "新增人員權限", detail: `${staff.name} · ${staff.permissions.join(", ")}` }, ...previous.audit] }));
      notify(`人員「${staff.name}」及 ${staff.permissions.length} 項權限已保存至本機資料庫。`);
      setStaffName(""); setStaffPin("");
    } catch {
      notify("人員 PIN 安全保存失敗，尚未建立帳號。");
    }
  };

  const saveOcrKey = async () => {
    try {
      await Promise.all([writeSecureSetting("lojel_ocr_api_key", ocrKey.trim()), writeSecureSetting("lojel_ocr_api_url", ocrApiUrl.trim())]);
      setOcrKey(ocrKey.trim());
      setOcrStatus((current) => ({ ...(current ?? {}), configured: Boolean(ocrKey.trim()) || Boolean(current?.configured) }));
      notify(ocrKey.trim() ? "OCR API URL 與金鑰已安全保存於此裝置。" : "OCR API URL 已保存，裝置金鑰已清除；伺服器端金鑰仍可能可用。");
    } catch {
      notify("無法安全保存 OCR API Key，請確認裝置儲存空間。 ");
    }
  };

  const saveAdminPin = async () => {
    if (!/^\d{4,12}$/.test(adminPinDraft)) { notify("管理員 PIN 必須是 4 至 12 位數字。"); return; }
    try {
      await writeSecureSetting("lojel_admin_pin", adminPinDraft);
      setAdminPinDraft("");
      notify("管理員 PIN 已更新並安全保存。");
    } catch { notify("管理員 PIN 安全保存失敗。"); }
  };

  const changeHands = (next: number) => setHands(Math.max(0.5, Math.round(next * 2) / 2));
  const saveExcel = async () => { try { await exportBackup(data); notify("已建立 Excel 備份檔。"); } catch { notify("匯出失敗，請稍後再試。"); } };
  const importExcel = async () => {
    try {
      const updated = await importBackup(data);
      if (!updated) return;
      replaceData(updated); notify("匯入完成，配方/庫存已依編號更新。");
    } catch (error) { notify(error instanceof Error ? error.message : "匯入失敗，請確認範本格式。"); }
  };

  const calendarDays = useMemo(() => {
    const year = month.getFullYear(); const m = month.getMonth();
    const first = new Date(year, m, 1); const offset = first.getDay();
    return Array.from({ length: 42 }, (_, i) => new Date(year, m, i - offset + 1));
  }, [month]);
  const recipeDates = new Set(data.recipes.flatMap((recipe) => [recipe.createdDate, recipe.updatedAt.slice(0, 10)]));

  if (!ready) return <SafeAreaView style={styles.loading}><ActivityIndicator size="large" color={C.green} /><Text style={styles.muted}>正在開啟本機資料庫…</Text></SafeAreaView>;

  return <SafeAreaView style={styles.safe}>
    <View style={styles.header}>
      <View style={styles.brandMark}><Text style={styles.brandGlyph}>L</Text><View style={styles.brandBar} /></View>
      <View style={{ flex: 1 }}><Text style={styles.brandTitle}>LOJELTECH INC.</Text><Text style={styles.brandSub}>羅杰科技股份有限公司 · 原料／配方／倉庫</Text></View>
      <Pressable onPress={openAdmin} style={styles.accountButton}><Text style={styles.accountName}>{admin ? "管理員已登入" : "現場人員"}</Text><Text style={styles.accountSub}>{admin ? "管理權限已解鎖" : "可直接查詢 / 列印"}　{admin ? "✓" : "⌄"}</Text></Pressable>
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.typeRow}>
      {allTypes.map((type) => <Pressable key={type} onPress={() => { setTypeCode(type); setSelectedDate(null); }} style={[styles.typeTab, typeCode === type && styles.typeTabActive]}><Text style={[styles.typeText, typeCode === type && { color: C.white }]}>{type}</Text></Pressable>)}
      <Pressable onPress={() => setDialog("newtype")} style={[styles.typeTab, styles.addType]}><Text style={[styles.typeText, { color: C.green }]}>＋ 新增</Text></Pressable>
    </ScrollView>
    <View style={[styles.modeRow, !tablet && styles.modeRowMobile]}>
      {([["query", "⌕", "查詢"], ["new", "＋", "新增原料"], ["stock", "▤", `倉庫庫存${lowStockCount ? ` · ${lowStockCount}` : ""}`]] as const).map(([key, icon, title]) => <Pressable key={key} onPress={() => key === "new" ? requireAdmin("create", () => { setDraft(initialDraft(typeCode)); setMode("new"); }) : setMode(key)} style={[styles.modeButton, mode === key && styles.modeButtonActive]}><Text style={[styles.modeIcon, mode === key && { color: C.white }]}>{icon}</Text><Text style={[styles.modeText, mode === key && { color: C.white }]}>{title}</Text></Pressable>)}
      <Pressable onPress={openAdmin} style={[styles.adminButton, mode === "admin" && styles.modeButtonActive]}><Text style={[styles.modeIcon, mode === "admin" && { color: C.white }]}>⚙</Text><Text style={[styles.modeText, mode === "admin" && { color: C.white }]}>系統管理</Text></Pressable>
    </View>

    {storageError ? <View style={styles.errorBanner}><Text style={styles.errorText}>{storageError}</Text></View> : null}
    {toast ? <Pressable onPress={() => setToast("")} style={styles.toast}><Text style={styles.toastText}>{toast}</Text></Pressable> : null}

    <ScrollView style={styles.mainScroll} contentContainerStyle={[styles.page, { maxWidth: wide ? 1520 : 1000, alignSelf: "center", width: "100%" }]} keyboardShouldPersistTaps="handled">
      {mode === "query" && <>
        <View style={styles.pageHeading}><View><Text style={styles.eyebrow}>PRODUCTION WORKBENCH / {typeCode}</Text><Text style={styles.heading}>配方查詢與投產計算</Text></View><View style={styles.headingBadge}><Text style={styles.headingBadgeText}>{Platform.OS === "web" && typeof window !== "undefined" && new URLSearchParams(window.location.search).get("token") ? "Android LAN SQLite" : "本機工作副本"}</Text></View></View>
        <View style={[styles.filters, tablet && styles.row]}>
          <Field label="布種搜尋" value={fabricSearch} onChangeText={setFabricSearch} placeholder="例如：尼龍布" />
          <Field label="厚度搜尋" value={thicknessSearch} onChangeText={setThicknessSearch} placeholder="例如：0.02" keyboardType="decimal-pad" />
          <View style={[styles.field, { flex: 1.35 }]}><Text style={styles.fieldLabel}>顏色即時搜尋</Text><View style={styles.searchBox}><TextInput value={colorSearch} onChangeText={setColorSearch} placeholder="輸入顏色關鍵字" placeholderTextColor="#9BA6A2" style={styles.searchInput} /><Pressable onPress={() => setColorSearch("")} style={styles.clearSearch}><Text style={styles.clearText}>清除</Text></Pressable></View></View>
          <Button title="重置條件" onPress={clearFilters} tone="soft" small />
        </View>
        <View style={styles.calendarCard}>
          <View style={styles.calendarHeader}><Text style={styles.sectionTitle}>配方日期</Text><View style={styles.monthControl}><Pressable onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} style={styles.monthArrow}><Text>‹</Text></Pressable><Text style={styles.monthText}>{month.getFullYear()} 年 {month.getMonth() + 1} 月</Text><Pressable onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} style={styles.monthArrow}><Text>›</Text></Pressable></View><Pressable onPress={() => setSelectedDate(null)}><Text style={styles.clearText}>清除日期</Text></Pressable></View>
          <View style={styles.weekRow}>{["日", "一", "二", "三", "四", "五", "六"].map((d) => <Text key={d} style={styles.weekDay}>{d}</Text>)}</View>
          <View style={styles.calendarGrid}>{calendarDays.map((date, i) => { const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; const activeMonth = date.getMonth() === month.getMonth(); const chosen = selectedDate === iso; return <Pressable key={`${iso}-${i}`} disabled={!activeMonth} onPress={() => setSelectedDate(chosen ? null : iso)} style={[styles.dayCell, !activeMonth && { opacity: 0.22 }, chosen && styles.daySelected]}><Text style={[styles.dayText, chosen && { color: C.white }]}>{date.getDate()}</Text>{recipeDates.has(iso) && <View style={[styles.dateDot, chosen && { backgroundColor: C.white }]} />}</Pressable>; })}</View>
        </View>
        <View style={[styles.workArea, wide && styles.workAreaWide]}>
          <View style={[styles.recipePane, wide && { width: 350 }]}>
            <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>配方清單</Text><Text style={styles.mutedSmall}>{matchedRecipes.length} 筆結果</Text></View>
            {matchedRecipes.length === 0 ? <View style={styles.empty}><Text style={styles.emptyTitle}>沒有符合的配方</Text><Text style={styles.muted}>調整搜尋條件或日期再試一次。</Text></View> : matchedRecipes.map((recipe) => <Pressable key={recipe.id} onPress={() => setSelectedId(recipe.id)} style={[styles.recipeCard, recipe.id === selectedRecipe?.id && styles.recipeCardActive]}><View style={styles.recipeCardTop}><Text style={styles.recipeType}>{recipe.typeCode}</Text><Text style={styles.recipeDate}>{formatDate(recipe.createdDate)}</Text></View><Text style={styles.recipeCustomer}>{recipe.customer} · {recipe.color}</Text><Text style={styles.recipeMeta}>{recipe.fabric} · 厚度 {recipe.thickness}{recipe.width ? ` · 幅寬 ${recipe.width}` : ""}</Text></Pressable>)}
            <View style={styles.noteCard}><Text style={styles.noteTitle}>計算規則</Text><Text style={styles.noteText}>投產手數依來布碼數 ÷ 一手標準碼數，無條件進位至 0.5 手。配方單資料成功送至傳輸介面後才建立對應領料扣帳；此回應不確認紙本出紙。</Text></View>
          </View>
          <View style={styles.detailPane}>
            {!selectedRecipe ? <View style={styles.empty}><Text style={styles.emptyTitle}>請先選擇配方</Text></View> : <>
              <View style={styles.detailHeading}><View style={{ flex: 1 }}><Text style={styles.eyebrow}>SELECTED FORMULA</Text><Text style={styles.detailTitle}>{selectedRecipe.customer}　{selectedRecipe.color}</Text><Text style={styles.detailSub}>{selectedRecipe.fabric} · {selectedRecipe.typeCode} · 厚度 {selectedRecipe.thickness}</Text></View><Text style={styles.datePill}>{formatDate(selectedRecipe.createdDate)}</Text></View>
              <View style={[styles.statsRow, !tablet && { flexWrap: "wrap" }]}><Stat label="原配方碼數" value={`${fmt(selectedRecipe.incomingYards)} Y`} /><Stat label="一手標準" value={`${fmt(selectedRecipe.yardsPerHand)} Y`} /><Stat label="本次投產" value={`${fmt(hands)} 手`} caption="0.5 手級距進位" /></View>
              <View style={[styles.calcCard, tablet && styles.row]}><View style={styles.calcField}><Text style={styles.fieldLabel}>來布碼數 (Y)</Text><TextInput value={yardValue} onChangeText={(v) => { setYardValue(v); if (Number(v) >= 0) setHands(roundUpToHalfHand(Number(v), Number(standardValue))); }} keyboardType="decimal-pad" style={styles.calcInput} /></View><Text style={styles.calcDivide}>÷</Text><View style={styles.calcField}><Text style={styles.fieldLabel}>一手標準碼數 (Y/手)</Text><TextInput value={standardValue} onChangeText={(v) => { setStandardValue(v); if (Number(v) > 0) setHands(roundUpToHalfHand(Number(yardValue), Number(v))); }} keyboardType="decimal-pad" style={styles.calcInput} /><View style={styles.quickRow}>{data.standardYards.map((yards) => <Pressable key={yards} onPress={() => { setStandardValue(String(yards)); setHands(roundUpToHalfHand(Number(yardValue), yards)); }} style={styles.quickChip}><Text style={styles.quickChipText}>{yards}</Text></Pressable>)}</View></View><Text style={styles.calcEqual}>=</Text><View style={styles.handField}><Text style={styles.fieldLabel}>投產數量 (手)</Text><View style={styles.handStepper}><Pressable onPress={() => changeHands(hands - 0.5)} style={styles.stepButton}><Text style={styles.stepText}>−0.5</Text></Pressable><TextInput value={String(hands)} onChangeText={(v) => Number(v) >= 0 && setHands(Number(v))} keyboardType="decimal-pad" style={styles.handInput} /><Pressable onPress={() => changeHands(hands + 0.5)} style={styles.stepButton}><Text style={styles.stepText}>＋0.5</Text></Pressable></View></View></View>
              <View style={styles.sampleRow}><Text style={styles.sampleText}>快速設定打樣量</Text><View style={styles.row}><Button title="0.5 手（打樣減半）" onPress={() => changeHands(0.5)} tone={hands === 0.5 ? "primary" : "soft"} small /><Button title="1 手（標準）" onPress={() => changeHands(1)} tone={hands === 1 ? "primary" : "soft"} small /></View></View>
              <View style={[styles.zones, tablet && styles.row]}>{(["material", "pigment"] as const).map((zone) => <View key={zone} style={styles.zoneCard}><View style={styles.zoneHeader}><Text style={styles.zoneTitle}>{ZONE_LABEL[zone]}</Text><Text style={styles.mutedSmall}>單位 / 投產總量</Text></View>{selectedRecipe.ingredients.filter((item) => item.zone === zone).map((item) => <View key={item.id} style={styles.ingredientRow}><View style={{ flex: 1 }}><Text style={styles.ingredientName}>{item.name}</Text><Text style={styles.ingredientSub}>單手 {fmt(item.perHand)} {item.unit}</Text></View><Text style={styles.ingredientTotal}>{fmt(scaleAmount(item.perHand, hands))} {item.unit}</Text>{admin && <Pressable onPress={() => { setEditingIngredient(item); setEditingAmount(String(item.perHand)); setEditingUnit(item.unit); }} style={styles.editLink}><Text style={styles.editText}>修改</Text></Pressable>}</View>)}{!selectedRecipe.ingredients.some((item) => item.zone === zone) && <Text style={styles.muted}>尚無明細</Text>}</View>)}</View>
              <View style={[styles.row, !tablet && { flexDirection: "column" }]}><Button title={printBusy ? "送出中…" : "送出配方單資料 · 成功後扣帳"} onPress={() => void startPrint("recipe")} tone="primary" disabled={printBusy} /><Button title={printBusy ? "送出中…" : "送出 100 × 150 標籤資料"} onPress={() => void startPrint("label")} tone="outline" disabled={printBusy} /><Button title="進入庫存總覽" onPress={() => setMode("stock")} tone="soft" /></View>
            </>}
          </View>
        </View>
      </>}

      {mode === "new" && <>
        <View style={styles.pageHeading}><View><Text style={styles.eyebrow}>RECIPE ENTRY / {draft.typeCode}</Text><Text style={styles.heading}>新增原料與配方</Text></View><Text style={styles.headingBadgeText}>{admin ? "管理員建檔" : "授權建檔"}</Text></View>
        <View style={styles.ocrBanner}><View style={styles.ocrIcon}><Text style={{ fontSize: 23 }}>▧</Text></View><View style={{ flex: 1 }}><Text style={styles.ocrTitle}>拍照辨識手寫單（自動填表）</Text><Text style={styles.ocrSub}>{ocrBusy ? "壓縮與辨識中…" : ocrStatus?.configured ? `AI OCR 已連線 · ${ocrStatus.provider} / ${ocrStatus.model}` : "需先在伺服器安全設定 AI API Key；辨識後仍須人工校對。"}</Text></View>{ocrBusy ? <ActivityIndicator color={C.green} /> : null}</View>
        <View style={[styles.row, { marginBottom: 14 }]}><Button title="▣ 拍照" onPress={() => void choosePhoto("camera")} tone="primary" disabled={ocrBusy} /><Button title="▧ 從相簿選取" onPress={() => void choosePhoto("library")} disabled={ocrBusy} /><Text style={styles.mutedSmall}>傳送前縮至長邊 1280px、JPEG 0.75；完成即釋放圖片暫存。</Text></View>
        <View style={styles.sectionCard}><Text style={styles.sectionTitle}>工單與布料規格</Text><View style={[styles.formGrid, tablet && styles.row]}>
          <Field label="客戶名稱" value={draft.customer} onChangeText={(v) => updateDraft("customer", v)} placeholder="例如：曜良" />
          <Field label="日期（西元）" value={draft.createdDate} onChangeText={(v) => updateDraft("createdDate", v)} placeholder="YYYY-MM-DD" />
          <Field label="布種" value={draft.fabric} onChangeText={(v) => updateDraft("fabric", v)} placeholder="例如：尼龍布" />
          <Field label="厚度" value={draft.thickness} onChangeText={(v) => updateDraft("thickness", v)} placeholder="例如：0.02" keyboardType="decimal-pad" />
          <Field label="幅寬" value={draft.width} onChangeText={(v) => updateDraft("width", v)} placeholder="輸入幅寬" />
          <Field label="顏色" value={draft.color} onChangeText={(v) => updateDraft("color", v)} placeholder="例如：透明(尚)" />
          <Field label="來布碼數 (Y)" value={draft.incomingYards} onChangeText={(v) => updateDraft("incomingYards", v)} keyboardType="decimal-pad" />
          <Field label="一手標準碼數" value={draft.yardsPerHand} onChangeText={(v) => updateDraft("yardsPerHand", v)} keyboardType="decimal-pad" />
        </View><View style={styles.row}>{allTypes.map((type) => <Pressable key={type} onPress={() => updateDraft("typeCode", type)} style={[styles.quickChip, draft.typeCode === type && styles.quickChipActive]}><Text style={[styles.quickChipText, draft.typeCode === type && { color: C.white }]}>{type}</Text></Pressable>)}</View></View>
        <View style={styles.sectionCard}><View style={styles.sectionHeader}><View><Text style={styles.sectionTitle}>配方明細輸入</Text><Text style={styles.mutedSmall}>樣品 0.5 手輸入量會自動換算為一手標準量。</Text></View><View style={styles.row}><Pressable onPress={() => updateDraft("basisHands", 1)} style={[styles.quickChip, draft.basisHands === 1 && styles.quickChipActive]}><Text style={[styles.quickChipText, draft.basisHands === 1 && { color: C.white }]}>基準 1 手</Text></Pressable><Pressable onPress={() => updateDraft("basisHands", 0.5)} style={[styles.quickChip, draft.basisHands === 0.5 && styles.quickChipActive]}><Text style={[styles.quickChipText, draft.basisHands === 0.5 && { color: C.white }]}>樣品 0.5 手</Text></Pressable></View></View>
          <View style={[styles.row, !tablet && { flexDirection: "column" }]}><View style={{ flex: 1 }}><Text style={styles.fieldLabel}>區塊一原物料</Text><View style={styles.wrapRow}>{QUICK_MATERIALS.map((name) => <Pressable key={name} onPress={() => { setDraftZone("material"); setDraftName(name); }} style={styles.quickChip}><Text style={styles.quickChipText}>{name}</Text></Pressable>)}</View></View><View style={{ flex: 1 }}><Text style={styles.fieldLabel}>區塊二色料</Text><View style={styles.wrapRow}>{QUICK_PIGMENTS.map((name) => <Pressable key={name} onPress={() => { setDraftZone("pigment"); setDraftName(name); }} style={styles.quickChip}><Text style={styles.quickChipText}>{name}</Text></Pressable>)}</View></View></View>
          <View style={[styles.row, { marginTop: 13 }]}><Field label="品名 / 代號" value={draftName} onChangeText={setDraftName} placeholder="選快捷項目或自行輸入" /><Field label={`重量 (${draftZone === "material" ? "KG" : "g"})`} value={draftAmount} onChangeText={setDraftAmount} placeholder="0.00" keyboardType="decimal-pad" /><Button title="加入明細" onPress={() => addDraftIngredient()} tone="primary" small /></View>
          {draft.ingredients.map((item) => <View key={item.id} style={styles.draftLine}><Text style={styles.ingredientName}>{item.name}</Text><Text style={styles.mutedSmall}>{item.zone === "material" ? "原物料" : "色料"} · {fmt(item.perHand)} {item.unit} / {draft.basisHands} 手</Text><Pressable onPress={() => updateDraft("ingredients", draft.ingredients.filter((row) => row.id !== item.id))}><Text style={styles.deleteText}>移除</Text></Pressable></View>)}
        </View>
        <View style={styles.row}><Button title="儲存配方" onPress={saveRecipe} tone="primary" /><Button title="取消" onPress={() => setMode("query")} /></View>
      </>}

      {mode === "stock" && <>
        <View style={styles.pageHeading}><View><Text style={styles.eyebrow}>WAREHOUSE / LIVE STOCK</Text><Text style={styles.heading}>倉庫庫存總覽</Text></View><View style={styles.headingBadge}><Text style={styles.headingBadgeText}>本機即時資料</Text></View></View>
        <View style={[styles.statsRow, !tablet && { flexWrap: "wrap" }]}><Stat label="原料 / 色料品項" value={`${data.inventory.length}`} /><Stat label="安全庫存警示" value={`${lowStockCount}`} tone={lowStockCount > 0 ? "warning" : "normal"} /><Stat label="異動紀錄" value={`${data.transactions.length}`} /><Stat label="配方數" value={`${data.recipes.length}`} /></View>
        {!admin && <View style={styles.warnBanner}><Text style={styles.warnText}>入庫及盤點調整需管理員解鎖。點「系統管理」使用初始管理員密碼 8888。</Text></View>}
        <View style={styles.sectionCard}><View style={styles.sectionHeader}><Text style={styles.sectionTitle}>原料庫存清單</Text><Text style={styles.mutedSmall}>點選品項可入庫或盤點</Text></View>{data.inventory.map((item) => { const low = item.quantity <= item.safetyStock; return <Pressable key={item.name} onPress={() => requireAdmin("manageStock", () => openStock(item))} style={styles.stockRow}><View style={{ flex: 1.3 }}><Text style={styles.ingredientName}>{item.name}</Text><Text style={styles.mutedSmall}>安全庫存 {fmt(item.safetyStock)} {item.unit}</Text></View><Text style={[styles.stockQuantity, low && { color: C.red }]}>{fmt(item.quantity)} {item.unit}</Text><View style={[styles.stockBadge, low ? styles.stockBadgeLow : styles.stockBadgeOk]}><Text style={{ color: low ? C.red : C.green, fontWeight: "700" }}>{low ? "低庫存" : "正常"}</Text></View><Text style={styles.editText}>入庫 / 盤點</Text></Pressable>; })}</View>
        <View style={styles.sectionCard}><Text style={styles.sectionTitle}>倉庫進出異動</Text>{data.transactions.slice(0, 12).map((transaction) => <View key={transaction.id} style={styles.logRow}><Text style={styles.logTime}>{transaction.at.slice(0, 16).replace("T", " ")}</Text><Text style={styles.ingredientName}>{transaction.ingredient}</Text><Text style={[styles.logDelta, transaction.delta < 0 ? { color: C.red } : { color: C.green }]}>{transaction.delta > 0 ? "+" : ""}{fmt(transaction.delta)} {transaction.unit}</Text><Text style={styles.mutedSmall}>{transaction.note}</Text></View>)}{data.transactions.length === 0 && <Text style={styles.muted}>列印配方單後會自動產生領料扣帳。</Text>}</View>
      </>}

      {mode === "admin" && <>
        <View style={styles.pageHeading}><View><Text style={styles.eyebrow}>SYSTEM CONTROL / ACCESS</Text><Text style={styles.heading}>系統管理與稽核</Text></View><View style={styles.headingBadge}><Text style={styles.headingBadgeText}>{admin ? "已解鎖 · 管理員" : "未登入"}</Text></View></View>
        {!admin && <View style={styles.warnBanner}><Text style={styles.warnText}>管理功能需登入。初始最高管理員密碼：8888。</Text><Button title="管理員登入" onPress={() => setDialog("login")} tone="primary" small /></View>}
        <View style={[styles.workArea, tablet && styles.workAreaWide]}>
          <View style={[styles.sectionCard, { flex: 1 }]}><Text style={styles.sectionTitle}>權限與人員</Text><Text style={styles.muted}>人員權限寫入 SQLite；專屬 PIN 以裝置安全儲存保護。</Text><Field label="人員姓名" value={staffName} onChangeText={setStaffName} placeholder="新增人員" /><Text style={styles.fieldLabel}>專屬 PIN</Text><TextInput secureTextEntry value={staffPin} onChangeText={setStaffPin} placeholder="請設定 PIN" keyboardType="number-pad" style={styles.input} /><View style={styles.permissionList}>{PERMISSIONS.map(([key, title]) => <Pressable key={key} onPress={() => setStaffPermissions((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key])} style={styles.permissionRow}><View style={[styles.checkbox, staffPermissions.includes(key) && styles.checkboxActive]}><Text style={styles.checkboxText}>{staffPermissions.includes(key) ? "✓" : ""}</Text></View><Text style={styles.permissionText}>{title}</Text></Pressable>)}</View><Button title="建立人員帳號" onPress={() => requireAdmin("admin", () => void saveStaff())} tone="primary" />{data.staff.map((person) => <View key={person.id} style={styles.settingRow}><Text style={styles.ingredientName}>{person.name}</Text><Text style={styles.mutedSmall}>{person.permissions.length} 項權限 · {person.permissions.join("、")}</Text></View>)}<Text style={styles.fieldLabel}>管理員新 PIN（4–12 位數字）</Text><TextInput secureTextEntry value={adminPinDraft} onChangeText={setAdminPinDraft} keyboardType="number-pad" placeholder="首次使用預設 8888" style={styles.input} /><Button title="更新管理員 PIN" onPress={() => requireAdmin("admin", () => void saveAdminPin())} /></View>
          <View style={[styles.sectionCard, { flex: 1 }]}>
            <Text style={styles.sectionTitle}>印表機連線設定</Text>
            <Text style={styles.muted}>配方單自動使用 ESC/POS 80 mm；100 × 150 mm 標籤自動使用 TSPL。Android 設定使用 SecureStore；Web client 的輸出設定存於瀏覽器 localStorage，且只透過 LAN token 轉送給 Android host。</Text>
            <Text style={styles.fieldLabel}>傳輸方式</Text>
            <View style={styles.wrapRow}>{([ ["usb", "USB Host"], ["bluetooth", "Bluetooth Classic SPP"], ["tcp", "TCP/IP"] ] as const).map(([key, title]) => <Button key={key} title={title} onPress={() => setPrinterTransport(key)} tone={printerTransport === key ? "primary" : "outline"} small />)}</View>
            {printerTransport === "bluetooth" && <>
              <Field label="已配對印表機 MAC 位址（可手動編輯）" value={bluetoothAddress} onChangeText={setBluetoothAddress} placeholder="例如 00:11:22:AA:BB:CC" />
              <Button title="要求權限並載入已配對裝置" onPress={() => void loadPairedDevices()} />
              {pairedDevices.map((device) => <Pressable key={device.address} onPress={() => setBluetoothAddress(device.address)} style={styles.settingRow}><Text style={styles.ingredientName}>{device.name || "Bluetooth 裝置"}</Text><Text style={styles.mutedSmall}>{device.address} · 點選使用</Text></Pressable>)}
              <Text style={styles.mutedSmall}>Android 12+ 將在讀取清單／送印前請求 BLUETOOTH_CONNECT（附近裝置）；不請求位置權限。</Text>
            </>}
            {printerTransport === "usb" && <>
              <Button title="列出 USB Host 裝置" onPress={() => void loadUsbDevices()} />
              {Platform.OS === "web" ? <><Field label="Android host USB Device ID" value={usbDeviceId === null ? "" : String(usbDeviceId)} onChangeText={(value) => setUsbDeviceId(value.trim() && Number.isFinite(Number(value)) ? Number(value) : null)} placeholder="先在 Android host 查看裝置 ID" keyboardType="numeric" /><Text style={styles.mutedSmall}>Web 無法列舉主機 USB 裝置；請先在 Android host 的 USB 清單取得 Device ID。</Text></> : null}
              {usbDevices.map((device) => <Pressable key={device.deviceId} onPress={() => void selectUsbDevice(device)} style={[styles.settingRow, usbDeviceId === device.deviceId && { backgroundColor: C.mint }]}><Text style={styles.ingredientName}>{device.name} {usbDeviceId === device.deviceId ? "✓" : ""}</Text><Text style={styles.mutedSmall}>Device {device.deviceId} · VID {device.vendorId} / PID {device.productId} · {device.hasPermission ? "已授權" : "點選請求權限"}</Text></Pressable>)}
            </>}
            {printerTransport === "tcp" && <View style={styles.row}><Field label="印表機 IPv4 位址" value={tcpHost} onChangeText={setTcpHost} placeholder="192.168.1.100" /><Field label="TCP 埠號" value={tcpPort} onChangeText={setTcpPort} placeholder="9100" keyboardType="numeric" /></View>}
            <Button title="安全保存印表機設定" onPress={() => void savePrinterSettings()} tone="primary" />
            {printerMessage ? <Text style={styles.mutedSmall}>{printerMessage}</Text> : null}
            {Platform.OS === "web" ? <View style={styles.warnBanner}><Text style={styles.warnText}>此瀏覽器不支援本機 USB／Bluetooth／TCP 列印模組。無 LAN token 時，送印要求 Android host 平板；Web 不會假稱可本機列印。</Text></View> : null}
            <Field label="來源裝置標籤（稽核紀錄）" value={clientLabel} onChangeText={setClientLabel} placeholder="例如：染整線平板" />
          </View>
          <View style={[styles.sectionCard, { flex: 1 }]}>
            <Text style={styles.sectionTitle}>Android 區網主機</Text>
            {Platform.OS === "android" ? <>
              <Text style={styles.muted}>啟動後，授權瀏覽器用戶端可由同一 Wi-Fi 連線讀寫此平板 SQLite，並提交列印工作。主機不會自動啟動。</Text>
              <View style={styles.wrapRow}><Button title="重新查詢狀態" onPress={() => void updateHostStatus("status")} /><Button title="啟動 LAN host" onPress={() => void updateHostStatus("start")} tone="primary" /><Button title="停止 LAN host" onPress={() => void updateHostStatus("stop")} tone="danger" /></View>
              <Text style={styles.ingredientName}>狀態：{hostStatus?.running ? "運行中" : hostStatus ? "已停止" : "讀取中／尚未可用"} · Port {hostStatus?.port ?? 8787}</Text>
              {hostStatus?.ips.map((ip) => <Text key={ip} style={styles.mutedSmall}>http://{ip}:{hostStatus.port}/</Text>)}
              {hostStatus?.token ? <Text selectable style={styles.mutedSmall}>Bearer token（僅主機運行期間有效）：{hostStatus.token}</Text> : null}
              {hostStatus?.qrUrl ? <Text selectable style={styles.mutedSmall}>授權用戶端網址：{hostStatus.qrUrl}</Text> : null}
              {hostQrSvg ? <View style={{ alignItems: "flex-start", paddingVertical: 4 }}><SvgXml xml={hostQrSvg} width={220} height={220} /></View> : null}
            </> : <>
              <Text style={styles.muted}>LAN host 只能由 Android 平板啟動／停止。此 Web client 不會開啟伺服器，也不會在瀏覽器本機接管資料。</Text>
              {typeof window !== "undefined" && new URLSearchParams(window.location.search).get("token") ? <>
                <Text style={styles.ingredientName}>Web client 已帶入 LAN 配對 token</Text>
                <Text selectable style={styles.mutedSmall}>主機來源：{window.location.origin}</Text>
                <Text selectable style={styles.mutedSmall}>Bearer token：{new URLSearchParams(window.location.search).get("token")}</Text>
                <Text style={styles.mutedSmall}>資料讀寫經 /api/lojel/data 連回 Android host；列印經 /api/lojel/print-jobs。Token 是敏感憑證，請勿轉傳。</Text>
              </> : <Text style={styles.mutedSmall}>目前 URL 未包含 token；請使用 Android 主機提供的授權網址開啟。</Text>}
            </>}
            {hostMessage ? <Text style={styles.mutedSmall}>{hostMessage}</Text> : null}
          </View>
        </View>
        <View style={[styles.workArea, tablet && styles.workAreaWide]}>
          <View style={[styles.sectionCard, { flex: 1 }]}><Text style={styles.sectionTitle}>OCR 與安全設定</Text><Text style={styles.muted}>此裝置金鑰僅經 HTTPS OCR 請求 header 傳送，不寫入 SQLite；Android 存於 SecureStore，Web 存於此瀏覽器 localStorage。支援伺服器設定 Gemini 或 OpenAI 相容 provider。</Text><Text style={styles.fieldLabel}>HTTPS OCR API URL（例如 https://ocr.example.com）</Text><TextInput value={ocrApiUrl} onChangeText={setOcrApiUrl} placeholder="HTTPS 服務網址" placeholderTextColor="#9BA6A2" autoCapitalize="none" autoCorrect={false} keyboardType="url" style={styles.input} /><Text style={styles.fieldLabel}>LOJEL_OCR_API_KEY</Text><TextInput value={ocrKey} onChangeText={setOcrKey} placeholder="輸入 OCR API Key" placeholderTextColor="#9BA6A2" secureTextEntry autoCapitalize="none" autoCorrect={false} style={styles.input} /><Button title="安全儲存 OCR 設定" onPress={() => void saveOcrKey()} tone="primary" /><Text style={styles.mutedSmall}>伺服器狀態：{ocrStatus?.configured ? `可用 · ${ocrStatus.provider ?? "依伺服器設定"} / ${ocrStatus.model ?? "模型由伺服器設定"}` : "尚未配置或不可連線。獨立 APK 必須填入可連線的 HTTPS OCR API URL。"}</Text><View style={styles.noteCard}><Text style={styles.noteTitle}>OCR 草稿流程</Text><Text style={styles.noteText}>民國日期會正規化為西元；加工類型、工單規格與兩區明細會映射進草稿。辨識結果需人工確認後儲存。</Text></View></View>
          <View style={[styles.sectionCard, { flex: 1 }]}><Text style={styles.sectionTitle}>Excel 雙向備份</Text><Text style={styles.muted}>4 個工作表：配方與明細、標準碼數、修改/列印稽核、庫存與進出明細。</Text><Button title="匯出完整備份 .xlsx" onPress={() => void saveExcel()} tone="primary" /><Button title="選取 Excel / CSV 匯入" onPress={() => void importExcel()} /></View>
        </View>
        <View style={styles.sectionCard}><View style={styles.sectionHeader}><Text style={styles.sectionTitle}>列印工作與送印稽核</Text><Text style={styles.mutedSmall}>{data.printJobs.length} 筆</Text></View><Text style={styles.mutedSmall}>「資料已送出」僅表示資料交給傳輸介面，不代表印表機確認或紙本已出紙。</Text>{data.printJobs.slice(0, 12).map((job) => <View key={job.id} style={styles.jobRow}><View style={{ flex: 1 }}><Text style={styles.ingredientName}>{job.kind === "recipe" ? "配方單" : "標籤"} · {job.recipeTitle}</Text><Text style={styles.mutedSmall}>{job.at.slice(0, 16).replace("T", " ")} · {job.source} · {job.hands} 手 · {job.status === "preview-queued" ? "舊預覽佇列（未送印）" : job.status === "data-sent" ? "資料已送出（非紙本確認）" : job.status === "printed" ? "舊狀態記錄（未確認紙本）" : "失敗"}</Text></View>{job.kind === "recipe" && job.stockTransactionIds.length > 0 && <Button title="作廢退料回補" onPress={() => voidJob(job.id)} tone="danger" small disabled={!admin} />}</View>)}{data.printJobs.length === 0 && <Text style={styles.muted}>目前尚無列印工作。</Text>}</View>
        <View style={styles.sectionCard}><Text style={styles.sectionTitle}>最近稽核紀錄</Text>{data.audit.slice(0, 10).map((entry) => <View key={entry.id} style={styles.logRow}><Text style={styles.logTime}>{entry.at.slice(0, 16).replace("T", " ")}</Text><Text style={styles.ingredientName}>{entry.action}</Text><Text style={styles.mutedSmall}>{entry.actor} · {entry.source} · {entry.detail}</Text></View>)}</View>
      </>}
      <Text style={styles.footer}>LOJELTECH INC. · Android 原生列印與 LAN host 須使用包含 LOJEL module 的 custom build；data-sent 不代表紙本已確認。</Text>
    </ScrollView>

    <Modal visible={dialog === "login"} transparent animationType="fade" onRequestClose={() => setDialog(null)}><View style={styles.modalShade}><KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.modalCard}><Text style={styles.modalTitle}>管理員登入</Text><Text style={styles.muted}>輸入管理員密碼以解鎖管理操作。</Text><TextInput autoFocus value={pin} onChangeText={setPin} secureTextEntry keyboardType="number-pad" placeholder="管理員密碼" style={styles.input} /><View style={styles.row}><Button title="解鎖" onPress={login} tone="primary" /><Button title="取消" onPress={() => setDialog(null)} /></View></KeyboardAvoidingView></View></Modal>

    <Modal visible={dialog === "stock"} transparent animationType="fade" onRequestClose={() => setDialog(null)}><View style={styles.modalShade}><View style={styles.modalCard}><Text style={styles.modalTitle}>{stockItem?.name} 庫存調整</Text><Text style={styles.muted}>目前 {fmt(stockItem?.quantity ?? 0)} {stockItem?.unit}</Text><View style={styles.row}><Button title="進料入庫（累加）" onPress={() => setStockAction("receive")} tone={stockAction === "receive" ? "primary" : "outline"} small /><Button title="盤點校正（覆寫）" onPress={() => setStockAction("adjust")} tone={stockAction === "adjust" ? "primary" : "outline"} small /></View><Field label={`數量 (${stockItem?.unit ?? "KG"})`} value={stockAmount} onChangeText={setStockAmount} placeholder="0.00" keyboardType="decimal-pad" /><View style={styles.row}><Button title="確認保存" onPress={saveStockChange} tone="primary" /><Button title="取消" onPress={() => setDialog(null)} /></View></View></View></Modal>

    <Modal visible={!!editingIngredient} transparent animationType="fade" onRequestClose={() => setEditingIngredient(null)}><View style={styles.modalShade}><View style={styles.modalCard}><Text style={styles.modalTitle}>修改 {editingIngredient?.name}</Text><Text style={styles.muted}>目前每手 {editingIngredient?.perHand} {editingIngredient?.unit}</Text><TextInput value={editingAmount} onChangeText={setEditingAmount} keyboardType="decimal-pad" style={styles.keypadInput} /><View style={styles.wrapRow}>{["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"].map((digit) => <Pressable key={digit} onPress={() => setEditingAmount((value) => digit === "⌫" ? value.slice(0, -1) : `${value}${digit}`)} style={styles.keypadButton}><Text style={styles.keypadDigit}>{digit}</Text></Pressable>)}</View><View style={styles.row}><Button title="KG" onPress={() => setEditingUnit("KG")} tone={editingUnit === "KG" ? "primary" : "outline"} /><Button title="g" onPress={() => setEditingUnit("g")} tone={editingUnit === "g" ? "primary" : "outline"} /></View><View style={styles.row}><Button title="確認修改" onPress={saveIngredientEdit} tone="primary" /><Button title="取消" onPress={() => setEditingIngredient(null)} /></View></View></View></Modal>

    <Modal visible={dialog === "newtype"} transparent animationType="fade" onRequestClose={() => setDialog(null)}><View style={styles.modalShade}><View style={styles.modalCard}><Text style={styles.modalTitle}>新增加工類型</Text><Field label="類型代碼" value={customType} onChangeText={setCustomType} placeholder="例如：EVA" /><View style={styles.row}><Button title="新增" onPress={() => requireAdmin("admin", addCustomType)} tone="primary" /><Button title="取消" onPress={() => setDialog(null)} /></View></View></View></Modal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.canvas }, loading: { flex: 1, justifyContent: "center", alignItems: "center", gap: 12, backgroundColor: C.canvas },
  header: { minHeight: 78, backgroundColor: C.green, paddingHorizontal: 22, paddingVertical: 13, flexDirection: "row", alignItems: "center", gap: 13 }, brandMark: { width: 44, height: 44, borderWidth: 2, borderColor: "#B9D1C9", borderRadius: 11, alignItems: "center", justifyContent: "center", flexDirection: "row" }, brandGlyph: { color: C.white, fontSize: 26, fontWeight: "900", marginTop: -2 }, brandBar: { width: 3, height: 21, backgroundColor: "#B9D1C9", marginLeft: 2, borderRadius: 2 }, brandTitle: { color: C.white, fontSize: 16, fontWeight: "900", letterSpacing: 1.3 }, brandSub: { color: "#D3E2DD", fontSize: 12, marginTop: 3 }, accountButton: { borderLeftColor: "#52776F", borderLeftWidth: 1, paddingLeft: 17, paddingVertical: 6 }, accountName: { color: C.white, fontWeight: "800", fontSize: 13, textAlign: "right" }, accountSub: { color: "#D3E2DD", fontSize: 11, marginTop: 3 },
  typeRow: { paddingHorizontal: 18, paddingVertical: 12, gap: 9, backgroundColor: C.white, borderBottomWidth: 1, borderColor: C.line }, typeTab: { borderWidth: 1, borderColor: C.line, backgroundColor: C.white, paddingVertical: 10, paddingHorizontal: 19, borderRadius: 9 }, typeTabActive: { backgroundColor: C.green, borderColor: C.green }, typeText: { color: C.ink, fontSize: 14, fontWeight: "800" }, addType: { borderStyle: "dashed", borderColor: C.green },
  modeRow: { flexDirection: "row", paddingHorizontal: 18, paddingVertical: 10, gap: 9, backgroundColor: C.white, borderBottomWidth: 1, borderColor: C.line }, modeRowMobile: { flexWrap: "wrap" }, modeButton: { flex: 1, minWidth: 105, minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: C.line, backgroundColor: C.white, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 7 }, modeButtonActive: { backgroundColor: C.green, borderColor: C.green }, modeIcon: { fontSize: 17, color: C.green, fontWeight: "800" }, modeText: { fontWeight: "800", color: C.ink, fontSize: 14 }, adminButton: { minWidth: 125, minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: C.line, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 },
  mainScroll: { flex: 1 }, page: { padding: 18, paddingBottom: 38, gap: 15 }, pageHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }, eyebrow: { color: C.green2, fontWeight: "800", fontSize: 10, letterSpacing: 1.5 }, heading: { fontSize: 26, lineHeight: 34, color: C.ink, fontWeight: "900", marginTop: 3 }, headingBadge: { backgroundColor: C.mint, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 8 }, headingBadgeText: { color: C.green, fontWeight: "800", fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 }, wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: 7 }, field: { flex: 1, minWidth: 130, marginBottom: 2 }, fieldWide: { flex: 1.5 }, fieldLabel: { fontSize: 12, color: C.muted, fontWeight: "700", marginBottom: 6 }, input: { minHeight: 44, backgroundColor: C.white, borderColor: C.line, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, color: C.ink, fontSize: 15 }, button: { borderRadius: 9, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, minHeight: 42, alignItems: "center", justifyContent: "center" }, buttonText: { fontWeight: "800", textAlign: "center" }, filters: { alignItems: "flex-end", backgroundColor: C.white, borderColor: C.line, borderWidth: 1, padding: 12, borderRadius: 13 }, searchBox: { flexDirection: "row", alignItems: "center", backgroundColor: C.white, borderColor: C.line, borderWidth: 1, borderRadius: 9, minHeight: 44 }, searchInput: { flex: 1, paddingHorizontal: 12, color: C.ink, minHeight: 42 }, clearSearch: { padding: 10 }, clearText: { color: C.green, fontWeight: "800", fontSize: 12 },
  calendarCard: { backgroundColor: C.white, borderRadius: 13, borderWidth: 1, borderColor: C.line, padding: 13 }, calendarHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 9 }, sectionTitle: { color: C.ink, fontSize: 16, fontWeight: "900" }, monthControl: { flexDirection: "row", alignItems: "center", gap: 10 }, monthArrow: { width: 32, height: 30, borderRadius: 7, borderWidth: 1, borderColor: C.line, alignItems: "center", justifyContent: "center" }, monthText: { color: C.ink, fontSize: 13, fontWeight: "800" }, weekRow: { flexDirection: "row", justifyContent: "space-around", paddingBottom: 4 }, weekDay: { flex: 1, textAlign: "center", color: C.muted, fontSize: 11, fontWeight: "700" }, calendarGrid: { flexDirection: "row", flexWrap: "wrap" }, dayCell: { width: `${100 / 7}%`, height: 29, alignItems: "center", justifyContent: "center", borderRadius: 8 }, daySelected: { backgroundColor: C.green }, dayText: { color: C.ink, fontSize: 12 }, dateDot: { position: "absolute", width: 4, height: 4, backgroundColor: C.green2, borderRadius: 3, bottom: 1 },
  workArea: { gap: 14 }, workAreaWide: { flexDirection: "row", alignItems: "flex-start" }, recipePane: { gap: 9 }, detailPane: { flex: 1, gap: 13, backgroundColor: C.white, borderColor: C.line, borderWidth: 1, borderRadius: 14, padding: 15 }, sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 }, muted: { color: C.muted, fontSize: 13, lineHeight: 20 }, mutedSmall: { color: C.muted, fontSize: 11, lineHeight: 16 }, recipeCard: { backgroundColor: C.white, borderColor: C.line, borderWidth: 1, borderRadius: 12, padding: 13 }, recipeCardActive: { borderColor: C.green, borderWidth: 2, backgroundColor: "#F6FAF8" }, recipeCardTop: { flexDirection: "row", justifyContent: "space-between" }, recipeType: { color: C.green, fontWeight: "900", fontSize: 12 }, recipeDate: { color: C.muted, fontSize: 11 }, recipeCustomer: { color: C.ink, fontSize: 16, fontWeight: "900", marginTop: 6 }, recipeMeta: { color: C.muted, fontSize: 12, marginTop: 4 }, noteCard: { backgroundColor: "#F2F7F4", borderColor: "#D8E8E0", borderWidth: 1, borderRadius: 11, padding: 13 }, noteTitle: { color: C.green, fontWeight: "900", fontSize: 13, marginBottom: 4 }, noteText: { color: C.muted, fontSize: 12, lineHeight: 18 }, empty: { backgroundColor: C.white, borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 22, alignItems: "center", gap: 5 }, emptyTitle: { color: C.ink, fontWeight: "800", fontSize: 15 }, detailHeading: { flexDirection: "row", alignItems: "center", gap: 8 }, detailTitle: { color: C.ink, fontSize: 21, fontWeight: "900", marginTop: 3 }, detailSub: { color: C.muted, fontSize: 13, marginTop: 3 }, datePill: { backgroundColor: C.mint, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, color: C.green, fontSize: 12, fontWeight: "800" }, statsRow: { flexDirection: "row", gap: 9 }, stat: { flex: 1, minWidth: 100, backgroundColor: C.canvas, borderWidth: 1, borderColor: C.line, borderRadius: 11, padding: 11 }, statLabel: { color: C.muted, fontSize: 11, fontWeight: "700" }, statValue: { color: C.ink, fontSize: 20, fontWeight: "900", marginTop: 3 },
  calcCard: { backgroundColor: "#F7F9F8", borderColor: C.line, borderWidth: 1, borderRadius: 11, padding: 12, alignItems: "center" }, calcField: { flex: 1 }, calcInput: { height: 42, backgroundColor: C.white, borderColor: C.line, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, fontSize: 17, fontWeight: "800", color: C.ink }, calcDivide: { fontSize: 22, color: C.muted, paddingHorizontal: 5, marginTop: 14 }, calcEqual: { fontSize: 22, color: C.muted, paddingHorizontal: 5, marginTop: 14 }, quickRow: { flexDirection: "row", gap: 5, marginTop: 6 }, quickChip: { borderColor: C.line, backgroundColor: C.white, borderWidth: 1, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 7 }, quickChipActive: { backgroundColor: C.green, borderColor: C.green }, quickChipText: { color: C.green, fontSize: 11, fontWeight: "800" }, handField: { flex: 1.25 }, handStepper: { flexDirection: "row", alignItems: "center", gap: 4 }, stepButton: { paddingHorizontal: 8, paddingVertical: 10, backgroundColor: C.mint, borderRadius: 7 }, stepText: { color: C.green, fontWeight: "900", fontSize: 12 }, handInput: { flex: 1, minWidth: 44, textAlign: "center", backgroundColor: C.white, borderColor: C.green, borderWidth: 2, borderRadius: 8, height: 42, color: C.green, fontWeight: "900", fontSize: 19 }, sampleRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 7 }, sampleText: { color: C.ink, fontSize: 13, fontWeight: "800" }, zones: { gap: 10 }, zoneCard: { flex: 1, borderWidth: 1, borderColor: C.line, borderRadius: 11, padding: 12, backgroundColor: C.white }, zoneHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderBottomWidth: 1, borderColor: C.line, paddingBottom: 9, marginBottom: 3, gap: 5 }, zoneTitle: { color: C.green, fontSize: 13, fontWeight: "900" }, ingredientRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 9, borderBottomWidth: 1, borderColor: "#EEF1EF" }, ingredientName: { color: C.ink, fontSize: 13, fontWeight: "800" }, ingredientSub: { color: C.muted, fontSize: 11, marginTop: 3 }, ingredientTotal: { color: C.green, fontSize: 16, fontWeight: "900" }, editLink: { paddingHorizontal: 5, paddingVertical: 5 }, editText: { color: C.green, fontSize: 12, fontWeight: "900" },
  ocrBanner: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: C.mint, borderColor: "#C5DDD3", borderWidth: 1, borderRadius: 13, padding: 14 }, ocrIcon: { backgroundColor: C.white, width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 10 }, ocrTitle: { fontSize: 16, color: C.green, fontWeight: "900" }, ocrSub: { fontSize: 12, color: C.muted, marginTop: 3 }, sectionCard: { backgroundColor: C.white, borderColor: C.line, borderWidth: 1, borderRadius: 13, padding: 14, gap: 11 }, formGrid: { flexWrap: "wrap" }, sample: { fontWeight: "800" }, draftLine: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, paddingVertical: 8, borderTopWidth: 1, borderColor: C.line }, deleteText: { color: C.red, fontWeight: "800", fontSize: 12 },
  warnBanner: { backgroundColor: C.amberBg, borderColor: "#F0D9B0", borderWidth: 1, padding: 13, borderRadius: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }, warnText: { flex: 1, color: "#80500E", fontSize: 12, lineHeight: 18, fontWeight: "700" }, errorBanner: { marginHorizontal: 15, marginTop: 10, backgroundColor: C.redBg, borderRadius: 8, padding: 11 }, errorText: { color: C.red, fontSize: 12 }, stockRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderColor: "#EDF0EE" }, stockQuantity: { flex: 1, color: C.ink, fontWeight: "900", fontSize: 16, textAlign: "right" }, stockBadge: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7 }, stockBadgeOk: { backgroundColor: C.mint }, stockBadgeLow: { backgroundColor: C.redBg }, logRow: { paddingVertical: 9, borderTopWidth: 1, borderColor: "#EDF0EE", gap: 3 }, logTime: { color: C.muted, fontSize: 10 }, logDelta: { position: "absolute", right: 0, top: 12, fontWeight: "900", fontSize: 13 }, settingRow: { paddingVertical: 10, borderTopWidth: 1, borderColor: C.line, gap: 4 }, permissionList: { gap: 5 }, permissionRow: { flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 5 }, checkbox: { width: 20, height: 20, borderRadius: 5, borderColor: C.line, borderWidth: 1, alignItems: "center", justifyContent: "center" }, checkboxActive: { backgroundColor: C.green, borderColor: C.green }, checkboxText: { color: C.white, fontSize: 12, fontWeight: "900" }, permissionText: { color: C.ink, fontSize: 12 }, jobRow: { flexDirection: "row", alignItems: "center", paddingVertical: 10, borderTopWidth: 1, borderColor: C.line, gap: 10 },
  modalShade: { flex: 1, backgroundColor: "rgba(12,30,26,0.45)", justifyContent: "center", alignItems: "center", padding: 18 }, modalCard: { width: "100%", maxWidth: 440, backgroundColor: C.white, borderRadius: 16, padding: 18, gap: 12 }, modalTitle: { color: C.ink, fontSize: 21, fontWeight: "900" }, keypadInput: { height: 52, borderColor: C.green, borderWidth: 2, borderRadius: 9, textAlign: "center", fontWeight: "900", fontSize: 22, color: C.green }, keypadButton: { width: "30%", minHeight: 43, borderRadius: 8, alignItems: "center", justifyContent: "center", borderColor: C.line, borderWidth: 1, backgroundColor: C.canvas }, keypadDigit: { color: C.ink, fontWeight: "900", fontSize: 16 }, toast: { position: "absolute", zIndex: 20, top: 146, alignSelf: "center", backgroundColor: C.ink, borderRadius: 9, paddingHorizontal: 16, paddingVertical: 12, maxWidth: "90%" }, toastText: { color: C.white, fontSize: 13, fontWeight: "700", textAlign: "center" }, footer: { color: C.muted, fontSize: 10, textAlign: "center", paddingTop: 5 },
});
