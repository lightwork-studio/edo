import * as Sentry from "@sentry/react-native";
import * as Updates from "expo-updates";
import { filterBreadcrumb, scrubEvent } from "./diagnostics";

/**
 * Crash reports and bug reports go to Sentry's EU region. The build profile names the project's
 * public DSN (EXPO_PUBLIC_EDO_SENTRY_DSN in eas.json); without one, as in development and tests,
 * nothing is sent and the report screen is hidden.
 */
const dsn = process.env.EXPO_PUBLIC_EDO_SENTRY_DSN ?? "";

export const reportingEnabled = dsn.length > 0;

export function startCrashReporting() {
  if (!reportingEnabled) return;
  Sentry.init({
    dsn,
    // The update channel tells Preflight from later store builds; the SDK adds the release and the
    // update ID itself.
    environment: Updates.channel || "development",
    sendDefaultPii: false,
    enableAutoSessionTracking: true,
    tracesSampleRate: 0,
    profilesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    enableAutoPerformanceTracing: false,
    enableUserInteractionTracing: false,
    enableCaptureFailedRequests: false,
    enableAutoConsoleLogs: false,
    // No pictures of the screen or its layout, which would show meals and photos.
    attachScreenshot: false,
    attachViewHierarchy: false,
    // The native SDKs' own breadcrumbs: network requests carry the sync server's address, and
    // touches read the labels of what was tapped.
    enableNetworkBreadcrumbs: false,
    enableNetworkEventBreadcrumbs: false,
    enableUserInteractionBreadcrumbs: false,
    enableAppComponentBreadcrumbs: false,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: filterBreadcrumb,
    beforeSend: scrubEvent,
  });
}

export type ProblemReport = {
  message: string;
  email: string;
  screenshot?: { base64: string; mimeType: string };
};

/**
 * Sends a report the user wrote. The SDK keeps it on the phone and sends it once there is a
 * connection. Throws when the report couldn't be handed over.
 */
export function sendProblemReport({ message, email, screenshot }: ProblemReport) {
  if (!reportingEnabled) throw new Error("Problem reports aren't configured in this build.");
  const attachments = screenshot
    ? [
        {
          filename: screenshot.mimeType === "image/png" ? "screenshot.png" : "screenshot.jpg",
          contentType: screenshot.mimeType,
          data: decodeBase64(screenshot.base64),
        },
      ]
    : [];
  const id = Sentry.captureFeedback(
    { message: message.trim(), ...(email.trim() ? { email: email.trim() } : {}) },
    { attachments },
  );
  if (!id) throw new Error("The report wasn't accepted.");
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
