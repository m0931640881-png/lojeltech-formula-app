import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { BACKUP_SHEET_NAMES, createBackupWorkbook, importBackupWorkbook } from "./workbook";
import { INITIAL_DATA } from "../domain/seed";

describe("LOJELTECH Excel backup", () => {
  it("exports four named sheets and round-trips recipe ingredients", () => {
    const source = {
      ...INITIAL_DATA,
      audit: [{ id: "audit-1", at: "2026-12-31T00:00:00.000Z", actor: "主管", source: "平板", action: "測試修改", detail: "LJ685" }],
      transactions: [{ id: "txn-1", kind: "issue" as const, ingredient: "LJ685", quantity: 37.5, unit: "KG" as const, delta: -37.5, at: "2026-12-31T00:00:00.000Z", actor: "現場人員", note: "sample", referenceId: "recipe-sample-tpu-20261230" }],
      printJobs: [{ id: "job-1", kind: "recipe" as const, recipeId: "recipe-sample-tpu-20261230", recipeTitle: "TPU · 曜良 · 透明(尚)", hands: 0.5, at: "2026-12-31T00:00:00.000Z", source: "平板", status: "data-sent" as const, stockTransactionIds: ["txn-1"] }],
    };
    const workbook = createBackupWorkbook(source);
    expect(workbook.SheetNames).toEqual(BACKUP_SHEET_NAMES);
    const bytes = XLSX.write(workbook, { bookType: "xlsx", type: "array" }) as Uint8Array;
    const restored = importBackupWorkbook(bytes, { ...INITIAL_DATA, recipes: [], inventory: [], audit: [], transactions: [], printJobs: [] });
    expect(restored.recipes).toHaveLength(1);
    expect(restored.recipes[0].customer).toBe("曜良");
    expect(restored.recipes[0].ingredients).toHaveLength(4);
    expect(restored.inventory.find((item) => item.name === "LJ685")?.quantity).toBe(1250);
    expect(restored.audit[0].action).toBe("測試修改");
    expect(restored.transactions[0].delta).toBe(-37.5);
    expect(restored.printJobs[0].status).toBe("data-sent");
    expect(restored.printJobs[0].stockTransactionIds).toEqual(["txn-1"]);
  });
});
