import { registerHooks } from "node:module";
import type { Food } from "@edo/core";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeAll, expect, test, vi } from "vitest";
import { SearchScreen } from "../src/search";
import { strings } from "../src/strings";

const device = vi.hoisted(() => ({ width: 320, fontScale: 2, keyboardVisible: true }));

vi.mock("expo", () => ({ isRunningInExpoGo: () => false }));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: vi.fn(),
  useRef: () => ({ current: null }),
  useState<T>(initial: T | (() => T)): [T, () => void] {
    return [typeof initial === "function" ? (initial as () => T)() : initial, vi.fn()];
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Image: "Image",
  Keyboard: { isVisible: () => device.keyboardVisible },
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
  children?: ReactNode;
  foods?: readonly Food[];
  horizontal?: boolean;
  keyboardShouldPersistTaps?: string;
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

const recipes: readonly Food[] = [
  {
    id: { provider: "local", sourceId: "apfelkuchen" },
    name: "Apfelkuchen",
    preparation: "prepared",
    release: null,
    nutrition: {
      basis: "per-100-g",
      nutrients: { kcal: 230, proteinG: 5, availableCarbohydratesG: 37, fatG: 7, fiberG: 2 },
    },
  },
];

test.each([
  { width: 320, fontScale: 2, keyboardVisible: true, compact: true },
  { width: 320, fontScale: 2, keyboardVisible: false, compact: false },
  { width: 320, fontScale: 1, keyboardVisible: true, compact: false },
  { width: 500, fontScale: 2, keyboardVisible: true, compact: false },
])(
  "keeps results outside compact controls (width $width, text $fontScale, keyboard $keyboardVisible)",
  (layout) => {
    device.width = layout.width;
    device.fontScale = layout.fontScale;
    device.keyboardVisible = layout.keyboardVisible;
    const screen = SearchScreen({
      t: strings.de,
      locale: "de-DE",
      language: "de",
      subtitle: "",
      catalog: null,
      query: "Apfel",
      onQuery: vi.fn(),
      scope: "recipes",
      recentFoods: [],
      personalFoods: [],
      personalRecipes: recipes,
      personalFoodError: false,
      recipeError: false,
      onPersonalFoodRetry: vi.fn(),
      onScopeChange: vi.fn(),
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
    const horizontal = find(screen, (node) => node.props.horizontal === true);
    if (layout.compact) {
      expect(horizontal?.props.keyboardShouldPersistTaps).toBe("handled");
      expect(find(horizontal, (node) => node.props.accessibilityRole === "tablist")).toBeDefined();
      expect(find(horizontal, (node) => node.props.foods === recipes)).toBeUndefined();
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
    expect(find(screen, (node) => node.props.foods === recipes)).toBeDefined();
  },
);
