import { createDiaryItem, type Food } from "@edo/core";
import { isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { FavoriteFoodList } from "../src/favorite-food-list";
import { strings } from "../src/strings";

const hooks = vi.hoisted(() => ({
  values: [] as unknown[],
  next: 0,
  effect: undefined as (() => void) | undefined,
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState(initial: unknown) {
    const index = hooks.next++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [
      hooks.values[index],
      (value: unknown) => {
        hooks.values[index] = value;
      },
    ];
  },
  useEffect: (effect: () => void) => {
    hooks.effect = effect;
  },
}));

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("../src/ui", () => ({ Notice: "Notice", nutrientValue: String, styles: {} }));

type Props = Parameters<typeof FavoriteFoodList>[0];
type ScreenProps = {
  children?: ReactNode;
  text?: string;
  action?: { onPress: () => void };
  accessibilityHint?: string;
  onPress?: () => void;
};
const favoriteId = { provider: "open-food-facts", sourceId: "test-oats" } as const;
const today = "2026-12-01";

function findProps(
  node: ReactNode,
  matches: (props: ScreenProps) => boolean,
): ScreenProps | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const props = findProps(child, matches);
      if (props) return props;
    }
    return undefined;
  }
  if (!isValidElement<ScreenProps>(node)) return undefined;
  return matches(node.props) ? node.props : findProps(node.props.children, matches);
}

function findNotice(node: ReactNode, text: string) {
  return findProps(node, (props) => props.text === text);
}

