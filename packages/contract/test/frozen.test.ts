import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import * as currentPeer from "../peer/peer.ts";
import { check, type Description } from "../src/description.ts";
import { describeFrozenRelease, exampleMessages, knownReleases } from "../src/frozen.ts";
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
    const known = (entry: { kind: string; content?: unknown }) =>
      entry.content !== undefined && contract.kinds[entry.kind];
    const sent = examples.pushRequest.submissions.filter(known);
    expect(new Set(sent.map(({ kind }: { kind: string }) => kind))).toEqual(
      new Set(Object.keys(contract.kinds)),
    );
    for (const { kind, content } of sent) {
      expect(check(contract.kinds[kind], content), kind).toEqual([]);
    }
    // Received copies may carry fields from a later release.
    const received = examples.pullResponse.changes.filter(known);
    expect(
      received.some(
        ({ kind, content }: { kind: string; content: object }) =>
          check(contract.kinds[kind], content).length > 0,
      ),
    ).toBe(true);
    for (const { kind, content } of received) {
      expect(check(contract.kinds[kind], content, "$", true), kind).toEqual([]);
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

describe("archived peers repeat later fields unchanged", () => {
  it.each(frozenReleases)("archived peer %s compares nested later fields", async (release) => {
    const examples = readJson(join(root, "frozen", release, "examples.json"));
    const directory = pathToFileURL(join(root, "history", release, sep));
    const peer = (await import(new URL("peer.ts", directory).href)) as typeof currentPeer;
    const client = new peer.HistoricalPeer(peer.loadContract(directory), async () => {
      throw new Error("No transport in this test");
    });
    const meal = examples.pushRequest.submissions.find(
      ({ kind }: { kind: string }) => kind === "meal",
    );
    const [item] = meal.content.items;
    const barcode = { ean: "4000000000000", checked: true };
    const stored = {
      ...meal.content,
      device: { source: "scale" },
      items: [{ ...item, food: { ...item.food, barcode } }],
    };
    client.apply({ state: "live", kind: "meal", id: meal.id, revision: 4, content: stored });
    const withFood = (food: object, extra: object = {}) => ({
      ...stored,
      ...extra,
      items: [{ ...item, food }],
    });

    // Repeating the stored later fields, in any key order, is allowed.
    const reordered = { checked: true, ean: "4000000000000" };
    expect(
      client.put("meal", meal.id, withFood({ ...item.food, barcode: reordered })),
    ).toMatchObject({ baseRevision: 4 });
    expect(() => client.put("meal", meal.id, withFood(item.food))).not.toThrow();
    // Changing or adding one is refused at any depth, even next to a repeated field.
    const changed = { ...barcode, checked: false };
    expect(() => client.put("meal", meal.id, withFood({ ...item.food, barcode: changed }))).toThrow(
      /items\[0\]\.food\.barcode/,
    );
    expect(() =>
      client.put(
        "meal",
        meal.id,
        withFood({ ...item.food, origin: "label" }, { device: stored.device }),
      ),
    ).toThrow(/food\.origin/);
    expect(() => client.put("meal", meal.id, { ...stored, device: { source: "phone" } })).toThrow(
      /\$\.device/,
    );
  });
  it.each(frozenReleases)(
    "records of %s nest values only where later fields are kept",
    (release) => {
      // The server keeps later fields only inside objects and keyed items, and the archived peer
      // compares them only there. Another nesting needs both to change before a release is frozen.
      const scalar = new Set(["text", "id", "local-day", "instant", "number", "enum"]);
      const visit = (description: Description, path: string): void => {
        if (description.type === "object") {
          for (const [key, property] of Object.entries(description.properties)) {
            visit(property, `${path}.${key}`);
          }
        } else if (description.type === "keyed-items") visit(description.of, `${path}[]`);
        else if (description.type === "nullable") {
          expect(scalar.has(description.of.type), path).toBe(true);
        } else expect(scalar.has(description.type), path).toBe(true);
      };
      const { kinds } = readJson(join(root, "frozen", release, "contract.json"));
      for (const [kind, description] of Object.entries(kinds))
        visit(description as Description, kind);
    },
  );
});

describe("archived peers and the contract check agree", () => {
  const object = (properties: Record<string, Description>, required = Object.keys(properties)) =>
    ({ type: "object", properties, required }) as const;
  const day: Description = { type: "local-day" };
  // Each description with values on both sides of its boundaries.
  const table: [Description, unknown[]][] = [
    [{ type: "text", maxLength: 3 }, ["abc", "abcd", " ", "", 1, null]],
    [{ type: "id" }, ["meal-1", "a\0b", "\ud800", " ", 7]],
    [{ type: "token" }, ["write-records", "Write", "a--b", "-a", "x".repeat(65)]],
    [{ type: "release" }, ["0.1", "1.2.3", "1", "v1.0", "1.2.3.4"]],
    [day, ["2026-02-28", "2024-02-29", "2026-02-29", "2026-13-01", "2026-00-10", "26-01-01", 1]],
    [{ type: "instant" }, [0, -1, 8.64e15, -8.64e15, 8.64e15 + 1, 1.5, "1"]],
    [
      { type: "number", minimum: 0, exclusiveMinimum: true },
      [0.001, 0, -0, -1, Number.NaN, Number.POSITIVE_INFINITY, "1"],
    ],
    [{ type: "number", integer: true, minimum: -2, maximum: 2 }, [-2, 2, 3, -3, 1.5]],
    [{ type: "boolean" }, [true, false, 0, "true"]],
    [{ type: "literal", value: "0.1" }, ["0.1", "0.2", 0.1]],
    [{ type: "enum", values: ["g", "ml"] }, ["g", "kg", 1]],
    [{ type: "nullable", of: day }, [null, "2026-01-01", "2026-13-01", undefined]],
    [
      { type: "array", of: { type: "token" }, minItems: 1, maxItems: 2, unique: true },
      [["a"], ["a", "b"], [], ["a", "a"], ["a", "b", "c"], ["A"], "a"],
    ],
    [
      object({ a: { type: "boolean" }, b: day }, ["a"]),
      [{ a: true }, { a: true, b: "2026-01-01" }, {}, { a: true, c: 1 }, [], null],
    ],
    [
      {
        type: "keyed-items",
        of: object({ id: { type: "id" }, n: { type: "boolean" } }),
        minItems: 1,
      },
      [
        [{ id: "x", n: true }],
        [],
        [
          { id: "x", n: true },
          { id: "x", n: false },
        ],
        [{ n: true }],
        {},
      ],
    ],
    [{ type: "json-object" }, [{}, { any: [1] }, [], null, "x"]],
    [
      {
        type: "union",
        discriminator: "op",
        variants: [
          object({ op: { type: "literal", value: "put" }, n: { type: "boolean" } }),
          object({ op: { type: "literal", value: "delete" } }),
        ],
      },
      [{ op: "put", n: true }, { op: "delete" }, { op: "delete", n: true }, { op: "move" }, {}],
    ],
  ];
  const cases = table.flatMap(([description, values]) =>
    values.flatMap((value) => [false, true].map((open) => ({ description, value, open }))),
  );

  it.each(frozenReleases)("archived peer %s matches every boundary", async (release) => {
    const directory = pathToFileURL(join(root, "history", release, sep));
    const peer = (await import(new URL("peer.ts", directory).href)) as typeof currentPeer;
    let accepted = 0;
    for (const { description, value, open } of cases) {
      const problems = check(description, value, "$", open);
      if (problems.length === 0) accepted += 1;
      expect(
        peer.check(description, value, "$", open),
        JSON.stringify({ description, value }),
      ).toEqual(problems);
      expect(currentPeer.check(description, value, "$", open)).toEqual(problems);
    }
    // The table must exercise both outcomes.
    expect(accepted).toBeGreaterThan(20);
    expect(cases.length - accepted).toBeGreaterThan(40);
  });

  it("every description type in a frozen contract appears in the table", () => {
    const covered = new Set(table.map(([description]) => description.type));
    const used = new Set<string>();
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") {
        const type = (value as { type?: unknown }).type;
        if (typeof type === "string") used.add(type);
        Object.values(value).forEach(visit);
      }
    };
    for (const release of frozenReleases)
      visit(readJson(join(root, "frozen", release, "contract.json")));
    for (const type of used) expect(covered, type).toContain(type);
  });
});
