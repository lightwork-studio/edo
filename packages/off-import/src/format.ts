import {
  type FoodNutrition,
  type FoodPreparation,
  type MeasuredPortion,
  normalizeOpenFoodFactsBarcode as normalizeLookupCode,
  type PackagedFood,
  sanitizePackagedNutrition,
} from "@edo/core";

export { normalizeLookupCode };

export interface ParsedProduct {
  food: Omit<PackagedFood, "barcode" | "alternateName">;
  barcode: string;
  lookupCode: string;
  nameDe: string | null;
  nameEn: string | null;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

// OFF exports use product_name_<language>; the live API also offers a language map.
// A missing name is null. An unreadable fallback is undefined so deltas can abort safely.
export function localizedProductName(product: Record<string, unknown>): string | null | undefined {
  const names = new Map<string, string>();
  const languageMap = asObject(product.product_name_languages);
  let malformed = product.product_name_languages != null && !languageMap;
  function add(language: string, value: unknown) {
    if (!/^[a-z]{2,3}$/.test(language) || value == null) return;
    if (typeof value !== "string" || value.includes("\0") || /[\uD800-\uDFFF]/u.test(value)) {
      malformed = true;
      return;
    }
    const name = text(value);
    if (name) names.set(language, name);
  }
  for (const [language, value] of Object.entries(languageMap ?? {})) add(language, value);
  for (const field of Object.keys(product)) {
    if (field.startsWith("product_name_")) add(field.slice("product_name_".length), product[field]);
  }
  if (!names.size) return malformed ? undefined : null;
  // Sorting makes the final fallback independent of the order of the source fields.
  return names.get("de") ?? names.get("en") ?? names.get([...names.keys()].sort()[0] ?? "");
}

function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function readAmount(value: unknown, unit: "g" | "kcal" | "kj"): number | null {
  const field = asObject(value);
  // Our numeric representation cannot preserve bounds, traces, or estimates.
  if (!field || (field.modifier != null && field.modifier !== "")) return null;
  const known = amount(field.value);
  if (known === null) return null;
  const sourceUnit = text(field.unit)?.toLowerCase();
  if (sourceUnit === unit) return known;
  return unit === "g" && sourceUnit === "mg" ? known / 1000 : null;
}

function readEnergy(values: Record<string, unknown>): number | null {
  const kcal = readAmount(values["energy-kcal"], "kcal") ?? readAmount(values.energy, "kcal");
  if (kcal !== null) return kcal;
  const kilojoules = readAmount(values["energy-kj"], "kj") ?? readAmount(values.energy, "kj");
  return kilojoules === null ? null : kilojoules / 4.184;
}

function measuredServing(value: unknown, rawUnit: unknown): MeasuredPortion | undefined {
  const numeric =
    typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())
      ? Number(value.trim())
      : value;
  const size = amount(numeric);
  if (!size) return undefined;
  const unit = text(rawUnit)?.toLowerCase();
  if (unit === "g" || unit === "ml") return { amount: size, unit };
  if (unit === "cl" || unit === "dl") {
    const ml = size * (unit === "cl" ? 10 : 100);
    return Number.isFinite(ml) ? { amount: ml, unit: "ml" } : undefined;
  }
  if (unit === "kg" || unit === "l") {
    const baseSize = size * 1000;
    if (Number.isFinite(baseSize)) return { amount: baseSize, unit: unit === "kg" ? "g" : "ml" };
  }
  return undefined;
}

function servingFromText(value: unknown): MeasuredPortion | undefined {
  const label = text(value);
  if (!label || label.length > 128) return undefined;
  // Accept a metric measure alone or after a counted item, e.g. "1 Riegel (25 g)".
  const counted = /^[1-9]\d*\s+(\p{L}+)\s*\(([^()]+)\)$/u.exec(label);
  // A measure in the count position could contradict the parenthesized amount.
  if (
    counted &&
    /^(?:x|mal|times|[mcdkµμ]?[gl]|oz|lbs?|pounds?|ounces?|pfund|(?:milli|centi|zenti|dezi|deci|kilo|micro|mikro)?(?:grams?|gramm[es]?|liters?|litres?|liter))$/iu.test(
      counted[1] ?? "",
    )
  )
    return undefined;
  const measure = /^(\d+(?:[.,]\d+)?)\s*(kg|ml|cl|dl|g|l)$/i.exec(counted?.[2]?.trim() ?? label);
  // Without a locale, "1,000 ml" can denote one or one thousand millilitres.
  if (!measure || /^[1-9]\d{0,2}[.,]\d{3}$/.test(measure[1] ?? "")) return undefined;
  return measuredServing(measure[1]?.replace(",", "."), measure[2]);
}

