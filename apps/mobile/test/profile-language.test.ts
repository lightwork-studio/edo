import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { type LanguagePreference, strings } from "../src/strings";

const fixture = vi.hoisted(() => ({
  position: 0,
  state: [] as unknown[],
  platform: "ios" as "ios" | "android",
  announce: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useState(initial: unknown) {
      const position = fixture.position++;
      if (!(position in fixture.state)) fixture.state[position] = initial;
      return [fixture.state[position], (value: unknown) => (fixture.state[position] = value)];
    },
  };
});

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: fixture.announce },
  Platform: {
    get OS() {
      return fixture.platform;
    },
  },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: object) => styles },
  Text: "Text",
  View: "View",
}));

vi.mock("../src/ui", () => ({ colors: {}, macros: [], nutrientValue: vi.fn(), styles: {} }));

type ProfileInput = {
  t: (typeof strings)["en" | "de"];
  locale: string;
  target: null;
  fiberGoal: null;
  syncNotice: null;
  languagePreference: LanguagePreference;
  onLanguageChange: (choice: LanguagePreference) => boolean;
  onTargets: () => void;
  onDiaryFiles: () => void;
};

const { ProfileScreen } = await vi.importActual<{
  ProfileScreen: (props: ProfileInput) => ReactNode;
}>("../src/profile");

type NodeProps = {
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityActions?: { name: string; label?: string }[];
  accessibilityRole?: string;
  accessibilityLiveRegion?: string;
  accessibilityState?: { checked?: boolean; expanded?: boolean };
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  onPress?: () => void;
};

function nativeElements(tree: ReactNode): ReactElement<NodeProps>[] {
  if (Array.isArray(tree)) return tree.flatMap(nativeElements);
  if (!isValidElement<NodeProps>(tree)) return [];
  if (typeof tree.type === "function") {
    return nativeElements((tree.type as (props: NodeProps) => ReactNode)(tree.props));
  }
  return [tree, ...nativeElements(tree.props.children)];
}

function profile(language: "en" | "de", onLanguageChange: (choice: LanguagePreference) => boolean) {
  fixture.position = 0;
  return nativeElements(
    ProfileScreen({
      t: strings[language],
      locale: language === "en" ? "en-GB" : "de-DE",
      target: null,
      fiberGoal: null,
      syncNotice: null,
      languagePreference: "system",
      onLanguageChange,
      onTargets: () => {},
      onDiaryFiles: () => {},
    }),
  ).map(({ props }) => props);
}

function find(nodes: readonly NodeProps[], isMatch: (props: NodeProps) => boolean): NodeProps {
  const match = nodes.find(isMatch);
  if (!match) throw new Error("Expected an accessible control");
  return match;
}

function chooseEnglish(nodes: readonly NodeProps[]) {
  const radio = find(
    nodes,
    (node) =>
      node.accessibilityRole === "radio" &&
      nativeElements(node.children).some((child) => child.props.children === "English"),
  );
  expect(radio.accessibilityState?.checked).toBe(false);
  radio.onPress?.();
}

beforeEach(() => {
  fixture.state.length = 0;
  fixture.platform = "ios";
  fixture.announce.mockClear();
});

it("announces each failed iOS save and keeps the original language selected", () => {
  const change = vi.fn().mockReturnValue(false);
  const initial = profile("de", change);
  find(initial, (node) => node.accessibilityLabel === "Sprache").onAccessibilityAction?.({
    nativeEvent: { actionName: "expand" },
  });
  chooseEnglish(profile("de", change));
  chooseEnglish(profile("de", change));

  const repeated = profile("de", change);
  expect(change.mock.calls).toEqual([["en"], ["en"]]);
  expect(fixture.announce.mock.calls).toEqual([
    [strings.de.profileLanguageError, { queue: true }],
    [strings.de.profileLanguageError, { queue: true }],
  ]);
  expect(find(repeated, (node) => node.accessibilityState?.checked === true)).toBeDefined();
  expect(find(repeated, (node) => node.children === strings.de.profileLanguageError)).toBeDefined();
});

it("localizes expand and collapse and keeps error feedback in Android's live region", () => {
  fixture.platform = "android";
  const change = vi.fn().mockReturnValue(false);
  const collapsed = find(profile("de", change), (node) => node.accessibilityLabel === "Sprache");
  expect(collapsed.accessibilityActions).toEqual([{ name: "expand", label: "Ausklappen" }]);
  collapsed.onAccessibilityAction?.({ nativeEvent: { actionName: "expand" } });
  const expanded = profile("de", change);
  expect(
    find(expanded, (node) => node.accessibilityLabel === "Sprache").accessibilityActions,
  ).toEqual([{ name: "collapse", label: "Einklappen" }]);
  chooseEnglish(expanded);
  const error = find(
    profile("de", change),
    (node) => node.children === strings.de.profileLanguageError,
  );
  expect(error.accessibilityLiveRegion).toBe("polite");
  expect(fixture.announce).not.toHaveBeenCalled();
});
