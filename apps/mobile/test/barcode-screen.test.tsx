import type { PackagedFood } from "@edo/core";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BarcodeEntry } from "../src/barcode-entry";
import { BarcodeScreen } from "../src/barcode-screen";
import { strings } from "../src/strings";

const state = vi.hoisted(() => ({
  values: [] as unknown[],
  next: 0,
  effect: undefined as (() => undefined | (() => void)) | undefined,
  request: vi.fn<typeof fetch>(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState(initial: unknown) {
    const index = state.next++;
    if (!(index in state.values)) state.values[index] = initial;
    return [
      state.values[index],
      (update: unknown) => {
        state.values[index] = typeof update === "function" ? update(state.values[index]) : update;
      },
    ];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (effect: () => undefined | (() => void)) => {
    state.effect = effect;
  },
  useEffectEvent: (callback: unknown) => callback,
  useLayoutEffect: () => {},
}));

vi.mock("react-native", () => ({
  AppState: { currentState: "active" },
  Keyboard: { dismiss: vi.fn() },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (rules: unknown) => rules },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));

vi.mock("expo/fetch", () => ({ fetch: state.request }));
vi.mock("../src/catalog-origin", () => ({ packagedCatalogOrigin: "https://catalog.example" }));
vi.mock("../src/ui", () => ({
  colors: {},
  DetailHeader: "DetailHeader",
  Notice: "Notice",
  styles: {},
}));

type Props = {
  action?: { label: string; onPress: () => void };
  children?: ReactNode;
  onChangeText?: (text: string) => void;
  onPress?: () => void;
  onSubmitEditing?: () => void;
  text?: string;
};

function find(
  node: ReactNode,
  predicate: (element: ReactElement<Props>) => boolean,
): ReactElement<Props> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, predicate);
      if (match) return match;
    }
  }
  if (!isValidElement<Props>(node)) return undefined;
  return predicate(node) ? node : find(node.props.children, predicate);
}

function render(
  onSubmit: Parameters<typeof BarcodeScreen>[0]["onSubmit"],
  overrides: Partial<Parameters<typeof BarcodeScreen>[0]> = {},
) {
  state.next = 0;
  return BarcodeScreen({
    t: strings.en,
    locale: "en-GB",
    date: "",
    code: "01234558",
    source: "camera",
    result: null,
    pending: false,
    onSubmit,
    onPick: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  });
}

beforeEach(() => {
  state.values.length = 0;
  state.effect = undefined;
  state.request.mockReset();
});

it.each(["button", "keyboard"] as const)(
  "retries a restored scan with its camera format through the %s",
  (control) => {
    const onSubmit = vi.fn();
    const screen = render(onSubmit);
    if (control === "button") {
      const button = find(screen, (element) => {
        const label = element.props.children;
        return (
          element.type === "Pressable" &&
          isValidElement<Props>(label) &&
          label.props.children === strings.en.lookUpBarcode
        );
      });
      button?.props.onPress?.();
    } else {
      find(screen, (element) => element.type === "TextInput")?.props.onSubmitEditing?.();
    }
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("01234558", "camera");
  },
);

it.each([
  { status: "not-found", cacheFailed: true, retry: true },
  { status: "not-found", cacheFailed: false, retry: false },
  { status: "invalid", cacheFailed: true, retry: false },
] as const)(
  "offers cache retry ($retry) after $status with cache failure $cacheFailed",
  ({ status, cacheFailed, retry }) => {
    const onCacheRetry = vi.fn();
    const screen = render(vi.fn(), {
      result: { status },
      onCacheRetry: cacheFailed ? onCacheRetry : undefined,
    });
    const action = find(
      screen,
      (element) =>
        element.type === "Notice" && element.props.text === strings.en.favoriteCacheUnavailable,
    )?.props.action;

    if (retry) {
      expect(action?.label).toBe(strings.en.retry);
      action?.onPress();
      expect(onCacheRetry).toHaveBeenCalledOnce();
    } else {
      expect(action).toBeUndefined();
    }
  },
);

it("treats editing a restored scan as manual entry, even when the digits are re-entered", () => {
  const onSubmit = vi.fn();
  const input = (screen: ReactNode) => find(screen, (element) => element.type === "TextInput");
  input(render(onSubmit))?.props.onChangeText?.("");
  input(render(onSubmit))?.props.onChangeText?.("01234558");
  input(render(onSubmit))?.props.onSubmitEditing?.();
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("01234558", "manual");
});

