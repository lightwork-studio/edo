import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BarcodeEntry } from "../src/barcode-entry";
import { BarcodeScreen } from "../src/barcode-screen";
import { strings } from "../src/strings";

const state = vi.hoisted(() => ({ values: [] as unknown[], next: 0 }));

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
  useEffect: () => {},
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

vi.mock("expo/fetch", () => ({ fetch: vi.fn() }));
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

it.each(["Today", "Add Food"])(
  "offers name search from %s while the barcode cache is still opening",
  (entryPoint) => {
    const onSearch = vi.fn();
    const onBack = vi.fn();
    const entryProps: Parameters<typeof BarcodeEntry>[0] = {
      t: strings.en,
      locale: "en-GB",
      date: "",
      today: "2026-12-01",
      diary: {} as Parameters<typeof BarcodeEntry>[0]["diary"],
      cache: undefined,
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

    state.values.length = 0;
    state.next = 0;
    const notice = find(BarcodeScreen(pending), (element) => element.type === "Notice");
    expect(notice?.props.action?.label).toBe(strings.en.search);
    notice?.props.action?.onPress();
    expect(entryPoint === "Today" ? onSearch : onBack).toHaveBeenCalledOnce();
    expect(entryPoint === "Today" ? onBack : onSearch).not.toHaveBeenCalled();
  },
);
