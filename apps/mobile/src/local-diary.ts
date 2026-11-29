import { type OpenDiaryOptions, openDiary } from "@edo/storage";
import { File } from "expo-file-system";
import { moveAsync } from "expo-file-system/legacy";
import { backupDatabaseAsync, deleteDatabaseAsync, openDatabaseAsync } from "expo-sqlite";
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
    const connection = connectionFor(db);
    const diary = await openDiary({ connection, backupBeforeMigration });
    if (connection.get("SELECT 1 FROM edo_sync_binding LIMIT 1")) {
      console.info("EDO_NATIVE_TARGET_REVIEW_REOPENED");
    } else {
      const key = { kind: "nutrition-target", id: "native-target-review" };
      const phone = {
        id: key.id,
        effectiveDay: "2026-11-04",
        configuredAt: Date.UTC(2026, 10, 3, 23, 30, 0, 3),
        mode: "manual",
        target: { kcal: 2150.125, proteinG: 125.03125, fatG: 0, availableCarbohydratesG: 412.5 },
      };
      const account = {
        ...key,
        revision: 3,
        state: "live",
        content: {
          id: key.id,
          effectiveDay: "2026-11-05",
          configuredAt: Date.UTC(2026, 10, 4, 23, 30, 0, 4),
          mode: "calculated",
          target: { kcal: 2020.5, proteinG: 120.125, fatG: 50, availableCarbohydratesG: 272.5 },
        },
      };
      const submission = {
        ...key,
        op: "put",
        baseRevision: 1,
        submissionId: "target-fixture-earlier",
        content: { ...phone, effectiveDay: "2026-11-03" },
      };
      const record = {
        key,
        baseRevision: 1,
        base: null,
        pending: { op: "put", submissionId: "target-fixture-latest", content: phone },
        attempt: null,
        blocked: {
          submission,
          result: {
            status: "conflict",
            reason: "stale",
            submissionId: submission.submissionId,
            current: { ...key, revision: 2, state: "unavailable" },
          },
        },
      };
      db.withTransactionSync(() => {
        connection.exec(`INSERT INTO edo_sync_binding
          VALUES (1, 'https://example.test', 'fixture-account', 'fixture-lineage', 3, 3)`);
        connection.run(
          "INSERT INTO edo_sync_outbox VALUES (?, ?, NULL, NULL, ?)",
          key.kind,
          key.id,
          JSON.stringify(record),
        );
        connection.run(
          "INSERT INTO edo_sync_remote VALUES (?, ?, ?, ?)",
          key.kind,
          key.id,
          account.revision,
          JSON.stringify(account),
        );
      });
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
