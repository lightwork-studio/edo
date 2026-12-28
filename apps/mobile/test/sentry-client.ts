import {
  Client,
  type ClientOptions,
  createStackParser,
  createTransport,
  type Envelope,
  type Event,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  type Integration,
  initAndBind,
  parseEnvelope,
  resolvedSyncPromise,
  type SeverityLevel,
} from "@sentry/core";

/**
 * A real Sentry client from @sentry/core whose transport keeps the envelopes it would send. Events
 * go through the same steps as on the phone: integrations, scope processors, beforeSend.
 */
class TestClient extends Client<ClientOptions> {
  constructor(options: ClientOptions) {
    super(options);
  }
  eventFromException(exception: unknown) {
    const error = exception as Error;
    return resolvedSyncPromise<Event>({
      exception: { values: [{ type: error.name, value: error.message }] },
    });
  }
  eventFromMessage(message: string, level?: SeverityLevel) {
    return resolvedSyncPromise<Event>({ message, level });
  }
}

export const sent: Envelope[] = [];

export function resetSentry() {
  sent.length = 0;
  getGlobalScope().clear();
  getIsolationScope().clear();
  getCurrentScope().clear();
  getCurrentScope().setClient(undefined);
}

/** Starts the test client with the app's options, plus the integrations given. */
export function startTestClient(
  options: Record<string, unknown>,
  integrations: Integration[] = [],
) {
  initAndBind(TestClient, {
    ...(options as Partial<ClientOptions>),
    integrations,
    stackParser: createStackParser(),
    transport: (transportOptions) =>
      createTransport(transportOptions, (request) => {
        sent.push(
          parseEnvelope(
            typeof request.body === "string" ? request.body : new Uint8Array(request.body),
          ),
        );
        return resolvedSyncPromise({ statusCode: 200 });
      }),
  } as ClientOptions);
}

/** The phone's scope as the native SDKs hand it to deviceContextIntegration. */
export const nativeScope: Integration = {
  name: "NativeScope",
  processEvent(event) {
    event.user = { id: "8d2f0c5e-installation" };
    event.contexts = {
      ...event.contexts,
      app: { app_name: "Edo", device_app_hash: "a1b2c3-hash" },
      device: {
        id: "8d2f0c5e-installation",
        name: "Anna's iPhone",
        model: "iPhone17,1",
        family: "iOS",
        boot_time: "2026-12-28T08:00:00Z",
        timezone: "Europe/Berlin",
        locale: "de_DE",
      },
      os: { name: "iOS", version: "26.2" },
      culture: { locale: "de-DE", timezone: "Europe/Berlin" },
      ota_updates: { emergency_launch_reason: "https://u.expo.dev/abc?token=1234567890abcdef" },
    };
    event.tags = { ...event.tags, native: "tag" };
    event.extra = { ...event.extra, native: "extra" };
    event.breadcrumbs = [
      { category: "device.event", message: "Wi-Fi Anna-Home connected", timestamp: 1 },
      { category: "navigation", data: { from: "diary", to: "food/12?q=oats" }, timestamp: 2 },
    ];
    return event;
  },
};

/** The items of every envelope sent so far, as [header, payload] pairs. */
export function sentItems() {
  return sent.flatMap((envelope) => envelope[1] as unknown[]) as [
    { type: string; filename?: string; content_type?: string },
    unknown,
  ][];
}
