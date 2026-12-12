import { spawnSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { decodeSubmission, negotiateHello, type Submission, syncScope } from "@edo/contract";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSyncBackup } from "../src/create-backup.ts";
import { applyRecordContent } from "../src/record-projection.ts";
import { openSyncStore, type SyncStore } from "../src/sync-store.ts";
import { verifySyncSnapshot } from "../src/verify-snapshot.ts";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, mkdir: vi.fn(fs.mkdir) };
});

vi.mock("node:sqlite", async (original) => {
  const sqlite = await original<typeof import("node:sqlite")>();
  return { ...sqlite, backup: vi.fn(sqlite.backup) };
});

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "edo-sync-backup-test-"));
});

afterEach(async () => {
  vi.clearAllMocks();
  await rm(directory, { recursive: true, force: true });
});

function weighIn(id: string, submissionId: string): Submission {
  return decodeSubmission({
    id,
    kind: "weigh-in",
    op: "put",
    submissionId,
    baseRevision: null,
    content: { id, localDay: "2026-11-27", occurredAt: Date.parse("2026-11-27T12:00Z"), kg: 80 },
  });
}

function push(store: SyncStore, submission: Submission) {
  const history = store.history("account");
  if (!history) throw new Error("Missing backup fixture account");
  const reply = negotiateHello({ releases: ["0.1"], features: ["write-records"] }, history);
  if (reply.status !== "ready") throw new Error("Could not negotiate a backup fixture connection");
  return store.push("account", reply.session, {
    ...syncScope(reply.session),
    submissions: [submission],
  });
}

