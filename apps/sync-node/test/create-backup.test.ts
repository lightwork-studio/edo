import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decodeSubmission, negotiateHello, type Submission, syncScope } from "@edo/contract";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createSyncBackup } from "../src/create-backup.ts";
import { applyRecordContent } from "../src/record-projection.ts";
import { openSyncStore, type SyncStore } from "../src/sync-store.ts";
import { verifySyncSnapshot } from "../src/verify-snapshot.ts";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "edo-sync-backup-test-"));
});

afterEach(async () => {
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

test("exports a verified standalone backup while the WAL source stays writable", async () => {
  const live = join(directory, "live.sqlite");
  const target = join(directory, "saved");
  const filename = join(target, "snapshot.sqlite");
  using writer = openSyncStore(live, { applyContent: applyRecordContent });
  {
    using connection = new DatabaseSync(live);
    connection.exec("PRAGMA journal_mode = WAL");
  }
  writer.createAccount("account", "lineage");
  const first = weighIn("first", "submit-first");
  const firstReceipt = push(writer, first);

  const saving = createSyncBackup(live, target);
  await new Promise<void>((done) => setImmediate(done));
  expect(push(writer, weighIn("during", "submit-during")).results).toMatchObject([
    { status: "accepted", revision: 2 },
  ]);
  await saving;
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
    expect([1, 2]).toContain(revision);
    expect(snapshot.prepare("SELECT record_id FROM sync_records ORDER BY revision").all()).toEqual(
      revision === 1 ? [{ record_id: "first" }] : [{ record_id: "first" }, { record_id: "during" }],
    );
  }
  using reopened = openSyncStore(filename, { applyContent: applyRecordContent });
  expect(reopened.history("account")?.lineage).toBe("lineage");
  expect(push(reopened, first)).toEqual(firstReceipt);
  expect(writer.history("account")?.revision).toBe(3);
});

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
