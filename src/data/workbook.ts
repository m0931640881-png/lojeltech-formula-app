import * as XLSX from "xlsx";
import type { AppData, AuditEntry, Ingredient, InventoryItem, PrintJob, Recipe, StockTransaction } from "../domain/model";

const SHEETS = {
  recipes: "1_配方總表與明細",
  standards: "2_一手碼數標準表",
  audits: "3_歷次修改與列印稽核紀錄",
  stock: "4_原料即時庫存與進出明細",
} as const;

export function createBackupWorkbook(data: AppData): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const recipeRows = data.recipes.flatMap((recipe) => {
    const rows = recipe.ingredients.length ? recipe.ingredients : [null];
    return rows.map((item) => ({
      recipe_id: recipe.id,
      type_code: recipe.typeCode,
      created_date: recipe.createdDate,
      customer: recipe.customer,
      fabric: recipe.fabric,
      thickness: recipe.thickness,
      width: recipe.width,
      color: recipe.color,
      incoming_yards: recipe.incomingYards,
      yards_per_hand: recipe.yardsPerHand,
      ingredient_zone: item?.zone === "pigment" ? "色料" : item ? "原物料" : "",
      ingredient_name: item?.name ?? "",
      per_hand_quantity: item?.perHand ?? "",
      unit: item?.unit ?? "",
      updated_at: recipe.updatedAt,
    }));
  });
  const auditRows = [
    ...data.audit.map((row) => ({ record_type: "audit", ...row })),
    ...data.printJobs.map((row) => ({ record_type: "print-job", ...row, stockTransactionIds: row.stockTransactionIds.join("|") })),
  ];
  const stockRows = [
    ...data.inventory.map((row) => ({ row_type: "current-stock", ...row })),
    ...data.transactions.map((row) => ({ row_type: "transaction", ...row })),
  ];
  const sheets: [string, unknown[]][] = [
    [SHEETS.recipes, recipeRows],
    [SHEETS.standards, data.standardYards.map((yardsPerHand) => ({ yards_per_hand: yardsPerHand }))],
    [SHEETS.audits, auditRows],
    [SHEETS.stock, stockRows],
  ];
  for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), name);
  return workbook;
}

const text = (row: Record<string, unknown>, key: string, fallback = ""): string => String(row[key] ?? fallback).trim();
const numeric = (row: Record<string, unknown>, key: string, fallback = 0): number => {
  const value = Number(row[key] ?? fallback);
  return Number.isFinite(value) ? value : fallback;
};
const unitFrom = (value: unknown): "KG" | "g" => String(value).toLowerCase() === "g" ? "g" : "KG";

