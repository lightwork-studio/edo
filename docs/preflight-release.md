# Edo iOS Preflight releases

The current `main` revision becomes eligible after its own successful CI push run. The
`edo-preflight` GitHub environment permits deployments from `main` and controls publishing with
`EDO_PREFLIGHT_ENABLED`. **Edo Preflight** also supports manual dispatch against the current
checked revision. Use **force_build** to request a new native archive.

- A runtime qualifies for OTA when fresh App Store Connect data reports its iOS build active
  in the internal **Archive Restore** group. A completed Expo store build and successful EAS
  submission establish the runtime for hosted builds. For local builds, metadata from the
  protected Preflight run ties the packaged runtime to the Apple version and build number.
  A separate job refreshes that evidence after export. The publish job requires a snapshot no
  more than five minutes old and sends the bundle directly to the dedicated `preflight` branch.
- A runtime without a delivered binary builds a signed archive through EAS on GitHub's
  macOS runner. The runner verifies the app identifier, channel and runtime in the IPA and
  checks that Apple has no build with that version and number. It keeps the IPA on the runner,
  records only the archive metadata, submits the verified file, and waits for the build to
  appear in the internal group. Existing hosted handoffs can still submit their build by ID.
- The Expo build step uses the Expo token and existing signing credentials. The App Store
  Connect key is available to the Apple checks and the submission step in the protected
  environment.

The native worker pins Node 24.22.3 and pnpm 10.21.0. Declare Edo's public app variables in the
Preflight build profile so the native and OTA bundles share the same configuration. The Expo
runner parses preview variables as data and requires that every value can be checked against the
profile. Keep the internal TestFlight group and its scope stable. Expo manages the iOS signing certificate and
profile. TestFlight version 0.1.0 build 1 predates Expo Update. Install the first automated
Preflight binary to receive subsequent updates.

Check the installed beta on both platforms before external release.
[Device smoke and recovery checklist](beta-smoke.md)

## Retry and rollback

For a failed build, start a new run on the current checked revision. If a local handoff exists,
the workflow checks Apple for that version and build number and waits for the exact submission.
If Apple still has no record, inspect the originating submission before using `force_build`.
Confirm that no upload is pending before requesting a new archive. For existing hosted archives,
inspect the original workflow if Expo has an archive without a handoff. Investigate Apple
processing rejections or missing group access before starting another build.

To roll back an OTA, set `EDO_PREFLIGHT_ENABLED` to `false`. Wait for active publishing runs to
finish or cancel them, and check whether EAS still has a build or submission in progress.
Republish the previous compatible update only after pending publishing work has stopped. Enable
the workflow again when a checked revision is ready.

If TestFlight eligibility changes between export and publish, the OTA run stops. Confirm the
intended testing group and start a new run to evaluate the current release state.
