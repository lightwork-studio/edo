import {
  type DailyNutritionTarget,
  type Food,
  type Nutrients,
  roundEnergyKcal,
  roundNutritionForDisplay,
} from "@edo/core";
import type { DiaryMeal } from "@edo/storage";
import { type ReactNode, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { BarcodeShortcut } from "./barcode-shortcut";
import { diaryWeekDayPresentation, type WeekDay } from "./diary-calendar";
import { DiaryDatePicker } from "./diary-date-picker";
import {
  calendarDate,
  describeNutritionGoal,
  nutritionBalance,
  nutritionTargetProgress,
  showTime,
  totalNutrition,
} from "./diary-view";
import { foodKey } from "./favorite-foods";
import { describeFiber, fiberIntake, foodsWithoutFiber } from "./fiber";
import { isQuickKcalItem } from "./quick-kcal";
import type { Strings } from "./strings";
import {
  colors,
  displayAmount,
  displayNumber,
  fontFace,
  macros,
  Notice,
  nutrientValue,
  showDay,
  styles,
  TargetRing,
} from "./ui";

const weekdayColumns = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

export function TodayScreen({
  t,
  locale,
  today,
  lastDay,
  day,
  week,
  meals,
  target,
  fiberGoal,
  feedback,
  syncNotice,
  recentFoods,
  onRecentFood,
  onRepeatMeal,
  onDay,
  onScan,
  onEdit,
  onSaveMeal,
  onRetry,
}: {
  t: Strings;
  locale: string;
  today: string;
  lastDay: string;
  day: string;
  week: (WeekDay | null)[];
  meals: DiaryMeal[] | null;
  target: DailyNutritionTarget | null;
  fiberGoal: number | null;
  feedback: string | null;
  syncNotice: ReactNode;
  recentFoods?: readonly Food[];
  onRecentFood: (food: Food) => void;
  onRepeatMeal?: () => void;
  onDay: (day: string) => void;
  onScan?: () => void;
  onEdit: (mealId: string, itemId: string) => void;
  onSaveMeal: (meal: DiaryMeal) => void;
  onRetry: () => void;
}) {
  const [showPicker, setShowPicker] = useState(false);
  const nutrition = meals && totalNutrition(meals);
  const items = meals?.flatMap((meal) => meal.items) ?? [];
  const fiber: DayFiber | null =
    meals && fiberGoal !== null
      ? {
          goal: fiberGoal,
          intake: fiberIntake(items.map((item) => item.nutrients)),
          missing: foodsWithoutFiber(items, t),
        }
      : null;
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  const { width } = useWindowDimensions();
  const weekMinWidth = week.length * 44;
  const weekPadding = Math.min(12, Math.max(0, (width - weekMinWidth) / 2));
  const suggestionMaxWidth = Math.max(44, width - 32);
  const duplicateRecentNames =
    recentFoods?.length === 2 && recentFoods[0]?.name === recentFoods[1]?.name;
  const recentSources = {
    bls: t.bls,
    "open-food-facts": t.openFoodFactsCredit,
    local: t.myFoods,
    usda: "USDA",
  };
  return (
    <>
      <View style={[styles.header, local.dateHeader]}>
        <Pressable
          accessibilityLabel={`${showDay(day, locale, today)}. ${t.chooseDiaryDay}`}
          accessibilityRole="button"
          accessibilityState={{ expanded: showPicker }}
          onPress={() => setShowPicker(true)}
          style={local.date}
        >
          <Text style={[styles.title, local.dateText]} numberOfLines={1} adjustsFontSizeToFit>
            {showDay(day, locale, today)}
          </Text>
          <View style={local.dateChevron} />
        </Pressable>
        {onScan && <BarcodeShortcut label={t.scanBarcode} onPress={onScan} />}
      </View>
      {showPicker && (
        <DiaryDatePicker
          t={t}
          locale={locale}
          day={day}
          today={today}
          lastDay={lastDay}
          onClose={() => setShowPicker(false)}
          onChoose={(date) => {
            setShowPicker(false);
            onDay(date);
          }}
        />
      )}
      <DiaryTimeline
        key={day}
        summary={
          nutrition && (
            <CompactDayNutrition
              nutrition={nutrition}
              target={target}
              fiber={fiber}
              locale={locale}
              t={t}
            />
          )
        }
        intro={
          <>
            <ScrollView
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              style={local.weekScroller}
              contentContainerStyle={[
                local.week,
                { width: Math.max(width, weekMinWidth), paddingHorizontal: weekPadding },
              ]}
            >
              {weekdayColumns.map((column, index) => {
                const entry = week[index];
                if (!entry) {
                  // The first and last supported diary weeks can contain blank outer columns.
                  return <View key={column} style={local.day} />;
                }
                const selected = entry.day === day;
                const isToday = entry.day === today;
                const unavailable = entry.day > lastDay;
                const date = calendarDate(entry.day);
                const progress = nutritionTargetProgress(entry.kcal, entry.target?.kcal ?? null);
                const color = selected || isToday ? colors.accent : colors.muted;
                const { accessibilityLabel, caption, excess } = diaryWeekDayPresentation(
                  entry,
                  today,
                  lastDay,
                  locale,
                  t,
                );
                return (
                  <Pressable
                    key={entry.day}
                    accessibilityRole="button"
                    accessibilityLabel={accessibilityLabel}
                    accessibilityState={{ selected, disabled: unavailable }}
                    disabled={unavailable}
                    onPress={() => onDay(entry.day)}
                    style={[local.day, selected && local.selectedDay, unavailable && styles.faded]}
                  >
                    <Text style={[styles.meta, isToday && styles.actionText]}>
                      {weekday.format(date)}
                    </Text>
                    <TargetRing size={34} color={color} fraction={progress?.fraction}>
                      <Text
                        style={[styles.body, styles.numbers, selected && styles.actionText]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                      >
                        {date.getUTCDate()}
                      </Text>
                    </TargetRing>
                    <Text
                      style={[
                        local.dayTotal,
                        isToday && local.activeCaption,
                        !isToday && excess && local.number,
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                    >
                      {caption}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={[styles.content, local.timelineIntro]}>
              {syncNotice}
              {nutrition && (
                <DayNutrition
                  nutrition={nutrition}
                  target={target}
                  fiber={fiber}
                  locale={locale}
                  t={t}
                />
              )}
              {meals && !nutrition && <Notice text={t.totalsError} />}
            </View>
          </>
        }
      >
        <View style={styles.content}>
          {feedback && (
            <Text accessibilityLiveRegion="polite" style={styles.actionText}>
              {feedback}
            </Text>
          )}
          {meals === null ? (
            <Notice text={t.dayError} action={{ label: t.retry, onPress: onRetry }} />
          ) : (
            <>
              {meals.length === 0 && (
                <View style={styles.card}>
                  <Text style={styles.meta}>{t.noEntries}</Text>
                </View>
              )}
              {meals.map((meal) => (
                <MealCard
                  key={meal.id}
                  meal={meal}
                  locale={locale}
                  t={t}
                  onEdit={onEdit}
                  onSaveMeal={onSaveMeal}
                />
              ))}
            </>
          )}
        </View>
      </DiaryTimeline>
      {onRepeatMeal || recentFoods?.length ? (
        <ScrollView
          accessibilityLabel={onRepeatMeal ? undefined : t.searchRecent}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={local.recentScroller}
          contentContainerStyle={local.recentFoods}
        >
          {onRepeatMeal && (
            <Pressable
              accessibilityRole="button"
              onPress={onRepeatMeal}
              style={({ pressed }) => [
                local.recentFood,
                { maxWidth: suggestionMaxWidth },
                pressed && styles.pressed,
              ]}
            >
              <Text style={local.recentName}>{t.repeatMeal}</Text>
            </Pressable>
          )}
          {recentFoods?.map((food) => {
            const label = duplicateRecentNames
              ? `${food.name} · ${recentSources[food.id.provider]}`
              : food.name;
            return (
              <Pressable
                key={foodKey(food.id)}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityHint={t.addFood}
                onPress={() => onRecentFood(food)}
                style={({ pressed }) => [
                  local.recentFood,
                  { maxWidth: suggestionMaxWidth },
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  importantForAccessibility="no"
                  accessibilityElementsHidden
                  style={local.recentPlus}
                >
                  +
                </Text>
                <Text numberOfLines={2} style={local.recentName}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </>
  );
}

const compactStripHeight = 52;

function DiaryTimeline({
  intro,
  summary,
  children,
}: {
  intro: ReactNode;
  summary: ReactNode;
  children: ReactNode;
}) {
  const [compact, setCompact] = useState(false);
  const layout = useRef({ introHeight: 0, scrollTop: 0, compact: false });

  function updateSummary() {
    const { introHeight, scrollTop } = layout.current;
    const next = introHeight > 0 && scrollTop >= introHeight;
    if (next !== layout.current.compact) {
      layout.current.compact = next;
      setCompact(next);
    }
  }

  return (
    <View style={local.timeline}>
      {compact && summary}
      <ScrollView
        nestedScrollEnabled
        scrollEventThrottle={32}
        onScroll={({ nativeEvent }) => {
          layout.current.scrollTop = nativeEvent.contentOffset.y;
          updateSummary();
        }}
      >
        <View
          onLayout={({ nativeEvent }) => {
            layout.current.introHeight = nativeEvent.layout.height;
            updateSummary();
          }}
        >
          {intro}
        </View>
        {children}
      </ScrollView>
    </View>
  );
}

type DayFiber = {
  goal: number;
  intake: ReturnType<typeof fiberIntake>;
  /** Names the logged foods without fiber data. */
  missing: string | null;
};

type DayNutritionProps = {
  nutrition: Nutrients;
  target: DailyNutritionTarget | null;
  fiber: DayFiber | null;
  locale: string;
  t: Strings;
};

function energyDirection(remaining: number | null, t: Strings) {
  return remaining === null ? t.kcalLogged : remaining < 0 ? t.kcalOver : t.kcalLeft;
}

function CompactDayNutrition({ nutrition, target, fiber, locale, t }: DayNutritionProps) {
  const logged = roundNutritionForDisplay(nutrition);
  const goals = target && roundNutritionForDisplay({ ...target, fiberG: null });
  const goalEnergy = goals?.kcal ?? null;
  const energy = nutritionBalance(logged.kcal, goalEnergy);
  const energyAmount = energy.amount === null ? "—" : displayNumber(energy.amount, locale, 0);
  const energyLabel = energyDirection(energy.remaining, t);

  const macroAmounts: {
    label: (typeof macros)[number]["label"] | "fibre";
    color: string;
    value: string | null;
    spoken: string;
    fraction: number | undefined;
  }[] = macros.map(({ label, nutrient, color }) => {
    const used = logged[nutrient];
    const goal = goals?.[nutrient] ?? null;
    const { amount, remaining } = nutritionBalance(used, goal);
    const value = amount === null ? null : nutrientValue(amount, locale, "g");
    const direction = remaining === null ? "" : remaining < 0 ? t.targetOver : t.targetLeft;
    const difference = [value ?? t.unavailable, direction].filter(Boolean).join(" ");
    const progress = [describeNutritionGoal(used, goal, "g", locale, t), difference]
      .filter(Boolean)
      .join(", ");
    return {
      label,
      color,
      value: value !== null && remaining !== null && remaining < 0 ? `+${value}` : value,
      spoken: `${t[label]} ${progress}`,
      fraction: nutritionTargetProgress(nutrition[nutrient], target?.[nutrient] ?? null)?.fraction,
    };
  });
  const fiberText = fiber && describeFiber(fiber.intake, fiber.goal, locale, t);
  if (fiber && fiberText) {
    macroAmounts.push({
      label: "fibre",
      color: colors.fibre,
      value: fiberText.compact,
      spoken: fiberText.spoken,
      fraction: fiberText.fraction,
    });
  }
  const energyBalance =
    energy.amount === null ? `${t.energy} ${t.unavailable}` : `${energyAmount} ${energyLabel}`;

  return (
    <View
      accessible
      accessibilityLabel={[
        describeNutritionGoal(logged.kcal, goalEnergy, "kcal", locale, t),
        energyBalance,
        ...macroAmounts.map(({ spoken }) => spoken),
      ]
        .filter(Boolean)
        .join(", ")}
      style={local.compactStrip}
    >
      <View style={local.compactEnergy}>
        <TargetRing
          size={28}
          color={colors.accent}
          fraction={nutritionTargetProgress(nutrition.kcal, target?.kcal ?? null)?.fraction}
        >
          {null}
        </TargetRing>
        <Text style={[styles.body, styles.numbers, local.compactAmount]}>
          {energyAmount} <Text style={local.macroDirection}>{energyLabel}</Text>
        </Text>
      </View>
      <View style={local.compactMacros}>
        {macroAmounts.map(({ label, color, value, fraction }) => (
          <View key={label} style={local.compactMacro}>
            <TargetRing size={20} color={color} fraction={fraction}>
              <Text
                style={[styles.numbers, local.compactInitial, { color }]}
                allowFontScaling={false}
              >
                {label === "fibre" ? t.macroInitials.fibre : t[label][0]}
              </Text>
            </TargetRing>
            <Text style={[styles.meta, styles.numbers, local.compactAmount]}>{value ?? "—"}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function DayNutrition({ nutrition, target, fiber, locale, t }: DayNutritionProps) {
  const { width, fontScale } = useWindowDimensions();
  const stack = width < 345 || fontScale >= 1.35;
  const ringSize = Math.min(150, Math.round(width * (stack ? 0.5 : 0.385)));
  const energy = nutritionTargetProgress(nutrition.kcal, target?.kcal ?? null);
  const logged = roundNutritionForDisplay(nutrition);
  const goals = target ? roundNutritionForDisplay({ ...target, fiberG: null }) : null;
  const { amount: energyAmount, remaining: balance } = nutritionBalance(
    logged.kcal,
    goals?.kcal ?? null,
  );
  const energyLabel = energyDirection(balance, t);
  const fiberText = fiber && describeFiber(fiber.intake, fiber.goal, locale, t);
  return (
    <View style={[styles.card, local.hero]}>
      <View style={[local.heroContent, stack && local.heroStack]}>
        <TargetRing size={ringSize} color={colors.accent} fraction={energy?.fraction}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            accessibilityLabel={energyAmount === null ? `${t.energy}: ${t.unavailable}` : undefined}
            style={[local.calories, { maxWidth: ringSize - 30 }]}
          >
            {energyAmount === null ? "—" : displayNumber(energyAmount, locale, 0)}
          </Text>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.meta, { maxWidth: Math.round(ringSize * 0.6) }]}
          >
            {energyLabel}
          </Text>
        </TargetRing>
        <View style={[local.macros, stack && local.stackedMacros]}>
          {macros.map(({ label, nutrient, color }) => {
            const progress = nutritionTargetProgress(
              nutrition[nutrient],
              target?.[nutrient] ?? null,
            );
            const used = logged[nutrient];
            const goal = goals?.[nutrient] ?? null;
            const { amount, remaining } = nutritionBalance(used, goal);
            const direction = remaining === null ? "" : remaining < 0 ? t.targetOver : t.targetLeft;
            return (
              <View key={label} style={[styles.row, local.macro]}>
                <TargetRing size={42} color={color} fraction={progress?.fraction}>
                  <Text
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                    allowFontScaling={false}
                    style={[local.glyph, { color }]}
                  >
                    {t[label][0]}
                  </Text>
                </TargetRing>
                <View style={styles.stretch}>
                  <Text style={[local.macroAmount, styles.numbers]}>
                    {amount === null ? t.unavailable : `${displayNumber(amount, locale)} g`}
                    {direction && <Text style={local.macroDirection}> {direction}</Text>}
                  </Text>
                  <Text style={styles.meta}>
                    {t[label]}
                    {goal !== null &&
                      ` · ${used === null ? "—" : displayNumber(used, locale)} / ${displayNumber(goal, locale)}`}
                  </Text>
                </View>
              </View>
            );
          })}
          {fiberText && (
            <View
              accessible
              accessibilityLabel={fiberText.spoken}
              style={[styles.row, local.macro]}
            >
              <TargetRing size={42} color={colors.fibre} fraction={fiberText.fraction}>
                <Text allowFontScaling={false} style={[local.glyph, { color: colors.fibre }]}>
                  {t.macroInitials.fibre}
                </Text>
              </TargetRing>
              <View style={styles.stretch}>
                <Text style={[local.macroAmount, styles.numbers]}>
                  {fiberText.amount}
                  {fiberText.direction && (
                    <Text style={local.macroDirection}> {fiberText.direction}</Text>
                  )}
                </Text>
                <Text style={styles.meta}>{fiberText.detail}</Text>
              </View>
            </View>
          )}
        </View>
      </View>
      {fiberText && fiber?.missing && fiber.intake?.unknown ? (
        <Text style={styles.meta}>{fiber.missing}</Text>
      ) : null}
      {goals?.kcal != null && (
        <View style={local.heroFooter}>
          <Text style={[styles.meta, styles.stretch]}>
            <Text style={local.number}>
              {logged.kcal === null ? "—" : displayNumber(logged.kcal, locale, 0)}
            </Text>{" "}
            {t.targetEaten} ·{" "}
            <Text style={local.number}>{displayNumber(goals.kcal, locale, 0)}</Text> {t.targetLabel}
          </Text>
          {energy?.ratio != null && (
            <Text style={styles.meta}>
              {new Intl.NumberFormat(locale, { style: "percent" }).format(energy.ratio)}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

function MealCard({
  meal,
  locale,
  t,
  onEdit,
  onSaveMeal,
}: {
  meal: DiaryMeal;
  locale: string;
  t: Strings;
  onEdit: (mealId: string, itemId: string) => void;
  onSaveMeal: (meal: DiaryMeal) => void;
}) {
  const time = showTime(meal, locale);
  const energy = totalNutrition([meal])?.kcal ?? null;
  return (
    <View style={[styles.card, local.mealCard]}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={[styles.title, styles.stretch]}>
          {time}
        </Text>
        <Text style={styles.meta}>
          <Text style={[styles.body, local.number]}>
            {energy === null ? "—" : displayNumber(roundEnergyKcal(energy), locale, 0)}
          </Text>{" "}
          kcal
        </Text>
      </View>
      {meal.items.map((item, index) => {
        const quickKcal = isQuickKcalItem(item);
        const amount = `${displayAmount(item.portion.amount, locale)} ${item.portion.unit === "portion" ? t.portion : item.portion.unit}`;
        const kcal = roundNutritionForDisplay(item.nutrients).kcal;
        const energy = kcal === null ? t.unavailable : nutrientValue(kcal, locale, "kcal");
        return (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={
              quickKcal ? `${item.food.name}, ${energy}` : `${item.food.name}, ${amount}, ${energy}`
            }
            accessibilityHint={quickKcal ? t.editCalories : t.editPortion}
            onPress={() => onEdit(meal.id, item.id)}
            style={({ pressed }) => [
              styles.row,
              local.item,
              index > 0 && local.itemDivider,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.body, styles.stretch, local.foodName]}>{item.food.name}</Text>
            {!quickKcal && <Text style={[styles.meta, local.itemAmount]}>{amount}</Text>}
            <Text style={[styles.body, local.number, local.itemEnergy]}>
              {kcal === null ? "—" : displayNumber(kcal, locale, 0)}
            </Text>
          </Pressable>
        );
      })}
      {meal.items.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.saveMealAt(time, meal.items[0]?.food.name ?? "")}
          onPress={() => onSaveMeal(meal)}
          style={[styles.action, local.saveMeal]}
        >
          <Text style={styles.actionText}>{t.saveMealTemplate}</Text>
        </Pressable>
      )}
    </View>
  );
}

const local = StyleSheet.create({
  dateHeader: { paddingLeft: 20, paddingRight: 12 },
  date: { minHeight: 44, flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  dateText: { flexShrink: 1 },
  dateChevron: {
    width: 7,
    height: 7,
    borderBottomWidth: 1.5,
    borderRightWidth: 1.5,
    borderColor: colors.muted,
    transform: [{ translateY: -2 }, { rotate: "45deg" }],
  },
  weekScroller: { flexGrow: 0, flexShrink: 0 },
  week: { flexDirection: "row", paddingTop: 8, paddingBottom: 4 },
  recentScroller: { flexGrow: 0, flexShrink: 0 },
  recentFoods: { alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6 },
  recentFood: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.field,
  },
  recentPlus: { ...fontFace("600"), color: colors.accent, fontSize: 17 },
  recentName: { ...fontFace("600"), flexShrink: 1, color: colors.text, fontSize: 14 },
  timeline: { flex: 1 },
  timelineIntro: { paddingBottom: 0 },
  compactStrip: {
    minHeight: compactStripHeight,
    flexShrink: 0,
    backgroundColor: colors.background,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  compactEnergy: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 8 },
  compactMacros: { flexDirection: "row", flexWrap: "wrap", flexShrink: 1, gap: 8 },
  compactMacro: { maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 4 },
  compactAmount: { color: colors.text, flexShrink: 1 },
  compactInitial: { fontSize: 9, lineHeight: 10 },
  day: {
    flex: 1,
    minWidth: 0,
    minHeight: 68,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  selectedDay: { borderRadius: 15, backgroundColor: colors.surface },
  activeCaption: { ...fontFace("700"), color: colors.accent },
  dayTotal: {
    ...fontFace(),
    color: colors.muted,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
    maxWidth: "100%",
  },
  hero: { borderRadius: 24, padding: 16, gap: 14 },
  heroContent: { flexDirection: "row", alignItems: "center", gap: 14 },
  heroStack: { flexDirection: "column" },
  heroFooter: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  calories: {
    ...fontFace("700"),
    color: colors.text,
    fontSize: 29,
    fontVariant: ["tabular-nums"],
  },
  macros: { flex: 1, gap: 10 },
  stackedMacros: { flex: 0, alignSelf: "stretch" },
  macro: { gap: 10 },
  macroAmount: { color: colors.text, fontSize: 18 },
  macroDirection: { ...fontFace("500"), color: colors.muted, fontSize: 13 },
  glyph: { ...fontFace("700"), fontSize: 12 },
  number: { ...fontFace("700"), color: colors.text, fontVariant: ["tabular-nums"] },
  mealCard: { gap: 0, paddingBottom: 4 },
  item: { minHeight: 46, paddingVertical: 8, gap: 9 },
  itemDivider: { borderTopColor: colors.field, borderTopWidth: StyleSheet.hairlineWidth },
  itemAmount: { maxWidth: "34%", flexShrink: 1, textAlign: "right" },
  itemEnergy: { minWidth: 42, maxWidth: "30%", flexShrink: 1, textAlign: "right" },
  foodName: { ...fontFace("600") },
  saveMeal: { alignSelf: "flex-end", paddingHorizontal: 0 },
});
