# How each Ship Class answers approvals, and the Berth is not an operating-system boundary

Status: accepted. Decision 3 (an operating-system boundary around the Berth) was answered on 2026-12-01 and is D25 in `docs/decisions.md`: the boundary is a fleet setting, the Berth sandbox, off by default. What follows describes Commanders with the setting off, which is how they start unless the owner turns it on.

A Commander works with nobody at the keyboard. When its harness stops to ask a person whether a command may run, the Task stalls until someone answers. Over time each Ship Class was given launch arguments that keep it from stopping, and some of those arguments also turn off the harness's own sandbox. This record writes down, for each Ship Class, how approvals are answered and what, if anything, stops a write outside the Berth.

## The Berth is a convention, not an operating-system boundary

A Berth is a git worktree under `.fleet/spacedock/` on its own `fleet/cmd/<task>` branch. `fleetctl dispatch` starts the harness with the Berth as its working folder and the brief tells the Commander to work there. That is all. The Commander's processes run as the owner's own user account, with the owner's full file access, network and credentials. Nothing in FleetCommand, and nothing at the operating-system level, keeps a Commander from writing to the primary checkout, another Berth, the fleet home or any other folder the owner can write to. Where a harness's own sandbox is on, it is the only thing that narrows this, and FleetCommand neither turns it on nor checks it. With the Berth sandbox on (`fleetctl sandbox on`, or Settings in FleetView), see "Decision 3" below.

What FleetCommand does check comes afterwards: a Commander's work reaches the main branch only through the First Mate's check, `fleetctl task accept` and `fleetctl ship merge`. A write outside the Berth never goes through that path, so nothing catches it.

## What FleetCommand answers itself

