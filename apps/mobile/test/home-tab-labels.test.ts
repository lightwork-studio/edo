import { expect, it } from "vitest";
import { homeTabLabels } from "../src/home-tab-labels.ts";
import { strings } from "../src/strings.ts";

it("uses a short German caption at the width and text-size boundaries", () => {
  const regular = homeTabLabels(strings.de, 390, 1);
  expect(regular.captions["my-foods"]).toBe("Lebensmittel");
  expect(regular.captions.progress).toBe("Fortschritt");
  expect(regular.lines).toBe(1);

  for (const [width, scale] of [
    [360, 1],
    [390, 1.2],
  ] as const) {
    const narrow = homeTabLabels(strings.de, width, scale);
    expect(narrow.captions["my-foods"]).toBe("Essen");
    expect(narrow.captions.progress).toBe("Verlauf");
    expect(narrow.lines).toBe(2);
  }
});

it("allows wrapping at large English text sizes", () => {
  const layout = homeTabLabels(strings.en, 390, 2);
  expect(layout.captions.progress).toBe("Progress");
  expect(layout.lines).toBe(2);
});
