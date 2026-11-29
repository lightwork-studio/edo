import { nutrientValue, nutritionBalance } from "./diary-view";
import type { Strings } from "./strings";

export function targetOverflow(
  previous: number | null,
  projected: number | null,
  goal: number | null,
) {
  const used = projected ?? previous;
  if (goal === null || goal <= 0 || used === null || used <= goal) return undefined;
  const fraction = Math.min((used - goal) / goal, 1);
  const baseline = Math.max(((previous ?? 0) - goal) / goal, 0);
  return { fraction, baseline: Math.min(fraction, baseline) };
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
