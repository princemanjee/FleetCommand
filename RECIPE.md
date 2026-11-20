# FleetView

FleetView is the FleetCommand tactical workbench layout for Herdr: a dark-or-light IDE-style shell with a collapsible fleet and spacedock explorer on the left, a multi-view workspace or live terminal deck in the center, a contextual agent conversation panel on the right, and a 24 px live telemetry bar along the bottom.

![FleetView](preview.png)

## What you see

The window uses a frameless chrome (`titlebar: "none"`, `JetBrains Mono` at 13 px for both UI and terminals, terminal padding 12 × 10 px, macOS traffic-light inset `[14, 18]`) on the `canvas` background (`#131518` in `hyper-view-dark`, `#fafaf8` in `hyper-view-light`), divided by 1 px `border` lines:

- **Left column (`mp-sidebar-col`, 268 px open, 48 px collapsed rail, min 48 px, max 440 px, `chrome` background `#1d2025` dark / `#eceae6` light):**
  - **Window lights (`mp-lights`, 40 px tall, window drag handle):** reserves space for macOS traffic lights (or draws window dots on Windows) beside the FleetView brand.
  - **Activity bar + Explorer (`mp-sidebar`):** a fixed 48 px vertical icon rail (40 px icon cells: Dashboard, Spacedocks, Machines, Agents, Mailbox, Clipboard, Artifacts, Decisions, Tokens & Access, Agent map, Fleet topology, and Settings pinned at the bottom) beside a collapsible 220 px tree explorer with a top type-to-filter input and dense 24 px rows indented 12 px per level. Spacedocks are grouped by fleet (`local` first, then each reachable remote Sector), with unreachable Sectors shown inline in red (`#d57c74`) with the reason.
- **Center column (`mp-main-col`, flexible width):**
  - **Header (`mp-header`, 40 px tall, window drag handle):** single breadcrumb row, view tabs, and contextual icon actions.
  - **Center stack (`mp-center`, switches between three layers, default `mp-view`):**
    - **Workspace view (`mp-view`):** renders the active mode: Dashboard, Spacedock tabs (`Overview`, `Agents`, `Tasks`, `Epics`, `Machines`, `Activity`, `Plan`, `Board`, `PRs`), Machine tabs (`Overview`, `Editor`, `Access`), Mailbox, Clipboard, Artifacts, Decisions, Tokens & Access, Agent map (Starfleet tactical sector map), Fleet topology (multi-fleet tree of spacedocks, Ships, Captains, Commanders, and Fighters with per-machine verification marks), Spend and usage (daily StarFleet Command total, bars by spacedock/Ship/rank/task, Ship shield rings, and outside-gateway session-log check), and Settings.
    - **Terminals (`mp-terms`, 0 × 10 px padding):** a 38 px terminal tab strip (`mp-tabs`) over the active Herdr terminal pane (`mp-main`: 28 px `pane` header always revealed, 1 px `border`, 1 px `accent` focus border, 10 px corner radius, 8 px gap).
    - **Remote machine terminal (`mp-vmterm`, 12 × 24 px padding, 8 px gap):** hosts the machine Neovim editor bar and paired terminal.
- **Right column (`mp-chat-col`, 380 px open, 60 px icon rail, hidden in modes without chat, max 4000 px, 10 px padding):**
  - **Conversation panel (`mp-chat`):** agent thread stream, `@agent` mention composer, and inline approval/question cards.
- **Bottom status bar (`mp-status`, 24 px tall, non-resizable):**
  - Local CPU, RAM, and disk meters (`fleetctl stats`), remote Sector probes, Claude/Codex limit readouts, watcher supervisor state, and Ship/agent counts.
- **Overlays and toasts:** modal dialogs (`form`, `palette`, `pmenu`, `tour`, `splash`) and bottom-corner notifications (`toast`, registered via root `"toast": "fleet-view"`).
- **Type, spacing, and color tokens (`mods/fleet-view/tokens.js`):** five text sizes (`xs` 11, `sm` 12, `base` 13, `lg` 15, `xl` 20; plus `micro` 10 for tiny badges and `display` 36), weights 400 / 500 / 600 (no bold), spacing steps `0 2 4 6 8 12 16 24`, radii 4 (chip), 6 (control), 8 (panel), 10 (dialog), flat fills only, and semantic colors `OK #7fb08a`, `WARN #d4a35a`, `BAD #d57c74`, `INFO #6f9fd0`.

