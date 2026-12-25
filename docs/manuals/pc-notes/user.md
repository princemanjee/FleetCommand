# User manual: Windows (PC) notes

Windows-only facts for the User manual.

## The screens on the PC

Each screen opens from the palette (Ctrl+K) or the sidebar. A script can also open one with `herdr-app do fleet-view.<command>`. The table gives that command for each screen.

| Screen | Command |
| --- | --- |
| Dashboard | `fleet-view.dashboard` |
| Agent map | `fleet-view.map` |
| Tasks (all spacedocks) | `fleet-view.tasks-page` |
| Decisions | `fleet-view.decisions` |
| Mailbox | `fleet-view.mailbox` |
| Ship's Log | `fleet-view.shipslog` |
| Artifacts (plans) | `fleet-view.artifacts` |
| Fleet topology | `fleet-view.topology` |
| Spend and usage | `fleet-view.spend` |
| Tokens & Access | `fleet-view.tokens` |
| Clipboard | `fleet-view.clipboard` |
| Settings (the Herdr dialog) | `fleet-view.settings` (Ctrl+,) |
| Agents explorer, First Mate open | `fleet-view.explorer-agents` |
| Machines explorer | `fleet-view.explorer-machines` |
| Spacedock: Overview (REA, a Mac spacedock with no runs yet) | `fleet-view.go:project:macstudios-mac-studio:REA@overview` |
| Spacedock: Agents | `fleet-view.go:project:local:FleetCommand@agents` |
| Spacedock: Tasks | `…@tasks` |
| Spacedock: Epics | `…@epics` |
| Spacedock: Plan | `…@plan` |
| Spacedock: Board | `…@board` |
| Spacedock: Pull requests | `…@prs` |
| Spacedock: Activity (REA, no runs yet) | `fleet-view.go:project:macstudios-mac-studio:REA@activity` |
| Spacedock: Machines | `…@machines` |
| Spacedock: Settings | `…@settings` |
| Machine page: this PC | `fleet-view.go:vm:windows` |
| Assimilations (sample data on) | `fleet-view.assim-fixture-on`, then `fleet-view.assimilations` |
| One Assimilation: a Species tab | `fleet-view.assim:local:wipEout:draft-autosave-like-notes@species:obsidian-pc` |
| One Assimilation: Grilling | `…@grilling` |
| One Assimilation: Tickets | `fleet-view.assim:local:StartupGenerator:offline-sync-queue@tickets` |
| Agent map: the REA area (Borg cubes and spheres) | `fleet-view.map` |
| Dashboard: Dollars wasted tile and Activity chart | `fleet-view.dashboard` |
| Bugs | `fleet-view.bugs` |
| Report a bug form | `fleet-view.report-bug` |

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
