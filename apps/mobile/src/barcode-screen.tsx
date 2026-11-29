import type { PackagedFood } from "@edo/core";
import type { BarcodeSettings, CameraView as ExpoCameraView } from "expo-camera";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  AppState,
  Keyboard,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type BarcodeResult, barcodeNotice, openFoodFactsLicenseUrl } from "./barcode";
import type { Strings } from "./strings";
import { colors, DetailHeader, displayNumber, Notice, nutrientValue, styles } from "./ui";

const productCodes: BarcodeSettings = {
  barcodeTypes: ["ean13", "ean8", "upc_a", "upc_e", "itf14"],
};
const candidatePageSize = 100;
const basisLabels = {
  "per-100-g": "per100g",
  "per-100-ml": "per100ml",
  "per-portion": "perPortion",
} as const;

export function BarcodeScreen({
  t,
  locale,
  date,
  code,
  result,
  pending,
  onSubmit,
  onPick,
  onBack,
  onSearch,
  openCameraInitially,
}: {
  t: Strings;
  locale: string;
  date: string;
  code: string;
  result: BarcodeResult | null;
  pending: boolean;
  onSubmit: (code: string, cameraUpcE: boolean) => void;
  onPick: (food: PackagedFood) => void;
  onBack: () => void;
  onSearch?: () => void;
  openCameraInitially?: boolean;
}) {
  const { height, fontScale } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const compactCamera = height - top - bottom < Math.max(440, 280 + 94 * fontScale);
  const [digits, setDigits] = useState(code);
  const [preview, setPreview] = useState<{ view: typeof ExpoCameraView; session: object } | null>(
    null,
  );
  const [opening, setOpening] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [torch, setTorch] = useState(false);
  const [focusManual, setFocusManual] = useState(false);
  const [cameraError, setCameraError] = useState<"denied" | "unavailable" | null>(null);
  const isForeground =
    AppState.currentState !== "inactive" && AppState.currentState !== "background";
  const [foreground, setForeground] = useState(isForeground);
  const foregroundRef = useRef(isForeground);
  const cameraSession = useRef<object | null>(null);
  const submitting = useRef(false);

  useLayoutEffect(() => {
    const appState = AppState.addEventListener("change", (state) => {
      foregroundRef.current = state === "active";
      setForeground(foregroundRef.current);
      if (!foregroundRef.current) {
        setCameraReady(false);
        setTorch(false);
      }
    });
    return () => {
      appState.remove();
      cameraSession.current = null;
    };
  }, []);

  useEffect(() => {
    if (!pending && result) submitting.current = false;
  }, [pending, result]);

  const openOnEntry = useEffectEvent(() => void openCamera());
  useEffect(() => {
    if (openCameraInitially) openOnEntry();
  }, [openCameraInitially]);

  function closeCamera() {
    cameraSession.current = null;
    setPreview(null);
    setOpening(false);
    setCameraReady(false);
    setTorch(false);
  }

  async function openCamera() {
    if (cameraSession.current || submitting.current || pending) return;
    const session = {};
    cameraSession.current = session;
    setOpening(true);
    setCameraError(null);
    setFocusManual(false);
    Keyboard.dismiss();
    try {
      const { Camera, CameraView } = await import("expo-camera");
      if (cameraSession.current !== session) return;
      const existing = await Camera.getCameraPermissionsAsync();
      if (cameraSession.current !== session) return;
      const permission =
        existing.granted || !existing.canAskAgain
          ? existing
          : await Camera.requestCameraPermissionsAsync();
      if (cameraSession.current !== session) return;
      if (!permission.granted) {
        closeCamera();
        setCameraError("denied");
        return;
      }
      setPreview({ view: CameraView, session });
      setOpening(false);
    } catch {
      if (cameraSession.current !== session) return;
      closeCamera();
      setCameraError("unavailable");
    }
  }

  function submit(value: string, compressedUpc = false) {
    const entered = value.trim();
    if (!entered || pending || submitting.current) return;
    submitting.current = true;
    closeCamera();
    setDigits(entered);
    Keyboard.dismiss();
    onSubmit(entered, compressedUpc);
  }

  function back() {
    closeCamera();
    onBack();
  }

  function searchByName() {
    closeCamera();
    (onSearch ?? onBack)();
  }

  const CameraView = preview?.view;
  const currentResult = digits.trim() === code ? result : null;
  const lookupDisabled = pending || !digits.trim();

  if (preview && CameraView && foreground) {
    const controls = (
      <>
        <View style={[local.cameraBefore, compactCamera && local.compactCameraBefore]}>
          <View style={[local.cameraHeader, compactCamera && local.compactCameraHeader]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.back}
              onPress={back}
              style={({ pressed }) => [local.cameraIcon, pressed && styles.pressed]}
            >
              <Text style={local.cameraGlyph}>×</Text>
            </Pressable>
            <View style={[local.cameraTitle, compactCamera && local.compactCameraTitle]}>
              <Text accessibilityRole="header" style={styles.title}>
                {t.scanBarcode}
              </Text>
              <Text style={styles.meta}>{date}</Text>
            </View>
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel={t.barcodeTorch}
              accessibilityState={{ checked: torch, disabled: !cameraReady }}
              disabled={!cameraReady}
              onPress={() => setTorch((enabled) => !enabled)}
              style={({ pressed }) => [
                local.cameraIcon,
                torch && local.cameraIconActive,
                !cameraReady && styles.faded,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[local.cameraGlyph, torch && local.cameraGlyphActive]}>ϟ</Text>
            </Pressable>
          </View>
          <Text style={[styles.title, local.guideLabel, compactCamera && local.compactGuideLabel]}>
            {t.barcodeCameraGuide}
          </Text>
        </View>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={local.reticleRow}
        >
          <View style={local.scrimSide} />
          <View style={[local.reticle, compactCamera && local.compactReticle]}>
            <View style={[local.reticleCorner, local.topLeft]} />
            <View style={[local.reticleCorner, local.topRight]} />
            <View style={[local.reticleCorner, local.bottomLeft]} />
            <View style={[local.reticleCorner, local.bottomRight]} />
            <View style={local.scanLine} />
          </View>
          <View style={local.scrimSide} />
        </View>
        <View style={[local.cameraAfter, compactCamera && local.compactCameraAfter]}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setFocusManual(true);
              closeCamera();
            }}
            style={({ pressed }) => [
              local.cameraManual,
              compactCamera && local.compactCameraManual,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.title}>{t.typeBarcodeNumber}</Text>
          </Pressable>
        </View>
      </>
    );
    return (
      <View style={local.cameraStage}>
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          enableTorch={torch}
          barcodeScannerSettings={productCodes}
          onCameraReady={() => {
            if (cameraSession.current === preview.session && foregroundRef.current)
              setCameraReady(true);
          }}
          onBarcodeScanned={({ data, type }) => {
            if (cameraSession.current === preview.session && foregroundRef.current)
              submit(data, type === "upc_e");
          }}
          onMountError={() => {
            if (cameraSession.current !== preview.session || !foregroundRef.current) return;
            closeCamera();
            setCameraError("unavailable");
          }}
        />
        {compactCamera ? (
          <ScrollView contentContainerStyle={local.compactCameraControls}>{controls}</ScrollView>
        ) : (
          controls
        )}
      </View>
    );
  }

  return (
    <>
      <DetailHeader title={t.scanBarcode} subtitle={date} back={t.back} onBack={back} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        {opening && <Notice text={t.barcodeCameraOpening} pending />}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: pending }}
          disabled={pending}
          onPress={preview || opening ? closeCamera : () => void openCamera()}
          style={[styles.card, local.secondary, pending && styles.faded]}
        >
          <Text style={styles.actionText}>
            {preview || opening ? t.closeBarcodeCamera : t.openBarcodeCamera}
          </Text>
        </Pressable>
        {cameraError && (
          <Text accessibilityLiveRegion="polite" style={styles.meta}>
            {cameraError === "denied" ? t.barcodeCameraDenied : t.barcodeCameraUnavailable}
          </Text>
        )}
        <View style={styles.card}>
          <Text style={styles.meta}>{t.productBarcode}</Text>
          <TextInput
            accessibilityLabel={t.productBarcode}
            placeholder={t.enterBarcode}
            placeholderTextColor={colors.muted}
            value={digits}
            onChangeText={setDigits}
            onFocus={() => setFocusManual(false)}
            autoFocus={focusManual}
            editable={!pending}
            inputMode="numeric"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={() => submit(digits)}
            style={local.input}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: lookupDisabled }}
            disabled={lookupDisabled}
            onPress={() => submit(digits)}
            style={({ pressed }) => [
              styles.primary,
              lookupDisabled && styles.faded,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.primaryText}>{t.lookUpBarcode}</Text>
          </Pressable>
        </View>
        {pending && <Notice text={t.lookingUpBarcode} pending />}
        {!pending && currentResult && (
          <BarcodeResults
            result={currentResult}
            t={t}
            locale={locale}
            onPick={onPick}
            onSearch={searchByName}
          />
        )}
      </ScrollView>
    </>
  );
}

