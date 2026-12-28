// Signs the app that scripts/build-app.sh built and packs it for upload. It runs in the publish job,
// next to the Expo token and the App Store Connect key, and the app comes from a job that ran code
// from outside the lockfile. So nothing in the app is run here, and it has to be exactly the kind of
// app expected: one bundle of plain files for this release, without other programs in it.
"use strict";
const { execFileSync } = require("node:child_process");
const { randomUUID, X509Certificate } = require("node:crypto");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const { basename, join } = require("node:path");

const fromEas = createRequire(require.resolve("eas-cli/package.json", { paths: [__dirname] }));
const { parseBinaryPlistBuffer } = fromEas("./build/utils/plist");
const plist = fromEas("@expo/plist").default;

const readPlist = (path) => parseBinaryPlistBuffer(fs.readFileSync(path));

/** Runs a system tool, such as "security import", without the job's credentials in its environment. */
function run(command, args, options = {}) {
  const [program, ...action] = command.split(" ");
  const { PATH, HOME, TMPDIR } = process.env;
  try {
    return execFileSync(program, [...action, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      ...options,
      env: { PATH, HOME, ...(TMPDIR && { TMPDIR }) },
    });
  } catch (error) {
    // Node's own message holds the arguments, and so passwords, and the logs are public.
    throw new Error(`${command} failed (${error.status ?? error.code}).`);
  }
}

/**
 * What the signature lets the app do: what the app config asks for, as far as the provisioning
 * profile allows it, and what Apple expects of every App Store build. Nothing comes from the built app.
 */
function entitlementsFor(requested, allowed, bundleId) {
  const appId = allowed["application-identifier"];
  if (typeof appId !== "string" || appId.replace(/^[^.]+\./, "") !== bundleId) {
    throw new Error(`The provisioning profile is for ${appId}, not ${bundleId}.`);
  }
  if (allowed["get-task-allow"] !== false || allowed["beta-reports-active"] !== true) {
    throw new Error("The provisioning profile isn't for App Store Connect.");
  }
  for (const [name, value] of Object.entries(requested)) {
    // Each entry of a list has to be in the profile as it is. Wildcards there would need a rule.
    const granted = Array.isArray(value)
      ? value.length > 0 &&
        Array.isArray(allowed[name]) &&
        value.every((entry) => typeof entry === "string" && allowed[name].includes(entry))
      : value === true && allowed[name] === true;
    if (!granted) {
      throw new Error(`The provisioning profile doesn't allow ${name}: ${JSON.stringify(value)}.`);
    }
  }
  return {
    ...requested,
    "application-identifier": appId,
    "com.apple.developer.team-identifier": allowed["com.apple.developer.team-identifier"],
    "beta-reports-active": true,
    "get-task-allow": false,
  };
}

/** Refuses anything but plain files and folders: a link could pull a file of this job into the app. */
function plainFiles(folder) {
  const found = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push({ path, folder: true }, ...plainFiles(path));
    else if (entry.isFile() && fs.lstatSync(path).nlink === 1) found.push({ path, folder: false });
    else throw new Error(`The build holds a link or special file: ${path}`);
  }
  return found;
}

/**
 * Checks the unpacked build. Returns its app and the libraries inside, innermost first.
 */
function checkedApp(folder, { bundleId, version, channel, runtime }) {
  const files = plainFiles(folder);
  const names = fs.readdirSync(folder).sort();
  const name = names.find((entry) => /^[A-Za-z0-9]+\.app$/.test(entry));
  if (!name || names.some((entry) => entry !== name && entry !== "Symbols")) {
    throw new Error(`The build should be one app and its Symbols, not: ${names.join(", ")}`);
  }
  const app = join(folder, name);
  const check = (what, got, expected) => {
    if (!expected || got !== expected) {
      throw new Error(`The build's ${what} is ${got}, not ${expected}.`);
    }
  };

  const info = readPlist(join(app, "Info.plist"));
  const updates = readPlist(join(app, "Expo.plist"));
  const fingerprint = join(app, "EXUpdates.bundle", "fingerprint");
  check("bundle ID", info.CFBundleIdentifier, bundleId);
  check("version", info.CFBundleShortVersionString, version);
  check("update channel", updates.EXUpdatesRequestHeaders?.["expo-channel-name"], channel);
  check(
    "runtime version",
    fs.existsSync(fingerprint) ? fs.readFileSync(fingerprint, "utf8").trim() : undefined,
    runtime,
  );

  // It would need a signature and a provisioning profile of its own, and Edo has no extensions. Not by
  // extname, which finds none in a folder named just ".app".
  const program = files.find(({ path }) => path !== app && /\.(app|appex|xpc)$/i.test(path));
  if (program) throw new Error(`The build holds another program: ${program.path}`);

  const libraries = files
    .filter(({ path, folder }) => path.endsWith(folder ? ".framework" : ".dylib"))
    .map(({ path }) => path)
    .sort((a, b) => b.length - a.length);
  return { app, libraries };
}

