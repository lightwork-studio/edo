import { DatabaseSync } from "node:sqlite";
import { createDiaryItem, type Food } from "@edo/core";
import { type DiaryMeal, openDiary } from "@edo/storage";
import { expect, it } from "vitest";
import { recentDiaryFoods } from "../src/recent-foods.ts";

function openFixture(db: DatabaseSync) {
  return openDiary({
    connection: {
      exec: (sql) => db.exec(sql),
      run: (sql, ...values) => void db.prepare(sql).run(...values),
      all: (sql, ...values) => db.prepare(sql).all(...values),
      get: (sql, ...values) => db.prepare(sql).get(...values),
    },
    backupBeforeMigration: async () => {
      throw new Error("A newly created fixture should need no backup");
    },
  });
}

function food(provider: Food["id"]["provider"], sourceId: string, name: string): Food {
  return {
    id: { provider, sourceId },
    name,
    release: null,
    preparation: "prepared",
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 24, proteinG: 1, availableCarbohydratesG: 3, fatG: 1, fiberG: null },
    },
  };
}

function meal(
  day: string,
  occurredAt: number,
  foods: readonly Food[],
  utcOffsetMinutes = 0,
): DiaryMeal {
  return {
    id: `meal-${occurredAt}`,
    localDay: day,
    occurredAt,
    utcOffsetMinutes,
    items: foods.map((food, index) =>
      createDiaryItem(`item-${occurredAt}-${index}`, food, { amount: 50, unit: "g" }),
    ),
  };
}

it("orders persisted snapshots by capture time and widens the date range for travel", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openFixture(db);
  const laterDay = meal(
    "2026-11-30",
    Date.parse("2026-11-30T00:10:00+14:00"),
    [food("bls", "shared-id", "Earlier product name"), food("local", "travel", "Meal abroad")],
    840,
  );
  const currentDay = meal(
    "2026-11-28",
    Date.parse("2026-11-28T23:00:00-12:00"),
    [food("bls", "shared-id", "Latest stored product name")],
    -720,
  );
  const otherSource = meal("2026-11-27", Date.parse("2026-11-27T13:00:00Z"), [
    food("local", "shared-id", "My food"),
  ]);
  const tooOld = meal("2026-11-14", Date.parse("2026-11-14T15:00:00Z"), [
    food("local", "old-id", "Older meal"),
  ]);
  for (const entry of [laterDay, currentDay, otherSource, tooOld]) diary.saveMeal(entry);

  const recent = recentDiaryFoods(diary, "2026-11-28");
  expect(recent.map(({ name }) => name)).toEqual([
    "Latest stored product name",
    "Meal abroad",
    "My food",
  ]);
  diary.deleteMeal(currentDay.id);
  expect(recentDiaryFoods(diary, "2026-11-28").map(({ name }) => name)).toEqual([
    "Earlier product name",
    "Meal abroad",
    "My food",
  ]);
  diary.saveMeal({ ...laterDay, items: [] });
  expect(recentDiaryFoods(diary, "2026-11-28")).toEqual([otherSource.items[0]?.food]);
});

it("returns at most thirty distinct foods after selecting the latest capture of each", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openFixture(db);
  const start = Date.parse("2026-11-28T14:00:00Z");
  for (let index = 0; index < 35; index += 1) {
    diary.saveMeal(
      meal("2026-11-28", start + index, [food("local", `food-${index}`, `Food ${index}`)]),
    );
  }
  diary.saveMeal(
    meal("2026-11-28", start + 40, [food("local", "food-7", "Newest capture of food 7")]),
  );

  const recent = recentDiaryFoods(diary, "2026-11-28");
  expect(recent).toHaveLength(30);
  expect(recent[0]?.name).toBe("Newest capture of food 7");
  expect(recent[1]?.name).toBe("Food 34");
  expect(recent.at(-1)?.name).toBe("Food 5");
});
