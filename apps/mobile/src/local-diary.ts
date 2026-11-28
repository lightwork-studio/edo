import { createDiaryItem } from "@edo/core";
import { type OpenDiaryOptions, openDiary } from "@edo/storage";
import { File, Paths } from "expo-file-system";
import { moveAsync } from "expo-file-system/legacy";
import { backupDatabaseAsync, deleteDatabaseAsync, openDatabaseAsync } from "expo-sqlite";
import { recentPackagedDays, retainedProducts } from "./barcode";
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
    const marker = new File(Paths.document, "edo-native-retained-packaged-ids");
    if (!marker.exists) {
      const food = {
        id: { provider: "open-food-facts", sourceId: "synthetic-juice" },
        release: "native-fixture",
        name: "Carrot juice",
        preparation: "as-sold",
        nutrition: {
          basis: "per-100-ml",
          nutrients: { kcal: 41, proteinG: 0, availableCarbohydratesG: 10, fatG: 0, fiberG: 0 },
        },
      } as const;
      const today = localDay(new Date());
      const capturedDay = addDays(today, -4);
      const occurredAt = calendarDate(capturedDay).setUTCHours(12);
      diary.saveMeal({
        id: "retained-reference-meal",
        localDay: capturedDay,
        occurredAt,
        items: [createDiaryItem("retained-reference-item", food, { amount: 100, unit: "ml" })],
      });
      const sample = db.getFirstSync<{ snapshot: string }>(
        "SELECT snapshot FROM main.diary_items WHERE id = ?",
        "retained-reference-item",
      );
      if (!sample) throw new Error("Expected a synthetic capture");
      diary.setFavorite(
        { provider: "open-food-facts", sourceId: "retained-fixture-favorite" },
        true,
      );
      db.withTransactionSync(() => {
        db.runSync(
          `WITH RECURSIVE sequence(n) AS (
             VALUES (1) UNION ALL SELECT n + 1 FROM sequence WHERE n < 1250
           )
           INSERT INTO main.diary_meals (id, local_day, occurred_at)
           SELECT 'retention-meal-' || n, ?, ? + n FROM sequence`,
          capturedDay,
          occurredAt,
        );
        db.runSync(
          `WITH RECURSIVE sequence(n) AS (
             VALUES (0) UNION ALL SELECT n + 1 FROM sequence WHERE n < 9999
           )
           INSERT INTO main.diary_items (id, meal_id, position, snapshot)
           SELECT 'retention-item-' || n, 'retention-meal-' || (n / 8 + 1), n % 8,
             json_set(?, '$.food.id.provider',
                      CASE WHEN n % 3 = 0 THEN 'open-food-facts' ELSE 'bls' END,
                      '$.food.id.sourceId', 'retention-source-' || (n % 241))
           FROM sequence`,
          sample.snapshot,
        );
      });
      function previousRetainedIds() {
        const ids = new Set(
          diary
            .listFavorites()
            .filter(({ provider }) => provider === "open-food-facts")
            .map(({ sourceId }) => sourceId),
        );
        for (const day of recentPackagedDays(today)) {
          for (const { items } of diary.listMeals(day)) {
            for (const { food } of items) {
              if (food.id.provider === "open-food-facts") ids.add(food.id.sourceId);
            }
          }
        }
        return [...ids];
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const before = performance.now();
        const previous = previousRetainedIds();
        const previousMs = performance.now() - before;
        const started = performance.now();
        const projected = retainedProducts(diary, today);
        const projectedMs = performance.now() - started;
        if (
          JSON.stringify(previous.sort()) !== JSON.stringify(projected.sort()) ||
          !projected.includes("synthetic-juice")
        ) {
          throw new Error("Packaged retention changed on real SQLite");
        }
        console.info(
          `EDO_PACKAGED_RETENTION count=${projected.length} previous=${previousMs.toFixed(2)} projected=${projectedMs.toFixed(2)}`,
        );
      }
      marker.create();
    }
    return {
      diary,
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
