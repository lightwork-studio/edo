# Edo beta smoke and recovery

Use an internal release build and a disposable test diary. Record the platform, device and OS,
app version and build number, source commit, and whether the device used its embedded bundle or an
OTA update. For iOS, also record the TestFlight runtime and update group when available. Test the
same revision on both platforms and record simulator and physical-device results separately.
Keep device and provider checks that you could not exercise open.

## Local diary

- Install a fresh release build on a test device without restoring app data. Before its first
  launch, turn on airplane mode and turn Wi-Fi off. Tap Log, find a generic food from bundled BLS,
  choose a portion and add it. Compare the saved amount, energy and source with the selection.
  Add a separate Quick kcal entry with a known value and check its day total. Record OTA coverage
  on a separate launch after the device receives the update.
- Edit the food portion, add a weigh-in, then force-close and reopen Edo with the radios still off.
  Reopen the original day and verify both diary entries, their amounts and the weigh-in persisted.
  Select another day and check that the original day retains its entries.
- For a release with a diary migration, install it over a supported earlier build containing
  synthetic data. Verify the same diary values and that the upgraded database opens again after
  a restart. Keep the verified migration recovery copy available until the test passes.

## Packaged foods

- With networking available, use a known Open Food Facts barcode to log a test portion. Use the
  star on a different product's detail screen to keep it in Favorites. Record both barcodes and
  the nutrition shown on the device.
- Turn on airplane mode and turn Wi-Fi off. Look up the saved product again by its full barcode
  and find the favorite through Foods. Try a valid barcode never seen by this installation and
  verify that name search remains available. Save a BLS result through that fallback.
- Force-close and reopen in airplane mode. Repeat the cached lookup and favorite check. Record a
  physical-device result as well as any emulator result.
- Test snapshot retention on a spare install. On Android, force-stop Edo and use the system's
  **Clear cache** action for the app. Relaunch with the radios still off. Verify the previously
  cached barcode now offers name search and no product. On a QA catalog, prepare an expired or
  evicted cache entry and switch to a revised product under the same barcode. Look it up online
  and verify the new nutrients appear. After either confirmed change, compare the original
  diary entry's date, portion and saved nutrients with the values recorded before the change.
  Keep this check open if the cache miss or the changed product cannot be demonstrated.
