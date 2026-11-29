# LCARS Frame Base

This document establishes the origin and licence of the `lcars` mod and layout carried into FleetCommand for the optional LCARS frame around the tactical bridge (Plan Task 110, Decision D11).

## Upstream Repository and Base Commit

- **Upstream URL**: `https://github.com/jkuepker/herdr-layouts` (directory `lcars/`)
- **Herdr Layout Gallery**: `https://herdr.dev/layouts/jkuepker/herdr-layouts--lcars`
- **Base Commit ID**: `ea5a9c75e3242928bdc4a2571919a43ec977509b`
- **Base Commit Date**: `2026-11-02T01:23:50Z`
- **Base Commit Subject**: `board: Clean, for a project's merged task branches (xo clean)`

## Licence Verification

- **LCARS Layout and Mod (`lcars/layouts/lcars.json`, `lcars/mods/lcars/main.js`)**: Distributed under the **MIT License** (`LICENSE` at repository root, Copyright (c) 2026 Josef Kuepker). Permissive; may be redistributed and adapted in an MIT-licensed public repository provided the copyright notice and licence text are preserved (`mods/fleet-view/LICENSE-LCARS` and `NOTICE`).
- **Antonio Font (`lcars/mods/lcars/fonts/Antonio-Regular.ttf`, `Antonio-Bold.ttf`)**: Distributed under the **SIL Open Font License Version 1.1** (`OFL-1.1`, Copyright 2013 The Antonio Project Authors, `https://github.com/googlefonts/antonioFont`). May be bundled and redistributed alongside software under `OFL-1.1` provided `OFL.txt` is kept with the font files (`mods/fleet-view/fonts/OFL.txt`) and recorded in `NOTICE`.
- **Settings Gear Icon**: Instead of carrying `lcars/mods/lcars/gear.svg` separately, the LCARS bottom elbow uses `mods/fleet-view/icons/settings.svg`, which is already carried in `fleet-view` under MIT.

## Local Installation Note

On the macOS Sector (`~/.config/herdr-app/`), `layouts/lcars.json` and `mods/lcars/` were not locally installed at the time of this task; the installed copy referenced in the plan lived beside Herdr's layouts on the Windows Sector. The upstream repository above matches every detail of that installed layout: the four-part `lcars` mod (`top`, `side`, `tabs`, `bottom`, plus the `machines` popup), the Antonio font bundle, and the `openUrl` link opener (`window()?.platform === "macos" ? "open" : "xdg-open"`), which lacked a Windows case.

## Adaptations in FleetCommand

1. **Fleet-view layout copy (`layouts/fleet-view-lcars.json`)**: Keeps the LCARS outer frame (`lcars-top` 64px elbow/arm, `lcars-sidebar` 210px spaces/crew column, `lcars-bottom` 44px elbow/status arm, black frame background, and `traffic_lights: [226, 34]` inside the top elbow's inner curve) and places all `fleet-view` tactical bridge panels (`mp-top` and `mp-status`, preserving every panel node ID) inside `lcars-work`.
2. **Unified mod roles (`mods/fleet-view/lcars.js`, `mods/fleet-view/main.js`)**: Carries the LCARS frame logic as roles of the single `fleet-view` mod (`lcars-top`, `lcars-side`, `lcars-tabs`, `lcars-bottom`, `lcars-machines`), applies `.font_family("Antonio")` to the LCARS frame blocks so the tactical bridge panels retain `JetBrains Mono`, adds Windows window controls (`window.minimize`, `window.maximize`, `window.close`) in `lcars-top` when `window().buttons` is true, and guards `init()` with `checking()` so `herdr-app check` runs without network or timer side effects.
3. **Portable link opener**: Replaces the macOS/Linux-only `open` / `xdg-open` call in `openUrl` with the portable `openPath()` helper from `mods/fleet-view/lib.js` (`explorer.exe` on Windows, `open` on macOS, `xdg-open` on Linux, using argument lists with no shell).
4. **One setting**: `Settings -> Appearance -> LCARS frame` (`Off` / `On`) and the command palette / mod commands (`fleet-view.lcars-frame`, `fleet-view.lcars-frame-on`, `fleet-view.lcars-frame-off`) store `shared("mp.lcarsFrame")` and switch between `fleet-view` and `fleet-view-lcars` via `layout.switch`.
