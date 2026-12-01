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
type NoticeProps = { text: string; action?: { onPress: () => void } };
const favoriteId = { provider: "open-food-facts", sourceId: "test-oats" } as const;
const today = "2026-12-01";

function findNotice(node: ReactNode, text: string): NoticeProps | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const notice = findNotice(child, text);
      if (notice) return notice;
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode } & NoticeProps>(node)) return undefined;
  if (node.type === "Notice" && node.props.text === text) return node.props;
  return findNotice(node.props.children, text);
}

async function renderFavorite(
  cache: Props["cache"],
  onRetry: Props["onRetry"],
  diary: Props["diary"] = { listMeals: () => [] },
) {
  const props: Props = {
    t: strings.en,
    locale: "en-GB",
    ids: [favoriteId],
    localFoods: [],
    recipeFoods: [],
    catalog: null,
    cache,
    diary,
    today,
    language: "en",
    match: (name) => name.includes("oats"),
    onPick: vi.fn(),
    onRemove: vi.fn(),
    onRetry,
  };
  FavoriteFoodList(props);
  hooks.effect?.();
  await Promise.resolve();
  hooks.next = 0;
  return FavoriteFoodList(props);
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

it("keeps the filtered result pending while the cache could supply a different saved title", async () => {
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
  const screen = await renderFavorite(null, vi.fn(), {
    listMeals: (day) =>
      day === today ? [{ id: "meal", localDay: day, occurredAt: 0, items: [item] }] : [],
  });

  expect(findNotice(screen, strings.en.libraryNoMatches)).toBeUndefined();
  expect(findNotice(screen, strings.en.loading)).toBeDefined();
});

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
