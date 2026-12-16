import {
  amountInUnit,
  type DailyNutritionTarget,
  type DiaryItem,
  type Food,
  type Nutrients,
  nutritionForPortion,
  type Portion,
  roundNutritionForDisplay,
} from "@edo/core";
import { useMemo, useRef, useState } from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SourceLink } from "./catalog-source-link";
import {
  defaultFoodPortion,
  foodDetailActionLabel,
  nutritionSum,
  nutritionTargetProgress,
  readAmount,
} from "./diary-view";
import { describeFiber, fiberIntake, fiberProgress } from "./fiber";
import { targetAmountStatus, targetOverflow } from "./food-detail-impact";
import { foodPortionShortcuts } from "./food-portion-shortcuts";
import type { Strings } from "./strings";
import {
  colors,
  displayAmount,
  displayNumber,
  fontFace,
  IconButton,
  macros,
  Notice,
  nutrientValue,
  PrimaryButton,
  Ring,
  styles,
  TargetRing,
} from "./ui";
import { usdaReleaseInfo } from "./usda-fallback";

const reference = {
  "per-100-g": "per100g",
  "per-100-ml": "per100ml",
  "per-portion": "perPortion",
} as const;

function previewNutrition(
  food: Food,
  amount: number | null,
  unit: Portion["unit"],
): Nutrients | null {
  if (amount === null) return null;
  try {
    return nutritionForPortion(food.nutrition, { amount, unit });
  } catch {
    return null;
  }
}

// Canonical decimal product for comparing the quantities on either side of a unit conversion.
function decimalProduct(factors: readonly number[]): string {
  let coefficient = 1n;
  let exponent = 0;
  for (const factor of factors) {
    const [digits, power] = factor.toExponential().split("e");
    if (digits === undefined) throw new RangeError("Invalid decimal factor");
    coefficient *= BigInt(digits.replace(".", ""));
    exponent += Number(power) - (digits.includes(".") ? digits.length - 2 : 0);
  }
  const digits = coefficient.toString();
  const significant = digits.replace(/0+$/, "");
  return `${significant}e${exponent + digits.length - significant.length}`;
}

function convertedPortionAmount(food: Food, from: Portion, unit: Portion["unit"]): number | null {
  if (from.unit === unit) return from.amount;
  const { portionSize, gramsPerMilliliter } = food.nutrition;
  const source = from.unit === "portion" ? portionSize : from;
  const target = unit === "portion" ? portionSize : { amount: 1, unit };
  if (!source || !target) return null;
  try {
    const servings = from.unit === "portion" ? from.amount : 1;
    const amount =
      (amountInUnit(source, target.unit, gramsPerMilliliter) / target.amount) * servings;
    if (!(amount > 0 && amount <= Number.MAX_SAFE_INTEGER)) return null;

    const shorter = Number(amount.toPrecision(15));
    if (shorter === amount) return amount;

    // Accept the shorter display only if it represents the exact decimal conversion.
    const sourceFactors = [source.amount, servings];
    const targetFactors = [shorter, target.amount];
    if (source.unit !== target.unit && gramsPerMilliliter !== undefined) {
      (target.unit === "g" ? sourceFactors : targetFactors).push(gramsPerMilliliter);
    }
    return decimalProduct(sourceFactors) === decimalProduct(targetFactors) ? shorter : amount;
  } catch {
    return null;
  }
}