it.each([
  { entryPoint: "Today", cacheOpening: true },
  { entryPoint: "Add Food", cacheOpening: true },
  { entryPoint: "Today", cacheOpening: false },
  { entryPoint: "Add Food", cacheOpening: false },
] as const)(
  "offers name search from $entryPoint while pending with cache opening $cacheOpening",
  ({ entryPoint, cacheOpening }) => {
    let cleanup: (() => void) | undefined;
    const leave = () => cleanup?.();
    const onSearch = vi.fn(leave);
    const onBack = vi.fn(leave);
    state.request.mockImplementationOnce(() => new Promise<Response>(() => {}));
    const entryProps: Parameters<typeof BarcodeEntry>[0] = {
      t: strings.en,
      locale: "en-GB",
      date: "",
      today: "2026-12-01",
      diary: { listFavorites: () => [], listCapturedPackagedFoodIds: () => [] },
      cache: cacheOpening
        ? undefined
        : {
            lookupBarcode: vi.fn(() => []),
            findByIds: vi.fn(),
            prune: vi.fn(),
            save: vi.fn(),
            saveBarcodeCandidates: vi.fn(),
            search: vi.fn(),
          },
      initial: { code: "", result: null },
      onPick: vi.fn(),
      onBack,
      onSearch: entryPoint === "Today" ? onSearch : undefined,
    };
    const entry = () => {
      state.next = 0;
      return BarcodeEntry(entryProps).props as Parameters<typeof BarcodeScreen>[0];
    };
    entry().onSubmit("01234558", "camera");
    const pending = entry();
    expect(pending.pending).toBe(true);
    cleanup = state.effect?.();

    try {
      expect(state.request).toHaveBeenCalledTimes(cacheOpening ? 0 : 1);
      const signal = state.request.mock.calls[0]?.[1]?.signal;
      if (!cacheOpening) expect(signal?.aborted).toBe(false);

      state.values.length = 0;
      state.next = 0;
      const notice = find(
        BarcodeScreen(pending),
        (element) => element.props.text === strings.en.lookingUpBarcode,
      );
      expect(notice?.props.action?.label).toBe(strings.en.search);
      notice?.props.action?.onPress();
      expect(entryPoint === "Today" ? onSearch : onBack).toHaveBeenCalledOnce();
      expect(entryPoint === "Today" ? onBack : onSearch).not.toHaveBeenCalled();
      if (!cacheOpening) expect(signal?.aborted).toBe(true);
    } finally {
      cleanup?.();
    }
  },
);

const packaged = {
  id: { provider: "open-food-facts", sourceId: "test-juice" },
  name: "Synthetic juice",
  barcode: "034000470693",
  alternateName: null,
  release: "fixture",
  preparation: "as-sold",
  nutrition: null,
} satisfies PackagedFood;

it.each([
  { httpStatus: 404, resultStatus: "not-found", afterReopen: "hit" },
  { httpStatus: 503, resultStatus: "unavailable", afterReopen: "hit" },
  { httpStatus: 200, resultStatus: "found", afterReopen: "unused" },
  { httpStatus: 429, resultStatus: "rate-limited", afterReopen: "hit" },
  { httpStatus: 429, resultStatus: "rate-limited", afterReopen: "miss" },
] as const)(
  "handles a cache failure with catalog HTTP $httpStatus and a reopened cache $afterReopen",
  async ({ httpStatus, resultStatus, afterReopen }) => {
    const upcE = httpStatus === 429 && afterReopen === "hit";
    const code = upcE ? "01234558" : packaged.barcode;
    const source = upcE ? "camera-upc-e" : "camera";
    const cacheKey = upcE ? "012345000058" : code;
    const cachedProduct = { ...packaged, barcode: cacheKey };
    const response =
      httpStatus === 200 ? { status: "found", products: [packaged] } : { status: resultStatus };
    state.request.mockResolvedValueOnce(Response.json(response, { status: httpStatus }));
    const broken = {
      lookupBarcode() {
        throw new Error("Unreadable synthetic cache");
      },
      findByIds: vi.fn(),
      prune: vi.fn(),
      save: vi.fn(),
      saveBarcodeCandidates: vi.fn(),
      search: vi.fn(),
    };
    const recovered = {
      ...broken,
      lookupBarcode: vi.fn((queried: string, checkedAt: number) =>
        queried === cacheKey && afterReopen === "hit"
          ? [{ product: cachedProduct, checkedAt: httpStatus === 429 ? 0 : checkedAt }]
          : [],
      ),
    };
    type EntryProps = Parameters<typeof BarcodeEntry>[0];
    let cache: EntryProps["cache"] = upcE ? null : broken;
    const onCacheRetry = vi.fn(() => {
      cache = undefined;
    });
    const entryProps: Omit<EntryProps, "cache"> = {
      t: strings.en,
      locale: "en-GB",
      date: "",
      today: "2026-12-01",
      diary: {
        listFavorites: () => [],
        listCapturedPackagedFoodIds: () => [],
      },
      initial: { code: "", result: null },
      reopenCache: onCacheRetry,
      onPick: vi.fn(),
      onBack: vi.fn(),
    };
    const entry = () => {
      state.next = 0;
      return BarcodeEntry({ ...entryProps, cache }).props as Parameters<typeof BarcodeScreen>[0];
    };
    entry().onSubmit(code, source);
    entry();
    state.effect?.();
    await vi.waitFor(() => expect(entry().result?.status).toBe(resultStatus));

    const settled = entry();
    const entryState = state.values;
    state.values = [];
    const notice = find(
      render(settled.onSubmit, settled),
      (element) => element.props.text === strings.en.favoriteCacheUnavailable,
    );
    state.values = entryState;
    expect(Boolean(notice?.props.action)).toBe(afterReopen !== "unused");
    if (afterReopen !== "unused") {
      notice?.props.action?.onPress();
      expect(onCacheRetry).toHaveBeenCalledOnce();
      expect(entry()).toMatchObject({ pending: true, source, code });
      cache = recovered;
      entry();
      state.effect?.();
      await vi.waitFor(() =>
        expect(entry().result).toEqual(
          afterReopen === "hit"
            ? { status: "found", products: [cachedProduct], cached: true }
            : { status: "rate-limited" },
        ),
      );
      expect(recovered.lookupBarcode).toHaveBeenCalledExactlyOnceWith(cacheKey, expect.any(Number));
      expect(entry().onCacheRetry).toBeUndefined();
    }
    expect(state.request).toHaveBeenCalledOnce();
  },
);
