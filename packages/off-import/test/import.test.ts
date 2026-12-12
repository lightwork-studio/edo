import { createHash } from "node:crypto";
import { copyFile, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { publishCatalog } from "@edo/catalog-import";
import { nutritionForPortion } from "@edo/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createBarcodeLookup,
  type LiveBarcodeResult,
  normalizeLookupCode,
  openOpenFoodFactsCatalog,
  publishOpenFoodFactsCatalog,
} from "../src/index.ts";
import { restoreOpenFoodFactsRelease } from "../src/publish.ts";

vi.setConfig({ testTimeout: 20_000 });

let directory: string;
let inputPath: string;
let root: string;
const provider = "open-food-facts";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "edo-off-"));
  inputPath = join(directory, "source.jsonl.gz");
  root = join(directory, "catalogs");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function exportRows(...rows: unknown[]): Promise<void> {
  return writeFile(inputPath, gzipSync(rows.map((row) => JSON.stringify(row)).join("\n")));
}

const baseProduct = {
  _id: "034000470693",
  code: "034000470693",
  product_name_de: "Möhrensaft",
  product_name_en: "Carrot juice",
  countries_tags: ["en:germany"],
  serving_quantity: 200,
  serving_quantity_unit: "mL",
  nutrition: {
    aggregated_set: {
      per: "100ml",
      preparation: "as_sold",
      nutrients: {
        "energy-kcal": { value: 42, unit: "kcal" },
        proteins: { value: 0, unit: "g" },
        carbohydrates: { value: 9500, unit: "mg" },
        fat: { value: 0.2, modifier: "≤", unit: "g" },
        fiber: { value: 0, modifier: "~", unit: "g" },
      },
    },
  },
};

it.each([
  {
    schemaVersion: 2,
    change: "PRAGMA user_version = 2",
    error: /unsupported Open Food Facts catalog manifest/i,
  },
  {
    schemaVersion: 1,
    change: "UPDATE catalog_metadata SET release = 'another release'",
    error: /catalog metadata does not match/i,
  },
])(
  "preserves the active release when the restore target fails $error",
  async ({ schemaVersion, change, error }) => {
    await exportRows(baseProduct);
    const supported = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
    const activation = join(root, provider, "active.json");
    const supportedBytes = await readFile(activation);
    const supportedDigest = createHash("sha256").update(supportedBytes).digest("hex");
    await publishCatalog(
      { ...supported, root, inputPath, schemaVersion },
      {
        async build(_input, output) {
          await copyFile(
            join(root, provider, "artifacts", `${supported.artifact.sha256}.sqlite`),
            output,
          );
          using database = new DatabaseSync(output);
          database.exec(change);
          return supported.counts;
        },
        async validate() {},
      },
    );
    const incompatibleDigest = createHash("sha256")
      .update(await readFile(activation))
      .digest("hex");

    await expect(restoreOpenFoodFactsRelease(root, supportedDigest)).resolves.toEqual(supported);
    await expect(restoreOpenFoodFactsRelease(root, incompatibleDigest)).rejects.toThrow(error);
    expect(await readFile(activation)).toEqual(supportedBytes);
  },
);

