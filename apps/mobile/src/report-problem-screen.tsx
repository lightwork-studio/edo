import { useRef, useState } from "react";
import {
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ProblemReport } from "./sentry";
import type { Strings } from "./strings";
import { colors, DetailHeader, PrimaryButton, styles } from "./ui";

export type Screenshot = NonNullable<ProblemReport["screenshot"]> & { uri: string };

type Status = "editing" | "sent" | "failed" | "screenshot-failed";

/**
 * A report the user writes: what happened, an address for an answer if they want one, and a
 * screenshot they pick. Nothing from the diary goes with it.
 */
export function ReportProblemScreen({
  t,
  onBack,
  onSend,
  onPickScreenshot,
}: {
  t: Strings;
  onBack: () => void;
  onSend: (report: ProblemReport) => void;
  /** Resolves to null when the user cancels. */
  onPickScreenshot: () => Promise<Screenshot | null>;
}) {
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [screenshot, setScreenshot] = useState<Screenshot | null>(null);
  const [status, setStatus] = useState<Status>("editing");
  const sent = useRef(false);
  const canSend = message.trim().length > 0 && status !== "sent";

  function send() {
    if (!canSend || sent.current) return;
    sent.current = true;
    try {
      onSend({
        message,
        email,
        ...(screenshot
          ? { screenshot: { base64: screenshot.base64, mimeType: screenshot.mimeType } }
          : {}),
      });
      Keyboard.dismiss();
      setStatus("sent");
    } catch {
      sent.current = false;
      setStatus("failed");
    }
  }

  async function pickScreenshot() {
    try {
      const picked = await onPickScreenshot();
      if (picked) setScreenshot(picked);
      setStatus("editing");
    } catch {
      setStatus("screenshot-failed");
    }
  }

  if (status === "sent") {
    return (
      <>
        <DetailHeader title={t.reportProblem} back={t.back} onBack={onBack} />
        <View style={styles.content}>
          <View style={styles.card}>
            <Text accessibilityLiveRegion="polite" style={styles.body}>
              {t.reportSent}
            </Text>
          </View>
        </View>
      </>
    );
  }

  return (
    <>
      <DetailHeader title={t.reportProblem} back={t.back} onBack={onBack} />
      <KeyboardAvoidingView
        style={styles.stretch}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <Text style={styles.meta}>{t.reportProblemIntro}</Text>
          <View style={styles.card}>
            <Text style={styles.body}>{t.reportMessage}</Text>
            <TextInput
              accessibilityLabel={t.reportMessage}
              multiline
              onChangeText={(value) => {
                setMessage(value);
                if (status === "failed") setStatus("editing");
              }}
              placeholder={t.reportMessagePlaceholder}
              placeholderTextColor={colors.muted}
              selectionColor={colors.accent}
              style={[styles.body, local.field, local.message]}
              textAlignVertical="top"
              value={message}
            />
            <Text style={styles.body}>{t.reportEmail}</Text>
            <TextInput
              accessibilityLabel={t.reportEmail}
              accessibilityHint={t.reportEmailHelp}
              autoCapitalize="none"
              autoComplete="email"
              autoCorrect={false}
              inputMode="email"
              onChangeText={setEmail}
              placeholderTextColor={colors.muted}
              selectionColor={colors.accent}
              style={[styles.body, local.field]}
              value={email}
            />
            <Text style={styles.meta}>{t.reportEmailHelp}</Text>
          </View>
          {screenshot ? (
            <View style={[styles.card, styles.row]}>
              <Image
                accessibilityLabel={t.reportScreenshot}
                source={{ uri: screenshot.uri }}
                style={local.thumbnail}
              />
              <View style={styles.stretch} />
              <Pressable
                accessibilityRole="button"
                onPress={() => setScreenshot(null)}
                style={({ pressed }) => [styles.action, pressed && styles.pressed]}
              >
                <Text style={styles.actionText}>{t.reportRemoveScreenshot}</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={pickScreenshot}
              style={({ pressed }) => [local.outline, pressed && styles.pressed]}
            >
              <Text style={styles.actionText}>{t.reportAddScreenshot}</Text>
            </Pressable>
          )}
          {status === "screenshot-failed" && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t.reportScreenshotError}
            </Text>
          )}
          {status === "failed" && (
            <Text accessibilityRole="alert" style={styles.error}>
              {t.reportFailed}
            </Text>
          )}
          <PrimaryButton title={t.reportSend} disabled={!canSend} onPress={send} />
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
    paddingVertical: 10,
  },
  message: { minHeight: 120 },
  thumbnail: { width: 56, height: 96, borderRadius: 10, backgroundColor: colors.field },
  outline: {
    minHeight: 48,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
});
