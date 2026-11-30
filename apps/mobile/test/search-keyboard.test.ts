import { registerHooks } from "node:module";
import type { Food } from "@edo/core";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeAll, expect, test, vi } from "vitest";
import { SearchScreen } from "../src/search";
import { strings } from "../src/strings";

const device = vi.hoisted(() => ({
  width: 320,
  fontScale: 2,
  keyboardVisible: true,
  keyboardListeners: new Map<string, () => void>(),
}));
const component = vi.hoisted(() => ({
  state: [] as unknown[],
  nextState: 0,
  effects: [] as Array<() => undefined | (() => void)>,
}));

vi.mock("expo", () => ({ isRunningInExpoGo: () => false }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect(effect: () => undefined | (() => void)) {
    component.effects.push(effect);
  },
  useRef: () => ({ current: null }),
  useState<T>(initial: T | (() => T)): [T, (value: T) => void] {
    const slot = component.nextState++;
    if (slot === component.state.length) {
      component.state.push(typeof initial === "function" ? (initial as () => T)() : initial);
    }
    return [
      component.state[slot] as T,
      (value) => {
        component.state[slot] = value;
      },
    ];
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Image: "Image",
  Keyboard: {
    isVisible: () => device.keyboardVisible,
    addListener(event: string, listener: () => void) {
      device.keyboardListeners.set(event, listener);
      return { remove: () => device.keyboardListeners.delete(event) };
    },
  },
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Platform: { OS: "android" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  SectionList: "SectionList",
  StyleSheet: { create: (styles: unknown) => styles },
  Text: "Text",
  TextInput: "TextInput",
  useWindowDimensions: () => device,
  View: "View",
}));

vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));

