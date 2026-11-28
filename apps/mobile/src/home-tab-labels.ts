import type { Strings } from "./strings.ts";

export type HomeTab = "diary" | "my-foods" | "progress" | "profile";

export function homeTabLabels(t: Strings, width: number, fontScale: number) {
  const compact = width <= 360 || fontScale >= 1.2;
  return {
    captions: {
      diary: t.today,
      "my-foods": compact ? t.foodsTabCompact : t.foods,
      progress: compact ? t.progressTabCompact : t.progress,
      profile: t.profile,
    },
    logCaption: compact ? t.logTabCompact : t.logMealAction,
    lines: compact ? undefined : 1,
  };
}
