# HyperView Fork Base

This document establishes the base commit and local changes for the HyperView mod fork into FleetCommand (Plan Task 27, ID `P1.SS2.SH1.T2`).

## Upstream Repository and Base Commit

- **Upstream URL**: `https://github.com/MarcelSeremak/Hyper-View-Herdr`
- **Base Commit ID**: `d710af9bdfcaa2c51921984498ccdabb172cc47e`
- **Base Commit Date**: `2026-11-16 20:29:00 +0100`
- **Base Commit Subject**: `Fix clone URL in README`
- **Installed Mod Path**: `<herdr-app config>/mods/hyper-view/`

### Base Selection Measurement

Upstream contains four commits on `main`. Each commit was compared against the installed copy in `<herdr-app config>/mods/hyper-view/` using `git diff --no-index --shortstat`:

| Commit | Date (UTC/Local) | Subject | Files Changed | Insertions / Deletions | Total Differing Lines |
| --- | --- | --- | --- | --- | --- |
| `f38d9f9` | 2026-11-16 19:15:37 UTC | Hyper View layout for Herdr | 32 | +23,802 / -74 | 23,876 |
| `bf55a5c` | 2026-11-16 19:21:15 UTC | README fix | 32 | +23,802 / -74 | 23,876 |
| `d710af9` | 2026-11-16 19:29:00 UTC | Fix clone URL in README | 32 | +23,802 / -74 | 23,876 |
| `b943398` | 2026-11-18 09:34:54 UTC | Skills and MCP servers, Mailbox and chat rework, agent contract, Windows fixes, performance | 72 | +24,014 / -1,702 | 25,716 |

Commits `f38d9f9`, `bf55a5c`, and `d710af9` have identical mod tree objects (tree hash `7632b41e3bc06f6ed762e467970a9d633043dc7a` for `hyper-view/mods/hyper-view`). Commit `d710af9bdfcaa2c51921984498ccdabb172cc47e` is chosen as the fork base: it has the fewest differing lines (23,876 vs 25,716) and is the most recent upstream commit before the November 18 overhaul.

## Comparison Command

Direct comparison command between the upstream base checkout and the installed copy:

```sh
git diff --no-index --stat <upstream-repo>/hyper-view/mods/hyper-view <herdr-app config>/mods/hyper-view
```

### Reproducible Single-Command Verification

To verify cleanly on both Windows (bash) and macOS (zsh) without modifying the live installed files, this self-contained command clones upstream at base commit `d710af9`, copies the installed mod to a temporary directory, and runs `git diff --no-index --stat`:

```sh
( T=$(mktemp -d) && git clone -q https://github.com/MarcelSeremak/Hyper-View-Herdr.git "$T/up" && git -C "$T/up" checkout -q d710af9 && cp -a "${HOME}/.config/herdr-app/mods/hyper-view" "$T/local" && git diff --no-index --stat "$T/up/hyper-view/mods/hyper-view" "$T/local"; rm -rf "$T" )
```

## Differing Files

The comparison identifies 32 differing files (17 added locally, 15 changed locally, 0 missing locally):

