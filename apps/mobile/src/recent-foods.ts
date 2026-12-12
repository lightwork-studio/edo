import type { Food } from "@edo/core";
import type { DiaryStore } from "@edo/storage";
import { addDays } from "./diary-view.ts";

export function recentDiaryFoods(
  diary: Pick<DiaryStore, "listRecentFoods">,
  today: string,
): Food[] {
  // Recent entries can be dated up to two days ahead after a time-zone change.
  return diary.listRecentFoods(addDays(today, -13), addDays(today, 2));
}

export function recentShortcutDay(
  surface: string,
  displayedDay: string,
  today: string,
  readable: boolean,
): string | null {
  return surface === "diary" && displayedDay === today && readable ? today : null;
}

export function recentShortcutFoods(
  diary: Pick<DiaryStore, "listRecentFoods">,
  day: string,
): Food[] {
  return recentDiaryFoods(diary, day).slice(0, 2);
}
