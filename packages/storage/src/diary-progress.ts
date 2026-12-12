import {
  type DailyNutritionTarget,
  type KnownNutrientTotal,
  manualNutritionTarget,
  type Nutrients,
  sumKnownNutrient,
  sumNutrition,
  type WeighIn,
} from "@edo/core";
import { inCurrentDiary } from "./migrations.ts";
import { decodeCapturedNutrients, diaryId, readDay, readInstant } from "./snapshot.ts";
import type { DiarySqliteConnection, SqlRow } from "./sqlite.ts";

export interface NutritionTargetRecord {
  /** Stable ID of one target revision. */
  readonly id: string;
  readonly effectiveDay: string;
  readonly configuredAt: number;
  readonly mode: "manual" | "calculated";
  readonly target: DailyNutritionTarget;
}

export interface DiaryProgressStore {
  /** Replace the current local reading by ID. Delayed writes need a revision check first. */
  saveWeighIn(entry: WeighIn): void;
  listWeighIns(from: string, through: string): WeighIn[];
  /** Captured nutrient totals for logged days in an inclusive local date range. */
  listDailyNutrition(
    from: string,
    through: string,
  ): { day: string; nutrition: Nutrients | null; fiber: KnownNutrientTotal | null }[];
  /** Save a new revision. An exact retry preserves the existing save order. */
  saveNutritionTarget(entry: NutritionTargetRecord): void;
  nutritionTargetAt(day: string): NutritionTargetRecord | null;
}

function finiteTotal<T>(calculate: () => T): T | null {
  try {
    return calculate();
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function positive(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`Invalid diary ${field}`);
  }
  return value;
}

function grams(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`Invalid diary ${field}`);
  }
  return value;
}

function targetMode(value: unknown): NutritionTargetRecord["mode"] {
  if (value !== "manual" && value !== "calculated")
    throw new TypeError("Invalid diary target mode");
  return value;
}

export function readWeighIn(row: SqlRow): WeighIn {
  return {
    id: diaryId(row.id, "weigh-in ID"),
    localDay: readDay(row.local_day),
    occurredAt: readInstant(row.occurred_at),
    kg: positive(row.kg, "weigh-in weight"),
  };
}

export function prepareWeighIn(entry: WeighIn): WeighIn {
  return readWeighIn({
    id: entry.id,
    local_day: entry.localDay,
    occurred_at: entry.occurredAt,
    kg: entry.kg,
  });
}

export function readNutritionTarget(row: Readonly<Record<string, unknown>>): NutritionTargetRecord {
  return {
    id: diaryId(row.id, "target ID"),
    effectiveDay: readDay(row.effective_day),
    configuredAt: readInstant(row.configured_at),
    mode: targetMode(row.mode),
    target: {
      kcal: positive(row.kcal, "energy target"),
      proteinG: grams(row.protein_g, "protein target"),
      fatG: grams(row.fat_g, "fat target"),
      availableCarbohydratesG: grams(row.carbohydrate_g, "carbohydrate target"),
    },
  };
}

export function readNutritionTargetSnapshot(input: unknown): NutritionTargetRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Invalid nutrition target snapshot");
  }
  const record = input as Record<string, unknown>;
  if (!record.target || typeof record.target !== "object" || Array.isArray(record.target)) {
    throw new TypeError("Invalid nutrition target values");
  }
  const target = record.target as Record<string, unknown>;
  return readNutritionTarget({
    id: record.id,
    effective_day: record.effectiveDay,
    configured_at: record.configuredAt,
    mode: record.mode,
    kcal: target.kcal,
    protein_g: target.proteinG,
    fat_g: target.fatG,
    carbohydrate_g: target.availableCarbohydratesG,
  });
}

export function validateTargetBudget(target: DailyNutritionTarget): void {
  const expected = manualNutritionTarget(target);
  if (target.availableCarbohydratesG !== expected.availableCarbohydratesG) {
    throw new RangeError("Carbohydrate target must fill the remaining energy budget");
  }
}

const insertWeighIn = "INSERT INTO diary_weigh_ins VALUES (?, ?, ?, ?)";

export function writeWeighIn(db: DiarySqliteConnection, entry: WeighIn): void {
  db.run(
    `${insertWeighIn}
     ON CONFLICT(id) DO UPDATE SET local_day = excluded.local_day,
       occurred_at = excluded.occurred_at, kg = excluded.kg`,
    entry.id,
    entry.localDay,
    entry.occurredAt,
    entry.kg,
  );
}