it("opens a verified release and preserves exact and alternate barcode candidates", async () => {
  await expect(openOpenFoodFactsCatalog(root)).resolves.toBeNull();
  const alternate = {
    ...baseProduct,
    _id: "0034000470693",
    code: "0034000470693",
    nutrition: null,
  };
  await exportRows(baseProduct, alternate);
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  using old = await openOpenFoodFactsCatalog(root);
  if (!old) throw new Error("Expected the active catalog");
  expect(old?.manifest.attribution.license).toBe("ODbL-1.0");
  expect(Reflect.set(old.manifest.source, "release", "another-release")).toBe(false);
  expect(old?.lookupBarcode(baseProduct.code)).toMatchObject([
    {
      barcode: baseProduct.code,
      id: { provider, sourceId: baseProduct._id },
      release: "fixture-1",
      name: "Möhrensaft",
      alternateName: "Carrot juice",
      preparation: "as-sold",
      nutrition: {
        basis: "per-100-ml",
        portionSize: { amount: 200, unit: "ml" },
        nutrients: { kcal: 42, proteinG: 0, fatG: null },
      },
    },
    {
      barcode: alternate.code,
      id: { provider, sourceId: alternate._id },
      nutrition: {
        basis: "per-portion",
        portionSize: { amount: 200, unit: "ml" },
        nutrients: { kcal: null },
      },
    },
  ]);
  expect(old?.lookupBarcode(alternate.code).map((candidate) => candidate.barcode)).toEqual([
    alternate.code,
    baseProduct.code,
  ]);
  expect(old?.lookupBarcode("not-a-barcode")).toEqual([]);
  expect(old?.lookupBarcode("0123456789")).toEqual([]);

  await exportRows(baseProduct);
  const next = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-2" });
  {
    using current = await openOpenFoodFactsCatalog(root);
    expect(current?.manifest.source.release).toBe("fixture-2");
    expect(current?.lookupBarcode(alternate.code).map((candidate) => candidate.barcode)).toEqual([
      baseProduct.code,
    ]);
  }
  expect(old?.lookupBarcode(alternate.code)).toHaveLength(2);

  {
    await using file = await open(
      join(root, provider, "artifacts", `${next.artifact.sha256}.sqlite`),
      "r+",
    );
    await file.write(Buffer.from([0]), 0, 1, 0);
  }
  await expect(openOpenFoodFactsCatalog(root)).rejects.toThrow(/checksum/);
  old[Symbol.dispose]();
  expect(() => old[Symbol.dispose]()).not.toThrow();
});

it("omits implausible nutrients when reading an already-published v1 artifact", async () => {
  await exportRows(baseProduct);
  const current = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-v1" });
  const publishedPath = join(root, provider, "artifacts", `${current.artifact.sha256}.sqlite`);
  const legacy = await publishCatalog(
    { ...current, root, inputPath, importerVersion: "1" },
    {
      async build(_inputPath, artifactPath) {
        await copyFile(publishedPath, artifactPath);
        using database = new DatabaseSync(artifactPath);
        database.exec(`
          UPDATE food SET nutrition_basis = 'per-portion', portion_amount = 4, portion_unit = 'g',
            kcal = 400, fat_g = 9;
        `);
        return current.counts;
      },
      async validate(artifactPath) {
        using database = new DatabaseSync(artifactPath, { readOnly: true });
        expect(database.prepare("SELECT kcal, fat_g FROM food").get()).toEqual({
          kcal: 400,
          fat_g: 9,
        });
      },
    },
  );

  using reader = await openOpenFoodFactsCatalog(root);
  expect(reader?.manifest.importerVersion).toBe("1");
  expect(reader?.lookupBarcode(baseProduct.code)).toMatchObject([
    {
      nutrition: {
        basis: "per-portion",
        portionSize: { amount: 4, unit: "g" },
        nutrients: { kcal: null, proteinG: 0, availableCarbohydratesG: null, fatG: null },
      },
    },
  ]);
  using unchanged = new DatabaseSync(
    join(root, provider, "artifacts", `${legacy.artifact.sha256}.sqlite`),
    { readOnly: true },
  );
  expect(unchanged.prepare("SELECT kcal, fat_g FROM food").get()).toEqual({ kcal: 400, fat_g: 9 });
});

