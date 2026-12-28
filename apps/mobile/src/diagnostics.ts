import type { Breadcrumb, ErrorEvent, Event } from "@sentry/react-native";

/**
 * What leaves the phone in a crash report. Edo holds meals, photos, recordings, transcripts and
 * the sync server's address and token, and none of it may reach Sentry. Reports keep the error,
 * its stack and the device, and lose anything that could carry the user's data.
 */

const url = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]+/gi;
const bearer = /\b(bearer|token)(\s*[:=]?\s*)[A-Za-z0-9._~+/=-]{8,}/gi;
const email = /[^\s@"'<>()]+@[^\s@"'<>()]+\.[^\s@"'<>()]+/g;
// Long runs of key-like characters: sync tokens, pairing codes, signed URLs' signatures.
const secret = /\b[A-Za-z0-9_-]{32,}\b/g;

/** Takes addresses, tokens and e-mail addresses out of a message. */
export function scrubText(text: string): string {
  return text
    .replace(url, "[url]")
    .replace(bearer, (_, word: string, gap: string) => `${word}${gap}[filtered]`)
    .replace(email, "[email]")
    .replace(secret, "[filtered]");
}

/** Only these trails stay: which screen and whether the app went to the background. */
const keptCategories = new Set(["navigation", "app.lifecycle"]);

/**
 * Drops every breadcrumb that could hold app data: console output (it can print meals or
 * transcripts), network requests (their URLs reach the sync server), touches (they read button
 * labels such as food names) and anything else not listed above. Navigation keeps only the route
 * names, without their parameters.
 */
export function filterBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (!breadcrumb.category || !keptCategories.has(breadcrumb.category)) return null;
  const kept: Breadcrumb = {
    category: breadcrumb.category,
    timestamp: breadcrumb.timestamp,
    level: breadcrumb.level,
    type: breadcrumb.type,
  };
  if (breadcrumb.message) kept.message = scrubText(breadcrumb.message);
  if (breadcrumb.category === "navigation" && breadcrumb.data) {
    const data: Record<string, string> = {};
    for (const key of ["from", "to"] as const) {
      const value = breadcrumb.data[key];
      if (typeof value === "string") data[key] = routeName(value);
    }
    kept.data = data;
  }
  return kept;
}

/** "food/123?query=oats" becomes "food": the screen, never what was on it. */
function routeName(route: string): string {
  return route.split(/[/?#]/, 1)[0] ?? "";
}

/**
 * Runs on every error event before it is sent. Removes who and what (user, request, extra data,
 * frame variables) and cleans every message the event carries.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;
  delete event.request;
  delete event.extra;
  delete event.server_name;
  if (event.message) event.message = scrubText(event.message);
  if (event.logentry) {
    event.logentry = event.logentry.message
      ? { message: scrubText(event.logentry.message) }
      : undefined;
  }
  for (const exception of event.exception?.values ?? []) {
    // The sync server writes these messages, and they can quote what it was sent. The type says
    // enough.
    if (exception.type === "SyncWireError") delete exception.value;
    else if (exception.value) exception.value = scrubText(exception.value);
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  for (const thread of event.threads?.values ?? []) {
    for (const frame of thread.stacktrace?.frames ?? []) delete frame.vars;
  }
  const ota = event.contexts?.ota_updates;
  if (typeof ota?.emergency_launch_reason === "string") {
    ota.emergency_launch_reason = scrubText(ota.emergency_launch_reason);
  }
  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.flatMap((breadcrumb) => {
      const kept = filterBreadcrumb(breadcrumb);
      return kept ? [kept] : [];
    });
  }
  return event;
}

/**
 * Runs on every event as the last step before it is sent, after the SDK's integrations, which add
 * the phone's own scope: a per-installation user ID, native breadcrumbs, tags and extra data.
 * beforeSend sees only errors, so this also covers problem reports.
 *
 * No event keeps an ID that stays the same on one phone: the user, iOS's device_app_hash and
 * Android's device ID go, and so do the phone's name, boot time, time zone and locale. A problem report keeps only what the user wrote, the release and the
 * device's model and system.
 */
export function anonymizeEvent<T extends Event>(event: T): T {
  delete event.user;
  if (event.type === "feedback") return reportOnly(event);
  const { app, device } = event.contexts ?? {};
  if (app) delete app.device_app_hash;
  if (device) {
    delete device.id;
    delete device.name;
    delete device.boot_time;
    delete device.timezone;
    delete device.locale;
  }
  delete event.contexts?.culture;
  return event;
}

function reportOnly<T extends Event>(event: T): T {
  const { feedback, device, os } = event.contexts ?? {};
  const kept: Event = {
    event_id: event.event_id,
    type: event.type,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    release: event.release,
    dist: event.dist,
    environment: event.environment,
    sdk: event.sdk,
    contexts: {
      ...(feedback ? { feedback } : {}),
      ...(device ? { device: pick(device, ["model", "manufacturer", "family", "brand"]) } : {}),
      ...(os ? { os: pick(os, ["name", "version", "build"]) } : {}),
    },
  };
  for (const key of Object.keys(kept) as (keyof Event)[]) {
    if (kept[key] === undefined) delete kept[key];
  }
  return kept as T;
}

function pick<T extends object>(from: T, keys: string[]): Partial<T> {
  return Object.fromEntries(
    Object.entries(from).filter(([key]) => keys.includes(key)),
  ) as Partial<T>;
}
