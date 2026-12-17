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

## Windows on ARM (task P10.SS1.SH1.T111, 16 Dec 2026)

**Result.** `fleetctl-windows-arm64.exe` starts and runs natively on Windows on ARM. `scripts/install.ps1`, unchanged, does not finish there on its own; after three preparation steps it finishes every step. Not run on a real ARM device.

**Machine.** Windows 11 Pro 10.0.26100 ARM64, installed fresh from Microsoft's ESD `26100.4349.250607-1500.ge_release_svc_refresh_CLIENTCONSUMER_RET_A64FRE_en-us.esd` (SHA-1 `c78fd344e845d3b17cb91c40bf4a856459da1b6c`, as Microsoft's catalog gives it), in QEMU 11.1.4 with HVF on the Mac Studio. Throwaway VM, local account, not activated, elevated PowerShell 5.1.

**Build.** Commit `fecbc9d`, Bun 1.4.2, `bun build --compile --target=bun-windows-arm64` with the release's `FLEET_BUILD` define and without `--windows-icon` (Bun allows that flag only on Windows), zipped with `layouts`, `mods`, `themes`, `assets` and `ui-history.json`.

### `fleetctl-windows-arm64.exe --version`

```text
Caption        : Microsoft Windows 11 Pro
Version        : 10.0.26100
OSArchitecture : ARM 64-bit Processor
PROCESSOR_ARCHITECTURE (registry): ARM64
SHA256SUMS: 1a637da59dde6ea0a56b16fa3507a7132884958bac95a6286dfcc5544bb185bf  fleetctl-windows-arm64.zip
Get-FileHash: 1a637da59dde6ea0a56b16fa3507a7132884958bac95a6286dfcc5544bb185bf
PE machine: 0xAA64 (0xAA64 = ARM64, 0x8664 = x64)
> .\fleetctl-windows-arm64.exe --version
0.10.2 (fecbc9d 2026-12-17)
exit code: 0
```

`--help` printed the command list, exit 0.

### `install.ps1`

Run as `$env:FLEET_INSTALL_MODE = "download"; irm http://10.0.2.2:8787/f/install.ps1 | iex`, the script being this commit's `scripts/install.ps1` served from the Mac. No release with an ARM archive is published, so `gh` was a stand-in that answered from the folder holding the zip and `SHA256SUMS`; `claude`, `codex`, `opencode` and `agy` were stand-ins. Herdr's installers, winget, Git, Node.js, `fleetctl upgrade` and OpenSSH Server were real.

It was run until it finished. Each stop, in order:

1. **Fresh Windows.** Stopped at its first step, in Herdr's own installer (the core installer has the same check):

   ```text
   == Herdr (app and core)
   herdr: no build for ARM64 Windows yet (x64 only)
   ERROR: The herdr-app installer from https://releases.herdr.dev/app/install.ps1 failed (exit code 1).
   ```

   Done about it: `$env:PROCESSOR_ARCHITECTURE = "AMD64"; irm https://releases.herdr.dev/app/install.ps1 | iex` installed Herdr 0.1.21 and hc 0.1.23 (x64, emulated); `hc --version` answered.

2. **With Herdr in place.** Stopped at Git. winget was v1.9.25200, as shipped:

   ```text
   Failed when searching source: msstore
   0x8a15005e : The server certificate did not match any of the expected values.
   ERROR: Failed to install Git (Git.Git) with winget (exit code -1978335138).
   ```

   Done about it: `winget source remove msstore`. Nothing in this is particular to ARM.

3. **With that source removed.** winget installed `Git-2.56.1.2-arm64.exe` and `node-v26.12.1-arm64.msi`, the installer picked and verified `fleetctl-windows-arm64.zip` and placed `fleetctl.exe`, then stopped at FleetView:

   ```text
   fleetctl install ui: mod check failed: fleet-view
   fleetctl upgrade: C:\Users\t\AppData\Local\Programs\fleetctl\fleetctl.exe is in place, but FleetView was not installed (see above)
   ```

   `herdr-app check` exited -1073741515 (`0xC0000135`, DLL not found): the x64 `herdr-app.exe` imports `VCRUNTIME140.dll`, which was not on the machine. Done about it: `winget install --id Microsoft.VCRedist.2015+.x64 -e --source winget`.