it("uses a verified catalog before a live fallback and picks up a new release", async () => {
  const live = vi.fn<() => Promise<LiveBarcodeResult>>(async () => ({ status: "not-found" }));
  using lookup = createBarcodeLookup(root, { liveLookup: live });
  await exportRows(baseProduct);
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "first" });
  await expect(lookup.lookupBarcode(baseProduct.code)).resolves.toMatchObject({
    status: "found",
    source: "catalog",
    products: [{ release: "first" }],
  });
  expect(live).not.toHaveBeenCalled();
  await expect(lookup.lookupBarcode("12345678")).resolves.toEqual({ status: "not-found" });
  expect(live).toHaveBeenCalledExactlyOnceWith("12345678");

  await publishOpenFoodFactsCatalog({ root, inputPath, release: "second" });
  await expect
    .poll(() => lookup.lookupBarcode(baseProduct.code), { timeout: 8_000 })
    .toMatchObject({
      status: "found",
      source: "catalog",
      products: [{ release: "second" }],
    });
  expect(live).toHaveBeenCalledTimes(1);
  lookup[Symbol.dispose]();
  await expect(lookup.lookupBarcode(baseProduct.code)).resolves.toEqual({ status: "unavailable" });
}, 20_000);

it("supports catalog-only lookup and recovers from a synchronously failing live adapter", async () => {
  using localOnly = createBarcodeLookup(root, { liveLookup: null });
  await expect(localOnly.lookupBarcode("12345678")).resolves.toEqual({ status: "unavailable" });
  await exportRows(baseProduct);
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "first" });
  await expect(localOnly.lookupBarcode("12345678")).resolves.toEqual({ status: "not-found" });
  using failing = createBarcodeLookup(root, {
    liveLookup() {
      throw new Error("Provider unavailable");
    },
  });
  await expect(failing.lookupBarcode("12345678")).resolves.toEqual({ status: "unavailable" });
});

it("preserves volume, leading zeros and candidates and indexes both display names", async () => {
  await exportRows(
    baseProduct,
    {
      ...baseProduct,
      _id: "0034000470693",
      code: "0034000470693",
      product_name_de: "Andere Packung",
      product_name_en: "Other package",
      nutrition: undefined,
    },
    baseProduct,
    { ...baseProduct, _id: "other-country", countries_tags: ["en:france"] },
    { ...baseProduct, _id: "old-record", deleted: true },
  );
  const manifest = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  expect(manifest.counts).toEqual({ accepted: 2, rejected: 1, skipped: 2 });
  const path = join(root, provider, "artifacts", `${manifest.artifact.sha256}.sqlite`);
  using db = new DatabaseSync(path, { readOnly: true });
  expect(db.prepare("SELECT release, provider, license_url FROM catalog_metadata").get()).toEqual({
    release: "fixture-1",
    provider,
    license_url: "https://opendatacommons.org/licenses/odbl/1-0/",
  });
  expect(
    db
      .prepare("SELECT code FROM barcode WHERE lookup_code=? ORDER BY code")
      .all(normalizeLookupCode("034000470693")),
  ).toEqual([{ code: "0034000470693" }, { code: "034000470693" }]);
  const query = db.prepare(
    `SELECT food.* FROM food_search JOIN food ON food.rowid=food_search.rowid
     WHERE food_search MATCH ?`,
  );
  expect(query.all("Carrot")).toMatchObject([
    {
      source_id: "034000470693",
      name: "Möhrensaft",
      nutrition_basis: "per-100-ml",
      kcal: 42,
      protein_g: 0,
      available_carbohydrates_g: 9.5,
      fat_g: null,
      fiber_g: null,
      portion_amount: 200,
      portion_unit: "ml",
    },
  ]);
  expect(query.all("Mohrensaft")).toHaveLength(1);
  expect(query.all("Packung")).toMatchObject([
    { source_id: "0034000470693", nutrition_basis: "per-portion", kcal: null },
  ]);
});

it("leaves nutrition unknown when the source only gives bounds or an estimate", async () => {
  await exportRows({
    ...baseProduct,
    nutrition: {
      aggregated_set: {
        per: "100ml",
        preparation: "as_sold",
        nutrients: {
          "energy-kcal": { value: 9, modifier: "≥", unit: "kcal" },
          proteins: { value: 1, modifier: "<", unit: "g" },
          carbohydrates: { value: 1, modifier: ">", unit: "g" },
          fat: { value: 4, modifier: "~", unit: "g" },
          fiber: { value: 0, modifier: "-", unit: "g" },
        },
      },
    },
  });
  const manifest = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  using db = new DatabaseSync(
    join(root, provider, "artifacts", `${manifest.artifact.sha256}.sqlite`),
  );
  expect(db.prepare("SELECT nutrition_basis, kcal FROM food").get()).toEqual({
    nutrition_basis: "per-portion",
    kcal: null,
  });
});