function insertNutritionTarget(db: DiarySqliteConnection, record: NutritionTargetRecord): void {
  db.run(
    `INSERT INTO diary_targets (
      id, effective_day, configured_at, mode, kcal, protein_g, fat_g, carbohydrate_g
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    record.id,
    record.effectiveDay,
    record.configuredAt,
    record.mode,
    record.target.kcal,
    record.target.proteinG,
    record.target.fatG,
    record.target.availableCarbohydratesG,
  );
}

export function readDiaryProgressRecords(db: DiarySqliteConnection) {
  return {
    weighIns: db
      .all("SELECT * FROM diary_weigh_ins ORDER BY local_day, occurred_at, id")
      .map(readWeighIn),
    nutritionTargets: db
      .all("SELECT * FROM diary_targets ORDER BY effective_day, save_order")
      .map(readNutritionTarget),
  };
}

export function insertDiaryProgressRecords(
  db: DiarySqliteConnection,
  records: ReturnType<typeof readDiaryProgressRecords>,
) {
  for (const { id, localDay, occurredAt, kg } of records.weighIns) {
    db.run(insertWeighIn, id, localDay, occurredAt, kg);
  }
  for (const record of records.nutritionTargets) insertNutritionTarget(db, record);
}

export function verifyDiaryProgress(db: DiarySqliteConnection): void {
  for (const row of db.all("SELECT * FROM diary_weigh_ins")) readWeighIn(row);
  for (const row of db.all("SELECT * FROM diary_targets")) readNutritionTarget(row);
}

export function diaryProgress(db: DiarySqliteConnection): DiaryProgressStore {
  return {
    saveWeighIn(entry) {
      const weighIn = prepareWeighIn(entry);
      inCurrentDiary(db, "BEGIN IMMEDIATE", () => writeWeighIn(db, weighIn));
    },
    listWeighIns(from, through) {
      const first = readDay(from);
      const last = readDay(through);
      if (first > last) throw new RangeError("The weigh-in range ends before it starts");
      return inCurrentDiary(db, "BEGIN", () =>
        db
          .all(
            `SELECT * FROM diary_weigh_ins WHERE local_day BETWEEN ? AND ?
           ORDER BY local_day, occurred_at, id`,
            first,
            last,
          )
          .map(readWeighIn),
      );
    },
    listDailyNutrition(from, through) {
      const first = readDay(from);
      const last = readDay(through);
      if (first > last) throw new RangeError("The nutrition range ends before it starts");
      return inCurrentDiary(db, "BEGIN", () => {
        const rows = db.all(
          `SELECT meal.local_day, item.snapshot -> '$.nutrients' AS nutrients
           FROM main.diary_meals AS meal
           JOIN main.diary_items AS item ON item.meal_id = meal.id
           WHERE meal.local_day BETWEEN ? AND ?
           ORDER BY meal.local_day, meal.occurred_at, meal.id, item.position`,
          first,
          last,
        );
        const byDay = new Map<string, Nutrients[]>();
        for (const row of rows) {
          const day = readDay(row.local_day);
          const item = decodeCapturedNutrients(row.nutrients);
          const values = byDay.get(day);
          if (values) values.push(item);
          else byDay.set(day, [item]);
        }
        return Array.from(byDay, ([day, values]) => ({
          day,
          nutrition: finiteTotal(() => sumNutrition(values)),
          fiber: finiteTotal(() => sumKnownNutrient(values, "fiberG")),
        }));
      });
    },
    saveNutritionTarget(entry) {
      const record = readNutritionTarget({
        id: entry.id,
        effective_day: entry.effectiveDay,
        configured_at: entry.configuredAt,
        mode: entry.mode,
        kcal: entry.target.kcal,
        protein_g: entry.target.proteinG,
        fat_g: entry.target.fatG,
        carbohydrate_g: entry.target.availableCarbohydratesG,
      });
      inCurrentDiary(db, "BEGIN IMMEDIATE", () => {
        const existing = db.get("SELECT * FROM diary_targets WHERE id = ?", record.id);
        if (existing) {
          if (JSON.stringify(readNutritionTarget(existing)) === JSON.stringify(record)) return;
          throw new Error("Changing a nutrition target requires a new revision ID");
        }
        validateTargetBudget(record.target);
        insertNutritionTarget(db, record);
      });
    },
    nutritionTargetAt(day) {
      const selected = readDay(day);
      return inCurrentDiary(db, "BEGIN", () => {
        const row = db.get(
          `SELECT * FROM diary_targets WHERE effective_day <= ?
           ORDER BY effective_day DESC, save_order DESC LIMIT 1`,
          selected,
        );
        return row ? readNutritionTarget(row) : null;
      });
    },
  };
}
