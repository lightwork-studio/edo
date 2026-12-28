// Checks the files the sentry job is about to upload, before anything reads them:
//
//   check-sentry-files.cjs build|ota <folder>
//
// They come from jobs that ran untrusted code: the native build, or the export of an update. Only
// regular files with the names those jobs write may be there, no links or anything else, and the
// pair Sentry gets must be complete. Exits 1 and names the part it refused and why, in fixed words
// that never quote a file's name.
const { lstatSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

const name = "[A-Za-z0-9 ._+-]+";
const allowed = {
  build: [
    /^main\.jsbundle$/,
    /^main\.jsbundle\.map$/,
    new RegExp(
      `^dSYMs/${name}\\.dSYM/Contents/(Info\\.plist|Resources/DWARF/${name}|Resources/Relocations/${name}/${name}\\.yml)$`,
    ),
  ],
  ota: [
    /^metadata\.json$/,
    /^assets\/[0-9a-f]{32}$/,
    /^_expo\/static\/js\/ios\/index-[0-9a-f]{32}\.hbc$/,
    /^_expo\/static\/js\/ios\/index-[0-9a-f]{32}\.hbc\.map$/,
  ],
};
const maxFiles = 5000;
const maxBytes = 2 * 1024 ** 3;

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** The part of the artifact a path belongs to, in words for the run's summary. */
function part(path) {
  if (kind === "build") {
    if (path.startsWith("dSYMs/")) return "the dSYMs";
    if (path.startsWith("main.jsbundle")) return "the bundle and its map";
    return "the build's files";
  }
  if (path.startsWith("_expo/")) return "the update's bundle and map";
  if (path.startsWith("assets/")) return "the update's assets";
  return "the update's files";
}

const [kind, folder] = process.argv.slice(2);
const patterns = allowed[kind];
if (!patterns || !folder) fail("nothing: expected build|ota <folder>.");

const files = [];
let bytes = 0;
function walk(relative) {
  for (const entry of readdirSync(join(folder, relative))) {
    const path = relative ? `${relative}/${entry}` : entry;
    const stats = lstatSync(join(folder, path));
    if (stats.isDirectory()) {
      walk(path);
    } else if (stats.isFile()) {
      if (!patterns.some((pattern) => pattern.test(path))) {
        fail(`${part(path)}: a file has a name the job doesn't write.`);
      }
      files.push(path);
      bytes += stats.size;
      if (files.length > maxFiles) fail(`${part(path)}: more files than a release has.`);
      if (bytes > maxBytes) fail(`${part(path)}: more data than a release has.`);
    } else {
      fail(`${part(path)}: an entry isn't a regular file or a folder.`);
    }
  }
}
// Node's own errors quote paths, so they are reported in fixed words too.
try {
  if (!lstatSync(folder).isDirectory()) fail("everything: the folder isn't a folder.");
  walk("");
} catch {
  fail("everything: the files couldn't be read.");
}

if (kind === "build") {
  const bundle = files.includes("main.jsbundle");
  if (bundle !== files.includes("main.jsbundle.map")) {
    fail("the bundle and its map: one of them is missing.");
  }
} else {
  const bundles = files.filter((file) => file.endsWith(".hbc"));
  if (bundles.length !== 1 || !files.includes(`${bundles[0]}.map`)) {
    fail("the update's bundle and map: expected one bundle and its map.");
  }
}
