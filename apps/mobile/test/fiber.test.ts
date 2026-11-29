import { createDiaryItem, type Food, type Nutrients } from "@edo/core";
import { expect, test } from "vitest";
import {
  describeFiber,
  describeFiberAverage,
  fiberIntake,
  fiberProgress,
  foodsWithoutFiber,
  parseFiberPreference,
  serializeFiberPreference,
} from "../src/fiber.ts";
import { progressSummary } from "../src/progress-data.ts";
import { strings } from "../src/strings.ts";
import { previewFiberGoal } from "../src/targets-form.ts";

const en = strings.en;
const de = strings.de;

function food(name: string, fiberG: number | null): Food {
  return {
    id: { provider: "bls", sourceId: name },
    name,
    release: "fixture",
    preparation: "raw",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 100, proteinG: 3, availableCarbohydratesG: 15, fatG: 1, fiberG },
    },
  };
}

function nutrients(fiberG: number | null): Nutrients {
  return { kcal: 100, proteinG: 3, availableCarbohydratesG: 15, fatG: 1, fiberG };
}

test("keeps the fiber preference only for usable goals and treats damage as off", () => {
  expect(serializeFiberPreference(30)).toBe('{"version":1,"fiberGoalG":30}');
  expect(parseFiberPreference(serializeFiberPreference(30))).toBe(30);
  // Files without a version and files from later versions keep the goal.
  expect(parseFiberPreference('{"fiberGoalG":25}')).toBe(25);
  expect(parseFiberPreference('{"version":2,"fiberGoalG":40,"other":true}')).toBe(40);
  expect(parseFiberPreference(serializeFiberPreference(null))).toBeNull();
  for (const damaged of [
    "",
    "{",
    "null",
    "[30]",
    '{"fiberGoalG":0}',
    '{"fiberGoalG":0.5}',
    '{"fiberGoalG":-5}',
    '{"fiberGoalG":"30"}',
    '{"fiberGoalG":201}',
  ]) {
    expect(parseFiberPreference(damaged)).toBeNull();
  }
  expect(() => serializeFiberPreference(0)).toThrow(RangeError);
  expect(() => serializeFiberPreference(Number.NaN)).toThrow(RangeError);
});

test("reads a localized fiber goal field", () => {
  expect(previewFiberGoal("30")).toBe(30);
  expect(previewFiberGoal(" 27,5 ")).toBe(27.5);
  expect(previewFiberGoal("0")).toBeNull();
  expect(previewFiberGoal("0,01")).toBeNull();
  expect(previewFiberGoal("1")).toBe(1);
  expect(previewFiberGoal("")).toBeNull();
  expect(previewFiberGoal("250")).toBeNull();
  expect(previewFiberGoal("abc")).toBeNull();
});

test("counts reported fiber and marks the remainder as an upper bound when foods omit it", () => {
  const day = fiberIntake([nutrients(8.04), nutrients(null), nutrients(6)]);
  expect(day).toEqual({ grams: 14.04, unknown: 1 });
  if (!day) throw new Error("expected an intake");
  expect(fiberProgress(day, 30)).toEqual({
    grams: 14,
    fraction: 14 / 30,
    state: "at-most-left",
    remaining: 16,
  });
  const text = describeFiber(day, 30, "de-DE", de);
  expect(text.amount).toBe("≤ 16 g");
  expect(text.detail).toBe("Ballaststoffe · ≥14 / 30");
  expect(text.compact).toBe("≤16 g");
  expect(text.balance).toBe("≤ 16 g übrig");
  expect(text.spokenBalance).toBe("höchstens 16 g übrig");
  expect(text.spoken).toBe(
    "Ballaststoffe mindestens 14 g gegessen, 30 g Ziel, höchstens 16 g übrig, Ballaststoffe für 1 Lebensmittel unbekannt",
  );
});

test("reports a complete day as left and a reached goal even when other foods lack data", () => {
  const complete = describeFiber({ grams: 12.5, unknown: 0 }, 30, "en-GB", en);
  expect(complete.amount).toBe("17.5 g");
  expect(complete.direction).toBe("left");
  expect(complete.balance).toBe("17.5 g left");
  expect(complete.detail).toBe("Fibre · 12.5 / 30");

  const reached = describeFiber({ grams: 31.2, unknown: 2 }, 30, "en-GB", en);
  expect(reached.fraction).toBe(1);
  expect(reached.amount).toBe("≥ 31.2 g");
  expect(reached.spoken).toBe("Fibre at least 31.2 g eaten, 30 g target, reached");
  expect(describeFiber({ grams: 31.2, unknown: 0 }, 30, "en-GB", en).amount).toBe("31.2 g");
  expect(reached.direction).toBe("reached");
  expect(reached.compact).toBe("✓");
  expect(reached.detail).toBe("Fibre · ≥31.2 / 30");

  // A displayed 30.0 g reaches a 30 g goal instead of leaving "0 g left".
  expect(fiberProgress({ grams: 29.96, unknown: 0 }, 30).state).toBe("reached");
});

test("shows unknown totals as unavailable and names foods without fiber data once", () => {
  expect(fiberIntake([nutrients(-1)])).toBeNull();
  expect(describeFiber(null, 30, "en-GB", en).amount).toBe("—");
  const items = ["Oats", "Cola", "Cola", "Crisps", "Gum", "Soup"].map((name, index) =>
    createDiaryItem(`item-${index}`, food(name, name === "Oats" ? 10 : null), {
      amount: 100,
      unit: "g",
    }),
  );
  expect(foodsWithoutFiber(items, en)).toBe("No fibre data for Cola, Crisps, Gum and 1 more");
  expect(foodsWithoutFiber(items.slice(0, 1), en)).toBeNull();
  expect(foodsWithoutFiber(items, de)).toBe(
    "Keine Ballaststoffangabe für Cola, Crisps, Gum und 1 weiteres",
  );
});

test("reports incomplete fibre averages conservatively at display precision", () => {
  expect(describeFiberAverage({ grams: 1.25, unknown: 1 }, "de-DE", de)).toEqual({
    amount: "≥1,2",
    spoken: "mindestens 1,2 g",
  });
  expect(describeFiberAverage({ grams: 1.25, unknown: 0 }, "en-GB", en)).toEqual({
    amount: "1.3",
    spoken: "1.3 g",
  });
  expect(describeFiberAverage({ grams: 1.2e-7, unknown: 1 }, "en-GB", en).amount).toBe("≥0");
  expect(describeFiberAverage({ grams: 1.2, unknown: 1 }, "en-GB", en).amount).toBe("≥1.2");
});

test("averages the reported fiber of completed days and keeps today out", () => {
  const today = "2026-11-27";
  const fiberByDay: Record<string, (number | null)[]> = {
    "2026-11-25": [20, 4],
    "2026-11-26": [10, null],
    [today]: [50],
  };
  const summary = progressSummary(
    {
      listMeals(day) {
        const values = fiberByDay[day];
        if (!values) return [];
        return [
          {
            id: day,
            localDay: day,
            occurredAt: 0,
            items: values.map((fiberG, index) =>
              createDiaryItem(`${day}-${index}`, food(`Food ${index}`, fiberG), {
                amount: 100,
                unit: "g",
              }),
            ),
          },
        ];
      },
      listWeighIns: () => [],
      listDailyNutrition: () => [],
      nutritionTargetAt: () => null,
    },
    today,
    7,
  );
  expect(summary.averageFiber).toEqual({ grams: 17, unknown: 1 });
  expect(summary.averageMacros.proteinG).toBe(6);
});
