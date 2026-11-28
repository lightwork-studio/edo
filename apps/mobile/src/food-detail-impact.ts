import { nutrientValue, nutritionBalance } from "./diary-view";
import type { Strings } from "./strings";

export function targetOverflow(previous: number | null, projected: number | null) {
  const ratio = projected ?? previous;
  if (ratio === null || ratio <= 1) return undefined;
  const fraction = Math.min(ratio - 1, 1);
  return { fraction, baseline: Math.min(fraction, Math.max((previous ?? 1) - 1, 0)) };
}

export function targetAmountStatus(
  used: number | null,
  goal: number | null,
  unit: "g" | "kcal",
  locale: string,
  t: Strings,
) {
  const { amount, remaining } = nutritionBalance(used, goal);
  if (amount === null || remaining === null) return null;
  const over = remaining < 0;
  return {
    over,
    text: `${nutrientValue(amount, locale, unit)} ${over ? t.targetOver : t.targetLeft}`,
  };
}
