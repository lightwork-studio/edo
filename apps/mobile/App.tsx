import {
  type DiaryItem,
  type Food,
  type FoodId,
  foodForRecipe,
  type Nutrients,
  type PackagedFood,
  type Portion,
  type Recipe,
  sevenDayWeightAverage,
} from "@edo/core";
import {
  type DiaryMeal,
  type DiaryProgressStore,
  type DiaryStore,
  mealFromTemplate,
  type SavedMealTemplate,
} from "@edo/storage";
import { fetch } from "expo/fetch";
import { randomUUID } from "expo-crypto";
import { getLocales } from "expo-localization";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  AppState,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StatusBar,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { saveAppLanguage, storedAppLanguage } from "./src/app-preferences";
import { pruneArchiveExports } from "./src/archive-files";
import { ArchiveScreen } from "./src/archive-screen";
import {
  foodForPackagedProduct,
  readPackagedSelection,
  retainedProducts,
  revalidatePackagedSelection,
} from "./src/barcode";
import { BarcodeEntry, type BarcodeState } from "./src/barcode-entry";
import { packagedCatalogOrigin } from "./src/catalog-origin";
import {
  CustomFoodList,
  type FoodLibrarySection,
  type FoodLibrarySort,
} from "./src/custom-food-list";
import { CustomFoodScreen } from "./src/custom-food-screen";
import { diaryWeekDates } from "./src/diary-calendar";
import { fddbPickerAvailable } from "./src/diary-file-picker";
import {
  addDays,
  currentDayEntryTime,
  diaryDayLimit,
  type EntryTime,
  entryTime,
  foodLibraryEntryTime,
  foodPreviewItems,
  localDay,
  nextMidnight,
  saveFood,
  totalNutrition,
} from "./src/diary-view";
import { FavoriteFoodList } from "./src/favorite-food-list";
import { foodKey } from "./src/favorite-foods";
import { FddbImportScreen } from "./src/fddb-import-screen";
import { loadFiberGoal, saveFiberGoal } from "./src/fiber-preference";
import { FoodDetail } from "./src/food-detail";
import {
  type FoodSearchScope,
  matchLibraryName,
  readSavedFoodSearchNames,
  searchSavedFoods,
} from "./src/food-library";
import { type HomeTab, HomeTabs } from "./src/home-tabs";
import { openLocalCatalog } from "./src/local-catalog";
import { openLocalDiary } from "./src/local-diary";
import { openLocalPackagedCache } from "./src/local-packaged-cache";
import { type MealTemplateOption, mealTemplateOptions } from "./src/meal-template-form";
import { ProfileScreen } from "./src/profile";
import { ProgressScreen } from "./src/progress";
import { type ProgressRange, recentWeightEnd, weightWindowStart } from "./src/progress-data";
import { editQuickKcal, isQuickKcalItem, quickKcalFood, quickKcalPortion } from "./src/quick-kcal";
import { QuickKcalScreen } from "./src/quick-kcal-screen";
import { recentDiaryFoods, recentShortcutDay, recentShortcutFoods } from "./src/recent-foods";
import { RecipeEditor } from "./src/recipe-editor";
import { RecipeList } from "./src/recipe-list";
import { ReportProblemScreen } from "./src/report-problem-screen";
import { SavedMealEditor, SavedMealList } from "./src/saved-meals";
import { pickScreenshot } from "./src/screenshot-picker";
import { SearchScreen } from "./src/search";
import { searchEnergyCaption } from "./src/search-energy";
import { reportingEnabled, sendProblemReport } from "./src/sentry";
import { appLocale, type Language, type LanguagePreference, strings } from "./src/strings";
import { SyncBlockerNotice, SyncBlockerScreen } from "./src/sync-blocker-screen";
import { syncBlockerNotice } from "./src/sync-blockers";
import { saveTargetSettings } from "./src/targets-save";
import { TargetsScreen } from "./src/targets-screen";
import { TodayScreen } from "./src/today";
import { DetailHeader, Notice, showDay, styles } from "./src/ui";
import { useDatabase } from "./src/use-database";
import { WeighInScreen } from "./src/weigh-in";

type LocalDiary = Awaited<ReturnType<typeof openLocalDiary>>;
type SearchContext = EntryTime & {
  query: string;
  searchScope?: FoodSearchScope;
  fromFoodsTab?: boolean;
  returnToTab?: HomeTab;
};
type FoodSelection = SearchContext & {
  food: Food;
  mealId: string;
  fromCustomFoods?: boolean;
  fromTodayRecent?: true;
};
type BarcodeCapture = { state: BarcodeState; fromToday?: true; scanNext?: true };
type DeviceContext = {
  today: string;
  language: Language;
  locale: string;
  languagePreference: LanguagePreference;
  onLanguageChange: (choice: LanguagePreference) => boolean;
};
type SettingsParent = "progress" | "profile";
type ArchiveRoute = { kind: "archive"; returnTo: SettingsParent };
type SyncReviewParent =
  | { kind: "diary" }
  | { kind: "progress" }
  | { kind: "profile" }
  | ({ kind: "my-foods" } & SearchContext);
