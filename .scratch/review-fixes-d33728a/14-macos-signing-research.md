# Research: signing and notarizing FleetCommand's macOS release binaries (P9.SS2.SH5.T1)

Scout report for Decision 5. Evidence it builds on: `.scratch/review-fixes-d33728a/13-unsigned-macos-report.md`.
Research only, 2026-12-02. Nothing was spent, signed up for, or run on a Mac.

**Where the answers come from.** Every finding below came from Perplexity in Chrome (four searches), not from the
worker's own knowledge. Perplexity's own source labels are kept. Where Perplexity said a point came from a
third-party guide, a forum, or its own inference, that is marked. The Perplexity sessions:

- S1, signing + notarizing: https://www.perplexity.ai/session/297d0e94-0990-4fc0-bd3c-bf3812df2c8a
- S2, unsigned / ad hoc / self-signed on Sequoia and Tahoe: https://www.perplexity.ai/session/ba5c9518-cd09-40b7-8809-947373fed2e5
- S3, how comparable CLIs ship: https://www.perplexity.ai/session/2326de13-a0e6-43e3-8bbf-5e29e0f04079
- S4, Bun and Deno follow-up: https://www.perplexity.ai/session/df37ec7a-89b4-4978-b400-709d6f9e623d

## 1. What a browser download needs so it runs with no Gatekeeper block (S1)

- **Apple Developer Program: 99 USD per membership year** (regional prices vary; Enterprise is 299 USD and is not
  for this). Source: Apple (developer.apple.com, programs/membership pages, via Perplexity).