it("keeps long store codes and converts explicitly reported kilojoules", async () => {
  const code = "00012345678901234567";
  await exportRows({
    ...baseProduct,
    _id: code,
    code,
    nutrition: {
      aggregated_set: {
        per: "100g",
        preparation: "prepared",
        nutrients: { "energy-kj": { value: 418.4, unit: "kJ" } },
      },
    },
  });
  const manifest = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  using db = new DatabaseSync(
    join(root, provider, "artifacts", `${manifest.artifact.sha256}.sqlite`),
  );
  expect(db.prepare("SELECT code, lookup_code FROM barcode").get()).toEqual({
    code,
    lookup_code: "12345678901234567",
  });
  expect(db.prepare("SELECT kcal FROM food").get()?.kcal).toBeCloseTo(100);
});

it("retains a single labeled serving even if the serving size is missing", async () => {
  const serving = {
    per: "serving",
    preparation: "prepared",
    source: "packaging",
    nutrients: { "energy-kcal": { value: 41, unit: "kcal" } },
  };
  await exportRows(
    { ...baseProduct, nutrition: { input_sets: [serving] } },
    {
      ...baseProduct,
      _id: "labeled-serving",
      nutrition: { input_sets: [{ ...serving, per_quantity: 0.004, per_unit: "l" }] },
    },
    {
      ...baseProduct,
      _id: "conflicting-servings",
      nutrition: { input_sets: [serving, { ...serving, preparation: "as_sold" }] },
    },
  );
  const manifest = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  using db = new DatabaseSync(
    join(root, provider, "artifacts", `${manifest.artifact.sha256}.sqlite`),
  );
  const select = db.prepare(
    "SELECT nutrition_basis, preparation, kcal, portion_amount, portion_unit FROM food WHERE source_id=?",
  );
  expect(select.get(baseProduct._id)).toEqual({
    nutrition_basis: "per-portion",
    preparation: "prepared",
    kcal: 41,
    portion_amount: null,
    portion_unit: null,
  });
  expect(select.get("labeled-serving")).toMatchObject({ portion_amount: 4, portion_unit: "ml" });
  expect(select.get("conflicting-servings")).toMatchObject({ nutrition_basis: null, kcal: null });
});

it("sanitizes the selected reference without guessing density or replacing the reference", async () => {
  const serving = {
    per: "serving",
    preparation: "prepared",
    source: "packaging",
    per_quantity: 0.004,
    per_unit: "kg",
    nutrients: {
      "energy-kcal": { value: 400, unit: "kcal" },
      proteins: { value: 0, unit: "g" },
      fat: { value: 5500, unit: "mg" },
    },
  };
  await exportRows(
    { ...baseProduct, nutrition: { input_sets: [serving] } },
    {
      ...baseProduct,
      _id: "volume-serving",
      nutrition: { input_sets: [{ ...serving, per_unit: "l" }] },
    },
    {
      ...baseProduct,
      _id: "all-outliers",
      nutrition: {
        aggregated_set: {
          per: "100g",
          preparation: "as_sold",
          nutrients: { "energy-kcal": { value: 1001, unit: "kcal" } },
        },
        input_sets: [serving],
      },
    },
  );
  const manifest = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  expect(manifest).toMatchObject({ importerVersion: "7", schemaVersion: 1 });
  using db = new DatabaseSync(
    join(root, provider, "artifacts", `${manifest.artifact.sha256}.sqlite`),
    { readOnly: true },
  );
  const select = db.prepare("SELECT * FROM food WHERE source_id = ?");
  expect(select.get(baseProduct._id)).toMatchObject({
    nutrition_basis: "per-portion",
    preparation: "prepared",
    portion_amount: 4,
    portion_unit: "g",
    kcal: null,
    protein_g: 0,
    fat_g: null,
  });
  expect(select.get("volume-serving")).toMatchObject({
    nutrition_basis: "per-portion",
    portion_amount: 4,
    portion_unit: "ml",
    kcal: 400,
    fat_g: 5.5,
  });
  expect(select.get("all-outliers")).toMatchObject({
    nutrition_basis: "per-100-g",
    preparation: "as-sold",
    kcal: null,
  });
});

