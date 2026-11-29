import { DatabaseSync } from "node:sqlite";
import { createDiaryItem, type Food } from "@edo/core";
import { type DiaryMeal, openDiary } from "@edo/storage";
import { expect, it } from "vitest";
import { quickKcalFood, quickKcalPortion } from "../src/quick-kcal.ts";
import { recentDiaryFoods, recentShortcutDay, recentShortcutFoods } from "../src/recent-foods.ts";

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

it("shows only the two newest distinct captured foods on a readable Today", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openFixture(db);
  const today = "2026-11-28";
  const start = Date.parse(`${today}T14:00:00Z`);
  const apple = food("bls", "apple", "Apple");
  const yogurt = food("local", "yogurt", "Yogurt");
  const beet = food("bls", "beet", "Beet");
  for (const [index, item] of [beet, yogurt, apple, apple].entries()) {
    diary.saveMeal(meal(today, start + index, [item]));
  }
  expect(recentShortcutDay("search", today, today, true)).toBeNull();
  expect(recentShortcutDay("diary", "2026-11-27", today, true)).toBeNull();
  expect(recentShortcutDay("diary", "2026-11-29", today, true)).toBeNull();
  expect(recentShortcutDay("diary", today, today, false)).toBeNull();
  const selected = recentShortcutDay("diary", today, today, true);
  expect(selected).toBe(today);
  if (!selected) throw new Error("Expected Today shortcut eligibility");
  expect(recentShortcutFoods(diary, selected)).toEqual([apple, yogurt]);
  expect(recentDiaryFoods(diary, selected)).toEqual([apple, yogurt, beet]);
});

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
  diary.saveMeal({
    id: "quick-entry",
    localDay: "2026-11-28",
    occurredAt: start + 41,
    items: [createDiaryItem("quick-item", quickKcalFood("Quick kcal", 250), quickKcalPortion)],
  });

  const recent = recentDiaryFoods(diary, "2026-11-28");
  expect(recent).toHaveLength(30);
  expect(recent[0]?.name).toBe("Newest capture of food 7");
  expect(recent[1]?.name).toBe("Food 34");
  expect(recent.at(-1)?.name).toBe("Food 5");
});

it("keeps the first-seen identity at the limit when latest capture times tie", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openFixture(db);
  const day = "2026-11-28";
  const start = Date.parse("2026-11-28T14:00:00Z");
  diary.saveMeal(meal(day, start, [food("local", "tea", "Original tea")]));
  diary.saveMeal(
    meal(day, start + 1, [food("local", "juice", "Juice"), food("local", "tea", "Latest tea")]),
  );
  diary.saveMeal(
    meal(
      day,
      start + 2,
      Array.from({ length: 29 }, (_, index) => food("local", `new-${index}`, `New ${index}`)),
    ),
  );

  const recent = recentDiaryFoods(diary, day);
  expect(recent).toHaveLength(30);
  expect(recent.at(-1)?.name).toBe("Latest tea");
  expect(recent.some(({ name }) => name === "Juice")).toBe(false);
});

it("ignores damaged out-of-calendar days and rejects a selected invalid capture time", async () => {
  using db = new DatabaseSync(":memory:");
  const diary = await openFixture(db);
  const day = "2026-11-28";
  const entry = meal(day, Date.parse("2026-11-28T14:00:00Z"), [food("local", "tea", "Tea")]);
  diary.saveMeal(entry);
  db.prepare("UPDATE diary_meals SET local_day = ? WHERE id = ?").run(`${day}x`, entry.id);
  expect(recentDiaryFoods(diary, day)).toEqual([]);

  db.prepare("UPDATE diary_meals SET local_day = ?, occurred_at = ? WHERE id = ?").run(
    day,
    "invalid",
    entry.id,
  );
  expect(() => recentDiaryFoods(diary, day)).toThrow("Invalid diary");
});