type Route =
  | SyncReviewParent
  | { kind: "sync-blockers"; returnTo: SyncReviewParent }
  | { kind: "weigh-in" }
  | { kind: "report-problem" }
  | { kind: "targets"; returnTo: SettingsParent }
  | { kind: "save-meal-template"; day: string; templateId: string; options: MealTemplateOption[] }
  | ({ kind: "repeat-meal" } & EntryTime)
  | ArchiveRoute
  | { kind: "fddb-import"; returnTo: ArchiveRoute | { kind: "profile" } }
  | ({ kind: "search" } & SearchContext)
  | ({ kind: "quick-kcal"; mealId: string } & SearchContext)
  | ({ kind: "barcode"; openCameraInitially?: true } & SearchContext & BarcodeCapture)
  | ({
      kind: "custom-food";
      current: Food | null;
      sourceId: string;
      fromSearch?: true;
    } & SearchContext)
  | ({ kind: "recipe"; current: Recipe | null; recipeId: string } & SearchContext)
  | ({ kind: "add"; barcode?: BarcodeCapture } & FoodSelection)
  | ({ kind: "revalidate-packaged"; product: PackagedFood } & FoodSelection)
  | { kind: "edit"; day: string; mealId: string; itemId: string; item: DiaryItem };

function useDeviceContext(): DeviceContext {
  const [today, setToday] = useState(() => localDay(new Date()));
  const [systemLocales, setSystemLocales] = useState(getLocales);
  const [languagePreference, setLanguagePreference] = useState(storedAppLanguage);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      const now = new Date();
      pruneArchiveExports(now.getTime());
      setToday(localDay(now));
      const delay = nextMidnight(now) - now.getTime();
      timer = setTimeout(refresh, delay);
    }
    refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        refresh();
        setSystemLocales(getLocales());
      }
    });
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, []);
  function onLanguageChange(choice: LanguagePreference) {
    try {
      saveAppLanguage(choice);
      setLanguagePreference(choice);
      return true;
    } catch {
      return false;
    }
  }
  return {
    today,
    ...appLocale(systemLocales, languagePreference),
    languagePreference,
    onLanguageChange,
  };
}

