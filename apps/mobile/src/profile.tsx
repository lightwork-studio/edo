import type { DailyNutritionTarget } from "@edo/core";
import { type ReactNode, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { LanguagePreference, Strings } from "./strings";
import { colors, macros, nutrientValue, styles } from "./ui";

function ProfileRow({
  label,
  value,
  expanded,
  icon,
  children,
  onPress,
  onExpandedChange,
}: {
  label: string;
  value?: string;
  expanded?: boolean;
  icon: ReactNode;
  children: ReactNode;
  onPress: () => void;
  onExpandedChange?: (expanded: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={value ? { text: value } : undefined}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      accessibilityActions={
        expanded === undefined ? undefined : [{ name: expanded ? "collapse" : "expand" }]
      }
      onAccessibilityAction={
        onExpandedChange
          ? ({ nativeEvent: { actionName } }) => {
              if (actionName === "expand") onExpandedChange(true);
              if (actionName === "collapse") onExpandedChange(false);
            }
          : undefined
      }
      onPress={onPress}
      style={({ pressed }) => [styles.row, local.row, pressed && styles.pressed]}
    >
      <View
        style={local.icon}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {icon}
      </View>
      <View style={styles.stretch}>{children}</View>
      <Text importantForAccessibility="no" accessibilityElementsHidden style={local.chevron}>
        ›
      </Text>
    </Pressable>
  );
}

export function ProfileScreen({
  t,
  locale,
  target,
  fiberGoal,
  syncNotice,
  languagePreference,
  onLanguageChange,
  onTargets,
  onFddbImport,
  onDiaryFiles,
}: {
  t: Strings;
  locale: string;
  target: DailyNutritionTarget | null;
  fiberGoal: number | null;
  syncNotice: ReactNode;
  languagePreference: LanguagePreference;
  onLanguageChange: (choice: LanguagePreference) => boolean;
  onTargets: () => void;
  onFddbImport?: () => void;
  onDiaryFiles: () => void;
}) {
  const [languageOpen, setLanguageOpen] = useState(false);
  const [languageFailed, setLanguageFailed] = useState(false);
  const languageLabels = { system: t.profileSystemLanguage, en: "English", de: "Deutsch" };
  function setLanguagePicker(open: boolean) {
    setLanguageFailed(false);
    setLanguageOpen(open);
  }
  const energy = target ? nutrientValue(target.kcal, locale, "kcal") : null;
  const amounts = [
    ...(target
      ? macros.map(({ label, nutrient, color }) => ({
          label: t[label],
          initial: t[label].slice(0, 1),
          color,
          value: nutrientValue(target[nutrient], locale, "g"),
        }))
      : []),
    ...(fiberGoal === null
      ? []
      : [
          {
            label: t.fibre,
            initial: t.macroInitials.fibre,
            color: colors.fibre,
            value: nutrientValue(fiberGoal, locale, "g"),
          },
        ]),
  ];
  const spokenTarget =
    amounts.length > 0
      ? [energy, ...amounts.map(({ label, value }) => `${label} ${value}`)]
          .filter(Boolean)
          .join(", ")
      : undefined;
  return (
    <>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          {t.profile}
        </Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={local.section}>
          {t.nutritionTargets}
        </Text>
        <ProfileRow
          label={t.profileNutrition}
          value={spokenTarget}
          icon={
            <View style={local.targetIcon}>
              <View style={local.targetCenter} />
            </View>
          }
          onPress={onTargets}
        >
          <Text style={styles.body}>{t.profileNutrition}</Text>
          {amounts.length > 0 && (
            <View style={local.amounts}>
              {energy && <Text style={[styles.meta, styles.numbers, local.energy]}>{energy}</Text>}
              {amounts.map(({ label, initial, value, color }) => (
                <View key={label} style={local.amount}>
                  <View style={[local.dot, { backgroundColor: color }]} />
                  <Text style={styles.meta}>
                    {initial} {value}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </ProfileRow>
        <Text accessibilityRole="header" style={local.section}>
          {t.profileData}
        </Text>
        {syncNotice}
        {onFddbImport && (
          <ProfileRow
            label={t.fddbImport}
            value="CSV"
            icon={<Text style={styles.actionText}>↓</Text>}
            onPress={onFddbImport}
          >
            <Text style={styles.body}>{t.fddbImport}</Text>
            <Text style={styles.meta}>CSV</Text>
          </ProfileRow>
        )}
        <ProfileRow
          label={t.profileExport}
          icon={
            <View style={local.fileIcon}>
              <View style={local.fileLine} />
              <View style={local.fileLine} />
            </View>
          }
          onPress={onDiaryFiles}
        >
          <Text style={styles.body}>{t.profileExport}</Text>
        </ProfileRow>
        <Text accessibilityRole="header" style={local.section}>
          {t.profileApp}
        </Text>
        <ProfileRow
          label={t.profileLanguage}
          value={languageLabels[languagePreference]}
          expanded={languageOpen}
          icon={<Text style={local.languageIcon}>A</Text>}
          onPress={() => setLanguagePicker(!languageOpen)}
          onExpandedChange={setLanguagePicker}
        >
          <View style={local.languageSummary}>
            <Text style={styles.body}>{t.profileLanguage}</Text>
            <Text style={styles.meta}>{languageLabels[languagePreference]}</Text>
          </View>
        </ProfileRow>
        {languageOpen && (
          <View accessibilityRole="radiogroup" style={styles.card}>
            {(["system", "en", "de"] as const).map((choice) => (
              <Pressable
                key={choice}
                accessibilityRole="radio"
                accessibilityState={{ checked: choice === languagePreference }}
                onPress={() => {
                  const saved = onLanguageChange(choice);
                  setLanguageFailed(!saved);
                  if (saved) setLanguageOpen(false);
                }}
                style={({ pressed }) => [
                  local.languageOption,
                  choice === languagePreference && local.selectedLanguage,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.body, styles.stretch]}>{languageLabels[choice]}</Text>
                {choice === languagePreference && (
                  <Text
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                    style={local.selectedMark}
                  >
                    ✓
                  </Text>
                )}
              </Pressable>
            ))}
            {languageFailed && (
              <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>
                {t.profileLanguageError}
              </Text>
            )}
          </View>
        )}
      </ScrollView>
    </>
  );
}

const local = StyleSheet.create({
  section: { ...styles.meta, marginLeft: 6 },
  row: { minHeight: 52, padding: 10, backgroundColor: colors.surface, borderRadius: 18 },
  icon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.field,
  },
  targetIcon: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderColor: colors.accent,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  targetCenter: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.accent },
  fileIcon: {
    width: 13,
    height: 16,
    borderRadius: 2,
    borderWidth: 1.5,
    borderColor: colors.muted,
    gap: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  fileLine: { width: 5, height: 1, backgroundColor: colors.muted },
  languageIcon: { color: colors.muted, fontSize: 16, fontWeight: "600" },
  languageSummary: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  languageOption: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    padding: 8,
  },
  selectedLanguage: { backgroundColor: colors.accentSoft },
  selectedMark: { color: colors.accent, fontSize: 15 },
  amounts: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 4 },
  amount: { flexDirection: "row", alignItems: "center", gap: 3 },
  energy: { color: colors.text },
  dot: { width: 6, height: 6, borderRadius: 3 },
  chevron: { color: colors.muted, fontSize: 22 },
});
