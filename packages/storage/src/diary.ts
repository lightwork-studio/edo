import type { NegotiatedSync } from "@edo/contract";
import {
  type DiaryItem,
  type DiaryMeal,
  type Food,
  reconcileDiaryMeal,
  reconcileDiaryWeighIn,
  type WeighIn,
} from "@edo/core";
import { openSyncJournal } from "@edo/sync";
import { readMealEntries } from "./diary-archive.ts";
import {
  type DiaryProgressStore,
  diaryProgress,
  prepareWeighIn,
  readWeighIn,
  verifyDiaryProgress,
  writeWeighIn,
} from "./diary-progress.ts";
import {
  type DiaryBackup,
  diaryMigrations,
  inCurrentDiary,
  migrateDiary,
  requireCurrentDiaryVersion,
  requireUnshadowedDiary,
} from "./migrations.ts";
import { type MyFoodsStore, myFoods, verifyMyFoods } from "./my-foods.ts";
import {
  createPrivateArchive,
  insertPrivateRecords,
  type PrivateArchiveIssue,
  type PrivateArchivePreview,
  type PrivateArchiveResult,
  planPrivateRecords,
  readArchiveWeighIn,
  readPrivateArchive,
} from "./private-archive.ts";
import {
  decodeSnapshot,
  diaryId,
  quickKcalSnapshotSql,
  readDay,
  readFoodId,
  readInstant,
  readSnapshot,
  readUtcOffset,
} from "./snapshot.ts";
import type { DiarySqliteConnection, SqlRow } from "./sqlite.ts";

export type { DiaryMeal } from "@edo/core";

declare const mealUndoBrand: unique symbol;
export type MealUndo = symbol & { readonly [mealUndoBrand]: true };

export interface DiaryStore {
  addMeal(meal: DiaryMeal): MealUndo | null;
  saveMeal(meal: DiaryMeal): void;
  deleteMeal(id: string): void;
  /** Use the latest handle issued by this open diary to undo an unchanged local addition. */
  undoAddedMeal(undo: MealUndo): boolean;
  getMeal(id: string): DiaryMeal | null;
  listMeals(localDay: string): DiaryMeal[];
  /** Up to thirty distinct captured foods, newest first, for an inclusive range of local days. */
  listRecentFoods(firstDay: string, lastDay: string): Food[];
  listCapturedPackagedFoodIds(firstDay: string, lastDay: string): string[];
  latestMealDay(): string | null;
}

export interface PrivateArchiveStore {
  exportPrivateArchive(): string;
  previewPrivateArchive(source: string): PrivateArchivePreview;
  restorePrivateArchive(source: string): PrivateArchiveResult;
}

export interface SyncMealStore {
  readonly sync: {
    readonly journal: ReturnType<typeof openSyncJournal>;
    saveMeal(meal: DiaryMeal, submissionId: string): void;
    deleteMeal(id: string, submissionId: string): void;
    tryRebaseMeal(session: NegotiatedSync, id: string, submissionId: string): boolean;
  };
}

export interface SyncDiaryStore extends SyncMealStore {
  readonly sync: SyncMealStore["sync"] & {
    saveWeighIn(entry: WeighIn, submissionId: string): void;
    deleteWeighIn(id: string, submissionId: string): void;
    tryRebaseWeighIn(session: NegotiatedSync, id: string, submissionId: string): boolean;
  };
}

export interface OpenDiaryOptions {
  readonly connection: DiarySqliteConnection;
  /** Copy the diary through a separate connection and pass the preserved snapshot to verification. */
  readonly backupBeforeMigration: DiaryBackup;
}

const selectMeals = `
  SELECT meals.id AS meal_id, meals.local_day, meals.occurred_at, meals.utc_offset_minutes,
    items.id AS item_id, items.snapshot
  FROM diary_meals AS meals
  LEFT JOIN diary_items AS items ON meals.id = items.meal_id
`;