4. **With the runtime installed.** Finished (lines picked from the output, in order):

   ```text
   == Herdr (app and core)
   herdr-app: already installed (skipped)
   herdr-core (hc): already installed (skipped)
   == Core tools (Git, GitHub CLI, Node.js)
   git: already installed (skipped)
   gh: already installed (skipped)
   node: already installed (skipped)
   == FleetCommand (download release: fleetctl and FleetView)
   fleetctl: C:\Users\t\AppData\Local\Programs\fleetctl\fleetctl.exe is already this build
   icon: herdr-app: insignia in place (the original is backed up)
   mod fleet-view: up to date
   fleetctl: C:\Users\t\AppData\Local\Programs\fleetctl\fleetctl.exe answers 0.10.2 (fecbc9d 2026-12-17)
   == Agent programs (Claude Code, Codex, OpenCode, Antigravity)
   == SSH server (OpenSSH Server)
   sshd: installing OpenSSH.Server~~~~0.0.1.0 with Add-WindowsCapability
   sshd: running
   == Summary
   Every step finished.
   ```

   Then, in a new PowerShell with `PATH` read from the registry:

   ```text
   > fleetctl --version
   0.10.2 (fecbc9d 2026-12-17)
   exit code: 0
   C:\Users\t\AppData\Local\Programs\fleetctl\fleetctl.exe
   PE machine: 0xAA64
   sshd: Running
   ```

The fallback for an older release was checked on the same machine, as a dry run with the stand-in's ARM archive taken away:

```text
== FleetCommand (download release: fleetctl and FleetView)
Release v0.10.2 has no fleetctl-windows-arm64.zip; using the x64 build, which Windows on ARM runs under emulation.
[dry-run] would run: gh release download v0.10.2 --repo princemanjee/FleetCommand --pattern fleetctl-windows-x64.zip --pattern SHA256SUMS
```

**Not proved:** a real ARM device; a download from GitHub itself; the Herdr window on screen with FleetView in it; a run without elevation; the real agent programs' installers on ARM.

### To run it again

No special permission is needed on an Apple silicon Mac.

