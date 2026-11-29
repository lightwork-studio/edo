import { amountInUnit, type FoodNutrition, nutritionForPortion, type Portion } from "@edo/core";
import { displayAmount, readAmount } from "./diary-view";
import type { Strings } from "./strings";

const fractions = [
  [0.25, "¼"],
  [0.5, "½"],
  [0.75, "¾"],
  [1, "1"],
] as const;

export function foodPortionShortcuts(
  nutrition: FoodNutrition,
  unit: Portion["unit"],
  locale: string,
  t: Strings,
) {
  const absolute =
    unit === "portion"
      ? []
      : [50, 100, 150, 250].map((amount) => ({
          amount,
          input: String(amount),
          label: `${amount} ${unit}`,
          spoken: `${amount} ${unit}`,
        }));
  const measure = nutrition.portionSize;
  if (unit !== "portion" && measure === undefined) return absolute;
  try {
    nutritionForPortion(nutrition, { amount: 1, unit: "portion" });
    const whole =
      unit === "portion" ? 1 : measure && amountInUnit(measure, unit, nutrition.gramsPerMilliliter);
    if (whole === undefined) return absolute;
    const format = new Intl.NumberFormat(locale, {
      useGrouping: false,
      numberingSystem: "latn",
      maximumFractionDigits: 3,
    });
    const presets = fractions.flatMap(([share, glyph]) => {
      const input = format.format(share * whole);
      const amount = readAmount(input);
      if (amount === null) return [];
      if (unit !== "portion" && measure) {
        const converted = amountInUnit(
          { amount, unit },
          measure.unit,
          nutrition.gramsPerMilliliter,
        );
        // Use the amount shown in the field. Skip fractions that would change by over 0.05 points
        // of the whole serving at the precision the field shows.
        if (Math.abs(converted / measure.amount - share) > 0.0005) return [];
      }
      nutritionForPortion(nutrition, { amount, unit });
      const counted = t.foodDetailPortions(displayAmount(share, locale), share);
      return [
        {
          amount,
          input,
          label: `${glyph} ${t.portion}`,
          spoken: unit === "portion" ? counted : `${counted} · ${input} ${unit}`,
        },
      ];
    });
    return presets.length === fractions.length ? presets : absolute;
  } catch {
    return absolute;
  }
}