## How it behaves

### Agent and Ship states

Every agent status uses a 6–8 px dot plus colored text (and a status dot on the avatar corner):

- **Working (`working`):** green `#7fb08a` ("Working"), awake ship/ghost sprite on the map, live status pulse.
- **Blocked (`blocked`):** amber `#d4a35a` ("Waiting for you"), plus a 2 px amber ring (`waitRing`) 3 px outside avatars 24 px or larger (1 px on smaller), attention badge, and `Ctrl+J` jump target.
- **Done (`done`):** blue `#6f9fd0` ("Finished").
- **Idle (`idle`):** neutral slate `#9aa3ad` ("Idle"), sleeping sprite on the map.
- **Additional core/topology states:** `starting` (`#9aa3ad`), `error` (`#d57c74`), `exited` and `unknown` (`#6b6b80`), unattached/offline (`#55556a`).
- **Task columns (`TASK_COLOR`):** Backlog `#6b6b80`, To Do `#9aa3ad`, In Progress `#8aa4c8`, Review `#6f9fd0`, Blocked `#d57c74`, Done `#7fb08a`.
- **Ship verification & shields:** verification chips on Topology and Board rows show `pass` (`#7fb08a`), `running` / `not-run` (`#d4a35a`), and `failed` (`#d57c74`) for Windows and macOS; Spend shield rings turn amber at 70% and red at 90%.

### Clicks, keys, hovers, and motion

