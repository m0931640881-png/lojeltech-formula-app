import type { AppData, Recipe } from "./model";

const sampleRecipe: Recipe = {
  id: "recipe-sample-tpu-20261230",
  typeCode: "TPU",
  createdDate: "2026-12-30",
  customer: "曜良",
  fabric: "尼龍布",
  thickness: "0.02",
  width: "",
  color: "透明(尚)",
  incomingYards: 2049,
  yardsPerHand: 1000,
  ingredients: [
    { id: "mat-lj685", name: "LJ685", perHand: 75, unit: "KG", zone: "material" },
    { id: "mat-ewm85", name: "EWM85A11B", perHand: 12.5, unit: "KG", zone: "material" },
    { id: "pig-pa", name: "PA", perHand: 800, unit: "g", zone: "pigment" },
    { id: "pig-g666", name: "G666", perHand: 600, unit: "g", zone: "pigment" },
  ],
  updatedAt: "2026-12-30T09:00:00.000Z",
};

export const INITIAL_DATA: AppData = {
  schemaVersion: 1,
  recipes: [sampleRecipe],
  inventory: [
    { name: "LJ685", unit: "KG", quantity: 1250, safetyStock: 300 },
    { name: "EWM85A11B", unit: "KG", quantity: 240, safetyStock: 60 },
    { name: "PA", unit: "g", quantity: 12000, safetyStock: 2500 },
    { name: "G666", unit: "g", quantity: 10000, safetyStock: 2000 },
    { name: "樹脂A劑", unit: "KG", quantity: 180, safetyStock: 45 },
    { name: "硬化劑B", unit: "KG", quantity: 80, safetyStock: 20 },
    { name: "架橋劑", unit: "KG", quantity: 60, safetyStock: 15 },
    { name: "紅色色漿", unit: "g", quantity: 6000, safetyStock: 1200 },
    { name: "螢光增白劑", unit: "g", quantity: 3500, safetyStock: 800 },
    { name: "消光色粉", unit: "g", quantity: 3000, safetyStock: 700 },
  ],
  transactions: [],
  audit: [],
  printJobs: [],
  customTypes: [],
  standardYards: [700, 800, 1000, 1300],
  staff: [{ id: "staff-admin", name: "主管", permissions: ["query", "print", "create", "editRecipe", "manageStock", "backup", "admin"] }],
};
