import type { CatalogDatabase } from "@edo/catalog-import/bls-search";
import type { Food, PackagedFood } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { RecipeEditor } from "../src/recipe-editor";
import { strings } from "../src/strings";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  next: 0,
  effects: [] as (() => unknown)[],
  searchBls: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState(initial?: unknown) {
    const index = hooks.next++;
    const values = hooks.values;
    if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial;
    return [
      values[index],
      (update: unknown) => {
        values[index] = typeof update === "function" ? update(values[index]) : update;
      },
    ];
  },
  useEffect: (effect: () => unknown) => hooks.effects.push(effect),
  useRef: (initial: unknown) => ({ current: initial }),
}));

vi.mock("react-native", () => ({
  Animated: {
    Value: class {
      setValue() {}
    },
    View: "Animated.View",
  },
  Keyboard: { dismiss: vi.fn() },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (rules: unknown) => rules },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
}));

vi.mock("@edo/catalog-import/bls-search", () => ({ searchBls: hooks.searchBls }));
vi.mock("../src/ui", () => ({
  colors: {},
  displayAmount: String,
  IconButton: "IconButton",
  Notice: "Notice",
  PrimaryButton: "PrimaryButton",
  nutrientValue: (value: number) => value,
  styles: {},
}));

type Props = {
  accessibilityLabel?: string;
  action?: { onPress: () => void };
  children?: ReactNode;
  onChangeText?: (text: string) => void;
  onPress?: () => void;
  text?: string;
  value?: string;
};

function find(
  node: ReactNode,
  matches: (element: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, matches);
      if (match) return match;
    }
  }
  if (!isValidElement<Props>(node)) return undefined;
  return matches(node) ? node : find(node.props.children, matches);
}

function render(values: unknown[], component: () => ReactNode) {
  hooks.values = values;
  hooks.next = 0;
  hooks.effects = [];
  return component();
}

const blsFood = {
  id: { provider: "bls", sourceId: "carrot" },
  name: "Carrot",
  release: "4.0",
  preparation: "as-sold",
  nutrition: {
    basis: "per-100-g",
    nutrients: {
      kcal: 41,
      proteinG: null,
      availableCarbohydratesG: null,
      fatG: null,
      fiberG: null,
    },
  },
} satisfies Food;
const packaged = {
  ...blsFood,
  id: { provider: "open-food-facts", sourceId: "packaged-carrot" },
  name: "Carrot chips",
  alternateName: null,
  barcode: "034000470693",
  release: "fixture",
} satisfies PackagedFood;

it("reopens the packaged cache from the ingredient picker without clearing the search", async () => {
  vi.useFakeTimers();
  try {
    const editorState: unknown[] = [];
    const searchState: unknown[] = [];
    const catalog = {} as CatalogDatabase;
    hooks.searchBls.mockResolvedValue([blsFood]);
    const search = vi.fn(() => [{ product: packaged, checkedAt: 1 }]);
    const recovered = { search } as unknown as PackagedFoodCache;
    let packagedCache: PackagedFoodCache | "error" | null = "error";
    const onPackagedCacheRetry = vi.fn(() => {
      packagedCache = null;
    });
    const editor = () =>
      render(editorState, () =>
        RecipeEditor({
          language: "en",
          locale: "en-GB",
          current: null,
          customFoods: [],
          catalog,
          packagedCache,
          onPackagedCacheRetry,
          onCatalogRetry: vi.fn(),
          prepareIngredient: (food) => ({ food, refresh: null }),
          newItemId: () => "ingredient",
          onBack: vi.fn(),
          onSave: vi.fn(),
        }),
      );
    const picker = (runEffects = false) => {
      const child = find(
        editor(),
        (element) => typeof element.type === "function" && element.type.name === "IngredientSearch",
      );
      if (typeof child?.type !== "function") throw new Error("Ingredient picker did not open");
      const Component = child.type;
      const screen = render(searchState, () =>
        (Component as (props: Props) => ReactNode)(child.props),
      );
      if (runEffects) {
        for (const effect of hooks.effects) effect();
      }
      return screen;
    };
    const query = (node: ReactNode) =>
      find(node, (element) => element.props.accessibilityLabel === "Search ingredients")?.props;
    const hasResult = (node: ReactNode, name: string) =>
      find(node, (element) => element.props.children === name) !== undefined;
    const failed = (node: ReactNode) =>
      find(node, (element) => element.props.text === strings.en.favoriteCacheUnavailable)?.props;
    find(
      editor(),
      (element) =>
        element.type === "Pressable" && hasResult(element.props.children, "+  Add ingredient"),
    )?.props.onPress?.();
    query(picker())?.onChangeText?.("Carrot");
    picker(true);
    await vi.advanceTimersByTimeAsync(150);

    const before = picker();
    expect(hasResult(before, blsFood.name)).toBe(true);
    expect(hasResult(before, packaged.name)).toBe(false);
    expect(failed(before)?.action).toBeDefined();
    failed(before)?.action?.onPress();
    expect(onPackagedCacheRetry).toHaveBeenCalledOnce();
    const retrying = picker();
    expect(query(retrying)?.value).toBe("Carrot");
    expect(hasResult(retrying, blsFood.name)).toBe(true);
    expect(find(retrying, (element) => element.props.text === strings.en.loading)).toBeDefined();

    packagedCache = recovered;
    picker(true);
    await vi.advanceTimersByTimeAsync(150);

    const after = picker();
    expect(failed(after)).toBeUndefined();
    expect(query(after)?.value).toBe("Carrot");
    expect(hasResult(after, blsFood.name)).toBe(true);
    expect(hasResult(after, packaged.name)).toBe(true);
    expect(search).toHaveBeenCalledExactlyOnceWith("Carrot", expect.any(Number));
  } finally {
    vi.useRealTimers();
  }
});
