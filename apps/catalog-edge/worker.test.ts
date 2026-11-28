import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  type CatalogEnvironment,
  clientKey,
  createCatalogWorker,
  type EdgeCache,
  limitPeriodSeconds,
  sha256,
  shardFor,
  stateTtlMilliseconds,
} from "./worker.ts";

// A fresh worker per request has a cold isolate memo and no edge cache.
const serve = (request: Request, env: CatalogEnvironment) =>
  createCatalogWorker({ cache: () => null }).fetch(request, env);

const origin = "https://edo.timweb.app/catalog-preview";
const encoder = new TextEncoder();
const prefix = "open-food-facts";
const sample = {
  id: { provider: "open-food-facts", sourceId: "00001234" },
  barcode: "00001234",
  name: "Test juice",
  alternateName: null,
  preparation: "as-sold",
  nutrition: null,
};
const sha = "a".repeat(64);

function objects() {
  const files = new Map<string, ArrayBuffer>();
  const read: string[] = [];
  const limited: string[] = [];
  const allowance = { perKey: Number.POSITIVE_INFINITY };
  const env: CatalogEnvironment = {
    CATALOG_LIMITER: {
      async limit({ key }) {
        limited.push(key);
        return { success: limited.filter((seen) => seen === key).length <= allowance.perKey };
      },
    },
    CATALOGS: {
      async get(key) {
        read.push(key);
        const bytes = files.get(key);
        return bytes
          ? {
              size: bytes.byteLength,
              body: new Response(bytes).body as ReadableStream,
              async arrayBuffer() {
                return bytes;
              },
            }
          : null;
      },
    },
  };
  const put = (key: string, value: unknown) => {
    const bytes = encoder.encode(JSON.stringify(value)).buffer;
    files.set(key, bytes);
    return sha256(bytes);
  };
  return { env, read, files, put, limited, allowance };
}

function edgeCache() {
  const entries = new Map<string, ArrayBuffer>();
  const deleted: string[] = [];
  const pending: Promise<unknown>[] = [];
  const cache: EdgeCache = {
    async match(key) {
      const bytes = entries.get(key);
      return bytes ? new Response(bytes.slice(0)) : undefined;
    },
    async put(key, response) {
      entries.set(key, await response.arrayBuffer());
    },
    async delete(key) {
      deleted.push(key);
      return entries.delete(key);
    },
  };
  const context = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise) };
  const settle = () => Promise.all(pending.splice(0));
  return { cache, entries, deleted, context, settle };
}

const cacheAddress = (key: string) => `https://edo.timweb.app/__edo-cache/v1/${key}`;

async function publish(storage: ReturnType<typeof objects>, name: string, products: unknown[]) {
  const release = await storage.put(name, {
    manifestVersion: 1,
    provider: prefix,
    schemaVersion: 1,
    importerVersion: "2",
    source: { release: name, url: "https://example.test", sha256: sha },
    attribution: { name: "Open Food Facts contributors", license: "ODbL-1.0", changes: "fixture" },
    artifact: { sha256: sha, bytes: 4321 },
    counts: { accepted: products.length, rejected: 0 },
  });
  const releaseBytes = storage.files.get(name);
  if (!releaseBytes) throw new Error("Expected fixture manifest");
  storage.files.set(`${prefix}/releases/${release}.json`, releaseBytes);
  const key = shardFor(sample.barcode);
  const shard = encoder.encode(JSON.stringify({ [sample.barcode]: products })).buffer;
  const digest = await sha256(shard);
  const shardKey = `${prefix}/shards/${digest}.json`;
  await storage.put(`${prefix}/lookup/${release}.json`, { [key]: digest });
  storage.files.set(shardKey, shard);
  return { release, shardKey };
}

async function prepare() {
  const storage = objects();
  const { release, shardKey } = await publish(storage, "fixture", [sample]);
  await storage.put(`${prefix}/state.json`, { active: release, releases: { [release]: sha } });
  return { ...storage, release, shardKey };
}

test("serves the catalog barcode contract and distinguishes an unavailable shard", async () => {
  const { env, files, release, shardKey } = await prepare();
  const request = () => new Request(`${origin}/${prefix}/barcodes/1234`);
  const response = await serve(request(), env);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "found",
    source: "catalog",
    releaseManifestSha256: release,
    products: [{ ...sample, release: "fixture" }],
  });
  files.delete(shardKey);
  const unavailable = await serve(request(), env);
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ status: "unavailable" });
});

