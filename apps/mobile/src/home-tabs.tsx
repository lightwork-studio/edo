import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { type HomeTab, homeTabLabels } from "./home-tab-labels";
import type { Strings } from "./strings";
import { colors, fontFace, styles } from "./ui";

export type { HomeTab } from "./home-tab-labels";

const icons = {
  diary: require("../assets/navigation/today.png"),
  "my-foods": require("../assets/navigation/foods.png"),
  progress: require("../assets/navigation/progress.png"),
  profile: require("../assets/navigation/profile.png"),
};

export function HomeTabs({
  t,
  active,
  onTab,
  onLog,
}: {
  t: Strings;
  active: HomeTab;
  onTab: (tab: HomeTab) => void;
  onLog?: () => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const logSize = Math.min(64, Math.max(44, Math.floor(width / 5) - 2));
  const { captions, logCaption } = homeTabLabels(t, width, fontScale);
  const labelInset = fontScale >= 1.2 && local.labelInset;

  function tab(kind: HomeTab) {
    const selected = kind === active;
    return (
      <Pressable
        accessibilityRole="tab"
        accessibilityLabel={captions[kind]}
        accessibilityState={{ selected }}
        onPress={() => onTab(kind)}
        style={({ pressed }) => [local.tab, pressed && styles.pressed]}
      >
        <Image
          source={icons[kind]}
          importantForAccessibility="no"
          style={[local.icon, { tintColor: selected ? colors.accent : colors.muted }]}
        />
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[local.label, labelInset, selected && local.selected]}
        >
          {captions[kind]}
        </Text>
      </Pressable>
    );
  }

  return (
    <View style={local.container}>
      <View pointerEvents="none" style={local.bar} />
      {tab("diary")}
      {tab("my-foods")}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={logCaption}
        accessibilityHint={t.addFood}
        accessibilityState={{ disabled: !onLog }}
        disabled={!onLog}
        onPress={onLog}
        style={({ pressed }) => [local.log, !onLog && styles.faded, pressed && styles.pressed]}
      >
        <View
          style={[local.logCircle, { width: logSize, height: logSize, borderRadius: logSize / 2 }]}
        >
          <Text allowFontScaling={false} importantForAccessibility="no" style={local.plus}>
            +
          </Text>
        </View>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[local.label, labelInset, local.logLabel]}
        >
          {logCaption}
        </Text>
      </Pressable>
      {tab("progress")}
      {tab("profile")}
    </View>
  );
}

const local = StyleSheet.create({
  container: { flexDirection: "row", alignItems: "flex-end", paddingHorizontal: 4 },
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    top: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: "#1A1B1D",
  },
  tab: { flex: 1, minHeight: 56, alignItems: "center", justifyContent: "center", gap: 3 },
  icon: { width: 24, height: 24 },
  label: {
    ...fontFace("600"),
    color: colors.muted,
    fontSize: 11,
    textAlign: "center",
    maxWidth: "100%",
  },
  labelInset: { maxWidth: "92%" },
  selected: { ...fontFace("700"), color: colors.accent },
  log: { flex: 1, alignItems: "center", gap: 3, paddingBottom: 3 },
  logCircle: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accent,
    borderWidth: 4,
    borderColor: "#1A1B1D",
  },
  plus: { ...fontFace("600"), color: colors.accentText, fontSize: 31, lineHeight: 35 },
  logLabel: { color: colors.text },
});