it("leaves a previous release intact after interrupted input and excludes deleted products on refresh", async () => {
  await exportRows(baseProduct, { ...baseProduct, _id: "0123456789", code: "0123456789" });
  const first = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  const repeat = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  expect(repeat).toEqual(first);
  const active = join(root, provider, "active.json");
  const savedManifest = await readFile(active, "utf8");

  const complete = gzipSync(JSON.stringify(baseProduct));
  await writeFile(inputPath, complete.subarray(0, complete.length - 6));
  await expect(
    publishOpenFoodFactsCatalog({ root, inputPath, release: "truncated" }),
  ).rejects.toThrow();
  expect(await readFile(active, "utf8")).toBe(savedManifest);

  await exportRows(baseProduct, {
    ...baseProduct,
    _id: "0123456789",
    code: "0123456789",
    deleted: true,
  });
  const next = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-2" });
  expect(next.counts).toEqual({ accepted: 1, rejected: 0, skipped: 1 });
  using updated = new DatabaseSync(
    join(root, provider, "artifacts", `${next.artifact.sha256}.sqlite`),
    { readOnly: true },
  );
  expect(updated.prepare("SELECT source_id FROM food").all()).toEqual([
    { source_id: "034000470693" },
  ]);
  using previous = new DatabaseSync(
    join(root, provider, "artifacts", `${first.artifact.sha256}.sqlite`),
    { readOnly: true },
  );
  expect(previous.prepare("SELECT COUNT(*) AS count FROM food").get()).toEqual({ count: 2 });
});