test("exports only the Worker handler from the configured deployment entry", async () => {
  const configuration = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
  expect(configuration).toMatch(/"main":\s*"worker-entry\.ts"/);
  const deployment = await import("./worker-entry.ts");
  expect(Object.keys(deployment)).toEqual(["default"]);
  expect(deployment.default.fetch).toBeTypeOf("function");
});

test("does not expose internal index objects or respond to write methods", async () => {
  const { env, read, release } = await prepare();
  const hidden = await serve(new Request(`${origin}/${prefix}/lookup/${release}.json`), env);
  expect(hidden.status).toBe(404);
  const write = await serve(new Request(`${origin}/${prefix}/active.json`, { method: "PUT" }), env);
  expect(write.status).toBe(405);
  expect(read).toEqual([]);
});

test("distinguishes a missing barcode from malformed candidates in a registered shard", async () => {
  const { env, files, put, release } = await prepare();
  const responseFor = async (value: Record<string, unknown>) => {
    const shard = encoder.encode(JSON.stringify(value)).buffer;
    const digest = await sha256(shard);
    files.set(`${prefix}/shards/${digest}.json`, shard);
    const index = await put(`${prefix}/lookup/${release}.json`, {
      [shardFor(sample.barcode)]: digest,
    });
    await put(`${prefix}/state.json`, {
      active: release,
      releases: { [release]: sha },
      barcodeIndexes: { [release]: index },
    });
    return serve(new Request(`${origin}/${prefix}/barcodes/1234`), env);
  };
  for (const candidates of [null, {}, false, 0, "", []]) {
    const response = await responseFor({ [sample.barcode]: candidates });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  }
  const response = await responseFor({});
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ status: "not-found" });
});

test("rejects an entire barcode list containing an invalid or duplicate product", async () => {
  const { env, files, put, release } = await prepare();
  const second = { ...sample, id: { ...sample.id, sourceId: "1234" }, barcode: "1234" };
  const invalidLists = [
    [null],
    [sample, {}],
    [sample, { ...second, barcode: "9999" }],
    [sample, { ...second, id: sample.id }],
    [sample, { ...second, nutrition: { basis: "bad-basis" } }],
  ];
  const request = new Request(`${origin}/${prefix}/barcodes/1234`);
  const responseFor = async (products: unknown[]) => {
    const shard = encoder.encode(JSON.stringify({ [sample.barcode]: products })).buffer;
    const digest = await sha256(shard);
    files.set(`${prefix}/shards/${digest}.json`, shard);
    await put(`${prefix}/lookup/${release}.json`, { [shardFor(sample.barcode)]: digest });
    return serve(request, env);
  };
  for (const invalid of invalidLists) {
    const response = await responseFor(invalid);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "unavailable" });
  }
  const response = await responseFor([sample, second]);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    products: [
      { ...second, release: "fixture" },
      { ...sample, release: "fixture" },
    ],
  });
  const largeGroup = Array.from({ length: 101 }, (_, index) => {
    const barcode = `${"0".repeat(index)}1234`;
    return { ...sample, barcode, id: { ...sample.id, sourceId: barcode } };
  });
  const large = await responseFor(largeGroup);
  expect(large.status).toBe(200);
  expect(await large.json()).toMatchObject({
    products: largeGroup.map((entry) => ({ ...entry, release: "fixture" })),
  });
});

test("serves immutable files with their digest as ETag", async () => {
  const { env, files, put } = await prepare();
  const path = `bls/artifacts/${sha}.sqlite`;
  files.set(path, encoder.encode("sqlite fixture").buffer);
  const release = "b".repeat(64);
  await put("bls/state.json", { active: release, releases: { [release]: sha } });
  const staged = "c".repeat(64);
  const stagedKey = `bls/artifacts/${staged}.sqlite`;
  files.set(stagedKey, encoder.encode("unpublished fixture").buffer);
  expect((await serve(new Request(`${origin}/${stagedKey}`), env)).status).toBe(404);
  const url = `${origin}/${path}`;
  const response = await serve(new Request(url), env);
  expect(response.headers.get("content-type")).toBe("application/vnd.sqlite3");
  expect(response.headers.get("cache-control")).toContain("immutable");
  expect(await response.text()).toBe("sqlite fixture");
  const unchanged = await serve(
    new Request(url, { headers: { "if-none-match": `"${sha}"` } }),
    env,
  );
  expect(unchanged.status).toBe(304);
});

test("refuses a changed manifest even when requested with the published digest", async () => {
  const { env, files, release } = await prepare();
  const active = await serve(new Request(`${origin}/${prefix}/active.json`), env);
  expect(active.status).toBe(200);
  const key = `${prefix}/releases/${release}.json`;
  files.set(key, encoder.encode("{}").buffer);
  const changed = await serve(
    new Request(`${origin}/${key}`, {
      headers: { "if-none-match": `"${release}"` },
    }),
    env,
  );
  expect(changed.status).toBe(503);
});