1. Get QEMU 11 (`brew install qemu wimlib`, or their bottles unpacked in a temporary folder, with `qemu-system-aarch64` signed ad hoc with the `com.apple.security.hypervisor` entitlement).
2. Get the ESD above (Microsoft's catalog: `https://go.microsoft.com/fwlink/?LinkId=2156292`). With `wimlib-imagex`: apply image 1 to a folder, export images 2 and 3 (`--boot` on 3) to `sources/boot.wim`, export image 6 as LZX and split it at 3500 MB to `sources/install.swm`. Add an `autounattend.xml` and make the folder a FAT32 disk: `hdiutil create -srcfolder <folder> -fs "MS-DOS FAT32" -layout MBRSPUD -format UDTO <name>`. (An ISO from `hdiutil makehybrid` did not boot.)
3. Boot with `-M virt -accel hvf -cpu host`, the edk2 aarch64 firmware, `-device ramfb`, an NVMe system disk and the media as `usb-storage`.
4. Windows has no inbox driver for QEMU's network cards. Attach `virtio-net-pci` and the virtio-win ISO, and run `pnputil /add-driver D:\NetKVM\w11\ARM64\netkvm.inf /install` in the guest. The Mac's loopback is then `10.0.2.2`, to serve the zip, `SHA256SUMS` and `install.ps1` from.

## T114: `install.ps1` does the ARM steps itself (17 Dec)

**Result.** On a fresh Windows 11 Pro ARM64, `install.ps1` finishes every step on its first run, with nothing prepared and the `msstore` source left in place. On the PC (x64) it takes none of the ARM steps and every winget call names the winget source. Not run on a real ARM device.

### ARM64 QEMU machine

A new machine made as under "To run it again" above: same ESD (same SHA-1), same QEMU 11.1.4. State before the run:

```text
Microsoft Windows 11 Pro 10.0.26100, ARM 64-bit Processor
x64 VC++ runtime: not installed (no Runtimes\x64 key, no System32\vcruntime140.dll)
herdr-app: False   hc: False   git: False   node: False
winget v1.9.25200, sources: msstore, winget
```

Control on that machine, the old form of the installer's winget command (on a package it does not use):

```text
> winget install --id jqlang.jq -e --silent --accept-source-agreements --accept-package-agreements
Failed when searching source: msstore
0x8a15005e : The server certificate did not match any of the expected values.
exit code: -1978335138
```

Then, once, `$env:FLEET_INSTALL_MODE = 'download'; irm http://10.0.2.2:8787/f/install.ps1 | iex` with this branch's script, elevated. Stand-ins as in T111: `gh` (answering with `fleetctl-windows-arm64.zip` built from this branch) and the four agent programs. Lines picked from the output, in order:

```text
== Herdr (app and core)
Windows on ARM: Herdr has an x64 build only, which runs under Windows' emulation.
Found Microsoft Visual C++ v14 Redistributable (x64) [Microsoft.VCRedist.2015+.x64] Version 14.52.37029.0
Successfully installed
Installing Herdr 0.1.21 for windows-x86_64...
hc 0.1.23 installed into C:\Users\t\AppData\Local\Programs\herdr-core.
herdr-core (hc): already installed (skipped)
== Core tools (Git, GitHub CLI, Node.js)
Found Git [Git.Git] Version 2.56.1.2
Downloading https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/Git-2.56.1.2-arm64.exe
Successfully installed
gh: already installed (skipped)
Found Node.js [OpenJS.NodeJS] Version 26.12.1
Downloading https://nodejs.org/dist/v26.12.1/node-v26.12.1-arm64.msi
Successfully installed
== FleetCommand (download release: fleetctl and FleetView)
check passed: C:\Users\t\.config\herdr-app\mods\fleet-view
REA program JDK (for Ghidra and JADX): installed
REA program JADX: installed
fleetctl: C:\Users\t\AppData\Local\Programs\fleetctl\fleetctl.exe answers 0.10.2 (0a56592 2026-12-17)
== SSH server (OpenSSH Server)
sshd: installing OpenSSH.Server~~~~0.0.1.0 with Add-WindowsCapability
sshd: running
== Summary
Every step finished.
```

The session's `PROCESSOR_ARCHITECTURE` was `ARM64` before and after. Then, in a new PowerShell with `PATH` from the registry: `fleetctl --version` answered (PE machine `0xAA64`), `hc --version` answered `0.1.23`, `sshd` was Running and `msstore` was still listed. A second run of the installer skipped the runtime, Herdr, Git and Node.js and ended `Every step finished.` (REA tried JADX again on that run and printed `could not install`; see the task report.)

One thing only the real machine showed: Windows on ARM gives each new process its own `PROCESSOR_ARCHITECTURE`, so setting `AMD64` in the installer's session does not reach Herdr's installer. The script sets it inside that process.

### PC

Windows 11 Pro 10.0.26300 x64, PowerShell 5.1.26100, winget 1.30.320.

- `bun test --timeout 120000 test/installers.test.ts test/openssh-server.test.ts`: 55 pass, 3 skip, 0 fail, including the dry runs of the ARM path with the processor pinned.
- This branch's `install.ps1 -Clone`, not a dry run, in a temporary folder with `Refresh-Path` turned off and stand-ins for every program, so nothing was installed on the PC. The `winget` stand-in passed each call's id and `--source` to the real winget as `winget show`. Exit 0, `Every step finished.`, no ARM step, and:

  ```text
  winget install --id Git.Git -e --source winget --silent ...        -> Found Git [Git.Git]
  winget install --id GitHub.cli -e --source winget --silent ...     -> Found GitHub CLI [GitHub.cli]
  winget install --id OpenJS.NodeJS -e --source winget --silent ...  -> Found Node.js [OpenJS.NodeJS]
  winget install --id Oven-sh.Bun -e --source winget --silent ...    -> Found Bun [Oven-sh.Bun]
  ```

## T113: the whole release builds on the Mac (16 Dec)

`bun run release` stopped on the Mac because Bun accepts `--windows-icon` only on Windows. The build now passes that flag only when it runs on Windows (`buildArgs`, `windowsIconBuilds` in `scripts/release-targets.ts`). A Windows binary built on a Mac or Linux has no icon of its own. It gets the insignia on the PC when `install.ps1` places it with `fleetctl upgrade --to`.

`bun run release:stage` on the Mac Studio (macOS, Apple silicon, Bun 1.4.2, commit `ea8f7ac`): `bun run check` passed, all six targets built, `release:verify` printed `0.10.2 (ea8f7ac 2026-12-17)`, and the six archives and `SHA256SUMS` were written. Nothing was tagged, pushed or published.

| Artifact | Bytes |
| --- | --- |
| `fleetctl-windows-x64.exe` | 88,536,576 |
| `fleetctl-windows-arm64.exe` | 80,028,672 |
| `fleetctl-macos-arm64` | 64,687,218 |
| `fleetctl-macos-x64` | 71,774,480 |
| `fleetctl-linux-x64` | 83,756,512 |
| `fleetctl-linux-arm64` | 83,740,968 |
| `fleetctl-windows-x64.zip` | 44,585,721 |
| `fleetctl-windows-arm64.zip` | 41,107,560 |
| `fleetctl-macos-arm64.tar.gz` | 30,453,305 |
| `fleetctl-macos-x64.tar.gz` | 33,149,901 |
| `fleetctl-linux-x64.tar.gz` | 41,361,402 |
| `fleetctl-linux-arm64.tar.gz` | 41,317,949 |
