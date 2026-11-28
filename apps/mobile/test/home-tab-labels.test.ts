import { expect, it } from "vitest";
import { homeTabLabels } from "../src/home-tab-labels.ts";
import { strings } from "../src/strings.ts";

it("uses a short German caption at the width and text-size boundaries", () => {
  const regular = homeTabLabels(strings.de, 390, 1);
  expect(regular.captions["my-foods"]).toBe("Lebensmittel");
  expect(regular.captions.progress).toBe("Fortschritt");
  expect(regular.logCaption).toBe("Erfassen");

  for (const [width, scale] of [
    [360, 1],
    [390, 1.2],
  ] as const) {
    const narrow = homeTabLabels(strings.de, width, scale);
    expect(narrow.captions["my-foods"]).toBe("Essen");
    expect(narrow.captions.progress).toBe("Verlauf");
    expect(narrow.logCaption).toBe("Neu");
  }
});

it("keeps recognizable English captions at the largest accessibility text size", () => {
  const layout = homeTabLabels(strings.en, 390, 3.571);
  expect(layout.captions).toEqual({
    diary: "Today",
    "my-foods": "Foods",
    progress: "Progress",
    profile: "Profile",
  });
  expect(layout.logCaption).toBe("Log");
});