// The newest capture supplies values. Equal capture times keep each food's first encounter order.
const selectRecentFoods = `
  WITH captures AS (
    SELECT item.id AS item_id, meal.occurred_at,
      json_extract(item.snapshot, '$.food.id.provider') AS provider,
      json_extract(item.snapshot, '$.food.id.sourceId') AS source_id,
      ROW_NUMBER() OVER (
        ORDER BY meal.local_day DESC, meal.occurred_at, meal.id, item.position
      ) AS traversal
    FROM main.diary_meals AS meal
    JOIN main.diary_items AS item ON item.meal_id = meal.id
    WHERE meal.local_day BETWEEN ? AND ?
      AND meal.local_day = date(meal.local_day)
      AND NOT ${quickKcalSnapshotSql}
  ),
  ranked AS (
    SELECT item_id, occurred_at,
      ROW_NUMBER() OVER (
        PARTITION BY provider, source_id ORDER BY occurred_at DESC, traversal
      ) AS rank,
      MIN(traversal) OVER (PARTITION BY provider, source_id) AS first_seen
    FROM captures
  ),
  selected AS (
    SELECT item_id, occurred_at, first_seen
    FROM ranked WHERE rank = 1
    ORDER BY occurred_at DESC, first_seen
    LIMIT 30
  )
  SELECT item.snapshot, selected.occurred_at
  FROM selected
  JOIN main.diary_items AS item ON item.id = selected.item_id
  ORDER BY selected.occurred_at DESC, selected.first_seen
`;

function readMeals(rows: SqlRow[]): DiaryMeal[] {
  type AssemblingMeal = Omit<DiaryMeal, "items"> & { items: DiaryItem[] };
  const meals = new Map<string, AssemblingMeal>();
  for (const row of rows) {
    const id = diaryId(row.meal_id, "meal ID");
    let meal = meals.get(id);
    if (meal === undefined) {
      const utcOffsetMinutes = readUtcOffset(row.utc_offset_minutes);
      meal = {
        id,
        localDay: readDay(row.local_day),
        occurredAt: readInstant(row.occurred_at),
        ...(utcOffsetMinutes === undefined ? {} : { utcOffsetMinutes }),
        items: [],
      };
      meals.set(id, meal);
    }
    if (row.item_id !== null) {
      const itemId = diaryId(row.item_id, "item ID");
      const snapshot = decodeSnapshot(row.snapshot);
      meal.items.push({ id: itemId, ...snapshot });
    }
  }
  return [...meals.values()];
}

function prepareMeal(meal: DiaryMeal) {
  return {
    id: diaryId(meal.id, "meal ID"),
    localDay: readDay(meal.localDay),
    occurredAt: readInstant(meal.occurredAt),
    utcOffsetMinutes: readUtcOffset(meal.utcOffsetMinutes) ?? null,
    items: Array.from(meal.items, (item) => ({
      id: diaryId(item.id, "item ID"),
      snapshot: JSON.stringify(readSnapshot(item)),
    })),
  };
}

function writeMeal(
  db: DiarySqliteConnection,
  meal: ReturnType<typeof prepareMeal>,
  update: boolean,
): void {
  const insert =
    "INSERT INTO diary_meals (id, local_day, occurred_at, utc_offset_minutes) VALUES (?, ?, ?, ?)";
  const write = update
    ? `${insert} ON CONFLICT(id) DO UPDATE SET
        local_day = excluded.local_day,
        occurred_at = excluded.occurred_at,
        utc_offset_minutes = CASE
          WHEN excluded.local_day = diary_meals.local_day
            AND excluded.occurred_at = diary_meals.occurred_at
          THEN coalesce(excluded.utc_offset_minutes, diary_meals.utc_offset_minutes)
          ELSE excluded.utc_offset_minutes
        END`
    : insert;
  db.run(write, meal.id, meal.localDay, meal.occurredAt, meal.utcOffsetMinutes);
  if (update) db.run("DELETE FROM diary_items WHERE meal_id = ?", meal.id);
  for (const [position, item] of meal.items.entries()) {
    db.run(
      "INSERT INTO diary_items (id, meal_id, position, snapshot) VALUES (?, ?, ?, ?)",
      item.id,
      meal.id,
      position,
      item.snapshot,
    );
  }
}

function readMeal(db: DiarySqliteConnection, id: string): DiaryMeal | null {
  return (
    readMeals(db.all(`${selectMeals} WHERE meals.id = ? ORDER BY items.position`, id))[0] ?? null
  );
}

function matchingMeal(db: DiarySqliteConnection, prepared: ReturnType<typeof prepareMeal>) {
  const current = readMeal(db, prepared.id);
  return current !== null && JSON.stringify(prepareMeal(current)) === JSON.stringify(prepared);
}