| File | Status | Local Change Description |
| --- | --- | --- |
| `.gen/activity-debug.json` | Added locally | Runtime debug dump from activity event scanner (temporary runtime output; not carried). |
| `.gen/activity-req.json` | Added locally | Runtime request payload for activity polling (temporary runtime output; not carried). |
| `.gen/activity-resp.txt` | Added locally | Runtime response text from activity polling (temporary runtime output; not carried). |
| `activityview.js` | Changed locally | Adds brand colors for `gemini` (#8e75b2) and `antigravity` (#5f8fd0) agent applications in usage cards. |
| `agentsview.js` | Changed locally | Resolves agent engine name dynamically via `ENGINES[a.app]?.name` with fallback to `a.role`/`a.app` instead of hardcoding Codex vs Claude Code. |
| `artifacts.js` | Added locally | UI view, breakdown tree viewer (`planTree()`), and project plan converter for Firstmate task artifacts and reports (`data/<id>/report.md`). |
| `dashboard.js` | Changed locally | Uses `listAllProjects()`, extends completion window from 24 hours ("Done today") to 7 days ("Done · 7 days"), and integrates external Gemini tokens and Antigravity prompt counts from `extusage.js`. |
| `decisions.js` | Added locally | UI view, yellow/red alert level calculation, and response recording for pending project decisions (`data/project-decisions/`). |
| `extusage.js` | Added locally | Background reader for external AI tool metrics outside project logs: Gemini CLI tokens and Antigravity prompt history. |
| `form.js` | Changed locally | Adds `decision` form spec and response submission, replaces hardcoded engine choices with `ENGINE_CHOICES`/`ENGINES`, and adds dropdown and read-only `note` field support. |
| `gpui-kit.d.ts` | Added locally | TypeScript declaration definitions for GPUI kit APIs and components. |
| `hp.ps1` | Changed locally | Adds `gemini` and `antigravity` application identifiers to `Contract-Text` agent roster generator in PowerShell engine. |
| `icons/ships/ship-0-awake.png` | Added locally | Starfleet ship sprite (tier 0, active/working) for tactical map view. |
| `icons/ships/ship-0-sleep.png` | Added locally | Starfleet ship sprite (tier 0, idle/stood down) for tactical map view. |
| `icons/ships/ship-1-awake.png` | Added locally | Starfleet ship sprite (tier 1, active/working) for tactical map view. |
| `icons/ships/ship-1-sleep.png` | Added locally | Starfleet ship sprite (tier 1, idle/stood down) for tactical map view. |
| `icons/ships/ship-2-awake.png` | Added locally | Starfleet ship sprite (tier 2, active/working) for tactical map view. |
| `icons/ships/ship-2-sleep.png` | Added locally | Starfleet ship sprite (tier 2, idle/stood down) for tactical map view. |
| `icons/ships/ship-3-awake.png` | Added locally | Starfleet ship sprite (tier 3, active/working) for tactical map view. |
| `icons/ships/ship-3-sleep.png` | Added locally | Starfleet ship sprite (tier 3, idle/stood down) for tactical map view. |
| `icons/starfleet-map.jpg` | Added locally | Starfleet tactical sector map graphic used as background in map view. |
| `jsconfig.json` | Added locally | JavaScript project and language service configuration for code editors. |
| `lib.js` | Changed locally | Adds `openArtifacts()`, Herdr machine discovery (`herdrMachines()`), Firstmate project discovery (`fmProjects()`, `listAllProjects()`), live Herdr space agents (`herdrProjects()`), and `ENGINES` dictionary for Claude, Codex, Gemini, and Antigravity. |
| `mapview.js` | Changed locally | Replaces village and ghost sprites with Starfleet tactical sector map and ship sprites (Neutral Zone, Federation Space, Ion Nebula, Spacedock, Mothball Yard), adds zoom scaling fix (`settings().zoom`), and supports `listAllProjects()`. |
| `palette.js` | Changed locally | Adds Command Palette commands for Artifacts, Decisions, and Plan breakdown, and uses `listAllProjects()`. |
| `search.js` | Changed locally | Uses `listAllProjects()` in `buildIndex()` so global search indexes Firstmate and Herdr projects. |
| `sidebar.js` | Changed locally | Adds Artifacts and Decisions to activity bar with alert badge count for pending decisions, displays live unmanaged Herdr agents under Projects and Agents, and uses `listAllProjects()`. |
| `status.js` | Changed locally | Adds macOS system probe command (`MAC_PROBE`, `ANY_PROBE`) using top/sysctl/vm_stat/df, adds probe support for Herdr-connected machines (`m.herdr`) and local machine (`m.local`), and uses `listAllProjects()`. |
| `supervisor.js` | Changed locally | Guards `leftPct(app)` to return `null` for non-Claude/Codex engines, and defaults `app` to `"claude"`. |
| `toolbar.js` | Changed locally | Adds `artifacts` and `decisions` modes to header frame router `modeOf(v)` and `MODES` map, displaying header breadcrumbs and pending decision counts. |
| `vmview.js` | Changed locally | Displays connection description as "Herdr machine (added in Herdr)" when `m.herdr` is true instead of an SSH alias. |
| `workspace.js` | Changed locally | Routes `artifacts` and `decisions` views (`artifactsView`, `decisionsView`), updates `epics` tab to render branching plan tree (`planTree()`) when present, and uses `listAllProjects()`. |

## Backup Files (Not Carried)

Local backup files and directories named `*.bak*` present in `<herdr-app config>/` from the 2026-11-18 customization session are historical snapshots and are not carried forward into FleetCommand:

- `hyper-view-dashboard.js.bak-2026-11-18-done`
- `hyper-view-form.js.bak-2026-11-18-decisions`
- `hyper-view-lib.js.bak-2026-11-18-artifacts`
- `hyper-view-lib.js.bak-2026-11-18-decisions`
- `hyper-view-lib.js.bak-2026-11-18-projects`
- `hyper-view-lib.js.bak-2026-11-18-tasks`
- `hyper-view-mapview.js.bak-2026-11-18`
- `hyper-view-mapview.js.bak-2026-11-18-starfleet`
- `hyper-view-palette.js.bak-2026-11-18-artifacts`
- `hyper-view-palette.js.bak-2026-11-18-decisions`
- `hyper-view-sidebar.js.bak-2026-11-18-artifacts`
- `hyper-view-sidebar.js.bak-2026-11-18-decisions`
- `hyper-view-toolbar.js.bak-2026-11-18-artifacts`
- `hyper-view-toolbar.js.bak-2026-11-18-decisions`
- `hyper-view-workspace.js.bak-2026-11-18-artifacts`
- `hyper-view-workspace.js.bak-2026-11-18-decisions`
- `keys.json.pre-hyper-view.bak`
- `hyper-view.bak-2026-11-18/` (snapshot folder)

*(Note: `hyper-view-sidebar.orig.js` and `hyper-view-live-agents.patch` are also historical backup artifacts in `<herdr-app config>/` and are not carried).*

## Licence and Notices

The upstream repository is distributed under the MIT Licence (Copyright (c) 2026 Marcel Seremak). When the mod code is copied into FleetCommand as the `fleet-view` layout (Plan Task 75), the original MIT licence notice and copyright must be preserved in accordance with Decision D7.
