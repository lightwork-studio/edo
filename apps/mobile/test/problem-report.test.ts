import { afterEach, beforeEach, expect, test, vi } from "vitest";

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureFeedback: vi.fn((..._args: unknown[]) => "event-1" as string | undefined),
}));
vi.mock("@sentry/react-native", () => sentry);
vi.mock("expo-updates", () => ({ channel: "preflight" }));

async function load(dsn: string | undefined) {
  vi.resetModules();
  if (dsn === undefined) delete process.env.EXPO_PUBLIC_EDO_SENTRY_DSN;
  else process.env.EXPO_PUBLIC_EDO_SENTRY_DSN = dsn;
  return import("../src/sentry");
}

beforeEach(() => {
  sentry.init.mockClear();
  sentry.captureFeedback.mockClear();
  sentry.captureFeedback.mockReturnValue("event-1");
});
afterEach(() => {
  delete process.env.EXPO_PUBLIC_EDO_SENTRY_DSN;
});

const dsn = "https://public@o1.ingest.de.sentry.io/2";

test("sends nothing and offers no report without a DSN", async () => {
  const module = await load("");
  expect(module.reportingEnabled).toBe(false);
  module.startCrashReporting();
  expect(sentry.init).not.toHaveBeenCalled();
  expect(() => module.sendProblemReport({ message: "It crashed", email: "" })).toThrow();
  expect(sentry.captureFeedback).not.toHaveBeenCalled();
});

test("starts with personal data off, no replay or screenshots, and the scrubbers", async () => {
  const module = await load(dsn);
  module.startCrashReporting();
  const [options] = sentry.init.mock.calls[0] as [Record<string, unknown>];
  expect(options).toMatchObject({
    dsn,
    environment: "preflight",
    sendDefaultPii: false,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableNetworkBreadcrumbs: false,
    enableUserInteractionBreadcrumbs: false,
  });
  expect(options.beforeSend).toBeTypeOf("function");
  expect(options.beforeBreadcrumb).toBeTypeOf("function");
});

test("sends the message, the address only when given, and the screenshot's bytes", async () => {
  const module = await load(dsn);
  module.sendProblemReport({
    message: "  The barcode scanner froze  ",
    email: " ",
    screenshot: { base64: btoa("\u0089PNG"), mimeType: "image/png" },
  });
  const [feedback, hint] = sentry.captureFeedback.mock.calls[0] as [
    Record<string, unknown>,
    { attachments: { filename: string; contentType: string; data: Uint8Array }[] },
  ];
  expect(feedback).toEqual({ message: "The barcode scanner froze" });
  expect(hint.attachments).toHaveLength(1);
  expect(hint.attachments[0]?.filename).toBe("screenshot.png");
  expect(hint.attachments[0]?.contentType).toBe("image/png");
  expect([...(hint.attachments[0]?.data ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);

  module.sendProblemReport({ message: "Again", email: " anna@example.org " });
  expect(sentry.captureFeedback.mock.calls[1]?.[0]).toEqual({
    message: "Again",
    email: "anna@example.org",
  });
  expect(sentry.captureFeedback.mock.calls[1]?.[1]).toEqual({ attachments: [] });
});

test("says a report failed when Sentry didn't take it", async () => {
  const module = await load(dsn);
  sentry.captureFeedback.mockReturnValue(undefined);
  expect(() => module.sendProblemReport({ message: "It crashed", email: "" })).toThrow();
});