it("retains serving measures with aggregate nutrients and avoids ambiguous conversions", async () => {
  const aggregate = baseProduct.nutrition.aggregated_set;
  const serving = {
    per: "serving",
    source: "packaging",
    preparation: "as_sold",
    per_quantity: "0.125",
    per_unit: "l",
  };
  const unknownSize = { ...baseProduct, serving_quantity: undefined };
  await exportRows(
    {
      ...unknownSize,
      _id: "label",
      nutrition: { aggregated_set: aggregate, input_sets: [serving] },
    },
    {
      ...unknownSize,
      _id: "other-state",
      serving_size: "125 ml",
      nutrition: {
        aggregated_set: aggregate,
        input_sets: [{ ...serving, preparation: "prepared" }],
      },
    },
    {
      ...unknownSize,
      _id: "conflict",
      serving_size: "150 ml",
      nutrition: { aggregated_set: aggregate, input_sets: [serving] },
    },
    {
      ...unknownSize,
      _id: "cookie",
      serving_size: "1 Keks (25 g)",
      nutrition: {
        input_sets: [
          { ...serving, per_quantity: undefined, nutrients: { proteins: { value: 1, unit: "g" } } },
        ],
      },
    },
    { ...unknownSize, _id: "multiplier", serving_size: "2 x (25 g)" },
    {
      ...unknownSize,
      _id: "prepared",
      serving_size: "1 sachet (20 g)",
      nutrition: { aggregated_set: { ...aggregate, preparation: "prepared" } },
    },
    {
      ...baseProduct,
      _id: "structured-grouping",
      serving_quantity: "1,000",
      serving_size: "1,000 ml",
    },
    { ...unknownSize, _id: "grouping", serving_size: "1,000 ml" },
    { ...unknownSize, _id: "cl", serving_size: "25 cl" },
    { ...unknownSize, _id: "range", serving_size: "100–150 ml", quantity: "1 l" },
    { ...unknownSize, _id: "two-masses", serving_size: "2 kg (20 g)" },
    {
      ...unknownSize,
      _id: "conflicting-sets",
      serving_size: "125 ml",
      nutrition: {
        aggregated_set: aggregate,
        input_sets: [serving, { ...serving, per_quantity: "0.5" }],
      },
    },
    {
      ...unknownSize,
      _id: "compatible-sets",
      nutrition: {
        aggregated_set: aggregate,
        input_sets: [
          { ...serving, per_quantity: "1.001" },
          { ...serving, per_quantity: "1001", per_unit: "ml" },
          { ...serving, preparation: "prepared" },
        ],
      },
    },
    { ...unknownSize, _id: "decimal", serving_size: "0,25 l" },
    { ...baseProduct, _id: "normalized", serving_quantity: "200", serving_size: "125 ml" },
  );
  const manifest = await publishOpenFoodFactsCatalog({ root, inputPath, release: "fixture-1" });
  using db = new DatabaseSync(
    join(root, provider, "artifacts", `${manifest.artifact.sha256}.sqlite`),
    { readOnly: true },
  );
  const row = db.prepare("SELECT * FROM food WHERE source_id = ?");
  expect(row.get("label")).toMatchObject({
    nutrition_basis: "per-100-ml",
    preparation: "as-sold",
    kcal: 42,
    portion_amount: 125,
    portion_unit: "ml",
  });
  for (const id of [
    "other-state",
    "conflict",
    "conflicting-sets",
    "range",
    "two-masses",
    "multiplier",
    "prepared",
    "structured-grouping",
    "grouping",
  ])
    expect(row.get(id)).toMatchObject({ portion_amount: null, kcal: 42 });
  expect(row.get("compatible-sets")).toMatchObject({ portion_amount: 1001, portion_unit: "ml" });
  expect(row.get("cookie")).toMatchObject({
    nutrition_basis: "per-portion",
    portion_amount: 25,
    portion_unit: "g",
  });
  expect(row.get("cl")).toMatchObject({ portion_amount: 250, portion_unit: "ml" });
  expect(row.get("decimal")).toMatchObject({ portion_amount: 250, portion_unit: "ml" });
  expect(row.get("normalized")).toMatchObject({ portion_amount: 200, portion_unit: "ml" });
});

it("uses the as-sold label in the serving's unit when it preserves the known nutrients", async () => {
  const aggregate = {
    preparation: "as_sold",
    per: "100g",
    nutrients: {
      "energy-kcal": { value: 900, unit: "kcal" },
      fat: { value: 100, unit: "g" },
    },
  };
  const label = {
    preparation: "as_sold",
    source: "packaging",
    per: "100ml",
    per_quantity: 100,
    per_unit: "ml",
    nutrients: { "energy-kcal": { value: 810, unit: "kcal" }, fat: { value: 90, unit: "g" } },
  };
  const row = (id: string, input_sets: unknown[], servingUnit = "ml") => ({
    ...baseProduct,
    _id: id,
    serving_quantity: 10,
    serving_quantity_unit: servingUnit,
    nutrition: { aggregated_set: aggregate, input_sets },
  });
  await exportRows(
    row("oil", [label]),
    row("weight", [label], "g"),
    row("ambiguous", [label, { ...label, source: "manufacturer" }]),
    row("wrong-state", [{ ...label, preparation: "prepared" }]),
    row("untrusted", [{ ...label, source: "estimate" }]),
    row("wrong-reference", [{ ...label, per_quantity: 10 }]),
    row("wrong-unit", [{ ...label, per_unit: "g" }]),
    row("missing-field", [
      { ...label, nutrients: { "energy-kcal": label.nutrients["energy-kcal"] } },
    ]),
  );
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "serving-basis" });
  using reader = await openOpenFoodFactsCatalog(root);
  const products = reader?.lookupBarcode(baseProduct.code) ?? [];
  const oil = products.find((p) => p.id.sourceId === "oil")?.nutrition;
  expect(oil?.basis).toBe("per-100-ml");
  expect(oil?.portionSize).toEqual({ amount: 10, unit: "ml" });
  if (!oil?.portionSize) throw new Error("Missing measured serving");
  expect(nutritionForPortion(oil, oil.portionSize)).toMatchObject({ kcal: 81, fatG: 9 });
  const retained = products.filter((p) => p.id.sourceId !== "oil");
  expect(retained).toHaveLength(7);
  for (const product of retained) {
    expect(product.nutrition).toMatchObject({
      basis: "per-100-g",
      nutrients: { kcal: 900, fatG: 100 },
    });
  }
});

