import { type Nutrients, type Recipe, roundNutritionForDisplay } from "@edo/core";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Strings } from "./strings";
import { colors, displayAmount, displayNumber, macros, Notice, nutrientValue, styles } from "./ui";

function RecipeLibraryCard({
  t,
  locale,
  recipe,
  nutrients,
  onEdit,
  onPick,
}: {
  t: Strings;
  locale: string;
  recipe: Recipe;
  nutrients: Nutrients | undefined;
  onEdit: () => void;
  onPick: () => void;
}) {
  const displayed = nutrients && roundNutritionForDisplay(nutrients);
  const energy = displayed?.kcal ?? null;
  const ingredientCount = recipe.ingredients.length;
  const recipeMacros = macros.map(({ color, label, nutrient }) => ({
    color,
    label,
    value: nutrientValue(displayed?.[nutrient] ?? null, locale, "g"),
    known: displayed?.[nutrient] != null,
  }));
  return (
    <View style={[styles.card, local.card]}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={t.recipeEditHint}
        onPress={onEdit}
        style={({ pressed }) => [styles.row, local.summary, pressed && styles.pressed]}
      >
        <View style={local.description}>
          <Text style={styles.title}>{recipe.name}</Text>
          <Text style={styles.meta}>
            {t.recipeServings(displayAmount(recipe.servings, locale), recipe.servings)} ·{" "}
            {t.recipeIngredients(displayNumber(ingredientCount, locale, 0), ingredientCount)}
          </Text>
        </View>
        <View style={local.energy}>
          <Text style={[styles.title, styles.numbers]}>
            {energy === null ? "—" : displayNumber(energy, locale, 0)}
          </Text>
          <Text style={styles.meta}>{t.recipeKcalPerServing}</Text>
        </View>
      </Pressable>
      <View style={[styles.row, local.actions]}>
        <View
          accessible
          accessibilityLabel={recipeMacros
            .map(({ label, value, known }) => `${t[label]} ${known ? value : t.unavailable}`)
            .join(", ")}
          style={local.macros}
        >
          {recipeMacros.map(({ color, label, value }) => (
            <View key={label} style={local.macro}>
              <Text style={[local.macroLabel, { color }]}>{t.macroInitials[label]}</Text>
              <Text style={styles.meta}>{value}</Text>
            </View>
          ))}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.recipeReviewServingOf(recipe.name)}
          onPress={onPick}
          style={({ pressed }) => [styles.action, local.log, pressed && styles.pressed]}
        >
          <Text style={styles.actionText}>{t.recipeReviewServing}</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function RecipeList({
  t,
  locale,
  recipes,
  libraryNutrition,
  emptyText,
  onCreate,
  onEdit,
  onPick,
  onRetry,
}: {
  t: Strings;
  locale: string;
  recipes: readonly Recipe[] | null;
  libraryNutrition?: ReadonlyMap<string, Nutrients> | null;
  emptyText?: string;
  onCreate: () => void;
  onEdit: (recipe: Recipe) => void;
  onPick: (recipe: Recipe) => void;
  onRetry: () => void;
}) {
  const names = new Intl.Collator(locale);
  const ordered = recipes
    ? [...recipes].sort(
        (left, right) => names.compare(left.name, right.name) || left.id.localeCompare(right.id),
      )
    : null;
  const library = libraryNutrition !== undefined;
  return (
    <>
      <View style={styles.row}>
        <Text
          accessibilityRole="header"
          style={[library ? styles.meta : styles.title, styles.stretch]}
        >
          {library && ordered?.length
            ? t.recipeCount(displayNumber(ordered.length, locale, 0), ordered.length)
            : t.recipes}
        </Text>
        {ordered && (
          <Pressable accessibilityRole="button" onPress={onCreate} style={styles.action}>
            <Text style={styles.actionText}>{t.createRecipe}</Text>
          </Pressable>
        )}
      </View>
      {ordered === null && (
        <Notice text={t.recipeReadError} action={{ label: t.retry, onPress: onRetry }} />
      )}
      {emptyText && ordered?.length === 0 && <Notice text={emptyText} />}
      {ordered?.map((recipe) =>
        library ? (
          <RecipeLibraryCard
            key={recipe.id}
            t={t}
            locale={locale}
            recipe={recipe}
            nutrients={libraryNutrition?.get(recipe.id)}
            onEdit={() => onEdit(recipe)}
            onPick={() => onPick(recipe)}
          />
        ) : (
          <View key={recipe.id} style={[styles.card, styles.row]}>
            <Pressable
              accessibilityRole="button"
              accessibilityHint={t.addFood}
              style={[styles.stretch, { minHeight: 44, justifyContent: "center" }]}
              onPress={() => onPick(recipe)}
            >
              <Text style={styles.title}>{recipe.name}</Text>
              <Text style={styles.meta}>
                {t.recipeServings(displayAmount(recipe.servings, locale), recipe.servings)}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.editCustomFoodName(recipe.name)}
              onPress={() => onEdit(recipe)}
              style={styles.action}
            >
              <Text style={styles.actionText}>{t.editCustomFood}</Text>
            </Pressable>
          </View>
        ),
      )}
    </>
  );
}

const local = StyleSheet.create({
  card: { padding: 12, gap: 8, borderRadius: 18 },
  summary: { minHeight: 44, flexWrap: "wrap", justifyContent: "space-between", gap: 8 },
  description: { flexGrow: 1, flexBasis: 152, gap: 3 },
  energy: { gap: 2, alignItems: "flex-end" },
  actions: { flexWrap: "wrap", justifyContent: "space-between", gap: 8 },
  macros: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  macro: { flexDirection: "row", alignItems: "center", gap: 4 },
  macroLabel: { fontSize: 12, fontWeight: "700" },
  log: { backgroundColor: colors.field, borderRadius: 22, paddingHorizontal: 12 },
});
