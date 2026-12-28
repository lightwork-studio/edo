import { Children, createElement, isValidElement, type ReactNode } from "react";
import { expect, test, vi } from "vitest";
import { ProfileScreen } from "../src/profile";
import { strings } from "../src/strings";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: (initial: unknown) => [initial, vi.fn()],
}));

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: unknown) => styles },
  Text: "Text",
  View: "View",
}));

vi.mock("../src/ui", () => ({
  colors: {},
  macros: [],
  nutrientValue: vi.fn(),
  styles: {},
}));

type ActionProps = { label?: string; onPress?: () => void; children?: ReactNode };

function findAction(root: ReactNode, label: string): (() => void) | undefined {
  for (const child of Children.toArray(root)) {
    if (!isValidElement<ActionProps>(child)) continue;
    if (child.props.label === label) return child.props.onPress;
    const action = findAction(child.props.children, label);
    if (action) return action;
  }
}

test("offers direct FDDB import only when the file picker is available", () => {
  const importFddb = vi.fn();
  const exportData = vi.fn();
  const openSyncReview = vi.fn();
  const props = {
    t: strings.en,
    locale: "en-GB",
    target: null,
    fiberGoal: null,
    syncNotice: null,
    languagePreference: "system" as const,
    onLanguageChange: vi.fn(() => true),
    onTargets: vi.fn(),
    onDiaryFiles: exportData,
  };

  const unsupported = ProfileScreen(props);
  expect(findAction(unsupported, strings.en.fddbImport)).toBeUndefined();
  expect(findAction(unsupported, strings.en.profileExport)).toBe(exportData);

  const supported = ProfileScreen({
    ...props,
    syncNotice: createElement((_props: ActionProps) => null, {
      label: "Open sync review",
      onPress: openSyncReview,
    }),
    onFddbImport: importFddb,
  });
  expect(findAction(supported, "Open sync review")).toBe(openSyncReview);
  expect(findAction(supported, strings.en.fddbImport)).toBe(importFddb);
  expect(findAction(supported, strings.en.profileExport)).toBe(exportData);
});

test("offers a problem report only when the build can send one", () => {
  const props = {
    t: strings.en,
    locale: "en-GB",
    target: null,
    fiberGoal: null,
    syncNotice: null,
    languagePreference: "system" as const,
    onLanguageChange: vi.fn(() => true),
    onTargets: vi.fn(),
    onDiaryFiles: vi.fn(),
  };
  expect(findAction(ProfileScreen(props), strings.en.reportProblem)).toBeUndefined();
  const report = vi.fn();
  expect(
    findAction(ProfileScreen({ ...props, onReportProblem: report }), strings.en.reportProblem),
  ).toBe(report);
});
