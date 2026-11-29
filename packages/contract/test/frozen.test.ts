import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import * as currentPeer from "../peer/peer.ts";
import { check, type Description } from "../src/description.ts";
import {
  describeFrozenRelease,
  exampleMessages,
  knownReleases,
  sampleRecords,
} from "../src/frozen.ts";
import {
  decodeHelloRequest,
  decodeHelloResponse,
  decodeNegotiationRefused,
  decodePullRequest,
  decodePullResponse,
  decodePushRequest,
  decodePushResponse,
  decodeSyncError,
  negotiateHello,
} from "../src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const registry = readJson(join(root, "frozen", "registry.json")) as {
  releases: { release: string; files: Record<string, string> }[];
};
const frozenReleases = registry.releases.map((entry) => entry.release);

function files(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

function releaseOf(name: string) {
  const release = knownReleases.find((candidate) => candidate.release === name);
  if (!release) throw new Error(`Release ${name} is not defined by this build`);
  return release;
}

function session(release: string, revision = 12) {
  const negotiated = negotiateHello(
    { releases: [release], features: [...releaseOf(release).features] },
    {
      accountBinding: "synthetic-account-1",
      lineage: "synthetic-history-1",
      revision,
      restoredFrom: null,
    },
    [releaseOf(release)],
  );
  if (negotiated.status !== "ready") throw new Error("The example release did not negotiate");
  return negotiated.session;
}

describe("frozen releases", () => {
  it("lists every frozen directory in the registry with matching digests", () => {
    const directories = readdirSync(join(root, "frozen")).filter(
      (name) => name !== "registry.json",
    );
    expect(directories.sort()).toEqual([...frozenReleases].sort());
    for (const entry of registry.releases) {
      const listed = ["frozen", "history"].flatMap((top) =>
        files(join(root, top, entry.release)).map((file) =>
          file
            .slice(root.length + 1)
            .split(sep)
            .join("/"),
        ),
      );
      expect(listed.sort()).toEqual(Object.keys(entry.files).sort());
      for (const [file, digest] of Object.entries(entry.files)) {
        const actual = createHash("sha256")
          .update(readFileSync(join(root, file)))
          .digest("hex");
        expect(actual, file).toBe(digest);
      }
    }
  });

  it("freezes every release this build defines, with an archived peer", () => {
    for (const { release } of knownReleases) {
      expect(frozenReleases).toContain(release);
      expect(existsSync(join(root, "history", release, "peer.ts"))).toBe(true);
    }
  });

  it.each(frozenReleases)("current definitions still produce frozen release %s", (release) => {
    const frozen = readJson(join(root, "frozen", release, "contract.json"));
    expect(describeFrozenRelease(releaseOf(release))).toEqual(frozen);
    expect(readJson(join(root, "history", release, "contract.json"))).toEqual(frozen);
    expect(exampleMessages(releaseOf(release))).toEqual(
      readJson(join(root, "frozen", release, "examples.json")),
    );
  });

  it.each(frozenReleases)("frozen examples of %s pass the current decoders", (release) => {
    const examples = readJson(join(root, "frozen", release, "examples.json"));
    const negotiated = session(release);
    expect(decodeHelloRequest(examples.helloRequest)).toEqual(examples.helloRequest);
    expect(decodeHelloResponse(examples.helloResponse)).toEqual(examples.helloResponse);
    expect(decodeNegotiationRefused(examples.refusal)).toEqual(examples.refusal);
    for (const [request, response] of [
      [examples.pushRequest, examples.pushResponse],
      [examples.rejectedRequest, examples.rejectedResponse],
    ]) {
      const decoded = decodePushRequest(request, negotiated);
      expect(decoded).toEqual(request);
      expect(decodePushResponse(response, decoded, negotiated)).toEqual(response);
    }
    const pull = decodePullRequest(examples.pullRequest, negotiated);
    expect(decodePullResponse(examples.pullResponse, pull, negotiated)).toEqual(
      examples.pullResponse,
    );
    for (const error of examples.errors) expect(decodeSyncError(error)).toEqual(error);
  });

  it.each(frozenReleases)("frozen examples of %s match their frozen descriptions", (release) => {
    const contract = readJson(join(root, "frozen", release, "contract.json"));
    const examples = readJson(join(root, "frozen", release, "examples.json"));
    const pairs: [Description, unknown][] = [
      [contract.negotiation.helloRequest, examples.helloRequest],
      [contract.negotiation.helloResponse, examples.helloResponse],
      [contract.negotiation.refusal, examples.refusal],
      [contract.messages.pushRequest, examples.pushRequest],
      [contract.messages.pushRequest, examples.rejectedRequest],
      [contract.messages.pushResponse, examples.pushResponse],
      [contract.messages.pushResponse, examples.rejectedResponse],
      [contract.messages.pullRequest, examples.pullRequest],
      [contract.messages.pullResponse, examples.pullResponse],
      ...examples.errors.map((error: unknown) => [contract.negotiation.errorResponse, error]),
    ];
    for (const [description, example] of pairs) expect(check(description, example)).toEqual([]);
    const contents = [...examples.pushRequest.submissions, ...examples.pullResponse.changes].filter(
      (entry) => entry.content && contract.kinds[entry.kind],
    );
    expect(new Set(contents.map(({ kind }) => kind))).toEqual(new Set(Object.keys(contract.kinds)));
    for (const { kind, content } of contents) {
      expect(check(contract.kinds[kind], content), kind).toEqual([]);
    }
  });

  it.each(frozenReleases)("the archived %s peer accepts the frozen exchanges", async (release) => {
    const examples = readJson(join(root, "frozen", release, "examples.json"));
    const directory = pathToFileURL(join(root, "history", release, sep));
    const peer = (await import(new URL("peer.ts", directory).href)) as typeof currentPeer;
    const frozen = peer.loadContract(directory);
    const scoped = (client: currentPeer.HistoricalPeer) =>
      Object.assign(client, {
        accountBinding: examples.helloResponse.accountBinding,
        lineage: examples.helloResponse.lineage,
      });
    for (const [request, response] of [
      [examples.pushRequest, examples.pushResponse],
      [examples.rejectedRequest, examples.rejectedResponse],
    ]) {
      const client = scoped(
        new peer.HistoricalPeer(frozen, async () => ({ status: 200, body: response })),
      );
      await expect(client.push(request.submissions)).resolves.toEqual({
        status: 200,
        body: response,
      });
    }
    const reader = scoped(
      new peer.HistoricalPeer(frozen, async () => ({ status: 200, body: examples.pullResponse })),
    );
    await expect(reader.pull(examples.pullRequest.limit)).resolves.toHaveLength(
      examples.pullResponse.changes.length,
    );
    const hello = new peer.HistoricalPeer(frozen, async () => ({
      status: 200,
      body: examples.helloResponse,
    }));
    await expect(hello.hello()).resolves.toMatchObject({ status: 200 });
    expect(hello).toMatchObject({ lineage: examples.helloResponse.lineage, revision: 12 });
  });
});

describe("peer and contract checks agree", () => {
  const contract = describeFrozenRelease(knownReleases[0] ?? releaseOf("0.1"));
  const examples = exampleMessages();
  const weight = examples.pushRequest.submissions.find(({ kind }) => kind === "weigh-in");
  const mutations: [Description, unknown][] = [
    [contract.kinds["weigh-in"] as Description, { ...weight?.content, kg: 0 }],
    [contract.kinds["weigh-in"] as Description, { ...weight?.content, localDay: "2026-02-30" }],
    [contract.kinds["weigh-in"] as Description, { ...weight?.content, occurredAt: 1.5 }],
    [contract.kinds["weigh-in"] as Description, { ...weight?.content, extra: true }],
    [contract.kinds["weigh-in"] as Description, { id: "weight-1" }],
    [contract.kinds.meal as Description, { ...sampleRecords.meal?.content, items: [{}] }],
    [contract.messages.pushRequest, { ...examples.pushRequest, submissions: [] }],
    [contract.messages.pushRequest, { ...examples.pushRequest, release: "9.9" }],
    [contract.messages.pullResponse, { ...examples.pullResponse, hasMore: "no" }],
    [contract.negotiation.helloRequest, { releases: ["0.1", "0.1"], features: [] }],
    [contract.negotiation.errorResponse, { error: { code: "teapot", message: " " } }],
  ];
  it.each(mutations.map((entry, index) => [index, ...entry] as const))(
    "case %i finds the same problems",
    (_index, description, value) => {
      const problems = check(description, value);
      expect(problems.length).toBeGreaterThan(0);
      expect(currentPeer.check(description, value)).toEqual(problems);
    },
  );
});