export function importBackupWorkbook(input: ArrayBuffer | Uint8Array, existing: AppData): AppData {
  const workbook = XLSX.read(input, { type: "array", cellDates: false });
  const recipeSheet = workbook.Sheets[SHEETS.recipes] ?? workbook.Sheets[workbook.SheetNames[0]];
  if (!recipeSheet) throw new Error("找不到可匯入的工作表或 CSV 資料。");
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(recipeSheet, { defval: "" });
  if (rows.length > 20_000) throw new Error("單次匯入最多 20,000 列，請拆分檔案。");

  const grouped = new Map<string, { recipe: Omit<Recipe, "ingredients">; ingredients: Ingredient[] }>();
  for (const row of rows) {
    const id = text(row, "recipe_id");
    const typeCode = text(row, "type_code").toUpperCase();
    const customer = text(row, "customer");
    if (!id || !typeCode || !customer) continue;
    let group = grouped.get(id);
    if (!group) {
      group = {
        recipe: {
          id,
          typeCode,
          createdDate: text(row, "created_date"),
          customer,
          fabric: text(row, "fabric"),
          thickness: text(row, "thickness"),
          width: text(row, "width"),
          color: text(row, "color"),
          incomingYards: Math.max(0, numeric(row, "incoming_yards")),
          yardsPerHand: Math.max(0.5, numeric(row, "yards_per_hand", 1000)),
          updatedAt: text(row, "updated_at", new Date().toISOString()),
        },
        ingredients: [],
      };
      grouped.set(id, group);
    }
    const name = text(row, "ingredient_name");
    const quantity = numeric(row, "per_hand_quantity");
    if (name && quantity >= 0) {
      const zone = text(row, "ingredient_zone") === "色料" ? "pigment" : "material";
      group.ingredients.push({ id: `${id}-${group.ingredients.length}`, name, perHand: quantity, unit: unitFrom(row.unit), zone });
    }
  }
  const imported: Recipe[] = [...grouped.values()].map(({ recipe, ingredients }) => ({ ...recipe, ingredients }));
  if (imported.length === 0) throw new Error("沒有找到含配方編號、加工類型與客戶名稱的有效資料列。");
  const mergedRecipes = new Map(existing.recipes.map((recipe) => [recipe.id, recipe]));
  for (const recipe of imported) mergedRecipes.set(recipe.id, recipe);

  const standardsSheet = workbook.Sheets[SHEETS.standards];
  const standardYards = standardsSheet
    ? XLSX.utils.sheet_to_json<Record<string, unknown>>(standardsSheet, { defval: "" }).map((row) => numeric(row, "yards_per_hand")).filter((value) => value > 0)
    : existing.standardYards;
  const stockSheet = workbook.Sheets[SHEETS.stock];
  let inventory: InventoryItem[] = existing.inventory;
  let transactions: StockTransaction[] = existing.transactions;
  if (stockSheet) {
    const stockRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(stockSheet, { defval: "" });
    const importedStock = stockRows.filter((row) => text(row, "row_type") === "current-stock" && text(row, "name"));
    if (importedStock.length) {
      const mergedStock = new Map(existing.inventory.map((item) => [item.name.toLowerCase(), item]));
      for (const row of importedStock) {
        const item = { name: text(row, "name"), unit: unitFrom(row.unit), quantity: Math.max(0, numeric(row, "quantity")), safetyStock: Math.max(0, numeric(row, "safetyStock")) };
        mergedStock.set(item.name.toLowerCase(), item);
      }
      inventory = [...mergedStock.values()];
    }
    const importedTransactions: StockTransaction[] = stockRows.flatMap((row) => {
      const kind = text(row, "kind");
      const id = text(row, "id");
      const ingredient = text(row, "ingredient");
      if (text(row, "row_type") !== "transaction" || !id || !ingredient || !["issue", "receive", "adjust", "void"].includes(kind)) return [];
      const referenceId = text(row, "referenceId");
      return [{ id, kind: kind as StockTransaction["kind"], ingredient, quantity: Math.max(0, numeric(row, "quantity")), unit: unitFrom(row.unit), delta: numeric(row, "delta"), at: text(row, "at", new Date().toISOString()), actor: text(row, "actor", "匯入資料"), note: text(row, "note"), ...(referenceId ? { referenceId } : {}), ...(row.voided === true || text(row, "voided").toLowerCase() === "true" ? { voided: true } : {}) }];
    });
    const mergedTransactions = new Map(existing.transactions.map((item) => [item.id, item]));
    for (const item of importedTransactions) mergedTransactions.set(item.id, item);
    transactions = [...mergedTransactions.values()];
  }

  const auditSheet = workbook.Sheets[SHEETS.audits];
  let audit: AuditEntry[] = existing.audit;
  let printJobs: PrintJob[] = existing.printJobs;
  if (auditSheet) {
    const historyRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(auditSheet, { defval: "" });
    const importedAudit = historyRows.flatMap((row) => {
      const id = text(row, "id");
      if (text(row, "record_type") !== "audit" || !id) return [];
      return [{ id, at: text(row, "at", new Date().toISOString()), actor: text(row, "actor", "匯入資料"), source: text(row, "source"), action: text(row, "action"), detail: text(row, "detail") }];
    });
    const mergedAudit = new Map(existing.audit.map((item) => [item.id, item]));
    for (const item of importedAudit) mergedAudit.set(item.id, item);
    audit = [...mergedAudit.values()];

    const importedJobs = historyRows.flatMap((row) => {
      const id = text(row, "id");
      const kind = text(row, "kind");
      if (text(row, "record_type") !== "print-job" || !id || !["recipe", "label"].includes(kind)) return [];
      const rawIds = row.stockTransactionIds;
      const stockTransactionIds = Array.isArray(rawIds) ? rawIds.map(String) : String(rawIds ?? "").replace(/[\[\]"]/g, "").split(/[|;,\s]+/).filter(Boolean);
      const status = text(row, "status");
      return [{ id, kind: kind as PrintJob["kind"], recipeId: text(row, "recipeId"), recipeTitle: text(row, "recipeTitle"), hands: Math.max(0, numeric(row, "hands")), at: text(row, "at", new Date().toISOString()), source: text(row, "source"), status: (["preview-queued", "data-sent", "printed", "failed"].includes(status) ? status : "preview-queued") as PrintJob["status"], stockTransactionIds }];
    });
    const mergedJobs = new Map(existing.printJobs.map((item) => [item.id, item]));
    for (const item of importedJobs) mergedJobs.set(item.id, item);
    printJobs = [...mergedJobs.values()];
  }
  return {
    ...existing,
    recipes: [...mergedRecipes.values()],
    inventory,
    transactions,
    audit,
    printJobs,
    standardYards: [...new Set(standardYards)].sort((a, b) => a - b),
  };
}

export const BACKUP_SHEET_NAMES = Object.values(SHEETS);
