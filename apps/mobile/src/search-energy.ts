import { roundEnergyKcal } from "@edo/core";
import { displayNumber } from "./diary-view";
import type { Strings } from "./strings";

export function searchEnergyCaption(
  loggedKcal: number | null,
  targetKcal: number | null,
  locale: string,
  t: Strings,
): string | null {
  if (loggedKcal === null || targetKcal === null) return null;
  const balance = roundEnergyKcal(targetKcal) - roundEnergyKcal(loggedKcal);
  const amount = displayNumber(Math.abs(balance), locale, 0);
  return balance < 0 ? t.searchKcalOver(amount) : t.searchKcalLeft(amount);
}