beforeAll(() => {
  const quickKcalIcon = new URL("../assets/search/quick-kcal-flame.png", import.meta.url).href;
  const assets = registerHooks({
    load(url, context, nextLoad) {
      if (url === quickKcalIcon) {
        return { format: "commonjs", source: "module.exports = 1", shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
  return () => assets.deregister();
});

type NodeProps = {
  accessibilityRole?: string;
  accessibilityState?: { selected?: boolean };
  behavior?: string;
  children?: ReactNode;
  heading?: string;
  horizontal?: boolean;
  keyboardDismissMode?: string;
  keyboardShouldPersistTaps?: string;
  sections?: unknown;
  style?: unknown;
  testID?: string;
  value?: string;
};

function find(
  root: ReactNode,
  matches: (node: ReactElement<NodeProps>) => boolean,
): ReactElement<NodeProps> | undefined {
  for (const child of Children.toArray(root)) {
    if (!isValidElement<NodeProps>(child)) continue;
    if (matches(child)) return child;
    const found = find(child.props.children, matches);
    if (found) return found;
  }
}

function composedStyle(style: unknown): object {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(composedStyle));
  return style && typeof style === "object" ? style : {};
}

const recipes: readonly Food[] = [
  {
    id: { provider: "local", sourceId: "recipe:apfelkuchen" },
    name: "Apfelkuchen",
    preparation: "prepared",
    release: null,
    nutrition: {
      basis: "per-portion",
      nutrients: { kcal: 230, proteinG: 5, availableCarbohydratesG: 37, fatG: 7, fiberG: 2 },
    },
  },
];
const onQuery = vi.fn();
const onScopeChange = vi.fn();

function renderSearch() {
  component.nextState = 0;
  component.effects.length = 0;
  return SearchScreen({
    t: strings.de,
    locale: "de-DE",
    language: "de",
    subtitle: "",
    catalog: null,
    query: "Apfel",
    onQuery,
    scope: "recipes",
    recentFoods: [],
    personalFoods: [],
    personalRecipes: recipes,
    personalFoodError: false,
    recipeError: false,
    onPersonalFoodRetry: vi.fn(),
    onScopeChange,
    onRecentRetry: vi.fn(),
    packagedCache: null,
    onBarcode: vi.fn(),
    onMyFoods: vi.fn(),
    onCreateFood: vi.fn(),
    onQuickKcal: vi.fn(),
    onCatalogRetry: vi.fn(),
    onPick: vi.fn(),
    onPickRecent: vi.fn(),
    onBack: vi.fn(),
  });
}

function expectSearchControls(screen: ReactNode, compact: boolean, dismissMode: string) {
  const isRecipeResults = (node: ReactElement<NodeProps>) =>
    node.props.heading === strings.de.recipes;
  const horizontal = find(screen, (node) => node.props.horizontal === true);
  if (compact) {
    expect(horizontal?.props.keyboardShouldPersistTaps).toBe("handled");
    expect(composedStyle(horizontal?.props.style)).toMatchObject({ flexGrow: 0, flexShrink: 0 });
    const scopes = find(horizontal, (node) => node.props.accessibilityRole === "tablist");
    expect(composedStyle(scopes?.props.style)).toMatchObject({ flexWrap: "nowrap" });
    const sources = find(
      horizontal,
      (node) =>
        node.type === "View" &&
        Boolean(
          find(
            node.props.children,
            (child) => child.props.children === strings.de.searchManageLibrary,
          ),
        ),
    );
    expect(composedStyle(sources?.props.style)).toMatchObject({ flexWrap: "nowrap" });
    expect(find(horizontal, isRecipeResults)).toBeUndefined();
  } else {
    expect(horizontal).toBeUndefined();
  }
  const selected = find(
    screen,
    (node) =>
      node.props.accessibilityRole === "tab" && node.props.accessibilityState?.selected === true,
  );
  expect(find(selected, (node) => node.props.children === strings.de.recipes)).toBeDefined();
  expect(find(screen, (node) => node.type === "TextInput")?.props.value).toBe("Apfel");
  const results = find(screen, isRecipeResults);
  if (!results || typeof results.type !== "function") throw new Error("Missing recipe results");
  const renderResults = results.type as (props: NodeProps) => ReactNode;
  const list = find(
    renderResults(results.props),
    (node) => node.type === "SectionList" && node.props.testID === "edo-add-food-results",
  );
  expect(list?.props.keyboardShouldPersistTaps).toBe("handled");
  expect(list?.props.keyboardDismissMode).toBe(dismissMode);
  expect(list?.props.sections).toEqual([
    { key: "catalog", title: strings.de.recipes, data: recipes },
  ]);
}

test.each([
  { width: 320, fontScale: 2, keyboardVisible: true, compact: true, padding: "padding" },
  { width: 320, fontScale: 2, keyboardVisible: false, compact: false, padding: "padding" },
  { width: 320, fontScale: 1, keyboardVisible: true, compact: false, padding: undefined },
  { width: 500, fontScale: 2, keyboardVisible: true, compact: false, padding: undefined },
])(
  "keeps results outside compact controls (width $width, text $fontScale, keyboard $keyboardVisible)",
  (layout) => {
    device.width = layout.width;
    device.fontScale = layout.fontScale;
    device.keyboardVisible = layout.keyboardVisible;
    component.state.length = 0;
    const screen = renderSearch();
    const viewport = find(screen, (node) => node.type === "KeyboardAvoidingView");
    expect(viewport).toBeDefined();
    expect(viewport?.props.behavior).toBe(layout.padding);
    expectSearchControls(screen, layout.compact, layout.padding ? "none" : "on-drag");
  },
);

test("updates controls when the keyboard opens and closes after mounting", () => {
  device.width = 320;
  device.fontScale = 2;
  device.keyboardVisible = false;
  component.state.length = 0;
  onQuery.mockClear();
  onScopeChange.mockClear();
  expectSearchControls(renderSearch(), false, "none");
  const cleanups = component.effects.map((effect) => effect());
  try {
    expect(device.keyboardListeners.size).toBe(2);
    device.keyboardVisible = true;
    device.keyboardListeners.get("keyboardDidShow")?.();
    expectSearchControls(renderSearch(), true, "none");
    device.keyboardVisible = false;
    device.keyboardListeners.get("keyboardDidHide")?.();
    expectSearchControls(renderSearch(), false, "none");
  } finally {
    for (const cleanup of cleanups) cleanup?.();
  }
  expect(onQuery).not.toHaveBeenCalled();
  expect(onScopeChange).not.toHaveBeenCalled();
  expect(device.keyboardListeners.size).toBe(0);
});