function foodNutrition(
  set: Record<string, unknown> | undefined,
  portionSize: MeasuredPortion | undefined,
): FoodNutrition | null {
  let basis: FoodNutrition["basis"];
  switch (set?.per) {
    case "100g":
      basis = "per-100-g";
      break;
    case "100ml":
      basis = "per-100-ml";
      break;
    case "serving":
      basis = "per-portion";
      break;
    default:
      return null;
  }
  const values = asObject(set.nutrients);
  if (!values) return null;
  const nutrients = {
    kcal: readEnergy(values),
    proteinG: readAmount(values.proteins, "g"),
    availableCarbohydratesG: readAmount(values.carbohydrates, "g"),
    fatG: readAmount(values.fat, "g"),
    fiberG: readAmount(values.fiber, "g"),
  };
  if (Object.values(nutrients).every((value) => value === null)) return null;
  return { basis, nutrients, ...(portionSize && { portionSize }) };
}

// A product can carry separate weight and volume panels. Use the complete panel
// for the measured serving without combining fields or converting between units.
function withServingBasis(aggregate: FoodNutrition, input: unknown): FoodNutrition {
  const size = aggregate.portionSize;
  if (
    !size ||
    !Array.isArray(input) ||
    aggregate.basis === "per-portion" ||
    aggregate.basis === `per-100-${size.unit}`
  )
    return aggregate;
  const labels = input
    .map(asObject)
    .filter(
      (set) =>
        set?.preparation === "as_sold" &&
        (set.source === "packaging" || set.source === "manufacturer"),
    );
  const perHundred = labels.filter((set) => set?.per === `100${size.unit}`);
  // A mass-based serving can be checked against its declared grams. A volume-only
  // serving may repeat the per-100-g values without a usable mass reference.
  if (!perHundred.length && size.unit !== "g") return aggregate;
  const candidates = perHundred.length
    ? perHundred
    : labels.filter((set) => set?.per === "serving");
  const label = candidates.length === 1 ? candidates[0] : undefined;
  const reference = measuredServing(label?.per_quantity, label?.per_unit);
  if (!reference || reference.unit !== size.unit) return aggregate;
  if (label?.per === "serving" ? !sameMeasure(reference, size) : reference.amount !== 100)
    return aggregate;

  const panel = foodNutrition(label, size);
  if (!panel) return aggregate;
  const candidate = sanitizePackagedNutrition(panel);
  if (Object.values(candidate.nutrients).every((value) => value === null)) return aggregate;
  for (const key of Object.keys(aggregate.nutrients) as (keyof FoodNutrition["nutrients"])[]) {
    if (aggregate.nutrients[key] !== null && candidate.nutrients[key] === null) return aggregate;
  }
  return candidate;
}

function preparationOf(set: Record<string, unknown> | undefined): FoodPreparation {
  if (set?.preparation === "as_sold") return "as-sold";
  if (set?.preparation === "prepared") return "prepared";
  return "unknown";
}

function labeledServings(input: unknown): Record<string, unknown>[] {
  if (!Array.isArray(input)) return [];
  return input.filter((entry) => {
    const set = asObject(entry);
    return set?.per === "serving" && (set.source === "packaging" || set.source === "manufacturer");
  });
}

function sameMeasure(a: MeasuredPortion, b: MeasuredPortion) {
  return (
    a.unit === b.unit &&
    Math.abs(a.amount - b.amount) <= Number.EPSILON * Math.max(a.amount, b.amount)
  );
}

function aggregateServing(
  sets: Record<string, unknown>[],
  preparation: FoodPreparation,
  textSize: MeasuredPortion | undefined,
) {
  let compatible: MeasuredPortion | undefined;
  let otherPreparation = false;
  for (const set of sets) {
    if (preparation === "unknown" || preparationOf(set) !== preparation) {
      otherPreparation = true;
      continue;
    }
    const measure = measuredServing(set.per_quantity, set.per_unit);
    if (!measure) continue;
    if (compatible && !sameMeasure(compatible, measure)) return undefined;
    compatible = measure;
  }
  if (otherPreparation || preparation !== "as-sold") return compatible;
  if (compatible && textSize && !sameMeasure(compatible, textSize)) return undefined;
  return compatible ?? textSize;
}

