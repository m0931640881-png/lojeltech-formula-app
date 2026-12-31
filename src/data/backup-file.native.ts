import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import * as XLSX from "xlsx";
import type { AppData } from "../domain/model";
import { createBackupWorkbook, importBackupWorkbook } from "./workbook";

export async function exportBackup(data: AppData): Promise<void> {
  const base64 = XLSX.write(createBackupWorkbook(data), { bookType: "xlsx", type: "base64" }) as string;
  const filename = `LOJELTECH_羅杰原料與庫存備份_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.xlsx`;
  const uri = `${FileSystem.cacheDirectory}${filename}`;
  await FileSystem.writeAsStringAsync(uri, base64, { encoding: FileSystem.EncodingType.Base64 });
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", dialogTitle: "匯出 LOJELTECH Excel 備份" });
}

export async function importBackup(data: AppData): Promise<AppData | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv", "application/vnd.ms-excel"], copyToCacheDirectory: true });
  if (result.canceled || !result.assets[0]) return null;
  const base64 = await FileSystem.readAsStringAsync(result.assets[0].uri, { encoding: FileSystem.EncodingType.Base64 });
  const bytes = Uint8Array.from(globalThis.atob(base64), (char) => char.charCodeAt(0));
  return importBackupWorkbook(bytes, data);
}
