# FleetView sweep: every view, with both fleets present (P10.SS1.SH1.T13)

Report-only scout, 2026-12-01, on the berth branch `fleet/cmd/P10.SS1.SH1.T13` (main at 07259e0 plus nothing of mine in `mods/` or `src/`).

## How it was checked

- No window was used. The owner's FleetView was not driven, no Herdr window was opened and nothing was clicked on the screen.
- `W:\Code\Github\FleetCommand\.fleet\spacedock\cmd-P10.SS1.SH1.T13\.scratch\fleetview-sweep\sweep.ts` loads FleetView's own modules through the stub harness (`test/herdr-mod-mock.ts` stand-ins for herdr, with gpui elements that record what they are given). It renders each view, reads back every text and control the view built, and clicks each control (up to 60 per view). For each click it records what the control ran, the toasts it raised, the dialogs it opened and the view it moved to. Then it puts the shared state back.
- Data:
  - **Real** reads go to main's own fleetctl (`bun src/cli.ts`) and to `hc`, against the real fleet home, with both fleets present: the PC with 24 spacedocks and the Mac (`macstudios-mac-studio`) with 7, both reachable.
  - **Demo mode** is `mp.demo`.
- Every command that is not a read was intercepted, logged as "would run" and answered with a fake success. Exception: see "My own fault" below.
- Run it with `bun test ./.scratch/fleetview-sweep/sweep.ts` from the berth. `SWEEP_MODE=real|demo`, `SWEEP_PHASE=overlays|race|probe`, `SWEEP_PROJECTS=<slug,...>`, `SWEEP_ONLY=<view>`, `SWEEP_OUT=<file>`.

## Views checked

**Pass** means it renders with no error, shows both machines where it should, and every control clicked did what it says (or, for a write, would have run the right command).

| View | Real data (both fleets) | Demo mode | Bugs |
|---|---|---|---|
| Sidebar (activity bar + Spacedocks tree) | Pass: This fleet 24 and macstudios-mac-studio 7; copies shown ("also on …", stray clones) | Pass | B11 (loose watcher rows) |
| Dashboard | Pass: Machines online 2/2 (PC + Mac), spend, needs-you, board, machines | Pass | B11 |
| Agent map | Pass: renders, both machines' ships, PC + Mac labels | Pass | B11 |
| Machines overview | Pass: windows + macstudios-mac-studio, 2 online | Pass | — |
| Machine page (windows, Mac) | Pass | Pass (demo machines) | B11 |
| Decisions | Pass: both fleets, fleet selector, 9 waiting | Pass | — |
| Tasks (tasks-page) | Pass, with one message fault | Fail: real data shown | B16, B13 |
| Ship's Log | Fail: one spacedock under "Everything in the fleet" | Pass | B10 |
| Bugs | Pass | Pass | — |
| Assimilations | Pass: "0 Assimilations on both machines" | Pass (sample data) | — |
| Mailbox | Pass: 18 open, PC and Mac items | Pass | — |
| Spend | Pass: shows the Mac's read error plainly (see notes) | Pass | — |
| Topology | Pass: This fleet 24 and Mac 7, counts per fleet | Pass | — |
| Tokens & Access (secrets) | Pass: 12+ secrets listed | Pass | — |
| Settings (incl. Berth sandbox card, Editor, colours) | Pass: sandbox card shows Off/On; colours run `colors <x> --no-apply` | Pass | — |
| Clipboard | Pass | Pass | — |
| Artifacts | Pass: plans of PC and Mac spacedocks | Fail: "Loading plans…" for ever | B14 |
| Spacedock tabs × 10 (overview, agents, tasks, plan, board, epics, activity, prs, machines, settings) on local:FleetCommand, local:wipEout, macstudios-mac-studio:FleetCommand, macstudios-mac-studio:REA | Pass on all four, both fleets | demo-ecommerce: Plan and Board fail | B15, B17 |
| Demo loose agents (architect, infra-scout) pages | n/a | Fail: controls send real commands | B12 |
| Status bar, header, tabs, window lights, chat, project menu, splash, tour, failures (waste) dialog, terminal peek, editor bar, LCARS frame parts | Pass | — | — |
| Palette (commands) and shortcuts sheet | Pass | — | — |
| Forms and dialogs: project-new, project-edit, project-secrets, task-add, task-assign, agent-new, loose-agent, message, snippet, secret-add, bug-report, assimilation, decision, editor-custom, vm-add, vm-attach, vm-edit, vm-import, vm-password | Pass: all 19 render, every control responds, no error | — | — |