export function FoodDetail({
  t,
  locale,
  date,
  food,
  day,
  fiberGoal = null,
  originalItem,
  favorite,
  repeatBarcode,
  onBack,
  onSave,
}: {
  t: Strings;
  locale: string;
  date: string;
  food: Food;
  day?: { items: readonly Nutrients[]; index: number; target: DailyNutritionTarget };
  fiberGoal?: number | null;
  originalItem?: DiaryItem;
  favorite?: { selected: boolean; toggle: () => void } | { retry: () => void };
  repeatBarcode?: boolean;
  onBack: () => void;
  onSave: (portion: Portion, scanNext: boolean) => void;
}) {
  const { unit: initialUnit, amount: initial } = originalItem?.portion ?? defaultFoodPortion(food);
  const [unit, setUnit] = useState<Portion["unit"]>(initialUnit);
  const unitLabel = unit === "portion" ? t.portion : unit;
  const initialText = displayAmount(initial, locale);
  const [value, setValue] = useState(initialText);
  const [scanNext, setScanNext] = useState(repeatBarcode ?? false);
  const [error, setError] = useState<"invalid" | "save" | null>(null);
  const [favoriteError, setFavoriteError] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const largeText = fontScale > 1.2;
  const compact = width < 350 || largeText;
  const star = favorite && "toggle" in favorite ? favorite : undefined;
  const submitted = useRef(false);
  const conversionSource = useRef<Portion | null>(null);
  const amount = unit === initialUnit && value === initialText ? initial : readAmount(value);
  const proposed =
    originalItem && unit === initialUnit && amount === originalItem.portion.amount
      ? originalItem.nutrients
      : previewNutrition(food, amount, unit);
  const preview = proposed && roundNutritionForDisplay(proposed);
  const before = day && nutritionSum(day.items);
  const beforeDisplay = before && roundNutritionForDisplay(before);
  const daily =
    proposed && day && before
      ? nutritionSum([...day.items.slice(0, day.index), proposed, ...day.items.slice(day.index)])
      : null;
  const dailyDisplay = daily && roundNutritionForDisplay(daily);
  const goals = day && roundNutritionForDisplay({ ...day.target, fiberG: null });
  const energyBalance =
    dailyDisplay?.kcal == null || goals?.kcal == null ? null : goals.kcal - dailyDisplay.kcal;
  const values = [{ label: "energy", nutrient: "kcal", color: colors.accent } as const, ...macros];
  const fiberBefore = day ? fiberIntake(day.items) : null;
  const fiberAfter =
    proposed && day && fiberBefore
      ? fiberIntake([...day.items.slice(0, day.index), proposed, ...day.items.slice(day.index)])
      : null;
  const ringValues =
    fiberGoal === null
      ? values
      : [...values, { label: "fibre", nutrient: "fiberG", color: colors.fibre } as const];
  const base = roundNutritionForDisplay(food.nutrition.nutrients);
  const source = {
    bls: t.bls,
    "open-food-facts": t.openFoodFactsCredit,
    local: t.myFoods,
    usda: t.usdaFallback,
  }[food.id.provider];
  const usdaRelease = food.id.provider === "usda" ? usdaReleaseInfo(food.release) : undefined;
  const noPackagedNutrition =
    food.id.provider === "open-food-facts" &&
    Object.values(food.nutrition.nutrients).every((value) => value === null);
  const units = (["g", "ml", "portion"] as const).filter(
    (candidate) => candidate === initialUnit || previewNutrition(food, 1, candidate) !== null,
  );
  const measured = food.nutrition.portionSize;
  const measuredAmount =
    measured &&
    new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 }).format(measured.amount);
  const sideBySide = width >= 390 && fontScale <= 1.1 && units.length === 2;
  const shortcuts = useMemo(
    () => foodPortionShortcuts(food.nutrition, unit, locale, t),
    [food.nutrition, unit, locale, t],
  );
  const portion = amount !== null && preview ? { amount, unit } : null;
  const submitLabel = foodDetailActionLabel(
    portion,
    preview?.kcal ?? null,
    Boolean(originalItem),
    locale,
    t,
  );

  function submit() {
    if (submitted.current) return;
    if (!portion) {
      setError("invalid");
      return;
    }
    submitted.current = true;
    try {
      onSave(portion, scanNext);
      Keyboard.dismiss();
    } catch {
      submitted.current = false;
      setError("save");
    }
  }

  function change(next: string) {
    conversionSource.current = null;
    setValue(next);
    setError(null);
  }

  return (
    <>
      <View style={[styles.header, local.header]}>
        <IconButton label={t.back} glyph="‹" onPress={onBack} />
        <View style={local.headerTitle}>
          <Text accessibilityRole="header" style={[styles.title, local.center]}>
            {originalItem ? t.editPortion : t.addFood}
          </Text>
          <Text style={[styles.meta, local.center]}>{date}</Text>
        </View>
        <View style={local.headerAction}>
          {star && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                star.selected ? t.removeFavorite(food.name) : t.addFavorite(food.name)
              }
              accessibilityState={{ selected: star.selected }}
              onPress={() => {
                try {
                  star.toggle();
                  setFavoriteError(false);
                } catch {
                  setFavoriteError(true);
                }
              }}
              style={styles.iconButton}
            >
              <Text style={[styles.icon, star.selected && local.star]}>
                {star.selected ? "★" : "☆"}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={local.food}>
          <Text accessibilityRole="header" style={styles.heading}>
            {food.name}
          </Text>
          {favorite && "retry" in favorite && (
            <Notice
              text={t.favoriteListError}
              action={{ label: t.retry, onPress: favorite.retry }}
            />
          )}
          {favoriteError && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t.favoriteError}
            </Text>
          )}
          {source && (
            <View style={local.source}>
              <Text style={[styles.meta, local.sourceBadge]}>{source}</Text>
              {!noPackagedNutrition && (
                <Text style={styles.meta}>{t[reference[food.nutrition.basis]]}</Text>
              )}
            </View>
          )}
          {usdaRelease && (
            <SourceLink
              uri={usdaRelease.url}
              title={`${usdaRelease.dataset} · ${usdaRelease.release} · ${usdaRelease.license}`}
            />
          )}
        </View>
        <View style={styles.card}>
          <View style={sideBySide ? local.amountControls : local.stackedAmount}>
            <View style={[local.amount, sideBySide && local.amountColumn]}>
              <TextInput
                accessibilityLabel={`${t.amount} (${unitLabel})`}
                inputMode="decimal"
                returnKeyType="done"
                onChangeText={change}
                value={value}
                style={local.input}
                selectTextOnFocus
              />
              {(unit !== "portion" || units.length < 2) && (
                <Text style={[styles.meta, local.measure]}>{unitLabel}</Text>
              )}
            </View>
            {units.length > 1 && (
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={t.foodPortionUnit}
                style={[local.units, sideBySide && local.unitsColumn]}
              >
                {units.map((candidate) => (
                  <Pressable
                    key={candidate}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: unit === candidate }}
                    onPress={() => {
                      if (unit === candidate) return;
                      setUnit(candidate);
                      const defaultAmount =
                        candidate === initialUnit ? initial : candidate === "portion" ? 1 : 100;
                      // Convert from the last explicit amount so unit-only round trips stay exact.
                      const entered =
                        conversionSource.current ?? (amount === null ? null : { amount, unit });
                      const next = entered
                        ? convertedPortionAmount(food, entered, candidate)
                        : defaultAmount;
                      change(next === null ? "" : displayAmount(next, locale));
                      conversionSource.current = entered;
                    }}
                    style={[local.unit, unit === candidate && local.selectedUnit]}
                  >
                    <Text style={[styles.body, local.unitLabel]}>
                      {candidate === "portion" ? t.portion : candidate}
                    </Text>
                    {candidate === "portion" && measured && (
                      <Text style={[styles.meta, local.center]}>
                        {measuredAmount} {measured.unit}
                      </Text>
                    )}
                  </Pressable>
                ))}
              </View>
            )}
          </View>
          {shortcuts.length > 0 && (
            <View style={local.presets}>
              {shortcuts.map(({ amount: preset, input, label, spoken }) => (
                <Pressable
                  key={preset}
                  accessibilityLabel={spoken}
                  accessibilityRole="button"
                  accessibilityState={{ selected: amount === preset }}
                  onPress={() => change(input)}
                  style={[local.preset, amount === preset && local.selected]}
                >
                  <Text style={amount === preset ? styles.actionText : styles.body}>{label}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {error === "invalid" && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t.invalidAmount}
            </Text>
          )}
        </View>
        {preview && (
          <View style={styles.card}>
            <View style={styles.row}>
              <Text accessibilityRole="header" style={[styles.meta, styles.stretch]}>
                {daily ? t.dayWithFood : t.selectedPortion}
              </Text>
              {energyBalance !== null && (
                <Text style={[styles.meta, local.impactBalance]}>
                  <Text style={[styles.body, styles.numbers]}>
                    {displayNumber(Math.abs(energyBalance), locale, 0)}
                  </Text>{" "}
                  {energyBalance < 0 ? t.kcalOverAfterFood : t.kcalLeftAfterFood}
                </Text>
              )}
            </View>
            <View style={local.rings}>
              {ringValues.map(({ label, nutrient, color }) => {
                const value = preview[nutrient];
                const isKcal = nutrient === "kcal";
                const isFiber = nutrient === "fiberG";
                const unit = isKcal ? "kcal" : "g";
                const fiberAfterText =
                  isFiber && fiberGoal !== null && daily
                    ? describeFiber(fiberAfter, fiberGoal, locale, t)
                    : null;
                const beforeValue = isFiber
                  ? fiberBefore && fiberGoal !== null
                    ? fiberProgress(fiberBefore, fiberGoal).grams
                    : null
                  : (beforeDisplay?.[nutrient] ?? null);
                const afterValue = isFiber
                  ? fiberAfter && fiberGoal !== null
                    ? fiberProgress(fiberAfter, fiberGoal).grams
                    : null
                  : (dailyDisplay?.[nutrient] ?? null);
                const goal = isFiber ? fiberGoal : (goals?.[nutrient] ?? null);
                const prior = nutritionTargetProgress(beforeValue, goal);
                const after = nutritionTargetProgress(afterValue, goal);
                const overflow = isFiber
                  ? undefined
                  : targetOverflow(beforeValue, afterValue, goal);
                const balance = isFiber
                  ? fiberAfterText?.balance
                    ? {
                        over: false,
                        text: fiberAfterText.balance,
                        spoken: fiberAfterText.spokenBalance,
                      }
                    : null
                  : targetAmountStatus(afterValue, goal, unit, locale, t);
                const lowerBound = isFiber && (fiberAfter?.unknown ?? 0) > 0 ? "≥" : "";
                const comparison =
                  daily && goal !== null
                    ? `${afterValue === null ? t.unavailable : `${lowerBound}${displayNumber(afterValue, locale, isKcal ? 0 : 1)}`} / ${displayNumber(goal, locale, isKcal ? 0 : 1)}${isKcal ? "" : " g"}`
                    : null;
                const describe = (amount: number | null | undefined, atLeast = false) =>
                  amount == null
                    ? t.unavailable
                    : atLeast
                      ? t.fibreAtLeast(nutrientValue(amount, locale, unit))
                      : nutrientValue(amount, locale, unit);
                const numeric = (
                  <Text
                    style={[
                      styles.body,
                      styles.numbers,
                      local.metricNumber,
                      { color },
                      !largeText && local.ringNumber,
                      !largeText && overflow && local.insetRingNumber,
                    ]}
                    numberOfLines={largeText ? undefined : 1}
                    adjustsFontSizeToFit={!largeText}
                  >
                    {value === null
                      ? "—"
                      : `${daily ? "+" : ""}${displayNumber(value, locale, isKcal ? 0 : 1)}`}
                  </Text>
                );
                return (
                  <View
                    key={nutrient}
                    accessible
                    accessibilityLabel={
                      comparison
                        ? `${t.dayImpactValue(
                            t[label],
                            describe(beforeValue, isFiber && (fiberBefore?.unknown ?? 0) > 0),
                            describe(value),
                            describe(afterValue, isFiber && (fiberAfter?.unknown ?? 0) > 0),
                            describe(goal),
                            originalItem !== undefined,
                          )}${balance ? ` ${"spoken" in balance ? balance.spoken : balance.text}.` : ""}`
                        : `${t[label]}, ${describe(value)}`
                    }
                    style={[local.metric, compact && local.metricCompact]}
                  >
                    {daily ? (
                      <TargetRing
                        size={60}
                        color={color}
                        fraction={after?.fraction ?? prior?.fraction}
                        baseline={prior?.fraction ?? 0}
                        overflow={overflow}
                      >
                        {!largeText && numeric}
                      </TargetRing>
                    ) : (
                      <Ring size={54} color={color}>
                        {!largeText && numeric}
                      </Ring>
                    )}
                    {largeText && numeric}
                    <Text style={[styles.meta, local.metricName]}>{t[label]}</Text>
                    {comparison ? (
                      <Text style={[styles.meta, local.metricName]}>{comparison}</Text>
                    ) : (
                      value !== null && <Text style={styles.meta}>{unit}</Text>
                    )}
                    {balance && (
                      <Text
                        style={[styles.meta, local.metricName, balance.over && local.metricOver]}
                      >
                        {balance.text}
                      </Text>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        )}
        <View style={[styles.card, local.reference]}>
          <Text accessibilityRole="header" style={styles.meta}>
            {noPackagedNutrition
              ? t.barcodeNutritionUnavailable
              : t.foodDetailNutrition(food.nutrition.basis)}
          </Text>
          <View style={compact ? undefined : local.nutritionGrid}>
            {[...values, { label: "fibre", nutrient: "fiberG" } as const].map(
              ({ label, nutrient }) => (
                <View
                  key={nutrient}
                  style={[local.nutritionRow, !compact && local.nutritionColumn]}
                >
                  <Text style={[styles.meta, styles.stretch]}>{t[label]}</Text>
                  <Text style={[styles.body, styles.numbers, local.nutritionValue]}>
                    {base[nutrient] === null
                      ? t.unavailable
                      : nutrientValue(base[nutrient], locale, nutrient === "kcal" ? "kcal" : "g")}
                  </Text>
                </View>
              ),
            )}
          </View>
        </View>
      </ScrollView>
      <View style={styles.footer}>
        {repeatBarcode !== undefined && (
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel={t.scanAnotherBarcode}
            accessibilityState={{ checked: scanNext }}
            onPress={() => setScanNext((previous) => !previous)}
            style={({ pressed }) => [styles.row, local.scanNext, pressed && styles.pressed]}
          >
            <Text style={[styles.body, styles.stretch]}>{t.scanAnotherBarcode}</Text>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
            >
              <Switch
                value={scanNext}
                thumbColor={Platform.OS === "android" && scanNext ? colors.text : undefined}
                trackColor={{ false: colors.border, true: colors.accent }}
              />
            </View>
          </Pressable>
        )}
        {error === "save" && (
          <Text accessibilityRole="alert" style={[styles.error, local.saveError]}>
            {t.saveError}
          </Text>
        )}
        <PrimaryButton title={submitLabel} onPress={submit} />
      </View>
    </>
  );
}

const local = StyleSheet.create({
  scanNext: {
    minHeight: 44,
    marginBottom: 8,
    paddingVertical: 4,
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  header: { paddingHorizontal: 12, gap: 10 },
  headerTitle: { flex: 1, minWidth: 0, gap: 3 },
  headerAction: { width: 44 },
  center: { textAlign: "center" },
  food: { gap: 6, paddingHorizontal: 4 },
  source: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  sourceBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.field,
    ...fontFace("600"),
  },
  star: { color: colors.accent },
  amountControls: { flexDirection: "row", gap: 10 },
  stackedAmount: { gap: 8 },
  amount: {
    minWidth: 0,
    backgroundColor: colors.field,
    borderColor: colors.accent,
    borderWidth: 1,
    borderRadius: 14,
    minHeight: 56,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  input: {
    ...fontFace("700"),
    flex: 1,
    minWidth: 0,
    color: colors.text,
    fontSize: 28,
    fontVariant: ["tabular-nums"],
    paddingHorizontal: 0,
    paddingVertical: 8,
  },
  amountColumn: { flexGrow: 1, flexBasis: "48%" },
  measure: { ...fontFace("700") },
  units: {
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 3,
    borderRadius: 14,
    padding: 4,
    backgroundColor: colors.field,
  },
  unitsColumn: { flexGrow: 1, flexBasis: "48%" },
  unit: {
    flex: 1,
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 6,
    paddingVertical: 3,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 10,
  },
  selectedUnit: { backgroundColor: colors.border },
  unitLabel: { ...fontFace("600"), textAlign: "center" },
  presets: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  preset: {
    minHeight: 44,
    minWidth: 54,
    flexGrow: 1,
    paddingHorizontal: 5,
    borderRadius: 22,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.border,
  },
  selected: { backgroundColor: colors.accentSoft, borderColor: colors.accentSoft },
  rings: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-around", rowGap: 12 },
  metric: { flex: 1, minWidth: 60, alignItems: "center", gap: 3 },
  metricCompact: { flexGrow: 0, flexBasis: "50%" },
  metricName: { textAlign: "center", fontSize: 11 },
  metricOver: {
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: "hidden",
    backgroundColor: "#3A2A2C",
    color: colors.text,
    ...fontFace("700"),
  },
  metricNumber: { textAlign: "center" },
  ringNumber: { maxWidth: 42 },
  insetRingNumber: { maxWidth: 36 },
  impactBalance: { maxWidth: "48%", flexShrink: 1, textAlign: "right" },
  reference: { gap: 6 },
  nutritionGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between" },
  nutritionRow: {
    minHeight: 36,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  nutritionColumn: { width: "47%" },
  nutritionValue: { textAlign: "right", flexShrink: 1 },
  saveError: { marginBottom: 8 },
});
