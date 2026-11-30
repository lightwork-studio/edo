import { chmod, mkdir, mkdtemp, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { InvalidSyncSnapshot } from "./sync-store.ts";
import { verifySyncSnapshot } from "./verify-snapshot.ts";

export async function createSyncBackup(source: string, destination: string): Promise<void> {
  const target = resolve(destination);
  const staging = await mkdtemp(join(dirname(target), ".edo-sync-backup-"));
  try {
    const snapshot = join(staging, "snapshot.sqlite");
    {
      using live = new DatabaseSync(resolve(source), { readOnly: true });
      live.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000");
      await backup(live, snapshot);
    }
    {
      using copy = new DatabaseSync(snapshot);
      copy.exec("PRAGMA journal_mode = DELETE");
    }
    await chmod(snapshot, 0o600);
    await verifySyncSnapshot(snapshot);

    // Reserving a directory lets concurrent calls fail without replacing a backup.
    await mkdir(target, { mode: 0o700 });
    try {
      await rename(snapshot, join(target, "snapshot.sqlite"));
    } catch (error) {
      // Remove the reservation only if it is still empty.
      await rmdir(target).catch(() => undefined);
      throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const [source, destination, ...extra] = process.argv.slice(2);
    if (!source || !destination || extra.length) {
      throw new InvalidSyncSnapshot("Usage: create-backup <live database> <new backup directory>");
    }
    await createSyncBackup(source, destination);
    console.log("Verified sync backup created");
  } catch (error) {
    console.error(
      error instanceof InvalidSyncSnapshot ? error.message : "Could not create the sync backup",
    );
    process.exitCode = 1;
  }
}
