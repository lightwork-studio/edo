import type { Event } from "@sentry/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nativeScope, resetSentry, sentItems, startTestClient } from "./sentry-client";

// @sentry/react-native is @sentry/core with native transport and integrations. Here its functions
// are core's own, and init starts a real core client with the phone's scope added the way
// deviceContextIntegration adds it.
const init = vi.hoisted(() => vi.fn());
vi.mock("@sentry/react-native", async () => {
  const core = await import("@sentry/core");
  return { ...core, init };
});
vi.mock("expo-updates", () => ({ channel: "preflight" }));

async function load(dsn: string | undefined) {
  vi.resetModules();
  if (dsn === undefined) delete process.env.EXPO_PUBLIC_EDO_SENTRY_DSN;
  else process.env.EXPO_PUBLIC_EDO_SENTRY_DSN = dsn;
  return import("../src/sentry");
}

beforeEach(() => {
  resetSentry();
  init.mockReset();
  init.mockImplementation((options: Record<string, unknown>) =>
    startTestClient(options, [nativeScope]),
  );
});
afterEach(() => {
  delete process.env.EXPO_PUBLIC_EDO_SENTRY_DSN;
});

const dsn = "https://public@o1.ingest.de.sentry.io/2";

async function sentEvents() {
  const { getClient } = await import("@sentry/core");
  await getClient()?.flush(1000);
  return sentItems()
    .filter(([header]) => header.type === "event" || header.type === "feedback")
    .map(([, payload]) => payload as Event);
}

test("sends nothing and offers no report without a DSN", async () => {
  const module = await load("");
  expect(module.reportingEnabled).toBe(false);
  module.startCrashReporting();
  expect(init).not.toHaveBeenCalled();
  expect(() => module.sendProblemReport({ message: "It crashed", email: "" })).toThrow();
  expect(await sentEvents()).toEqual([]);
});

test("starts with native crash reports, and without personal data, sessions, rates or native trails", async () => {
  const module = await load(dsn);
  module.startCrashReporting();
  const [options] = init.mock.calls[0] as [Record<string, unknown>];
  expect(options).toMatchObject({
    dsn,
    environment: "preflight",
    sendDefaultPii: false,
    enableAutoSessionTracking: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableNetworkBreadcrumbs: false,
    enableUserInteractionBreadcrumbs: false,
    enableAutoBreadcrumbTracking: false,
    enableActivityLifecycleBreadcrumbs: false,
    enableAppLifecycleBreadcrumbs: false,
    enableSystemEventBreadcrumbs: false,
  });
  // Crash reports are the point: the native handlers stay on.
  for (const handler of [
    "enableNativeCrashHandling",
    "enableAppHangTracking",
    "enableWatchdogTerminationTracking",
  ]) {
    expect(options[handler], handler).not.toBe(false);
  }
  // Unset, so the tracing, profiling and replay integrations don't load.
  for (const rate of [
    "tracesSampleRate",
    "tracesSampler",
    "profilesSampleRate",
    "replaysSessionSampleRate",
    "replaysOnErrorSampleRate",
  ]) {
    expect(options).not.toHaveProperty(rate);
  }
  expect(options.beforeSend).toBeTypeOf("function");
  expect(options.beforeBreadcrumb).toBeTypeOf("function");
});

test("sends a report with what the user wrote, the release and the device, and nothing else", async () => {
  const module = await load(dsn);
  module.startCrashReporting();
  module.sendProblemReport({
    message: "  The barcode scanner froze  ",
    email: " anna@example.org ",
    screenshot: { base64: btoa("\xff\xd8\xff\xe0") },
  });
  const [report, ...others] = await sentEvents();
  expect(others).toEqual([]);
  expect(report?.type).toBe("feedback");
  expect(report?.environment).toBe("preflight");
  // The trace context comes from the scope, new on every launch.
  const { trace: _trace, ...contexts } = report?.contexts ?? {};
  expect(contexts).toEqual({
    feedback: expect.objectContaining({
      message: "The barcode scanner froze",
      contact_email: "anna@example.org",
    }),
    device: { model: "iPhone17,1", family: "iOS" },
    os: { name: "iOS", version: "26.2" },
  });
  for (const key of ["user", "breadcrumbs", "tags", "extra"] as const) {
    expect(report).not.toHaveProperty(key);
  }
  expect(JSON.stringify(report)).not.toMatch(/installation|hash|Anna|Berlin|Wi-Fi/);

  const attachments = sentItems().filter(([header]) => header.type === "attachment");
  expect(attachments).toHaveLength(1);
  expect(attachments[0]?.[0]).toMatchObject({
    filename: "screenshot.jpg",
    content_type: "image/jpeg",
  });
  const [, bytes] = attachments[0] ?? [];
  expect([...(bytes as Uint8Array)]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
});

test("leaves out the address when none is given", async () => {
  const module = await load(dsn);
  module.startCrashReporting();
  module.sendProblemReport({ message: "Again", email: " " });
  const [report] = await sentEvents();
  expect(report?.contexts?.feedback).not.toHaveProperty("contact_email");
  expect(sentItems().filter(([header]) => header.type === "attachment")).toEqual([]);
});

test("strips the installation's IDs and the phone's name from errors", async () => {
  const module = await load(dsn);
  module.startCrashReporting();
  const { captureException } = await import("@sentry/core");
  captureException(new TypeError("Cannot read property 'kcal' of undefined"));
  const [error] = await sentEvents();
  expect(error).not.toHaveProperty("user");
  expect(error).not.toHaveProperty("extra");
  expect(error?.contexts?.app).toEqual({ app_name: "Edo" });
  expect(error?.contexts?.device).toEqual({ model: "iPhone17,1", family: "iOS" });
  expect(error?.contexts).not.toHaveProperty("culture");
  expect(error?.contexts?.ota_updates).toEqual({ emergency_launch_reason: "[url]" });
  expect(error?.breadcrumbs?.map((breadcrumb) => breadcrumb.category)).toEqual(["navigation"]);
  expect(error?.exception?.values?.[0]?.value).toBe("Cannot read property 'kcal' of undefined");
});

test("gives every phone the same user, so Android doesn't fill in the installation's ID", async () => {
  const module = await load(dsn);
  module.startCrashReporting();
  const { getIsolationScope } = await import("@sentry/core");
  expect(getIsolationScope().getUser()).toEqual({ id: "anonymous" });
});

test("says a report failed when Sentry didn't start", async () => {
  const module = await load(dsn);
  // Sentry.init failed, so there is no client: the SDK would hand out an ID and drop the report.
  expect(() => module.sendProblemReport({ message: "It crashed", email: "" })).toThrow(
    "Sentry didn't start.",
  );
  expect(await sentEvents()).toEqual([]);
});
