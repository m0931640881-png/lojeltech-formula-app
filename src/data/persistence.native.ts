import * as SQLite from "expo-sqlite";
import type { AppData, AuditEntry, InventoryItem, PrintJob, Recipe, StaffAccount, StockTransaction } from "../domain/model";

const DATABASE_NAME = "lojeltech.db";
let databasePromise: Promise<SQLite.SQLiteDatabase> | undefined;

async function database(): Promise<SQLite.SQLiteDatabase> {
  if (!databasePromise) {
    databasePromise = SQLite.openDatabaseAsync(DATABASE_NAME).then(async (db) => {
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS recipes (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS inventory (name TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS stock_transactions (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS print_jobs (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS staff_accounts (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS app_meta (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
      `);
      return db;
    });
  }
  return databasePromise;
}

const decode = <T>(rows: { payload: string }[]): T[] => rows.map((row) => JSON.parse(row.payload) as T);

export async function readPersistedData(): Promise<AppData | null> {
  const db = await database();
  const [recipes, inventory, transactions, audit, printJobs, staff, meta] = await Promise.all([
    db.getAllAsync<{ payload: string }>("SELECT payload FROM recipes"),
    db.getAllAsync<{ payload: string }>("SELECT payload FROM inventory"),
    db.getAllAsync<{ payload: string }>("SELECT payload FROM stock_transactions ORDER BY rowid DESC LIMIT 2000"),
    db.getAllAsync<{ payload: string }>("SELECT payload FROM audit_log ORDER BY rowid DESC LIMIT 2000"),
    db.getAllAsync<{ payload: string }>("SELECT payload FROM print_jobs ORDER BY rowid DESC LIMIT 200"),
    db.getAllAsync<{ payload: string }>("SELECT payload FROM staff_accounts ORDER BY rowid"),
    db.getFirstAsync<{ payload: string }>("SELECT payload FROM app_meta WHERE id = 'primary'"),
  ]);
  if (recipes.length === 0 && inventory.length === 0 && !meta) return null;
  const extras: Pick<AppData, "customTypes" | "standardYards"> = meta
    ? (JSON.parse(meta.payload) as Pick<AppData, "customTypes" | "standardYards">)
    : { customTypes: [], standardYards: [700, 800, 1000, 1300] };
  return {
    schemaVersion: 1,
    recipes: decode<Recipe>(recipes),
    inventory: decode<InventoryItem>(inventory),
    transactions: decode<StockTransaction>(transactions),
    audit: decode<AuditEntry>(audit),
    printJobs: decode<PrintJob>(printJobs),
    staff: staff.length ? decode<StaffAccount>(staff) : [{ id: "staff-admin", name: "主管", permissions: ["query", "print", "create", "editRecipe", "manageStock", "backup", "admin"] }],
    customTypes: extras.customTypes ?? [],
    standardYards: extras.standardYards ?? [700, 800, 1000, 1300],
  };
}

export async function writePersistedData(data: AppData): Promise<void> {
  const db = await database();
  await db.withTransactionAsync(async () => {
    await db.execAsync("DELETE FROM recipes; DELETE FROM inventory; DELETE FROM stock_transactions; DELETE FROM audit_log; DELETE FROM print_jobs; DELETE FROM staff_accounts;");
    for (const recipe of data.recipes) await db.runAsync("INSERT INTO recipes (id, payload) VALUES (?, ?)", recipe.id, JSON.stringify(recipe));
    for (const item of data.inventory) await db.runAsync("INSERT INTO inventory (name, payload) VALUES (?, ?)", item.name, JSON.stringify(item));
    for (const row of data.transactions.slice(-2000)) await db.runAsync("INSERT INTO stock_transactions (id, payload) VALUES (?, ?)", row.id, JSON.stringify(row));
    for (const row of data.audit.slice(-2000)) await db.runAsync("INSERT INTO audit_log (id, payload) VALUES (?, ?)", row.id, JSON.stringify(row));
    for (const row of data.printJobs.slice(-200)) await db.runAsync("INSERT INTO print_jobs (id, payload) VALUES (?, ?)", row.id, JSON.stringify(row));
    for (const row of data.staff ?? []) await db.runAsync("INSERT INTO staff_accounts (id, payload) VALUES (?, ?)", row.id, JSON.stringify(row));
    await db.runAsync(
      "INSERT INTO app_meta (id, payload) VALUES ('primary', ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload",
      JSON.stringify({ customTypes: data.customTypes, standardYards: data.standardYards }),
    );
  });
}