export default function App() {
  const device = useDeviceContext();
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      <SafeAreaView style={styles.screen}>
        <KeyboardAvoidingView
          style={styles.screen}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <DiaryGate {...device} />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function DiaryGate(device: DeviceContext) {
  const { value, retry } = useDatabase(openLocalDiary);
  const t = strings[device.language];

  if (value === null) return <Notice text={t.openingDiary} pending />;
  if (value === "error") {
    return <Notice text={t.diaryError} action={{ label: t.retry, onPress: retry }} />;
  }
  return <DiaryApp connection={value} {...device} />;
}

function readMeals(diary: DiaryStore, day: string): DiaryMeal[] | null {
  try {
    return diary.listMeals(day);
  } catch {
    return null;
  }
}

function readWeights(diary: DiaryProgressStore, day: string, days: number, through = day) {
  try {
    return diary.listWeighIns(weightWindowStart(day, days), through);
  } catch {
    return null;
  }
}

function readTarget(diary: DiaryProgressStore, day: string) {
  try {
    return diary.nutritionTargetAt(day);
  } catch {
    return null;
  }
}

function DiaryApp({
  connection,
  today,
  language,
  locale,
  languagePreference,
  onLanguageChange,
}: DeviceContext & { connection: LocalDiary }) {
  const [route, setRoute] = useState<Route>({ kind: "diary" });
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [progressRange, setProgressRange] = useState<ProgressRange>(30);
  const [librarySection, setLibrarySection] = useState<FoodLibrarySection>("custom");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [librarySort, setLibrarySort] = useState<FoodLibrarySort>("usage");
  const [savedWeightDay, setSavedWeightDay] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [fiberGoal, setFiberGoal] = useState(loadFiberGoal);
  const [feedback, setFeedback] = useState<{
    day: string;
    kind: "saved" | "updated" | "loggedMealTemplateSaved";
  } | null>(null);
  const catalog = useDatabase(openLocalCatalog, false);
  const packagedCache = useDatabase(openLocalPackagedCache, false);
  const t = strings[language];
  const { diary } = connection;
  const cachedProducts = packagedCache.value === "error" ? null : packagedCache.value?.cache;
  const reviewFrom: SyncReviewParent | null =
    route.kind === "weigh-in"
      ? { kind: "progress" }
      : route.kind === "diary" ||
          route.kind === "progress" ||
          route.kind === "profile" ||
          (route.kind === "my-foods" && route.fromFoodsTab)
        ? route
        : null;
  const reviewTab = reviewFrom?.kind;
  const syncNoticeState = useMemo(
    () => (reviewTab ? syncBlockerNotice(diary.sync.journal) : "clear"),
    [diary, reviewTab],
  );
  const syncNotice =
    reviewFrom && syncNoticeState !== "clear" ? (
      <SyncBlockerNotice
        state={syncNoticeState}
        language={language}
        onOpen={() => setRoute({ kind: "sync-blockers", returnTo: reviewFrom })}
      />
    ) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Favorite writes invalidate the SQLite read.
  const favorites = useMemo(() => {
    if (route.kind !== "my-foods" && route.kind !== "add") return null;
    try {
      return diary.listFavorites();
    } catch {
      return null;
    }
  }, [diary, route.kind, refresh]);
  const libraryUsageOpen =
    route.kind === "my-foods" && route.fromFoodsTab === true && librarySection === "custom";
  // biome-ignore lint/correctness/useExhaustiveDependencies: Diary writes and retry invalidate the counts.
  const libraryUsage = useMemo(() => {
    if (!libraryUsageOpen) return null;
    try {
      return diary.countCustomFoodUses(addDays(today, -29), today);
    } catch {
      return null;
    }
  }, [diary, libraryUsageOpen, today, refresh]);
  const searchScope = route.kind === "search" ? (route.searchScope ?? "all") : null;
  const searchDay = route.kind === "search" ? (route.fromFoodsTab ? today : route.day) : null;
  const personalQuery = route.kind === "search" ? route.query.trim() : "";
  const searchHasQuery = searchScope === "all" && personalQuery !== "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: Local writes and retry invalidate the saved names.
  const personalNames = useMemo(
    () => readSavedFoodSearchNames(diary, searchScope, searchHasQuery),
    [diary, refresh, searchScope, searchHasQuery],
  );
  const personalMatches = useMemo(
    () => searchSavedFoods(diary, personalNames, personalQuery, locale),
    [diary, locale, personalNames, personalQuery],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Library writes and retry actions invalidate these SQLite reads.
  const library = useMemo(() => {
    let foods: Food[] | null = null;
    let recipes: Recipe[] | null = null;
    let recipeFoods: Food[] | null = null;
    let recipeNutrition: ReadonlyMap<string, Nutrients> | null = null;
    let templates: SavedMealTemplate[] | null = null;
    if (route.kind === "my-foods") {
      try {
        foods = diary.listCustomFoods();
      } catch {
        // The custom food collection can fail independently of the rest of the library.
      }
      try {
        recipes = diary.listRecipes();
        const prepared = recipes.map((recipe) => [recipe.id, foodForRecipe(recipe)] as const);
        recipeFoods = prepared.map(([, food]) => food);
        recipeNutrition = new Map(prepared.map(([id, { nutrition }]) => [id, nutrition.nutrients]));
      } catch {
        // An unavailable recipe collection should leave custom foods usable.
      }
    }
    if (route.kind === "my-foods" || route.kind === "repeat-meal") {
      try {
        templates = diary.listMealTemplates();
      } catch {
        // An unavailable template collection should leave other library items usable.
      }
    }
    return { foods, recipes, recipeFoods, recipeNutrition, templates };
  }, [diary, route.kind, refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A committed write or retry invalidates the SQLite read.
  const lastDay = useMemo(() => diaryDayLimit(diary, today), [diary, today, refresh]);
  const day = selectedDay && selectedDay <= lastDay ? selectedDay : today;
  const weekStart = diaryWeekDates(day).find((date) => date !== null) ?? day;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A committed write or retry invalidates the SQLite read.
  const week = useMemo(() => {
    return diaryWeekDates(weekStart).map((date) => {
      if (!date) return null;
      const meals = date > lastDay ? null : readMeals(diary, date);
      const target = date > lastDay ? null : (readTarget(diary, date)?.target ?? null);
      return {
        day: date,
        meals,
        target,
        kcal: meals ? (totalNutrition(meals)?.kcal ?? null) : null,
      };
    });
  }, [diary, weekStart, lastDay, refresh]);
  const selectedWeekDay = week.find((entry) => entry?.day === day);
  const meals = selectedWeekDay?.meals ?? null;
  const searchEnergy = useMemo(() => {
    if (searchDay !== today) return null;
    const entry = week.find((entry) => entry?.day === today);
    if (entry) return searchEnergyCaption(entry.kcal, entry.target?.kcal ?? null, locale, t);

    const goal = readTarget(diary, today)?.target.kcal ?? null;
    if (goal === null) return null;
    const todayMeals = readMeals(diary, today);
    const logged = todayMeals ? (totalNutrition(todayMeals)?.kcal ?? null) : null;
    return searchEnergyCaption(logged, goal, locale, t);
  }, [diary, locale, searchDay, t, today, week]);
  const todayRecentDay = recentShortcutDay(route.kind, day, today, meals !== null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Template writes and archive updates invalidate the presence check.
  const canRepeatMeal = useMemo(() => {
    if (todayRecentDay === null) return false;
    try {
      return diary.hasMealTemplates();
    } catch {
      return false;
    }
  }, [diary, refresh, todayRecentDay]);
  const recentSearchOpen = searchScope === "recent";
  // biome-ignore lint/correctness/useExhaustiveDependencies: A committed write or retry invalidates the SQLite read.
  const recentFoods = useMemo(() => {
    if (!recentSearchOpen) return [];
    try {
      return recentDiaryFoods(diary, today);
    } catch {
      return null;
    }
  }, [diary, recentSearchOpen, today, refresh]);
  const [todayRecent, setTodayRecent] = useState<{
    diary: DiaryStore;
    day: string;
    revision: number;
    foods: Food[];
  } | null>(null);
  const todayRecentFoods =
    todayRecent?.diary === diary &&
    todayRecent.day === todayRecentDay &&
    todayRecent.revision === refresh
      ? todayRecent.foods
      : undefined;
  useEffect(() => {
    if (todayRecentDay === null || todayRecentFoods !== undefined) return;
    // Suggestions can wait until the diary has painted and the JS thread is idle.
    const read = requestIdleCallback(
      () => {
        try {
          const foods = recentShortcutFoods(diary, todayRecentDay);
          setTodayRecent({ diary, day: todayRecentDay, revision: refresh, foods });
        } catch {
          // Keep the diary available and allow a fresh read when Today reopens.
        }
      },
      { timeout: 600 },
    );
    return () => cancelIdleCallback(read);
  }, [diary, refresh, todayRecentDay, todayRecentFoods]);

  useEffect(() => {
    if (route.kind !== "revalidate-packaged") return;
    const controller = new AbortController();
    const { product, ...selection } = route;
    void revalidatePackagedSelection(product, {
      origin: packagedCatalogOrigin,
      cache: cachedProducts ?? null,
      keep: () => retainedProducts(diary, today),
      request: fetch,
      signal: controller.signal,
    })
      .catch(() => null)
      .then((food) => {
        if (controller.signal.aborted) return;
        setRoute((current) =>
          current === route ? { ...selection, kind: "add", food: food ?? route.food } : current,
        );
      });
    return () => controller.abort();
  }, [route, cachedProducts, diary, today]);

  function pickFood(context: SearchContext, food: Food, fromCustomFoods?: boolean) {
    Keyboard.dismiss();
    const cached = readPackagedSelection(food, cachedProducts, Date.now());
    const selection = newFoodSelection(context, cached.food, fromCustomFoods);
    const product = packagedCatalogOrigin && cached.recheck;
    setRoute(
      product
        ? { ...selection, kind: "revalidate-packaged", product }
        : { ...selection, kind: "add" },
    );
  }

  function newFoodSelection(
    context: SearchContext,
    food: Food,
    fromCustomFoods?: boolean,
  ): FoodSelection {
    return {
      ...context,
      ...foodLibraryEntryTime(context, context.fromFoodsTab === true, new Date()),
      food,
      fromCustomFoods,
      mealId: randomUUID().replaceAll("-", ""),
    };
  }

  function goBack() {
    if (route.kind === "diary") return false;
    Keyboard.dismiss();
    if (route.kind === "barcode" && route.scanNext) {
      setSelectedDay(route.day === localDay(new Date()) ? null : route.day);
    }
    if (route.kind === "add" && route.fromTodayRecent) {
      setRoute({ kind: "diary" });
    } else if (route.kind === "add" || route.kind === "revalidate-packaged") {
      const {
        day,
        occurredAt,
        utcOffsetMinutes,
        query,
        searchScope,
        fromCustomFoods,
        fromFoodsTab,
        returnToTab,
      } = route;
      const barcode = route.kind === "add" ? route.barcode : undefined;
      const context = {
        day,
        occurredAt,
        utcOffsetMinutes,
        query,
        searchScope,
        fromFoodsTab,
        returnToTab,
      };
      setRoute(
        barcode
          ? { ...context, ...barcode, kind: "barcode" }
          : { ...context, kind: fromCustomFoods ? "my-foods" : "search" },
      );
    } else if (
      (route.kind === "my-foods" && route.fromFoodsTab) ||
      (route.kind === "barcode" && route.fromToday)
    ) {
      setRoute({ kind: "diary" });
    } else if (route.kind === "search" && route.returnToTab) {
      if (route.returnToTab === "my-foods") startFoodFlow("my-foods");
      else setRoute({ kind: route.returnToTab });
    } else if (
      route.kind === "barcode" ||
      route.kind === "my-foods" ||
      route.kind === "custom-food" ||
      route.kind === "recipe" ||
      route.kind === "quick-kcal"
    ) {
      const { day, occurredAt, utcOffsetMinutes, query, searchScope, fromFoodsTab, returnToTab } =
        route;
      const returnToLibrary =
        route.kind === "recipe" || (route.kind === "custom-food" && !route.fromSearch);
      setRoute({
        kind: returnToLibrary ? "my-foods" : "search",
        day,
        occurredAt,
        utcOffsetMinutes,
        query,
        searchScope,
        fromFoodsTab,
        returnToTab,
      });
    } else if (route.kind === "fddb-import") {
      setRoute(route.returnTo);
    } else if (route.kind === "sync-blockers") {
      setRoute(route.returnTo);
    } else if (route.kind === "targets" || route.kind === "archive") {
      setRoute({ kind: route.returnTo });
    } else if (route.kind === "weigh-in") {
      setRoute({ kind: "progress" });
    } else if (route.kind === "report-problem") {
      setRoute({ kind: "profile" });
    } else {
      setRoute({ kind: "diary" });
    }
    return true;
  }

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", goBack);
    return () => subscription.remove();
  });

  function chooseDay(date: string) {
    setSelectedDay(date === today ? null : date);
    setFeedback(null);
  }

  function finishFoodEntry(
    day: string,
    kind: "saved" | "updated",
    next: Route = { kind: "diary" },
  ) {
    setSelectedDay(day === localDay(new Date()) ? null : day);
    setFeedback({ day, kind });
    setRefresh((revision) => revision + 1);
    setRoute(next);
  }

  function logSavedMeal(template: SavedMealTemplate, time: EntryTime) {
    const meal = mealFromTemplate(
      template,
      {
        id: randomUUID(),
        localDay: time.day,
        occurredAt: time.occurredAt,
        utcOffsetMinutes: time.utcOffsetMinutes,
      },
      randomUUID,
    );
    diary.saveMeal(meal);
    finishFoodEntry(meal.localDay, "saved");
  }

  function startFoodFlow(kind: "search" | "my-foods", returnToTab?: HomeTab) {
    catalog.start();
    packagedCache.start();
    setFeedback(null);
    const loggingDay = kind === "search" && route.kind === "diary" ? selectedDay : null;
    const context = { ...entryTime(loggingDay, new Date()), query: "" };
    setRoute(
      kind === "my-foods"
        ? { ...context, kind, fromFoodsTab: true }
        : { ...context, kind, returnToTab },
    );
  }

  function homeTabs(active: HomeTab, screen: ReactNode) {
    return (
      <>
        <View style={styles.stretch}>{screen}</View>
        <HomeTabs
          active={active}
          t={t}
          onLog={
            route.kind === "diary" && day > today
              ? undefined
              : () => startFoodFlow("search", active)
          }
          onTab={(tab) => {
            if (tab === active) return;
            if (tab === "my-foods") {
              startFoodFlow(tab);
            } else {
              if (tab === "progress") setSavedWeightDay(null);
              setRoute({ kind: tab });
            }
          }}
        />
      </>
    );
  }

  if (route.kind === "diary") {
    return homeTabs(
      "diary",
      <TodayScreen
        t={t}
        locale={locale}
        today={today}
        lastDay={lastDay}
        day={day}
        week={week}
        meals={meals}
        target={selectedWeekDay?.target ?? null}
        fiberGoal={fiberGoal}
        feedback={feedback?.day === day ? t[feedback.kind] : null}
        syncNotice={syncNotice}
        recentFoods={todayRecentFoods}
        onRecentFood={(food) => {
          setFeedback(null);
          const context = { ...entryTime(null, new Date()), query: "" };
          setRoute({ ...newFoodSelection(context, food), kind: "add", fromTodayRecent: true });
        }}
        onRepeatMeal={
          canRepeatMeal
            ? () => {
                const current = currentDayEntryTime(day, new Date());
                if (!current) return;
                setFeedback(null);
                setRoute({ ...current, kind: "repeat-meal" });
              }
            : undefined
        }
        onDay={chooseDay}
        onScan={
          day <= today
            ? () => {
                packagedCache.start();
                setFeedback(null);
                setRoute({
                  ...entryTime(selectedDay, new Date()),
                  kind: "barcode",
                  query: "",
                  returnToTab: "diary",
                  fromToday: true,
                  openCameraInitially: true,
                  state: { code: "", result: null },
                });
              }
            : undefined
        }
        onEdit={(mealId, itemId) => {
          const meal = meals?.find((entry) => entry.id === mealId);
          const item = meal?.items.find((entry) => entry.id === itemId);
          if (meal && item) {
            setFeedback(null);
            setRoute({ kind: "edit", day: meal.localDay, mealId, itemId, item });
          }
        }}
        onSaveMeal={(meal) =>
          setRoute({
            kind: "save-meal-template",
            day: meal.localDay,
            templateId: randomUUID(),
            options: mealTemplateOptions(meal, meals ?? []),
          })
        }
        onRetry={() => setRefresh((revision) => revision + 1)}
      />,
    );
  }

  if (route.kind === "repeat-meal") {
    const { templates } = library;
    return (
      <>
        <DetailHeader
          title={t.repeatMeal}
          subtitle={showDay(route.day, locale, today)}
          back={t.back}
          onBack={goBack}
        />
        <ScrollView contentContainerStyle={styles.content}>
          {templates?.length === 0 ? (
            <Notice text={t.libraryNoSavedMeals} />
          ) : (
            <SavedMealList
              t={t}
              locale={locale}
              templates={templates}
              showHeading={false}
              onRetry={() => setRefresh((revision) => revision + 1)}
              onLog={(template) => logSavedMeal(template, route)}
            />
          )}
        </ScrollView>
      </>
    );
  }

  if (route.kind === "sync-blockers") {
    return (
      <SyncBlockerScreen
        journal={diary.sync.journal}
        language={language}
        locale={locale}
        onBack={goBack}
      />
    );
  }

  if (route.kind === "progress" || route.kind === "weigh-in") {
    return homeTabs(
      "progress",
      <>
        <ProgressScreen
          diary={diary}
          today={today}
          locale={locale}
          t={t}
          range={progressRange}
          fiberGoal={fiberGoal}
          savedDay={savedWeightDay}
          syncNotice={syncNotice}
          onRange={setProgressRange}
          onBack={goBack}
          onTargets={() => setRoute({ kind: "targets", returnTo: "progress" })}
          onArchive={() => setRoute({ kind: "archive", returnTo: "progress" })}
          onWeight={() => {
            setSavedWeightDay(null);
            setRoute({ kind: "weigh-in" });
          }}
        />
        {route.kind === "weigh-in" && (
          <WeighInScreen
            today={today}
            recent={readWeights(diary, today, 96, recentWeightEnd(today)) ?? []}
            readWindow={(through) => readWeights(diary, through, 7)}
            locale={locale}
            t={t}
            onBack={goBack}
            onSave={(entry) => {
              if (entry.localDay > localDay(new Date())) {
                throw new RangeError("The weigh-in date is now in the future");
              }
              diary.saveWeighIn(entry);
              setSavedWeightDay(entry.localDay);
              setRoute({ kind: "progress" });
            }}
          />
        )}
      </>,
    );
  }
  if (route.kind === "profile") {
    return homeTabs(
      "profile",
      <ProfileScreen
        t={t}
        locale={locale}
        target={readTarget(diary, today)?.target ?? null}
        fiberGoal={fiberGoal}
        syncNotice={syncNotice}
        languagePreference={languagePreference}
        onLanguageChange={onLanguageChange}
        onTargets={() => setRoute({ kind: "targets", returnTo: "profile" })}
        onFddbImport={
          fddbPickerAvailable
            ? () => setRoute({ kind: "fddb-import", returnTo: { kind: "profile" } })
            : undefined
        }
        onDiaryFiles={() => setRoute({ kind: "archive", returnTo: "profile" })}
        onReportProblem={reportingEnabled ? () => setRoute({ kind: "report-problem" }) : undefined}
      />,
    );
  }
  if (route.kind === "report-problem") {
    return (
      <ReportProblemScreen
        t={t}
        onBack={goBack}
        onSend={sendProblemReport}
        onPickScreenshot={pickScreenshot}
      />
    );
  }
  if (route.kind === "archive") {
    return (
      <ArchiveScreen
        t={t}
        archive={diary}
        onBack={goBack}
        onFddbImport={() => setRoute({ kind: "fddb-import", returnTo: route })}
      />
    );
  }
  if (route.kind === "fddb-import") {
    return (
      <FddbImportScreen
        t={t}
        diary={diary}
        onBack={goBack}
        onImported={() => setRefresh((revision) => revision + 1)}
      />
    );
  }
  if (route.kind === "targets") {
    return (
      <TargetsScreen
        language={language}
        locale={locale}
        current={readTarget(diary, today)}
        fiberGoal={fiberGoal}
        suggestedWeightKg={sevenDayWeightAverage(today, readWeights(diary, today, 7) ?? []).kg}
        onBack={goBack}
        onSave={async (mode, target, nextFiberGoal) => {
          await saveTargetSettings({ mode, target, fiberGoal: nextFiberGoal }, fiberGoal, {
            async saveFiberGoal(goal) {
              await saveFiberGoal(goal);
              setFiberGoal(goal);
            },
            saveTarget(mode, target) {
              const now = new Date();
              diary.saveNutritionTarget({
                id: connection.newId(),
                effectiveDay: localDay(now),
                configuredAt: now.getTime(),
                mode,
                target,
              });
            },
          });
          setRefresh((revision) => revision + 1);
          setRoute({ kind: route.returnTo });
        }}
      />
    );
  }

  const displayDay =
    route.kind === "my-foods" && route.fromFoodsTab ? today : (searchDay ?? route.day);
  const date = showDay(displayDay, locale, today);
  if (route.kind === "save-meal-template") {
    return (
      <SavedMealEditor
        t={t}
        locale={locale}
        date={date}
        options={route.options}
        onBack={goBack}
        onSave={(template) => {
          diary.saveMealTemplate({ ...template, id: route.templateId });
          setFeedback({ day: route.day, kind: "loggedMealTemplateSaved" });
          setRoute({ kind: "diary" });
        }}
      />
    );
  }
  if (route.kind === "revalidate-packaged") {
    const { product: _product, ...selection } = route;
    return (
      <>
        <DetailHeader title={t.addFood} subtitle={date} back={t.back} onBack={goBack} />
        <Notice
          text={t.checkingPackagedFood}
          pending
          action={{
            label: t.useCachedFood,
            onPress: () => setRoute({ ...selection, kind: "add" }),
          }}
        />
      </>
    );
  }
  function setFavorite(id: FoodId, enabled: boolean) {
    diary.setFavorite(id, enabled);
    setRefresh((revision) => revision + 1);
    if (id.provider === "open-food-facts" && cachedProducts) {
      try {
        cachedProducts.prune(retainedProducts(diary, today));
      } catch {
        // A favorite is saved even if its disposable cache failed to prune.
      }
    }
  }
  if (route.kind === "barcode") {
    const { kind: _kind, state, fromToday, scanNext, openCameraInitially, ...context } = route;
    return (
      <BarcodeEntry
        t={t}
        locale={locale}
        date={date}
        today={today}
        diary={diary}
        cache={cachedProducts}
        reopenCache={packagedCache.retry}
        initial={state}
        openCameraInitially={openCameraInitially}
        onBack={goBack}
        onSearch={
          fromToday
            ? () => {
                catalog.start();
                setRoute({ ...context, kind: "search" });
              }
            : undefined
        }
        onPick={(product, result) =>
          setRoute({
            ...newFoodSelection(context, foodForPackagedProduct(product)),
            kind: "add",
            barcode: { state: result, fromToday, scanNext },
          })
        }
      />
    );
  }
  if (route.kind === "my-foods") {
    const { foods, recipes, recipeFoods, recipeNutrition, templates } = library;
    const browse = route.fromFoodsTab
      ? {
          section: librarySection,
          query: libraryQuery,
          sort: librarySort,
          onSection: setLibrarySection,
          onQuery: setLibraryQuery,
          onSort: setLibrarySort,
          favoriteKeys: favorites ? new Set(favorites.map(foodKey)) : null,
          onFavoriteChange: setFavorite,
          usage: libraryUsage,
        }
      : undefined;
    const match = browse && matchLibraryName(libraryQuery, locale);
    const listedRecipes = recipes && match ? recipes.filter(({ name }) => match(name)) : recipes;
    const listedTemplates =
      templates && match ? templates.filter(({ name }) => match(name)) : templates;
    const noMatches = match ? t.libraryNoMatches : undefined;
    const screen = (
      <CustomFoodList
        t={t}
        locale={locale}
        date={date}
        foods={foods}
        syncNotice={syncNotice}
        browse={browse}
        match={match}
        favorites={
          favorites === null ? (
            <Notice
              text={t.favoriteListError}
              action={{ label: t.retry, onPress: () => setRefresh((revision) => revision + 1) }}
            />
          ) : favorites.length ? (
            <FavoriteFoodList
              t={t}
              locale={locale}
              ids={favorites}
              localFoods={foods}
              recipeFoods={recipeFoods}
              catalog={catalog.value === "error" ? "error" : (catalog.value?.db ?? null)}
              cache={packagedCache.value === "error" ? "error" : (cachedProducts ?? null)}
              diary={diary}
              today={today}
              language={language}
              match={match}
              onPick={(food) => pickFood(route, food, true)}
              onRemove={(id) => setFavorite(id, false)}
              onRetry={(provider) => {
                if (provider === "bls") catalog.retry();
                if (provider === "open-food-facts") packagedCache.retry();
                setRefresh((revision) => revision + 1);
              }}
            />
          ) : browse ? (
            <Notice text={noMatches ?? t.libraryNoFavorites} />
          ) : undefined
        }
        savedMeals={
          browse && listedTemplates?.length === 0 ? (
            <Notice text={noMatches ?? t.libraryNoSavedMeals} />
          ) : (
            <SavedMealList
              t={t}
              locale={locale}
              templates={listedTemplates}
              onRetry={() => setRefresh((revision) => revision + 1)}
              onLog={(template) =>
                logSavedMeal(
                  template,
                  foodLibraryEntryTime(route, route.fromFoodsTab === true, new Date()),
                )
              }
            />
          )
        }
        recipes={
          <RecipeList
            t={t}
            locale={locale}
            recipes={listedRecipes}
            libraryNutrition={browse ? recipeNutrition : undefined}
            emptyText={browse ? (noMatches ?? t.libraryNoRecipes) : undefined}
            onCreate={() =>
              setRoute({ ...route, kind: "recipe", current: null, recipeId: randomUUID() })
            }
            onEdit={(current) =>
              setRoute({ ...route, kind: "recipe", current, recipeId: current.id })
            }
            onRetry={() => setRefresh((revision) => revision + 1)}
            onPick={(recipe) => pickFood(route, foodForRecipe(recipe), true)}
          />
        }
        onBack={goBack}
        onCreate={() =>
          setRoute({ ...route, kind: "custom-food", current: null, sourceId: randomUUID() })
        }
        onEdit={(current) =>
          setRoute({ ...route, kind: "custom-food", current, sourceId: current.id.sourceId })
        }
        onPick={(food) => pickFood(route, food, true)}
        onRetry={() => setRefresh((revision) => revision + 1)}
      />
    );
    return route.fromFoodsTab ? homeTabs("my-foods", screen) : screen;
  }
  if (route.kind === "recipe") {
    let customFoods: Food[] = [];
    try {
      customFoods = diary.listCustomFoods();
    } catch {
      // The editor can still add ingredients from the local catalog.
    }
    return (
      <RecipeEditor
        language={language}
        locale={locale}
        current={route.current}
        customFoods={customFoods}
        catalog={catalog.value === "error" ? "error" : (catalog.value?.db ?? null)}
        packagedCache={packagedCache.value === "error" ? "error" : (cachedProducts ?? null)}
        onPackagedCacheRetry={packagedCache.retry}
        prepareIngredient={(food, signal) => {
          const cached = readPackagedSelection(food, cachedProducts, Date.now());
          return {
            food: cached.food,
            refresh:
              packagedCatalogOrigin && cached.recheck
                ? revalidatePackagedSelection(cached.recheck, {
                    origin: packagedCatalogOrigin,
                    cache: cachedProducts ?? null,
                    keep: () => retainedProducts(diary, today),
                    request: fetch,
                    signal,
                  })
                : null,
          };
        }}
        onCatalogRetry={catalog.retry}
        newItemId={randomUUID}
        onBack={goBack}
        onSave={(draft) => {
          diary.saveRecipe({ ...draft, id: route.recipeId });
          if (
            route.fromFoodsTab &&
            matchLibraryName(libraryQuery, locale)?.(draft.name) === false
          ) {
            setLibraryQuery("");
          }
          setRoute({ ...route, kind: "my-foods" });
        }}
      />
    );
  }
  if (route.kind === "custom-food") {
    const { current, sourceId } = route;
    const showLibrary = () => setRoute({ ...route, kind: "my-foods" });
    return (
      <CustomFoodScreen
        language={language}
        locale={locale}
        current={current}
        onBack={goBack}
        onSave={({ name, nutrition }) => {
          const food: Food = {
            id: { provider: "local", sourceId },
            name,
            nutrition,
            release: null,
            preparation: current?.preparation ?? "unknown",
          };
          diary.saveCustomFood(food);
          if (route.fromSearch) {
            pickFood(route, food);
            return;
          }
          if (route.fromFoodsTab) {
            setLibrarySection("custom");
            if (matchLibraryName(libraryQuery, locale)?.(name) === false) {
              setLibraryQuery("");
            }
          }
          showLibrary();
        }}
        onDelete={
          current
            ? () => {
                diary.deleteCustomFood(current.id.sourceId);
                showLibrary();
              }
            : undefined
        }
      />
    );
  }
  if (route.kind === "quick-kcal") {
    return (
      <QuickKcalScreen
        t={t}
        locale={locale}
        date={date}
        onBack={goBack}
        onSave={(kcal) => {
          saveFood(
            diary,
            { ...route, kind: "add", food: quickKcalFood(t.quickKcal, kcal) },
            quickKcalPortion,
            connection.newId,
          );
          finishFoodEntry(route.day, "saved");
        }}
      />
    );
  }
  if (route.kind === "edit" && isQuickKcalItem(route.item) && route.item.nutrients.kcal !== null) {
    return (
      <QuickKcalScreen
        t={t}
        locale={locale}
        date={date}
        onBack={goBack}
        initialKcal={route.item.nutrients.kcal}
        onSave={(kcal) => {
          editQuickKcal(diary, route, kcal);
          finishFoodEntry(route.day, "updated");
        }}
      />
    );
  }
  if (route.kind === "search") {
    return (
      <SearchScreen
        t={t}
        locale={locale}
        language={language}
        subtitle={searchEnergy ?? date}
        catalog={catalog.value === "error" ? "error" : (catalog.value?.db ?? null)}
        packagedCache={packagedCache.value === "error" ? "error" : (cachedProducts ?? null)}
        onPackagedCacheRetry={packagedCache.retry}
        query={route.query}
        onQuery={(query) => setRoute({ ...route, query })}
        scope={route.searchScope ?? "all"}
        recentFoods={recentFoods}
        personalFoods={personalMatches.foods}
        personalRecipes={personalMatches.recipes}
        personalFoodError={personalMatches.customError}
        recipeError={personalMatches.recipeError}
        onPersonalFoodRetry={() => setRefresh((revision) => revision + 1)}
        onScopeChange={(searchScope) => setRoute({ ...route, searchScope })}
        onRecentRetry={() => setRefresh((revision) => revision + 1)}
        onBarcode={() => {
          Keyboard.dismiss();
          setRoute({ ...route, kind: "barcode", state: { code: "", result: null } });
        }}
        onMyFoods={() => {
          Keyboard.dismiss();
          setRoute({ ...route, kind: "my-foods" });
        }}
        onCreateFood={() => {
          Keyboard.dismiss();
          setRoute({
            ...route,
            kind: "custom-food",
            fromSearch: true,
            current: null,
            sourceId: randomUUID(),
          });
        }}
        onQuickKcal={() => {
          Keyboard.dismiss();
          setRoute({
            ...route,
            ...foodLibraryEntryTime(route, route.fromFoodsTab === true, new Date()),
            kind: "quick-kcal",
            mealId: randomUUID().replaceAll("-", ""),
          });
        }}
        onCatalogRetry={catalog.retry}
        onBack={goBack}
        onPick={(food) => pickFood(route, food)}
        onPickRecent={(food) => {
          Keyboard.dismiss();
          setRoute({ ...newFoodSelection(route, food), kind: "add" });
        }}
      />
    );
  }

  const food = route.kind === "add" ? route.food : route.item.food;
  const selected = favorites?.some((id) => foodKey(id) === foodKey(food.id)) ?? false;
  const target = readTarget(diary, route.day)?.target;
  const dayMeals = target ? readMeals(diary, route.day) : null;
  const inputs = dayMeals ? foodPreviewItems(dayMeals, route) : null;
  return (
    <FoodDetail
      t={t}
      locale={locale}
      date={date}
      food={food}
      day={target && inputs ? { ...inputs, target } : undefined}
      fiberGoal={fiberGoal}
      favorite={
        route.kind === "add"
          ? favorites
            ? { selected, toggle: () => setFavorite(food.id, !selected) }
            : { retry: () => setRefresh((revision) => revision + 1) }
          : undefined
      }
      originalItem={route.kind === "edit" ? route.item : undefined}
      repeatBarcode={
        route.kind === "add" && route.barcode ? (route.barcode.scanNext ?? false) : undefined
      }
      onBack={goBack}
      onSave={(portion: Portion, scanNext) => {
        saveFood(diary, route, portion, connection.newId);
        if (route.kind === "add" && route.barcode && scanNext) {
          const {
            day,
            occurredAt,
            utcOffsetMinutes,
            query,
            searchScope,
            fromFoodsTab,
            returnToTab,
          } = route;
          const {
            fromToday,
            state: { source },
          } = route.barcode;
          finishFoodEntry(day, "saved", {
            kind: "barcode",
            day,
            occurredAt,
            utcOffsetMinutes,
            query,
            searchScope,
            fromFoodsTab,
            returnToTab,
            fromToday,
            scanNext: true,
            state: { code: "", result: null },
            openCameraInitially:
              source === "camera" || source === "camera-upc-e" ? true : undefined,
          });
        } else {
          finishFoodEntry(route.day, route.kind === "add" ? "saved" : "updated");
        }
      }}
    />
  );
}
