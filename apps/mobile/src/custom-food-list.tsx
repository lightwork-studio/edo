import type { Food, FoodId } from "@edo/core";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { foodKey } from "./favorite-foods";
import { libraryFoodReference, orderLibraryFoods } from "./food-library";
import type { Strings } from "./strings";
import {
  colors,
  DetailHeader,
  displayAmount,
  displayNumber,
  fontFace,
  IconButton,
  Notice,
  nutrientValue,
  PrimaryButton,
  styles,
} from "./ui";

export type FoodLibrarySection = "custom" | "favorites" | "recipes" | "savedMeals";
export type FoodLibrarySort = "usage" | "name";

const bases = {
  "per-100-g": "per100g",
  "per-100-ml": "per100ml",
  "per-portion": "perPortion",
} as const;

function LibraryFoodCard({
  food,
  locale,
  t,
  favorite,
  uses,
  onOpen,
  onEdit,
  onFavorite,
}: {
  food: Food;
  locale: string;
  t: Strings;
  favorite: boolean | null;
  uses: number | null;
  onOpen: () => void;
  onEdit: () => void;
  onFavorite: () => void;
}) {
  const { kcal, measure } = libraryFoodReference(food.nutrition);
  const count = uses === null ? null : displayNumber(uses, locale);
  return (
    <View style={[styles.card, local.libraryCard]}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={t.addFood}
        onPress={onOpen}
        style={({ pressed }) => [styles.row, local.librarySummary, pressed && styles.pressed]}
      >
        <View style={local.libraryName}>
          <Text style={styles.title}>{food.name}</Text>
          <Text
            style={styles.meta}
            accessibilityLabel={
              count === null
                ? undefined
                : `${t.libraryYourFood}. ${t.libraryUsedTimesSpoken(count)}`
            }
          >
            {t.libraryYourFood}
            {count !== null ? ` · ${t.libraryUsedTimes(count)}` : null}
          </Text>
        </View>
        <View style={local.libraryEnergy}>
          <Text style={[styles.body, styles.numbers]}>
            {kcal === null ? t.unavailable : nutrientValue(kcal, locale, "kcal")}
          </Text>
          <Text style={styles.meta}>
            {measure
              ? `${displayAmount(measure.amount, locale)} ${measure.unit}`
              : t[bases[food.nutrition.basis]]}
          </Text>
        </View>
      </Pressable>
      <View style={[styles.row, local.libraryActions]}>
        {favorite !== null && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={favorite ? t.removeFavorite(food.name) : t.addFavorite(food.name)}
            accessibilityState={{ selected: favorite }}
            onPress={onFavorite}
            style={({ pressed }) => [styles.iconButton, local.favorite, pressed && styles.pressed]}
          >
            <Text style={[styles.icon, local.favoriteGlyph, favorite && local.favoriteSelected]}>
              {favorite ? "★" : "☆"}
            </Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.editCustomFoodName(food.name)}
          onPress={onEdit}
          style={styles.action}
        >
          <Text style={styles.actionText}>{t.editCustomFood}</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function CustomFoodList({
  t,
  locale,
  date,
  foods,
  onBack,
  onCreate,
  onEdit,
  onPick,
  onRetry,
  favorites,
  recipes,
  savedMeals,
  syncNotice,
  browse,
  match,
}: {
  t: Strings;
  locale: string;
  date: string;
  foods: readonly Food[] | null;
  onBack: () => void;
  onCreate: () => void;
  onEdit: (food: Food) => void;
  onPick: (food: Food) => void;
  onRetry: () => void;
  favorites?: ReactNode;
  recipes?: ReactNode;
  savedMeals?: ReactNode;
  syncNotice: ReactNode;
  browse?: {
    section: FoodLibrarySection;
    query: string;
    sort: FoodLibrarySort;
    onSection: (section: FoodLibrarySection) => void;
    onQuery: (query: string) => void;
    onSort: (sort: FoodLibrarySort) => void;
    favoriteKeys: ReadonlySet<string> | null;
    onFavoriteChange: (id: FoodId, enabled: boolean) => void;
    usage: ReadonlyMap<string, number> | null;
  };
  match?: (name: string) => boolean;
}) {
  const search = useRef<ComponentRef<typeof TextInput>>(null);
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const [favoriteError, setFavoriteError] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const stackedSort = width < 350 || fontScale > 1.2;
  const sort = browse?.sort ?? "name";
  const usage = browse?.usage ?? null;
  const ordered = foods && orderLibraryFoods(foods, locale, sort === "usage" ? usage : null, match);
  const custom = (
    <>
      {ordered === null && (
        <Notice text={t.myFoodsError} action={{ label: t.retry, onPress: onRetry }} />
      )}
      {ordered?.length === 0 && <Notice text={match ? t.libraryNoMatches : t.noCustomFoods} />}
      {ordered && ordered.length > 0 && browse?.favoriteKeys === null && (
        <Notice text={t.favoriteListError} action={{ label: t.retry, onPress: onRetry }} />
      )}
      {browse &&
        ordered &&
        ordered.length > 0 &&
        (usage === null ? (
          <Notice text={t.libraryUsageError} action={{ label: t.retry, onPress: onRetry }} />
        ) : (
          <>
            <View style={[styles.row, local.sortLine, stackedSort && local.stackedSortLine]}>
              <View style={!stackedSort && styles.stretch}>
                <Text style={styles.meta}>
                  {t.libraryFoodCount(ordered.length, displayNumber(ordered.length, locale))}
                </Text>
                <Text style={styles.meta}>{t.libraryUsageWindow}</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.librarySort(
                  sort === "usage" ? t.libraryMostUsed : t.libraryByName,
                )}
                accessibilityState={{ expanded: sortOpen }}
                accessibilityActions={[{ name: sortOpen ? "collapse" : "expand" }]}
                onAccessibilityAction={({ nativeEvent: { actionName } }) => {
                  if (actionName === "expand") setSortOpen(true);
                  if (actionName === "collapse") setSortOpen(false);
                }}
                style={[styles.action, stackedSort && local.stackedSortButton]}
                onPress={() => setSortOpen((open) => !open)}
              >
                <Text style={styles.actionText}>
                  {sort === "usage" ? t.libraryMostUsed : t.libraryByName} ⌄
                </Text>
              </Pressable>
            </View>
            {sortOpen && (
              <View accessibilityRole="radiogroup" style={local.sortOptions}>
                {(
                  [
                    ["usage", t.libraryMostUsed],
                    ["name", t.libraryByName],
                  ] as const
                ).map(([value, label]) => (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: sort === value }}
                    style={[local.tab, sort === value && local.selected]}
                    onPress={() => {
                      browse.onSort(value);
                      setSortOpen(false);
                    }}
                  >
                    <Text style={[local.tabLabel, sort === value && local.selectedText]}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
          </>
        ))}
      {browse && favoriteError && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>
          {t.favoriteError}
        </Text>
      )}
      {ordered?.map((food) => {
        if (browse) {
          const favorite = browse.favoriteKeys?.has(foodKey(food.id)) ?? null;
          return (
            <LibraryFoodCard
              key={food.id.sourceId}
              food={food}
              locale={locale}
              t={t}
              favorite={favorite}
              uses={usage ? (usage.get(food.id.sourceId) ?? 0) : null}
              onOpen={() => onPick(food)}
              onEdit={() => onEdit(food)}
              onFavorite={() => {
                try {
                  browse.onFavoriteChange(food.id, !favorite);
                  setFavoriteError(false);
                } catch {
                  setFavoriteError(true);
                }
              }}
            />
          );
        }
        return (
          <View key={food.id.sourceId} style={[styles.card, styles.row]}>
            <Pressable
              accessibilityRole="button"
              accessibilityHint={t.addFood}
              style={[styles.stretch, { minHeight: 44, justifyContent: "center" }]}
              onPress={() => onPick(food)}
            >
              <Text style={styles.title}>{food.name}</Text>
              <Text style={styles.meta}>
                {nutrientValue(food.nutrition.nutrients.kcal, locale, "kcal")} ·{" "}
                {t[bases[food.nutrition.basis]]}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.editCustomFoodName(food.name)}
              onPress={() => onEdit(food)}
              style={styles.action}
            >
              <Text style={styles.actionText}>{t.editCustomFood}</Text>
            </Pressable>
          </View>
        );
      })}
    </>
  );
  const groups = { custom, favorites, recipes, savedMeals };
  const tabs: { id: FoodLibrarySection; label: string }[] = [
    { id: "custom", label: t.libraryMine },
    { id: "recipes", label: t.recipes },
    { id: "savedMeals", label: t.libraryMeals },
    { id: "favorites", label: t.favorites },
  ];

  function changeQuery(query: string) {
    browse?.onQuery(query);
    setSortOpen(false);
    list.current?.scrollTo({ y: 0, animated: false });
  }

  return (
    <>
      {browse ? (
        <>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[styles.title, styles.stretch]}>
              {t.foods}
            </Text>
            {foods && <IconButton label={t.createCustomFood} glyph="+" onPress={onCreate} />}
          </View>
          <View style={local.search}>
            <TextInput
              ref={search}
              accessibilityLabel={t.searchLibrary}
              placeholder={t.searchLibrary}
              placeholderTextColor={colors.muted}
              style={[styles.body, styles.stretch, local.query]}
              value={browse.query}
              onChangeText={changeQuery}
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
            />
            {browse.query !== "" && (
              <IconButton
                glyph="×"
                label={t.clearSearch}
                onPress={() => {
                  changeQuery("");
                  search.current?.focus();
                }}
              />
            )}
          </View>
          <View accessibilityRole="tablist" style={local.tabs}>
            {tabs.map(({ id, label }) => (
              <Pressable
                key={id}
                accessibilityRole="tab"
                accessibilityState={{ selected: id === browse.section }}
                onPress={() => {
                  setSortOpen(false);
                  browse.onSection(id);
                }}
                style={[local.tab, id === browse.section && local.selected]}
              >
                <Text style={[local.tabLabel, id === browse.section && local.selectedText]}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : (
        <DetailHeader title={t.myFoods} subtitle={date} back={t.back} onBack={onBack} />
      )}
      <ScrollView
        key={browse?.section}
        ref={list}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {browse ? (
          <>
            {syncNotice}
            {groups[browse.section]}
          </>
        ) : (
          <>
            {favorites}
            {favorites && (
              <Text accessibilityRole="header" style={styles.title}>
                {t.customFoods}
              </Text>
            )}
            {custom}
            {recipes}
            {savedMeals}
          </>
        )}
      </ScrollView>
      {!browse && ordered !== null && (
        <View style={styles.footer}>
          <PrimaryButton title={t.createCustomFood} onPress={onCreate} />
        </View>
      )}
    </>
  );
}

const local = StyleSheet.create({
  sortLine: { justifyContent: "space-between", gap: 8 },
  stackedSortLine: { flexDirection: "column", alignItems: "stretch", gap: 2 },
  stackedSortButton: { alignSelf: "flex-end", maxWidth: "100%" },
  sortOptions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 },
  libraryCard: { borderRadius: 18, padding: 12, gap: 6 },
  librarySummary: { minHeight: 44, flexWrap: "wrap", justifyContent: "space-between" },
  libraryName: { flexGrow: 1, flexBasis: 130, gap: 2 },
  libraryEnergy: { alignItems: "flex-end", gap: 2 },
  libraryActions: { justifyContent: "flex-end", flexWrap: "wrap", gap: 4 },
  favorite: { backgroundColor: colors.field },
  favoriteGlyph: { color: colors.muted },
  favoriteSelected: { color: colors.accent },
  search: {
    marginHorizontal: 16,
    marginTop: 8,
    minHeight: 46,
    paddingLeft: 16,
    paddingRight: 4,
    borderRadius: 23,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
  },
  query: { minWidth: 0, minHeight: 46 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 16, paddingTop: 12 },
  tab: {
    maxWidth: "100%",
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 22,
    paddingHorizontal: 12,
  },
  tabLabel: { ...fontFace("600"), color: colors.text, fontSize: 13, textAlign: "center" },
  selected: { backgroundColor: colors.text, borderColor: colors.text },
  selectedText: { ...fontFace("700"), color: colors.background },
});
