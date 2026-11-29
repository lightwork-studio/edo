import { createDiaryItem, manualNutritionTarget } from "@edo/core";
import { type OpenDiaryOptions, openDiary } from "@edo/storage";
import { File } from "expo-file-system";
import { moveAsync } from "expo-file-system/legacy";
import { backupDatabaseAsync, deleteDatabaseAsync, openDatabaseAsync } from "expo-sqlite";
import { addDays, localDay, mondayOf } from "./diary-view";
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
    if (!diary.getMeal("week-a11y-current")) {
      const today = localDay(new Date());
      const previousMonday = addDays(mondayOf(today), -7);
      const entries = [
        { id: "week-a11y-known", day: previousMonday, kcal: 2080 },
        { id: "week-a11y-excess", day: addDays(previousMonday, 1), kcal: 2150.5 },
        { id: "week-a11y-zero", day: addDays(previousMonday, 3), kcal: 0 },
        { id: "week-a11y-unknown", day: addDays(previousMonday, 4), kcal: null },
        { id: "week-a11y-current", day: today, kcal: 1064 },
      ];
      diary.saveNutritionTarget({
        id: "week-a11y-target",
        effectiveDay: previousMonday,
        configuredAt: Date.parse(`${previousMonday}T09:00:00Z`),
        mode: "manual",
        target: manualNutritionTarget({ kcal: 2150, proteinG: 150, fatG: 65 }),
      });
      for (const { id, day, kcal } of entries) {
        const item = createDiaryItem(
          `${id}-item`,
          {
            id: { provider: "local", sourceId: id },
            release: "week-a11y-fixture",
            name: "Week strip test item",
            preparation: "unknown",
            nutrition: {
              basis: "per-portion",
              nutrients: {
                kcal,
                proteinG: null,
                availableCarbohydratesG: null,
                fatG: null,
                fiberG: null,
              },
            },
          },
          { amount: 1, unit: "portion" },
        );
        diary.saveMeal({
          id,
          localDay: day,
          occurredAt: Date.parse(`${day}T12:00:00Z`),
          items: [item],
        });
      }
    } else {
      console.info("EDO_WEEK_STRIP_EXISTING_DIARY");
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
