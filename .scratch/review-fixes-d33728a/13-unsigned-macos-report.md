# Report: an unsigned macOS fleetctl on a clean Mac, and decision 5

Ticket 13 (review item D2). Report only: no source file was changed.

## What was and was not checked on a Mac

**Nothing was run on a Mac for this report.** It was written on Windows. Every statement below comes from one of three places, and each one is marked:

- **[spike]**: the earlier cross-compile spike, `docs/spikes/cross-compile.md`, which did run on a Mac (macOS 26.6, Apple silicon, Bun 1.4.2) over a remote, non-interactive session.
- **[code]**: this repository's code and docs as they are on `review-fixes-d33728a` (`src/mac-signing.ts`, `src/upgrade.ts`, `src/doctor.ts`, `scripts/upgrade.ts`, `scripts/publish-release.ts`, `scripts/release-targets.ts`, `docs/development.md`). Read, not run.
- **[docs]**: Apple's and Bun's public documentation, listed under Sources. Where a page did not render and the point comes from general knowledge of Apple's documentation, it is marked **[docs, unconfirmed]**.

## What the release ships for macOS [code]

- `bun run release` builds `dist/fleetctl-macos-arm64` with `bun build --compile --target=bun-darwin-arm64` (`scripts/release-targets.ts`). Only Apple silicon is built; there is no Intel binary.
- `bun run release:publish` packs it as `fleetctl-macos-arm64.tar.gz` with the UI folders, writes SHA-256 checksums and creates a GitHub pre-release (`scripts/publish-release.ts`). It does no signing of any kind.
- The release binary therefore carries only the signature Bun's linker adds.

## What a downloaded, unsigned fleetctl does on a clean Mac

1. **It is ad hoc signed, not unsigned.** `bun build --compile` signs the output ad hoc: `codesign -dv` shows `Signature=adhoc`, `flags=adhoc,linker-signed`, `Identifier=a.out`, no team. Apple silicon refuses to run arm64 code with no signature at all, so this signature is what lets it run. It is not a trust signature. [spike]
2. **Whether Gatekeeper looks at it depends on how it was downloaded.** Gatekeeper's first-run check happens only when the file carries the `com.apple.quarantine` mark. A browser download (Safari, Chrome) sets it; `curl` and `gh release download` do not. [spike; docs, unconfirmed for the exact list of programs]
3. **Without the mark it simply runs.** A copy with no mark printed its version and exited 0, with no prompt, even though `spctl --assess` said `rejected`. [spike]
4. **With the mark it does not simply run.** With a hand-added quarantine mark the run hung with no output until killed after 15 s while `syspolicyd` evaluated it; removing the mark (`xattr -d com.apple.quarantine`) made it run at once. A prompt, if one appeared, could not be seen over the remote session, and a hand-written mark is not the same as one a browser writes. [spike]
5. **What the person at the Mac is expected to see.** Apple says that for software whose developer cannot be verified, or that is not notarized (macOS Catalina and later), macOS shows an alert that it "can't verify that the app is free of malware". The person can then open System Settings > Privacy & Security, click **Open Anyway**, and confirm at the prompt that reappears; the program is then saved as an exception. Apple's screenshots are of macOS Sequoia. [docs] Whether a command-line tool started from Terminal shows exactly this alert, and what exit code the shell sees, was **not verified**.
6. **The archive.** The release ships a `.tar.gz`. Whether extracting a quarantined archive (with Archive Utility by double-click, or `tar` in Terminal) passes the mark on to the extracted `fleetctl` was **not verified**. Archive Utility is generally understood to pass it on. [docs, unconfirmed] The tar keeps the execute bit, which the spike found missing on a plain copied file (exit 126 until `chmod +x`). [spike; code for the archive format]
7. **The manual way round it** is `xattr -d com.apple.quarantine <path>` or Open Anyway. Both are documented; neither needs the publisher to pay anything. [spike; docs]

## What FleetCommand's existing Mac signing code covers [code]

`src/mac-signing.ts` (task P10.SS1.SH1.T5) solves a different problem: the **keychain**, not Gatekeeper.

- **Why it exists.** An ad hoc signature's designated requirement is the code hash, so every rebuild looks like a stranger to the keychain and the "Always Allow" on the `starfleet-admin` item is lost; the owner was asked for the login password after every upgrade.
- **What it does.** On the owner's Mac, `bun run upgrade` (`scripts/upgrade.ts`) makes once, then reuses, a self-signed code-signing certificate `FleetCommand Local Signing` in its own password-less keychain at `~/Library/Application Support/FleetCommand/signing.keychain-db`, and signs the build with the identifier `local.fleetcommand.fleetctl`. The designated requirement becomes that identifier plus that certificate, which every later build meets. It works from Terminal and over SSH. `docs/development.md` records this as proved on the owner's Mac.
- **What protects it.** `keepSignedFleetctl` in `src/upgrade.ts` never lets an ad hoc or unsigned build replace an installed fleetctl signed as `local.fleetcommand.fleetctl`. `fleetctl doctor` on a Mac flags an ad hoc fleetctl run by the installed mod, and per `docs/development.md` exits 1 for it.

What it does **not** cover:

