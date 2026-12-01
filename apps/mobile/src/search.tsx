import { searchBls } from "@edo/catalog-import/bls-search";
import type { Food } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import type { SQLiteDatabase } from "expo-sqlite";
import { type ComponentRef, type ReactElement, useEffect, useRef, useState } from "react";
import {
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openFoodFactsLicenseUrl } from "./barcode";
import { BarcodeShortcut } from "./barcode-shortcut";
import { SourceLink } from "./catalog-source-link";
import { foodKey } from "./favorite-foods";
import {
  type FoodSearchScope,
  libraryFoodReferenceDisplay,
  libraryFoodSource,
  matchLibraryName,
} from "./food-library";
import { searchCachedPackagedFoods } from "./packaged-food-search";
import type { Language, Strings } from "./strings";
import { colors, displayNumber, fontFace, IconButton, Notice, styles } from "./ui";
import { usdaAfterConfirmedMiss } from "./usda-fallback";

function stackSearchContent(width: number, fontScale: number) {
  return width < 500 && fontScale >= 1.5;
}

export function SearchScreen({
  t,
  locale,
  language,
  subtitle,
  catalog,
  query,
  onQuery,
  scope,
  recentFoods,
  personalFoods,
  personalRecipes,
  personalFoodError,
  recipeError,
  onPersonalFoodRetry,
  onScopeChange,
  onRecentRetry,
  packagedCache,
  onPackagedCacheRetry,
  onBarcode,
  onMyFoods,
  onCreateFood,
  onQuickKcal,
  onCatalogRetry,
  onPick,
  onPickRecent,
  onBack,
}: {
  t: Strings;
  locale: string;
  language: Language;
  subtitle: string;
  catalog: SQLiteDatabase | "error" | null;
  query: string;
  onQuery: (query: string) => void;
  scope: FoodSearchScope;
  recentFoods: readonly Food[] | null;
  personalFoods: readonly Food[];
  personalRecipes: readonly Food[];
  personalFoodError: boolean;
  recipeError: boolean;
  onPersonalFoodRetry: () => void;
  onScopeChange: (scope: FoodSearchScope) => void;
  onRecentRetry: () => void;
  packagedCache: PackagedFoodCache | "error" | null;
  onPackagedCacheRetry?: () => void;
  onBarcode: () => void;
  onMyFoods: () => void;
  onCreateFood: () => void;
  onQuickKcal: () => void;
  onCatalogRetry: () => void;
  onPick: (food: Food) => void;
  onPickRecent: (food: Food) => void;
  onBack: () => void;
}) {
  const [credit, setCredit] = useState(false);
  const [focused, setFocused] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardVisible(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardVisible(false));
    setKeyboardVisible(Keyboard.isVisible());
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const { width, fontScale } = useWindowDimensions();
  const { top } = useSafeAreaInsets();
  const largeText = stackSearchContent(width, fontScale);
  const compactControls = largeText && keyboardVisible;
  // Leave enough room for the longest localized word alongside the icon.
  const stackFoodActions = width < Math.max(304, 296 * fontScale);
  const actionStyle = [local.createAction, !stackFoodActions && local.sideAction];
  const searchInput = useRef<ComponentRef<typeof TextInput>>(null);
  const scopes: { id: FoodSearchScope; label: string }[] = [
    { id: "all", label: t.searchAll },
    { id: "recent", label: t.searchRecent },
    { id: "custom", label: t.myFoods },
    { id: "recipes", label: t.recipes },
  ];
  const scopeControls = (
    <View
      accessibilityRole="tablist"
      style={[local.scopes, compactControls && local.singleRowControls]}
    >
      {scopes.map(({ id, label }) => (
        <Pressable
          key={id}
          accessibilityRole="tab"
          accessibilityState={{ selected: scope === id }}
          onPress={() => {
            setCredit(false);
            onScopeChange(id);
          }}
          style={[local.scope, scope === id && local.selectedScope]}
        >
          <Text style={[local.actionLabel, scope === id && local.selectedLabel]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
  const sourceActions = (
    <View style={[local.links, compactControls && local.singleRowControls]}>
      <Pressable accessibilityRole="button" style={styles.action} onPress={onMyFoods}>
        <Text style={styles.actionText}>{t.searchManageLibrary}</Text>
      </Pressable>
      <Pressable
        accessibilityLabel={credit ? t.closeSource : t.source}
        accessibilityRole="button"
        accessibilityState={{ expanded: credit }}
        onPress={() => {
          Keyboard.dismiss();
          setCredit(!credit);
        }}
        style={styles.action}
      >
        <Text style={styles.actionText}>{t.source}</Text>
      </Pressable>
    </View>
  );
  const matchRecent = scope === "recent" ? matchLibraryName(query, locale) : undefined;
  const saved =
    scope === "custom"
      ? {
          foods: personalFoods,
          error: personalFoodError ? t.myFoodsError : undefined,
          heading: t.myFoods,
          empty: t.noCustomFoods,
        }
      : {
          foods: personalRecipes,
          error: recipeError ? t.recipeReadError : undefined,
          heading: t.recipes,
          empty: t.libraryNoRecipes,
        };
  const allPersonalFoods = [...personalFoods, ...personalRecipes];
  const canSearchPackaged = packagedCache !== null && packagedCache !== "error";
  const canSearchCatalog = (catalog !== null && catalog !== "error") || canSearchPackaged;
  const showOpenFoodFactsCredit =
    canSearchPackaged ||
    (scope === "recent" && recentFoods?.some(({ id }) => id.provider === "open-food-facts"));
  const foodActions = (
    <View style={[local.foodActions, stackFoodActions && local.stackedFoodActions]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t.createCustomFood}
        onPress={onCreateFood}
        style={({ pressed }) => [actionStyle, pressed && styles.pressed]}
      >
        <Text allowFontScaling={false} style={local.createIcon}>
          +
        </Text>
        <Text style={[local.actionLabel, local.createLabel]}>{t.createCustomFood}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t.quickKcal}
        onPress={onQuickKcal}
        style={({ pressed }) => [actionStyle, pressed && styles.pressed]}
      >
        <Image
          source={require("../assets/search/quick-kcal-flame.png")}
          accessible={false}
          importantForAccessibility="no"
          style={local.quickKcalIcon}
        />
        <Text style={[local.actionLabel, local.createLabel]}>{t.quickKcal}</Text>
      </Pressable>
    </View>
  );
  const allSourceNotices = (
    <>
      {(personalFoodError || recipeError) && (
        <Notice
          text={t.searchPersonalError}
          action={{ label: t.retry, onPress: onPersonalFoodRetry }}
        />
      )}
      {onPackagedCacheRetry && (
        <Notice
          text={t.favoriteCacheUnavailable}
          action={{ label: t.retry, onPress: onPackagedCacheRetry }}
        />
      )}
      {(!canSearchCatalog || !query.trim()) && (catalog === null || packagedCache === null) && (
        <Notice text={t.loading} pending />
      )}
      {catalog === "error" && (
        <Notice text={t.catalogError} action={{ label: t.retry, onPress: onCatalogRetry }} />
      )}
    </>
  );
  const standaloneActions = (
    <ScrollView contentContainerStyle={local.createContainer} keyboardShouldPersistTaps="handled">
      {scope === "all" && allSourceNotices}
      {foodActions}
    </ScrollView>
  );

  const content = (
    <>
      <View style={styles.header}>
        <IconButton label={t.back} glyph="×" onPress={onBack} />
        <View style={[local.title, largeText && local.largeTextTitle]}>
          <Text accessibilityRole="header" style={styles.title}>
            {t.addFood}
          </Text>
          <Text style={[styles.meta, !largeText && local.centeredSubtitle]}>{subtitle}</Text>
        </View>
        {!largeText && <View style={local.headerSpacer} />}
      </View>
      <View style={local.controls}>
        <View style={local.searchRow}>
          <View style={[local.searchField, focused && local.searchFocused]}>
            <View style={local.lens} importantForAccessibility="no">
              <View style={local.lensCircle} />
              <View style={local.lensHandle} />
            </View>
            <TextInput
              ref={searchInput}
              accessibilityLabel={t.search}
              placeholder={t.searchPlaceholder}
              placeholderTextColor={colors.muted}
              value={query}
              onChangeText={(value) => {
                setCredit(false);
                onQuery(value);
              }}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              maxLength={120}
              autoCorrect={false}
              returnKeyType="search"
              style={local.search}
            />
            {query !== "" && (
              <Pressable
                accessibilityLabel={t.clearSearch}
                accessibilityRole="button"
                onPress={() => {
                  setCredit(false);
                  onQuery("");
                  searchInput.current?.focus();
                }}
                style={local.clear}
              >
                <Text style={local.clearText}>×</Text>
              </Pressable>
            )}
          </View>
          <BarcodeShortcut label={t.scanBarcode} onPress={onBarcode} />
        </View>
        {compactControls ? (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            style={local.compactControls}
            contentContainerStyle={local.compactControlContent}
          >
            {scopeControls}
            {sourceActions}
          </ScrollView>
        ) : (
          <>
            {scopeControls}
            {sourceActions}
          </>
        )}
      </View>
      {credit ? (
        <ScrollView style={styles.stretch} contentContainerStyle={local.results}>
          <View style={styles.card}>
            <Text style={styles.body}>{t.credit}</Text>
            <Text style={styles.meta}>{t.creditChanges}</Text>
            <SourceLink
              uri="https://doi.org/10.25826/Data20251217-134202-0"
              title="DOI 10.25826/Data20251217-134202-0"
            />
            <SourceLink uri="https://creativecommons.org/licenses/by/4.0/" title="CC BY 4.0" />
            <Text style={styles.body}>USDA FoodData Central</Text>
            <SourceLink uri="https://fdc.nal.usda.gov/download-datasets/" title={t.usdaCatalogs} />
            <SourceLink uri="https://creativecommons.org/publicdomain/zero/1.0/" title="CC0 1.0" />
            {showOpenFoodFactsCredit && (
              <>
                <Text style={styles.body}>{t.openFoodFactsCredit}</Text>
                <SourceLink uri={openFoodFactsLicenseUrl} title={t.openFoodFactsLicense} />
              </>
            )}
          </View>
        </ScrollView>
      ) : scope === "recent" ? (
        recentFoods === null ? (
          <>
            <Notice
              text={t.searchRecentError}
              action={{ label: t.retry, onPress: onRecentRetry }}
            />
            {standaloneActions}
          </>
        ) : (
          <FoodResults
            key={query.trim()}
            foods={matchRecent ? recentFoods.filter(({ name }) => matchRecent(name)) : recentFoods}
            heading={t.searchRecent}
            empty={matchRecent ? t.noResults : t.searchRecentEmpty}
            t={t}
            locale={locale}
            onPick={onPickRecent}
            footer={foodActions}
          />
        )
      ) : scope === "custom" || scope === "recipes" ? (
        <>
          {saved.error && (
            <Notice text={saved.error} action={{ label: t.retry, onPress: onPersonalFoodRetry }} />
          )}
          <FoodResults
            key={`${scope}:${query.trim()}`}
            foods={saved.foods}
            heading={saved.heading}
            empty={saved.error ? undefined : query.trim() !== "" ? t.noResults : saved.empty}
            t={t}
            locale={locale}
            onPick={onPick}
            footer={foodActions}
          />
        </>
      ) : canSearchCatalog ? (
        <Results
          key={`${language}:${query.trim()}`}
          catalog={catalog}
          packagedCache={packagedCache}
          t={t}
          locale={locale}
          language={language}
          query={query.trim()}
          personalFoods={allPersonalFoods}
          personalAvailable={!personalFoodError && !recipeError}
          onPick={onPick}
          notices={allSourceNotices}
          footer={foodActions}
        />
      ) : allPersonalFoods.length > 0 ? (
        <FoodResults
          key={query.trim()}
          foods={[]}
          personalFoods={allPersonalFoods}
          heading={t.databaseFoods}
          t={t}
          locale={locale}
          onPick={onPick}
          notices={allSourceNotices}
          footer={foodActions}
        />
      ) : (
        standaloneActions
      )}
    </>
  );
  return Platform.OS === "android" ? (
    <KeyboardAvoidingView
      behavior={largeText ? "padding" : undefined}
      keyboardVerticalOffset={top}
      style={styles.stretch}
    >
      {content}
    </KeyboardAvoidingView>
  ) : (
    content
  );
}

function Results({
  catalog,
  packagedCache,
  t,
  locale,
  language,
  query,
  personalFoods,
  personalAvailable,
  onPick,
  notices,
  footer,
}: {
  catalog: SQLiteDatabase | "error" | null;
  packagedCache: PackagedFoodCache | "error" | null;
  t: Strings;
  locale: string;
  language: Language;
  query: string;
  personalFoods: readonly Food[];
  personalAvailable: boolean;
  onPick: (food: Food) => void;
  notices: ReactElement;
  footer: ReactElement;
}) {
  const db = catalog === "error" ? null : catalog;
  const cache = packagedCache === "error" ? null : packagedCache;
  const [blsResult, setBlsResult] = useState<{
    db: SQLiteDatabase;
    query: string;
    language: Language;
    attempt: number;
    foods: Food[] | null;
  }>();
  const [cachedResult, setCachedResult] = useState<{
    cache: PackagedFoodCache;
    query: string;
    attempt: number;
    foods: Food[] | null;
  }>();
  const [attempt, setAttempt] = useState(0);
  const [cacheAttempt, setCacheAttempt] = useState(0);

  useEffect(() => {
    if (!query || !cache) return;
    const timer = setTimeout(() => {
      const foods = searchCachedPackagedFoods(cache, query);
      setCachedResult({ cache, query, attempt: cacheAttempt, foods });
    }, 150);
    return () => clearTimeout(timer);
  }, [cache, query, cacheAttempt]);

  useEffect(() => {
    if (!query || !db) return;
    let current = true;
    const timer = setTimeout(() => {
      void searchBls(db, query, language)
        .catch(() => null)
        .then((foods) => {
          if (current) setBlsResult({ db, query, language, attempt, foods });
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [db, query, language, attempt]);

  if (!query) {
    return (
      <ScrollView contentContainerStyle={local.createContainer} keyboardShouldPersistTaps="handled">
        {notices}
        {footer}
      </ScrollView>
    );
  }
  const bls =
    catalog === "error"
      ? null
      : db &&
          blsResult?.db === db &&
          blsResult.query === query &&
          blsResult.language === language &&
          blsResult.attempt === attempt
        ? blsResult.foods
        : undefined;
  const cached =
    packagedCache === "error"
      ? null
      : cache &&
          cachedResult?.cache === cache &&
          cachedResult.query === query &&
          cachedResult.attempt === cacheAttempt
        ? cachedResult.foods
        : undefined;
  const fallback = usdaAfterConfirmedMiss(query, language, {
    bls,
    packaged: cached,
    personal: personalAvailable ? personalFoods : null,
  });
  return (
    <FoodResults
      key={query}
      foods={[...(bls ?? []), ...(cached ?? []), ...fallback]}
      personalFoods={personalFoods}
      heading={fallback.length > 0 ? t.usdaFallback : t.databaseFoods}
      empty={bls && cached && personalAvailable ? t.noResults : undefined}
      t={t}
      locale={locale}
      onPick={onPick}
      notices={
        <>
          {notices}
          {(bls === undefined || cached === undefined) && <Notice text={t.loading} pending />}
          {db && bls === null && (cached?.length ?? 0) === 0 && (
            <Notice
              text={t.searchError}
              action={{ label: t.retry, onPress: () => setAttempt((attempt) => attempt + 1) }}
            />
          )}
          {cache && cached === null && (
            <Notice
              text={t.packagedCacheSearchError}
              action={{ label: t.retry, onPress: () => setCacheAttempt((attempt) => attempt + 1) }}
            />
          )}
        </>
      }
      footer={footer}
    />
  );
}

function FoodResults({
  foods,
  personalFoods = [],
  heading,
  empty,
  t,
  locale,
  onPick,
  notices,
  footer,
}: {
  foods: readonly Food[];
  personalFoods?: readonly Food[];
  heading: string;
  empty?: string;
  t: Strings;
  locale: string;
  onPick: (food: Food) => void;
  notices?: ReactElement;
  footer: ReactElement;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = stackSearchContent(width, fontScale);
  const sections = [
    { key: "personal", title: t.searchPersonalFoods, data: personalFoods },
    { key: "catalog", title: heading, data: foods },
  ].filter(({ data }) => data.length > 0);
  return (
    <SectionList
      testID="edo-add-food-results"
      sections={sections}
      keyExtractor={(food) => foodKey(food.id)}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={stacked ? "none" : "on-drag"}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={local.results}
      ListHeaderComponent={notices}
      ListFooterComponent={<View style={local.resultsFooter}>{footer}</View>}
      renderSectionHeader={({ section }) => (
        <View
          style={[
            local.groupTitle,
            section.key === "catalog" && personalFoods.length > 0 && local.separatedGroup,
          ]}
        >
          <Text accessibilityRole="header" style={local.groupText}>
            {section.title}
          </Text>
        </View>
      )}
      ListEmptyComponent={empty ? <Notice text={empty} /> : undefined}
      renderItem={({ item, index, section }) => {
        const { kcal, quantity } = libraryFoodReferenceDisplay(item.nutrition, locale, t);
        const energy = kcal === null ? null : displayNumber(kcal, locale, 0);
        const source = libraryFoodSource(item, t);
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}, ${source}, ${energy === null ? t.unavailable : `${energy} kcal`}, ${quantity}`}
            onPress={() => onPick(item)}
            style={({ pressed }) => [
              styles.row,
              local.result,
              stacked && local.stackedResult,
              index === section.data.length - 1 && local.finalResult,
              pressed && styles.pressed,
            ]}
          >
            <View style={stacked ? local.fullResultName : styles.stretch}>
              <Text style={local.name}>{item.name}</Text>
              <Text style={styles.meta}>
                {source} · {quantity}
              </Text>
            </View>
            <Text
              style={[
                energy === null ? styles.meta : styles.body,
                local.energy,
                stacked && local.stackedEnergy,
              ]}
            >
              {energy === null ? (
                t.unavailable
              ) : (
                <>
                  <Text style={styles.numbers}>{energy}</Text>
                  <Text style={styles.meta}> kcal</Text>
                </>
              )}
            </Text>
            <View
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
              style={local.pick}
            >
              <Text style={local.plus}>+</Text>
            </View>
          </Pressable>
        );
      }}
    />
  );
}

const local = StyleSheet.create({
  title: { flex: 1, alignItems: "center", gap: 3 },
  centeredSubtitle: { textAlign: "center" },
  largeTextTitle: { alignItems: "flex-start" },
  headerSpacer: { width: 44 },
  controls: { paddingHorizontal: 16, paddingTop: 12, gap: 12 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchField: {
    flex: 1,
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: 28,
    backgroundColor: colors.surface,
    paddingLeft: 14,
  },
  searchFocused: { borderColor: colors.accent },
  search: {
    ...fontFace(),
    flex: 1,
    minWidth: 0,
    minHeight: 46,
    paddingHorizontal: 10,
    color: colors.text,
    fontSize: 16,
  },
  lens: { width: 17, height: 17 },
  lensCircle: { width: 13, height: 13, borderRadius: 7, borderWidth: 2, borderColor: colors.muted },
  lensHandle: {
    position: "absolute",
    width: 7,
    height: 2,
    right: 0,
    bottom: 2,
    borderRadius: 1,
    backgroundColor: colors.muted,
    transform: [{ rotate: "45deg" }],
  },
  clear: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  clearText: { color: colors.muted, fontSize: 22, lineHeight: 26 },
  scope: {
    minHeight: 44,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingHorizontal: 12,
    maxWidth: "100%",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
  },
  scopes: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  compactControls: { flexGrow: 0, flexShrink: 0 },
  compactControlContent: { alignItems: "center", gap: 8 },
  singleRowControls: { flexWrap: "nowrap" },
  selectedScope: { backgroundColor: colors.text, borderColor: colors.text },
  selectedLabel: { color: colors.background },
  actionLabel: { ...fontFace("600"), color: colors.text, fontSize: 14 },
  createContainer: { paddingHorizontal: 16, paddingTop: 16 },
  links: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  foodActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stackedFoodActions: { flexDirection: "column", flexWrap: "nowrap" },
  sideAction: { flexGrow: 1, flexBasis: 0, minWidth: 132 },
  createAction: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 18,
    borderColor: colors.border,
    borderStyle: "dashed",
    borderWidth: 1,
  },
  createIcon: { color: colors.text, fontSize: 20 },
  quickKcalIcon: { width: 16, height: 16 },
  createLabel: { flexShrink: 1, textAlign: "center" },
  results: { padding: 16 },
  separatedGroup: { marginTop: 14 },
  resultsFooter: { marginTop: 14 },
  groupTitle: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 7,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    backgroundColor: colors.surface,
  },
  groupText: { ...fontFace("700"), color: colors.muted, fontSize: 13, flexShrink: 1 },
  result: {
    minHeight: 66,
    backgroundColor: colors.surface,
    paddingVertical: 9,
    paddingHorizontal: 16,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.field,
  },
  stackedResult: { flexWrap: "wrap", justifyContent: "space-between" },
  fullResultName: { width: "100%" },
  finalResult: { borderBottomLeftRadius: 20, borderBottomRightRadius: 20 },
  name: { ...fontFace("600"), color: colors.text, fontSize: 16, marginBottom: 3 },
  energy: { flexShrink: 1, maxWidth: "32%", textAlign: "right" },
  stackedEnergy: { maxWidth: "80%", textAlign: "left" },
  pick: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.field,
    alignItems: "center",
    justifyContent: "center",
  },
  plus: { color: colors.accent, fontSize: 21, lineHeight: 24 },
});
