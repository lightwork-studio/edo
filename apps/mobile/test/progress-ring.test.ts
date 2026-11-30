import { Children, isValidElement } from "react";
import { expect, test, vi } from "vitest";
import { TargetRing } from "../src/ui";

vi.mock("expo", () => ({ isRunningInExpoGo: () => false }));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  Text: "Text",
  View: "View",
}));

test("gives a long amount inside an enlarged ring a box that clears the rim", () => {
  const props = { color: "#5FD38D", fraction: 0.5, children: "1,000.5" };
  const fitted = TargetRing({ ...props, size: 108, fitContentInsideRim: true });
  const content = Children.toArray(fitted.props.children).at(-1);
  if (!isValidElement<{ children: string; style: unknown }>(content)) {
    throw new Error("Expected a view that bounds the amount");
  }
  expect(content.props.style).toContainEqual({ width: 57, height: 57 });
  expect(content.props.children).toBe(props.children);

  const standard = TargetRing({ ...props, size: 60 });
  expect(Children.toArray(standard.props.children).at(-1)).toBe(props.children);
});