- **Gatekeeper.** The certificate is self-signed and local. It is not a Developer ID and nothing is notarized, so a quarantined copy is treated exactly as in the section above.
- **The release.** Signing happens only in `bun run upgrade` on the machine that will run the binary. `release` and `release:publish` never call it, and they cannot: the certificate lives on the owner's Mac and is not trusted anywhere else.
- **A downloader's keychain.** A person who installs the release binary gets the ad hoc build, so they get the same password prompt after every release upgrade that the owner had before P10.SS1.SH1.T5.
- **A downloader's `doctor`.** For that person `fleetctl doctor` would flag the ad hoc fleetctl (and, per the docs, exit 1) and tell them to run `bun run upgrade`, which needs a source checkout they do not have. This was read from the code, not run. It is a follow-up whichever option is chosen; see the last section.

## Decision 5: the options (not chosen)

The owner decides. Costs are as stated by Apple on the day this was written; lead times were not checked.

### Option 1: ad hoc signature (what ships today)

- **What it is.** Keep Bun's ad hoc signature. It can optionally be re-signed ad hoc with a fixed identifier (`codesign --force --sign - --identifier local.fleetcommand.fleetctl`), but the designated requirement of any ad hoc signature stays the code hash.
- **Money.** None.
- **Work.** None for the signature itself. Worth adding: a line in the README and Installation Guide on `xattr -d com.apple.quarantine` / Open Anyway, and making sure the installers' download path uses `curl` or `gh` so no mark is set.
- **What a downloader gets.** A browser download is stopped by Gatekeeper until they use Open Anyway or `xattr`. A `curl` or `gh` download runs. The keychain asks for the password after every release upgrade. `doctor` flags the binary as ad hoc.
- **What the owner gets.** Nothing changes: the owner's own Mac keeps using the local signature through `bun run upgrade`.

### Option 2: paid Developer ID with notarization

- **What it is.** Sign the release binary with a Developer ID Application certificate, with the hardened runtime and a secure timestamp, then submit it to Apple's notary service and publish only the accepted build.
- **Money.** The Apple Developer Program is 99 USD per membership year (or local currency). The fee waiver is only for eligible nonprofits, accredited educational institutions and government bodies. [docs]
- **Work, all on the owner's Mac (no GitHub Actions).**
  - Enrol; create the Developer ID Application certificate; keep the notary credentials (an app-specific password or an App Store Connect API key) as a FleetCommand secret, never in chat or a file in the repo.
  - Change `release:publish` to sign, notarize (`xcrun notarytool submit --wait`) and only then pack and write checksums, so the checksums cover the signed file. The submission is sent as a zip. [docs, unconfirmed]
  - Bun's guide names the entitlements its compiled executables need under a signature: `allow-jit`, `allow-unsigned-executable-memory`, `disable-executable-page-protection`, `allow-dyld-environment-variables`, `disable-library-validation`. [docs] Whether the notary service accepts this binary with them, and whether it then runs under the hardened runtime, was **not tested**.
  - `fleetctl upgrade`'s `keepSignedFleetctl` accepts only `local.fleetcommand.fleetctl`. If the Developer ID build uses another identifier, an upgrade on the owner's Mac will refuse it, so the identifier or that check would have to change.
- **Stapling.** A ticket can be stapled to an app bundle, a disk image or an installer package, not to a bare executable, a zip or a tar. With the current `.tar.gz`, Gatekeeper fetches the ticket online at first run, so a first run without network fails the check. Shipping a signed `.pkg` (which needs a second certificate, Developer ID Installer) or a `.dmg` would allow stapling. [docs, unconfirmed]
- **What a downloader gets.** A browser download runs after the usual one-time "downloaded from the internet" confirmation, with no Open Anyway step. The keychain's "Always Allow" survives release upgrades, since a Developer ID requirement names the team and identifier rather than the code hash. `doctor`'s ad hoc line no longer fires.
- **What it does not change.** Nothing for Windows (SmartScreen is a separate certificate and decision). Nothing for the owner's own machines, which already run without signing or notarization. [spike]
- **Lead time.** Enrolment, identity checks and (for an organisation) a D-U-N-S number can take days. **Not checked.**

## Follow-ups noticed (not done here)

- `fleetctl doctor` on a release install tells the user to run `bun run upgrade`, which needs a source checkout. This applies to both options until the release-install report (review item D, upgrade and sync) is acted on.
- The release ships arm64 only; an Intel Mac cannot run it.
- To close the gaps above, someone at a Mac should browser-download the pre-release `.tar.gz`, extract it by double-click and with `tar`, run `fleetctl --version` from Terminal, and record the dialog, the exit code and whether the mark was carried over.

## Sources

- `docs/spikes/cross-compile.md` (Mac run, macOS 26.6, Bun 1.4.2).
- `src/mac-signing.ts`, `src/upgrade.ts` (`keepSignedFleetctl`), `src/doctor.ts` (`adhocLine`, `installedFleetctls`), `scripts/upgrade.ts`, `scripts/release-targets.ts`, `scripts/publish-release.ts`, `docs/development.md` ("The Mac fleetctl signature").
- Apple, "Safely open apps on your Mac": https://support.apple.com/en-us/102445
- Apple, "What's included" (membership fee and waiver): https://developer.apple.com/programs/whats-included/
- Apple, "Customizing the notarization workflow": https://developer.apple.com/documentation/security/customizing-the-notarization-workflow (the page did not render when fetched; the points cited from it are marked unconfirmed)
- Bun, "Codesign a single-file JavaScript executable on macOS": https://bun.com/docs/guides/runtime/codesign-macos-executable
