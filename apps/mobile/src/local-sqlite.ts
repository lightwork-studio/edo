import type { SqliteConnection } from "@edo/storage";
import { File, Paths } from "expo-file-system";
import type { SQLiteDatabase } from "expo-sqlite";

function pauseAfterFirstImportedItem(db: SQLiteDatabase, sql: string, mealId: unknown) {
  if (
    !sql.startsWith("INSERT INTO diary_items") ||
    typeof mealId !== "string" ||
    !mealId.startsWith("fddb-meal-")
  )
    return;
  const parked = new File(Paths.document, "edo-fddb-apply-parked");
  if (parked.exists) return;
  const inserted = db.getFirstSync<{ count: number }>(
    "SELECT count(*) AS count FROM main.diary_items WHERE meal_id GLOB 'fddb-meal-*'",
  )?.count;
  if (inserted !== 1) throw new Error("Expected one uncommitted FDDB item");
  const staged = new File(Paths.document, "edo-fddb-apply-parked.partial");
  staged.create({ overwrite: true });
  staged.writeSync("first FDDB item written before commit");
  staged.moveSync(parked, { overwrite: true });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    // Keep the synchronous transaction from reaching its COMMIT before the host stops the app.
  }
  throw new Error("The host did not terminate the interrupted import");
}

export function connectionFor(db: SQLiteDatabase): SqliteConnection {
  return {
    exec: (sql) => db.execSync(sql),
    run: (sql, ...parameters) => {
      db.runSync(sql, ...parameters);
      pauseAfterFirstImportedItem(db, sql, parameters[1]);
    },
    all: (sql, ...parameters) => db.getAllSync(sql, ...parameters),
    get: (sql, ...parameters) => db.getFirstSync(sql, ...parameters) ?? undefined,
  };
}
