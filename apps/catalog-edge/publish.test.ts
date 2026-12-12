import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { refreshOpenFoodFactsDeltas } from "../../packages/off-import/src/delta.ts";
import { publishOpenFoodFactsCatalog } from "../../packages/off-import/src/index.ts";
import { openFoodFactsCatalog } from "../../packages/off-import/src/manifest.ts";
import { publishCatalogToR2, refreshPublishedOpenFoodFacts } from "./publish.ts";
import { readCatalogState } from "./state.ts";
import { type CatalogEnvironment, createCatalogWorker } from "./worker.ts";

// Each request runs in a cold isolate without an edge cache, so it reads R2 again.
const serve = (request: Request, env: CatalogEnvironment) =>
  createCatalogWorker({ cache: () => null }).fetch(request, env);

test("rejects a stale R2 publication after two restores reactivate the original release", async () => {
  const directory = await mkdtemp(join(tmpdir(), "edo-r2-reactivation-test-"));
  try {
    const provider = openFoodFactsCatalog.provider;
    const active = `${provider}/state.json`;
    const objects = new Map<string, Buffer>();
    const etag = (data: Buffer) => `"${createHash("md5").update(data).digest("hex")}"`;
    const precondition = () =>
      Object.assign(new Error("PreconditionFailed"), { stderr: "(PreconditionFailed)" });
    const r2: Parameters<typeof publishCatalogToR2>[0] = async (operation, key, ...args) => {
      if (operation === "get-object") {
        const object = objects.get(key);
        if (!object || !args[0]) throw new Error("Missing fixture object");
        await writeFile(args[0], object);
        return { ETag: etag(object) };
      }
      expect(operation).toBe("put-object");
      const [condition, observed, flag, path] = args;
      expect(flag).toBe("--body");
      if (!path) throw new Error("Missing fixture upload");
      const body = await readFile(path);
      const object = objects.get(key);
      if (condition === "--if-match") {
        if (!object || observed !== etag(object)) throw precondition();
      } else {
        expect([condition, observed]).toEqual(["--if-none-match", "*"]);
        if (object) throw precondition();
      }
      objects.set(key, body);
      return { ETag: etag(body) };
    };
    async function fixture(name: string, code: string) {
      const root = join(directory, name);
      await mkdir(root);
      const inputPath = join(root, "source.jsonl.gz");
      await writeFile(
        inputPath,
        gzipSync(JSON.stringify({ code, countries_tags: ["en:germany"], product_name: name })),
      );
      await publishOpenFoodFactsCatalog({ root, release: name, inputPath });
      const raw = await readFile(join(root, provider, "active.json"));
      return { root, sha: createHash("sha256").update(raw).digest("hex") };
    }
    function current() {
      const raw = objects.get(active);
      if (!raw) throw new Error("Missing fixture state");
      return { etag: etag(raw), state: readCatalogState(JSON.parse(raw.toString("utf8"))) };
    }
    async function publish(
      root: string,
      observed: ReturnType<typeof current> | undefined,
      transport = r2,
    ) {
      const scratch = await mkdtemp(join(directory, "publisher-"));
      return publishCatalogToR2(transport, root, provider, observed, scratch);
    }

    const first = await fixture("First fixture", "10000000");
    const second = await fixture("Second fixture", "10000001");
    const pending = await fixture("Pending fixture", "10000002");
    await publish(first.root, undefined);
    await publish(second.root, current());
    await publish(first.root, current());
    const selected = current();
    expect(selected.state.active).toBe(first.sha);

    const intervening: typeof r2 = async (operation, key, ...args) => {
      if (operation === "put-object" && key === active) {
        expect(args.slice(0, 2)).toEqual(["--if-match", selected.etag]);
        await publish(second.root, current());
        expect(current().state.active).toBe(second.sha);
        await publish(first.root, current());
        expect(current().state).toEqual(selected.state);
      }
      return r2(operation, key, ...args);
    };
    await expect(publish(pending.root, selected, intervening)).rejects.toThrow(
      "PreconditionFailed",
    );
    expect(current().state).toEqual(selected.state);
    expect(current().etag).not.toBe(selected.etag);

    const path = `${provider}/releases/${pending.sha}.json`;
    expect(objects.has(path)).toBe(true);
    const env: CatalogEnvironment = {
      CATALOG_LIMITER: { limit: async () => ({ success: true }) },
      CATALOGS: {
        async get(key) {
          const object = objects.get(key);
          if (!object) return null;
          const asResponse = () => new Response(new Uint8Array(object));
          return {
            size: object.byteLength,
            body: asResponse().body as ReadableStream,
            arrayBuffer: () => asResponse().arrayBuffer(),
          };
        },
      },
    };
    const request = () => new Request(`https://edo.timweb.app/catalog-preview/${path}`);
    expect((await serve(request(), env)).status).toBe(404);
    expect(await publish(pending.root, current())).toBe(pending.sha);
    expect((await serve(request(), env)).status).toBe(200);

    const alreadyActive = current();
    const refused: typeof r2 = (operation, key, ...args) => {
      if (operation === "put-object" && key === active) throw precondition();
      return r2(operation, key, ...args);
    };
    await expect(publish(pending.root, alreadyActive, refused)).rejects.toThrow(
      "PreconditionFailed",
    );
    expect(current()).toEqual(alreadyActive);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);

test("publishes and verifies catalog objects before the conditional active write", async () => {
  const root = await mkdtemp(join(tmpdir(), "edo-r2-publish-test-"));
  try {
    const inputPath = join(root, "source.jsonl.gz");
    await writeFile(
      inputPath,
      gzipSync(
        JSON.stringify({
          code: "10000000",
          countries_tags: ["en:germany"],
          product_name: "Fixture",
        }),
      ),
    );
    await publishOpenFoodFactsCatalog({ root, release: "full-fixture", inputPath });

    const objects = new Map<string, Buffer>();
    const writes: string[] = [];
    const active = "open-food-facts/state.json";
    const fakeR2: Parameters<typeof publishCatalogToR2>[0] = async (operation, key, ...args) => {
      if (operation === "get-object") {
        const object = objects.get(key);
        if (!object || !args[0]) throw new Error("test object is missing");
        await writeFile(args[0], object);
      } else {
        expect(operation).toBe("put-object");
        const [condition, etag, bodyFlag, path] = args;
        expect(bodyFlag).toBe("--body");
        if (!path) throw new Error("test upload body is missing");
        if (key === active && condition === "--if-match") {
          if (etag !== '"saved-object"') {
            throw Object.assign(new Error("PreconditionFailed"), {
              stderr: "(PreconditionFailed)",
            });
          }
          objects.set(key, await readFile(path));
          writes.push(key);
          return { ETag: '"saved-object"' };
        }
        if (objects.has(key)) {
          throw Object.assign(new Error("PreconditionFailed"), { stderr: "(PreconditionFailed)" });
        }
        expect(args.slice(0, 2)).toEqual(["--if-none-match", "*"]);
        objects.set(key, await readFile(path));
        writes.push(key);
      }
      return { ETag: '"saved-object"' };
    };

    const sha = await publishCatalogToR2(fakeR2, root, "open-food-facts", undefined, root);
    expect(writes.at(-1)).toBe(active);
    const activeObject = objects.get(active);
    if (!activeObject) throw new Error("Expected active state");
    const state = JSON.parse(activeObject.toString("utf8"));
    expect(state.active).toBe(sha);
    expect(objects.has(`open-food-facts/releases/${sha}.json`)).toBe(true);
    const indexKey = `open-food-facts/lookup/${sha}.json`;
    const index = objects.get(indexKey);
    if (!index) throw new Error("Expected the published lookup index");
    expect(state.barcodeIndexes).toEqual({
      [sha]: createHash("sha256").update(index).digest("hex"),
    });

    await expect(
      publishCatalogToR2(fakeR2, root, "open-food-facts", { etag: '"stale-object"', state }, root),
    ).rejects.toThrow("PreconditionFailed");
    expect(writes.filter((key) => key === active)).toHaveLength(1);

    const env: CatalogEnvironment = {
      CATALOG_LIMITER: { limit: async () => ({ success: true }) },
      CATALOGS: {
        async get(key) {
          const object = objects.get(key);
          if (!object) return null;
          const body = new Response(new Uint8Array(object));
          return {
            size: object.byteLength,
            body: body.body as ReadableStream,
            arrayBuffer: () => new Response(new Uint8Array(object)).arrayBuffer(),
          };
        },
      },
    };
    const request = () =>
      new Request("https://edo.timweb.app/catalog-preview/open-food-facts/barcodes/10000000");
    const response = await serve(request(), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      releaseManifestSha256: sha,
      products: [{ name: "Fixture", release: "full-fixture" }],
    });
    objects.set(indexKey, Buffer.from("{}"));
    expect((await serve(request(), env)).status).toBe(503);

    objects.set(indexKey, index);
    objects.set(
      active,
      Buffer.from(JSON.stringify({ ...state, releases: { [sha]: "f".repeat(64) } })),
    );
    expect((await serve(request(), env)).status).toBe(503);

    objects.set(active, activeObject);
    await writeFile(
      inputPath,
      gzipSync(
        JSON.stringify({
          code: "10000001",
          countries_tags: ["en:germany"],
          product_name: "Next fixture",
        }),
      ),
    );
    const candidate = await publishOpenFoodFactsCatalog({
      root,
      release: "next-fixture",
      inputPath,
    });
    const candidateRaw = await readFile(join(root, "open-food-facts", "active.json"));
    const candidateDigest = createHash("sha256").update(candidateRaw).digest("hex");
    const candidateKey = `open-food-facts/releases/${candidateDigest}.json`;
    const candidatePath = `artifacts/${candidate.artifact.sha256}.sqlite`;
    const oldPublication = { etag: '"saved-object"', state };
    const interruptedR2: typeof fakeR2 = async (operation, key, ...args) => {
      if (operation === "get-object" && key === candidateKey) {
        expect(objects.get(candidateKey)).toEqual(candidateRaw);
        expect(objects.has(`open-food-facts/${candidatePath}`)).toBe(true);
        throw new Error("Interrupted candidate manifest read-back");
      }
      return fakeR2(operation, key, ...args);
    };
    await expect(
      publishCatalogToR2(interruptedR2, root, "open-food-facts", oldPublication, root),
    ).rejects.toThrow("Interrupted candidate manifest read-back");
    expect(objects.get(active)).toEqual(activeObject);
    expect(writes.filter((key) => key === active)).toHaveLength(1);
    const publicObject = (path: string) =>
      serve(new Request(`https://edo.timweb.app/catalog-preview/open-food-facts/${path}`), env);
    expect(await (await publicObject("active.json")).json()).toMatchObject({
      source: { release: "full-fixture" },
    });
    expect((await serve(request(), env)).status).toBe(200);
    expect((await publicObject(`releases/${candidateDigest}.json`)).status).toBe(404);
    expect((await publicObject(candidatePath)).status).toBe(404);

    const next = await publishCatalogToR2(fakeR2, root, "open-food-facts", oldPublication, root);
    expect(next).toBe(candidateDigest);
    expect(next).not.toBe(sha);
    const nextState = objects.get(active);
    const nextIndex = objects.get(`open-food-facts/lookup/${next}.json`);
    if (!nextState || !nextIndex) throw new Error("Expected the next publication");
    expect(JSON.parse(nextState.toString("utf8"))).toMatchObject({
      active: next,
      releases: state.releases,
      barcodeIndexes: {
        [sha]: state.barcodeIndexes[sha],
        [next]: createHash("sha256").update(nextIndex).digest("hex"),
      },
    });
    expect(await (await publicObject("active.json")).json()).toMatchObject({
      source: { release: "next-fixture" },
    });
    expect((await publicObject(`releases/${sha}.json`)).status).toBe(200);
    expect((await publicObject(`releases/${next}.json`)).status).toBe(200);
    expect((await publicObject(candidatePath)).status).toBe(200);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a nightly activation only after its conditional R2 write", async () => {
  const root = await mkdtemp(join(tmpdir(), "edo-r2-nightly-test-"));
  try {
    const begin = Math.floor(Date.now() / 1_000) - 10_800;
    const initial = begin + 3_600;
    const next = initial + 3_600;
    const firstWindow = `openfoodfacts_products_${begin}_${initial}.json.gz`;
    const nextWindow = `openfoodfacts_products_${initial}_${next}.json.gz`;
    const activeKey = "open-food-facts/state.json";
    const product = (name: string, modified: number) => {
      const record = {
        _id: "10000000",
        code: "10000000",
        product_name: name,
        countries_tags: ["en:germany"],
        last_modified_t: modified,
        rev: 1,
      };
      return gzipSync(`${JSON.stringify(record)}\n`);
    };

    const inputPath = join(root, "source.jsonl.gz");
    await writeFile(inputPath, product("Initial fixture", begin + 10));
    await publishOpenFoodFactsCatalog({
      root,
      inputPath,
      release: "full-fixture",
      lastModified: new Date((begin + 60) * 1_000).toISOString(),
    });
    await refreshOpenFoodFactsDeltas(root, {
      bootstrapFrom: begin,
      async fetcher(input) {
        if (input === openFoodFactsCatalog.deltaIndexUrl) return new Response(firstWindow);
        expect(new URL(String(input)).pathname.endsWith(`/${firstWindow}`)).toBe(true);
        return new Response(new Uint8Array(product("Initial fixture", begin + 30)));
      },
    });

    const objects = new Map<string, Buffer>();
    let latestStateWrite: number | null = null;
    let rejectUpdate = false;
    let loseActivationReply = false;
    let activationAttempts = 0;
    const etag = (value: Buffer | undefined) =>
      value ? `"${createHash("sha256").update(value).digest("hex")}"` : undefined;
    const fakeR2: Parameters<typeof refreshPublishedOpenFoodFacts>[0] = async (
      operation,
      key,
      ...args
    ) => {
      const saved = objects.get(key);
      if (operation === "head-object") {
        expect(key).toBe(activeKey);
        if (!saved) throw new Error("Test object is missing");
        return { ETag: etag(saved) };
      }
      if (operation === "get-object") {
        if (!saved || !args[0]) throw new Error("Test object is missing");
        await writeFile(args[0], saved);
        return { ETag: etag(saved) };
      }
      expect(operation).toBe("put-object");
      if (key === activeKey) activationAttempts += 1;
      const [condition, expected, bodyFlag, path] = args;
      expect(bodyFlag).toBe("--body");
      if (!path) throw new Error("Test upload body is missing");
      const matches = condition === "--if-match" ? expected === etag(saved) : !saved;
      if (!matches || (rejectUpdate && key === activeKey)) {
        throw Object.assign(new Error("PreconditionFailed"), { stderr: "(PreconditionFailed)" });
      }
      const value = await readFile(path);
      objects.set(key, value);
      if (key === activeKey) {
        latestStateWrite = Date.now();
        if (loseActivationReply) {
          loseActivationReply = false;
          throw Object.assign(new Error("The activation acknowledgement was lost"), {
            stderr: "(PreconditionFailed)",
          });
        }
      }
      return { ETag: etag(value) };
    };

    const initialRelease = await publishCatalogToR2(
      fakeR2,
      root,
      "open-food-facts",
      undefined,
      root,
    );
    const initialState = objects.get(activeKey);
    latestStateWrite = null;
    let index = firstWindow;
    const checkNightly = async (beforeIndex?: () => Promise<void>) => {
      const scratch = await mkdtemp(join(root, "nightly-"));
      return refreshPublishedOpenFoodFacts(fakeR2, scratch, async (input) => {
        if (input === openFoodFactsCatalog.deltaIndexUrl) {
          await beforeIndex?.();
          return new Response(index);
        }
        expect(new URL(String(input)).pathname.endsWith(`/${nextWindow}`)).toBe(true);
        return new Response(new Uint8Array(product("Updated fixture", initial + 30)));
      });
    };
    expect(await checkNightly()).toMatchObject({
      status: "unchanged",
      release: initialRelease,
      cursor: initial,
      rows: 1,
      sourceLastModified: new Date(initial * 1_000).toISOString(),
      activationConfirmedAt: null,
    });
    expect(latestStateWrite).toBeNull();

    index = `${firstWindow}\n${nextWindow}`;
    rejectUpdate = true;
    await expect(checkNightly()).rejects.toThrow("PreconditionFailed");
    expect(objects.get(activeKey)).toEqual(initialState);
    expect(latestStateWrite).toBeNull();

    rejectUpdate = false;
    loseActivationReply = true;
    const beforeActivation = activationAttempts;
    const published = await checkNightly();
    expect(loseActivationReply).toBe(false);
    expect(activationAttempts).toBe(beforeActivation + 1);
    const state = JSON.parse(objects.get(activeKey)?.toString("utf8") ?? "");
    expect(published).toMatchObject({
      status: "published",
      release: state.active,
      artifactSha256: state.releases[state.active],
      cursor: next,
      rows: 1,
      sourceLastModified: new Date(next * 1_000).toISOString(),
    });
    expect(published.release).not.toBe(initialRelease);
    expect(published.sourceRelease).toContain(String(next));
    expect(latestStateWrite).not.toBeNull();
    expect(Date.parse(published.activationConfirmedAt ?? "")).toBeGreaterThanOrEqual(
      latestStateWrite ?? Number.NaN,
    );
    expect(Date.parse(published.activationConfirmedAt ?? "")).toBeLessThanOrEqual(Date.now());

    latestStateWrite = null;
    expect(await checkNightly()).toEqual({
      ...published,
      status: "unchanged",
      activationConfirmedAt: null,
    });
    expect(latestStateWrite).toBeNull();

    await expect(
      checkNightly(async () => {
        const observed = etag(objects.get(activeKey));
        if (!observed) throw new Error("Missing fixture ETag");
        const scratch = await mkdtemp(join(root, "restore-"));
        const restored = await publishCatalogToR2(
          fakeR2,
          root,
          "open-food-facts",
          { etag: observed, state: readCatalogState(state) },
          scratch,
        );
        expect(restored).toBe(initialRelease);
      }),
    ).rejects.toThrow("Catalog activation changed during the refresh");
    expect(JSON.parse(objects.get(activeKey)?.toString("utf8") ?? "").active).toBe(initialRelease);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
