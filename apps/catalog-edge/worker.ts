import {
  type CatalogManifest,
  type CatalogProvider,
  compatibleCatalog,
} from "../../packages/catalog-import/src/manifest.ts";
import {
  decodePackagedFood,
  normalizeOpenFoodFactsBarcode,
  type PackagedFood,
} from "../../packages/core/src/packaged-food.ts";
import {
  type CatalogState,
  checksum,
  maxBlsManifestBytes,
  maxManifestBytes,
  maxStateBytes,
  readCatalogState,
} from "./state.ts";

interface StoredObject {
  body: ReadableStream;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
/** Workers Rate Limiting binding, configured in wrangler.jsonc. */
export interface CatalogLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
export interface CatalogEnvironment {
  CATALOGS: { get(key: string): Promise<StoredObject | null> };
  CATALOG_LIMITER: CatalogLimiter;
}
/** The part of the Workers Cache API (`caches.default`) that the Worker uses. */
export interface EdgeCache {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
  delete(key: string): Promise<boolean>;
}
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}
export interface CatalogWorkerOptions {
  cache?: () => EdgeCache | null;
  now?: () => number;
}

/** How long an isolate reuses a parsed state.json before reading it from R2 again. */
export const stateTtlMilliseconds = 30_000;
/** Edge cache lifetime of objects whose key names their release or SHA-256. */
export const contentCacheSeconds = 24 * 60 * 60;
/** Matches `simple.period` of the CATALOG_LIMITER binding in wrangler.jsonc. */
export const limitPeriodSeconds = 60;
const maxRememberedReleases = 4;
const maxIndexBytes = 32 * 1024;
const maxShardBytes = 8 * 1024 * 1024;

const root = "/catalog-preview";
const providers = {
  bls: {
    license: "https://creativecommons.org/licenses/by/4.0/",
    source: "https://doi.org/10.25826/Data20251217-134202-0",
  },
  "open-food-facts": {
    license: "https://opendatacommons.org/licenses/odbl/1-0/",
    source: "https://world.openfoodfacts.org/data",
  },
};
const immutable = "public, max-age=31536000, immutable";
const decoder = new TextDecoder("utf-8", { fatal: true });
const retryAfter = { "Retry-After": String(limitPeriodSeconds) };

export async function sha256(bytes: ArrayBuffer) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Multiplicative hash spreads related retail codes across shards.
export function shardFor(code: string) {
  let value = 2166136261;
  for (const digit of code) value = Math.imul(value ^ digit.charCodeAt(0), 16777619);
  return (value >>> 24).toString(16).padStart(2, "0");
}

// One host or phone usually controls a whole IPv6 /64, so it shares one limit.
export function clientKey(address: string | null) {
  const ip = address?.trim().toLowerCase();
  if (!ip) return "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [
          ...left,
          ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"),
          ...right,
        ];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

async function parseJson(bytes: ArrayBuffer, limit: number) {
  if (bytes.byteLength > limit) throw new Error("Catalog JSON object is oversized");
  return { bytes, value: JSON.parse(decoder.decode(bytes)) as unknown, sha: await sha256(bytes) };
}

async function readJsonObject(object: StoredObject, limit: number) {
  if (object.size > limit) throw new Error("Catalog JSON object is oversized");
  const bytes = await object.arrayBuffer();
  if (bytes.byteLength !== object.size)
    throw new Error("Catalog JSON object has an unexpected size");
  return parseJson(bytes, limit);
}

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

