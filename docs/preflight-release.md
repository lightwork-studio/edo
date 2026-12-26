# Edo iOS Preflight releases

The current `main` revision becomes eligible after its own successful CI push run. The
`edo-preflight` GitHub environment permits deployments from `main` and controls publishing with
`EDO_PREFLIGHT_ENABLED`. **Edo Preflight** also supports manual dispatch against the current
checked revision. Use **force_build** to request a new build.

Runs wait for each other and ship in order. Each one compares the revision's runtime version with
that of the newest recorded build:

- **Same runtime:** the revision ships as an OTA update, once fresh App Store Connect data reports
  that build active in the internal **Archive Restore** group. A separate job refreshes that evidence
  after export. The publish job requires a snapshot no more than five minutes old and sends the
  bundle directly to the dedicated `preflight` branch.
- **Another runtime:** testers need a new build, made in these jobs on GitHub's runners:
  - **build** runs `scripts/build-app.sh`, which generates `ios/`, installs the pods and compiles the
    app without signing it. The pods and what they download come from outside the lockfile, so the
    job gets no GitHub environment, no secret and only a token that can read this repository.
  - **publish** holds the credentials. It runs `eas build --local`, which gets the next build number,
    the signing certificate and the profile from Expo, but `scripts/eas-local-build.cjs` takes the
    place of the build and signs the finished app (`scripts/sign-app.cjs`). It then uploads the app.
    A build ships even if `main` moved while it was made.
  - **record** records the build as a GitHub deployment (environment `edo-preflight`, task
    `ios-build`), where later runs look for it.
  - **deliver** waits until the internal group has the build.

The signer runs nothing from the app. It refuses one with another bundle ID, version, update channel
or runtime version, with links in it, or with another program such as an extension. What the app may
do comes from the app config, as far as its provisioning profile allows it. A hijacked pod could
still put its own code into the app, but not take a key. When you add an entitlement, its
provisioning profile on Expo must allow it before the change is merged, or signing fails and nothing
ships. An extension needs support in the signer first.

Declare Edo's public app variables in the Preflight build profile so the native and OTA bundles share
the same configuration. The publishing jobs parse Expo's preview variables as data and require that
every value can be checked against the profile. Keep the internal TestFlight group and its scope
stable. Expo manages the iOS signing certificate and profile. Builds up to 19 were made on Expo's
servers and aren't recorded.

A native module may ask for a pod without an exact version. `pod install` would take the newest
release of it from CocoaPods' public repository, so `apps/mobile/plugins/pinned-pods.js` pins each
to the commit of a release, and `apps/mobile/scripts/check-pods.sh` stops a build with one that has
no pin, or with a Swift package that a pod asks for. When a dependency update brings such a pod or
needs a newer release, look through that release, then pin its commit: the `^{}` line of `git
ls-remote <repository> '<tag>*'`, or the tag's own line if it has none. Changing a pin changes the
runtime version, like any native change.

Check the installed beta on both platforms before external release.
[Device smoke and recovery checklist](beta-smoke.md)

## Retry and rollback

If GitHub finds no macOS runner in time, or **build** or **publish** fails, nothing is recorded.
Re-run the failed jobs, or start a new run on the current checked revision. A re-run ships only while
its revision is still the newest on `main`. If only **record** fails, App Store Connect already has
the build: re-run that job before the next build is recorded, since the newest record counts as the
newest build. After that, dispatch **force_build** instead.

While a recorded build isn't active in the internal group, revisions with its runtime don't ship.
If **deliver** gives up, check the build in App Store Connect. Once the group has it, the next checked
revision ships again. If later runs stopped because testers didn't have the build yet, re-run all jobs
of the newest of them, since re-running only the failed ones doesn't read TestFlight again. Don't
re-run all jobs of the run that made the build: with **force_build** it would make another.
An Apple processing rejection needs investigation before a new **force_build** run.

To roll back an OTA, set `EDO_PREFLIGHT_ENABLED` to `false`. Wait for active publishing runs to
finish or cancel them, and check whether EAS still has a submission in progress.
Republish the previous compatible update only after pending publishing work has stopped. Enable
the workflow again when a checked revision is ready.

If TestFlight eligibility changes between export and publish, the OTA run stops. Confirm the
intended testing group and start a new run to evaluate the current release state.
