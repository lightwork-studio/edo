import type { Food } from "@edo/core";
import pilot from "../assets/usda-fallback-pilot.json";
import type { Language } from "./strings";

const foodRows: Readonly<Record<string, (typeof pilot.foods)[keyof typeof pilot.foods]>> =
  pilot.foods;
const aliases: Readonly<Record<Language, Readonly<Record<string, readonly string[]>>>> =
  pilot.aliases;
const releases: Readonly<Record<string, (typeof pilot.releases)[keyof typeof pilot.releases]>> =
  pilot.releases;

type PrimaryResult = readonly Food[] | null | undefined;

function wordOrderKey(query: string) {
  return query.split(" ").sort().join(" ");
}

function indexByWordOrder(aliasesForLanguage: Readonly<Record<string, readonly string[]>>) {
  const indexed = new Map<string, readonly string[] | null>();
  for (const [alias, ids] of Object.entries(aliasesForLanguage)) {
    if (!alias.includes(" ")) continue;
    const key = wordOrderKey(alias);
    const previous = indexed.get(key);
    if (previous === undefined) indexed.set(key, ids);
    else if (previous?.join(" ") !== ids.join(" ")) indexed.set(key, null);
  }
  return indexed;
}

const reorderedAliases = { en: indexByWordOrder(aliases.en), de: indexByWordOrder(aliases.de) };

export function findPilotUsdaFood(id: string): Food | undefined {
  if (!Object.hasOwn(foodRows, id)) return undefined;
  const row = foodRows[id];
  if (!row) return undefined;
  return {
    ...row,
    id: { provider: "usda", sourceId: id },
    preparation:
      row.preparation === "raw" || row.preparation === "cooked" ? row.preparation : "unknown",
    nutrition: { ...row.nutrition, basis: "per-100-g" },
  };
}

export function usdaAfterConfirmedMiss(
  query: string,
  language: Language,
  sources: { bls: PrimaryResult; packaged: PrimaryResult; personal: PrimaryResult },
): Food[] {
  if (Object.values(sources).some((result) => result?.length !== 0)) return [];
  const key = query
    .normalize("NFC")
    .trim()
    .toLocaleLowerCase(language)
    .replaceAll("ß", "ss")
    .replace(/\s+/gu, " ");
  const index = aliases[language];
  const ids = Object.hasOwn(index, key)
    ? index[key]
    : reorderedAliases[language].get(wordOrderKey(key));

  return (ids ?? []).flatMap((id) => {
    const food = findPilotUsdaFood(id);
    return food ? [food] : [];
  });
}

export function usdaReleaseInfo(release: string | null) {
  return release && Object.hasOwn(releases, release) ? releases[release] : undefined;
}
