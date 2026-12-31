import * as XLSX from "xlsx";
import type { AppData } from "../domain/model";
import { createBackupWorkbook, importBackupWorkbook } from "./workbook";

export async function exportBackup(data: AppData): Promise<void> {
  const buffer = XLSX.write(createBackupWorkbook(data), { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `LOJELTECH_羅杰原料與庫存備份_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.xlsx`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function importBackup(data: AppData): Promise<AppData | null> {
  const file = await new Promise<File | null>((resolve) => {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".xlsx,.xls,.csv";
    picker.onchange = () => resolve(picker.files?.[0] ?? null);
    picker.click();
  });
  if (!file) return null;
  return importBackupWorkbook(await file.arrayBuffer(), data);
}