function diaryWriteStamp(db: DiarySqliteConnection) {
  // SQLite counts this connection's writes and separately records commits from other connections.
  const local = db.get("SELECT total_changes() AS count")?.count;
  const external = db.get("PRAGMA data_version")?.data_version;
  if (typeof local !== "number" || typeof external !== "number") {
    throw new Error("Could not read the diary write stamp");
  }
  return { local, external };
}

function readRebaseMeal(content: unknown, id: string): DiaryMeal | null {
  // Archive decoding rejects opaque fields at every level. Keep those edits for manual review.
  const meal = readMealEntries([content]).entries[0]?.meal;
  return meal?.id === id ? meal : null;
}

function getWeighIn(db: DiarySqliteConnection, id: string): WeighIn | null {
  const row = db.get("SELECT * FROM diary_weigh_ins WHERE id = ?", id);
  return row ? readWeighIn(row) : null;
}

function readRebaseWeighIn(content: unknown, id: string): WeighIn | null {
  try {
    // The archive decoder requires the exact supported fields.
    const reading = readArchiveWeighIn(content);
    return reading.id === id ? reading : null;
  } catch {
    return null;
  }
}

function planPrivateRestore(
  db: DiarySqliteConnection,
  archive: ReturnType<typeof readPrivateArchive>,
) {
  const issues: PrivateArchiveIssue[] = [
    ...archive.issues,
    ...archive.meals.issues.map(({ mealIndex, message }) => ({
      collection: "meals" as const,
      index: mealIndex,
      message,
    })),
  ];
  const meals: DiaryMeal[] = [];
  let alreadyPresent = 0;
  for (const { index, meal } of archive.meals.entries) {
    const previous = readMeal(db, meal.id);
    if (previous) {
      if (JSON.stringify(previous) === JSON.stringify(meal)) alreadyPresent += 1;
      else
        issues.push({
          collection: "meals",
          index,
          message: "This meal ID has different saved content",
        });
    } else if (
      meal.items.some((item) => db.get("SELECT id FROM diary_items WHERE id = ?", item.id))
    ) {
      issues.push({
        collection: "meals",
        index,
        message: "An item ID is already used by another saved meal",
      });
    } else {
      meals.push(meal);
    }
  }
  const records = archive.records ? planPrivateRecords(db, archive.records, issues) : null;
  return {
    meals,
    records: records?.additions,
    preview: {
      newRecords: meals.length + (records?.newRecords ?? 0),
      alreadyPresent: alreadyPresent + (records?.alreadyPresent ?? 0),
      issues,
    },
  };
}

/** Open the private diary on a connection owned by the caller. */
export async function openDiary({
  connection: db,
  backupBeforeMigration,
}: OpenDiaryOptions): Promise<
  DiaryStore & DiaryProgressStore & MyFoodsStore & PrivateArchiveStore & SyncDiaryStore
