import type { Breadcrumb, ErrorEvent } from "@sentry/react-native";
import { expect, test } from "vitest";
import { filterBreadcrumb, scrubEvent, scrubText } from "../src/diagnostics";

const syncToken = "e5c1f0a2b3d4c5e6f7a8b9c0d1e2f3a4b5c6d7e8";

test("takes the sync server's address, tokens and e-mail addresses out of a message", () => {
  const message =
    `Sync failed for https://sync.example.org/v1/diary?token=${syncToken} ` +
    `with Bearer ${syncToken} for anna@example.org`;
  const scrubbed = scrubText(message);
  expect(scrubbed).toBe("Sync failed for [url] with Bearer [filtered] for [email]");
  expect(scrubbed).not.toContain(syncToken);
  expect(scrubbed).not.toContain("example.org");
});

test("leaves an ordinary error message readable", () => {
  const message = "TypeError: Cannot read property 'kcal' of undefined";
  expect(scrubText(message)).toBe(message);
});

test("drops console, network and touch breadcrumbs, which can hold meals or addresses", () => {
  const dropped: Breadcrumb[] = [
    { category: "console", message: "Logged 2 eggs and toast (310 kcal)" },
    { category: "fetch", data: { url: `https://sync.example.org/?token=${syncToken}` } },
    { category: "xhr", data: { url: "https://edo.timweb.app/catalog" } },
    { category: "touch", message: "Pressed Oat porridge with blueberries" },
    { category: "ui.click", message: "Save meal" },
    { message: "no category at all" },
  ];
  for (const breadcrumb of dropped) expect(filterBreadcrumb(breadcrumb)).toBeNull();
});

test("keeps navigation with only the screen names", () => {
  const kept = filterBreadcrumb({
    category: "navigation",
    timestamp: 1,
    data: { from: "food/off:4006381333931?query=oats", to: "profile", params: { day: "x" } },
  });
  expect(kept).toEqual({
    category: "navigation",
    timestamp: 1,
    level: undefined,
    type: undefined,
    data: { from: "food", to: "profile" },
  });
});

test("removes who sent an event and what the app held, and cleans what is left", () => {
  const event = {
    event_id: "1",
    user: { id: "user-1", email: "anna@example.org", ip_address: "203.0.113.9" },
    request: { url: `https://sync.example.org/?token=${syncToken}` },
    extra: { meal: "2 eggs" },
    server_name: "Annas-iPhone",
    message: `Pairing with https://sync.example.org failed`,
    exception: {
      values: [
        {
          type: "Error",
          value: `Upload to https://sync.example.org/upload?token=${syncToken} failed`,
          stacktrace: { frames: [{ function: "saveMeal", vars: { meal: "2 eggs" } }] },
        },
      ],
    },
    breadcrumbs: [
      { category: "console", message: "2 eggs" },
      { category: "app.lifecycle", message: "background" },
    ],
  } as unknown as ErrorEvent;

  const scrubbed = scrubEvent(event);

  expect(scrubbed.user).toBeUndefined();
  expect(scrubbed.request).toBeUndefined();
  expect(scrubbed.extra).toBeUndefined();
  expect(scrubbed.server_name).toBeUndefined();
  expect(scrubbed.message).toBe("Pairing with [url] failed");
  expect(scrubbed.exception?.values?.[0]?.value).toBe("Upload to [url] failed");
  expect(scrubbed.exception?.values?.[0]?.stacktrace?.frames?.[0]).toEqual({
    function: "saveMeal",
  });
  expect(scrubbed.breadcrumbs?.map(({ category }) => category)).toEqual(["app.lifecycle"]);
  expect(JSON.stringify(scrubbed)).not.toMatch(/eggs|anna|203\.0\.113|sync\.example/);
});
