import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { type Change, type SyncRelease, syncCandidate } from "@edo/contract";
import { describe, expect, test } from "vitest";
import { applyRecordContent } from "../../../apps/sync-node/src/record-projection.ts";
import { createHealthServer } from "../../../apps/sync-node/src/server.ts";
import { openSyncStore } from "../../../apps/sync-node/src/sync-store.ts";
import { createSyncClient, installSyncJournal, openSyncJournal } from "../src/index.ts";

// Release 0.1 is the only release the shipped client and server define. The later and read-only
// profiles are unpublished test fixtures. They exercise negotiation, not supported app versions.
const laterFixture: SyncRelease = { ...syncCandidate, release: "0.2" };
const readOnlyFixture: SyncRelease = { ...syncCandidate, features: [] };

const profiles = {
  current: [syncCandidate],
  later: [laterFixture, syncCandidate],
  "later-last": [syncCandidate, laterFixture],
  "later-only": [laterFixture],
  "read-only": [readOnlyFixture],
} satisfies Record<string, readonly SyncRelease[]>;
type Profile = keyof typeof profiles;

type Outcome =
  | { readonly status: "writable"; readonly release: string }
  | { readonly status: "read-only"; readonly release: string }
  | { readonly status: "refused" };

const writable = (release: string): Outcome => ({ status: "writable", release });
const readOnly = (release: string): Outcome => ({ status: "read-only", release });
const refused: Outcome = { status: "refused" };

// Client profile, server profile, expected outcome and, for refusals, a profile that connects.
const matrix: readonly [Profile, Profile, Outcome, Profile?][] = [
  ["current", "current", writable("0.1")],
  ["current", "later", writable("0.1")],
  ["current", "later-only", refused, "later"],
  ["current", "read-only", readOnly("0.1")],
  ["later", "current", writable("0.1")],
  ["later", "later", writable("0.2")],
  ["later", "later-only", writable("0.2")],
  ["later", "read-only", readOnly("0.1")],
  // The server's preference decides between releases that both peers offer.
  ["later-last", "later", writable("0.2")],
  ["later-only", "current", refused, "current"],
  ["later-only", "later", writable("0.2")],
  ["later-only", "later-only", writable("0.2")],
  ["later-only", "read-only", refused, "current"],
];

const key = { kind: "weigh-in", id: "matrix-weight" } as const;
const content = { id: key.id, localDay: "2026-11-27", occurredAt: 1795780800000, kg: 74.25 };
const account = { binding: "matrix-account", lineage: "matrix-history" };

function diary() {
  const sqlite = new DatabaseSync(":memory:");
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
  sqlite.exec("CREATE TABLE diary_fixture (id TEXT PRIMARY KEY, kg REAL NOT NULL) STRICT");
  installSyncJournal(connection);
  return {
    journal: openSyncJournal(connection),
    set: (kg: number): undefined => {
      connection.run("INSERT OR REPLACE INTO diary_fixture VALUES (?, ?)", key.id, kg);
    },
    get: () => connection.get("SELECT kg FROM diary_fixture WHERE id = ?", key.id)?.kg ?? null,
    receive: (change: Change): undefined => {
      if (change.state !== "live" || typeof change.content.kg !== "number") {
        throw new Error("Unexpected matrix change");
      }
      connection.run(
        "INSERT OR REPLACE INTO diary_fixture VALUES (?, ?)",
        change.id,
        change.content.kg,
      );
    },
    [Symbol.dispose]: () => sqlite.close(),
  };
}