function favoriteProps(overrides: Partial<Props> = {}): Props {
  return {
    t: strings.en,
    locale: "en-GB",
    ids: [favoriteId],
    localFoods: [],
    recipeFoods: [],
    catalog: null,
    cache: null,
    diary: { listMeals: () => [] },
    today,
    language: "en",
    match: (name) => name.includes("oats"),
    onPick: vi.fn(),
    onRemove: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

function render(props: Props) {
  hooks.next = 0;
  return FavoriteFoodList(props);
}

async function renderFavorite(
  cache: Props["cache"],
  onRetry: Props["onRetry"],
  diary?: Props["diary"],
  sources?: Pick<Props, "ids" | "localFoods">,
) {
  const props = favoriteProps({ cache, onRetry, ...sources });
  if (diary) props.diary = diary;
  render(props);
  hooks.effect?.();
  await Promise.resolve();
  return render(props);
}

beforeEach(() => {
  hooks.values = [];
  hooks.next = 0;
  hooks.effect = undefined;
});

it("offers recovery without claiming no Favorites match when the packaged cache failed", async () => {
  const onRetry = vi.fn();
  const screen = await renderFavorite("error", onRetry);
  const readError = findNotice(screen, strings.en.favoriteReadError("test-oats"));

  expect(readError?.action).toBeDefined();
  readError?.action?.onPress();
  expect(onRetry).toHaveBeenCalledExactlyOnceWith("open-food-facts");
  expect(findNotice(screen, strings.en.libraryNoMatches)).toBeUndefined();
});

it.each(["none", "matching favorite", "retry notice"] as const)(
  "keeps a different packaged title pending with %s in the filtered list",
  async (sibling) => {
    const saved = {
      id: favoriteId,
      name: "Breakfast porridge",
      release: "saved",
      preparation: "as-sold",
      nutrition: {
        basis: "per-100-g",
        nutrients: {
          kcal: 100,
          proteinG: null,
          availableCarbohydratesG: null,
          fatG: null,
          fiberG: null,
        },
      },
    } satisfies Food;
    const item = createDiaryItem("item", saved, { amount: 100, unit: "g" });
    const custom = {
      ...saved,
      id: { provider: "local", sourceId: "custom" },
      name: "Rolled oats",
    } satisfies Food;
    const onRetry = vi.fn();
    const screen = await renderFavorite(
      null,
      onRetry,
      {
        listMeals: (day) =>
          day === today ? [{ id: "meal", localDay: day, occurredAt: 0, items: [item] }] : [],
      },
      {
        ids: sibling === "none" ? [favoriteId] : [favoriteId, custom.id],
        localFoods: sibling === "retry notice" ? null : [custom],
      },
    );

    if (sibling === "matching favorite") {
      expect(findProps(screen, (props) => props.children === custom.name)).toBeDefined();
    }
    if (sibling === "retry notice") {
      const action = findNotice(screen, strings.en.favoriteReadError(custom.id.sourceId))?.action;
      expect(action).toBeDefined();
      action?.onPress();
      expect(onRetry).toHaveBeenCalledExactlyOnceWith("local");
    }
    expect(findNotice(screen, strings.en.libraryNoMatches)).toBeUndefined();
    expect(findNotice(screen, strings.en.loading)).toBeDefined();
  },
);

it("reports no matching Favorites after the packaged cache opens and returns no product", async () => {
  const cache = {
    findByIds: vi.fn(() => []),
    lookupBarcode: vi.fn(),
    prune: vi.fn(),
    save: vi.fn(),
    saveBarcodeCandidates: vi.fn(),
    search: vi.fn(),
  };
  const screen = await renderFavorite(cache, vi.fn());

  expect(cache.findByIds).toHaveBeenCalledWith(["test-oats"], expect.any(Number));
  expect(findNotice(screen, strings.en.favoriteReadError("test-oats"))).toBeUndefined();
  expect(findNotice(screen, strings.en.libraryNoMatches)).toBeDefined();
});

it.each(["ready", "failed", "empty"] as const)(
  "keeps available Favorites usable and reports the %s BLS outcome",
  async (outcome) => {
    const product = {
      id: favoriteId,
      name: "Packaged oats",
      alternateName: "Haferflocken im Paket",
      barcode: "4008400402222",
      release: "saved",
      preparation: "as-sold",
      nutrition: {
        basis: "per-100-g",
        nutrients: {
          kcal: 100,
          proteinG: null,
          availableCarbohydratesG: null,
          fatG: null,
          fiberG: null,
        },
      },
    } as const;
    const bls = {
      source_id: "oats",
      name: "Haferflocken",
      alternate_name: "BLS oats",
      release: "4.0-2025",
      preparation: "as-sold",
      nutrition_basis: "per-100-g",
      kcal: 380,
      protein_g: null,
      available_carbohydrates_g: null,
      fat_g: null,
      fiber_g: null,
    };
    let finish!: (rows: (typeof bls)[]) => void;
    let fail!: (error: Error) => void;
    const query = new Promise<(typeof bls)[]>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const findByIds = vi.fn(() => [{ product, checkedAt: 0 }]);
    const onPick = vi.fn();
    const onRetry = vi.fn();
    const props = favoriteProps({
      catalog: { getAllAsync: <T,>() => query as Promise<T[]> },
      cache: {
        findByIds,
        lookupBarcode: vi.fn(),
        prune: vi.fn(),
        save: vi.fn(),
        saveBarcodeCandidates: vi.fn(),
        search: vi.fn(),
      },
      ids: [{ provider: "bls", sourceId: bls.source_id }, favoriteId],
      ...(outcome === "empty" && { match: (name: string) => name.startsWith("BLS") }),
      onPick,
      onRetry,
    });
    render(props);
    hooks.effect?.();
    await Promise.resolve();

    const pending = render(props);
    expect(findNotice(pending, strings.en.loading)).toBeDefined();
    expect(findNotice(pending, strings.en.libraryNoMatches)).toBeUndefined();
    if (outcome !== "empty") {
      expect(findProps(pending, (props) => props.children === product.name)).toBeDefined();
      const select = findProps(pending, (props) => props.accessibilityHint === strings.en.addFood);
      select?.onPress?.();
      expect(onPick).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: favoriteId }));
    }

    if (outcome === "failed") fail(new Error("BLS read failed"));
    else finish(outcome === "ready" ? [bls] : []);
    await vi.waitFor(() => expect(findNotice(render(props), strings.en.loading)).toBeUndefined());
    const settled = render(props);
    expect(findByIds).toHaveBeenCalledTimes(1);
    if (outcome === "empty") {
      expect(findNotice(settled, strings.en.libraryNoMatches)).toBeDefined();
      expect(findNotice(settled, strings.en.favoriteReadError(bls.source_id))).toBeUndefined();
      return;
    }
    expect(findProps(settled, (props) => props.children === product.name)).toBeDefined();
    if (outcome === "ready") {
      expect(findProps(settled, (props) => props.children === bls.alternate_name)).toBeDefined();
    } else {
      const retry = findNotice(settled, strings.en.favoriteReadError(bls.source_id))?.action;
      retry?.onPress();
      expect(onRetry).toHaveBeenCalledExactlyOnceWith("bls");
    }
  },
);
