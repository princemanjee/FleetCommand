# 0.10.2 staged release: install proofs (task P10.SS1.SH1.T94, 16 Dec 2026)

Staged with `bun run release:stage` at commit `6d0fe15` on `fleet/cmd/P10.SS1.SH1.T94`: `bun run check` passed inside it (3,471 pass, 52 skip, 0 fail), `release:verify` printed `0.10.2 (6d0fe15 2026-12-16)`. Files in the berth's `dist/`: the four archives, `SHA256SUMS` (copied here), `release-notes.md` and `release-draft.md` (copied here). Nothing was tagged, pushed or published.

Each proof installed the staged archive itself, checked against `SHA256SUMS`, by the documented by-hand steps, into a fresh home with its own herdr-core session, then joined another fleet machine:

| Where | Archive | Install | FleetView | Joined |
|---|---|---|---|---|
| PC (Windows 11), throwaway profile | `fleetctl-windows-x64.zip` | `Expand-Archive`, then `upgrade --to %LOCALAPPDATA%\Programs\fleetctl\fleetctl.exe` (folder created) | installed, `herdr-app check` passed | `macstudios-mac-studio connected`; `hc exec --on` returned the Mac's hostname |
| Mac Studio (macOS arm64), throwaway home | `fleetctl-macos-arm64.tar.gz` (binary mode 0755 in the archive, ad hoc signed) | `tar -xzf`, then `upgrade --to ~/.local/bin/fleetctl` (folder created) | installed, check passed | `prince-desktop connected`; `hc exec` returned the PC's hostname |
| Fresh `ubuntu:26.04` container, arm64, on the Mac, user without sudo | `fleetctl-linux-arm64.tar.gz` (0755) | herdr-core and Herdr app from Herdr's installers, then `tar -xzf` and `upgrade --to ~/.local/bin/fleetctl` | installed, check passed | `macstudios-mac-studio connected` through the container relay |
| Fresh `ubuntu:26.04` container, x64 (emulated), on the Mac | `fleetctl-linux-x64.tar.gz` (0755) | herdr-core, then the same steps | not exercised (no Herdr app installed) | `macstudios-mac-studio connected` |

Isolation: the throwaway installs ran with `FLEETCTL_NO_AUTOSTART`, `FLEETCTL_NO_ICON` and `FLEETCTL_NO_WINDOW_SWITCH`; the PC's User PATH was saved and restored exactly. One earlier Mac run without `FLEETCTL_NO_AUTOSTART` re-pointed the Mac's `com.fleetcommand.watcher` launchd job at the throwaway copy; it was restored to the real plist (issue 03). The test containers, temp folders and test herdr-core sessions were removed afterwards.

Found and fixed on the way: `fleetctl upgrade --to` failed when the folder did not exist yet, which broke the documented Windows install on a clean PC; `bun run version:plan` failed on the real 2 MB plan.

## The one-line installer on Linux (task P10.SS1.SH1.T98, 16 Dec 2026)

Linux archives built from commit `5afee93` on `fleet/cmd/P10.SS1.SH1.T98` (`bun build --compile` for `bun-linux-arm64` and `bun-linux-x64`, packed with the UI package as `release:stage` packs them, `SHA256SUMS` beside them) were installed with `scripts/install.sh --download`. The release came from that folder, mounted at `/pub`, through `FLEET_INSTALL_RELEASE_URL=file:///pub FLEET_INSTALL_RELEASE_TAG=v0.10.2`, since no Linux release is published yet. Each container was fresh. The user `t` had password-free sudo, `curl` was installed first (the one-line installer needs it), and the four agent programs were stand-ins, so only FleetCommand's own parts and Herdr's were installed for real. `FLEETCTL_NO_AUTOSTART`, `FLEETCTL_NO_ICON` and `FLEETCTL_NO_WINDOW_SWITCH` were set.

| Where | Result |
|---|---|
| `ubuntu:26.04`, arm64 (native) | Base tools, desktop libraries, Herdr app and core installed; `Release v0.10.2 is published, so it is downloaded (no Bun needed)`; checked with `sha256sum` (no `shasum` in the image); `fleetctl 0.10.2 (5afee93 2026-12-16)`; FleetView installed and `herdr-app check` passed; exit 0; no Bun anywhere. |
| `ubuntu:24.04`, x64 (emulated) | The same, with `fleetctl-linux-x64.tar.gz`; `check passed`; exit 0. A second run skipped every step (`fleetctl-linux-x64.tar.gz (v0.10.2): already downloaded`) and exited 0. |
| `ubuntu:26.04`, x64 (emulated) | Not a FleetCommand result: under the Mac's amd64 emulation that image's `tar` fails with `Cannot open: Function not implemented` while unpacking larger archives, so Herdr's own app installer stopped at step 2 (`Herdr's app installer did not finish`). The same archive unpacked natively on arm64. |
| `ubuntu:26.04`, arm64, no Herdr app, by hand (`tar -xzf`, then `upgrade --to ~/.local/bin/fleetctl`) | `fleetctl` placed; `no herdr-app program ..., so FleetView was not installed`, how to install the app (with its desktop libraries) and `then run: fleetctl install ui`; last line `fleetctl upgrade: /home/t/.local/bin/fleetctl is in place, but FleetView was not installed (see above)`; exit 1. Before this change the same step printed only `no herdr-app program (set HERDR_APP_PATH or put it on PATH)`, and it also exited 1, not 0 as issue 04 says. |

Not proved here: a download from GitHub itself (no release with Linux archives is published yet); the dry runs and stand-in runs in `test/installers.test.ts` cover the GitHub paths. The containers were removed afterwards (`docker run --rm`).
