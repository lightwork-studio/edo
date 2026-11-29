import { searchBls } from "@edo/catalog-import/bls-search";
import { type Food, roundNutritionForDisplay } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import type { SQLiteDatabase } from "expo-sqlite";
import { type ComponentRef, type ReactElement, useEffect, useRef, useState } from "react";
import {
  Image,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { openFoodFactsLicenseUrl } from "./barcode";
import { BarcodeShortcut } from "./barcode-shortcut";
import { SourceLink } from "./catalog-source-link";
import { foodKey } from "./favorite-foods";
import { matchLibraryName } from "./food-library";
import { searchCachedPackagedFoods } from "./packaged-food-search";
import type { Language, Strings } from "./strings";
import { colors, displayNumber, fontFace, IconButton, Notice, styles } from "./ui";

export function SearchScreen({
  t,
  locale,
  language,
  date,
  catalog,
  query,
  onQuery,
  recentOnly,
  recentFoods,
  personalFoods,
  personalFoodError,
  onPersonalFoodRetry,
  onRecentChange,
  onRecentRetry,
  packagedCache,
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
  date: string;
  catalog: SQLiteDatabase | "error" | null;
  query: string;
  onQuery: (query: string) => void;
  recentOnly: boolean;
  recentFoods: readonly Food[] | null;
  personalFoods: readonly Food[];
  personalFoodError: boolean;
  onPersonalFoodRetry: () => void;
  onRecentChange: (recentOnly: boolean) => void;
  onRecentRetry: () => void;
  packagedCache: PackagedFoodCache | null;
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
  const [probe, setProbe] = useState(0);
  const [printedTrace, setPrintedTrace] = useState<string | null>(null);
  const eventTrace = useRef<string[]>([]);
  const nativeOnly = probe === 5 || probe === 6;
  const { width, fontScale } = useWindowDimensions();
  // Leave enough room for the longest localized word alongside the icon.
  const stackFoodActions = width < Math.max(304, 296 * fontScale);
  const actionStyle = [local.createAction, !stackFoodActions && local.sideAction];
  const searchInput = useRef<ComponentRef<typeof TextInput>>(null);
  const matchRecent = recentOnly ? matchLibraryName(query, locale) : undefined;
  const showOpenFoodFactsCredit =
    packagedCache !== null ||
    (recentOnly && recentFoods?.some(({ id }) => id.provider === "open-food-facts"));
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
  const standaloneActions = <View style={local.createContainer}>{foodActions}</View>;

  return (
    <>
      <View style={styles.header}>
        <IconButton label={t.back} glyph="×" onPress={onBack} />
        <View style={local.title}>
          <Text accessibilityRole="header" style={styles.title}>
            {t.addFood}
          </Text>
          <Text style={styles.meta}>{date}</Text>
        </View>
        <View style={local.headerSpacer} />
      </View>
      <View style={local.controls}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
          {[0, 1, 2, 3, 4, 5, 6, 7].map((mode) => (
            <Pressable
              key={mode}
              accessibilityRole="button"
              onPress={() => {
                searchInput.current?.blur();
                onQuery("");
                setFocused(false);
                setPrintedTrace(null);
                eventTrace.current = [];
                setProbe(mode);
              }}
            >
              <Text style={styles.body}>Probe {mode}</Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() => setPrintedTrace(eventTrace.current.join("|") || "no events")}
          >
            <Text style={styles.body}>Read trace</Text>
          </Pressable>
        </View>
        {printedTrace !== null && <Text style={styles.meta}>Event trace: {printedTrace}</Text>}
        <View style={local.searchRow}>
          <View style={[local.searchField, focused && local.searchFocused]}>
            <View style={local.lens} importantForAccessibility="no">
              <View style={local.lensCircle} />
              <View style={local.lensHandle} />
            </View>
            <TextInput
              key={probe}
              ref={searchInput}
              accessibilityLabel={t.search}
              placeholder={t.searchPlaceholder}
              placeholderTextColor={colors.muted}
              value={nativeOnly ? undefined : query}
              onChange={({ nativeEvent }) =>
                eventTrace.current.push(`change ${nativeEvent.eventCount} ${nativeEvent.text}`)
              }
              onKeyPress={({ nativeEvent }) => eventTrace.current.push(`key ${nativeEvent.key}`)}
              onChangeText={nativeOnly ? undefined : onQuery}
              onFocus={nativeOnly ? undefined : () => setFocused(true)}
              onBlur={nativeOnly ? undefined : () => setFocused(false)}
              maxLength={[0, 1, 2, 6, 7].includes(probe) ? 120 : undefined}
              autoCorrect={[0, 1, 3, 6, 7].includes(probe) ? false : undefined}
              returnKeyType={[0, 2, 3, 6, 7].includes(probe) ? "search" : undefined}
              style={local.search}
            />
            {query !== "" ? (
              <Pressable
                accessibilityLabel={t.clearSearch}
                accessibilityRole="button"
                onPress={() => {
                  onQuery("");
                  searchInput.current?.focus();
                }}
                style={local.clear}
              >
                <Text style={local.clearText}>×</Text>
              </Pressable>
            ) : probe === 7 ? (
              <View style={local.clear} importantForAccessibility="no" />
            ) : null}
          </View>
          <BarcodeShortcut label={t.scanBarcode} onPress={onBarcode} />
        </View>
        <View style={[styles.row, local.actions]}>
          <View accessibilityRole="tablist" style={[styles.row, local.scopes]}>
            {([false, true] as const).map((recent) => (
              <Pressable
                key={recent ? "recent" : "database"}
                accessibilityRole="tab"
                accessibilityState={{ selected: recentOnly === recent }}
                onPress={() => onRecentChange(recent)}
                style={[local.source, recentOnly === recent && local.selectedScope]}
              >
                <Text style={[local.actionLabel, recentOnly === recent && local.selectedLabel]}>
                  {recent ? t.searchRecent : t.searchAll}
                </Text>
              </Pressable>
            ))}
          </View>
          <Pressable accessibilityRole="button" style={local.source} onPress={onMyFoods}>
            <Text style={local.actionLabel}>{t.myFoods}</Text>
          </Pressable>
          <Pressable
            accessibilityLabel={credit ? t.closeSource : t.source}
            accessibilityRole="button"
            accessibilityState={{ expanded: credit }}
            onPress={() => setCredit(!credit)}
            style={local.source}
          >
            <Text style={local.actionLabel}>{t.source}</Text>
          </Pressable>
        </View>
        {credit && (
          <View style={styles.card}>
            <Text style={styles.body}>{t.credit}</Text>
            <Text style={styles.meta}>{t.creditChanges}</Text>
            <SourceLink
              uri="https://doi.org/10.25826/Data20251217-134202-0"
              title="DOI 10.25826/Data20251217-134202-0"
            />
            <SourceLink uri="https://creativecommons.org/licenses/by/4.0/" title="CC BY 4.0" />
            {showOpenFoodFactsCredit && (
              <>
                <Text style={styles.body}>{t.openFoodFactsCredit}</Text>
                <SourceLink uri={openFoodFactsLicenseUrl} title={t.openFoodFactsLicense} />
              </>
            )}
          </View>
        )}
      </View>
      {recentOnly ? (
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
            foods={matchRecent ? recentFoods.filter(({ name }) => matchRecent(name)) : recentFoods}
            heading={t.searchRecent}
            empty={matchRecent ? t.noResults : t.searchRecentEmpty}
            t={t}
            locale={locale}
            onPick={onPickRecent}
            footer={foodActions}
          />
        )
      ) : (
        <>
          {personalFoodError && (
            <Notice
              text={t.searchPersonalError}
              action={{ label: t.retry, onPress: onPersonalFoodRetry }}
            />
          )}
          {catalog === null && <Notice text={t.loading} pending />}
          {catalog === "error" && (
            <Notice text={t.catalogError} action={{ label: t.retry, onPress: onCatalogRetry }} />
          )}
          {(catalog && catalog !== "error") || packagedCache ? (
            <Results
              db={catalog === "error" ? null : catalog}
              packagedCache={packagedCache}
              t={t}
              locale={locale}
              language={language}
              query={query.trim()}
              personalFoods={personalFoods}
              onPick={onPick}
              footer={foodActions}
            />
          ) : personalFoods.length > 0 ? (
            <FoodResults
              key={query.trim()}
              foods={[]}
              personalFoods={personalFoods}
              heading={t.databaseFoods}
              t={t}
              locale={locale}
              onPick={onPick}
              footer={foodActions}
            />
          ) : (
            standaloneActions
          )}
        </>
      )}
    </>
  );
}

const nutritionBasis = {
  "per-100-g": "per100g",
  "per-100-ml": "per100ml",
  "per-portion": "perPortion",
} as const;

function Results({
  db,
  packagedCache,
  t,
  locale,
  language,
  query,
  personalFoods,
  onPick,
  footer,
}: {
  db: SQLiteDatabase | null;
  packagedCache: PackagedFoodCache | null;
  t: Strings;
  locale: string;
  language: Language;
  query: string;
  personalFoods: readonly Food[];
  onPick: (food: Food) => void;
  footer: ReactElement;
}) {
  const [result, setResult] = useState<{
    query: string;
    language: Language;
    attempt: number;
    foods: Food[];
    usedCache: PackagedFoodCache | null;
    usedBls: SQLiteDatabase | null;
    blsFailure: boolean;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!query) return;
    let current = true;
    const timer = setTimeout(() => {
      const cached = searchCachedPackagedFoods(packagedCache, query);
      const bls = db ? searchBls(db, query, language).catch(() => null) : Promise.resolve([]);
      void bls.then((foods) => {
        if (!current) return;
        setResult({
          query,
          language,
          attempt,
          foods: [...(foods ?? []), ...cached],
          usedCache: packagedCache,
          usedBls: db,
          blsFailure: foods === null,
        });
      });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [db, packagedCache, query, language, attempt]);

  if (!query) return <View style={local.createContainer}>{footer}</View>;
  const current =
    result?.query === query &&
    result.language === language &&
    result.attempt === attempt &&
    result.usedBls === db &&
    result.usedCache === packagedCache
      ? result
      : null;
  return (
    <>
      {!current && <Notice text={t.loading} pending />}
      {current?.blsFailure && current.foods.length === 0 && (
        <Notice
          text={t.searchError}
          action={{ label: t.retry, onPress: () => setAttempt((attempt) => attempt + 1) }}
        />
      )}
      <FoodResults
        key={query}
        foods={current?.foods ?? []}
        personalFoods={personalFoods}
        heading={t.databaseFoods}
        empty={current && !current.blsFailure ? t.noResults : undefined}
        t={t}
        locale={locale}
        onPick={onPick}
        footer={footer}
      />
    </>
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
  footer,
}: {
  foods: readonly Food[];
  personalFoods?: readonly Food[];
  heading: string;
  empty?: string;
  t: Strings;
  locale: string;
  onPick: (food: Food) => void;
  footer: ReactElement;
}) {
  const sources = {
    bls: t.bls,
    "open-food-facts": t.openFoodFactsCredit,
    local: t.myFoods,
    usda: "USDA",
  };
  const sections = [
    { key: "personal", title: t.searchPersonalFoods, data: personalFoods },
    { key: "catalog", title: heading, data: foods },
  ].filter(({ data }) => data.length > 0);
  return (
    <SectionList
      sections={sections}
      keyExtractor={(food) => foodKey(food.id)}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      stickySectionHeadersEnabled={false}
      contentContainerStyle={local.results}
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
        const kcal = roundNutritionForDisplay(item.nutrition.nutrients).kcal;
        const energy = kcal === null ? null : displayNumber(kcal, locale, 0);
        const source =
          section.key === "personal" &&
          item.id.provider === "local" &&
          item.id.sourceId.startsWith("recipe:")
            ? t.searchRecipe
            : sources[item.id.provider];
        const basis = t[nutritionBasis[item.nutrition.basis]];
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}, ${source}, ${energy === null ? t.unavailable : `${energy} kcal`}, ${basis}`}
            onPress={() => onPick(item)}
            style={({ pressed }) => [
              styles.row,
              local.result,
              index === section.data.length - 1 && local.finalResult,
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.stretch}>
              <Text style={local.name}>{item.name}</Text>
              <Text style={styles.meta}>
                {source} · {basis}
              </Text>
            </View>
            <Text style={[energy === null ? styles.meta : styles.body, local.energy]}>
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
  actions: { flexWrap: "wrap", gap: 8 },
  source: {
    minHeight: 44,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
  },
  scopes: { flexWrap: "wrap", gap: 6 },
  selectedScope: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  selectedLabel: { color: colors.accent },
  actionLabel: { ...fontFace("600"), color: colors.text, fontSize: 14 },
  createContainer: { paddingHorizontal: 16, paddingTop: 16 },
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
  finalResult: { borderBottomLeftRadius: 20, borderBottomRightRadius: 20 },
  name: { ...fontFace("600"), color: colors.text, fontSize: 16, marginBottom: 3 },
  energy: { flexShrink: 1, maxWidth: "32%", textAlign: "right" },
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
