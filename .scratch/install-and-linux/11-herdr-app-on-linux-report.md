# Report 11: Herdr app on Linux (scout)

Issue: `.scratch/install-and-linux/issues/11-herdr-app-on-linux.md`. Plan Task P2.SS1.SH1.T27 (mirror of P9.SS2.SH4.T11). Date: 2026-12-02. All work ran in Docker on the Mac. No source change.

## Answer

**Yes: the Herdr app installs and runs on Linux, and FleetView loads in it.** Herdr's own one-line installer covers Linux on arm64 and x86_64:

```sh
curl -fsSL https://releases.herdr.dev/app/install.sh | sh
```

This is the same URL as the Mac installer. The spec says Herdr "publishes no Linux app install command", which is out of date. App 0.1.18 has `linux-aarch64` and `linux-x86_64` builds in `https://releases.herdr.dev/app/latest.json`, and core 0.1.23 has both too. The script installs to `~/.local/share/herdr-app`, puts `herdr-app` in `~/.local/bin`, and adds a `.desktop` entry and an icon. When no `herdr-core` is found, it also runs the core installer.

There are two conditions:

1. **The app needs desktop libraries that the base images lack.** It is a GPUI program linked to `libxcb`, `libfontconfig` and `libxkbcommon`. It also loads `libxkbcommon-x11`, `libEGL`, `libvulkan` and `libwayland-*` at run time. Herdr's installer does not install any of them.
2. **It needs a display: X11 or Xwayland.** Software rendering is enough (Mesa llvmpipe with no GPU, and without DRI3 only a warning appears). Pure Wayland under headless Weston panics with `Wayland compositor does not provide wl_seat`. On a real Linux desktop this is not a concern.

## What was tried

The running Sector containers were left untouched. Each run used a throwaway `docker run --rm` from the same image (`fleetcommand/linux-<distro>`) with `HOME=/tmp/h`. The app window ran on a virtual display inside the container (Xvfb or Weston + Xwayland), so no window opened on the owner's screen. `herdr-app status` and `herdr-app shot` confirmed that the window was up and rendering.

| Container | Arch | App install | Runs (headless) | How |
| --- | --- | --- | --- | --- |
| Ubuntu 26.04 LTS | arm64 | yes | yes | Xvfb |
| Debian 13 | arm64 | yes | yes | Xvfb |
| Fedora 45 | arm64 | yes | yes | Xvfb |
| Rocky Linux 10.3 | arm64 | yes | yes | Weston headless `--xwayland` (no Xvfb on EL10) |
| Arch (emulated) | x86_64 | yes | yes | Xvfb |
| Ubuntu 26.04 (emulated) | x86_64 | **no**: `tar` fails | yes, with the archive extracted on an arm64 host | Xvfb |

In every working case `herdr-app status` returned `"errors": []` and the saved frame showed Herdr's welcome screen. The log line `Found no xinput mouse pointers` is harmless on a virtual display.

**FleetView, tried on Ubuntu arm64:** I copied the worktree and ran `bun install`, then `bun src/cli.ts install ui`. That installed `layouts/fleet-view.json`, `layouts/fleet-view-lcars.json`, the `fleet-view` mod, the themes and 34 key bindings into `~/.config/herdr-app`. `herdr-app check` reported `check passed` for the mod. `fleetctl install ui` found `~/.local/bin/herdr-app` without help (`src/install.ts` already lists that path for Linux). Then `herdr-app do layout.switch --name fleet-view` returned `{"ok": true}`, `status` reported `"layout": "fleet-view"` with no errors, and the frame showed the FleetView dashboard: sidebar, spend and agents tiles, and the status bar with CPU/RAM/Disk and `1/1 online`.

## Install path (as found)

1. Desktop libraries, per family:
   - Debian/Ubuntu: `libxcb1 libfontconfig1 libxkbcommon0 libxkbcommon-x11-0 libegl1 libvulkan1 mesa-vulkan-drivers libwayland-client0 libwayland-egl1 fonts-dejavu-core`
   - Fedora/Rocky: `libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa-libEGL vulkan-loader mesa-vulkan-drivers libwayland-client libwayland-egl dejavu-sans-fonts`
   - Arch: `libxcb fontconfig libxkbcommon libxkbcommon-x11 mesa vulkan-icd-loader vulkan-swrast wayland ttf-dejavu`
   - Only `libxcb`, `libfontconfig` and `libxkbcommon` are hard link-time needs (`ldd`). The rest are loaded at run time. I did not test which of them are strictly required, so the full set is the safe one.
2. `curl -fsSL https://releases.herdr.dev/app/install.sh | sh`. Add `~/.local/bin` to `PATH`.
3. `fleetctl install ui`, then `herdr-app do layout.switch --name fleet-view`.
4. Headless only (containers or CI-like checks):
   - Debian/Ubuntu/Fedora/Arch: `xvfb` / `xorg-x11-server-Xvfb` / `xorg-server-xvfb`.
   - Rocky 10: no Xvfb exists. Use `epel-release` plus `dnf --enablerepo=crb install weston xorg-x11-server-Xwayland`, `mkdir -m 1777 /tmp/.X11-unix`, `weston --backend=headless --xwayland`, then `DISPLAY=:0`.

## Follow-ups to file (not done here)

1. **The emulated x86_64 Ubuntu container cannot extract any tarball.** GNU tar 1.35 fails with `Cannot open: Function not implemented`, even on a tarball it has just made. This breaks Herdr's app and core installers and any release archive install in `fc-ubuntu-x64`. The emulated Arch container is not affected. The likely cause is a syscall the Docker Desktop x86_64 emulation lacks (for example `openat2`); I did not confirm it. This belongs to Issue 07/09 or the parity inventory (Issue 10).
2. **The Linux one-line installer (Issue 12) must install the desktop libraries** listed above per distribution family, or FleetView fails at start with `libxcb.so.1: cannot open shared object file`.
3. **On Linux, `fleetctl install ui` attempts the REA tools through `brew`/`pip`** and prints "brew is not on this machine". The install still succeeds, but the step is Mac-centric. This is a parity gap.
4. **Without systemd, herdr-core is tied to whatever started it.** `hc` says: "no systemd user manager here: the core ends with whatever started it". The containers have no systemd user manager. That is fine for Sectors that `hc` serves over SSH, but it matters if a Linux machine is meant to keep agents alive on its own.
5. **Docs:** `docs/development.md` "FleetView mod check" names the `herdr-app` path for Windows and macOS only. On Linux it is `~/.local/bin/herdr-app`. The spec's "Herdr publishes no Linux app install command" line should also be corrected. Both edits are for the FleetView-on-Linux work. This scout changes no docs beyond this report.

## Reproduce

These commands run on the Mac only, against a throwaway container (replace `<distro>`):

```sh
docker run --rm -it --entrypoint bash fleetcommand/linux-<distro>
# inside: install the libraries above plus Xvfb, then
export HOME=/tmp/h PATH=/tmp/h/.local/bin:$PATH; mkdir -p $HOME
curl -fsSL https://releases.herdr.dev/app/install.sh | sh
Xvfb :9 -screen 0 1280x800x24 & export DISPLAY=:9
herdr-app & sleep 15; herdr-app status; herdr-app shot /tmp/shot.png
```