function BarcodeResults({
  result,
  locale,
  t,
  onPick,
  onSearch,
}: {
  result: BarcodeResult;
  locale: string;
  t: Strings;
  onPick: (food: PackagedFood) => void;
  onSearch: () => void;
}) {
  const [showLicenseUrl, setShowLicenseUrl] = useState(false);
  const [visibleCount, setVisibleCount] = useState(candidatePageSize);
  if (result.status !== "found") {
    const { text, canSearch } = barcodeNotice(result.status, t);
    return (
      <Notice text={text} action={canSearch ? { label: t.search, onPress: onSearch } : undefined} />
    );
  }
  return (
    <>
      {result.products.length > 1 && (
        <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.title}>
          {t.barcodeMatches}
        </Text>
      )}
      {result.cached && <Text style={styles.meta}>{t.barcodeCached}</Text>}
      {result.products.slice(0, visibleCount).map((food) => (
        <Pressable
          key={food.id.sourceId}
          accessibilityRole="button"
          onPress={() => onPick(food)}
          style={({ pressed }) => [styles.card, local.product, pressed && styles.pressed]}
        >
          <Text style={styles.title}>{food.name}</Text>
          {food.alternateName && food.alternateName !== food.name && (
            <Text style={styles.body}>{food.alternateName}</Text>
          )}
          <Text style={styles.meta}>{nutritionSummary(food, t, locale)}</Text>
          <Text style={styles.meta}>
            {t.productBarcode} {food.barcode}
          </Text>
        </Pressable>
      ))}
      {visibleCount < result.products.length && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setVisibleCount((count) => count + candidatePageSize)}
          style={local.license}
        >
          <Text style={styles.actionText}>{t.moreBarcodeMatches}</Text>
        </Pressable>
      )}
      <View style={local.credit}>
        <Text style={styles.meta}>{t.openFoodFactsCredit}</Text>
        {showLicenseUrl ? (
          <Text selectable style={styles.meta}>
            {openFoodFactsLicenseUrl}
          </Text>
        ) : (
          <Pressable
            accessibilityRole="link"
            onPress={() =>
              void Linking.openURL(openFoodFactsLicenseUrl).catch(() => setShowLicenseUrl(true))
            }
            style={local.license}
          >
            <Text style={styles.actionText}>{t.openFoodFactsLicense}</Text>
          </Pressable>
        )}
      </View>
    </>
  );
}