it("uses a single complete serving panel whose nutrients can be checked against its mass", async () => {
  const aggregate = {
    ...baseProduct.nutrition.aggregated_set,
    nutrients: { fat: { value: 20, unit: "g" } },
  };
  const serving = {
    preparation: "as_sold",
    source: "packaging",
    per: "serving",
    per_quantity: 10,
    per_unit: "g",
    nutrients: { fat: { value: 2, unit: "g" }, "energy-kcal": { value: 18, unit: "kcal" } },
  };
  const row = (id: string, input_sets: unknown[]) => ({
    ...baseProduct,
    _id: id,
    serving_quantity: 10,
    serving_quantity_unit: "g",
    nutrition: { aggregated_set: aggregate, input_sets },
  });
  await exportRows(
    row("measured", [serving]),
    row("different", [{ ...serving, per_quantity: 15 }]),
    row("duplicate", [serving, serving]),
    row("incomplete", [
      { ...serving, nutrients: { "energy-kcal": serving.nutrients["energy-kcal"] } },
    ]),
    row("outlier", [{ ...serving, nutrients: { fat: { value: 69, unit: "g" } } }]),
    {
      ...row("volume", []),
      serving_quantity_unit: "ml",
      nutrition: {
        aggregated_set: { ...aggregate, per: "100g" },
        input_sets: [{ ...serving, per_unit: "ml", nutrients: { fat: { value: 69, unit: "g" } } }],
      },
    },
  );
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "measured-mass" });
  using reader = await openOpenFoodFactsCatalog(root);
  const products = reader?.lookupBarcode(baseProduct.code) ?? [];
  expect(products).toHaveLength(6);
  for (const product of products) {
    const n = product.nutrition;
    if (product.id.sourceId === "measured") {
      expect(n).toMatchObject({ basis: "per-portion", portionSize: { amount: 10, unit: "g" } });
      if (!n) throw new Error("Missing measured serving");
      expect(nutritionForPortion(n, { amount: 0.5, unit: "portion" })).toMatchObject({
        kcal: 9,
        fatG: 1,
      });
    } else {
      expect(n).toMatchObject({
        basis: product.id.sourceId === "volume" ? "per-100-g" : "per-100-ml",
        nutrients: { fatG: 20 },
      });
    }
  }
});

it("scales a macro-only panel and preserves unreported energy", async () => {
  await exportRows({
    ...baseProduct,
    serving_quantity: 10,
    serving_quantity_unit: "ml",
    nutrition: {
      aggregated_set: {
        per: "100g",
        preparation: "as_sold",
        nutrients: { fat: { value: 100, unit: "g" } },
      },
      input_sets: [
        {
          per: "100ml",
          per_quantity: 100,
          per_unit: "ml",
          preparation: "as_sold",
          source: "manufacturer",
          nutrients: { fat: { value: 90, unit: "g" } },
        },
      ],
    },
  });
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "macro-only" });
  using reader = await openOpenFoodFactsCatalog(root);
  const nutrition = reader?.lookupBarcode(baseProduct.code)[0]?.nutrition;
  if (!nutrition?.portionSize) throw new Error("Missing measured serving");
  expect(nutrition.basis).toBe("per-100-ml");
  expect(nutritionForPortion(nutrition, nutrition.portionSize)).toMatchObject({
    kcal: null,
    fatG: 9,
  });
});