test("serves repeat lookups from the isolate and edge cache without reading R2 again", async () => {
  const { env, read, release, shardKey } = await prepare();
  const { cache, entries, context, settle } = edgeCache();
  const worker = createCatalogWorker({ cache: () => cache, now: () => 0 });
  const request = () => new Request(`${origin}/${prefix}/barcodes/1234`);
  expect((await worker.fetch(request(), env, context)).status).toBe(200);
  await settle();
  expect(read).toEqual([
    `${prefix}/state.json`,
    `${prefix}/releases/${release}.json`,
    `${prefix}/lookup/${release}.json`,
    shardKey,
  ]);
  expect([...entries.keys()]).toEqual(
    [`${prefix}/releases/${release}.json`, `${prefix}/lookup/${release}.json`, shardKey].map(
      cacheAddress,
    ),
  );
  read.length = 0;
  const repeat = await worker.fetch(request(), env, context);
  expect(await repeat.json()).toMatchObject({ status: "found", releaseManifestSha256: release });
  expect(read).toEqual([]);

  // A new isolate in the same location rereads only the short-lived publication state.
  const cold = createCatalogWorker({ cache: () => cache, now: () => 0 });
  const response = await cold.fetch(request(), env, context);
  expect(await response.json()).toMatchObject({ status: "found", products: [sample] });
  expect(read).toEqual([`${prefix}/state.json`]);
});

test("ignores a tampered cached copy and never caches a mismatched stored object", async () => {
  const { env, files, read, shardKey } = await prepare();
  const { cache, entries, deleted, context, settle } = edgeCache();
  const request = () => new Request(`${origin}/${prefix}/barcodes/1234`);
  await createCatalogWorker({ cache: () => cache }).fetch(request(), env, context);
  await settle();
  const genuine = entries.get(cacheAddress(shardKey));
  if (!genuine) throw new Error("Expected the verified shard in the edge cache");
  const tampered = encoder.encode(
    JSON.stringify({ [sample.barcode]: [{ ...sample, name: "Tampered" }] }),
  ).buffer;
  entries.set(cacheAddress(shardKey), tampered);
  read.length = 0;
  const response = await createCatalogWorker({ cache: () => cache }).fetch(request(), env, context);
  expect(await response.json()).toMatchObject({ products: [{ name: "Test juice" }] });
  expect(read).toContain(shardKey);
  await settle();
  expect(await sha256(entries.get(cacheAddress(shardKey)) ?? new ArrayBuffer(0))).toBe(
    await sha256(genuine),
  );
  // The verified copy overwrites the stale one; a background delete could race and drop it.
  expect(deleted).toEqual([]);

  // When R2 cannot supply a verified copy either, the stale cached copy is dropped.
  entries.set(cacheAddress(shardKey), tampered);
  files.set(shardKey, tampered);
  const stale = await createCatalogWorker({ cache: () => cache }).fetch(request(), env, context);
  await settle();
  expect(stale.status).toBe(503);
  expect(entries.has(cacheAddress(shardKey))).toBe(false);

  entries.clear();
  files.set(shardKey, tampered);
  const rejected = await createCatalogWorker({ cache: () => cache }).fetch(request(), env, context);
  await settle();
  expect(rejected.status).toBe(503);
  expect(await rejected.json()).toEqual({ status: "unavailable" });
  expect(entries.has(cacheAddress(shardKey))).toBe(false);
});

test("switches to a newly published release once the state lifetime ends", async () => {
  const storage = await prepare();
  const { env, put, release } = storage;
  let time = 1_000;
  const { cache, context } = edgeCache();
  const worker = createCatalogWorker({ cache: () => cache, now: () => time });
  const lookup = async () =>
    (await worker.fetch(new Request(`${origin}/${prefix}/barcodes/1234`), env, context)).json();
  expect(await lookup()).toMatchObject({ releaseManifestSha256: release });

  const next = await publish(storage, "fixture-next", [{ ...sample, name: "Renamed juice" }]);
  await put(`${prefix}/state.json`, {
    active: next.release,
    releases: { [release]: sha, [next.release]: sha },
  });
  time += stateTtlMilliseconds - 1;
  expect(await lookup()).toMatchObject({ releaseManifestSha256: release });
  time += 1;
  expect(await lookup()).toMatchObject({
    releaseManifestSha256: next.release,
    products: [{ name: "Renamed juice", release: "fixture-next" }],
  });
  const active = await worker.fetch(new Request(`${origin}/${prefix}/active.json`), env, context);
  expect(await sha256(await active.arrayBuffer())).toBe(next.release);
});

