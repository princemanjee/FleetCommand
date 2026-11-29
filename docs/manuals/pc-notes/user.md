# User manual: Windows (PC) notes

Windows-only facts for the User manual. Every screenshot was taken with `herdr-app shot` in the owner's real FleetView window on the PC on 2026-11-28. They show the LCARS frame (`fleet-view-lcars` layout), the dark theme and window zoom 1.5. The pictures are 4096 × 2112 pixels.

## The screens on the PC

Each screen opens from the palette (Ctrl+K) or the sidebar. A script can also open one with `herdr-app do fleet-view.<command>`. The table gives that command for each screen.

| Screen | Picture | Command |
| --- | --- | --- |
| Dashboard | `img/pc-dashboard.png` | `fleet-view.dashboard` |
| Agent map | `img/pc-agent-map.png` | `fleet-view.map` |
| Tasks (all spacedocks) | `img/pc-tasks.png` | `fleet-view.tasks-page` |
| Decisions | `img/pc-decisions.png` | `fleet-view.decisions` |
| Mailbox | `img/pc-mailbox.png` | `fleet-view.mailbox` |
| Ship's Log | `img/pc-ships-log.png` | `fleet-view.shipslog` |
| Artifacts (plans) | `img/pc-artifacts.png` | `fleet-view.artifacts` |
| Fleet topology | `img/pc-topology.png` | `fleet-view.topology` |
| Spend and usage | `img/pc-spend.png` | `fleet-view.spend` |
| Tokens & Access | `img/pc-tokens.png` | `fleet-view.tokens` |
| Clipboard | `img/pc-clipboard.png` | `fleet-view.clipboard` |
| Settings (the Herdr dialog) | `img/pc-settings.png` | `fleet-view.settings` (Ctrl+,) |
| Agents explorer, First Mate open | `img/pc-explorer-agents.png` | `fleet-view.explorer-agents` |
| Machines explorer | `img/pc-explorer-machines.png` | `fleet-view.explorer-machines` |
| Spacedock: Overview (REA, a Mac spacedock with no runs yet) | `img/pc-project-overview.png` | `fleet-view.go:project:macstudios-mac-studio:REA@overview` |
| Spacedock: Agents | `img/pc-project-agents.png` | `fleet-view.go:project:local:FleetCommand@agents` |
| Spacedock: Tasks | `img/pc-project-tasks.png` | `…@tasks` |
| Spacedock: Epics | `img/pc-project-epics.png` | `…@epics` |
| Spacedock: Plan | `img/pc-project-plan.png` | `…@plan` |
| Spacedock: Board | `img/pc-project-board.png` | `…@board` |
| Spacedock: Pull requests | `img/pc-project-prs.png` | `…@prs` |
| Spacedock: Activity (REA, no runs yet) | `img/pc-project-activity.png` | `fleet-view.go:project:macstudios-mac-studio:REA@activity` |
| Spacedock: Machines | `img/pc-project-machines.png` | `…@machines` |
| Spacedock: Settings | `img/pc-project-settings.png` | `…@settings` |
| Machine page: this PC | `img/pc-machine-windows.png` | `fleet-view.go:vm:windows` |
| Assimilations (sample data on, taken 2026-11-28) | `img/pc-assimilations.png` | `fleet-view.assim-fixture-on`, then `fleet-view.assimilations` |
| One Assimilation: a Species tab | `img/pc-assimilation-species.png` | `fleet-view.assim:local:wipEout:draft-autosave-like-notes@species:obsidian-pc` |
| One Assimilation: Grilling | `img/pc-assimilation-grilling.png` | `…@grilling` |
| One Assimilation: Tickets | `img/pc-assimilation-tickets.png` | `fleet-view.assim:local:StartupGenerator:offline-sync-queue@tickets` |
| Agent map: the REA area (Borg cubes and spheres), cut from the map | `img/pc-map-borg.png` | `fleet-view.map` |
| Dashboard: Dollars wasted tile and Activity chart, cut from the Dashboard | `img/pc-dollars-wasted.png` | `fleet-view.dashboard` |
| Bugs, sample bugs (the Bugs worker's shot, no LCARS frame) | `img/pc-bugs-list.png` | `fleet-view.bugs` |
| Report a bug form (the Bugs worker's shot) | `img/pc-bugs-form.png` | `fleet-view.report-bug` |

The pictures sit in `docs/manuals/user/img/`.

## What is different on the PC

- **This machine is `windows`.** The machine page names it `windows`, Windows, "this machine". The Mac shows up as `macstudios-mac-studio`. Agents on the PC carry a **PC** badge and agents on the Mac carry a **Mac** badge.
- **The PC's spacedock is `local:FleetCommand`.** Its folder is `W:\Code\Github\FleetCommand`. The Mac's copy is `macstudios-mac-studio:FleetCommand`, in `~/Documents/GitHub/FleetCommand` on the Mac.
- **The First Mate's folder** is `W:\Code\Github\FleetCommand\.fleet\home\first-mate`, so its terminal header shows that path.
- **Commanders' isolated copies** sit under `W:\Code\Github\FleetCommand\.fleet\spacedock\cmd-<task>`. Each one is a Herdr tab in the FleetCommand space.
- **Keys.** Ctrl stands where the Mac has Cmd: Ctrl+K opens the palette, Ctrl+, opens Settings and Ctrl+Shift+P is shown in the LCARS bottom bar. Herdr gives Windows no default key for "select all"; Ctrl+A stays with the shell.
- **Window buttons.** The LCARS frame draws its own MIN, RESTORE and CLOSE buttons at the top right in place of Windows' title bar.
- **Codex login.** On this PC the sidebar foot shows "Codex: login needed — Log In" until Codex is signed in on the PC. The Spend screen likewise says it cannot read Codex usage until then.

## Taking your own PC screenshots

```powershell
herdr-app shot "$env:TEMP\fleetview.png"
```

`herdr-app shot` saves the window's own frame at full pixel size, even when the window is covered or minimised. It needs no screen-capture permission. Close any dialog first, because an open Settings dialog is drawn into the picture.
