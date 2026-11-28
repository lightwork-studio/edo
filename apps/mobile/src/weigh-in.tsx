import { sevenDayWeightAverage, type WeighIn } from "@edo/core";
import { randomUUID } from "expo-crypto";
import { useRef, useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { calendarDate, entryTime, localDay, readAmount } from "./diary-view";
import { latestWeightReadings, validWeighInDay } from "./progress-data";
import type { Strings } from "./strings";
import { colors, displayAmount, displayNumber, PrimaryButton, styles } from "./ui";

function RoundButton({
  label,
  glyph,
  onPress,
  disabled = false,
  large = false,
}: {
  label: string;
  glyph: string;
  onPress: () => void;
  disabled?: boolean;
  large?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.iconButton,
        local.round,
        large && local.step,
        disabled && styles.faded,
        pressed && styles.pressed,
      ]}
    >
      <Text style={local.glyph} maxFontSizeMultiplier={1.5}>
        {glyph}
      </Text>
    </Pressable>
  );
}

export function WeighInScreen({
  today,
  recent,
  readWindow,
  locale,
  t,
  onBack,
  onSave,
}: {
  today: string;
  recent: readonly WeighIn[];
  readWindow: (through: string) => readonly WeighIn[] | null;
  locale: string;
  t: Strings;
  onBack: () => void;
  onSave: (entry: WeighIn) => void;
}) {
  const [id] = useState(randomUUID);
  const [day, setDay] = useState(today);
  const [value, setValue] = useState("");
  const [error, setError] = useState<"day" | "weight" | "save" | null>(null);
  const submitted = useRef(false);
  const lastAttempt = useRef<WeighIn | null>(null);
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 360 || fontScale >= 1.5;
  const selected = validWeighInDay(day, today);
  const kg = readAmount(value);
  const recentEntries = latestWeightReadings(recent).slice(0, 6);
  const dateLabel = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const event = selected && kg !== null ? entryTime(selected, new Date()) : null;
  const candidate =
    event && event.day === selected && kg !== null
      ? { id, localDay: event.day, occurredAt: event.occurredAt, kg }
      : null;
  const window = candidate ? readWindow(candidate.localDay) : null;
  const predicted =
    candidate && window
      ? sevenDayWeightAverage(candidate.localDay, [...window, candidate]).kg
      : null;
  const deltaLabel = new Intl.NumberFormat(locale, {
    signDisplay: "exceptZero",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const adjustmentDisabled = kg === null && recentEntries.length === 0;

  function close() {
    Keyboard.dismiss();
    onBack();
  }

  function adjust(by: number) {
    const baseline = kg ?? recentEntries[0]?.kg;
    if (baseline === undefined) return;
    const next = Math.round((baseline + by) * 10) / 10;
    if (Number.isFinite(next) && next > 0) {
      setError(null);
      setValue(displayAmount(next, locale));
    }
  }

  function save() {
    if (submitted.current) return;
    const now = new Date();
    const chosen = validWeighInDay(day, localDay(now));
    if (!chosen || kg === null) {
      setError(chosen ? "weight" : "day");
      return;
    }
    const prior = lastAttempt.current;
    const { day: recordDay, occurredAt } = entryTime(chosen, now);
    const entry =
      prior?.localDay === recordDay && prior.kg === kg
        ? prior
        : { id, localDay: recordDay, occurredAt, kg };
    lastAttempt.current = entry;
    submitted.current = true;
    try {
      onSave(entry);
      Keyboard.dismiss();
    } catch {
      submitted.current = false;
      setError("save");
    }
  }

  return (
    <Modal animationType="fade" transparent onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={local.overlay}
      >
        <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
        <SafeAreaView
          edges={["bottom"]}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
          style={local.sheet}
        >
          <View style={local.handle} />
          <View style={[styles.header, local.header]}>
            <Text accessibilityRole="header" style={[styles.title, styles.stretch]}>
              {t.addWeight}
            </Text>
            <RoundButton label={t.closeWeightEntry} glyph="×" onPress={close} />
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={local.scroll}
            contentContainerStyle={local.fields}
          >
            <View style={local.date}>
              <Text style={styles.meta}>{t.weighInDay}</Text>
              <TextInput
                accessibilityLabel={t.weighInDay}
                style={[styles.body, local.dateInput]}
                value={day}
                onChangeText={(text) => {
                  setDay(text);
                  setError(null);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={10}
              />
            </View>
            <View style={[styles.row, compact && local.compact]}>
              <RoundButton
                label={t.decreaseWeight}
                glyph="−"
                onPress={() => adjust(-0.1)}
                disabled={adjustmentDisabled}
                large={!compact}
              />
              <View style={local.amount}>
                <TextInput
                  accessibilityLabel={t.weighInAmount}
                  style={[styles.numbers, local.weight, compact && local.compactWeight]}
                  selectionColor={colors.accent}
                  inputMode="decimal"
                  value={value}
                  onChangeText={(text) => {
                    setValue(text);
                    setError(null);
                  }}
                  returnKeyType="done"
                />
                <Text style={[styles.meta, local.unit]}>kg</Text>
              </View>
              <RoundButton
                label={t.increaseWeight}
                glyph="+"
                onPress={() => adjust(0.1)}
                disabled={adjustmentDisabled}
                large={!compact}
              />
            </View>
            {predicted !== null && (
              <Text style={styles.meta}>
                {t.weighInProjected} · {displayNumber(predicted, locale, 1)} kg
              </Text>
            )}
            {error && (
              <Text accessibilityRole="alert" style={styles.error}>
                {error === "day"
                  ? t.invalidWeighInDay
                  : error === "weight"
                    ? t.invalidWeight
                    : t.weightSaveError}
              </Text>
            )}
            {recentEntries.length > 0 && (
              <View style={local.history}>
                <Text accessibilityRole="header" style={styles.meta}>
                  {t.recentWeights}
                </Text>
                {recentEntries.slice(0, 5).map((entry, index) => {
                  const previous = recentEntries[index + 1];
                  return (
                    <View key={entry.id} style={[styles.row, local.recent]}>
                      <Text style={[styles.meta, styles.stretch]}>
                        {dateLabel.format(calendarDate(entry.localDay))}
                      </Text>
                      {previous && (
                        <Text style={styles.meta}>{deltaLabel.format(entry.kg - previous.kg)}</Text>
                      )}
                      <Text style={[styles.body, styles.numbers]}>
                        {displayNumber(entry.kg, locale, 1)} kg
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
          <View style={styles.footer}>
            <PrimaryButton
              title={kg === null ? t.saveWeight : t.saveWeightAmount(displayAmount(kg, locale))}
              onPress={save}
            />
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const local = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "#0009" },
  sheet: {
    maxHeight: "90%",
    backgroundColor: colors.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  handle: {
    alignSelf: "center",
    width: 36,
    height: 5,
    marginTop: 10,
    borderRadius: 3,
    backgroundColor: colors.border,
  },
  header: { marginTop: 6 },
  round: { backgroundColor: colors.field },
  step: { width: 56, height: 56, borderRadius: 28 },
  glyph: { color: colors.text, fontSize: 23 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  fields: { paddingHorizontal: 16, paddingVertical: 8, gap: 10 },
  date: { gap: 4, alignItems: "flex-start" },
  dateInput: {
    backgroundColor: colors.field,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  compact: { gap: 8 },
  amount: {
    minWidth: 0,
    minHeight: 80,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 6,
    backgroundColor: colors.field,
    borderColor: colors.accent,
    borderWidth: 1.5,
    borderRadius: 20,
  },
  weight: {
    minWidth: 0,
    minHeight: 60,
    flex: 1,
    paddingVertical: 0,
    color: colors.text,
    fontSize: 44,
    textAlign: "right",
  },
  compactWeight: { fontSize: 27 },
  unit: { fontSize: 16 },
  history: { gap: 2, marginTop: 4 },
  recent: {
    paddingVertical: 8,
    minHeight: 40,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
