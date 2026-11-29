# Scout: the First Mate's terminal is not shown in the Herdr window

Task P1.SS1.SH1.T1, 21 November 2026. Findings only; no code was changed, `herdr-app` was not run and the default core was only read.

## Cause

`fleetctl hq` starts the First Mate with one label of its own, `fleet.role=first-mate` (`src/hq.ts`, the `launchAgent` call). It does not set `herdr.space` or `herdr.tab`.

The Herdr window places a terminal only by those two labels. Its own guide (`AGENTS.md` in the window's config folder) says: "A terminal with those labels shows up there" and "Terminals without the labels (another app's) stay out of Herdr's screens". `fleetctl dispatch` sets both (`src/dispatch.ts`, `herdr.space` = the spacedock's name, `herdr.tab` = the Task's id), which is why a Commander gets a tab and the First Mate does not.

So the terminal exists and runs in the default core, but the window has no space, tab or pane for it. It is not filtered or mislabelled by FleetView; it was never placed.

## Evidence

- `fleetctl agent ls`: `t11n first-mate claude-code idle`, next to `t11p cmd-p1.ss1.sh1.t1`.
- Raw core records (`terminal.list`, read only):
  - `t11n`: labels `{"fleet.class":"claude-code","fleet.role":"first-mate"}`, `keep: false`, state `live`.
  - `t11p`: labels include `"herdr.space":"FleetCommand"`, `"herdr.tab":"P1.SS1.SH1.T1"`, `keep: true`.
- `fleetctl screen fleet` (what FleetView reads): `t11n` has `role: first-mate`, `launched: fleetcommand`, `spacedock: FleetCommand` (matched by folder), `space: null`. `t11p` has `space: FleetCommand`.
- The window's saved state (`view.json` in its config folder) holds two spaces: `FleetCommand` with the one tab `P1.SS1.SH1.T1` (the Commander), and one older space. No tab or pane refers to `t11n`; it appears only in the attention list (`done`, not seen).
- `hq` then asks the window to focus the terminal (`herdr-app do pane.focus --terminal <address>`). With no pane to focus this can only fail, and `hq` reports that as a warning and still exits 0. Not re-run here, because the brief forbids running `herdr-app`.

## What FleetView itself shows

FleetView's lists come from `fleetctl screen fleet`, not from panes, so by the code (`terminalsIn`, `withTerminals`, `terminalAgent` in `mods/fleet-view/lib.js`) the First Mate is listed as an agent row named `first-mate` under the FleetCommand project in the sidebar's Agents tree and on the Agents tab. Three things make it easy to miss or misread there:

- Opening its terminal from that row cannot focus a pane: `showAgentTerminal` uses `agent.focus` only when the window has the terminal in a space, and otherwise falls back to a peek.
- `terminalAgent` marks every FleetCommand-launched terminal with a role as `commander: true`, so the First Mate is drawn as a Commander with no Task rather than as the First Mate.
- The installed UI differs slightly from this branch (`lib.js`, `agentsview.js`, `mapview.js`), so what the Agents tab and map draw today was not confirmed by eye.

The "terminal named 1" in the report could not be identified without running `herdr-app`: no space or tab of that name is in the window's saved state.

## Proposed fix

1. In `src/hq.ts`, launch the First Mate with `herdr.space` and `herdr.tab` labels and ask the core to keep it, the same way dispatch places a Commander. Suggested ids: space `fleet-hq` (or the spacedock's name, to sit beside its Commanders) and tab `first-mate`, then the same best-effort rename dispatch does so the space and tab read "First Mate". The later `pane.focus` then has a pane to focus.
2. For a First Mate that is already running without the labels, have `hq` add the labels on attach. The core offers `terminal.label` and `terminal.keep` (both listed in `src/herdr/schema.json`), so the running First Mate should not need a restart; that the window adopts a terminal labelled after it started was not tried here, since it would change a terminal in the default core.
3. In FleetView, give `fleet.role=first-mate` its own treatment in `terminalAgent` (not `commander: true`) and pin it at the top of the Agents tree and the map.
4. Extend `test/hq.test.ts` to assert the two labels, and note the rule in the "First Mate launcher" section of `docs/development.md`.

Related: a Captain's terminal (`src/captain.ts`) carries no `herdr.space` or `herdr.tab` either, so it will be missing from the window the same way.
