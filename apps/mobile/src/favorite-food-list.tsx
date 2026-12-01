import type { CatalogDatabase } from "@edo/catalog-import/bls-search";
import type { Food, FoodId } from "@edo/core";
import type { DiaryStore, PackagedFoodCache } from "@edo/storage";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { foodKey, resolveFavoriteFoods } from "./favorite-foods";
import { libraryFoodReferenceDisplay, libraryFoodSource } from "./food-library";
import type { Language, Strings } from "./strings";
import { Notice, nutrientValue, styles } from "./ui";

export function FavoriteFoodList({
  t,
  locale,
  ids,
  localFoods,
  recipeFoods,
  catalog,
  cache,
  diary,
  today,
  language,
  match,
  onPick,
  onRemove,
  onRetry,
}: {
  t: Strings;
  locale: string;
  ids: readonly FoodId[];
  localFoods: readonly Food[] | null;
  recipeFoods: readonly Food[] | null;
  catalog: CatalogDatabase | "error" | null;
  cache: PackagedFoodCache | "error" | null;
  diary: Pick<DiaryStore, "listMeals">;
  today: string;
  language: Language;
  match?: (name: string) => boolean;
  onPick: (food: Food) => void;
  onRemove: (id: FoodId) => void;
  onRetry: (provider: FoodId["provider"]) => void;
}) {
  const [error, setError] = useState(false);
  const [result, setResult] = useState<{
    ids: readonly FoodId[];
    localFoods: readonly Food[] | null;
    recipeFoods: readonly Food[] | null;
    catalog: CatalogDatabase | "error" | null;
    cache: PackagedFoodCache | "error" | null;
    diary: Pick<DiaryStore, "listMeals">;
    today: string;
    language: Language;
    blsPending: boolean;
    resolved: Awaited<ReturnType<typeof resolveFavoriteFoods>>;
  } | null>(null);
  useEffect(() => {
    if (!ids.length) return;
    let active = true;
    function publish(resolved: NonNullable<typeof result>["resolved"], blsPending: boolean) {
      if (active)
        setResult({
          ids,
          localFoods,
          recipeFoods,
          catalog,
          cache,
          diary,
          today,
          language,
          blsPending,
          resolved,
        });
    }
    void resolveFavoriteFoods({
      ids,
      localFoods: [...(localFoods ?? []), ...(recipeFoods ?? [])],
      catalog: catalog === "error" ? null : catalog,
      cache: cache === "error" ? null : cache,
      language,
      accessedAt: Date.now(),
      recentDiary: { diary, today },
      onWhileBlsLoads: (available) => publish(available, true),
    }).then((resolved) => publish(resolved, false));
    return () => {
      active = false;
    };
  }, [ids, localFoods, recipeFoods, catalog, cache, diary, today, language]);

  if (!ids.length) return null;
  const ready =
    result?.ids === ids &&
    result.localFoods === localFoods &&
    result.recipeFoods === recipeFoods &&
    result.catalog === catalog &&
    result.cache === cache &&
    result.diary === diary &&
    result.today === today &&
    result.language === language;
  const showCacheRetry =
    ready &&
    (cache === "error" || result.resolved.packagedCacheFailed) &&
    result.resolved.fromDiary.size > 0 &&
    ids.every((id) => id.provider !== "open-food-facts" || result.resolved.byId.has(foodKey(id)));
  const listed =
    ready && match
      ? ids.filter((id) => {
          const food = result.resolved.byId.get(foodKey(id));
          return !food || match(food.name);
        })
      : ids;
  function missingState(id: FoodId) {
    const source =
      id.provider === "bls" ? catalog : id.provider === "open-food-facts" ? cache : undefined;
    if (source === null || (id.provider === "bls" && result?.blsPending)) return "loading";
    const localSource = id.sourceId.startsWith("recipe:") ? recipeFoods : localFoods;
    if (
      source === "error" ||
      result?.resolved.failedProviders.has(id.provider) ||
      (id.provider === "local" && localSource === null)
    ) {
      return "error";
    }
    return "unavailable";
  }
  const noVisibleMatchOrNotice =
    ready &&
    match &&
    !listed.some(
      (id) => result.resolved.byId.has(foodKey(id)) || missingState(id) !== "unavailable",
    );
  // The cache can supply a different title from the diary's snapshot.
  const waitingForPackagedTitles =
    ready &&
    match &&
    cache === null &&
    [...result.resolved.fromDiary].some((key) => {
      const food = result.resolved.byId.get(key);
      return food && !match(food.name);
    });
  const waitingForFavorite =
    ready &&
    listed.some((id) => !result.resolved.byId.has(foodKey(id)) && missingState(id) === "loading");
  const noTitleMatches = noVisibleMatchOrNotice && !showCacheRetry && !waitingForPackagedTitles;
  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>
        {t.favorites}
      </Text>
      {(!ready || waitingForPackagedTitles || waitingForFavorite) && (
        <Notice text={t.loading} pending />
      )}
      {noTitleMatches && <Notice text={t.libraryNoMatches} />}
      {showCacheRetry && (
        <Notice
          text={t.favoriteCacheUnavailable}
          action={{ label: t.retry, onPress: () => onRetry("open-food-facts") }}
        />
      )}
      {ready &&
        listed.map((id) => {
          const key = foodKey(id);
          const food = result.resolved.byId.get(key);
          const state = food ? "available" : missingState(id);
          if (state === "loading") return null;
          if (state === "error") {
            return (
              <Notice
                key={key}
                text={t.favoriteReadError(id.sourceId)}
                action={{ label: t.retry, onPress: () => onRetry(id.provider) }}
              />
            );
          }
          const name = food?.name ?? t.unavailableFavorite(id.sourceId);
          const reference = food ? libraryFoodReferenceDisplay(food.nutrition, locale, t) : null;
          return (
            <View key={key} style={[styles.card, styles.row]}>
              {food ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityHint={t.addFood}
                  style={[
                    styles.action,
                    styles.stretch,
                    { alignItems: "flex-start", paddingHorizontal: 0 },
                  ]}
                  onPress={() => onPick(food)}
                >
                  <Text style={styles.title}>{name}</Text>
                  {reference && (
                    <Text style={styles.meta}>
                      {libraryFoodSource(food, t)} · {reference.quantity} ·{" "}
                      {reference.kcal === null
                        ? t.unavailable
                        : nutrientValue(reference.kcal, locale, "kcal")}
                    </Text>
                  )}
                  {result.resolved.fromDiary.has(key) && (
                    <Text style={styles.meta}>{t.favoriteFromDiary}</Text>
                  )}
                </Pressable>
              ) : (
                <Text style={[styles.meta, styles.stretch]}>{name}</Text>
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.removeFavorite(name)}
                onPress={() => {
                  try {
                    onRemove(id);
                    setError(false);
                  } catch {
                    setError(true);
                  }
                }}
                style={[styles.action, { minWidth: 44 }]}
              >
                <Text style={styles.actionText}>★</Text>
              </Pressable>
            </View>
          );
        })}
      {error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {t.favoriteError}
        </Text>
      )}
    </>
  );
}