- **Certificate: Developer ID Application** for both a CLI binary and an `.app`. A `.pkg` needs a **Developer ID
  Installer** certificate as well (Perplexity: named on Apple's list, exact name not verified by it). Apple
  Development certificates do not pass notarization (third-party guide).
- **Hardened runtime + secure timestamp.** Apple says enable Hardened Runtime for app and command-line targets. A
  typical command (third-party): `codesign --force --options runtime --timestamp --sign "Developer ID Application:
  Name (TEAMID)" <file>`. Every nested executable must be signed first.
  - FleetCommand note: a Bun `--compile` binary needs entitlements for JIT / unsigned executable memory under the
    hardened runtime; Bun's docs describe signing with such an entitlements plist (S3, Bun docs / issue #7208).
- **notarytool.** `xcrun notarytool submit <zip|dmg|pkg> --keychain-profile <profile> --wait`, credentials stored
  once with `notarytool store-credentials`. Ships with Xcode (Apple). On success Apple issues a ticket and
  publishes it online for Gatekeeper.
- **Stapling.** Can staple: `.app`, `.dmg`, flat `.pkg`. Cannot staple: `.zip`, a bare Mach-O CLI binary (third-party,
  consistent with Apple's list). A notarized but unstapled bare binary **still passes Gatekeeper**: Gatekeeper fetches
  the ticket online on first run; stapling only matters offline. For a ZIP, Apple says staple each item, then re-zip.
- **Suggested workflow (S1):** enrol, make the Developer ID Application cert, sign CLI + app with
  `--options runtime --timestamp`, package as DMG or PKG (ZIP works but cannot be stapled), notarize with
  `--wait`, `stapler staple` the container, `stapler validate`.
- FleetCommand fit: today's `.tar.gz` is **not** a format notarytool accepts for submission (it takes zip/dmg/pkg;
  Perplexity's answer lists those, not tar). The notarized binary could still ship inside the tar.gz because the
  ticket is fetched online; this was not confirmed by a source and is the worker's reading.
- GoReleaser's **anchore/quill** can sign and notarize bare binaries from any OS, without a Mac (S3, goreleaser docs);
  native signing needs `codesign`/`xcrun` on a Mac. Either way, this repo forbids GitHub Actions, so it would run on
  the owner's Mac or locally.

## 2. Signing without paying, and what each means for a user (S2)

| Signature | Runs on Apple silicon? | Browser download (quarantined) | curl / gh / Homebrew download |
|---|---|---|---|
| None | **No.** Apple silicon refuses unsigned arm64 code (Eclectic Light, GitHub issues) | n/a | n/a |
| Ad hoc (`codesign -s -`, what Bun's linker writes today) | Yes | **Blocked** on first run; user must use Open Anyway or `xattr` | Runs, no prompt |
| Self-signed cert (like `FleetCommand Local Signing`) | Yes | **Blocked**, same as ad hoc (Perplexity's inference: no source says self-signed differs) | Runs, no prompt |
| Developer ID + notarized | Yes | **Runs** (online ticket check; offline needs a stapled container) | Runs |

- **Quarantine:** browsers, Mail and any app with `LSFileQuarantineEnabled` set `com.apple.quarantine`; Gatekeeper
  checks on first launch, from Terminal too (Eclectic Light). `curl`, `wget`, `git`, `go install` do not set it
  (GitHub issue sources).
- **Control-click > Open is gone** since macOS 15 Sequoia, and still in Tahoe (Apple, AppleInsider). The way in is
  **System Settings > Privacy & Security > Open Anyway**, shown only after one blocked launch (one source: within
  about an hour), then a second prompt asking for an administrator password; the item is saved as an exception
  (support.apple.com). Some developers report users still needing `xattr` after Open Anyway (anecdotal).
- **`xattr -d com.apple.quarantine <file>`** (or `-dr` for an `.app`) removes the mark and the check. Eclectic Light
  advises against it. `sudo spctl --master-disable` re-adds "Anywhere" (system-wide, not something to ask users for).
- Not verified by Perplexity: behaviour on macOS 26.x point releases beyond the above.

## 3. How comparable open-source CLIs ship on macOS (S3, S4)

| Project | macOS release binary | Evidence (per Perplexity) |
|---|---|---|
| GitHub CLI `gh` | **Developer ID signed and notarized**; also a notarized universal `.pkg` | `cli/cli` `deployment.yml`: imports a Developer ID cert in the production environment, App Store Connect API key for notarytool, GoReleaser + `script/sign` on the macOS zips |
| ripgrep | **Not signed or notarized** (only the linker's ad hoc signature); tar.gz + SHA256 + provenance attestation | `BurntSushi/ripgrep` `release.yml`; users get it through Homebrew etc. A Gemini CLI issue shows a bundled `rg` being flagged as quarantined |
| Deno | **Code signed (hardened runtime), no notarization step found** | S4: `denoland/deno` `tools/release/promote_to_release.ts` runs `rcodesign sign` with a .p12 from `APPLE_CODESIGN_KEY`/`APPLE_CODESIGN_PASSWORD`, hardened runtime, `cli/entitlements.plist`; no notarytool/staple step. Whether the .p12 is Developer ID is not stated. Search for "notarize" was rate-limited, so not ruled out. Issue #575 (older): Homebrew deno was ad hoc only; `deno compile` signing support PR #24604 (1.46) |
| Bun | **Not confirmed**; no macOS signing in the GitHub workflow | S4: `oven-sh/bun` `.github/workflows/release.yml` has no codesign/notarize step (its "Sign Release" job is GPG only); builds run on Buildkite (`.buildkite/scripts/release.sh`), not inspected. A truncated third-party snippet claims compiled binaries keep "the Bun runtime's Developer ID signature" (unreliable). S3: signing for `bun build --compile` outputs, PR #17207 (Feb 2025, issue #7208); docs show `codesign` with a JIT entitlements plist; regression #29361 in 1.3.12 |
| GoReleaser / quill | Tool, not a shipped CLI; supports notarizing bare binaries cross-platform | goreleaser.com docs; Anchore uses quill for Syft and Grype |

Open, can be settled on a Mac in a minute (S4): `codesign -dv --verbose=4 $(which bun)` / `deno`
(look for `Authority=Developer ID Application`; `Signature=adhoc` means none) and
`spctl -a -vvv -t install $(which bun)` (`source=Notarized Developer ID` means notarized).

Pattern: the projects that are not notarized (ripgrep; Deno and Bun as far as was found) lean on `curl | sh` install scripts and
Homebrew, which never set the quarantine mark, so the ad hoc signature is enough. `gh`, which ships `.pkg`
installers for browser download, pays for and uses Developer ID + notarization.

## 4. What this means for Decision 5 (the worker's reading, not a recommendation from a source)

- Option 1 (ad hoc, today) is the ripgrep/Deno model. It is fine for `curl`/`gh release download`/Homebrew installs
  and **always** blocked for a browser download on Sequoia/Tahoe until the user clicks Open Anyway (plus admin
  password) or runs `xattr`.
- A free self-signed certificate does **not** help a downloader with Gatekeeper; it only helps the keychain problem
  on the machine that holds the cert (what `src/mac-signing.ts` already does).
- Option 2 (Developer ID + notarization) is the `gh` model: 99 USD/year, hardened runtime with Bun's JIT
  entitlements, submission as zip/dmg/pkg, staple a dmg/pkg (not the bare binary or tar.gz). Its signature is also
  stable across releases, which would also end the downloader's keychain re-prompt (inference).
