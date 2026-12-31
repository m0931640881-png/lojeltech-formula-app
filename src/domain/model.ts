export type MassUnit = "KG" | "g";
export type Zone = "material" | "pigment";
export type Permission =
  | "query"
  | "print"
  | "create"
  | "editRecipe"
  | "manageStock"
  | "backup"
  | "admin";

export interface Ingredient {
  id: string;
  name: string;
  perHand: number;
  unit: MassUnit;
  zone: Zone;
}

export interface Recipe {
  id: string;
  typeCode: string;
  createdDate: string;
  customer: string;
  fabric: string;
  thickness: string;
  width: string;
  color: string;
  incomingYards: number;
  yardsPerHand: number;
  ingredients: Ingredient[];
  updatedAt: string;
}

export interface InventoryItem {
  name: string;
  unit: MassUnit;
  quantity: number;
  safetyStock: number;
}

export type TransactionKind = "issue" | "receive" | "adjust" | "void";
export interface StockTransaction {
  id: string;
  kind: TransactionKind;
  ingredient: string;
  quantity: number;
  unit: MassUnit;
  delta: number;
  at: string;
  actor: string;
  note: string;
  referenceId?: string;
  voided?: boolean;
}

export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  source: string;
  action: string;
  detail: string;
}

export interface PrintJob {
  id: string;
  kind: "recipe" | "label";
  recipeId: string;
  recipeTitle: string;
  hands: number;
  at: string;
  source: string;
  status: "preview-queued" | "data-sent" | "printed" | "failed";
  stockTransactionIds: string[];
}

export interface AppData {
  schemaVersion: 1;
  recipes: Recipe[];
  inventory: InventoryItem[];
  transactions: StockTransaction[];
  audit: AuditEntry[];
  printJobs: PrintJob[];
  customTypes: string[];
  standardYards: number[];
  staff: StaffAccount[];
}

export interface StaffAccount {
  id: string;
  name: string;
  permissions: Permission[];
}

export interface RecipeDraft {
  typeCode: string;
  createdDate: string;
  customer: string;
  fabric: string;
  thickness: string;
  width: string;
  color: string;
  incomingYards: string;
  yardsPerHand: string;
  basisHands: 0.5 | 1;
  ingredients: Ingredient[];
}

export const PROCESS_TYPES = ["NEO", "PVC", "TPU", "VAC", "GET", "NWF"] as const;
export const ZONE_LABEL: Record<Zone, string> = {
  material: "區塊一：原物料明細",
  pigment: "區塊二：色料明細",
};
