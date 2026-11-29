import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Change, Submission } from "@edo/contract";
import { expect, test } from "vitest";
import { applyRecordContent } from "../../../apps/sync-node/src/record-projection.ts";
import { createHealthServer } from "../../../apps/sync-node/src/server.ts";
import { openSyncStore, type SyncStore } from "../../../apps/sync-node/src/sync-store.ts";
import { createSyncClient, installSyncJournal, openSyncJournal } from "../src/index.ts";

const key = { kind: "weigh-in", id: "morning-weight" } as const;
const weight = (kg: number) => ({
  id: key.id,
  localDay: "2026-11-27",
  occurredAt: Date.parse("2026-11-27T07:00:00Z"),
  kg,
});

function diary(file: string, fresh: boolean) {
  const sqlite = new DatabaseSync(file);
  const connection = {
    exec: (sql: string) => sqlite.exec(sql),
    run: (sql: string, ...parameters: (string | number | null)[]) => {
      sqlite.prepare(sql).run(...parameters);
    },
    get: (sql: string, ...parameters: (string | number | null)[]) =>
      sqlite.prepare(sql).get(...parameters),
    all: (sql: string, ...parameters: (string | number | null)[]) =>
      sqlite.prepare(sql).all(...parameters),
  };
  if (fresh) {
    sqlite.exec("CREATE TABLE diary_fixture (id TEXT PRIMARY KEY, kg REAL NOT NULL) STRICT");
    installSyncJournal(connection);
  }
  const set = (kg: number): undefined => {
    connection.run("INSERT OR REPLACE INTO diary_fixture VALUES (?, ?)", key.id, kg);
  };
  const remove = (): undefined => {
    connection.run("DELETE FROM diary_fixture WHERE id = ?", key.id);
  };
  return {
    journal: openSyncJournal(connection),
    set,
    remove,
    get: () => connection.get("SELECT kg FROM diary_fixture WHERE id = ?", key.id)?.kg ?? null,
    receive(change: Change): undefined {
      if (change.kind !== key.kind || change.id !== key.id) throw new Error("Unexpected record");
      if (change.state === "deleted") return remove();
      if (change.state !== "live" || typeof change.content.kg !== "number") {
        throw new Error("Unexpected weigh-in change");
      }
      return set(change.content.kg);
    },
    integrity: () => sqlite.prepare("PRAGMA integrity_check").get(),
    [Symbol.dispose]: () => sqlite.close(),
  };
}

async function listen(store: SyncStore, port = 0) {
  const server = createHealthServer({
    sync: {
      store,
      authorize(request) {
        const token = request.headers.authorization;
        if (token === "Bearer phone" || token === "Bearer tablet") {
          return { accountBinding: "account", sessionKey: token };
        }
        if (token === "Bearer neighbour") {
          return { accountBinding: "neighbour", sessionKey: token };
        }
        return null;
      },
    },
  });
  // The restarted server keeps the origin. Do not reuse a pooled connection to the old one.
  server.maxRequestsPerSocket = 1;
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  return { server, origin: `http://127.0.0.1:${address.port}`, port: address.port };
}