- Under **Log → Data sources**, verify the Max Rubner-Institut credit, transformation note,
  DOI and CC BY 4.0 link for BLS. On a successful barcode result, verify the Open Food Facts
  credit and ODbL link. For the beta artifacts, also verify the separate catalog download,
  immutable manifest and notice. [BLS source and license](https://blsdb.de/download) ·
  [Open Food Facts distribution notes](../packages/off-import/README.md#manual-release-or-backfill)

## Diary files

- On the source test installation, open **Progress → Diary files → Share diary archive**, then
  save the file in a device-local Files or Downloads folder. Use synthetic records. The JSON
  contains private data in clear text, and any retained copy follows the destination's rules.
- In the ordinary Preflight build, use **Progress → Diary files → Import from FDDB →
  Choose FDDB CSV** when available. Save the fixture below as a UTF-8 `edo-test.csv` and select
  it with the native picker. Use `Europe/Berlin` as the source time zone. Expect two new rows and zero already saved.
  Apply the import, restart and check that 27 November 2026 contains both 100 kcal entries.
  Import the same file again and expect zero new and two already saved. Cancel one picker attempt
  and verify the diary is unchanged.

```csv
datum_tag_monat_jahr_stunde_minute;bezeichnung;interne_id;kj;kj_aktivitaeten;fett_g;kh_g;protein_g
27.11.2026 23:45;Soup;0000123;418,4;0;0;;
27.11.2026 23:45;Soup;0000123;418,4;0;0;;
```

### Edo archive restore

- Use the exact internal archive-verification version and build number supplied for this test
  and check that Diary files offers **Choose archive**. The release owner records that build
  under the archive verification issue before testing. Install it on a separate empty device or
  test container so earlier and newer diary schemas stay isolated. [Archive verification issue](https://github.com/lightwork-studio/edo/issues/13)
- Select a compatible synthetic archive while offline. Check the preview, tap **Restore records**,
  restart and compare dates, portions and daily totals with the source. Re-select the same archive
  and verify that it offers zero new records. Cancel one selection and open one invalid fixture.
  In each case the test diary should retain its contents. Record the physical iPhone result.
- If Files returns a missing item or no preview, record the OS and file location. Switch to a
  fully downloaded device-local copy and retry once. Keep the original and leave restore open
  until the preview and restore succeed. FDDB picker results count toward the CSV check.

## What the local pilot stores

- **Diary.** Edo keeps meals, the personal food library, weigh-ins and nutrition targets in
  app-private SQLite storage. Logged foods carry the portion and nutrition values captured when
  they were added. A schema upgrade of an existing versioned diary requires a verified SQLite
  recovery copy. Edo leaves that copy beside the diary. Device backup and transfer coverage
  depends on the platform and device settings.
- **Packaged-food cache.** Edo stores cached Open Food Facts products in a separate SQLite file in
  the operating system's cache directory. It protects favorites and products logged in a window
  covering 30 diary calendar days through today and two future days for travel. Other product
  payloads use a 4 MiB least-recently-used budget. Retained products and SQLite overhead can make
  the file larger. Barcode lookups can recheck cached values after seven days. The operating
  system can clear the cache. Saved portions and nutrition remain available from the diary.
- **Shared diary files.** Edo stages the clear-text JSON in its cache for the device share sheet.
  It attempts to remove staged files at least 24 hours old on startup, foregrounding, local
  midnight while running, and the next export. Cleanup skips the active share. A copy saved
  or shared elsewhere follows the destination's retention rules. [Archive contents](private-archive.md)
- **Catalog lookup.** Bundled BLS search runs on the device. When a build has an online catalog
  configured, barcode lookups can send the code in the path of an unauthenticated HTTPS GET.
  Edo's catalog Worker uses client IP metadata to limit lookup rates.
  [Bundled catalog attribution](../LICENSE.md) · [Open Food Facts attribution](../packages/off-import/README.md)

## Data and support evidence

- Document the release's actual diary storage, system backup and export behavior. Edo's local
  diary runs without an Edo account. Phone backup and device transfer depend on the operating
  system, app configuration and device settings. The packaged-food cache may be purged by the OS.
  [Android Auto Backup](https://developer.android.com/identity/data/autobackup) ·
  [Apple backup guidance](https://developer.apple.com/documentation/foundation/optimizing-your-app-s-data-for-icloud-backup)
- For any system backup or transfer method supported in the beta, back up a known synthetic
  diary, restore to a disposable target and compare dates, portions and totals after reopening.
  Record device backup settings and the outcome. Keep untested methods open.
- Record the catalog freshness results and verify bundled BLS and earlier diary entries remain
  available during a catalog outage. [Catalog refresh checks and recovery](open-food-facts-refresh.md)
- Record sync, MCP, assisted logging and Health checks only for capabilities enabled in the build.
  Keep the account, capture and server state disposable for those checks. Report capability gaps
  separately from a failed smoke test.
- Report failures with the build details, smallest synthetic reproduction, observed behavior and
  expected behavior. Remove private records, custom food names and credentials from captured
  logs or screenshots.

If an OTA fails, preserve the diary and follow the update recovery procedure. If a catalog is at
fault, follow the catalog recovery procedure. For a diary migration or restore failure, preserve
the original database or archive and record the last successful action before retrying.
[iOS Preflight rollback](preflight-release.md#retry-and-rollback) ·
[Catalog recovery](open-food-facts-refresh.md) · [Private diary archive](private-archive.md)
