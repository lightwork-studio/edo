import { chmod, lstat, mkdir, mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { InvalidSyncSnapshot } from "./sync-store.ts";
import { verifySyncSnapshot } from "./verify-snapshot.ts";

async function syncPath(path: string): Promise<void> {
  await using file = await open(path, "r");
  await file.sync();
}

export async function createSyncBackup(source: string, destination: string): Promise<void> {
  const livePath = await realpath(source);
  const selected = await lstat(livePath, { bigint: true });
  if (!selected.isFile() || selected.nlink !== 1n) {
    throw new InvalidSyncSnapshot("Use the regular sync database file with a single link");
  }
  const parent = await realpath(dirname(destination));
  const target = join(parent, basename(destination));
  if (["-journal", "-wal", "-shm"].some((suffix) => target === livePath + suffix)) {
    throw new InvalidSyncSnapshot(
      "Choose a backup directory outside the live database sidecar paths",
    );
  }
  const staging = await mkdtemp(join(parent, ".edo-sync-backup-"));
  let published = false;
  try {
    const snapshot = join(staging, "snapshot.sqlite");
    {
      using live = new DatabaseSync(livePath, { readOnly: true });
      live.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 1000");
      await backup(live, snapshot);
    }
    const live = await lstat(livePath, { bigint: true });
    if (live.dev !== selected.dev || live.ino !== selected.ino || live.nlink !== 1n) {
      throw new InvalidSyncSnapshot("The live sync database path changed during the backup");
    }
    {
      using copy = new DatabaseSync(snapshot);
      copy.exec("PRAGMA journal_mode = DELETE");
    }
    await chmod(snapshot, 0o600);
    const verified = await lstat(snapshot, { bigint: true });
    await verifySyncSnapshot(snapshot);
    await syncPath(snapshot);
    await syncPath(staging);

    // Rename the directory so a nonempty reservation or a symlink cannot redirect the snapshot.
    await mkdir(target, { mode: 0o700 });
    const current = await lstat(snapshot, { bigint: true });
    if (
      current.dev !== verified.dev ||
      current.ino !== verified.ino ||
      current.size !== verified.size ||
      current.mtimeNs !== verified.mtimeNs ||
      current.ctimeNs !== verified.ctimeNs
    ) {
      throw new InvalidSyncSnapshot("The staged sync backup changed before publication");
    }
    await rename(staging, target);
    published = true;
    await syncPath(parent);
  } finally {
    if (!published) await rm(staging, { recursive: true, force: true });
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
