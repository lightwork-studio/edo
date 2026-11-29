import { type DailyNutritionTarget, roundEnergyKcal } from "@edo/core";
import type { DiaryMeal } from "@edo/storage";
import { addDays, calendarDate, displayNumber } from "./diary-view";
import type { Strings } from "./strings";

/** Android's formatter uses the Julian calendar for earlier dates. */
export const firstGregorianDisplayDay = "1582-10-15";

export type WeekDay = {
  day: string;
  meals: readonly DiaryMeal[] | null;
  kcal: number | null;
  target: DailyNutritionTarget | null;
};

export function diaryWeekDayPresentation(
  entry: WeekDay,
  today: string,
  lastDay: string,
  locale: string,
  t: Strings,
) {
  const current = entry.day === today;
  const todayLabel = current ? t.today.toLocaleLowerCase(locale) : null;
  const unavailable = entry.day > lastDay;
  const dateLabel =
    entry.day < firstGregorianDisplayDay
      ? entry.day
      : new Intl.DateTimeFormat(locale, {
          weekday: "long",
          month: "long",
          day: "numeric",
          year: entry.day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
          timeZone: "UTC",
        }).format(calendarDate(entry.day));
  const labels = todayLabel === null ? [dateLabel] : [dateLabel, todayLabel];
  if (unavailable) {
    return { accessibilityLabel: [...labels, t.weekDayUnavailable].join(", "), caption: " " };
  }
  if (entry.meals === null) {
    labels.push(t.dayError);
    return { accessibilityLabel: labels.join(", "), caption: todayLabel ?? "—" };
  }
  if (!entry.meals.some(({ items }) => items.length > 0)) {
    labels.push(t.noEntries);
    return { accessibilityLabel: labels.join(", "), caption: todayLabel ?? " " };
  }
  if (entry.kcal === null) {
    labels.push(t.weekDayEnergyUnavailable);
    return { accessibilityLabel: labels.join(", "), caption: todayLabel ?? "—" };
  }

  const logged = roundEnergyKcal(entry.kcal);
  const goal = entry.target ? roundEnergyKcal(entry.target.kcal) : null;
  const kcal = displayNumber(logged, locale, 0);
  const difference = goal === null ? 0 : logged - goal;
  const excess = difference > 0 ? displayNumber(difference, locale, 0) : undefined;
  labels.push(current ? t.weekDayCaloriesSoFar(kcal) : `${kcal} kcal`);
  if (excess) labels.push(t.caloriesOverTarget(excess));
  if (difference < 0 && entry.day < today) {
    labels.push(t.caloriesUnderTarget(displayNumber(-difference, locale, 0)));
  }
  const caption = excess ? `+${excess}` : (todayLabel ?? kcal);
  return { accessibilityLabel: labels.join(", "), caption, excess };
}

function diaryKey(date: Date): string | null {
  const year = date.getUTCFullYear();
  return year >= 0 && year <= 9999 ? date.toISOString().slice(0, 10) : null;
}

export function shiftDiaryMonth(day: string, offset: number): string | null {
  const date = calendarDate(`${day.slice(0, 7)}-01`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return diaryKey(date);
}

export function diaryWeekDates(day: string): (string | null)[] {
  const first = calendarDate(day);
  first.setUTCDate(first.getUTCDate() - ((first.getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(first);
    date.setUTCDate(first.getUTCDate() + index);
    return diaryKey(date);
  });
}

export function diaryMonthWeeks(month: string): (string | null)[][] {
  const first = calendarDate(month);
  const firstColumn = (first.getUTCDay() + 6) % 7;
  const last = calendarDate(month);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const days = last.getUTCDate();
  const weeks = Math.ceil((firstColumn + days) / 7);
  return Array.from({ length: weeks }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => {
      const offset = week * 7 + weekday - firstColumn;
      return offset >= 0 && offset < days ? addDays(month, offset) : null;
    }),
  );
}
