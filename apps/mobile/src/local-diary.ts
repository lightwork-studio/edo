import { createDiaryItem, type Food } from "@edo/core";
import { type OpenDiaryOptions, openDiary } from "@edo/storage";
import { File, Paths } from "expo-file-system";
import { moveAsync } from "expo-file-system/legacy";
import { backupDatabaseAsync, deleteDatabaseAsync, openDatabaseAsync } from "expo-sqlite";
import { addDays, calendarDate, localDay } from "./diary-view";
import { connectionFor } from "./local-sqlite";

const diaryName = "edo-diary.db";
let pendingOpen = Promise.resolve();

const backupBeforeMigration: OpenDiaryOptions["backupBeforeMigration"] = async (
  version,
  verify,
) => {
  const sourceDatabase = await openDatabaseAsync(diaryName, { useNewConnection: true });
  try {
    const sourceUri = `file://${sourceDatabase.databasePath.split("/").map(encodeURIComponent).join("/")}`;
    const directory = new File(sourceUri).parentDirectory;
    // The diary migration holds its write lock, so no other backup can own these partial copies.
    for (const entry of directory.list()) {
      if (
        entry instanceof File &&
        /^\.edo-diary-v\d+-[0-9a-f]{32}\.db\.partial$/.test(entry.name)
      ) {
        await deleteDatabaseAsync(entry.name);
      }
    }
    const identity = await sourceDatabase.getFirstAsync<{ id: string }>(
      "SELECT lower(hex(randomblob(16))) AS id",
    );
    if (!identity || !/^[0-9a-f]{32}$/.test(identity.id)) {
      throw new Error("Could not generate a diary backup name");
    }
    const backupName = `edo-diary-v${version}-${identity.id}.db`;
    const stagedName = `.${backupName}.partial`;
    const staged = new File(directory, stagedName);
    const published = new File(directory, backupName);
    if (staged.exists || published.exists) {
      throw new Error("Diary backup destination is already in use");
    }
    try {
      const destDatabase = await openDatabaseAsync(stagedName, { useNewConnection: true });
      try {
        await backupDatabaseAsync({ sourceDatabase, destDatabase });
        const journal = await destDatabase.getFirstAsync<{ journal_mode: string }>(
          "PRAGMA journal_mode = DELETE",
        );
        if (journal?.journal_mode !== "delete") throw new Error("Diary backup must be standalone");
        verify(connectionFor(destDatabase));
      } finally {
        await destDatabase.closeAsync();
      }
      // For local files the native legacy move renames in place, including on Android 7.
      await moveAsync({ from: staged.uri, to: published.uri });
    } catch (error) {
      await deleteDatabaseAsync(stagedName).catch(() => undefined);
      throw error;
    }
  } finally {
    await sourceDatabase.closeAsync();
  }
};

async function openLocalDiaryConnection() {
  const db = await openDatabaseAsync(diaryName, { useNewConnection: true });
  try {
    const diary = await openDiary({ connection: connectionFor(db), backupBeforeMigration });
    const marker = new File(Paths.document, "edo-recent-search-fixture");
    if (!marker.exists) {
      const today = localDay(new Date());
      for (const [offset, name] of [[-3, "Earlier drink"], [-2, "Äpfel-Molke"]] as const) {
        const localDay = addDays(today, offset);
        const food: Food = {
          id: { provider: "local", sourceId: "recent-drink-fixture" },
          name,
          release: null,
          preparation: "prepared",
          nutrition: {
            basis: "per-100-ml",
            nutrients: { kcal: 41, proteinG: 2, availableCarbohydratesG: 6, fatG: 1, fiberG: null },
          },
        };
        diary.saveMeal({
          id: `recent-fixture-meal-${offset}`,
          localDay,
          occurredAt: calendarDate(localDay).setUTCHours(12),
          utcOffsetMinutes: 0,
          items: [createDiaryItem(`recent-fixture-item-${offset}`, food, { amount: 150, unit: "ml" })],
        });
      }
      const sample = db.getFirstSync<{ snapshot: string }>(
        "SELECT snapshot FROM main.diary_items WHERE id = ?",
        "recent-fixture-item--2",
      );
      if (!sample) throw new Error("Missing the synthetic captured food");
      const denseDay = addDays(today, -9);
      const occurredAt = calendarDate(denseDay).setUTCHours(12);
      db.withTransactionSync(() => {
        db.runSync(
          `WITH RECURSIVE index_range(n) AS (
             VALUES (1) UNION ALL SELECT n + 1 FROM index_range WHERE n < 10000
           )
           INSERT INTO main.diary_meals (id, local_day, occurred_at, utc_offset_minutes)
           SELECT 'projection-fixture-meal-' || n, ?, ? + n, 0 FROM index_range`,
          denseDay,
          occurredAt,
        );
        db.runSync(
          `WITH RECURSIVE index_range(n) AS (
             VALUES (1) UNION ALL SELECT n + 1 FROM index_range WHERE n < 10000
           )
           INSERT INTO main.diary_items (id, meal_id, position, snapshot)
           SELECT 'projection-fixture-item-' || n, 'projection-fixture-meal-' || n, 0,
             json_set(?, '$.food.id.sourceId', 'projection-fixture-food-' || (n % 251),
               '$.food.name', 'Dense import sample ' || n)
           FROM index_range`,
          sample.snapshot,
        );
      });
      marker.create();
    }
    return {
      diary: {
        ...diary,
        listRecentFoods(firstDay: string, lastDay: string) {
          const started = performance.now();
          const foods = diary.listRecentFoods(firstDay, lastDay);
          console.info(`EDO_RECENT_NATIVE count=${foods.length} ms=${(performance.now() - started).toFixed(2)}`);
          return foods;
        },
      },
      newId() {
        const row = db.getFirstSync<{ id: string }>("SELECT lower(hex(randomblob(16))) AS id");
        if (!row) throw new Error("Could not allocate a diary ID");
        return row.id;
      },
      close: () => db.closeAsync(),
    };
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}

/** Serialize opens while a migration waits for its backup and return an owned handle to each caller. */
export function openLocalDiary() {
  const opened = pendingOpen.then(openLocalDiaryConnection);
  pendingOpen = opened.then(
    () => undefined,
    () => undefined,
  );
  return opened;
}