test.each(["DELETE", "WAL"])("exports a consistent backup during a real %s write", async (mode) => {
  const live = join(directory, "live.sqlite");
  const target = join(directory, "saved");
  const filename = join(target, "snapshot.sqlite");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  {
    using connection = new DatabaseSync(live);
    connection.exec(`PRAGMA journal_mode = ${mode}`);
    expect(connection.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe(mode.toLowerCase());
  }
  writer.createAccount("account", "lineage");
  const first = weighIn("first", "submit-first");
  const firstReceipt = push(writer, first);

  const realBackup = (await vi.importActual<typeof import("node:sqlite")>("node:sqlite")).backup;
  let during: ReturnType<typeof push> | undefined;
  vi.mocked(backup).mockImplementationOnce((source, destination) =>
    realBackup(source, destination, {
      rate: 1,
      progress({ remainingPages }) {
        if (remainingPages > 0 && !during) {
          during = push(writer, weighIn("during", "submit-during"));
        }
      },
    }),
  );
  await createSyncBackup(live, target);
  expect(during?.results).toMatchObject([{ status: "accepted", revision: 2 }]);
  expect(push(writer, weighIn("after", "submit-after")).results).toMatchObject([
    { status: "accepted", revision: 3 },
  ]);
  await verifySyncSnapshot(filename);
  expect(await readdir(target)).toEqual(["snapshot.sqlite"]);
  expect((await stat(filename)).nlink).toBe(1);
  if (process.platform !== "win32") {
    expect((await stat(target)).mode & 0o777).toBe(0o700);
    expect((await stat(filename)).mode & 0o777).toBe(0o600);
  }

  {
    using snapshot = new DatabaseSync(filename, { readOnly: true });
    expect(snapshot.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("delete");
    const revision = snapshot
      .prepare("SELECT revision FROM sync_accounts WHERE account_binding = 'account'")
      .get()?.revision;
    expect(revision).toBe(2);
    expect(snapshot.prepare("SELECT record_id FROM sync_records ORDER BY revision").all()).toEqual([
      { record_id: "first" },
      { record_id: "during" },
    ]);
  }
  using reopened = openSyncStore(filename, { applyContent: applyRecordContent });
  expect(reopened.history("account")?.lineage).toBe("lineage");
  expect(push(reopened, first)).toEqual(firstReceipt);
  expect(writer.history("account")?.revision).toBe(3);
});

test("rejects oversized raw records before either CLI fills the Node heap", async () => {
  const live = join(directory, "live.sqlite");
  const target = join(directory, "saved");
  {
    using writer = openSyncStore(live, { applyContent: applyRecordContent });
    writer.createAccount("account", "lineage");
    expect(push(writer, weighIn("first", "submit-first")).results).toMatchObject([
      { status: "accepted", revision: 1 },
    ]);
  }
  {
    using db = new DatabaseSync(live);
    // Whitespace keeps the JSON valid and leaves its compact form unchanged.
    db.prepare("UPDATE sync_records SET content = content || printf('%*s', ?, '')").run(
      40 * 1024 * 1024,
    );
    expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
  }
  const before = await readFile(live);
  for (const [command, ...args] of [
    ["verify-snapshot", live],
    ["create-backup", live, target],
  ]) {
    const entry = fileURLToPath(new URL(`../src/${command}.ts`, import.meta.url));
    const result = spawnSync(
      process.execPath,
      ["--max-old-space-size=32", "--disable-warning=ExperimentalWarning", entry, ...args],
      { cwd: directory, encoding: "utf8", timeout: 10_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe("A stored record exceeds the pull page limit");
  }
  expect((await readFile(live)).equals(before)).toBe(true);
  expect(await readdir(directory)).toEqual(["live.sqlite"]);
}, 25_000);

test("reserves one destination across simultaneous backups and leaves the winner usable", async () => {
  const live = join(directory, "live.sqlite");
  const target = join(directory, "saved");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  writer.createAccount("account", "lineage");
  const attempts = await Promise.allSettled([
    createSyncBackup(live, target),
    createSyncBackup(live, target),
  ]);
  expect(attempts.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(attempts.find(({ status }) => status === "rejected")).toMatchObject({
    reason: { code: "EEXIST" },
  });
  expect((await readdir(directory)).sort()).toEqual(["live.sqlite", "saved"]);
  await verifySyncSnapshot(join(target, "snapshot.sqlite"));
});

test("cleans up a failed copy before reserving the destination", async () => {
  const live = join(directory, "unrelated.sqlite");
  const target = join(directory, "saved");
  {
    using unrelated = new DatabaseSync(live);
    unrelated.exec("CREATE TABLE unrelated (message TEXT)");
  }
  await expect(createSyncBackup(live, target)).rejects.toThrow();
  expect(await readdir(directory)).toEqual(["unrelated.sqlite"]);

  await writeFile(target, "existing file");
  using writer = openSyncStore(join(directory, "live.sqlite"), {
    applyContent: applyRecordContent,
  });
  writer.createAccount("account", "lineage");
  await expect(createSyncBackup(join(directory, "live.sqlite"), target)).rejects.toMatchObject({
    code: "EEXIST",
  });
  expect(await readFile(target, "utf8")).toBe("existing file");
});

test("follows filesystem paths before resolving a parent traversal", async () => {
  const logical = join(directory, "logical");
  const physical = join(directory, "physical");
  const child = join(physical, "child");
  await mkdir(logical);
  await mkdir(child, { recursive: true });
  const link = join(logical, "current");
  await symlink(child, link, "dir");
  for (const [root, lineage] of [
    [logical, "other"],
    [physical, "wanted"],
  ] as const) {
    using writer = openSyncStore(join(root, "live.sqlite"), { applyContent: applyRecordContent });
    writer.createAccount("account", lineage);
  }

  await createSyncBackup(`${link}/../live.sqlite`, `${link}/../saved`);
  using snapshot = openSyncStore(join(physical, "saved", "snapshot.sqlite"), {
    applyContent: applyRecordContent,
  });
  expect(snapshot.history("account")?.lineage).toBe("wanted");
  expect(await readdir(logical)).toEqual(["current", "live.sqlite"]);
});

test("rejects a hard link that would hide committed WAL data", async () => {
  const live = join(directory, "live.sqlite");
  const alias = join(directory, "alias.sqlite");
  const target = join(directory, "saved");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  writer.createAccount("first", "first-lineage");
  {
    using connection = new DatabaseSync(live);
    connection.exec("PRAGMA journal_mode = WAL");
  }
  writer.createAccount("second", "second-lineage");
  await link(live, alias);

  await expect(createSyncBackup(alias, target)).rejects.toThrow(
    "Use the regular sync database file with a single link",
  );
  await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  await rm(alias);
  await createSyncBackup(live, target);
  using snapshot = openSyncStore(join(target, "snapshot.sqlite"), {
    applyContent: applyRecordContent,
  });
  expect(snapshot.history("second")?.lineage).toBe("second-lineage");
});

test("keeps SQLite's live sidecar names available for the running store", async () => {
  const live = join(directory, "live.sqlite");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  writer.createAccount("account", "lineage");
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    const target = live + suffix;
    await expect(createSyncBackup(live, target)).rejects.toThrow(
      "Choose a backup directory outside the live database sidecar paths",
    );
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(push(writer, weighIn("after", "submit-after")).results).toMatchObject([
    { status: "accepted", revision: 1 },
  ]);
});

test("preserves a previous backup when a symlink replaces the reserved path", async () => {
  const realMkdir = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"))
    .mkdir;
  const live = join(directory, "live.sqlite");
  const previous = join(directory, "previous");
  const target = join(directory, "target");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  writer.createAccount("account", "current");
  const oldLive = join(directory, "old.sqlite");
  {
    using oldWriter = openSyncStore(oldLive, { applyContent: applyRecordContent });
    oldWriter.createAccount("account", "previous");
  }
  await createSyncBackup(oldLive, previous);
  const snapshot = join(previous, "snapshot.sqlite");
  const before = await readFile(snapshot);

  vi.mocked(mkdir).mockImplementationOnce(async () => {
    await realMkdir(target);
    await rmdir(target);
    await symlink(previous, target, "dir");
  });
  await expect(createSyncBackup(live, target)).rejects.toThrow();
  expect((await readFile(snapshot)).equals(before)).toBe(true);
  await verifySyncSnapshot(snapshot);
});

test("refuses to publish a replacement for the staged file after verification", async () => {
  const realMkdir = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"))
    .mkdir;
  const live = join(directory, "live.sqlite");
  const target = join(directory, "target");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  writer.createAccount("account", "lineage");
  vi.mocked(mkdir).mockImplementationOnce(async () => {
    await realMkdir(target);
    const name = (await readdir(directory)).find((entry) => entry.startsWith(".edo-sync-backup-"));
    if (!name) throw new Error("Backup staging directory was missing");
    const snapshot = join(directory, name, "snapshot.sqlite");
    await rm(snapshot);
    await writeFile(snapshot, "unverified replacement");
  });

  await expect(createSyncBackup(live, target)).rejects.toThrow(
    "The staged sync backup changed before publication",
  );
  expect(await readdir(target)).toEqual([]);
});