test("a stale edit stays local after a deletion whose response was lost across a server restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "edo-tombstone-restart-"));
  const accountFile = join(root, "account.sqlite");
  const phoneFile = join(root, "phone.sqlite");
  const tabletFile = join(root, "tablet.sqlite");
  const device = (name: string, origin: string, loseDeleteReply = false) =>
    createSyncClient({
      origin,
      allowLoopbackHttp: true,
      authorization: () => `Bearer ${name}`,
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (!loseDeleteReply || !new URL(String(input)).pathname.endsWith("/sync/push")) {
          return response;
        }
        // The server commits the deletion. The reply is lost before the phone reads it.
        await response.arrayBuffer();
        throw new TypeError("The fixture lost the committed reply");
      },
    });
  try {
    let port: number;
    let lostDelete: Submission[] = [];
    {
      using store = openSyncStore(accountFile, { applyContent: applyRecordContent });
      store.createAccount("account", "shared-history");
      store.createAccount("neighbour", "shared-history");
      const first = await listen(store);
      port = first.port;
      await using _server = first.server;
      using phone = diary(phoneFile, true);
      using tablet = diary(tabletFile, true);
      const phoneClient = device("phone", first.origin);
      const tabletClient = device("tablet", first.origin);
      const phoneSession = await phoneClient.connect();
      const tabletSession = await tabletClient.connect();
      phone.journal.bind(phoneSession);
      tablet.journal.bind(tabletSession);

      phone.journal.commitLocal(
        key,
        { op: "put", submissionId: "weigh", content: weight(74) },
        () => phone.set(74),
      );
      const created = await phoneClient.push(phoneSession, phone.journal.prepare(phoneSession));
      phone.journal.applyResults(phoneSession, created, phone.receive);
      tablet.journal.applyPage(
        tabletSession,
        0,
        await tabletClient.pull(tabletSession, 0),
        tablet.receive,
      );
      expect(tablet.get()).toBe(74);

      // The tablet corrects the value offline while the phone deletes the record.
      tablet.journal.commitLocal(
        key,
        { op: "put", submissionId: "tablet-fix", content: weight(80) },
        () => tablet.set(80),
      );
      const lossyPhone = device("phone", first.origin, true);
      const lossySession = await lossyPhone.connect(phone.journal.history() ?? undefined);
      phone.journal.bind(lossySession);
      phone.journal.commitLocal(key, { op: "delete", submissionId: "phone-delete" }, phone.remove);
      lostDelete = phone.journal.prepare(lossySession);
      await expect(lossyPhone.push(lossySession, lostDelete)).rejects.toMatchObject({
        code: "unavailable",
      });
      expect(store.history("account")?.revision).toBe(2);
      expect(phone.journal.queued()).toMatchObject([{ attempt: { submissionId: "phone-delete" } }]);
    }

    // Both the server and the devices reopen their SQLite files.
    using store = openSyncStore(accountFile, { applyContent: applyRecordContent });
    const restarted = await listen(store, port);
    await using _server = restarted.server;
    expect(restarted.origin).toBe(`http://127.0.0.1:${port}`);
    using phone = diary(phoneFile, false);
    using tablet = diary(tabletFile, false);
    const phoneClient = device("phone", restarted.origin);
    const tabletClient = device("tablet", restarted.origin);

    const phoneSession = await phoneClient.connect(phone.journal.history() ?? undefined);
    phone.journal.bind(phoneSession);
    const replay = phone.journal.prepare(phoneSession);
    expect(replay).toEqual(lostDelete);
    const replayed = await phoneClient.push(phoneSession, replay);
    expect(replayed.results).toEqual([
      { status: "accepted", submissionId: "phone-delete", revision: 2 },
    ]);
    phone.journal.applyResults(phoneSession, replayed, phone.receive);
    expect(phone.journal.queued()).toEqual([]);
    expect(phone.get()).toBeNull();
    expect(store.history("account")?.revision).toBe(2);

    const tabletSession = await tabletClient.connect(tablet.journal.history() ?? undefined);
    tablet.journal.bind(tabletSession);
    const stale = tablet.journal.prepare(tabletSession);
    expect(stale).toMatchObject([{ submissionId: "tablet-fix", op: "put", baseRevision: 1 }]);
    const refused = await tabletClient.push(tabletSession, stale);
    expect(refused.results).toMatchObject([
      {
        status: "conflict",
        reason: "deleted",
        submissionId: "tablet-fix",
        current: { kind: key.kind, id: key.id, state: "deleted", revision: 2 },
      },
    ]);
    tablet.journal.applyResults(tabletSession, refused, tablet.receive);
    expect(store.history("account")?.revision).toBe(2);
    expect(store.readWeighIn("account", key.id)).toBeNull();
    // The tombstone does not reach a different account that shares the lineage name.
    const neighbour = device("neighbour", restarted.origin);
    const neighbourSession = await neighbour.connect();
    expect(neighbourSession).toMatchObject({ revision: 0, lineage: "shared-history" });
    expect((await neighbour.pull(neighbourSession, 0)).changes).toEqual([]);

    // The tablet keeps its value and reviews it against the pulled deletion.
    tablet.journal.applyPage(
      tabletSession,
      1,
      await tabletClient.pull(tabletSession, 1),
      tablet.receive,
    );
    expect(tablet.get()).toBe(80);
    expect(tablet.journal.history()).toMatchObject({ cursor: 2, revision: 2 });
    expect(tablet.journal.blockedRecords().records).toEqual([{ key, status: "conflict" }]);
    const review = tablet.journal.blockedReview(key);
    expect(review).toMatchObject({
      baseRevision: 1,
      device: { submissionId: "tablet-fix", content: { kg: 80 } },
      blocked: { result: { reason: "deleted", current: { state: "deleted", revision: 2 } } },
      pulled: { state: "deleted", revision: 2 },
    });
    if (!review) throw new Error("Expected a blocked review");
    expect(() => tablet.journal.retryReviewed(review, "tablet-restore")).toThrow(
      /deleted record requires a new record ID/,
    );
    expect(tablet.get()).toBe(80);
    expect(tablet.journal.prepare(tabletSession)).toEqual([]);

    // Accepting the deletion clears the review without reviving the record.
    tablet.journal.commitLocal(key, { op: "delete", submissionId: "tablet-accept" }, tablet.remove);
    const accepted = tablet.journal.blockedReview(key);
    if (!accepted) throw new Error("Expected the updated review");
    tablet.journal.retryReviewed(accepted, "tablet-accept-reviewed");
    const confirm = await tabletClient.push(tabletSession, tablet.journal.prepare(tabletSession));
    expect(confirm.results).toEqual([
      { status: "accepted", submissionId: "tablet-accept-reviewed", revision: 2 },
    ]);
    tablet.journal.applyResults(tabletSession, confirm, tablet.receive);
    expect(tablet.journal.queued()).toEqual([]);
    expect(tablet.get()).toBeNull();
    expect(store.history("account")?.revision).toBe(2);
    expect(phone.integrity()).toMatchObject({ integrity_check: "ok" });
    expect(tablet.integrity()).toMatchObject({ integrity_check: "ok" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
