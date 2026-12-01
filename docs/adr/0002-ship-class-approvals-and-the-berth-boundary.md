# How each Ship Class answers approvals, and the Berth is not an operating-system boundary

Status: proposed. The facts below are recorded; decision 3 (an operating-system boundary around the Berth) is open and waits for the owner.

A Commander works with nobody at the keyboard. When its harness stops to ask a person whether a command may run, the Task stalls until someone answers. Over time each Ship Class was given launch arguments that keep it from stopping, and some of those arguments also turn off the harness's own sandbox. This record writes down, for each Ship Class, how approvals are answered and what, if anything, stops a write outside the Berth.

## The Berth is a convention, not an operating-system boundary

A Berth is a git worktree under `.fleet/spacedock/` on its own `fleet/cmd/<task>` branch. `fleetctl dispatch` starts the harness with the Berth as its working folder and the brief tells the Commander to work there. That is all. The Commander's processes run as the owner's own user account, with the owner's full file access, network and credentials. Nothing in FleetCommand, and nothing at the operating-system level, keeps a Commander from writing to the primary checkout, another Berth, the fleet home or any other folder the owner can write to. Where a harness's own sandbox is on, it is the only thing that narrows this, and FleetCommand neither turns it on nor checks it.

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

Open. The options, none chosen:

1. **None: keep the convention.** The Berth stays a working folder the brief asks the Commander to keep to, and the merge check stays the only gate. Nothing is built. A write outside the Berth by any Ship Class is still possible and still unseen.
2. **A sandbox wrapper on macOS first.** `fleetctl dispatch` starts the harness inside an operating-system sandbox on the Mac (for example `sandbox-exec` with a profile that allows writes only to the Berth, the temp folders and what `fleetctl report` and git need). Windows keeps the convention until a later decision. This covers the Ship Classes that skip their own approvals (`antigravity`, `opencode`, `gemini`) on one machine.
3. **Both systems.** As option 2, plus a Windows equivalent (for example a restricted token or a separate low-rights account for Commanders), so both machines enforce the Berth.

Whatever is chosen, the Berth's `gitdir:` target and the ledger and inbox under `.fleet/` sit outside the Berth's own folder, and a boundary has to leave them writable for a Commander to commit and report.

## Consequences

- Until decision 3 is answered, nothing is built for it: no wrapper, no sandbox setting and no change to any class's launch arguments.
- A Ship Class's launch arguments that skip approvals or turn off a sandbox are changed only with this record updated in the same change.
