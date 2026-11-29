import { type CatalogDatabase, findBlsFoods } from "@edo/catalog-import/bls-search";
import {
  type Food,
  type Nutrients,
  nutritionForPortion,
  roundEnergyKcal,
  sumNutrition,
} from "@edo/core";
import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { displayAmount, displayNumber, readAmount } from "./diary-view";
import { targetOverflow } from "./food-detail-impact";
import { type Language, strings } from "./strings";
import { colors, DetailHeader, fontFace, Notice, PrimaryButton, styles, TargetRing } from "./ui";

const examples = [
  { id: "F503100", grams: 100, color: "#6CB4FF", tint: "#6CB4FF3D" },
  { id: "B101000", grams: 75.5, color: "#B99CFF", tint: "#B99CFF3D" },
] as const;

const copy = {
  en: {
    title: "Review meal",
    transcript: "Breakfast was ",
    phrases: ["a banana", "some wholemeal bread"],
    and: " and ",
    items: "2 items",
    withThis: "Your day with this",
    reviewAmount: (name: string) => `Change amount for ${name}`,
    guessedAmount: (name: string, amount: string) =>
      `Check estimated amount for ${name}, ${amount}`,
    invalidAmount: "Enter a positive amount in grams.",
    failed: "The reviewed meal could not be saved.",
    approve: (energy: string) => `Log 2 items · ${energy} kcal`,
    undo: "Undo reviewed meal",
  },
  de: {
    title: "Mahlzeit prüfen",
    transcript: "Zum Frühstück hatte ich ",
    phrases: ["eine Banane", "etwas Vollkornbrot"],
    and: " und ",
    items: "2 Zutaten",
    withThis: "Dein Tag mit dieser Mahlzeit",
    reviewAmount: (name: string) => `Menge ändern für ${name}`,
    guessedAmount: (name: string, amount: string) =>
      `Geschätzte Menge prüfen für ${name}, ${amount}`,
    invalidAmount: "Gib eine positive Menge in Gramm ein.",
    failed: "Die geprüfte Mahlzeit konnte nicht gespeichert werden.",
    approve: (energy: string) => `2 Zutaten eintragen · ${energy} kcal`,
    undo: "Geprüfte Mahlzeit rückgängig machen",
  },
} as const;

export const fixtureUndoLabel = (language: Language) => copy[language].undo;

const targets = [
  { nutrient: "kcal", label: "energy", value: 2150, color: colors.accent, unit: "kcal" },
  { nutrient: "proteinG", label: "protein", value: 150, color: colors.protein, unit: "g" },
  {
    nutrient: "availableCarbohydratesG",
    label: "carbs",
    value: 230,
    color: colors.carbs,
    unit: "g",
  },
  { nutrient: "fatG", label: "fat", value: 70, color: colors.fat, unit: "g" },
] as const;

export interface ReviewedFixtureItem {
  food: Food;
  grams: number;
}

