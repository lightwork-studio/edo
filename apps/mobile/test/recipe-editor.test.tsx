import type { CatalogDatabase } from "@edo/catalog-import/bls-search";
import type { Food, PackagedFood, Recipe } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { RecipeEditor } from "../src/recipe-editor";
import { newRecipeIngredient } from "../src/recipe-form";
import { strings } from "../src/strings";

const hooks = vi.hoisted(() => ({
  window: { width: 390, fontScale: 1 },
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
  useWindowDimensions: () => hooks.window,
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
  draft?: { original: { id: string; portion: { amount: number } } };
  reorder?: {
    step: (direction: -1 | 1) => void;
    start: (pageY: number) => boolean;
    move: (pageY: number) => void;
    end: (pageY?: number) => void;
  };
  compact?: boolean;
  accessibilityRole?: string;
  accessibilityActions?: { name: string; label: string }[];
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  deleteRevealed?: boolean;
  onDeleteActionsBottom?: (pageBottom: number) => void;
  onMoveShouldSetResponder?: (event: { nativeEvent: TouchPoint }) => boolean;
  onMoveShouldSetResponderCapture?: (event: { nativeEvent: TouchPoint }) => boolean;
  onResponderGrant?: () => boolean;
  onTouchStartCapture?: (event: { nativeEvent: { touches: unknown[] } }) => void;
  ref?: { current: unknown };
  onLayout?: (event: { nativeEvent: { layout: { y: number; height: number } } }) => void;
  label?: string;
  onTouchStart?: (event: { nativeEvent: TouchPoint }) => void;
  onTouchEnd?: (event: { nativeEvent: TouchPoint }) => void;
  onScroll?: (event: { nativeEvent: { contentOffset: { y: number } } }) => void;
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

type TouchPoint = { pageX: number; pageY: number; identifier: number; touches: unknown[] };

function findAll(
  node: ReactNode,
  matches: (element: ReactElement<Props>) => boolean,
): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, matches));
  if (!isValidElement<Props>(node)) return [];
  return [...(matches(node) ? [node] : []), ...findAll(node.props.children, matches)];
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

function reorderEditor(names: string[]) {
  const state: unknown[] = [];
  const ingredients = names.map((name, index) => {
    const original = newRecipeIngredient(`item-${index}`, { ...blsFood, name }).original;
    return { ...original, portion: { ...original.portion, amount: 100 + index } };
  });
  const onSave = vi.fn();
  const editor = () =>
    render(state, () =>
      RecipeEditor({
        language: "en",
        locale: "en-GB",
        current: { id: "recipe", name: "Soup", servings: 2, ingredients },
        customFoods: [],
        catalog: {} as CatalogDatabase,
        packagedCache: null,
        onPackagedCacheRetry: vi.fn(),
        onCatalogRetry: vi.fn(),
        prepareIngredient: (food) => ({ food, refresh: null }),
        newItemId: () => "new",
        onBack: vi.fn(),
        onSave,
      }),
    );
  const rows = (node: ReactNode) =>
    findAll(
      node,
      (element) => typeof element.type === "function" && element.type.name === "IngredientRow",
    ).map(({ props }) => props);
  const order = () => rows(editor()).map(({ draft }) => draft?.original.id);
  const grip = (index: number) => {
    const row = findAll(
      editor(),
      (element) => typeof element.type === "function" && element.type.name === "IngredientRow",
    )[index];
    if (typeof row?.type !== "function") throw new Error("Missing ingredient row");
    const Row = row.type as (props: Props) => ReactNode;
    return find(
      render([], () => Row(row.props)),
      (element) => element.props.accessibilityRole === "adjustable",
    )?.props;
  };
  const row = (index: number) => {
    const element = findAll(
      editor(),
      (element) => typeof element.type === "function" && element.type.name === "IngredientRow",
    )[index];
    if (typeof element?.type !== "function") throw new Error("Missing ingredient row");
    const Row = element.type as (props: Props) => ReactNode;
    return render([], () => Row(element.props));
  };
  const swipe = (index: number, dx: number, dy = 0) => {
    const name = find(row(index), (element) => element.props.onTouchStart !== undefined)?.props;
    name?.onTouchStart?.({ nativeEvent: { pageX: 200, pageY: 100, identifier: 1, touches: [{}] } });
    name?.onTouchEnd?.({
      nativeEvent: { pageX: 200 + dx, pageY: 100 + dy, identifier: 1, touches: [] },
    });
  };
  const button = (index: number, label: string) =>
    find(
      row(index),
      (element) => element.props.accessibilityLabel === label || element.props.label === label,
    )?.props;
  return { editor, rows, order, grip, row, swipe, button, onSave };
}

it("moves an ingredient with the screen-reader actions and saves that order", () => {
  const { editor, rows, order, onSave } = reorderEditor(["Tomato", "Tomato", "Onion"]);
  expect(order()).toEqual(["item-0", "item-1", "item-2"]);
  rows(editor())[0]?.reorder?.step(1);
  expect(order()).toEqual(["item-1", "item-0", "item-2"]);
  rows(editor())[2]?.reorder?.step(-1);
  expect(order()).toEqual(["item-1", "item-2", "item-0"]);
  // The last row cannot move further down.
  rows(editor())[2]?.reorder?.step(1);
  expect(order()).toEqual(["item-1", "item-2", "item-0"]);

  find(editor(), (element) => element.type === "PrimaryButton")?.props.onPress?.();
  const saved = onSave.mock.calls[0]?.[0] as Recipe;
  expect(saved.ingredients.map(({ id, portion }) => [id, portion.amount])).toEqual([
    ["item-1", 101],
    ["item-2", 102],
    ["item-0", 100],
  ]);
});

it("maps the adjustable increment and decrement actions to moving down and up", () => {
  const { order, grip } = reorderEditor(["Tomato", "Tomato", "Onion"]);
  expect(grip(0)?.accessibilityActions?.map(({ name, label }) => [name, label])).toEqual([
    ["increment", "Move down"],
  ]);
  grip(0)?.onAccessibilityAction?.({ nativeEvent: { actionName: "increment" } });
  expect(order()).toEqual(["item-1", "item-0", "item-2"]);
  grip(2)?.onAccessibilityAction?.({ nativeEvent: { actionName: "decrement" } });
  expect(order()).toEqual(["item-1", "item-2", "item-0"]);
});

it("wraps ingredient rows below the approved width whatever the ingredient count", () => {
  const cases = [
    { width: 390, fontScale: 1, compact: false },
    { width: 375, fontScale: 1, compact: true },
    { width: 430, fontScale: 1.2, compact: true },
  ];
  try {
    for (const { width, fontScale, compact } of cases) {
      hooks.window = { width, fontScale };
      for (const names of [["Tomato"], ["Tomato", "Onion"]]) {
        const { editor, rows } = reorderEditor(names);
        expect(rows(editor()).map((row) => row.compact)).toEqual(names.map(() => compact));
      }
    }
  } finally {
    hooks.window = { width: 390, fontScale: 1 };
  }
});

it("offers no grip for a single ingredient", () => {
  const { editor, rows } = reorderEditor(["Tomato"]);
  expect(rows(editor())[0]?.reorder).toBeUndefined();
});

it("drops a dragged ingredient after edge scrolling even when the finger returns to its start", () => {
  const { editor, rows, order } = reorderEditor(["Tomato", "Tomato"]);
  const screen = editor();
  findAll(screen, (element) => element.type === "Animated.View").forEach((row, index) => {
    row.props.onLayout?.({ nativeEvent: { layout: { y: index * 60, height: 60 } } });
  });
  const scroll = find(screen, (element) => element.type === "ScrollView")?.props;
  const grip = rows(screen)[0]?.reorder;
  expect(grip?.start(400)).toBe(true);
  grip?.move(600);
  scroll?.onScroll?.({ nativeEvent: { contentOffset: { y: 70 } } });
  grip?.move(403);
  grip?.end(403);
  expect(order()).toEqual(["item-1", "item-0"]);
});

it("leaves the order alone when a held grip never moves", () => {
  const { editor, rows, order } = reorderEditor(["Tomato", "Onion"]);
  const screen = editor();
  findAll(screen, (element) => element.type === "Animated.View").forEach((row, index) => {
    row.props.onLayout?.({ nativeEvent: { layout: { y: index * 60, height: 60 } } });
  });
  const scroll = find(screen, (element) => element.type === "ScrollView")?.props;
  const grip = rows(screen)[0]?.reorder;
  expect(grip?.start(400)).toBe(true);
  scroll?.onScroll?.({ nativeEvent: { contentOffset: { y: 90 } } });
  grip?.move(404);
  grip?.end(404);
  expect(order()).toEqual(["item-0", "item-1"]);
});

it("reveals Delete on a left swipe, hides it on Cancel and deletes only that ingredient", () => {
  const { editor, rows, order, swipe, button, onSave } = reorderEditor([
    "Tomato",
    "Tomato",
    "Onion",
  ]);
  // The remove button stays available without swiping.
  expect(button(1, "Remove Tomato")).toBeDefined();
  swipe(1, -30);
  expect(rows(editor())[1]?.deleteRevealed).toBe(false);
  swipe(1, -80, 70);
  expect(rows(editor())[1]?.deleteRevealed).toBe(false);
  swipe(1, -80, 10);
  expect(rows(editor()).map((row) => row.deleteRevealed)).toEqual([false, true, false]);
  expect(button(1, "Remove Tomato")).toBeUndefined();
  button(1, "Hide delete for Tomato")?.onPress?.();
  expect(rows(editor())[1]?.deleteRevealed).toBe(false);
  expect(order()).toEqual(["item-0", "item-1", "item-2"]);

  swipe(1, -80);
  swipe(0, -80);
  // Only one row shows Delete at a time.
  expect(rows(editor()).map((row) => row.deleteRevealed)).toEqual([true, false, false]);
  button(0, "Delete Tomato")?.onPress?.();
  expect(order()).toEqual(["item-1", "item-2"]);
  expect(rows(editor()).map((row) => row.deleteRevealed)).toEqual([false, false]);

  find(editor(), (element) => element.type === "PrimaryButton")?.props.onPress?.();
  const saved = onSave.mock.calls[0]?.[0] as Recipe;
  expect(saved.ingredients.map(({ id, portion }) => [id, portion.amount])).toEqual([
    ["item-1", 101],
    ["item-2", 102],
  ]);
});

it("ignores a swipe joined by a second finger or finished by another touch", () => {
  const { editor, rows, swipe } = reorderEditor(["Tomato", "Onion"]);
  const touch = (pageX: number, identifier: number, touches: number) => ({
    nativeEvent: { pageX, pageY: 100, identifier, touches: Array.from({ length: touches }) },
  });
  const screen = editor();
  const rowElement = findAll(
    screen,
    (element) => typeof element.type === "function" && element.type.name === "IngredientRow",
  )[0];
  if (typeof rowElement?.type !== "function") throw new Error("Missing ingredient row");
  const Row = rowElement.type as (props: Props) => ReactNode;
  const name = () =>
    find(
      render([], () => Row(rowElement.props)),
      (element) => element.props.onTouchStart !== undefined,
    )?.props;
  const outer = find(screen, (element) => element.props.onTouchStartCapture !== undefined)?.props;

  // A second finger lands elsewhere in the editor during the swipe.
  const first = name();
  first?.onTouchStart?.(touch(200, 1, 1));
  outer?.onTouchStartCapture?.({ nativeEvent: { touches: [{}, {}] } });
  first?.onTouchEnd?.(touch(100, 1, 0));
  // The swipe starts with two fingers.
  const second = name();
  second?.onTouchStart?.(touch(200, 1, 2));
  second?.onTouchEnd?.(touch(100, 1, 0));
  // A different touch ends than the one that started.
  const third = name();
  third?.onTouchStart?.(touch(200, 1, 1));
  third?.onTouchEnd?.(touch(100, 2, 0));
  expect(rows(editor()).map((row) => row.deleteRevealed)).toEqual([false, false]);

  swipe(0, -100);
  expect(rows(editor()).map((row) => row.deleteRevealed)).toEqual([true, false]);
});

it("claims a sideways move from the scroll view but leaves vertical scrolling alone", () => {
  const { row } = reorderEditor(["Tomato", "Onion"]);
  const name = find(row(0), (element) => element.props.onTouchStart !== undefined)?.props;
  const at = (pageX: number, pageY: number, touches = 1) => ({
    nativeEvent: { pageX, pageY, identifier: 1, touches: Array.from({ length: touches }) },
  });
  name?.onTouchStart?.(at(200, 100));
  for (const claim of [name?.onMoveShouldSetResponder, name?.onMoveShouldSetResponderCapture]) {
    expect(claim?.(at(192, 104))).toBe(true);
    expect(claim?.(at(195, 100))).toBe(false);
    expect(claim?.(at(190, 108))).toBe(false);
    expect(claim?.(at(185, 104, 2))).toBe(false);
  }
  // Only a granted responder that returns true makes React Native block the native scroll view.
  expect(name?.onResponderGrant?.()).toBe(true);
});

it("scrolls Cancel and Delete into view when they open below the visible area", () => {
  const { editor, rows, swipe } = reorderEditor(["Tomato", "Onion"]);
  swipe(1, -100);
  const screen = editor();
  const scroll = find(screen, (element) => element.type === "ScrollView")?.props;
  const scrollTo = vi.fn();
  if (!scroll?.ref) throw new Error("Missing scroll view ref");
  scroll.ref.current = {
    scrollTo,
    measure: (done: (...values: number[]) => void) => done(0, 0, 0, 0, 0, 100),
  };
  scroll.onLayout?.({ nativeEvent: { layout: { y: 0, height: 500 } } });
  scroll.onScroll?.({ nativeEvent: { contentOffset: { y: 200 } } });
  const rowElement = findAll(
    screen,
    (element) => typeof element.type === "function" && element.type.name === "IngredientRow",
  )[1];
  if (typeof rowElement?.type !== "function") throw new Error("Missing ingredient row");
  expect(rows(screen)[1]?.deleteRevealed).toBe(true);
  const Row = rowElement.type as (props: Props) => ReactNode;
  const openActions = (pageY: number, height: number) => {
    const actions = find(
      render([], () => Row(rowElement.props)),
      (element) => element.props.ref !== undefined && element.props.onLayout !== undefined,
    )?.props;
    if (!actions?.ref) throw new Error("Missing delete actions");
    actions.ref.current = {
      measure: (done: (...values: number[]) => void) => done(0, 30, 300, height, 0, pageY),
    };
    actions.onLayout?.({ nativeEvent: { layout: { y: 30, height } } });
  };
  openActions(540, 50);
  expect(scrollTo).not.toHaveBeenCalled();
  openActions(600, 52);
  // 600 + 52 + 8 reaches 60 points past the 600 point bottom of the visible frame.
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 260, animated: true });
});
