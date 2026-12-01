import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, test, vi } from "vitest";
import { FoodDetail } from "../src/food-detail";
import { strings } from "../src/strings";
import { PrimaryButton } from "../src/ui";

const state = vi.hoisted(() => ({ values: [] as unknown[], next: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState(initial: unknown) {
    const index = state.next++;
    if (!(index in state.values)) state.values[index] = initial;
    return [
      state.values[index],
      (value: unknown) => {
        state.values[index] = value;
      },
    ];
  },
  useMemo: (callback: () => unknown) => callback(),
  useRef: (initial: unknown) => ({ current: initial }),
}));

vi.mock("expo", () => ({ isRunningInExpoGo: () => false }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Keyboard: { dismiss: vi.fn() },
  Linking: {},
  Platform: { OS: "android" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Switch: "Switch",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
}));

interface NodeProps {
  accessibilityRole?: string;
  children?: ReactNode;
  value?: string;
  title?: string;
  onChangeText?: (text: string) => void;
  onPress?: () => void;
}

function find(
  root: ReactNode,
  matches: (node: ReactElement<NodeProps>) => boolean,
): ReactElement<NodeProps> | undefined {
  for (const child of Children.toArray(root)) {
    if (!isValidElement<NodeProps>(child)) continue;
    if (matches(child)) return child;
    const nested = find(child.props.children, matches);
    if (nested) return nested;
  }
}

test("switches the typed food amount between grams, portions and milliliters without changing nutrition", () => {
  const onSave = vi.fn();
  function render() {
    state.next = 0;
    return FoodDetail({
      t: strings.de,
      locale: "de-DE",
      date: "02.12.",
      food: {
        id: { provider: "local", sourceId: "yogurt" },
        name: "Joghurt",
        release: "saved",
        preparation: "as-sold",
        nutrition: {
          basis: "per-100-g",
          portionSize: { amount: 150, unit: "g" },
          gramsPerMilliliter: 1.25,
          nutrients: {
            kcal: 100,
            proteinG: 5,
            availableCarbohydratesG: 9,
            fatG: 5,
            fiberG: null,
          },
        },
      },
      onBack: vi.fn(),
      onSave,
    });
  }

  const input = (screen: ReactNode) => find(screen, (node) => node.type === "TextInput")?.props;
  const save = (screen: ReactNode) => find(screen, (node) => node.type === PrimaryButton)?.props;
  input(render())?.onChangeText?.("75");

  for (const [label, expected] of [
    ["Portion", "0,5"],
    ["ml", "60"],
    ["g", "75"],
    ["ml", "60"],
  ]) {
    find(
      render(),
      ({ props }) =>
        props.accessibilityRole === "radio" &&
        !!find(props.children, (node) => node.props.children === label),
    )?.props.onPress?.();
    const screen = render();
    expect(input(screen)?.value).toBe(expected);
    expect(save(screen)?.title).toContain("75 kcal");
  }

  save(render())?.onPress?.();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ amount: 60, unit: "ml" }, false);
});
