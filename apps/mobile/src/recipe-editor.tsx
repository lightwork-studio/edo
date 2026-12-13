import { type CatalogDatabase, searchBls } from "@edo/catalog-import/bls-search";
import { type Food, type Portion, type Recipe, roundNutritionForDisplay } from "@edo/core";
import type { PackagedFoodCache } from "@edo/storage";
import { type ComponentRef, type RefObject, useEffect, useRef, useState } from "react";
import {
  Animated,
  type GestureResponderEvent,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { openFoodFactsLicenseUrl } from "./barcode";
import { SourceLink } from "./catalog-source-link";
import { readAmount } from "./diary-view";
import { searchCachedPackagedFoods } from "./packaged-food-search";
import {
  type IngredientDraft,
  type IngredientDrag,
  type IngredientLayout,
  type IngredientScrollFrame,
  ingredientDeleteReveal,
  ingredientDragBounds,
  ingredientDragDisplacement,
  ingredientDropIndex,
  ingredientEdgeScroll,
  ingredientUnitChange,
  ingredientUnits,
  moveRecipeIngredient,
  newRecipeIngredient,
  previewRecipe,
  recipeIngredient,
  recipeIngredientNutrition,
  trackIngredientPointer,
} from "./recipe-form";
import { type Language, strings } from "./strings";
import {
  colors,
  displayAmount,
  displayNumber,
  IconButton,
  macros,
  Notice,
  nutrientValue,
  PrimaryButton,
  styles,
} from "./ui";

const copy = {
  en: {
    create: "Create recipe",
    edit: "Edit recipe",
    name: "Recipe name",
    servings: "Servings",
    cookedWeight: "Cooked weight (optional)",
    perServing: "Per serving",
    ingredients: "Ingredients",
    customFood: "Custom food",
    total: "total",
    add: "Add ingredient",
    close: "Close ingredient search",
    search: "Search ingredients",
    remove: (name: string) => `Remove ${name}`,
    deleteIngredient: "Delete",
    deleteIngredientLabel: (name: string) => `Delete ${name}`,
    cancelDelete: "Cancel",
    cancelDeleteLabel: (name: string) => `Hide delete for ${name}`,
    reorder: (name: string) => `Reorder ${name}`,
    position: (position: number, total: number) => `${position} of ${total}`,
    moveUp: "Move up",
    moveDown: "Move down",
    ingredientAmount: (name: string) => `${name} amount`,
    unit: (name: string) => `${name} unit`,
    nameError: "Enter a recipe name.",
    ingredientsError: "Add at least one ingredient.",
    amountsError: "Enter a valid amount for each ingredient.",
    servingsError: "Enter a number of servings greater than zero.",
    weightError: "Enter a cooked weight greater than zero or leave it blank.",
    ingredientError: "Couldn’t add this ingredient.",
    save: "Save recipe",
    saveError: "Couldn’t save the recipe. Try again.",
    catalogUnavailable: "BLS search is currently unavailable.",
  },
  de: {
    create: "Rezept erstellen",
    edit: "Rezept bearbeiten",
    name: "Rezeptname",
    servings: "Portionen",
    cookedWeight: "Gewicht nach dem Kochen (optional)",
    perServing: "Pro Portion",
    ingredients: "Zutaten",
    customFood: "Eigenes Lebensmittel",
    total: "gesamt",
    add: "Zutat hinzufügen",
    close: "Zutatensuche schließen",
    search: "Zutaten suchen",
    remove: (name: string) => `${name} entfernen`,
    deleteIngredient: "Löschen",
    deleteIngredientLabel: (name: string) => `${name} löschen`,
    cancelDelete: "Abbrechen",
    cancelDeleteLabel: (name: string) => `Löschen für ${name} ausblenden`,
    reorder: (name: string) => `${name} verschieben`,
    position: (position: number, total: number) => `${position} von ${total}`,
    moveUp: "Nach oben",
    moveDown: "Nach unten",
    ingredientAmount: (name: string) => `Menge für ${name}`,
    unit: (name: string) => `Einheit für ${name}`,
    nameError: "Gib einen Rezeptnamen ein.",
    ingredientsError: "Füge mindestens eine Zutat hinzu.",
    amountsError: "Gib für jede Zutat eine gültige Menge ein.",
    servingsError: "Gib eine Portionsanzahl größer als null ein.",
    weightError: "Gib ein Gewicht größer als null ein oder lass das Feld frei.",
    ingredientError: "Die Zutat konnte nicht hinzugefügt werden.",
    save: "Rezept speichern",
    saveError: "Das Rezept konnte nicht gespeichert werden. Versuche es erneut.",
    catalogUnavailable: "Die BLS-Suche ist gerade nicht verfügbar.",
  },
};

type RecipeCopy = (typeof copy)[Language];
type PortionChanges = Partial<Pick<IngredientDraft, "amount" | "unit">>;
type IngredientReorder = {
  index: number;
  total: number;
  start: (pageY: number) => boolean;
  move: (pageY: number) => void;
  end: (pageY?: number) => void;
  step: (direction: -1 | 1) => void;
};

// The approved grip is 28 wide. Slop keeps a 44 point touch target without taking name space.
const gripWidth = 28;
const gripSlop = { left: 8, right: 8 };
const compactIngredientWidth = 390;

export function RecipeEditor({
  language,
  locale,
  current,
  customFoods,
  catalog,
  packagedCache,
  onPackagedCacheRetry,
  prepareIngredient,
  onCatalogRetry,
  newItemId,
  onBack,
  onSave,
}: {
  language: Language;
  locale: string;
  current: Recipe | null;
  customFoods: readonly Food[];
  catalog: CatalogDatabase | "error" | null;
  packagedCache: PackagedFoodCache | "error" | null;
  onPackagedCacheRetry: () => void;
  prepareIngredient: (
    food: Food,
    signal: AbortSignal,
  ) => { food: Food; refresh: Promise<Food | null> | null };
  onCatalogRetry: () => void;
  newItemId: () => string;
  onBack: () => void;
  onSave: (draft: Omit<Recipe, "id">) => void;
}) {
  const t = strings[language];
  const words = copy[language];
  const { width, fontScale } = useWindowDimensions();
  const textScale = Math.max(1, fontScale);
  const [name, setName] = useState(current?.name ?? "");
  const [servingsText, setServingsText] = useState<string>();
  const [weightText, setWeightText] = useState<string>();
  const [ingredients, setIngredients] = useState<IngredientDraft[]>(() =>
    (current?.ingredients ?? []).map((original) => ({ original, unit: original.portion.unit })),
  );
  // The grip takes name space, so rows wrap below the approved 390 point width. The cutoff
  // ignores ingredient count, so adding a second ingredient does not reflow the first.
  const compact = width / textScale < compactIngredientWidth;
  const [searchOpen, setSearchOpen] = useState(false);
  const [attemptedSave, setAttemptedSave] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [addFailed, setAddFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [deleteRevealed, setDeleteRevealed] = useState<string | null>(null);
  const swipeVersion = useRef(0);
  const [dragged, setDragged] = useState<string>();
  const [dragOffset] = useState(() => new Animated.Value(0));
  const layouts = useRef(new Map<string, IngredientLayout>());
  const editorScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const drag = useRef<IngredientDrag | null>(null);
  const scrollFrame = useRef<IngredientScrollFrame>({
    top: 0,
    height: 0,
    offset: 0,
    contentHeight: 0,
  });
  const ingredientRefresh = useRef<{ controller: AbortController; food: Food } | null>(null);
  const submitted = useRef(false);
  useEffect(() => () => ingredientRefresh.current?.controller.abort(), []);
  useEffect(() => {
    if (dragged === undefined) return;
    const timer = setInterval(() => {
      const active = drag.current;
      if (!active) return;
      const frame = scrollFrame.current;
      const next = ingredientEdgeScroll(frame, active.startY, active.pointerY, active.moved);
      // A row held at its first or last place stays under the finger instead of scrolling away.
      const displacement = ingredientDragDisplacement(active, frame.offset);
      if (
        (next < frame.offset && displacement <= active.min) ||
        (next > frame.offset && displacement >= active.max)
      )
        return;
      if (next !== frame.offset) editorScroll.current?.scrollTo({ y: next, animated: false });
    }, 40);
    return () => clearInterval(timer);
  }, [dragged]);
  const hasPackagedIngredients = ingredients.some(
    ({ original }) => original.food.id.provider === "open-food-facts",
  );
  const servings = servingsText === undefined ? (current?.servings ?? 1) : readAmount(servingsText);
  const cookedWeightG =
    weightText === undefined
      ? current?.cookedWeightG
      : weightText.trim()
        ? readAmount(weightText)
        : undefined;
  const items = ingredients.map(recipeIngredient);
  const validItems = items.filter((item) => item !== null);
  const invalidPortions = validItems.length !== ingredients.length;
  const preview = invalidPortions ? null : previewRecipe(name, validItems, servings, cookedWeightG);
  let error: string | undefined;
  if (attemptedSave) {
    if (!name.trim()) error = words.nameError;
    else if (servings === null) error = words.servingsError;
    else if (cookedWeightG === null) error = words.weightError;
    else if (!ingredients.length) error = words.ingredientsError;
    else if (invalidPortions || !preview) error = words.amountsError;
    else if (saveFailed) error = words.saveError;
  }

  function submit() {
    if (submitted.current || ingredientRefresh.current) return;
    setAttemptedSave(true);
    if (!preview?.draft.name) return;
    submitted.current = true;
    try {
      onSave(preview.draft);
      Keyboard.dismiss();
    } catch {
      submitted.current = false;
      setSaveFailed(true);
    }
  }

  function appendIngredient(food: Food) {
    try {
      const ingredient = newRecipeIngredient(newItemId(), food);
      setIngredients((items) => [...items, ingredient]);
      setSearchOpen(false);
      setAddFailed(false);
      Keyboard.dismiss();
    } catch {
      setAddFailed(true);
    }
  }

  function addIngredient(food: Food) {
    if (ingredientRefresh.current) return;
    const controller = new AbortController();
    const selection = prepareIngredient(food, controller.signal);
    if (!selection.refresh) {
      appendIngredient(selection.food);
      return;
    }
    ingredientRefresh.current = { controller, food: selection.food };
    setRefreshing(true);
    setAddFailed(false);
    void selection.refresh
      .catch(() => null)
      .then((fresh) => {
        if (controller.signal.aborted) return;
        ingredientRefresh.current = null;
        setRefreshing(false);
        appendIngredient(fresh ?? selection.food);
      });
  }

  function cancelIngredientRefresh() {
    ingredientRefresh.current?.controller.abort();
    ingredientRefresh.current = null;
    setRefreshing(false);
  }

  function selectSavedIngredient() {
    const pending = ingredientRefresh.current;
    if (!pending) return;
    cancelIngredientRefresh();
    appendIngredient(pending.food);
  }

  function startDrag(id: string, pageY: number) {
    const first = ingredients[0];
    const last = ingredients.at(-1);
    const start = first && layouts.current.get(first.original.id);
    const end = last && layouts.current.get(last.original.id);
    const row = layouts.current.get(id);
    if (
      drag.current ||
      !start ||
      !end ||
      !row ||
      !Number.isFinite(pageY) ||
      ingredientDropIndex(ingredients, layouts.current, id, 0) === null
    ) {
      return false;
    }
    drag.current = {
      id,
      startY: pageY,
      pointerY: pageY,
      startOffset: scrollFrame.current.offset,
      moved: false,
      ...ingredientDragBounds(row, start, end),
    };
    setDragged(id);
    return true;
  }

  function moveDrag(id: string, pageY: number) {
    const active = drag.current;
    if (active?.id === id && Number.isFinite(pageY)) {
      trackIngredientPointer(active, pageY);
      dragOffset.setValue(ingredientDragDisplacement(active, scrollFrame.current.offset));
    }
  }

  // Swiping a low row opens Cancel and Delete under it. Bring them into view.
  function showDeleteActions(pageBottom: number) {
    const frame = scrollFrame.current;
    const overflow = pageBottom + 8 - (frame.top + frame.height);
    if (frame.height > 0 && overflow > 0) {
      editorScroll.current?.scrollTo({ y: frame.offset + overflow, animated: true });
    }
  }

  function finishDrag(id: string, pageY?: number) {
    const active = drag.current;
    if (active?.id !== id) return;
    drag.current = null;
    dragOffset.setValue(0);
    setDragged(undefined);
    if (pageY === undefined || !Number.isFinite(pageY)) return;
    trackIngredientPointer(active, pageY);
    if (active.moved) {
      const distance = ingredientDragDisplacement(active, scrollFrame.current.offset);
      const target = ingredientDropIndex(ingredients, layouts.current, id, distance);
      if (target !== null) {
        setIngredients((items) =>
          items === ingredients ? moveRecipeIngredient(items, id, target) : items,
        );
      }
    }
  }

  return (
    <View
      style={styles.stretch}
      onTouchStartCapture={({ nativeEvent }) => {
        // A second contact can target another field in the editor on iOS.
        if (nativeEvent.touches.length > 1) swipeVersion.current += 1;
      }}
    >
      <View style={styles.header}>
        <IconButton label={t.back} glyph="‹" onPress={onBack} />
        <Text accessibilityRole="header" style={styles.title}>
          {current ? words.edit : words.create}
        </Text>
      </View>
      <ScrollView
        ref={editorScroll}
        scrollEnabled={dragged === undefined}
        scrollEventThrottle={16}
        onLayout={({ nativeEvent: { layout } }) => {
          scrollFrame.current.height = layout.height;
          editorScroll.current?.measure((_x, _y, _width, _height, _pageX, pageY) => {
            scrollFrame.current.top = pageY;
          });
        }}
        onScroll={({ nativeEvent: { contentOffset } }) => {
          scrollFrame.current.offset = contentOffset.y;
          if (drag.current) {
            dragOffset.setValue(
              ingredientDragDisplacement(drag.current, scrollFrame.current.offset),
            );
          }
        }}
        onContentSizeChange={(_width, height) => {
          scrollFrame.current.contentHeight = height;
        }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
      >
        <TextInput
          accessibilityLabel={words.name}
          placeholder={words.name}
          placeholderTextColor={colors.muted}
          value={name}
          onChangeText={setName}
          style={[local.field, local.name]}
        />
        <View style={local.yield}>
          <View style={local.yieldCard}>
            <Text style={styles.meta}>{words.servings}</Text>
            <TextInput
              accessibilityLabel={words.servings}
              inputMode="decimal"
              value={servingsText ?? displayAmount(current?.servings ?? 1, locale)}
              onChangeText={setServingsText}
              selectTextOnFocus
              style={local.yieldInput}
            />
          </View>
          <View style={local.yieldCard}>
            <Text style={styles.meta}>{words.cookedWeight}</Text>
            <View style={local.yield}>
              <TextInput
                accessibilityLabel={`${words.cookedWeight} (g)`}
                inputMode="decimal"
                placeholder="—"
                placeholderTextColor={colors.muted}
                value={
                  weightText ??
                  (current?.cookedWeightG === undefined
                    ? ""
                    : displayAmount(current.cookedWeightG, locale))
                }
                onChangeText={setWeightText}
                selectTextOnFocus
                style={[local.yieldInput, styles.stretch]}
              />
              <Text style={styles.meta}>g</Text>
            </View>
          </View>
        </View>
        {preview && (
          <ServingPreview
            preview={preview.portion}
            words={words}
            language={language}
            locale={locale}
          />
        )}
        <View style={styles.row}>
          <Text accessibilityRole="header" style={[styles.title, styles.stretch]}>
            {words.ingredients}
            {ingredients.length > 0 && <Text style={styles.meta}> · {ingredients.length}</Text>}
          </Text>
          {preview && (
            <Text style={styles.meta}>
              {nutrientValue(roundNutritionForDisplay(preview.batch).kcal, locale, "kcal")}{" "}
              {words.total}
            </Text>
          )}
        </View>
        {ingredients.length > 0 && (
          <View style={local.ingredients}>
            {ingredients.map((ingredient, index) => {
              const id = ingredient.original.id;
              return (
                <Animated.View
                  key={id}
                  // Keep the native wrapper stable when drag styles appear under a held grip.
                  collapsable={false}
                  onLayout={({ nativeEvent: { layout } }) => {
                    layouts.current.set(id, { y: layout.y, height: layout.height });
                  }}
                  style={[
                    dragged === id && local.draggedIngredient,
                    dragged === id && { transform: [{ translateY: dragOffset }] },
                  ]}
                >
                  <IngredientRow
                    draft={ingredient}
                    kcal={
                      items[index]
                        ? roundNutritionForDisplay(recipeIngredientNutrition(items[index])).kcal
                        : null
                    }
                    language={language}
                    locale={locale}
                    compact={compact}
                    textScale={textScale}
                    reorder={
                      ingredients.length > 1
                        ? {
                            index,
                            total: ingredients.length,
                            start: (pageY) => startDrag(id, pageY),
                            move: (pageY) => moveDrag(id, pageY),
                            end: (pageY) => finishDrag(id, pageY),
                            step: (direction) =>
                              setIngredients((items) =>
                                moveRecipeIngredient(
                                  items,
                                  id,
                                  items.findIndex(({ original }) => original.id === id) + direction,
                                ),
                              ),
                          }
                        : undefined
                    }
                    deleteRevealed={deleteRevealed === id}
                    swipeVersion={swipeVersion}
                    onDeleteActionsBottom={showDeleteActions}
                    onDeleteReveal={(revealed) =>
                      setDeleteRevealed((active) => {
                        if (revealed) return id;
                        return active === id ? null : active;
                      })
                    }
                    onChange={(changes) =>
                      setIngredients((items) =>
                        items.map((item) =>
                          item.original.id === id ? { ...item, ...changes } : item,
                        ),
                      )
                    }
                    onRemove={() => {
                      layouts.current.delete(id);
                      setDeleteRevealed((active) => (active === id ? null : active));
                      setIngredients((items) => items.filter((item) => item.original.id !== id));
                    }}
                  />
                </Animated.View>
              );
            })}
          </View>
        )}
        {hasPackagedIngredients && (
          <SourceLink uri={openFoodFactsLicenseUrl} title={t.openFoodFactsLicense} />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: searchOpen }}
          onPress={() => {
            cancelIngredientRefresh();
            setSearchOpen(!searchOpen);
            setAddFailed(false);
          }}
          style={({ pressed }) => [local.add, pressed && styles.pressed]}
        >
          <Text style={styles.actionText}>{searchOpen ? words.close : `+  ${words.add}`}</Text>
        </Pressable>
        {searchOpen && (
          <IngredientSearch
            catalog={catalog}
            packagedCache={packagedCache}
            onPackagedCacheRetry={onPackagedCacheRetry}
            refreshing={refreshing}
            showPackagedLicense={!hasPackagedIngredients}
            onCatalogRetry={onCatalogRetry}
            customFoods={customFoods}
            language={language}
            onPick={addIngredient}
            onUseSaved={selectSavedIngredient}
          />
        )}
        {addFailed && (
          <Text accessibilityRole="alert" style={styles.error}>
            {words.ingredientError}
          </Text>
        )}
      </ScrollView>
      <View style={[styles.footer, local.footer]}>
        {error && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        <PrimaryButton title={words.save} onPress={submit} disabled={refreshing} />
      </View>
    </View>
  );
}

function ServingPreview({
  preview,
  words,
  language,
  locale,
}: {
  preview: Food["nutrition"];
  words: RecipeCopy;
  language: Language;
  locale: string;
}) {
  const nutrients = roundNutritionForDisplay(preview.nutrients);
  const grams = preview.portionSize?.amount;
  return (
    <View style={local.preview}>
      <View style={local.previewEnergy}>
        <Text style={[styles.heading, styles.numbers]}>
          {nutrientValue(nutrients.kcal, locale, "kcal")}
        </Text>
        <Text accessibilityRole="header" style={styles.meta}>
          {words.perServing}
          {grams !== undefined && ` · ${displayNumber(grams, locale)} g`}
        </Text>
      </View>
      <View style={local.macroGroup}>
        {macros.map(({ label, nutrient, color }) => (
          <View key={nutrient} style={local.macro}>
            <Text style={[styles.body, styles.numbers, { color }]}>
              {nutrientValue(nutrients[nutrient], locale, "g")}
            </Text>
            <Text style={styles.meta}>{strings[language][label]}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function IngredientRow({
  draft,
  kcal,
  language,
  locale,
  compact,
  textScale,
  reorder,
  deleteRevealed,
  swipeVersion,
  onDeleteReveal,
  onDeleteActionsBottom,
  onChange,
  onRemove,
}: {
  draft: IngredientDraft;
  kcal: number | null;
  language: Language;
  locale: string;
  compact: boolean;
  textScale: number;
  reorder?: IngredientReorder;
  deleteRevealed: boolean;
  swipeVersion: RefObject<number>;
  onDeleteReveal: (revealed: boolean) => void;
  onDeleteActionsBottom: (pageBottom: number) => void;
  onChange: (changes: PortionChanges) => void;
  onRemove: () => void;
}) {
  const [unitOpen, setUnitOpen] = useState(false);
  const deleteActions = useRef<ComponentRef<typeof View>>(null);
  const swipeStart = useRef<{
    x: number;
    y: number;
    version: number;
    identifier: GestureResponderEvent["nativeEvent"]["identifier"];
  } | null>(null);
  const claimSwipe = ({ nativeEvent: { pageX, pageY, touches } }: GestureResponderEvent) => {
    const origin = swipeStart.current;
    if (!origin || touches.length !== 1 || origin.version !== swipeVersion.current) return false;
    const dx = Math.abs(pageX - origin.x);
    return dx > 8 && dx > Math.abs(pageY - origin.y) * 2;
  };
  const { original, unit } = draft;
  const name = original.food.name;
  const t = strings[language];
  const words = copy[language];
  const units = ingredientUnits(draft);
  const unitName = (unit: Portion["unit"]) => (unit === "portion" ? t.portion : unit);
  const amount = draft.amount ?? displayAmount(original.portion.amount, locale);
  const amountWidth = Math.ceil(Math.max(44, amount.length * 9 + 8) * textScale);
  const actions = reorder
    ? [
        ...(reorder.index > 0 ? [{ name: "decrement", label: words.moveUp }] : []),
        ...(reorder.index + 1 < reorder.total
          ? [{ name: "increment", label: words.moveDown }]
          : []),
      ]
    : [];
  return (
    <View style={local.ingredient}>
      <View style={[local.ingredientLine, compact && local.ingredientLineCompact]}>
        <View
          style={[local.ingredientIdentity, compact ? local.ingredientNameWide : styles.stretch]}
        >
          {reorder && (
            <View
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={words.reorder(name)}
              accessibilityValue={{
                min: 1,
                max: reorder.total,
                now: reorder.index + 1,
                text: words.position(reorder.index + 1, reorder.total),
              }}
              accessibilityActions={actions}
              onAccessibilityAction={({ nativeEvent: { actionName } }) => {
                if (actionName === "decrement") reorder.step(-1);
                if (actionName === "increment") reorder.step(1);
              }}
              onStartShouldSetResponder={({ nativeEvent }) => nativeEvent.touches.length === 1}
              onResponderGrant={({ nativeEvent: { pageY } }) => reorder.start(pageY)}
              onResponderMove={({ nativeEvent: { touches, pageY } }) => {
                if (touches.length === 1) reorder.move(pageY);
                else reorder.end();
              }}
              onResponderRelease={({ nativeEvent: { pageY } }) => reorder.end(pageY)}
              onResponderTerminationRequest={() => false}
              onResponderTerminate={() => reorder.end()}
              hitSlop={gripSlop}
              style={local.ingredientHandle}
            >
              <Text
                accessibilityElementsHidden
                importantForAccessibility="no"
                allowFontScaling={false}
                style={local.grip}
              >
                ⋮⋮
              </Text>
            </View>
          )}
          <View
            onTouchStart={({ nativeEvent: { pageX, pageY, identifier, touches } }) => {
              swipeStart.current =
                touches.length === 1
                  ? { x: pageX, y: pageY, identifier, version: swipeVersion.current }
                  : null;
            }}
            // Claim a clearly sideways move before Android's scroll view passes its touch slop.
            // While the keyboard is up the scroll view holds the touch and is not asked, so a
            // drifting swipe can still be cancelled there. A straight swipe and × still work.
            onMoveShouldSetResponder={claimSwipe}
            // On Android a grant that returns true stops the native scroll view intercepting.
            onResponderGrant={() => true}
            onResponderTerminationRequest={() => false}
            onTouchCancel={() => {
              swipeStart.current = null;
            }}
            onTouchEnd={({ nativeEvent: { pageX, pageY, identifier, touches } }) => {
              const origin = swipeStart.current;
              swipeStart.current = null;
              if (
                !origin ||
                touches.length !== 0 ||
                origin.identifier !== identifier ||
                origin.version !== swipeVersion.current
              )
                return;
              const revealed = ingredientDeleteReveal(
                deleteRevealed,
                pageX - origin.x,
                pageY - origin.y,
              );
              if (revealed !== deleteRevealed) onDeleteReveal(revealed);
            }}
            style={[styles.stretch, local.swipeArea]}
          >
            <Text style={styles.body}>{name}</Text>
            {original.food.id.provider === "open-food-facts" && (
              <Text style={styles.meta}>{t.openFoodFactsCredit}</Text>
            )}
          </View>
        </View>
        <View style={local.amount}>
          <TextInput
            accessibilityLabel={`${words.ingredientAmount(name)} (${unitName(unit)})`}
            inputMode="decimal"
            value={amount}
            onChangeText={(amount) => onChange({ amount })}
            selectTextOnFocus
            style={[local.amountInput, { width: amountWidth }]}
          />
          {units.length === 1 ? (
            <Text style={styles.meta}>{unitName(unit)}</Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: unitOpen }}
              accessibilityLabel={`${words.unit(name)}, ${unitName(unit)}`}
              onPress={() => setUnitOpen(!unitOpen)}
              style={local.unit}
            >
              <Text style={styles.actionText}>{unitName(unit)} ⌄</Text>
            </Pressable>
          )}
        </View>
        <Text style={[styles.meta, styles.numbers, local.ingredientCalories]}>
          {nutrientValue(kcal, locale, "kcal")}
        </Text>
        {deleteRevealed ? (
          <View style={local.removePlaceholder} />
        ) : (
          <IconButton label={words.remove(name)} glyph="×" onPress={onRemove} />
        )}
      </View>
      {unitOpen && (
        <View style={local.units}>
          {units.map((choice) => (
            <Pressable
              key={choice}
              accessibilityRole="button"
              accessibilityState={{ selected: unit === choice }}
              onPress={() => {
                onChange(ingredientUnitChange(draft, choice));
                setUnitOpen(false);
              }}
              style={[local.unitOption, unit === choice && local.selected]}
            >
              <Text style={unit === choice ? styles.actionText : styles.body}>
                {unitName(choice)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {deleteRevealed && (
        <View
          ref={deleteActions}
          onLayout={() =>
            deleteActions.current?.measure((_x, _y, _width, height, _pageX, pageY) =>
              onDeleteActionsBottom(pageY + height),
            )
          }
          style={local.swipeActions}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={words.cancelDeleteLabel(name)}
            onPress={() => onDeleteReveal(false)}
            style={({ pressed }) => [local.swipeAction, pressed && styles.pressed]}
          >
            <Text style={styles.actionText}>{words.cancelDelete}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={words.deleteIngredientLabel(name)}
            onPress={onRemove}
            style={({ pressed }) => [
              local.swipeAction,
              local.swipeDelete,
              pressed && styles.pressed,
            ]}
          >
            <Text style={local.swipeDeleteText}>{words.deleteIngredient}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function IngredientSearch({
  catalog,
  packagedCache,
  onPackagedCacheRetry,
  refreshing,
  showPackagedLicense,
  onCatalogRetry,
  customFoods,
  language,
  onPick,
  onUseSaved,
}: {
  catalog: CatalogDatabase | "error" | null;
  packagedCache: PackagedFoodCache | "error" | null;
  onPackagedCacheRetry: () => void;
  refreshing: boolean;
  showPackagedLicense: boolean;
  onCatalogRetry: () => void;
  customFoods: readonly Food[];
  language: Language;
  onPick: (food: Food) => void;
  onUseSaved: () => void;
}) {
  const t = strings[language];
  const words = copy[language];
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [cacheAttempt, setCacheAttempt] = useState(0);
  const [blsResult, setBlsResult] = useState<{
    catalog: CatalogDatabase;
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
  const term = query.trim();
  useEffect(() => {
    if (!packagedCache || packagedCache === "error" || !term) return;
    const timer = setTimeout(() => {
      setCachedResult({
        cache: packagedCache,
        query: term,
        attempt: cacheAttempt,
        foods: searchCachedPackagedFoods(packagedCache, term),
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [packagedCache, term, cacheAttempt]);

  useEffect(() => {
    if (!catalog || catalog === "error" || !term) return;
    let active = true;
    const timer = setTimeout(() => {
      void searchBls(catalog, term, language)
        .catch(() => null)
        .then((foods) => {
          if (active) setBlsResult({ catalog, query: term, language, attempt, foods });
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [catalog, term, language, attempt]);

  const fold = (value: string) => value.normalize("NFC").toLocaleLowerCase(language);
  const normalized = fold(term);
  const matches = customFoods.filter((food) => fold(food.name).includes(normalized));
  const bls =
    term &&
    blsResult?.catalog === catalog &&
    blsResult.query === term &&
    blsResult.language === language &&
    blsResult.attempt === attempt
      ? blsResult.foods
      : undefined;
  const cached =
    !term || packagedCache === "error"
      ? []
      : cachedResult?.cache === packagedCache &&
          cachedResult.query === term &&
          cachedResult.attempt === cacheAttempt
        ? cachedResult.foods
        : undefined;

  return (
    <View style={styles.card}>
      <TextInput
        accessibilityLabel={words.search}
        placeholder={words.search}
        placeholderTextColor={colors.muted}
        autoCorrect={false}
        clearButtonMode="while-editing"
        returnKeyType="search"
        editable={!refreshing}
        value={query}
        maxLength={120}
        onChangeText={setQuery}
        style={local.search}
      />
      {refreshing && (
        <Notice text={t.loading} pending action={{ label: t.useCachedFood, onPress: onUseSaved }} />
      )}
      {showPackagedLicense && cached && cached.length > 0 && (
        <SourceLink uri={openFoodFactsLicenseUrl} title={t.openFoodFactsLicense} />
      )}
      {[...matches, ...(cached ?? []), ...(bls ?? [])].map((food) => (
        <Pressable
          key={`${food.id.provider}:${food.id.sourceId}`}
          accessibilityRole="button"
          accessibilityState={{ disabled: refreshing }}
          disabled={refreshing}
          onPress={() => onPick(food)}
          style={({ pressed }) => [styles.row, local.result, pressed && styles.pressed]}
        >
          <View style={styles.stretch}>
            <Text style={styles.body}>{food.name}</Text>
            <Text style={styles.meta}>
              {food.id.provider === "open-food-facts"
                ? t.openFoodFactsCredit
                : food.id.provider === "bls"
                  ? t.bls
                  : words.customFood}
            </Text>
          </View>
          <Text style={styles.actionText}>+</Text>
        </Pressable>
      ))}
      {term !== "" && catalog === "error" && (
        <Notice
          text={words.catalogUnavailable}
          action={{ label: t.retry, onPress: onCatalogRetry }}
        />
      )}
      {term !== "" && packagedCache === "error" && (
        <Notice
          text={t.favoriteCacheUnavailable}
          action={{ label: t.retry, onPress: onPackagedCacheRetry }}
        />
      )}
      {!refreshing &&
        term !== "" &&
        ((catalog !== "error" && bls === undefined) || cached === undefined) && (
          <Notice text={t.loading} pending />
        )}
      {bls === null && (
        <Notice
          text={t.searchError}
          action={{ label: t.retry, onPress: () => setAttempt((value) => value + 1) }}
        />
      )}
      {cached === null && (
        <Notice
          text={t.packagedCacheSearchError}
          action={{ label: t.retry, onPress: () => setCacheAttempt((value) => value + 1) }}
        />
      )}
      {term !== "" &&
        packagedCache !== "error" &&
        matches.length === 0 &&
        bls?.length === 0 &&
        cached?.length === 0 && <Text style={styles.meta}>{t.noResults}</Text>}
    </View>
  );
}

const local = StyleSheet.create({
  field: { color: colors.text, backgroundColor: colors.surface, borderRadius: 16 },
  name: { minHeight: 54, paddingHorizontal: 14, fontSize: 20, fontWeight: "700" },
  yield: { flexDirection: "row", alignItems: "center", gap: 10 },
  yieldCard: {
    flex: 1,
    alignSelf: "stretch",
    backgroundColor: colors.surface,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingTop: 10,
    justifyContent: "space-between",
  },
  yieldInput: { minHeight: 44, color: colors.text, fontSize: 20, paddingVertical: 4 },
  preview: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    padding: 14,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  previewEnergy: { gap: 2 },
  macroGroup: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  macro: { alignItems: "center", gap: 2 },
  ingredients: { backgroundColor: colors.surface, borderRadius: 16 },
  swipeActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    paddingBottom: 8,
  },
  swipeAction: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 12,
  },
  swipeDelete: { backgroundColor: "#C9433F" },
  swipeDeleteText: { color: "#FFFFFF", textAlign: "center", fontSize: 13, fontWeight: "700" },
  removePlaceholder: { width: 44, height: 44 },
  swipeArea: { minHeight: 44, justifyContent: "center" },
  draggedIngredient: { backgroundColor: colors.field, zIndex: 1 },
  ingredient: {
    paddingHorizontal: 8,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  ingredientLine: { minHeight: 54, flexDirection: "row", alignItems: "center", gap: 8 },
  ingredientLineCompact: { flexWrap: "wrap", justifyContent: "space-between", paddingVertical: 8 },
  ingredientNameWide: { flexBasis: "100%" },
  ingredientCalories: { flexShrink: 1 },
  ingredientIdentity: { minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 },
  ingredientHandle: {
    width: gripWidth,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  grip: { color: colors.muted, fontSize: 17 },
  amount: {
    minHeight: 44,
    backgroundColor: colors.field,
    borderRadius: 22,
    flexDirection: "row",
    flexShrink: 1,
    alignItems: "center",
    paddingHorizontal: 8,
  },
  amountInput: {
    minWidth: 44,
    flexShrink: 1,
    minHeight: 44,
    textAlign: "right",
    paddingVertical: 6,
    paddingRight: 3,
    color: colors.text,
    fontSize: 15,
  },
  unit: {
    minHeight: 44,
    minWidth: 44,
    flexShrink: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  units: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    paddingBottom: 8,
  },
  unitOption: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    justifyContent: "center",
    backgroundColor: colors.field,
  },
  selected: { backgroundColor: colors.accentSoft },
  add: {
    minHeight: 52,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
  },
  search: {
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: colors.field,
    color: colors.text,
    fontSize: 16,
  },
  result: {
    minHeight: 44,
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  footer: { gap: 8 },
});
