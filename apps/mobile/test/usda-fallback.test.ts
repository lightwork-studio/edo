import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { type CatalogDatabase, searchBls } from "@edo/catalog-import/bls-search";
import type { Food } from "@edo/core";
import { expect, test } from "vitest";
import { libraryFoodReference, libraryFoodSource } from "../src/food-library";
import { strings } from "../src/strings";
import { usdaAfterConfirmedMiss, usdaReleaseInfo } from "../src/usda-fallback";

const empty = { bls: [], packaged: [], personal: [] };
const legacyId = "168566";
const foundationId = "2727582";

function fixtureFood(): Food {
  return {
    id: { provider: "local", sourceId: "fixture" },
    release: null,
    name: "Fixture food",
    preparation: "raw",
    nutrition: {
      basis: "per-100-g",
      nutrients: {
        kcal: 12,
        proteinG: null,
        fatG: null,
        availableCarbohydratesG: null,
        fiberG: null,
      },
    },
  };
}

test("keeps vetted USDA alternatives and release provenance after a real BLS miss", async () => {
  using bls = new DatabaseSync(fileURLToPath(new URL("../assets/bls.sqlite", import.meta.url)), {
    readOnly: true,
  });
  const catalog: CatalogDatabase = {
    getAllAsync: async <Row>(sql: string, query: string) => bls.prepare(sql).all(query) as Row[],
  };
  const germanBls = await searchBls(catalog, "tomatillo roh", "de");
  const englishBls = await searchBls(catalog, "tomatillo raw", "en");
  expect(germanBls).toEqual([]);
  expect(englishBls).toEqual([]);
  const german = usdaAfterConfirmedMiss("  TOMATILLO  ROH  ", "de", { ...empty, bls: germanBls });
  const english = usdaAfterConfirmedMiss("tomatillo raw", "en", { ...empty, bls: englishBls });
  expect(german).toEqual(english);
  expect(
    english.map((food) => [
      food.id.sourceId,
      food.release,
      libraryFoodReference(food.nutrition).kcal,
    ]),
  ).toEqual([
    [legacyId, "2018-04", 32],
    [foundationId, "2026-10", null],
  ]);
  expect(english.every((food) => food.nutrition.nutrients.availableCarbohydratesG === null)).toBe(
    true,
  );
  const [legacy, foundation] = english;
  expect(legacy && libraryFoodSource(legacy, strings.de)).toBe("USDA");
  expect(usdaReleaseInfo(legacy?.release ?? null)).toMatchObject({
    dataset: "SR Legacy",
    release: "2018-04",
    license: "CC0 1.0",
  });
  expect(usdaReleaseInfo(foundation?.release ?? null)).toMatchObject({
    dataset: "Foundation Foods",
    release: "2026-10",
    license: "CC0 1.0",
  });
});

test("preserves primary catalog results and suppresses fallback while any source is unavailable", () => {
  for (const source of ["bls", "packaged", "personal"] as const) {
    for (const primary of [[fixtureFood()], undefined, null]) {
      expect(
        usdaAfterConfirmedMiss("tomatillo raw", "en", { ...empty, [source]: primary }),
      ).toEqual([]);
    }
  }
});

test("keeps the small alias pack locale-specific and avoids speculative phrase matches", () => {
  expect(usdaAfterConfirmedMiss("WEISSER HOMINY MAIS", "de", empty)[0]?.id.sourceId).toBe("169701");
  expect(usdaAfterConfirmedMiss("tomatillo roh", "en", empty)).toEqual([]);
  expect(usdaAfterConfirmedMiss("tomatillo roh salsa", "de", empty)).toEqual([]);
  expect(usdaAfterConfirmedMiss("constructor", "en", empty)).toEqual([]);
  expect(usdaReleaseInfo("constructor")).toBeUndefined();
});

test("reorders the same vetted words only after all primary lookups miss", () => {
  const ids = (
    query: string,
    language: "de" | "en",
    sources: Parameters<typeof usdaAfterConfirmedMiss>[2] = empty,
  ) => usdaAfterConfirmedMiss(query, language, sources).map(({ id }) => id.sourceId);

  expect(ids("bison ground raw", "en")).toEqual(["2727571"]);
  expect(ids("bison ground cooked", "en")).toEqual(["174422"]);
  expect(usdaAfterConfirmedMiss("bison ground raw", "en", empty)[0]?.preparation).toBe("raw");
  expect(usdaAfterConfirmedMiss("bison ground cooked", "en", empty)[0]?.preparation).toBe("cooked");
  expect(ids("HOMINY Mais gelber", "de")).toEqual(["169752"]);
  expect(ids("hominy mais gelber", "en")).toEqual([]);
  expect(ids("bison ground", "en")).toEqual([]);
  expect(ids("bison ground raw raw", "en")).toEqual([]);
  expect(ids("bison ground raw/cooked", "en")).toEqual([]);
  expect(ids("bison ground raw", "en", { ...empty, packaged: [fixtureFood()] })).toEqual([]);
  expect(ids("bison ground raw", "en", { ...empty, personal: undefined })).toEqual([]);
});

test("limits explicit raw fish to the source row that confirms raw preparation", () => {
  const raw = usdaAfterConfirmedMiss("Goldmakrele roh", "de", empty);
  expect(raw.map(({ id, preparation }) => [id.sourceId, preparation])).toEqual([["171959", "raw"]]);
  const frozen = usdaAfterConfirmedMiss("Goldmakrele tiefgekühlt", "de", empty);
  expect(frozen.map(({ id, preparation }) => [id.sourceId, preparation])).toEqual([
    ["2747658", "unknown"],
  ]);
  expect(usdaAfterConfirmedMiss("raw mahi mahi", "en", empty)).toEqual(raw);
  expect(usdaAfterConfirmedMiss("mahi mahi frozen", "en", empty)).toEqual(frozen);
  expect(usdaAfterConfirmedMiss("Goldmakrele gegart", "de", empty)[0]?.preparation).toBe("cooked");
  expect(usdaAfterConfirmedMiss("hirse roh", "de", empty)).toEqual([]);
  expect(usdaAfterConfirmedMiss("Vollkornhirse", "de", empty)[0]?.preparation).toBe("unknown");
});
