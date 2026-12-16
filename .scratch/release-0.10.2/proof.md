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