function defaultCache() {
  const storage = (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches;
  return storage?.default ?? null;
}

/**
 * Asks the rate limiter whether this client may continue. A limiter outage lets the request
 * through: the catalog stays up, and the account's spending limit still bounds the cost.
 */
async function allowed(env: CatalogEnvironment, key: string) {
  try {
    return (await env.CATALOG_LIMITER.limit({ key })).success;
  } catch {
    return true;
  }
}

interface Reads {
  bucket: CatalogEnvironment["CATALOGS"];
  cache: EdgeCache | null;
  origin: string;
  background(promise: Promise<unknown>): void;
}

/**
 * Reads a JSON object whose R2 key names its release or SHA-256 and which is never rewritten
 * once published. The edge cache only receives bytes that passed the size and digest checks, and
 * a cached copy is checked again before use. A copy that fails is dropped and R2 is read instead.
 */
async function readContent(reads: Reads, key: string, limit: number, digest: string | undefined) {
  const address = `${reads.origin}/__edo-cache/v1/${key}`;
  let stale = false;
  if (reads.cache) {
    const hit = await reads.cache.match(address).catch(() => undefined);
    if (hit) {
      const cached = await hit
        .arrayBuffer()
        .then((bytes) => parseJson(bytes, limit))
        .catch(() => null);
      if (cached && (digest === undefined || cached.sha === digest)) return cached;
      stale = true;
    }
  }
  // A verified R2 copy replaces a stale cached one. Otherwise the stale copy is dropped, so a
  // background delete never races the put of a good copy.
  const dropStale = () => {
    if (stale && reads.cache) reads.background(reads.cache.delete(address));
  };
  const object = await reads.bucket.get(key).catch((error: unknown) => {
    dropStale();
    throw error;
  });
  if (!object) {
    dropStale();
    return null;
  }
  const read = await readJsonObject(object, limit).catch((error: unknown) => {
    dropStale();
    throw error;
  });
  if (digest !== undefined && read.sha !== digest) {
    dropStale();
    throw new Error("Catalog object does not match its published digest");
  }
  if (reads.cache) {
    const copy = new Response(read.bytes.slice(0), {
      headers: {
        "Cache-Control": `max-age=${contentCacheSeconds}`,
        "Content-Type": "application/json",
      },
    });
    reads.background(reads.cache.put(address, copy));
  }
  return read;
}

interface OpenFoodFactsRelease {
  sha: string;
  manifest: CatalogManifest;
  index: Record<string, string>;
}

export function createCatalogWorker({
  cache = defaultCache,
  now = Date.now,
}: CatalogWorkerOptions = {}) {
  // Parsed state.json per provider. A new release is served within stateTtlMilliseconds.
  const states = new Map<CatalogProvider, { state: CatalogState; readAt: number }>();
  // Verified manifest and barcode index of recently active releases.
  const releases = new Map<string, OpenFoodFactsRelease>();

  async function currentState(bucket: Reads["bucket"], provider: CatalogProvider) {
    const time = now();
    const known = states.get(provider);
    if (known && time >= known.readAt && time - known.readAt < stateTtlMilliseconds)
      return known.state;
    states.delete(provider);
    const object = await bucket.get(`${provider}/state.json`);
    if (!object) return null;
    const { value } = await readJsonObject(object, maxStateBytes);
    const state = readCatalogState(value);
    states.set(provider, { state, readAt: time });
    return state;
  }

  async function openFoodFactsRelease(reads: Reads, state: CatalogState) {
    const prefix = "open-food-facts";
    const artifact = state.releases[state.active];
    const expectedIndex = state.barcodeIndexes?.[state.active];
    const memo = `${state.active}:${artifact}:${expectedIndex ?? ""}`;
    const known = releases.get(memo);
    if (known) return known;

    const active = await readContent(
      reads,
      `${prefix}/releases/${state.active}.json`,
      maxManifestBytes,
      state.active,
    );
    if (!active) throw new Error("Published catalog manifest is missing");
    const manifest = compatibleCatalog(active.value, prefix, [1]);
    if (!manifest) throw new Error("Unsupported Open Food Facts release");
    if (manifest.artifact.sha256 !== artifact)
      throw new Error("Published catalog artifact does not match its registration");
    const indexed = await readContent(
      reads,
      `${prefix}/lookup/${active.sha}.json`,
      maxIndexBytes,
      expectedIndex,
    );
    if (!indexed) throw new Error("Published barcode index is missing");
    const index = indexed.value;
    if (
      !index ||
      typeof index !== "object" ||
      Array.isArray(index) ||
      !Object.entries(index).every(
        ([shard, digest]) =>
          /^[a-f0-9]{2}$/.test(shard) && typeof digest === "string" && checksum.test(digest),
      )
    ) {
      throw new Error("Invalid barcode index");
    }
    const release = { sha: active.sha, manifest, index: index as Record<string, string> };
    if (releases.size >= maxRememberedReleases) {
      const oldest = releases.keys().next().value;
      if (oldest !== undefined) releases.delete(oldest);
    }
    releases.set(memo, release);
    return release;
  }

  async function lookup(reads: Reads, code: string) {
    const key = code.length <= 64 ? normalizeOpenFoodFactsBarcode(code) : null;
    if (!key) return json({ status: "invalid" }, 400);
    const prefix = "open-food-facts";
    const state = await currentState(reads.bucket, prefix);
    if (!state) throw new Error("Catalog publication state is missing");
    const { sha, manifest, index } = await openFoodFactsRelease(reads, state);
    const shardDigest = index[shardFor(key)];
    if (shardDigest === undefined) return json({ status: "not-found" }, 404);

    const shard = await readContent(
      reads,
      `${prefix}/shards/${shardDigest}.json`,
      maxShardBytes,
      shardDigest,
    );
    if (!shard?.value || typeof shard.value !== "object" || Array.isArray(shard.value)) {
      throw new Error("Invalid barcode shard");
    }
    const entries = shard.value as Record<string, unknown>;
    if (!Object.hasOwn(entries, key)) return json({ status: "not-found" }, 404);
    const candidates = entries[key];
    if (!Array.isArray(candidates) || candidates.length === 0) {
      throw new Error("Invalid barcode candidates");
    }
    const products: PackagedFood[] = [];
    const sourceIds = new Set<string>();
    for (const candidate of candidates as unknown[]) {
      const product =
        candidate !== null && typeof candidate === "object"
          ? decodePackagedFood({ ...candidate, release: manifest.source.release })
          : null;
      if (
        !product ||
        normalizeOpenFoodFactsBarcode(product.barcode) !== key ||
        sourceIds.has(product.id.sourceId)
      ) {
        throw new Error("Invalid barcode product");
      }
      sourceIds.add(product.id.sourceId);
      products.push(product);
    }
    products.sort((left, right) => Number(right.barcode === code) - Number(left.barcode === code));
    return json(
      {
        status: "found",
        source: "catalog",
        products,
        releaseManifestSha256: sha,
        checkedAt: Date.now(),
        attribution: {
          name: "Open Food Facts contributors",
          ...providers[prefix],
          catalog: `${root}/${prefix}/releases/${sha}.json`,
        },
      },
      200,
    );
  }

  async function asset(
    request: Request,
    env: CatalogEnvironment,
    reads: Reads,
    provider: CatalogProvider,
    route: string,
  ) {
    const active = route === "active.json";
    const match = /^(?:releases\/([a-f0-9]{64})\.json|artifacts\/([a-f0-9]{64})\.sqlite)$/.exec(
      route,
    );
    const hash = match?.[1] ?? match?.[2];
    if (!active && !hash) return new Response(null, { status: 404 });

    const state = await currentState(reads.bucket, provider);
    if (!state) return new Response(null, { status: active ? 503 : 404 });
    if (hash) {
      const published = match?.[1]
        ? Object.hasOwn(state.releases, hash)
        : Object.values(state.releases).includes(hash);
      if (!published) return new Response(null, { status: 404 });
    }
    const artifact = Boolean(match?.[2]);
    const digest = hash ?? state.active;
    const manifest = artifact
      ? null
      : await readContent(
          reads,
          `${provider}/releases/${digest}.json`,
          provider === "bls" ? maxBlsManifestBytes : maxManifestBytes,
          digest,
        );
    if (!artifact && !manifest) return new Response(null, { status: active ? 503 : 404 });
    const { license, source } = providers[provider];
    const headers = new Headers({
      "Content-Type": artifact ? "application/vnd.sqlite3" : "application/json",
      "Cache-Control": `${hash ? immutable : "no-cache"}${provider === "bls" ? ", no-transform" : ""}`,
      "X-Content-Type-Options": "nosniff",
      Link: `<${license}>; rel="license", <${source}>; rel="cite-as"`,
    });
    if (hash) {
      const etag = `"${hash}"`;
      headers.set("ETag", etag);
      const tags = request.headers
        .get("If-None-Match")
        ?.split(",")
        .map((tag) => tag.trim());
      if (tags?.some((tag) => tag === "*" || tag === etag || tag === `W/${etag}`))
        return new Response(null, { status: 304, headers });
    }
    if (manifest) {
      headers.set("Content-Length", String(manifest.bytes.byteLength));
      return new Response(request.method === "HEAD" ? null : manifest.bytes, { headers });
    }
    // Artifacts stream from R2 unverified and uncached, so each client gets a bounded share.
    const client = clientKey(request.headers.get("CF-Connecting-IP"));
    if (!(await allowed(env, `download:${client}`)))
      return new Response(null, {
        status: 429,
        headers: { "Cache-Control": "no-store", ...retryAfter },
      });
    const object = await reads.bucket.get(`${provider}/${route}`);
    if (!object) return new Response(null, { status: 404 });
    headers.set("Content-Length", String(object.size));
    if (request.method === "HEAD") await object.body.cancel();
    return new Response(request.method === "HEAD" ? null : object.body, { headers });
  }

  return {
    async fetch(
      request: Request,
      env: CatalogEnvironment,
      context?: ExecutionContext,
    ): Promise<Response> {
      if (request.method !== "GET" && request.method !== "HEAD")
        return new Response(null, { status: 405 });
      const url = new URL(request.url);
      const match = /^\/catalog-preview\/(bls|open-food-facts)\/(.+)$/.exec(url.pathname);
      if (!match) return new Response(null, { status: 404 });
      const [, provider, route] = match;
      if ((provider !== "bls" && provider !== "open-food-facts") || !route)
        return new Response(null, { status: 404 });
      const reads: Reads = {
        bucket: env.CATALOGS,
        cache: null,
        origin: url.origin,
        background(promise) {
          const settled = promise.catch(() => undefined);
          context?.waitUntil(settled);
        },
      };
      try {
        reads.cache = cache();
      } catch {
        // Without the Cache API every read goes to R2 and is verified as before.
      }
      try {
        if (
          provider === "open-food-facts" &&
          route.startsWith("barcodes/") &&
          request.method === "GET"
        ) {
          const client = clientKey(request.headers.get("CF-Connecting-IP"));
          if (!(await allowed(env, `lookup:${client}`)))
            return json({ status: "rate-limited" }, 429, retryAfter);
          return await lookup(reads, route.slice("barcodes/".length));
        }
        return await asset(request, env, reads, provider, route);
      } catch {
        return json({ status: "unavailable" }, 503);
      }
    },
  };
}

export default createCatalogWorker();
