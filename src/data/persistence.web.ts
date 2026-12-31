import AsyncStorage from "@react-native-async-storage/async-storage";
import type { AppData } from "../domain/model";

const STATE_KEY = "lojeltech:app-state:v1";

function lanToken(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("token")?.trim() || null;
}

function normalizeLanData(data: AppData): AppData {
  return {
    ...data,
    staff: data.staff ?? [{ id: "staff-admin", name: "主管", permissions: ["query", "print", "create", "editRecipe", "manageStock", "backup", "admin"] }],
    // The current LAN host stores the transport result with legacy status="printed".
    // It also sets paperAcknowledged=false; surface it honestly in the web client.
    printJobs: (data.printJobs ?? []).map((job) => job.source === "lan" && job.status === "printed" ? { ...job, status: "data-sent" } : job),
  };
}

async function lanRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const token = lanToken();
  if (!token) throw new Error("LAN 配對權杖不存在；請從 Android 主機提供的授權連結開啟網頁。");
  const response = await fetch(path, {
    ...init,
    headers: { "Authorization": `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { message?: string; error?: string } | null;
    throw new Error(payload?.message || payload?.error || `LAN 主機請求失敗 (${response.status})`);
  }
  return response;
}

export async function readPersistedData(): Promise<AppData | null> {
  if (lanToken()) {
    const response = await lanRequest("/api/lojel/data", { method: "GET" });
    return normalizeLanData(await response.json() as AppData);
  }
  const raw = await AsyncStorage.getItem(STATE_KEY);
  if (!raw) return null;
  const data = JSON.parse(raw) as AppData;
  return normalizeLanData(data);
}

export async function writePersistedData(data: AppData): Promise<void> {
  if (lanToken()) {
    await lanRequest("/api/lojel/data", { method: "PUT", body: JSON.stringify(data) });
    return;
  }
  await AsyncStorage.setItem(STATE_KEY, JSON.stringify(data));
}