`launchAgent` in `src/adapters.ts` answers only the questions a harness asks while it starts (each class's `trustPrompts`: folder trust, outside `CLAUDE.md` imports, MCP servers in the project, Codex hooks), and only until the harness is ready. After that, nothing in FleetCommand answers a prompt. A harness that stops on a command approval shows as `blocked` (kind `permission`) in `fleetctl agent ls` and on the event stream, and stays there until a person answers it in its terminal or the First Mate steers it.

## Each Ship Class

| Ship Class | Launch arguments that bear on approvals | How approvals are answered unattended | What stops a write outside the Berth |
| --- | --- | --- | --- |
| `claude-code` | none | Not by FleetCommand. Claude Code starts in the permission mode its own settings give it (`permissions.defaultMode` and allow rules in the owner's `~/.claude/settings.json`, and in the project's `.claude/settings.json`, which the Berth carries because it is a checkout of the repo). In the default mode it asks before a file edit or a Bash command that no rule allows, and the Commander sits `blocked` until answered. | Nothing at the operating-system level. In the default mode the approval prompt is the only check, and only for tools that prompt. Claude Code's sandboxed Bash is opt-in in its settings and FleetCommand does not turn it on. |
| `codex` | none on the StarFleet Command route; `-c windows.sandbox="unelevated"` on Windows (`codexRouting`) | Codex's own defaults: in a trusted folder it runs with the `workspace-write` sandbox and the `on-request` approval policy, so it asks a person before a command that needs more than the sandbox allows (a write outside the folder, the network). The `--dangerously-bypass-approvals-and-sandbox` flag in `LOCAL_ROUTES.codex` (`src/local-route.ts`, Windows only) is never reached by dispatch: a local route runs only through OpenCode, and `providerRouteProblem` refuses `--class codex --local` in `fleetctl dispatch` and `fleetctl agent launch`. | Codex's own sandbox: writes are limited to the working folder and the temp folders, and `.git`, the worktree's `gitdir:` target and `.codex` are kept read-only (macOS Seatbelt; the unelevated sandbox on Windows). This is the only Ship Class with a sandbox on by default. Because the Berth's `gitdir:` target is in the primary repository's `.git`, a `git commit` in the Berth needs an approval, so an unattended Codex Commander can stop there. |
| `antigravity` | `--dangerously-skip-permissions` | Every approval is skipped. The flag was added because agy's auto mode asked a person before `fleetctl report done` and the Commander sat blocked (plan task P8.SS1.SH1.T50). | Nothing. FleetCommand turns on no sandbox for agy, and the record has no evidence that agy has one of its own. |
| `opencode` | `run --standalone --auto` | `--auto` approves the tools an unattended Commander runs (`fleetctl report`, git, bun); `run` works the brief and ends. | Nothing. OpenCode is started with no sandbox, and FleetCommand passes no permission settings in `OPENCODE_CONFIG_CONTENT`. |
| `gemini` | `--approval-mode yolo --skip-trust` | `yolo` approves every tool call. The owner set Gemini aside on 2026-11-28 and its sign-in is refused, so every launch is blocked today. | Nothing. Gemini CLI's own sandbox (`--sandbox`) is not passed. |
| `perplexity` | `--chrome` (the program is `claude`) | As for `claude-code`: the settings decide, and FleetCommand answers nothing. The worker drives the owner's own Chrome, already signed in, through Claude in Chrome. | As for `claude-code`. In addition, by design it acts outside the Berth in the owner's browser session. |

Sources: `SHIP_CLASSES`, `CLAUDE_START_PROMPTS`, `codexRouting` and `launchAgent` in `src/adapters.ts`; `LOCAL_ROUTES` and `prepareLocalRoute` in `src/local-route.ts`; the provider-route check in `src/dispatch.ts` and `src/dispatch-cli.ts`; the class notes in `docs/development.md`; Claude Code's permission-mode, settings and sandboxing documentation (code.claude.com/docs); Codex's sandbox documentation and `workspace_write` policy (github.com/openai/codex, `codex-rs/core/README.md` and `codex-rs/protocol/src/permissions.rs`). No agent program was started to write this record; the harness behaviour comes from their own documentation and has not been tried here.

## Decision 3: an operating-system boundary around the Berth

Answered on 2026-12-01 (D25). The Fleet Admiral's words: "Turn this Sandboxing into a setting the user can choose, on PC and Mac editions.  I want it off for me by default."

The options that were put to him were: keep the convention; a sandbox wrapper on macOS first; both systems. His answer is a setting rather than one of them:

- The setting is `berth_sandbox` in the fleet home's `settings.json`, set with `fleetctl sandbox on|off` or the Berth sandbox card in FleetView's Settings. Unset means off. Off, a Commander starts exactly as before.
- On, on macOS, `fleetctl dispatch` (and the watcher's restart of a Commander) starts the harness under `sandbox-exec` with a profile that allows everything except writing files, and allows writing only inside the Berth, the repository's git folder (the Berth's `gitdir:` target), `.fleet/ledger` (the ledger and the inbox), the temp folders, the shared caches (`~/Library/Caches`, `~/.cache`, `~/.local/state`, bun's and npm's) and the Ship Class's own folders (`~/.claude` and `~/.claude.json`, `~/.codex`, `~/.gemini`, OpenCode's). The rest of the repository, the other Berths and the fleet home are outside it. The terminal carries the label `fleet.sandbox=on`. Source: `src/berth-sandbox.ts`.
- Codex starts its own Seatbelt sandbox for each command, and macOS does not start a sandbox inside another, so inside the Berth sandbox Codex is started with `--sandbox danger-full-access` and the Berth's boundary takes the place of its own. With the setting off its launch arguments are unchanged.
- On Windows there is no boundary yet: `fleetctl sandbox on` is refused there, and a dispatch with the setting on (a hand-edited `settings.json`) is refused before anything starts rather than run without one. How Windows gets its boundary was put back to the Fleet Admiral as a separate question, because each way found changes the PC beyond FleetCommand's own folders.

## Consequences

- With the setting off (the default) nothing changes: no wrapper, and every class's launch arguments are as in the table.
- A Ship Class's launch arguments that skip approvals or turn off a sandbox are changed only with this record updated in the same change.
- Anything a sandboxed Commander needs to write outside its Berth has to be added to the boundary in `src/berth-sandbox.ts`, with this record updated in the same change.
