import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, expect, test } from "vitest";

const require = createRequire(import.meta.url);
const script = fileURLToPath(new URL("../scripts/compose-source-maps.cjs", import.meta.url));
const hasDebugId = require.resolve("@sentry/react-native/scripts/has-sourcemap-debugid.js");
const debugId = "8a7d9c3e-0000-4000-8000-000000000001";

let folder = "";
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

/** Runs the script as the bundle phase does, on a packager map and a Hermes map. */
function compose(packager: Record<string, unknown>) {
  folder = mkdtempSync(join(tmpdir(), "edo-maps-"));
  const [packagerMap, hermesMap, output] = ["packager.map", "hermes.map", "main.jsbundle.map"].map(
    (name) => join(folder, name),
  ) as [string, string, string];
  writeFileSync(
    packagerMap,
    JSON.stringify({
      version: 3,
      sources: ["app.js"],
      names: [],
      mappings: "AAAA;AACA",
      ...packager,
    }),
  );
  writeFileSync(
    hermesMap,
    JSON.stringify({ version: 3, sources: ["main.jsbundle"], names: [], mappings: "AAAA" }),
  );
  const run = spawnSync(process.execPath, [script, packagerMap, hermesMap, "-o", output], {
    encoding: "utf8",
  });
  const check = spawnSync(process.execPath, [hasDebugId, output], { encoding: "utf8" });
  return { run, check, map: JSON.parse(readFileSync(output, "utf8")) as Record<string, unknown> };
}

test("composes the map and carries the bundle's debug ID into it", () => {
  const { run, check, map } = compose({ debugId });
  expect(run.status).toBe(0);
  expect(map.sources).toEqual(["app.js"]);
  expect(map.debugId).toBe(debugId);
  expect(check.status).toBe(0);
});

test("still composes a map without a debug ID, which the build's check then refuses", () => {
  const { run, check, map } = compose({});
  // The build goes on: only the upload to Sentry is skipped, with a warning.
  expect(run.status).toBe(0);
  expect(map).not.toHaveProperty("debugId");
  expect(check.status).toBe(1);
});
