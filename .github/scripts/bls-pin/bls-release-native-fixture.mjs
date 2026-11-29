import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [command, directory, seed] = process.argv.slice(2);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const route = "/catalog-preview/bls";
const port = 39873;
const stateFile = join(directory, "configuration.json");

function makeRelease(label, englishName, kcal) {
  const localAsset = join(directory, label + ".sqlite");
  copyFileSync(seed, localAsset);
  const db = new DatabaseSync(localAsset);
  try {
    const update = db.prepare(
      "UPDATE food SET name = ?, alternate_name = ?, kcal = ? WHERE source_id = 'F503100'",
    );
    assert.equal(update.run(englishName, englishName, kcal).changes, 1);
    db.prepare("UPDATE catalog_metadata SET changes = ?").run(
      "Modified one public sample label and energy value for native verification only.",
    );
    db.exec("INSERT INTO food_search(food_search) VALUES ('rebuild')");
    assert.equal(db.prepare("PRAGMA quick_check(1)").get().quick_check, "ok");
    const metadata = db.prepare("SELECT * FROM catalog_metadata").get();
    const rows = db.prepare("SELECT count(*) AS rows FROM food").get().rows;
    assert.equal(rows, 7140);
    const bytes = readFileSync(localAsset);
    const artifactDigest = sha256(bytes);
    const manifest = Buffer.from(`${JSON.stringify({
      manifestVersion: 1,
      provider: metadata.provider,
      schemaVersion: 1,
      importerVersion: "fixture",
      source: {
        release: metadata.release,
        url: metadata.source_url,
        sha256: "12b7a6ba62807ec9b301eb276f897dc85f99b2292311618dec3749a12d984c91",
      },
      attribution: {
        name: metadata.attribution,
        license: "CC BY 4.0 (" + metadata.license_url + ")",
        changes: metadata.changes,
      },
      artifact: { bytes: bytes.byteLength, sha256: artifactDigest },
      counts: { accepted: rows, rejected: 0 },
    }, null, 2)}\n`);
    const manifestDigest = sha256(manifest);
    const localManifest = join(directory, label + ".json");
    writeFileSync(localManifest, manifest);
    return { artifactDigest, manifestDigest, asset: localAsset, manifest: localManifest };
  } finally {
    db.close();
  }
}

if (command === "prepare") {
  const previous = makeRelease("reviewed", "Fixture pinned banana", 81);
  const next = makeRelease("next", "Fixture newer banana", 87);
  writeFileSync(stateFile, JSON.stringify({ previous, next }));
  console.log("EXPO_PUBLIC_EDO_BLS_PREVIEW_ORIGIN=https://127.0.0.1:" + port);
  console.log("EXPO_PUBLIC_EDO_BLS_PREVIEW_SHA256=" + previous.artifactDigest);
  console.log("EXPO_PUBLIC_EDO_BLS_PREVIEW_MANIFEST_SHA256=" + previous.manifestDigest);
} else {
  assert.equal(command, "serve");
  const { previous, next } = JSON.parse(readFileSync(stateFile, "utf8"));
  let active = previous;
  let received = 0;
  let completed = false;
  let installed = false;
  assert(seed, "The simulator device ID is required");

  function cacheState() {
    try {
      const container = execFileSync(
        "xcrun",
        ["simctl", "get_app_container", seed, "studio.lightwork.edo", "data"],
        { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] },
      ).trim();
      if (!container.startsWith("/")) throw new Error("Simulator container is unavailable");
      const cache = join(container, "Library", "Caches");
      const expected = `${previous.manifestDigest}-${previous.artifactDigest}.sqlite`;
      const installedPath = join(cache, "edo-bls-preview", expected);
      const phasePath = join(cache, "edo-bls-native-stage.json");
      return {
        committed: existsSync(installedPath) &&
          sha256(readFileSync(installedPath)) === previous.artifactDigest,
        native: existsSync(phasePath) ? JSON.parse(readFileSync(phasePath, "utf8")) : null,
      };
    } catch {
      return { committed: false, native: null };
    }
  }

  function write(response, bytes, type) {
    response.writeHead(200, { "Content-Type": type, "Content-Length": bytes.length });
    response.end(bytes);
  }
  function log(outcome, path) {
    appendFileSync(join(directory, "requests.jsonl"), JSON.stringify({ outcome, path }) + "\n");
  }
  const server = createServer({
    cert: readFileSync(join(directory, "cert.pem")),
    key: readFileSync(join(directory, "key.pem")),
  }, (request, response) => {
    const path = request.url;
    if (path === "/health") {
      write(response, Buffer.from("ok"), "text/plain");
      return;
    }
    if (path === "/fixture-status") {
      const { committed, native } = cacheState();
      if (completed && !installed && committed) {
        installed = true;
        log("verified-cache", path);
      }
      write(response, Buffer.from(JSON.stringify({ received, completed, installed, native })), "application/json");
      return;
    }
    if (request.method === "POST" && path === "/fixture-allow-retry") {
      writeFileSync(join(directory, "allow-retry"), "");
      write(response, Buffer.from("ok"), "text/plain");
      return;
    }
    if (request.method === "POST" && path === "/fixture-disconnect") {
      response.once("finish", () => setTimeout(() => process.exit(0), 30));
      write(response, Buffer.from("ok"), "text/plain");
      return;
    }
    if (path === route + "/active.json") {
      log("active", path);
      write(response, readFileSync(active.manifest), "application/json");
      return;
    }
    if (path === route + "/releases/" + previous.manifestDigest + ".json") {
      log("pinned-manifest", path);
      write(response, readFileSync(previous.manifest), "application/json");
      return;
    }
    if (path === route + "/artifacts/" + previous.artifactDigest + ".sqlite") {
      received += 1;
      const bytes = readFileSync(previous.asset);
      if (received === 1) {
        active = next;
        log("interrupted-and-rotated", path);
        response.writeHead(200, {
          "Content-Type": "application/vnd.sqlite3", "Content-Length": bytes.length,
        });
        response.write(bytes.subarray(0, 64));
        setTimeout(() => response.destroy(), 70);
      } else if (existsSync(join(directory, "allow-retry"))) {
        response.once("finish", () => {
          completed = true;
          log("complete-pinned-asset", path);
        });
        write(response, bytes, "application/vnd.sqlite3");
      } else {
        log("deferred-retry", path);
        response.writeHead(503).end();
      }
      return;
    }
    log("unexpected", path);
    response.writeHead(404).end();
  });
  server.on("tlsClientError", (error) => console.error("Fixture TLS handshake:", error.code));
  server.listen(port, "127.0.0.1");
}
