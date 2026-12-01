import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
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

vi.mock("../src/ui", () => ({ colors: {}, DetailHeader: "DetailHeader", styles: {} }));

type Props = {
  children?: ReactNode;
  onChangeText?: (text: string) => void;
  onPress?: () => void;
  onSubmitEditing?: () => void;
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

function render(onSubmit: Parameters<typeof BarcodeScreen>[0]["onSubmit"]) {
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

it("treats editing a restored scan as manual entry, even when the digits are re-entered", () => {
  const onSubmit = vi.fn();
  const input = (screen: ReactNode) => find(screen, (element) => element.type === "TextInput");
  input(render(onSubmit))?.props.onChangeText?.("");
  input(render(onSubmit))?.props.onChangeText?.("01234558");
  input(render(onSubmit))?.props.onSubmitEditing?.();
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("01234558", "manual");
});