function nutritionSummary(food: PackagedFood, t: Strings, locale: string): string {
  const nutrition = food.nutrition;
  if (!nutrition) return t.barcodeNutritionUnavailable;
  const { basis, nutrients, portionSize } = nutrition;
  const details = [
    nutrients.kcal === null
      ? t.barcodeCaloriesUnavailable
      : nutrientValue(nutrients.kcal, locale, "kcal"),
    t[basisLabels[basis]],
  ];
  if (basis === "per-portion" && portionSize) {
    details[1] += ` (${displayNumber(portionSize.amount, locale)} ${portionSize.unit})`;
  }
  if (food.preparation === "prepared") details.push(t.barcodePrepared);
  if (food.preparation === "as-sold") details.push(t.barcodeAsSold);
  return details.join(" · ");
}

const local = StyleSheet.create({
  cameraStage: {
    flex: 1,
    backgroundColor: colors.background,
    overflow: "hidden",
  },
  cameraHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  cameraIcon: {
    width: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
    backgroundColor: "#141517E6",
  },
  cameraIconActive: { backgroundColor: colors.accent },
  cameraGlyph: { color: colors.text, fontSize: 26, lineHeight: 29 },
  cameraGlyphActive: { color: colors.accentText },
  cameraTitle: {
    flex: 1,
    alignItems: "center",
    gap: 2,
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: "#141517E6",
  },
  cameraBefore: {
    flex: 1.8,
    justifyContent: "space-between",
    paddingBottom: 10,
    backgroundColor: "#08090A80",
  },
  cameraAfter: {
    flex: 1,
    paddingTop: 16,
    backgroundColor: "#08090A80",
  },
  guideLabel: {
    alignSelf: "center",
    maxWidth: "90%",
    textAlign: "center",
    borderRadius: 22,
    backgroundColor: "#141517E6",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  reticleRow: { flexDirection: "row" },
  scrimSide: { flex: 1, backgroundColor: "#08090A80" },
  reticle: {
    width: "60%",
    maxWidth: 260,
    aspectRatio: 1.67,
    justifyContent: "center",
  },
  reticleCorner: { position: "absolute", width: 30, height: 30, borderColor: colors.text },
  topLeft: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4, borderTopLeftRadius: 14 },
  topRight: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4, borderTopRightRadius: 14 },
  bottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
    borderBottomLeftRadius: 14,
  },
  bottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 4,
    borderRightWidth: 4,
    borderBottomRightRadius: 14,
  },
  scanLine: { height: 3, marginHorizontal: 14, borderRadius: 2, backgroundColor: colors.accent },
  cameraManual: {
    alignSelf: "center",
    maxWidth: "90%",
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: "#141517E6",
  },
  compactCameraControls: { flexGrow: 1 },
  compactCameraBefore: { flex: 0, gap: 4, paddingBottom: 6 },
  compactCameraHeader: { paddingVertical: 4 },
  compactCameraTitle: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    columnGap: 8,
    paddingVertical: 4,
  },
  compactGuideLabel: { paddingVertical: 4 },
  compactReticle: { width: 134 },
  compactCameraAfter: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: "auto",
    paddingTop: 8,
    paddingBottom: 8,
  },
  compactCameraManual: { paddingVertical: 6 },
  secondary: { alignItems: "center", justifyContent: "center" },
  input: {
    minHeight: 52,
    backgroundColor: colors.field,
    borderRadius: 14,
    color: colors.text,
    fontSize: 17,
    paddingHorizontal: 12,
    fontVariant: ["tabular-nums"],
  },
  product: { minHeight: 52, gap: 6 },
  credit: { alignItems: "flex-start", paddingHorizontal: 4, paddingTop: 4 },
  license: { minHeight: 44, justifyContent: "center" },
});