export function AssistedReviewFixture({
  catalog,
  language,
  locale,
  date,
  existing,
  onBack,
  onSave,
}: {
  catalog: CatalogDatabase | "error" | null;
  language: Language;
  locale: string;
  date: string;
  existing: Nutrients | null;
  onBack: () => void;
  onSave: (items: readonly ReviewedFixtureItem[]) => void;
}) {
  const t = strings[language];
  const labels = copy[language];
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 350 || fontScale > 1.2;
  const [loaded, setLoaded] = useState<{
    language: Language;
    catalog: CatalogDatabase;
    items: readonly Food[];
  }>();
  const [grams, setGrams] = useState<number[]>(examples.map((item) => item.grams));
  const [reviewed, setReviewed] = useState(false);
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [error, setError] = useState<"amount" | "save" | null>(null);
  const [failedLoad, setFailedLoad] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    if (!catalog || catalog === "error") return;
    let active = true;
    void findBlsFoods(
      catalog,
      examples.map((example) => example.id),
      language,
    )
      .then((foods) => {
        const ordered = examples.map((example) =>
          foods.find((food) => food.id.sourceId === example.id),
        );
        if (!active) return;
        if (ordered.every((food) => food !== undefined)) {
          setLoaded({ language, catalog, items: ordered });
          setFailedLoad(false);
        } else {
          setFailedLoad(true);
        }
      })
      .catch(() => {
        if (active) setFailedLoad(true);
      });
    return () => {
      active = false;
    };
  }, [catalog, language]);

  const ready = loaded?.language === language && loaded.catalog === catalog;
  const items = ready
    ? loaded.items.map((food, index) => ({
        food,
        grams: grams[index] ?? examples[index]?.grams ?? 100,
      }))
    : [];
  const amounts = items.map((item) =>
    nutritionForPortion(item.food.nutrition, { amount: item.grams, unit: "g" }),
  );
  const meal = sumNutrition(amounts);
  const energy = meal.kcal === null ? null : displayNumber(roundEnergyKcal(meal.kcal), locale, 0);
  const before = existing;
  const projected = ready && before ? sumNutrition([before, meal]) : null;
  const failed = catalog === "error" || failedLoad;

  function chooseAmount() {
    if (!editing) return;
    const amount = readAmount(editing.text);
    const food = items[editing.index]?.food;
    if (!amount || !food) {
      setError("amount");
      return;
    }
    try {
      nutritionForPortion(food.nutrition, { amount, unit: "g" });
      setGrams((values) =>
        values.map((value, index) => (index === editing.index ? amount : value)),
      );
      if (editing.index === 1) setReviewed(true);
      setEditing(null);
      setError(null);
    } catch {
      setError("amount");
    }
  }

  function submit() {
    if (submitting.current || items.length !== examples.length || editing) return;
    submitting.current = true;
    try {
      onSave(items);
    } catch {
      submitting.current = false;
      setError("save");
    }
  }

  return (
    <>
      <DetailHeader title={labels.title} subtitle={date} back={t.back} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Text style={[styles.body, local.transcript]}>
            {labels.transcript}
            <Text style={{ backgroundColor: examples[0].tint }}>{labels.phrases[0]}</Text>
            {labels.and}
            <Text style={{ backgroundColor: examples[1].tint }}>{labels.phrases[1]}</Text>.
          </Text>
        </View>
        {failed && <Notice text={t.searchError} />}
        {!ready && !failed && <Notice text={t.loading} pending />}
        {ready && (
          <>
            <View style={[styles.row, local.total]}>
              <Text accessibilityRole="header" style={[styles.title, styles.stretch]}>
                {labels.items}
              </Text>
              <Text style={[styles.body, styles.numbers]}>
                {energy ? `${energy} kcal` : t.unavailable}
              </Text>
            </View>
            {items.map(({ food, grams: amount }, index) => {
              const example = examples[index];
              if (!example) return null;
              const quantity = `${displayAmount(amount, locale)} g`;
              const guessed = index === 1 && !reviewed;
              const kcal = amounts[index]?.kcal ?? null;
              const name = food.name;
              return (
                <View key={food.id.sourceId} style={[styles.card, local.food]}>
                  <View style={[styles.row, compact && local.foodCompact]}>
                    <View style={[local.link, { backgroundColor: example.color }]} />
                    <View style={[styles.stretch, local.foodName]}>
                      <Text style={styles.title}>{name}</Text>
                      <Text style={styles.meta}>{t.bls}</Text>
                    </View>
                    <Text style={[styles.body, styles.numbers]}>
                      {kcal === null
                        ? t.unavailable
                        : `${displayNumber(roundEnergyKcal(kcal), locale, 0)} kcal`}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      guessed
                        ? labels.guessedAmount(name, quantity)
                        : `${labels.reviewAmount(name)}, ${quantity}`
                    }
                    onPress={() => {
                      setEditing({ index, text: displayAmount(amount, locale) });
                      setError(null);
                    }}
                    style={[local.amount, guessed && local.estimate]}
                  >
                    <Text style={[styles.body, guessed && local.estimateText]}>
                      {guessed ? "≈ " : ""}
                      {quantity}
                    </Text>
                  </Pressable>
                  {editing?.index === index && (
                    <View style={local.edit}>
                      <TextInput
                        accessibilityLabel={labels.reviewAmount(name)}
                        keyboardType="decimal-pad"
                        selectTextOnFocus
                        value={editing.text}
                        onChangeText={(text) => setEditing({ index, text })}
                        style={[styles.body, local.field]}
                      />
                      <PrimaryButton title={t.save} onPress={chooseAmount} />
                    </View>
                  )}
                </View>
              );
            })}
            {error === "amount" && (
              <Text accessibilityRole="alert" style={styles.error}>
                {labels.invalidAmount}
              </Text>
            )}
            {projected && (
              <View style={styles.card}>
                <Text accessibilityRole="header" style={styles.title}>
                  {labels.withThis}
                </Text>
                <View style={local.rings}>
                  {targets.map(({ nutrient, label, value, color, unit }) => {
                    const initial = before?.[nutrient] ?? null;
                    const after = projected[nutrient];
                    const added = meal[nutrient];
                    const labelText = after === null ? t.unavailable : displayNumber(after, locale);
                    return (
                      <View
                        key={nutrient}
                        style={local.ring}
                        accessible
                        accessibilityLabel={`${t[label]}, ${labelText} / ${value} ${unit}`}
                      >
                        <TargetRing
                          size={compact ? 50 : 44}
                          color={color}
                          fraction={after === null ? undefined : Math.min(after / value, 1)}
                          baseline={initial === null ? 0 : Math.min(initial / value, 1)}
                          overflow={targetOverflow(initial, after, value)}
                        >
                          <Text style={local.ringValue}>
                            {added === null ? "—" : `+${displayNumber(added, locale, 0)}`}
                          </Text>
                        </TargetRing>
                        <Text style={styles.meta}>
                          {labelText} / {value} {unit}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            )}
          </>
        )}
      </ScrollView>
      {ready && (
        <View style={styles.footer}>
          {error === "save" && (
            <Text accessibilityRole="alert" style={styles.error}>
              {labels.failed}
            </Text>
          )}
          <PrimaryButton
            title={labels.approve(energy ?? "—")}
            onPress={submit}
            disabled={editing !== null}
          />
        </View>
      )}
    </>
  );
}

const local = StyleSheet.create({
  transcript: { fontSize: 18, lineHeight: 26 },
  total: { paddingHorizontal: 4 },
  food: { gap: 6 },
  foodCompact: { alignItems: "flex-start", flexWrap: "wrap" },
  foodName: { minWidth: 90, gap: 3 },
  link: { borderRadius: 3, width: 6, alignSelf: "stretch" },
  amount: {
    alignSelf: "flex-start",
    minHeight: 44,
    borderRadius: 22,
    justifyContent: "center",
    backgroundColor: colors.field,
    paddingHorizontal: 14,
  },
  estimate: { backgroundColor: colors.accentSoft },
  estimateText: { ...fontFace("700"), color: colors.accent },
  edit: { gap: 6, paddingTop: 4 },
  field: {
    minHeight: 44,
    paddingHorizontal: 12,
    backgroundColor: colors.field,
    borderRadius: 14,
  },
  rings: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  ring: { alignItems: "center", gap: 4, flexBasis: 55, flexGrow: 1 },
  ringValue: { ...fontFace("700"), color: colors.text, fontSize: 11 },
});