> {
  await migrateDiary(db, diaryMigrations, backupBeforeMigration, (connection) => {
    readMeals(connection.all(selectMeals));
    verifyDiaryProgress(connection);
    verifyMyFoods(connection);
  });
  requireUnshadowedDiary(db);
  const journal = openSyncJournal(db, () => requireCurrentDiaryVersion(db));
  let latest: {
    undo: MealUndo;
    meal: ReturnType<typeof prepareMeal>;
    stamp: ReturnType<typeof diaryWriteStamp>;
  } | null = null;
  return {
    ...diaryProgress(db),
    ...myFoods(db),
    addMeal: (meal) => {
      const prepared = prepareMeal(meal);
      const stamp = inCurrentDiary(db, "BEGIN IMMEDIATE", () => {
        requireUnshadowedDiary(db);
        writeMeal(db, prepared, false);
        if (!matchingMeal(db, prepared)) throw new Error("Could not verify the added meal");
        return db.get("SELECT 1 FROM main.edo_sync_binding LIMIT 1") ? null : diaryWriteStamp(db);
      });
      if (!stamp) {
        latest = null;
        return null;
      }
      const undo = Symbol() as MealUndo;
      latest = { undo, meal: prepared, stamp };
      return undo;
    },
    saveMeal: (meal) => {
      const prepared = prepareMeal(meal);
      inCurrentDiary(db, "BEGIN IMMEDIATE", () => writeMeal(db, prepared, true));
    },
    deleteMeal: (id) =>
      inCurrentDiary(db, "BEGIN IMMEDIATE", () => {
        db.run("DELETE FROM diary_meals WHERE id = ?", diaryId(id, "meal ID"));
      }),
    undoAddedMeal: (undo) => {
      const entry = latest;
      if (!entry || entry.undo !== undo) return false;
      let attempted = false;
      try {
        const removed = inCurrentDiary(db, "BEGIN IMMEDIATE", () => {
          requireUnshadowedDiary(db);
          const { local, external } = diaryWriteStamp(db);
          if (entry.stamp.local !== local || entry.stamp.external !== external) return false;
          if (db.get("SELECT 1 FROM main.edo_sync_binding LIMIT 1")) return false;
          if (!matchingMeal(db, entry.meal)) return false;
          attempted = true;
          db.run("DELETE FROM main.diary_meals WHERE id = ?", entry.meal.id);
          if (db.get("SELECT changes() AS removed")?.removed !== 1) {
            throw new Error("Could not remove the added meal");
          }
          return true;
        });
        latest = null;
        return removed;
      } catch (error) {
        if (attempted) {
          try {
            // SQLite counts rolled-back local changes. A new transaction proves the old one ended.
            entry.stamp.local = inCurrentDiary(db, "BEGIN", () => diaryWriteStamp(db).local);
          } catch {
            // Keep the original error and the original stamp if the connection cannot be read.
          }
        }
        throw error;
      }
    },
    sync: {
      journal,
      saveMeal: (meal, submissionId) => {
        const prepared = prepareMeal(meal);
        journal.commitLocalProjection({ kind: "meal", id: prepared.id }, submissionId, () => {
          writeMeal(db, prepared, true);
          const persisted = readMeal(db, prepared.id);
          if (!persisted) throw new Error("Could not read the saved meal for sync");
          return { op: "put", content: persisted };
        });
      },
      deleteMeal: (id, submissionId) => {
        const mealId = diaryId(id, "meal ID");
        journal.commitLocalProjection({ kind: "meal", id: mealId }, submissionId, () => {
          db.run("DELETE FROM diary_meals WHERE id = ?", mealId);
          return { op: "delete" };
        });
      },
      tryRebaseMeal: (session, id, submissionId) => {
        const mealId = diaryId(id, "meal ID");
        return journal.tryRebaseStalePut(
          session,
          { kind: "meal", id: mealId },
          submissionId,
          ({ base, draft, server }) => {
            const original = readRebaseMeal(base, mealId);
            const local = readRebaseMeal(draft, mealId);
            const remote = readRebaseMeal(server, mealId);
            if (!original || !local || !remote) return null;
            if (JSON.stringify(readMeal(db, mealId)) !== JSON.stringify(local)) return null;
            const result = reconcileDiaryMeal(original, local, remote);
            const merged = result.status === "merged" ? result.meal : null;
            if (
              !merged ||
              merged.items.some(({ id: itemId }) =>
                db.get("SELECT 1 FROM diary_items WHERE id = ? AND meal_id <> ?", itemId, mealId),
              )
            ) {
              return null;
            }
            return merged;
          },
          (content) => {
            const merged = readRebaseMeal(content, mealId);
            if (!merged) throw new Error("Invalid rebased meal");
            writeMeal(db, prepareMeal(merged), true);
            if (JSON.stringify(readMeal(db, mealId)) !== JSON.stringify(merged)) {
              throw new Error("The rebased meal changed while saving");
            }
          },
        );
      },
      saveWeighIn: (entry, submissionId) => {
        const reading = prepareWeighIn(entry);
        journal.commitLocalProjection({ kind: "weigh-in", id: reading.id }, submissionId, () => {
          writeWeighIn(db, reading);
          const persisted = getWeighIn(db, reading.id);
          if (!persisted) throw new Error("Could not read the saved weigh-in for sync");
          return { op: "put", content: persisted };
        });
      },
      deleteWeighIn: (id, submissionId) => {
        const readingId = diaryId(id, "weigh-in ID");
        journal.commitLocalProjection({ kind: "weigh-in", id: readingId }, submissionId, () => {
          db.run("DELETE FROM diary_weigh_ins WHERE id = ?", readingId);
          return { op: "delete" };
        });
      },
      tryRebaseWeighIn: (session, id, submissionId) => {
        const readingId = diaryId(id, "weigh-in ID");
        return journal.tryRebaseStalePut(
          session,
          { kind: "weigh-in", id: readingId },
          submissionId,
          ({ base, draft, server }) => {
            const original = readRebaseWeighIn(base, readingId);
            const local = readRebaseWeighIn(draft, readingId);
            const remote = readRebaseWeighIn(server, readingId);
            if (
              !original ||
              !local ||
              !remote ||
              JSON.stringify(getWeighIn(db, readingId)) !== JSON.stringify(local)
            ) {
              return null;
            }
            return reconcileDiaryWeighIn(original, local, remote);
          },
          (content) => {
            const merged = readRebaseWeighIn(content, readingId);
            if (!merged) throw new Error("Invalid rebased weigh-in");
            writeWeighIn(db, merged);
            if (JSON.stringify(getWeighIn(db, readingId)) !== JSON.stringify(merged)) {
              throw new Error("The rebased weigh-in changed while saving");
            }
          },
        );
      },
    },
    getMeal: (id) => inCurrentDiary(db, "BEGIN", () => readMeal(db, diaryId(id, "meal ID"))),
    listMeals: (localDay) =>
      inCurrentDiary(db, "BEGIN", () =>
        readMeals(
          db.all(
            `${selectMeals} WHERE meals.local_day = ?
            ORDER BY meals.occurred_at, meals.id, items.position`,
            readDay(localDay),
          ),
        ),
      ),
    listRecentFoods: (firstDay, lastDay) =>
      inCurrentDiary(db, "BEGIN", () =>
        db
          .all(selectRecentFoods, readDay(firstDay), readDay(lastDay))
          .map(({ snapshot, occurred_at }) => {
            readInstant(occurred_at);
            return decodeSnapshot(snapshot).food;
          }),
      ),
    listCapturedPackagedFoodIds: (firstDay, lastDay) =>
      inCurrentDiary(db, "BEGIN", () =>
        db
          .all(
            `SELECT DISTINCT item.snapshot -> '$.food.id.sourceId' AS source_id
            FROM main.diary_meals AS meal
            JOIN main.diary_items AS item ON item.meal_id = meal.id
            WHERE meal.local_day BETWEEN ? AND ?
              AND meal.local_day = date(meal.local_day)
              AND json_extract(item.snapshot, '$.food.id.provider') = 'open-food-facts'
            ORDER BY source_id`,
            readDay(firstDay),
            readDay(lastDay),
          )
          .map(({ source_id }) => {
            if (typeof source_id !== "string") throw new TypeError("Invalid packaged food ID");
            // Decode the JSON string in JS so native SQLite text conversion cannot alter its ID.
            const sourceId: unknown = JSON.parse(source_id);
            return readFoodId({ provider: "open-food-facts", sourceId }).sourceId;
          }),
      ),
    latestMealDay: () =>
      inCurrentDiary(db, "BEGIN", () => {
        const row = db.get("SELECT local_day FROM diary_meals ORDER BY local_day DESC LIMIT 1");
        return row ? readDay(row.local_day) : null;
      }),
    exportPrivateArchive: () =>
      inCurrentDiary(db, "BEGIN", () => {
        const meals = readMeals(
          db.all(`${selectMeals}
          ORDER BY meals.local_day, meals.occurred_at, meals.id, items.position`),
        );
        const source = createPrivateArchive(db, meals);
        const checked = readPrivateArchive(source);
        if (checked.issues.length || checked.meals.issues.length) {
          throw new Error("The private archive could not preserve every diary record");
        }
        return source;
      }),
    previewPrivateArchive: (source) => {
      const archive = readPrivateArchive(source);
      return inCurrentDiary(db, "BEGIN", () => planPrivateRestore(db, archive).preview);
    },
    restorePrivateArchive: (source) => {
      const archive = readPrivateArchive(source);
      return inCurrentDiary(db, "BEGIN IMMEDIATE", () => {
        const { meals, records, preview } = planPrivateRestore(db, archive);
        if (preview.issues.length > 0) return { status: "rejected", preview };
        for (const meal of meals) writeMeal(db, prepareMeal(meal), false);
        if (records) insertPrivateRecords(db, records);
        return {
          status: "restored",
          added: preview.newRecords,
          alreadyPresent: preview.alreadyPresent,
        };
      });
    },
  };
}