- **Activity bar & modes (`toolbar.js` `MODES`):** clicking an icon switches mode and automatically opens, collapses to rail, or hides the left explorer and right chat column according to the mode (remembering manual overrides per mode in `shared("mp.modeLayout")`). Clicking the active icon toggles the explorer rail.
- **Explorer, lists, and panels:** clicking a spacedock, machine, or agent opens its view; clicking a task opens the slide-out Task Panel (`Chat`, `Diff`, `Terminal`, `Merge` with two-click arming); clicking a pull request opens its detail panel with Ship commanding-officer sign-off, Fleet Admiral approval, and a two-step Merge confirmation (5 s disarm timer); clicking an agent in Fleet topology focuses its terminal (`pane.focus`).
- **Toasts (`toast.js`):** clicking a terminal notification runs its Herdr action, switches `mp-center` to `mp-terms`, focuses the terminal (or opens `terminal.peek` for a remote or unattached terminal), and closes the toast. Login toasts expose a one-click `Copy` button for `hc machine login <name>`.
- **Keyboard shortcuts (`mods/fleet-view/keys.json` & `shortcuts.js`):**
  - `Ctrl+K` / `F1` Command palette (`F1` also works inside terminals).
  - `F6` / `Shift+F6` cycle zones (`activity` → `sidebar` → `header` → `view` → `chat` → `status`, skipping the explorer while collapsed).
  - `Ctrl+J` jump to next waiting agent; ``Ctrl+` `` toggle Workspace ↔ Terminals; `Ctrl+Shift+B` toggle explorer.
  - `Ctrl+Shift+E` / `Ctrl+Shift+H` / `Ctrl+Shift+G` focus Spacedocks, Machines, or Agents in the explorer.
  - `Ctrl+Shift+D` Dashboard; `Ctrl+Shift+M` Mailbox; `Ctrl+Shift+A` Tokens & Access; `Ctrl+/` or `?` shortcuts sheet; `Ctrl+,` Settings; `Ctrl+F` view search or explorer filter.
  - `Ctrl+Shift+Up/Down` previous/next spacedock; `Alt+1`–`Alt+7` project views (machine: `Alt+1`–`Alt+3`); `Ctrl+Tab` / `Ctrl+Shift+Tab` step views or terminal tabs.
  - Explorer tree: `Up`/`Down`, `Right` (expand / first child / row actions), `Left` (collapse / parent / activity bar), `Home`/`End`/`PgUp`/`PgDn`, `a–z` type-ahead, `/` filter, `*` expand siblings, `.` or `Shift+F10` actions, `+` new item, `Esc` clear/exit.
  - Focused lists: `J`/`K` or arrows, `Enter` open, `→` row actions, `G` + `D`/`M`/`T`/`S`/`C`/`P`/`V`/`A` quick jump.
  - Chat & forms: `Enter` / `Ctrl+Enter` send, `@` mention an agent, `A` / `R` / `W` approve/reject/wait on a question.
- **Hovers & motion:** interactive rows and buttons highlight with `t.hover` or `opacity(0.8)` and show tooltips on dense meters, targets, and bars. Collapsing/expanding the left explorer (268 ↔ 48 px) and right chat panel (380 ↔ 60 ↔ 0 px) animates in 10 cubic-eased steps over ~180 ms via `cx.timer.after` and `layout.resize`, calling `layout.hide` / `layout.show` when hiding or restoring chat.

## Built from

- **Layout tree (`layouts/fleet-view.json`):**
  - `root` (`column`, `background: "canvas"`, `toast: "fleet-view"`)
    - `mp-top` (`row`, 1 px `border` divider)
      - `mp-sidebar-col` (`column`, 268 px, `chrome`) → `mp-lights` (`block`, 40 px, `role: "lights"`), `mp-sidebar` (`block`, `role: "sidebar"`)
      - `mp-body` (`row`, 10 px gap)
        - `mp-main-col` (`column`) → `mp-header` (`block`, 40 px, `role: "header"`), `mp-center` (`stack`, active `mp-view`)
          - `mp-view` (`block`, `role: "view"`)
          - `mp-terms` (`column`) → `mp-tabs` (`block`, 38 px, `role: "tabs"`), `mp-main` (`block`, `tab: "active"`, pane header uses shipped `pane` mod)
          - `mp-vmterm` (`column`, dynamic editor/terminal children)
        - `mp-chat-col` (`column`, 380 px) → `mp-chat` (`block`, `role: "chat"`)
    - `mp-status` (`block`, 24 px, `role: "status"`, `gen: 2`, `resizable: false`)
- **Mod and roles (`mods/fleet-view/`, `mod.json`: `{ "name": "fleet-view", "place": "none" }`):** one mod entry (`main.js`) switches on `props.role` across 15 roles: `lights`, `sidebar`, `header`, `view`, `tabs`, `chat`, `status`, `form`, `palette`, `pmenu`, `toast`, `tour`, `splash`, `vmterm-empty`, and `editor-bar`. Background watchers (`startDevBridge`, `startNotifier`, `startAttention`, `startMaintenance`) start once inside the `status` role.
- **Shipped Herdr mod used:** `pane` (inside `mp-main`'s terminal pane header).
- **Themes & keys:** `themes/hyper-view-dark.json`, `themes/hyper-view-light.json`, and `mods/fleet-view/keys.json` (merged into `~/.config/herdr-app/keys.json` under `"layout:fleet-view"`).
- **`herdr` APIs imported:** `agents`, `closeOverlay`, `exec`, `hc`, `keys`, `layout`, `notify`, `openOverlay`, `panes`, `pickFolder`, `props`, `run`, `setShared`, `settings`, `shared`, `spaces`, `terminals`, `theme`, `window` (plus `gpui-kit` and `gpui-base` primitives including `cx.write_to_clipboard`).
- **Herdr `run(...)` commands called:** `agent.focus`, `app.settings`, `app.theme`, `layout.hide`, `layout.reset`, `layout.resize`, `layout.select`, `layout.set`, `layout.show`, `layout.switch`, `pane.focus`, `space.close`, `space.new`, `space.select`, `tab.close`, `tab.new`, `tab.select`, `terminal.kill`, `terminal.open`, `terminal.peek`.
- **Programs invoked (`exec`):** `fleetctl` (all fleet, spacedock, plan, board, topology, spend, PR, berth, agent, mailbox, secret, stats, and screen-helper calls), `git` (task diffs and demo workspace init), `herdr-app` (`do layout.set`), `nvim` (Editor tab), `ssh` / `sh` (remote machine stats probe and SSH sessions), OS openers (`explorer.exe`, `open`, `xdg-open`), and tool lookup (`where.exe` / `cmd.exe` on Windows, `which` on macOS/Linux).
- **Art and bundled assets (`mods/fleet-view/icons/`, `mods/fleet-view/nvim/`):** 80+ monochrome SVG UI icons, `agent-map.jpg`, Starfleet ship sprites (`icons/ships/ship-{0..3}-{awake,sleep}.png`), plan sprites (`icons/plan/`), 24 colored awake/sleep SVG sprites (`icons/ghosts/`), and the bundled Neovim config (`nvim/init.lua`, `nvim/colors/fleet-view.lua`, `nvim/demo-repo.json`).

## Watch out

- **GPUI & hot-reload rules:** `gpui-kit`'s `line_height(number)` is a multiplier, so pass pixel line heights as strings (`"${T.lh.sm}px"`). Keep every `text_size` call on `T.text.*` from `tokens.js`. Create `InputState` and `cx.focus_handle()` in `init()` (never `render()`), and store keyboard focus handles and row closures in a module-level `WeakMap` so Herdr's in-place reload does not break them.
- **Toast routing:** notification overlays arrive with toast props and no `props.role`; `main.js` must check `isToastProps(pr)` before falling back to `"view"`, and clicking a terminal toast must both call `layout.select` for `mp-terms` and update `shared("mp.center")`.
- **Cross-platform engine boundary:** there are no PowerShell scripts or `b64:` argument packers (`hp.ps1` is gone). Always call `fleetctl` with plain argument lists, pass secrets on `stdin` (never as CLI arguments), and branch on `hostOs()` for OS openers and Neovim sockets (`/tmp/fv-nvim-<name>.sock` on POSIX vs named pipe on Windows).
- **Supervision belongs to `fleetctl watch`:** auto-restarts, idle nudging, and stuck checks run in the background watcher, not on UI timers. FleetView only reads `fleetctl watch supervisor --json` so supervision keeps working when the Herdr window is closed.
- **Limits and refresh intervals:** sidebar 48–440 px; chat 0–4000 px; Kanban columns show 6 cards before `+N more`; activity event reader fetches the last 2000 ledger records; board refreshes every 5 s, topology every 8 s, spend every 30 s, local stats every 5 s (30 s while window is inactive), remote probes every 15 s. Agents are fleet-wide (counted once per fleet, not once per spacedock), and Planets are not counted as open tasks.
- **Controls not yet backed by `fleetctl`:** `NO_ENGINE_COMMAND` in `mods/fleet-view/lib.js` blocks `lock`, `unlock`, `limits`, `maintain`, `install`, `vm add|set|sudo|password|rm|trust`, `project attach|detach|docs|rm`, `worktree merge|prune|diff`, `mr show|approve|comment`, `task note|assign|release|handoff|rm`, and `nudges flush`. Controls gated by `engineHas(...)` are hidden; any remaining ones report `"<cmd>" is not available in fleetctl yet`. Starting an agent from the UI still launches the harness in the spacedock folder rather than through `fleetctl dispatch` into a berth.
- **Setup assumptions:** `herdr-app` and `herdr-core` (`hc`) must be installed and running; `fleetctl` must be on `PATH` (with matching versions across Sectors for remote fleets); `git` (>= 2.20) must be on `PATH`; `nvim` is optional and only required for the machine Editor tab.

## Done when

- `herdr-app check mods/fleet-view` exits 0 with zero errors.
- `fleetctl install ui` copies `layouts/fleet-view.json`, `mods/fleet-view/`, `themes/hyper-view-dark.json`, and `themes/hyper-view-light.json` into a clean Herdr home without overwriting existing files, merges `mods/fleet-view/keys.json` into `keys.json`, and passes `herdr-app check` (`bun test test/install-ui.test.ts`).
- Opening `herdr-app` in a clean `HERDR_APP_HOME` against a running `herdr-core`, running `herdr-app do layout.switch --name fleet-view`, and running `herdr-app status` reports `"layout": "fleet-view"` and `"errors": []`.
- All FleetView data, option-translation, count, plan, board, PR, topology, spend, and screen-helper tests pass on macOS and Windows: `bun test test/fleet-view.test.ts test/fleet-view-counts.test.ts test/fleet-view-data.test.ts test/fleet-view-events.test.ts test/fleet-view-fleetctl-options.test.ts test/fleet-view-forms.test.ts test/fleet-view-plan.test.ts test/fleet-view-prs.test.ts test/fleet-view-send.test.ts test/fleet-view-t139.test.ts test/plan-view.test.ts test/spacedocks-screen.test.ts test/topology.test.ts test/tactical-board.test.ts test/spend-panel.test.ts test/screen-helpers.test.ts`.
- No `powershell` invocation remains anywhere in `mods/fleet-view/*.js`.
