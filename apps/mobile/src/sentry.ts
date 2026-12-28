import * as Sentry from "@sentry/react-native";
import * as Updates from "expo-updates";
import { anonymizeEvent, filterBreadcrumb, scrubEvent } from "./diagnostics";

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
    // The native SDKs mark every session with an ID kept for the installation, whatever user is
    // set, and no hook of ours sees sessions before they are sent. So there are none.
    enableAutoSessionTracking: false,
    // Crashes in native code are reported by the native SDKs, which add the installation's ID
    // (Android's device ID, iOS's device_app_hash) where no JavaScript can take it out again.
    // JavaScript errors, fatal ones included, still reach Sentry through the hooks below.
    enableNativeCrashHandling: false,
    enableAppHangTracking: false,
    enableWatchdogTerminationTracking: false,
    // No tracing, profiling or replay rates are set, so those integrations don't load at all.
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
    // Nor the native SDKs' other trails, which the report would carry along.
    enableAutoBreadcrumbTracking: false,
    enableActivityLifecycleBreadcrumbs: false,
    enableAppLifecycleBreadcrumbs: false,
    enableSystemEventBreadcrumbs: false,
    maxBreadcrumbs: 30,
    beforeBreadcrumb: filterBreadcrumb,
    beforeSend: scrubEvent,
  });
  // Without a user, Android's SDK names the installation's ID as the user of every event it
  // touches. The same placeholder for everyone keeps that ID out.
  Sentry.setUser({ id: "anonymous" });
  // The global scope's processors run after the integrations' and for every kind of event.
  Sentry.getGlobalScope().addEventProcessor(anonymizeEvent);
}

export type ProblemReport = {
  message: string;
  email: string;
  /** A JPEG: the picker re-encodes every image it returns. */
  screenshot?: { base64: string };
};

/**
 * Sends a report the user wrote. The SDK keeps it on the phone and sends it once there is a
 * connection. Throws when Sentry isn't running, since the SDK would hand out an ID and drop it.
 */
export function sendProblemReport({ message, email, screenshot }: ProblemReport) {
  if (!reportingEnabled) throw new Error("Problem reports aren't configured in this build.");
  if (!Sentry.getClient()?.getDsn()) throw new Error("Sentry didn't start.");
  const attachments = screenshot
    ? [
        {
          filename: "screenshot.jpg",
          contentType: "image/jpeg",
          data: decodeBase64(screenshot.base64),
        },
      ]
    : [];
  Sentry.captureFeedback(
    { message: message.trim(), ...(email.trim() ? { email: email.trim() } : {}) },
    { attachments },
  );
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