Totals: 58 views/tabs on real data, 49 in demo mode and 35 overlays/forms rendered. 2,174 control clicks in all. No render exceptions and no click exceptions on current main.

## Bugs filed (`fleetctl bug list --project FleetCommand`)

| Id | Severity | Defect |
|---|---|---|
| B10 | normal | Ship's Log shows one spacedock's log under the title "Everything in the fleet" |
| B11 | normal | Fleet watchers are listed as working agents on the Dashboard, the Map and machine pages |
| B12 | normal | Demo mode: a demo agent's Start, Risk, Auto-restart and machine-access controls send real fleetctl commands |
| B13 | low | Demo mode: the Tasks page shows the real fleet's agents and tasks |
| B14 | low | Demo mode: Artifacts stays on "Loading plans…" for ever |
| B15 | low | Demo mode: the demo spacedock's Plan and Board tabs show fleetctl errors |
| B16 | low | Tasks page shows "fleetctl task list failed" for a spacedock that simply has no plan yet |
| B17 | low | Switching spacedocks quickly can leave the page on its loading skeleton until the next refresh |

## Notes (not filed as FleetView bugs)

- **Spend on the Mac.** It reads "macstudios-mac-studio: User interaction is not allowed. (code: -25308)": the Mac's keychain cannot be read from a non-interactive session. FleetView reports it plainly ("some fleets not read"). This is the known Mac keychain blocker, not a screen fault.
- **Editor list for the Mac.** Settings › Editor cannot list the Mac's editors: "ssh: Could not resolve hostname macstudios-mac-studio.local". A plain `ssh macstudio@MacStudios-Mac-Studio.local` from this PC fails the same way, although herdr-core reaches the Mac. This is name resolution on the PC, and FleetView reports it honestly.
- **Not proven by this sweep:**
  - Anything that needs the live window: layout, pixels, sizes, scrolling, keyboard focus, hover.
  - Timer-driven loads, such as the Pull requests tab's first load (its Refresh button did run `pr list` correctly).
  - Live agent status from Herdr's own agent list.
  - `hold suggest` (left blocked, because it may call a model).
  - The real effect of any write (all intercepted).
- **Board crash, ruled out.** The Board tab crashed in one run (`c.readyStations` undefined) only because my harness had blocked `board --json`. With the real read it renders on both fleets, so no bug was filed.

## My own fault, needing the supervisor

My harness first treated every `fleetctl screen editor …` call as a read. The Settings › Editor clicks therefore ran `screen editor set` (46 times), `reset` (6) and `open` (3) for real against `W:\Code\Github\FleetCommand\.fleet\home\settings.json`.

- No editor or window was started: the `hc run` that would start one was intercepted, and no editor process appeared.
- `settings.json` → `editors` now holds five demo machines (`web-frontend-01`, `api-server-01`, `db-primary`, `worker-01`, `cache-01`) and `windows: {"id": "nano"}`.
- The 29 Nov backup (`settings.json.bak-sfc-0846`) has no `editors` key at all. Whether `windows: nano` was the owner's own pick is unknown.
- My attempt to remove the five demo entries was refused by the session's safety check, so the file is as the sweep left it. It needs those five entries removed, and the `windows` pick confirmed or reset with `fleetctl screen editor reset windows`.
- The allowlist was then fixed to `screen editor list` only.
- Logged in `W:\Code\GitHub\PRMLLMLibrary\wiki\FAILURE-LOG.md`.