it("retains a labeled serving without inventing nutrient values", async () => {
  const product = {
    ...baseProduct,
    serving_quantity: 25,
    serving_quantity_unit: "g",
    serving_size: "25 g",
    nutrition: {
      aggregated_set: {
        per: "100g",
        preparation: "as_sold",
        nutrients: {
          "added-sugars": { value: 0, unit: "g", modifier: "~" },
        },
      },
    },
  };
  const panel = {
    source: "packaging",
    preparation: "as_sold",
    per: "serving",
    per_quantity: 25,
    per_unit: "g",
    nutrients: { salt: { value: 1, unit: "g" } },
  };
  await exportRows(
    product,
    {
      ...product,
      _id: "tracked-input",
      nutrition: {
        ...product.nutrition,
        input_sets: [
          {
            ...panel,
            per: "100g",
            per_quantity: 100,
            nutrients: { proteins: { value: 8, unit: "g" } },
          },
        ],
      },
    },
    {
      ...product,
      _id: "invalid-aggregate",
      nutrition: { aggregated_set: [{ ...panel, preparation: "prepared" }], input_sets: [panel] },
    },
    { ...product, _id: "matching-panel", nutrition: { ...product.nutrition, input_sets: [panel] } },
    {
      ...product,
      _id: "no-panel-measure",
      nutrition: { input_sets: [{ ...panel, per_quantity: undefined, per_unit: undefined }] },
    },
    {
      ...product,
      _id: "partial-panel-measure",
      nutrition: { input_sets: [{ ...panel, per_quantity: undefined }] },
    },
    {
      ...product,
      _id: "other-panel",
      nutrition: { ...product.nutrition, input_sets: [{ ...panel, per_quantity: 35 }] },
    },
    {
      ...product,
      _id: "other-aggregate",
      nutrition: { aggregated_set: { ...panel, per_quantity: 35 } },
    },
    { ...product, _id: "conflicting", serving_size: "35 g" },
    {
      ...product,
      _id: "prepared",
      nutrition: { input_sets: [{ preparation: "prepared", per: "100g" }] },
    },
  );
  await publishOpenFoodFactsCatalog({ root, inputPath, release: "serving-only" });
  using reader = await openOpenFoodFactsCatalog(root);
  const items = reader?.lookupBarcode(product.code) ?? [];
  const nutrition = items.find((row) => row.id.sourceId === product._id)?.nutrition;
  const unknown = {
    kcal: null,
    proteinG: null,
    availableCarbohydratesG: null,
    fatG: null,
    fiberG: null,
  };
  expect(nutrition).toEqual({
    basis: "per-portion",
    portionSize: { amount: 25, unit: "g" },
    nutrients: unknown,
  });
  if (!nutrition) throw new Error("Missing measured serving");
  expect(nutritionForPortion(nutrition, { amount: 50, unit: "g" })).toEqual(unknown);
  expect(items.find((row) => row.id.sourceId === "matching-panel")?.nutrition).toEqual(nutrition);
  expect(items.find((row) => row.id.sourceId === "no-panel-measure")).toMatchObject({
    preparation: "as-sold",
    nutrition,
  });
  for (const id of [
    "conflicting",
    "prepared",
    "other-panel",
    "other-aggregate",
    "partial-panel-measure",
    "tracked-input",
    "invalid-aggregate",
  ])
    expect(items.find((row) => row.id.sourceId === id)?.nutrition).toBeNull();
});

it("indexes a localized product name when preferred names are empty", async () => {
  await exportRows({
    ...baseProduct,
    product_name_de: "",
    product_name_en: null,
    product_name_fr: "Jus de carotte",
    product_name_ar: " ",
    product_name_es: "Zumo de zanahoria",
    product_name_fr_debug: "metadata",
    product_name_aa: "invalid\u0000name",
  });
  const result = await publishOpenFoodFactsCatalog({ root, inputPath, release: "localized" });
  expect(result.counts.accepted).toBe(1);
  using reader = await openOpenFoodFactsCatalog(root);
  expect(reader?.lookupBarcode(baseProduct.code)[0]?.name).toBe("Zumo de zanahoria");
});