/**
 * Signs the app in `archive` with the credentials eas-cli got from EAS, and writes it to `ipa`.
 * `expected` says which app it must be: bundleId, version, channel and runtime.
 */
function signApp({ archive, ipa, credentials, entitlements, buildNumber, expected }) {
  if (!/^[0-9]+(\.[0-9]+){0,2}$/.test(buildNumber ?? "")) {
    throw new Error(`Not a build number: ${buildNumber}`);
  }
  const work = fs.mkdtempSync(join(tmpdir(), "edo-sign-"));
  const keychain = join(work, "sign.keychain-db");
  let searched;
  try {
    const payload = join(work, "ipa", "Payload");
    const unpacked = join(work, "unpacked");
    fs.mkdirSync(payload, { recursive: true });
    fs.mkdirSync(unpacked);
    // Neither tar follows a link out of the folder; the links themselves are refused below.
    run("tar", ["-xf", archive, "-C", unpacked]);
    const { app: built } = checkedApp(unpacked, expected);
    const symbols = join(unpacked, "Symbols");
    if (!fs.existsSync(symbols) || fs.readdirSync(symbols).length === 0) {
      throw new Error("The build has no crash symbols.");
    }
    fs.renameSync(symbols, join(work, "ipa", "Symbols"));
    fs.renameSync(built, join(payload, basename(built)));
    // Checked again as iOS reads them: of a key given twice, Apple's parser may take the other one.
    const before = checkedApp(payload, expected);
    for (const name of ["Info.plist", "Expo.plist"]) {
      run("plutil", ["-convert", "binary1", join(before.app, name)]);
    }
    const { app, libraries } = checkedApp(payload, expected);

    const profile = join(app, "embedded.mobileprovision");
    fs.writeFileSync(profile, Buffer.from(credentials.provisioningProfileBase64, "base64"));
    const { Entitlements: allowed, DeveloperCertificates: certificates } = plist.parse(
      run("security cms", ["-D", "-i", profile]),
    );
    const granted = entitlementsFor(entitlements, allowed, expected.bundleId);
    const entitlementsFile = join(work, "entitlements.plist");
    fs.writeFileSync(entitlementsFile, plist.build(granted));

    const password = randomUUID();
    run("security create-keychain", ["-p", password, keychain]);
    run("security set-keychain-settings", [keychain]);
    run("security unlock-keychain", ["-p", password, keychain]);
    const { dataBase64, password: certificatePassword } = credentials.distributionCertificate;
    const certificate = join(work, "certificate.p12");
    fs.writeFileSync(certificate, Buffer.from(dataBase64, "base64"), { mode: 0o600 });
    run("security import", [
      ...[certificate, "-k", keychain, "-f", "pkcs12"],
      ...["-P", certificatePassword ?? "", "-T", "/usr/bin/codesign"],
    ]);
    // Lets codesign use the key without a dialog.
    const partitions = ["-S", "apple-tool:,apple:", "-s", "-k", password];
    run("security set-key-partition-list", [...partitions, keychain]);
    // codesign builds the certificate chain only from keychains in the search list.
    searched = [...run("security list-keychains", ["-d", "user"]).matchAll(/"(.+)"/g)].map(
      ([, path]) => path,
    );
    run("security list-keychains", ["-d", "user", "-s", keychain, ...searched]);

    // The certificate the profile names, by its fingerprint.
    const fingerprints = certificates.map((data) =>
      new X509Certificate(Buffer.from(data, "base64")).fingerprint.replaceAll(":", ""),
    );
    const identity = [...run("security find-identity", [keychain]).matchAll(/\b[0-9A-F]{40}\b/g)]
      .map(([hash]) => hash)
      .find((hash) => fingerprints.includes(hash));
    if (!identity) throw new Error("The provisioning profile names another signing certificate.");

    const sign = (args) =>
      run("codesign --force", [
        ...["--sign", identity, "--keychain", keychain, "--timestamp=none"],
        ...args,
      ]);
    const info = join(app, "Info.plist");
    run("plutil", ["-replace", "CFBundleVersion", "-string", buildNumber, info]);
    for (const path of libraries) sign([path]);
    // The app's signature covers the ones inside it, so it comes last.
    sign(["--generate-entitlement-der", "--entitlements", entitlementsFile, app]);
    // Also that the certificate chains to Apple, which App Store Connect would refuse only later.
    run("codesign --verify", ["--deep", "--strict", "-R=anchor apple generic", app]);

    fs.rmSync(ipa, { force: true });
    run("zip", ["-qry", ipa, "."], { cwd: join(work, "ipa") });
    console.log(
      `Signed ${expected.bundleId} ${expected.version} (${buildNumber}) with ${Object.keys(granted).join(", ")}`,
    );
  } finally {
    if (searched) run("security list-keychains", ["-d", "user", "-s", ...searched]);
    if (fs.existsSync(keychain)) run("security delete-keychain", [keychain]);
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { entitlementsFor, signApp };
