import { registerHooks } from "node:module";
import type { Food, PackagedFood } from "@edo/core";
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
  effects: [] as Array<{
    effect: () => undefined | (() => void);
    dependencies?: readonly unknown[];
  }>,
  searchBls: vi.fn(),
}));

vi.mock("expo", () => ({ isRunningInExpoGo: () => false }));
vi.mock("@edo/catalog-import/bls-search", async (original) => ({
  ...(await original<typeof import("@edo/catalog-import/bls-search")>()),
  searchBls: component.searchBls,
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect(effect: () => undefined | (() => void), dependencies?: readonly unknown[]) {
    component.effects.push({ effect, dependencies });
  },
  useRef: () => ({ current: null }),
  useState<T>(initial: T | (() => T)): [T, (value: T | ((current: T) => T)) => void] {
    const slot = component.nextState++;
    if (slot === component.state.length) {
      component.state.push(typeof initial === "function" ? (initial as () => T)() : initial);
    }
    return [
      component.state[slot] as T,
      (value) => {
        component.state[slot] =
          typeof value === "function"
            ? (value as (current: T) => T)(component.state[slot] as T)
            : value;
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
  action?: { label: string; onPress: () => void };
  accessibilityRole?: string;
  accessibilityState?: { selected?: boolean };
  behavior?: string;
  children?: ReactNode;
  heading?: string;
  horizontal?: boolean;
  keyboardDismissMode?: string;
  keyboardShouldPersistTaps?: string;
  ListEmptyComponent?: ReactNode;
  ListHeaderComponent?: ReactNode;
  sections?: unknown;
  style?: unknown;
  testID?: string;
  text?: string;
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

type SearchProps = Parameters<typeof SearchScreen>[0];

function renderSearch(overrides: Partial<SearchProps> = {}) {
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
    onPackagedCacheRetry: vi.fn(),
    onBarcode: vi.fn(),
    onMyFoods: vi.fn(),
    onCreateFood: vi.fn(),
    onQuickKcal: vi.fn(),
    onCatalogRetry: vi.fn(),
    onPick: vi.fn(),
    onPickRecent: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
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
  const cleanups = component.effects.map(({ effect }) => effect());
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

test.each([
  { source: "packaged cache", status: "opening", notice: strings.de.loading },
  { source: "packaged cache", status: "failed", notice: strings.de.favoriteCacheUnavailable },
  { source: "BLS", status: "opening", notice: strings.de.loading },
  { source: "BLS", status: "failed", notice: strings.de.catalogError },
  { source: "personal foods", status: "failed", notice: strings.de.searchPersonalError },
  { source: "all sources", status: "empty", notice: null },
] as const)(
  "reports an All search miss after results settle ($source $status)",
  async ({ source, status, notice }) => {
    vi.useFakeTimers();
    try {
      component.searchBls.mockReset().mockResolvedValue([]);
      component.state.length = 0;
      const emptyCache = {
        search: vi.fn(() => []),
        findByIds: vi.fn(),
        lookupBarcode: vi.fn(),
        prune: vi.fn(),
        save: vi.fn(),
        saveBarcodeCandidates: vi.fn(),
      };
      const currentDb =
        source === "BLS"
          ? status === "failed"
            ? "error"
            : null
          : ({} as Exclude<SearchProps["catalog"], "error" | null>);
      const screen = renderSearch({
        catalog: currentDb,
        query: "unknown fixture product",
        scope: "all",
        personalRecipes: [],
        personalFoodError: source === "personal foods",
        packagedCache:
          source === "packaged cache" ? (status === "failed" ? "error" : null) : emptyCache,
      });
      const results = find(
        screen,
        (node) => typeof node.type === "function" && node.type.name === "Results",
      );
      if (typeof results?.type !== "function") throw new Error("Missing All search results");
      const renderResults = results.type as (props: NodeProps) => ReactNode;
      component.state.length = 0;
      component.nextState = 0;
      component.effects.length = 0;
      renderResults(results.props);
      for (const { effect } of component.effects) effect();
      await vi.advanceTimersByTimeAsync(150);
      component.nextState = 0;

      const foodResults = renderResults(results.props);
      if (!isValidElement<NodeProps>(foodResults) || typeof foodResults.type !== "function")
        throw new Error("Missing food results list");
      const list = (foodResults.type as (props: NodeProps) => ReactNode)(foodResults.props);
      if (!isValidElement<NodeProps>(list)) throw new Error("Missing section list");
      const emptyNotice = find(
        list.props.ListEmptyComponent,
        (node) => node.props.text === strings.de.noResults,
      );
      expect(component.searchBls).toHaveBeenCalledTimes(source === "BLS" ? 0 : 1);
      expect(Boolean(emptyNotice)).toBe(status === "empty");
      if (notice)
        expect(
          find(list.props.ListHeaderComponent, (node) => node.props.text === notice),
        ).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each(["BLS", "packaged cache"])("recovers a failed %s search", async (source) => {
  vi.useFakeTimers();
  try {
    const packaged = {
      id: { provider: "open-food-facts", sourceId: "test-juice" },
      name: "Synthetic juice",
      barcode: "034000470693",
      alternateName: null,
      release: "fixture",
      preparation: "as-sold",
      nutrition: null,
    } satisfies PackagedFood;
    const bls = {
      id: { provider: "bls", sourceId: "test-bls-juice" },
      name: "Synthetic BLS juice",
      release: "fixture",
      preparation: "prepared",
      nutrition: {
        basis: "per-100-ml",
        nutrients: {
          kcal: 41,
          proteinG: null,
          availableCarbohydratesG: null,
          fatG: null,
          fiberG: null,
        },
      },
    } satisfies Food;
    const packagedCache = {
      search: vi.fn(() => [{ product: packaged, checkedAt: 1 }]),
      findByIds: vi.fn(),
      lookupBarcode: vi.fn(),
      prune: vi.fn(),
      save: vi.fn(),
      saveBarcodeCandidates: vi.fn(),
    };
    const cacheFailed = source === "packaged cache";
    const failedCache = {
      ...packagedCache,
      search: vi.fn(() => {
        throw new Error("Unreadable fixture cache");
      }),
    };
    let activeCache: SearchProps["packagedCache"] = cacheFailed ? failedCache : packagedCache;
    const reopenCache = vi.fn(() => {
      activeCache = null;
    });
    component.searchBls.mockReset().mockResolvedValue([bls]);
    if (!cacheFailed) component.searchBls.mockRejectedValueOnce(new Error("Fixture query failed"));
    component.state.length = 0;
    const query = "juice";
    const screen = renderSearch({
      catalog: {} as Exclude<SearchProps["catalog"], "error" | null>,
      query,
      scope: "all",
      personalRecipes: [],
      packagedCache: activeCache,
      onPackagedCacheRetry: reopenCache,
    });
    const results = find(
      screen,
      (node) => typeof node.type === "function" && node.type.name === "Results",
    );
    if (typeof results?.type !== "function") throw new Error("Missing All search results");
    const renderResults = results.type as (props: NodeProps) => ReactNode;
    const resultProps = results.props;
    component.state.length = 0;
    let previousEffects: typeof component.effects = [];
    function renderList() {
      component.nextState = 0;
      component.effects.length = 0;
      const props = { ...resultProps, packagedCache: activeCache };
      const foodResults = renderResults(props);
      if (!isValidElement<NodeProps>(foodResults) || typeof foodResults.type !== "function")
        throw new Error("Missing food results list");
      for (const [index, { effect, dependencies }] of component.effects.entries()) {
        const previous = previousEffects[index]?.dependencies;
        const unchanged =
          previous?.length === dependencies?.length &&
          dependencies?.every((value, i) => Object.is(value, previous?.[i]));
        if (!unchanged) effect();
      }
      previousEffects = [...component.effects];
      const list = (foodResults.type as (props: NodeProps) => ReactNode)(foodResults.props);
      if (!isValidElement<NodeProps>(list)) throw new Error("Missing section list");
      return list.props;
    }

    renderList();
    await vi.advanceTimersByTimeAsync(150);
    const failed = renderList();
    expect(failed.sections).toEqual([
      {
        key: "catalog",
        title: strings.de.databaseFoods,
        data: cacheFailed ? [bls] : [expect.objectContaining({ id: packaged.id })],
      },
    ]);
    const failureNotice = cacheFailed
      ? strings.de.packagedCacheSearchError
      : strings.de.searchError;
    const retry = find(failed.ListHeaderComponent, (node) => node.props.text === failureNotice);
    expect(retry?.props.action?.label).toBe(strings.de.retry);
    retry?.props.action?.onPress();
    expect(reopenCache).toHaveBeenCalledTimes(cacheFailed ? 1 : 0);

    const pending = renderList();
    expect(pending.sections).toEqual(failed.sections);
    expect(
      find(pending.ListHeaderComponent, (node) => node.props.text === strings.de.loading),
    ).toBeDefined();
    if (cacheFailed) {
      activeCache = packagedCache;
      renderList();
    }
    await vi.advanceTimersByTimeAsync(150);
    const completed = renderList();
    expect(completed.sections).toEqual([
      {
        key: "catalog",
        title: strings.de.databaseFoods,
        data: [bls, expect.objectContaining({ id: packaged.id })],
      },
    ]);
    expect(
      find(
        completed.ListHeaderComponent,
        (node) => node.props.text === failureNotice || node.props.text === strings.de.loading,
      ),
    ).toBeUndefined();
    expect(packagedCache.search).toHaveBeenCalledExactlyOnceWith(query, expect.any(Number));
    expect(failedCache.search).toHaveBeenCalledTimes(cacheFailed ? 1 : 0);
    expect(component.searchBls.mock.calls.map((call) => call[1])).toEqual(
      cacheFailed ? [query] : [query, query],
    );
  } finally {
    vi.useRealTimers();
  }
});