// Keep a measured product label when none of the tracked nutrients are reported.
function portionOnlyNutrition(
  aggregate: unknown,
  input: unknown,
  declaredSize: MeasuredPortion | undefined,
  textSize: MeasuredPortion | undefined,
): FoodNutrition | null {
  const size = declaredSize ?? textSize;
  if (!size || (declaredSize && textSize && !sameMeasure(declaredSize, textSize))) return null;
  if (input != null && !Array.isArray(input)) return null;
  const panels = input ?? [];
  const consistent = (value: unknown) => {
    const panel = asObject(value);
    if (panel?.preparation !== "as_sold" || foodNutrition(panel, undefined)) return false;
    if (panel.per !== "serving" || (panel.per_quantity == null && panel.per_unit == null))
      return true;
    const measure = measuredServing(panel.per_quantity, panel.per_unit);
    return measure !== undefined && sameMeasure(measure, size);
  };
  if ((aggregate != null && !consistent(aggregate)) || !panels.every(consistent)) return null;
  return {
    basis: "per-portion",
    portionSize: size,
    nutrients: {
      kcal: null,
      proteinG: null,
      availableCarbohydratesG: null,
      fatG: null,
      fiberG: null,
    },
  };
}

/** Skip products outside the first market; reject malformed products inside it. */
export function readOpenFoodFactsProduct(
  value: unknown,
  release: string,
  market: "germany" | "all" = "germany",
): ParsedProduct | "outside-scope" | null {
  const product = asObject(value);
  if (!product) return null;
  if (
    product.deleted === true ||
    product.deleted === "on" ||
    (market === "germany" &&
      (!Array.isArray(product.countries_tags) || !product.countries_tags.includes("en:germany")))
  ) {
    return "outside-scope";
  }
  const barcode = text(product.code);
  if (!barcode) return null;
  const lookupCode = normalizeLookupCode(barcode);
  const nameDe = text(product.product_name_de);
  const nameEn = text(product.product_name_en);
  const name = nameDe ?? nameEn ?? text(product.product_name) ?? localizedProductName(product);
  if (!lookupCode || !name) return null;

  const sourceNutrition = asObject(product.nutrition);
  const aggregate = asObject(sourceNutrition?.aggregated_set);
  const sets = labeledServings(sourceNutrition?.input_sets);
  const textSize = servingFromText(product.serving_size);
  let preparation = preparationOf(aggregate);
  const declaredSize = measuredServing(product.serving_quantity, product.serving_quantity_unit);
  let nutrition = foodNutrition(
    aggregate,
    declaredSize ?? aggregateServing(sets, preparation, textSize),
  );
  if (!nutrition) {
    const usable = sets.filter((set) => foodNutrition(set, undefined));
    const serving = usable.length === 1 ? usable[0] : undefined;
    if (serving) {
      preparation = preparationOf(serving);
      const productLabel =
        sets.length === 1 &&
        preparation === "as-sold" &&
        textSize &&
        (!declaredSize || sameMeasure(declaredSize, textSize))
          ? textSize
          : undefined;
      nutrition = foodNutrition(
        serving,
        measuredServing(serving.per_quantity, serving.per_unit) ?? productLabel,
      );
    }
  }
  if (!nutrition) {
    const input = sourceNutrition?.input_sets;
    nutrition = portionOnlyNutrition(
      sourceNutrition?.aggregated_set,
      input,
      declaredSize,
      textSize,
    );
    // The fallback accepts only as-sold panels. A standalone product label has no such evidence.
    if (nutrition && !aggregate && Array.isArray(input) && input.length > 0)
      preparation = "as-sold";
  }
  if (nutrition) {
    nutrition = sanitizePackagedNutrition(nutrition);
    if (preparation === "as-sold")
      nutrition = withServingBasis(nutrition, sourceNutrition?.input_sets);
  }
  return {
    barcode,
    lookupCode,
    nameDe,
    nameEn,
    food: {
      id: { provider: "open-food-facts", sourceId: text(product._id) ?? barcode },
      release,
      name,
      preparation,
      nutrition,
    },
  };
}
