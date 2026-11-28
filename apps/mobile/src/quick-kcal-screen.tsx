import { useRef, useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { displayAmount, readAmount } from "./diary-view";
import type { Strings } from "./strings";
import { colors, DetailHeader, PrimaryButton, styles } from "./ui";

export function QuickKcalScreen({
  t,
  date,
  locale,
  initialKcal,
  onBack,
  onSave,
}: {
  t: Strings;
  date: string;
  locale: string;
  initialKcal?: number;
  onBack: () => void;
  onSave: (kcal: number) => void;
}) {
  const [input, setInput] = useState(() =>
    initialKcal === undefined ? "" : displayAmount(initialKcal, locale),
  );
  const [saveError, setSaveError] = useState(false);
  const submitted = useRef(false);
  const kcal = readAmount(input);

  function save() {
    if (kcal === null || submitted.current) return;
    submitted.current = true;
    try {
      onSave(kcal);
      Keyboard.dismiss();
    } catch {
      submitted.current = false;
      setSaveError(true);
    }
  }

  return (
    <>
      <DetailHeader title={t.quickKcal} subtitle={date} back={t.back} onBack={onBack} />
      <KeyboardAvoidingView
        style={styles.stretch}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <View style={styles.card}>
            <Text style={styles.body}>{t.energy}</Text>
            <View style={[styles.row, local.field]}>
              <TextInput
                accessibilityLabel={t.quickKcalAmount}
                accessibilityHint={t.quickKcalHelp}
                autoFocus
                inputMode="decimal"
                onChangeText={(value) => {
                  setInput(value);
                  setSaveError(false);
                }}
                placeholder="0"
                placeholderTextColor={colors.muted}
                selectionColor={colors.accent}
                style={[styles.body, styles.stretch, local.input]}
                value={input}
              />
              <Text style={styles.meta}>kcal</Text>
            </View>
            <Text style={styles.meta}>{t.quickKcalHelp}</Text>
          </View>
          {saveError && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t.saveError}
            </Text>
          )}
          <PrimaryButton
            title={initialKcal === undefined ? t.add : t.save}
            disabled={kcal === null}
            onPress={save}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}

const local = StyleSheet.create({
  field: {
    backgroundColor: colors.field,
    borderRadius: 12,
    minHeight: 48,
    paddingHorizontal: 12,
  },
  input: { minHeight: 48, paddingVertical: 8 },
});