test("answers lookups over the per-client limit with a typed 429 before reading R2", async () => {
  const { env, read, limited, allowance, shardKey } = await prepare();
  allowance.perKey = 2;
  const worker = createCatalogWorker({ cache: () => null });
  const lookup = (ip: string) =>
    worker.fetch(
      new Request(`${origin}/${prefix}/barcodes/1234`, { headers: { "CF-Connecting-IP": ip } }),
      env,
    );
  expect((await lookup("203.0.113.7")).status).toBe(200);
  expect((await lookup("2001:db8:1:2::1")).status).toBe(200);
  expect((await lookup("203.0.113.7")).status).toBe(200);
  read.length = 0;
  const denied = await lookup("203.0.113.7");
  expect(denied.status).toBe(429);
  expect(denied.headers.get("retry-after")).toBe("60");
  expect(denied.headers.get("cache-control")).toBe("no-store");
  expect(await denied.json()).toEqual({ status: "rate-limited" });
  // Another address in the same IPv6 /64 shares that client's allowance.
  expect((await lookup("2001:0db8:0001:0002:aaaa::5")).status).toBe(200);
  expect((await lookup("2001:db8:1:2:ffff:ffff:ffff:ffff")).status).toBe(429);
  expect(read).toEqual([shardKey]);
  expect(limited.slice(0, 2)).toEqual(["lookup:203.0.113.7", "lookup:2001:db8:1:2::/64"]);
});

test("limits uncached artifact downloads but not revalidation or manifests", async () => {
  const { env, files, put, read, limited, allowance } = await prepare();
  allowance.perKey = 1;
  const path = `bls/artifacts/${sha}.sqlite`;
  files.set(path, encoder.encode("sqlite fixture").buffer);
  const release = "b".repeat(64);
  await put("bls/state.json", { active: release, releases: { [release]: sha } });
  const worker = createCatalogWorker({ cache: () => null });
  const download = (headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`${origin}/${path}`, {
        headers: { "CF-Connecting-IP": "198.51.100.4", ...headers },
      }),
      env,
    );
  expect(await (await download()).text()).toBe("sqlite fixture");
  read.length = 0;
  const denied = await download();
  expect(denied.status).toBe(429);
  expect(denied.headers.get("retry-after")).toBe("60");
  expect((await download({ "If-None-Match": `"${sha}"` })).status).toBe(304);
  expect(read).toEqual([]);
  expect(limited).toEqual(["download:198.51.100.4", "download:198.51.100.4"]);
  const manifest = await worker.fetch(new Request(`${origin}/${prefix}/active.json`), env);
  expect(manifest.status).toBe(200);
  expect(limited).toHaveLength(2);
});

test("groups IPv6 clients by /64 and keeps IPv4 addresses whole", () => {
  expect(clientKey("203.0.113.7")).toBe("203.0.113.7");
  expect(clientKey("2001:DB8:0:0:1:2:3:4")).toBe("2001:db8:0:0::/64");
  expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(clientKey("::1")).toBe("0:0:0:0::/64");
  expect(clientKey("::ffff:192.0.2.1")).toBe("::ffff:192.0.2.1");
  expect(clientKey(null)).toBe("unknown");
});

test("keeps serving lookups when the rate limiter itself fails", async () => {
  const { env } = await prepare();
  env.CATALOG_LIMITER = {
    async limit() {
      throw new Error("Rate limiting unavailable");
    },
  };
  const response = await serve(new Request(`${origin}/${prefix}/barcodes/1234`), env);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "found" });
});

test("configures the same limiter in every environment and keeps state.json short-lived", () => {
  expect(stateTtlMilliseconds).toBeLessThanOrEqual(60_000);
  const source = readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, "")) as {
    ratelimits?: { name: string; namespace_id: string; simple: unknown }[];
    env: Record<string, { ratelimits?: { name: string; namespace_id: string; simple: unknown }[] }>;
  };
  const expected = { limit: 60, period: limitPeriodSeconds };
  const environments = [config, ...Object.values(config.env)];
  for (const environment of environments) {
    const binding = environment.ratelimits?.find((entry) => entry.name === "CATALOG_LIMITER");
    expect(binding?.simple).toEqual(expected);
  }
  const namespaces = environments.map(
    (environment) =>
      environment.ratelimits?.find((entry) => entry.name === "CATALOG_LIMITER")?.namespace_id,
  );
  expect(new Set(namespaces).size).toBe(namespaces.length);
});
