// Composes the Hermes source map in place of React Native's compose-source-maps.js, which the
// bundle build phase runs as $COMPOSE_SOURCEMAP_PATH:
//
//   compose-source-maps.cjs <packager map> <Hermes map> -o <composed map>
//
// React Native deletes the packager's map right after, and only that map holds the debug ID that
// ties crash reports to the composed one. So this copies the ID over first, with Sentry's script.
// The build never fails over the ID: scripts/build-app.sh checks it and says when it's missing.
const { execFileSync } = require("node:child_process");
const { dirname, join } = require("node:path");

const args = process.argv.slice(2);
const [packagerMap] = args;
const output = args[args.indexOf("-o") + 1];
if (!packagerMap || !args.includes("-o") || !output) {
  throw new Error("Expected <packager map> <Hermes map> -o <composed map>.");
}

// React Native's exports leave out its scripts, so both are found next to their package.json.
const run = (pkg, script, scriptArgs) =>
  execFileSync(
    process.execPath,
    [join(dirname(require.resolve(`${pkg}/package.json`)), script), ...scriptArgs],
    { stdio: "inherit" },
  );

run("react-native", "scripts/compose-source-maps.js", args);
try {
  run("@sentry/react-native", "scripts/copy-debugid.js", [packagerMap, output]);
} catch (error) {
  console.warn(`Couldn't copy the debug ID into ${output}: ${error.message}`);
}