async function serve(server: Profile) {
  const store = openSyncStore(":memory:", {
    // The 0.2 fixture stores the 0.1 record shape. The shipped projector refuses 0.2 writes.
    applyContent: (input) => applyRecordContent({ ...input, release: syncCandidate.release }),
  });
  store.createAccount(account.binding, account.lineage);
  const http = createHealthServer({
    sync: {
      store,
      releases: profiles[server],
      authorize: (request) =>
        request.headers.authorization === "Bearer matrix-device"
          ? { accountBinding: account.binding, sessionKey: "matrix-device" }
          : null,
    },
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    revision: () => store.history(account.binding)?.revision,
    connect: (client: Profile) =>
      createSyncClient({
        origin,
        releases: profiles[client],
        allowLoopbackHttp: true,
        authorization: () => "Bearer matrix-device",
      }),
    async [Symbol.asyncDispose]() {
      await http[Symbol.asyncDispose]();
      store[Symbol.dispose]();
    },
  };
}

describe("negotiation fixtures with the app client and HTTP server", () => {
  test.each(matrix)("%s client with %s server", async (client, server, expected, compatible) => {
    await using endpoint = await serve(server);
    using device = diary();
    const peer = endpoint.connect(client);
    const saveOffline = () =>
      device.journal.commitLocal(key, { op: "put", submissionId: "queued", content }, () =>
        device.set(content.kg),
      );

    if (expected.status === "refused") {
      // The device bound with a compatible build, saved an edit and, if it can write, prepared it.
      if (!compatible) throw new Error("A refused pair needs a compatible profile");
      const earlier = endpoint.connect(compatible);
      const before = await earlier.connect();
      device.journal.bind(before);
      saveOffline();
      const canWrite = before.features.includes("write-records");
      const attempt = canWrite ? device.journal.prepare(before) : [];
      expect(device.journal.requiredRelease()).toBe(canWrite ? before.release : null);
      const history = device.journal.history() ?? undefined;
      await expect(peer.connect(history)).rejects.toMatchObject({ code: "update-required" });
      // The refused hello ends the device's server session, so the earlier session cannot sync.
      await expect(
        canWrite ? earlier.push(before, attempt) : earlier.pull(before, 0),
      ).rejects.toMatchObject({ code: "update-required" });
      expect(endpoint.revision()).toBe(0);
      expect(device.get()).toBe(content.kg);
      expect(device.journal.queued()).toMatchObject([
        canWrite
          ? { attempt: { submissionId: "queued" } }
          : { pending: { submissionId: "queued" } },
      ]);
      // Reconnecting with a writable compatible build sends the same attempt.
      const session = await earlier.connect(history);
      device.journal.bind(session);
      if (!canWrite) {
        expect(() => device.journal.prepare(session)).toThrow(
          expect.objectContaining({ code: "write-disabled" }),
        );
        expect(device.journal.queued()).toMatchObject([{ pending: { submissionId: "queued" } }]);
        expect(endpoint.revision()).toBe(0);
        return;
      }
      const replay = device.journal.prepare(session);
      expect(replay).toEqual(attempt);
      const receipt = await earlier.push(session, replay);
      device.journal.applyResults(session, receipt, device.receive);
      expect(receipt.results).toEqual([
        { status: "accepted", submissionId: "queued", revision: 1 },
      ]);
      expect(device.journal.queued()).toEqual([]);
      expect(device.journal.requiredRelease()).toBeNull();
      expect(endpoint.revision()).toBe(1);
      return;
    }

    const session = await peer.connect();
    expect(session.release).toBe(expected.release);
    device.journal.bind(session);
    saveOffline();
    if (expected.status === "read-only") {
      expect(session.features).toEqual([]);
      expect(() => device.journal.prepare(session)).toThrow(
        expect.objectContaining({ code: "write-disabled" }),
      );
      expect(device.journal.queued()).toMatchObject([{ pending: { submissionId: "queued" } }]);
      expect(device.journal.requiredRelease()).toBeNull();
      expect(endpoint.revision()).toBe(0);
      device.journal.applyPage(session, 0, await peer.pull(session, 0), device.receive);
      expect(device.journal.history()).toMatchObject({ cursor: 0, revision: 0 });
      expect(device.get()).toBe(content.kg);
      return;
    }

    const receipt = await peer.push(session, device.journal.prepare(session));
    expect(receipt.results).toEqual([{ status: "accepted", submissionId: "queued", revision: 1 }]);
    device.journal.applyResults(session, receipt, device.receive);
    expect(device.journal.queued()).toEqual([]);
    using reader = diary();
    const readerPeer = endpoint.connect(client);
    const readerSession = await readerPeer.connect();
    reader.journal.bind(readerSession);
    const page = await readerPeer.pull(readerSession, 0);
    reader.journal.applyPage(readerSession, 0, page, reader.receive);
    expect(page.changes).toEqual([
      { kind: key.kind, id: key.id, state: "live", revision: 1, content },
    ]);
    expect(reader.get()).toBe(content.kg);
    expect(reader.journal.history()).toMatchObject({ cursor: 1, revision: 1 });
    expect(endpoint.revision()).toBe(1);
  });

  test("the shipped record projector refuses writes for an unpublished later release", async () => {
    using store = openSyncStore(":memory:", { applyContent: applyRecordContent });
    store.createAccount(account.binding, account.lineage);
    await using http = createHealthServer({
      sync: {
        store,
        releases: profiles.later,
        authorize: () => ({ accountBinding: account.binding, sessionKey: "matrix-device" }),
      },
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const address = http.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    const peer = createSyncClient({
      origin: `http://127.0.0.1:${address.port}`,
      releases: profiles.later,
      allowLoopbackHttp: true,
      authorization: () => "Bearer matrix-device",
    });
    using device = diary();
    const session = await peer.connect();
    expect(session.release).toBe(laterFixture.release);
    device.journal.bind(session);
    device.journal.commitLocal(key, { op: "put", submissionId: "later", content }, () =>
      device.set(content.kg),
    );
    const receipt = await peer.push(session, device.journal.prepare(session));
    expect(receipt.results).toMatchObject([{ status: "rejected", code: "invalid-content" }]);
    device.journal.applyResults(session, receipt, device.receive);
    expect(device.journal.blockedRecords().records).toEqual([{ key, status: "rejected" }]);
    expect(device.get()).toBe(content.kg);
    expect(store.history(account.binding)?.revision).toBe(0);
  });
});
