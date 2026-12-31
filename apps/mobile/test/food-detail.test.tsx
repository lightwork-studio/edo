import { createDiaryItem, type DiaryItem, type Food } from "@edo/core";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { FoodDetail } from "../src/food-detail";
import { strings } from "../src/strings";
import { PrimaryButton } from "../src/ui";

const state = vi.hoisted(() => ({
  values: [] as unknown[],
  next: 0,
  refs: [] as { current: unknown }[],
  nextRef: 0,
}));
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
  useRef(initial: unknown) {
    const index = state.nextRef++;
    state.refs[index] ??= { current: initial };
    return state.refs[index];
  },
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
  accessibilityState?: { selected?: boolean };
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

const yogurt: Food = {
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
};

function renderFoodDetail(
  food: Food,
  onSave: Parameters<typeof FoodDetail>[0]["onSave"],
  originalItem?: DiaryItem,
) {
  return () => {
    state.next = 0;
    state.nextRef = 0;
    return FoodDetail({
      t: strings.de,
      locale: "de-DE",
      date: "02.12.",
      food,
      originalItem,
      onBack: vi.fn(),
      onSave,
    });
  };
}

const input = (screen: ReactNode) => find(screen, (node) => node.type === "TextInput")?.props;
const save = (screen: ReactNode) => find(screen, (node) => node.type === PrimaryButton)?.props;

function pressUnit(screen: ReactNode, label: string) {
  const radio = find(
    screen,
    ({ props }) =>
      props.accessibilityRole === "radio" &&
      !!find(props.children, (node) => node.props.children === label),
  );
  if (!radio?.props.onPress) throw new Error(`Missing unit control: ${label}`);
  radio.props.onPress();
}

beforeEach(() => {
  state.values = [];
  state.refs = [];
});

test("switches the typed food amount between grams, portions and milliliters without changing nutrition", () => {
  const onSave = vi.fn();
  const render = renderFoodDetail(yogurt, onSave);
  input(render())?.onChangeText?.("75");

  for (const [label, expected] of [
    ["Portion", "0,5"],
    ["ml", "60"],
    ["g", "75"],
    ["ml", "60"],
  ] as const) {
    pressUnit(render(), label);
    const screen = render();
    expect(input(screen)?.value).toBe(expected);
    expect(save(screen)?.title).toContain("75 kcal");
  }

  input(render())?.onChangeText?.("80");
  pressUnit(render(), "g");
  expect(input(render())?.value).toBe("100");
  pressUnit(render(), "ml");
  save(render())?.onPress?.();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ amount: 80, unit: "ml" }, false);
});

test("switching units and back keeps a legacy portion and its captured energy exact", () => {
  const onSave = vi.fn();
  const food: Food = {
    ...yogurt,
    nutrition: { ...yogurt.nutrition, portionSize: { amount: 100, unit: "g" } },
  };
  const item = createDiaryItem("saved-item", food, { amount: 7, unit: "g" });
  const captured = { ...item, nutrients: { ...item.nutrients, kcal: 19 } };
  const render = renderFoodDetail(food, onSave, captured);

  pressUnit(render(), "Portion");
  expect(input(render())?.value).toBe("0,07");
  pressUnit(render(), "g");
  const roundTrip = render();
  expect(input(roundTrip)?.value).toBe("7");
  expect(save(roundTrip)?.title).toContain("19 kcal");
  save(roundTrip)?.onPress?.();
  expect(onSave).toHaveBeenCalledExactlyOnceWith(item.portion, false);
});

test("keeps an unconvertible legacy measurement available without inventing a replacement", () => {
  const onSave = vi.fn();
  const { gramsPerMilliliter: _density, ...nutrition } = yogurt.nutrition;
  const food = { ...yogurt, nutrition };
  const item: DiaryItem = {
    ...createDiaryItem("saved-item", food, { amount: 80, unit: "g" }),
    portion: { amount: 80, unit: "ml" },
  };
  const render = renderFoodDetail(food, onSave, item);

  pressUnit(render(), "g");
  expect(input(render())?.value).toBe("");
  pressUnit(render(), "Portion");
  expect(input(render())?.value).toBe("");
  save(render())?.onPress?.();
  expect(onSave).not.toHaveBeenCalled();

  pressUnit(render(), "ml");
  expect(input(render())?.value).toBe("80");
  save(render())?.onPress?.();
  expect(onSave).toHaveBeenCalledExactlyOnceWith(item.portion, false);
});

test("keeps the three-quarter shortcut selected after converting a 37.2 g serving", () => {
  const onSave = vi.fn();
  const render = renderFoodDetail(
    { ...yogurt, nutrition: { ...yogurt.nutrition, portionSize: { amount: 37.2, unit: "g" } } },
    onSave,
  );
  const shortcut = (screen: ReactNode) =>
    find(
      screen,
      ({ props }) =>
        props.accessibilityRole === "button" &&
        !!find(props.children, (node) => node.props.children === "¾ Portion"),
    )?.props;

  pressUnit(render(), "Portion");
  shortcut(render())?.onPress?.();
  pressUnit(render(), "g");
  expect(input(render())?.value).toBe("27,9");
  expect(shortcut(render())?.accessibilityState?.selected).toBe(true);

  // Enter the displayed grams as the new source to exercise the reverse conversion.
  input(render())?.onChangeText?.("27,9");
  pressUnit(render(), "Portion");
  expect(input(render())?.value).toBe("0,75");
  expect(shortcut(render())?.accessibilityState?.selected).toBe(true);
  pressUnit(render(), "g");
  save(render())?.onPress?.();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ amount: 27.9, unit: "g" }, false);
});

test.each([
  [1.1, "110", "121"],
  [1, "0,00012345678901234567", "0,00012345678901234567"],
  [1, "9007199254740991", "9007199254740991"],
  [1, "99,99999999999999", "99,99999999999999"],
  [2, "49,99999999999999", "99,99999999999999"],
  [0.9999999999999999, "100", "99,99999999999999"],
] as const)(
  "converts at density %s without unnecessary rounding for %s ml",
  (density, original, grams) => {
    const onSave = vi.fn();
    const render = renderFoodDetail(
      { ...yogurt, nutrition: { ...yogurt.nutrition, gramsPerMilliliter: density } },
      onSave,
    );
    pressUnit(render(), "ml");
    input(render())?.onChangeText?.(original);
    pressUnit(render(), "g");
    expect(input(render())?.value).toBe(grams);
    pressUnit(render(), "ml");
    expect(input(render())?.value).toBe(original);
    pressUnit(render(), "g");
    save(render())?.onPress?.();
    expect(onSave).toHaveBeenCalledExactlyOnceWith(
      { amount: Number(grams.replace(",", ".")), unit: "g" },
      false,
    );
  },
);

test("keeps a serving conversion just below 100 g when saving", () => {
  const onSave = vi.fn();
  const render = renderFoodDetail(
    {
      ...yogurt,
      nutrition: { ...yogurt.nutrition, portionSize: { amount: 100.000001, unit: "g" } },
    },
    onSave,
  );
  pressUnit(render(), "Portion");
  input(render())?.onChangeText?.("0,99999999");
  pressUnit(render(), "g");
  expect(input(render())?.value).toBe("99,99999999999999");
  save(render())?.onPress?.();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ amount: 99.99999999999999, unit: "g" }, false);
});
