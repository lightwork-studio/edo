import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { type Change, knownReleases, negotiateHello, type SyncRelease } from "@edo/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyRecordContent } from "../../../apps/sync-node/src/record-projection.ts";
import { createHealthServer } from "../../../apps/sync-node/src/server.ts";
import { openSyncStore, type SyncStore } from "../../../apps/sync-node/src/sync-store.ts";
import * as currentPeer from "../../contract/peer/peer.ts";
import { createSyncClient, installSyncJournal, openSyncJournal } from "../src/index.ts";

/*
 * The release matrix, derived from the frozen registry: every server configuration this build can
 * run against every archived peer, over HTTP and SQLite. Each archived peer checks what it sends
 * and receives against its frozen copy of the release. Later releases that no server offers yet
 * must be refused.
 */

type Peer = currentPeer.HistoricalPeer;
type Json = Record<string, unknown>;

const contractDir = new URL("../../contract/", import.meta.url);
const history = new URL("history/", contractDir);
const archived = readdirSync(history).sort();
const registry = JSON.parse(readFileSync(new URL("frozen/registry.json", contractDir), "utf8")) as {
  releases: { release: string }[];
};
const examples = (release: string) =>
  JSON.parse(readFileSync(new URL(`frozen/${release}/examples.json`, contractDir), "utf8"));

const serverConfigs: (readonly SyncRelease[])[] = [
  knownReleases,
  ...(knownReleases.length > 1 ? knownReleases.map((release) => [release]) : []),
];
const futurePeers = ["0.2", "1.0"];
const cases = serverConfigs.flatMap((server) =>
  [...archived, ...futurePeers].map((peer) => ({
    server: server.map(({ release }) => release),
    releases: server,
    peer,
    works: server.some(({ release }) => release === peer),
  })),
);

async function loadPeer(release: string) {
  if (archived.includes(release)) {
    const directory = new URL(`${release}/`, history);
    const module = (await import(new URL("peer.ts", directory).href)) as typeof currentPeer;
    return { module, contract: module.loadContract(directory) };
  }
  // A later release that has not been defined. It reuses the newest frozen description.
  const newest = archived.at(-1);
  if (!newest) throw new Error("No archived release");
  const contract = currentPeer.loadContract(new URL(`${newest}/`, history));
  return { module: currentPeer, contract: { ...contract, release } };
}

describe("registry coverage", () => {
  it("has an archived peer and a working pair for every release this build defines", () => {
    expect(registry.releases.map(({ release }) => release).sort()).toEqual(archived);
    for (const { release } of knownReleases) {
      expect(archived).toContain(release);
      expect(cases.some((pair) => pair.peer === release && pair.works)).toBe(true);
    }
  });
});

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
  installSyncJournal(connection);
  const records = new Map<string, Change>();
  return {
    journal: openSyncJournal(connection),
    records,
    receive: (change: Change): undefined => {
      records.set(`${change.kind}/${change.id}`, change);
    },
    [Symbol.dispose]: () => sqlite.close(),
  };
}

