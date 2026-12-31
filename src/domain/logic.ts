import type { AppData, Ingredient, Recipe, RecipeDraft, StockTransaction } from "./model";

export const roundUpToHalfHand = (yards: number, yardsPerHand: number): number => {
  if (!Number.isFinite(yards) || !Number.isFinite(yardsPerHand) || yards < 0 || yardsPerHand <= 0) return 0;
  return Math.ceil((yards / yardsPerHand) * 2) / 2;
};

export const scaleAmount = (perHand: number, hands: number): number =>
  Math.round(perHand * hands * 1000) / 1000;

export const normalizeWeight = (value: number, from: "KG" | "g", to: "KG" | "g"): number => {
  if (from === to) return value;
  return from === "g" ? value / 1000 : value * 1000;
};

export function getRecipeTitle(recipe: Recipe): string {
  return `${recipe.typeCode} · ${recipe.customer} · ${recipe.color}`;
}

export function toRecipe(draft: RecipeDraft, now = new Date()): Recipe {
  const factor = draft.basisHands === 0.5 ? 2 : 1;
  return {
    id: `recipe-${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    typeCode: draft.typeCode.trim().toUpperCase() || "TPU",
    createdDate: draft.createdDate || now.toISOString().slice(0, 10),
    customer: draft.customer.trim(),
    fabric: draft.fabric.trim(),
    thickness: draft.thickness.trim(),
    width: draft.width.trim(),
    color: draft.color.trim(),
    incomingYards: Number(draft.incomingYards) || 0,
    yardsPerHand: Number(draft.yardsPerHand) || 1000,
    ingredients: draft.ingredients.map((item) => ({ ...item, perHand: item.perHand * factor })),
    updatedAt: now.toISOString(),
  };
}

export function buildIssueTransactions(
  recipe: Recipe,
  hands: number,
  inventory: AppData["inventory"],
  actor: string,
  now = new Date(),
  nonce = "",
): StockTransaction[] {
  return recipe.ingredients.map((item) => {
    const stock = inventory.find((entry) => entry.name.toLowerCase() === item.name.toLowerCase());
    const quantity = normalizeWeight(scaleAmount(item.perHand, hands), item.unit, stock?.unit ?? item.unit);
    return {
      id: `txn-${now.getTime()}-${nonce}-${item.id}`,
      kind: "issue",
      ingredient: item.name,
      quantity,
      unit: stock?.unit ?? item.unit,
      delta: -quantity,
      at: now.toISOString(),
      actor,
      note: `列印配方單：${getRecipeTitle(recipe)} × ${hands} 手`,
      referenceId: recipe.id,
    };
  });
}

export function applyTransactions(
  inventory: AppData["inventory"],
  transactions: StockTransaction[],
): AppData["inventory"] {
  const next = inventory.map((item) => ({ ...item }));
  for (const transaction of transactions) {
    let item = next.find((entry) => entry.name.toLowerCase() === transaction.ingredient.toLowerCase());
    if (!item) {
      item = { name: transaction.ingredient, unit: transaction.unit, quantity: 0, safetyStock: 0 };
      next.push(item);
    }
    item.quantity = Math.round((item.quantity + transaction.delta) * 1000) / 1000;
  }
  return next;
}

export function returnIssueTransactions(
  inventory: AppData["inventory"],
  transactions: StockTransaction[],
): { inventory: AppData["inventory"]; returns: StockTransaction[] } {
  const now = new Date().toISOString();
  const returns = transactions
    .filter((item) => item.kind === "issue" && !item.voided)
    .map((item) => ({
      ...item,
      id: `void-${item.id}`,
      kind: "void" as const,
      delta: Math.abs(item.delta),
      note: `作廢退料回補：${item.note}`,
      at: now,
      voided: true,
    }));
  return { inventory: applyTransactions(inventory, returns), returns };
}

export function mapTaiwanDate(input: string): string | undefined {
  const text = input.trim();
  const roc = text.match(/^(\d{2,3})[./年-](\d{1,2})[./月-](\d{1,2})/);
  if (roc) {
    const year = Number(roc[1]) + 1911;
    return `${year}-${roc[2].padStart(2, "0")}-${roc[3].padStart(2, "0")}`;
  }
  const iso = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  return undefined;
}

export function mapOcrDraft(raw: unknown): Partial<RecipeDraft> {
  if (!raw || typeof raw !== "object") throw new Error("OCR 回傳內容不是 JSON 物件");
  const value = raw as Record<string, unknown>;
  const list = (entries: unknown, zone: "material" | "pigment"): Ingredient[] =>
    Array.isArray(entries)
      ? entries.flatMap((entry, index) => {
          if (!entry || typeof entry !== "object") return [];
          const row = entry as Record<string, unknown>;
          const name = String(row.name ?? row.code ?? "").trim();
          const quantity = Number(row.quantity ?? row.amount ?? 0);
          const unit = String(row.unit ?? "KG").toLowerCase() === "g" ? "g" : "KG";
          return name && Number.isFinite(quantity)
            ? [{ id: `${zone}-${index}-${Date.now()}`, name, perHand: quantity, unit, zone }]
            : [];
        })
      : [];
  const date = mapTaiwanDate(String(value.created_date ?? value.date ?? ""));
  const sample = Number(value.basis_hands ?? value.basisHands) === 0.5 || String(value.basis_hands ?? "").includes("0.5");
  return {
    ...(typeof value.type_code === "string" ? { typeCode: value.type_code.toUpperCase() } : {}),
    ...(date ? { createdDate: date } : {}),
    ...(typeof value.customer === "string" ? { customer: value.customer } : {}),
    ...(typeof value.fabric === "string" ? { fabric: value.fabric } : {}),
    ...(value.thickness != null ? { thickness: String(value.thickness) } : {}),
    ...(value.width != null ? { width: String(value.width) } : {}),
    ...(typeof value.color === "string" ? { color: value.color } : {}),
    ...(value.default_yard_per_hand != null || value.yardsPerHand != null
      ? { yardsPerHand: String(value.default_yard_per_hand ?? value.yardsPerHand) }
      : {}),
    ...(value.incoming_yards != null ? { incomingYards: String(value.incoming_yards) } : {}),
    basisHands: sample ? 0.5 : 1,
    ingredients: [
      ...list(value.zone1_materials, "material"),
      ...list(value.zone2_pigments, "pigment"),
    ],
  };
}
