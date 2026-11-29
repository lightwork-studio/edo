import { createDiaryItem, type Food } from "@edo/core";
import { expect, test } from "vitest";
import {
  diaryMonthWeeks,
  diaryWeekDates,
  diaryWeekDayPresentation,
  shiftDiaryMonth,
  type WeekDay,
} from "../src/diary-calendar";
import { totalNutrition } from "../src/diary-view";
import { strings } from "../src/strings";

test("lays out a leap February in complete Monday-first rows", () => {
  const weeks = diaryMonthWeeks("2028-02-01");
  expect(weeks[0]).toEqual([
    null,
    "2028-02-01",
    "2028-02-02",
    "2028-02-03",
    "2028-02-04",
    "2028-02-05",
    "2028-02-06",
  ]);
  expect(weeks.at(-1)).toEqual(["2028-02-28", "2028-02-29", null, null, null, null, null]);
});

test("moves months across year boundaries without rolling a late date into another month", () => {
  expect(shiftDiaryMonth("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftDiaryMonth("2026-03-31", -1)).toBe("2026-02-01");
  expect(shiftDiaryMonth("0001-01-01", -1)).toBe("0000-12-01");
  expect(shiftDiaryMonth("0000-01-01", -1)).toBeNull();
  expect(shiftDiaryMonth("9999-12-31", 1)).toBeNull();
  expect(diaryMonthWeeks("9999-12-01").at(-1)).toEqual([
    "9999-12-27",
    "9999-12-28",
    "9999-12-29",
    "9999-12-30",
    "9999-12-31",
    null,
    null,
  ]);
});

test("only places supported days in the first and last diary weeks", () => {
  expect(diaryWeekDates("0000-01-01")).toEqual([
    null,
    null,
    null,
    null,
    null,
    "0000-01-01",
    "0000-01-02",
  ]);
  expect(diaryWeekDates("9999-12-31")).toEqual([
    "9999-12-27",
    "9999-12-28",
    "9999-12-29",
    "9999-12-30",
    "9999-12-31",
    null,
    null,
  ]);
});

const today = "2026-11-25";
const priorDay = "2026-11-23";
const target = { kcal: 2_150, proteinG: 150, availableCarbohydratesG: 150, fatG: 65 };

function loggedDay(day: string, kcal: number | null): WeekDay {
  const food: Food = {
    id: { provider: "local", sourceId: "test-food" },
    release: "fixture",
    name: "Test food",
    preparation: "unknown",
    nutrition: {
      basis: "per-portion",
      nutrients: {
        kcal,
        proteinG: null,
        availableCarbohydratesG: null,
        fatG: null,
        fiberG: null,
      },
    },
  };
  const meals = [
    {
      id: "test-meal",
      localDay: day,
      occurredAt: Date.parse(`${day}T18:00:00Z`),
      items: [createDiaryItem("test-item", food, { unit: "portion", amount: 1 })],
    },
  ];
  return { day, meals, kcal: totalNutrition(meals)?.kcal ?? null, target };
}

test("speaks the full captured date and explains the week's known calorie totals", () => {
  const previous = diaryWeekDayPresentation(
    loggedDay(priorDay, 2_080),
    today,
    today,
    "en-US",
    strings.en,
  );
  expect(previous.caption).toBe("2,080");
  expect(previous.accessibilityLabel).toBe("Monday, November 23, 2,080 kcal, 70 kcal under target");
  expect(
    diaryWeekDayPresentation(loggedDay(priorDay, 2_080), today, today, "de-DE", strings.de)
      .accessibilityLabel,
  ).toContain("2.080 kcal, 70 kcal unter dem Ziel");
  const current = diaryWeekDayPresentation(
    loggedDay(today, 1_064),
    today,
    today,
    "de-DE",
    strings.de,
  );
  expect(current.caption).toBe("heute");
  expect(current.accessibilityLabel).toContain("heute, bisher 1.064 kcal");
});

test("distinguishes an empty day, recorded zero, missing energy, read failure and future dates", () => {
  const display = (entry: WeekDay) =>
    diaryWeekDayPresentation(entry, today, today, "en-US", strings.en);
  const empty = { day: priorDay, meals: [], kcal: 0, target };
  expect(display(empty)).toEqual({
    caption: " ",
    accessibilityLabel: "Monday, November 23, Nothing logged yet",
  });
  const [importedEmptyMeal] = loggedDay(priorDay, 0).meals ?? [];
  if (!importedEmptyMeal) throw new Error("Expected seeded meal");
  expect(
    display({ ...empty, meals: [{ ...importedEmptyMeal, items: [] }] }).accessibilityLabel,
  ).toContain("Nothing logged yet");
  expect(display(loggedDay(priorDay, 0)).accessibilityLabel).toContain("0 kcal");
  expect(display(loggedDay(priorDay, null)).accessibilityLabel).toContain(
    "Calorie total unavailable",
  );
  expect(display({ ...empty, meals: null, kcal: null }).accessibilityLabel).toContain(
    "Couldn’t read this day",
  );
  expect(display({ ...empty, day: "2026-11-26", meals: null, kcal: null })).toEqual({
    caption: " ",
    accessibilityLabel: "Thursday, November 26, Future day",
  });
});

test("uses the same rounded excess in the caption and in the spoken calorie balance", () => {
  const actual = diaryWeekDayPresentation(
    loggedDay(priorDay, 2_150.5),
    today,
    today,
    "en-US",
    strings.en,
  );
  expect(actual).toEqual({
    caption: "+1",
    excess: "1",
    accessibilityLabel: "Monday, November 23, 2,151 kcal, 1 kcal over target",
  });
});