describe.each(cases)("server $server with archived peer $peer", (pair) => {
  let store: SyncStore;
  let server: ReturnType<typeof createHealthServer>;
  let origin: string;
  let module: typeof currentPeer;
  let frozen: currentPeer.FrozenContract;
  let laterWriter: SyncRelease | null;

  const transport =
    (device: string): currentPeer.Transport =>
    async (path, body) => {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${device}` },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
  const peer = (device = "archived-phone"): Peer =>
    new module.HistoricalPeer(frozen, transport(device));

  beforeEach(async () => {
    ({ module, contract: frozen } = await loadPeer(pair.peer));
    const peerRelease = knownReleases.find(({ release }) => release === pair.peer);
    laterWriter = peerRelease ? { ...peerRelease, release: "99.0" } : null;
    store = openSyncStore(":memory:", {
      applyContent(input) {
        if (input.release !== laterWriter?.release) return applyRecordContent(input);
        // A test writer for a later release adds one field on top of the archived release.
        const { device, ...submitted } = input.submitted;
        const saved = applyRecordContent({ ...input, release: pair.peer, submitted });
        return device === undefined ? saved : { ...saved, device };
      },
    });
    store.createAccount("account", "registry-history");
    server = createHealthServer({
      sync: {
        store,
        releases: pair.releases,
        authorize: (request) => {
          const token = request.headers.authorization;
          return token?.startsWith("Bearer ")
            ? { accountBinding: "account", sessionKey: token }
            : null;
        },
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    origin = `http://127.0.0.1:${address.port}`;
  });
  afterEach(async () => {
    await server[Symbol.asyncDispose]();
    store[Symbol.dispose]();
  });

  if (!pair.works) {
    it("refuses the release and accepts no writes", async () => {
      const later = peer();
      const hello = await later.hello();
      expect(hello).toEqual({
        status: 426,
        body: { status: "update-required", supportedReleases: pair.server },
      });
      const push = await transport("archived-phone")("/sync/push", {
        accountBinding: "account",
        release: pair.peer,
        lineage: "registry-history",
        submissions: [],
      });
      expect(push.status).toBe(426);
      expect(module.check(frozen.negotiation.errorResponse, push.body)).toEqual([]);
      expect(store.history("account")?.revision).toBe(0);
    });
    return;
  }

  it("stores every frozen record kind and replays a lost reply", async () => {
    const phone = peer();
    expect(await phone.hello()).toMatchObject({ status: 200, body: { release: pair.peer } });
    const puts = (examples(pair.peer).pushRequest.submissions as Json[])
      .filter(({ op, baseRevision }) => op === "put" && baseRevision === null)
      .map(({ kind, id, content }) => phone.put(String(kind), String(id), content as Json));
    const first = await phone.push(puts);
    expect(first.body.results).toEqual(
      puts.map(({ submissionId }, index) => ({
        status: "accepted",
        submissionId,
        revision: index + 1,
      })),
    );
    // The reply was lost; the same submissions return the same receipts without new revisions.
    expect(await phone.push(puts)).toEqual(first);
    expect(store.history("account")?.revision).toBe(puts.length);

    const tablet = peer("archived-tablet");
    await tablet.hello();
    const pulled = await tablet.pull(2);
    expect(pulled.map(({ kind, id, content }) => ({ kind, id, content }))).toEqual(
      puts.map(({ kind, id, content }) => ({ kind, id, content })),
    );
  });

  it("keeps a later writer's field when the archived peer edits the record", async () => {
    const weight = (examples(pair.peer).pushRequest.submissions as Json[]).find(
      ({ kind, op }) => kind === "weigh-in" && op === "put",
    );
    const history = store.history("account");
    if (!weight || !history || !laterWriter) throw new Error("Missing later writer fixture");
    const later = negotiateHello(
      { releases: [laterWriter.release], features: [...laterWriter.features] },
      history,
      [laterWriter],
    );
    if (later.status !== "ready") throw new Error("The later writer did not negotiate");
    const device = { source: "scale", readings: [74.2, 74.25] };
    const id = String(weight.id);
    const created = store.push("account", later.session, {
      accountBinding: "account",
      release: laterWriter.release,
      lineage: "registry-history",
      submissions: [
        {
          op: "put",
          submissionId: "later-write",
          kind: "weigh-in",
          id,
          baseRevision: null,
          content: { ...(weight.content as Json), device },
        },
      ],
    });
    expect(created.results).toMatchObject([{ status: "accepted", revision: 1 }]);

    const phone = peer();
    await phone.hello();
    await phone.pull();
    const stored = phone.records.get(`weigh-in/${id}`)?.content;
    expect(stored).toMatchObject({ device });
    if (!stored) throw new Error("The archived peer did not keep the record");
    // The archived peer may repeat the later field unchanged, or leave it out, but not change it.
    expect(() => phone.put("weigh-in", id, { ...stored, device: { source: "phone" } })).toThrow(
      /device/,
    );
    const echoed = await phone.push([phone.put("weigh-in", id, { ...stored, kg: 75.1 })]);
    expect(echoed.body.results).toMatchObject([{ status: "accepted", revision: 2 }]);
    const { device: _omitted, ...known } = stored;
    const omitted = await phone.push([phone.put("weigh-in", id, { ...known, kg: 75.2 })]);
    expect(omitted.body.results).toMatchObject([{ status: "accepted", revision: 3 }]);
    await phone.pull();
    expect(phone.records.get(`weigh-in/${id}`)).toMatchObject({
      revision: 3,
      content: { kg: 75.2, device },
    });
  });

  it("exchanges records with the current client and keeps stale writes and tombstones", async () => {
    const sample = examples(pair.peer).pushRequest.submissions as Json[];
    const weight = sample.find(({ kind, op }) => kind === "weigh-in" && op === "put");
    const template = sample.find(({ kind, op }) => kind === "meal-template" && op === "put");
    if (!weight || !template) throw new Error("The frozen examples need a weigh-in and template");
    const phone = peer();
    await phone.hello();
    const stale = peer("archived-tablet");
    await stale.hello();
    const created = [
      phone.put("weigh-in", String(weight.id), weight.content as Json),
      phone.put("meal-template", String(template.id), template.content as Json),
    ];
    await phone.push(created);
    await stale.pull();

    // Today's client reads the archived peer's records and edits one of them.
    const client = createSyncClient({
      origin,
      allowLoopbackHttp: true,
      authorization: () => "Bearer current-app",
      releases: knownReleases.filter(({ release }) => release === pair.peer),
    });
    using local = diary();
    const session = await client.connect();
    expect(session.release).toBe(pair.peer);
    local.journal.bind(session);
    local.journal.applyPage(session, 0, await client.pull(session, 0), local.receive);
    expect(local.records.get(`weigh-in/${weight.id}`)).toMatchObject({
      revision: 1,
      content: weight.content,
    });
    const edited = { ...(weight.content as Json), kg: 73.9 };
    local.journal.commitLocal(
      { kind: "weigh-in", id: String(weight.id) },
      { op: "put", submissionId: "current-edit", content: edited },
      () => undefined,
    );
    const receipt = await client.push(session, local.journal.prepare(session));
    expect(receipt.results).toEqual([
      { status: "accepted", submissionId: "current-edit", revision: 3 },
    ]);

    // The archived peer reads the current client's write against its frozen description.
    await phone.pull();
    expect(phone.records.get(`weigh-in/${weight.id}`)).toMatchObject({
      revision: 3,
      content: edited,
    });
    const deleted = await phone.push([phone.delete("meal-template", String(template.id))]);
    expect(deleted.body.results).toMatchObject([{ status: "accepted", revision: 4 }]);

    // A peer that missed both changes gets the current copies instead of overwriting them.
    const conflicts = await stale.push([
      stale.put("weigh-in", String(weight.id), { ...(weight.content as Json), kg: 80 }),
      stale.put("meal-template", String(template.id), {
        ...(template.content as Json),
        name: "Revived",
      }),
    ]);
    expect(conflicts.body.results).toMatchObject([
      { status: "conflict", reason: "stale", current: { revision: 3, content: edited } },
      { status: "conflict", reason: "deleted", current: { state: "deleted", revision: 4 } },
    ]);
    expect(stale.records.get(`meal-template/${template.id}`)).toMatchObject({ state: "deleted" });
    expect(store.history("account")?.revision).toBe(4);
  });
});
