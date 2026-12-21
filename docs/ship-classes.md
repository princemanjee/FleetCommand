# Ship Class adapters: what was proven

Plan task 44. A launched agent must reach the working state and then the idle state as reported by `fleetctl agent ls --json`, for both harnesses on Windows and on macOS. How the adapters work is in `docs/development.md` (Ship Class adapters).

## The four combinations

| Harness | Windows 11 | macOS (Apple silicon) |
| --- | --- | --- |
| Claude Code (`claude-code`) | **Proven.** Launched with `--model haiku`; `agent ls` went `working -> idle`. | **Proven.** Same run; the harness first asked "Is this a project you created or one you trust?" in the fresh clone and the adapter answered it. |
| Codex (`codex`) | **Not proven.** `codex` is not installed on this machine. | **Not proven.** `codex` is on `PATH`, but its native binary is missing, so even `codex --version` fails (`spawn .../codex ENOENT`) and a launch ends at once with exit code 1. |

Nothing was installed or signed in to for this task. The Codex entry (its program, `--model` flag, cheapest model `gpt-6-luna` and trust prompt text) is written from the harness's documented behaviour and is untested against a running Codex; so is whether Codex reports its status to herdr-core the way Claude Code does. The adapter does not depend on the answer to the first: the launch waits for the core to report the terminal idle, and fails with `not_ready` after the timeout if it never does.

## How the proof was run

One command, the same in PowerShell and zsh, from the repository root after `bun install`:

```sh
FLEET_PROOF_LAUNCH=1 bun test --timeout 300000 test/ship-proof.test.ts
```

(In PowerShell: `$env:FLEET_PROOF_LAUNCH=1; bun test --timeout 300000 test/ship-proof.test.ts`.) It starts a private herdr-core under its own session name and state folder, launches each installed harness with its cheapest model and the single message "reply with the single word ready", polls `agent ls` until it has seen `working` and then `idle`, closes the agent and stops the private core. Test output on each machine:

```
proof claude-code win32: working -> idle
proof claude-code darwin: working -> idle
```

The default session of the cores in use was never touched. The test is skipped unless `FLEET_PROOF_LAUNCH` is set (a real launch costs model tokens), and a harness that is not on `PATH` is skipped.

## Things found while building it

- herdr-core recognises `claude` as an agent by itself and reports its status (`idle`, `working`, `done`, and `blocked` with kind `permission` while a trust prompt is open) with no configuration. After a turn Claude Code reports `done`; `agent ls` shows that as `idle` and keeps the raw word in `--json` as `status`.
- Claude Code's folder-trust prompt starts on "No, exit". Enter alone ends the program (exit code 1), so the adapter answers it with `down` and then `enter`, one key per call with a pause between them; sent together on macOS the Enter arrived first and the program exited.
- Answering that prompt records the folder as trusted in the harness's own settings, so a launch in a fresh folder leaves that record behind.

## Dispatch with Claude Code

Plan task 45 (`fleetctl dispatch`, see `docs/development.md`, Dispatch). A Commander dispatched to a trivial Task must appear under the labels the Herdr window reads and `hc get <terminal> --json` must show them, on Windows and on macOS. Proven with Claude Code only; Codex is not proven, for the reasons in the table above.

```sh
FLEET_PROOF_LAUNCH=claude-code bun test --timeout 300000 test/dispatch-proof.test.ts
```

Output on each machine (the labels are those `hc get --json` printed; the dispatch ran in a private core, never the default session):

```
proof dispatch claude-code win32: working -> idle; labels {"fleet.class":"claude-code","fleet.kind":"build","fleet.role":"commander","fleet.ship":"E1.F1.S1","fleet.spacedock":"dock","fleet.task":"E1.F1.S1.T1","herdr.space":"dock","herdr.tab":"E1.F1.S1.T1"}
proof dispatch claude-code darwin: working -> idle; labels {"fleet.class":"claude-code","fleet.kind":"build","fleet.role":"commander","fleet.ship":"E1.F1.S1","fleet.spacedock":"dock","fleet.task":"E1.F1.S1.T1","herdr.space":"dock","herdr.tab":"E1.F1.S1.T1"}
```

Not proven here: the Commander showing in the Fleet Admiral's own Herdr window under a space named for the spacedock. A private core is not the one the window shows, and a test never creates a terminal in the default session. That placement rests on the window's documented rule (a terminal with a `herdr.space` label is shown in that space) and on the Firstmate backend, which places terminals by the same two labels. The rename of the new space and tab is covered by tests against a fake `herdr-app` only.

Seen on Windows while proving it: launches in a row sometimes alternated, one reaching idle and the next ending at once with exit code 1 before the harness was ready, always at the folder-trust prompt. A dispatch that fails this way did what it should: no terminal, no berth, a `ship.dispatch_failed` record. The cause was in the adapter's answer to the prompt, and it is fixed (plan task 46). Claude Code draws the folder-trust prompt, then draws it again about 130 ms later with the selection back on "No, exit"; a `down` that landed in that window was lost and the `enter` after it chose "No, exit", which ends the program with exit code 1. Whether a launch hit the window depended on when the adapter's poll happened to see the prompt, so it alternated. On Windows, 3 of 12 back-to-back launches of real Claude Code ended this way before the fix, and 0 of 25 after it. The adapter now lets the prompt stay on screen for 400 ms before its first key, presses `down` only while the screen shows the selection off "Yes, I trust this folder", and presses `enter` only after it has seen that entry selected twice, 400 ms apart; if the menu will not hold the entry after 8 tries the launch fails with `not_ready` and no Enter is sent. The fake harness has a `--menu` mode that redraws the same way, and `test/adapters.test.ts` covers it.

## A brief the core holds (task P10.SS1.SH1.T140)

On 18 Dec on the PC, `fleetctl dispatch --class claude-code` failed 8 times between 21:20Z and 21:47Z with `timed out after 10000 ms waiting for a reply to terminal.send` (the ledger holds 28 since 25 Nov, all Claude Code). herdr-core pastes a send only after a person's draft is sent or cleared (at most 60 s after their last key), or after about 3 s of quiet; the client gave up after 10 s. A send now waits 60 s plus a 30 s margin, and a launch whose first send still times out checks for the turn it would start before sending it once more. See `docs/development.md`, Dispatch, "The first message waits for the core".

Found while proving it: Claude Code 2.1.353 asks "Trust this folder?" (or "Trust this repository?" in a git repository) on its first start in a folder, starting on "No, exit". The class's prompt list still names the older wording ("Is this a project you created or one you trust"), so a launch in a folder Claude Code has never trusted, and not inside one it has, waits on that question and fails as `still blocked after ... ms (it says "trust this folder")`. Dispatches in a repository whose folder is already trusted, as FleetCommand's berths are, do not see it. Not fixed here; reported for its own Task.

## Codex on a local model (plan task 123)

Codex 0.170 launched through its adapter on the local route (`docs/development.md`, Local models) against the oMLX server on the Mac Studio, serving `Qwen3.8-27B-Uncensored-oQ4e-mtp` through its OpenAI-compatible API. The task is a one-line bug (`add` subtracts) with a check script that fails; the agent was given one message to fix it.

```
proof local darwin: states=working -> idle check=check ok
proof local win32 via macstudios-mac-studio: states=working -> idle check=check ok
```

On macOS Codex reached the server on its loopback address. On Windows it reached the same server through an ssh tunnel to the Mac Studio's destination (a private copy of Codex, installed in a temporary folder only). Those runs (plan task 123) passed a throwaway key from the operating system's secret store, deleted afterwards. The owner's rule since (2026-11-28): oMLX workers use its OpenAI-style API (`http://127.0.0.1:8000/v1`) with no real key (none, or any dummy one); the Codex on oMLX run below used none. The ledger held one `agent.local_model` record per run.

Found while proving it: Codex 0.170 writes a snapshot of its shell environment into `shell_snapshots/` in its home folder on macOS while it runs, and that file held the key; `features.shell_snapshot=false` stops it. On Windows Codex stops at a sandbox menu unless `windows.sandbox` is set. The folder-trust prompt text changed (the adapter answers both). `herdr-core` recognises Codex and reports its status (`app: codex`, `idle`/`working`) with no configuration, so the launch wait works as for Claude Code. In one earlier Windows run the check passed but the agent had still not gone back to idle ten minutes later (the run was cut off there); the repeat went working -> idle as above. The cause was not found, so the proof waits for both.

## Antigravity dispatch (plan task P8.SS1.SH1.T50)

A scratch Task dispatched to a real Antigravity Commander (agy 1.5.18, `gemini-3.8-flash-medium`) in a private core on Windows. The Commander answered the brief by running `fleetctl report done "proof ready"` from its berth:

```
FLEET_PROOF_CLASS=antigravity bun test --timeout 600000 test/class-dispatch-proof.test.ts
proof class dispatch antigravity win32: launched in 2.6s; working; report done "proof ready" after 6.6s
```

Found while proving it: agy opens on a folder-trust menu in every new berth (the core reports `blocked`, kind `permission`, message "Trust this folder?"), and nothing answered it, so every launch timed out as "still blocked after 60000 ms". With the trust menu answered, agy went straight to `working` on its `-i` brief, and the launch still waited for `idle`, that is for the whole brief. Then agy's auto mode stopped to ask a person before `fleetctl report done`. The fixes: the class answers the trust menu, a `messageFlag` class counts as launched once it reports `working`, and agy starts with `--dangerously-skip-permissions`. Not proven here: the Mac (same agy flags; not run from this PC).

### On the Mac (bug B24, Task P2.SS1.SH1.T11)

On 2 Dec every `fleetctl dispatch <task> --class antigravity` on the Mac failed as "antigravity was still blocked after 60000 ms". Read through the core, agy 1.5.22 in a FleetCommand terminal showed "Welcome to the Antigravity CLI. You are currently not signed in." with "Signing in..." while it tried a silent sign-in from the keychain, then a "Select login method" menu (1. Google OAuth, 2. Use a Google Cloud project); the core reported `blocked`, kind `auth`, message "Sign in required". agy was not signed in there: its log said "Failed to load stored token from keyring ... exit status 36", the keychain refusing a session that may not ask the owner. None of the class's login words matched, so the launch waited out its timeout and named nothing.

The fixes (`src/adapters.ts`):

- "select login method" is a login screen for the class: the launch ends at once as `blocked`. No key is ever sent to that menu, because either choice starts the owner's sign-in.
- For every class, a core status of `blocked` with kind `auth` that holds for `AUTH_SETTLE_MS` (10 s) is a blocked launch too. agy shows that status during its silent sign-in, which may still succeed, so it is not acted on at once.
- A blocked launch, and a launch that times out while blocked, names the prompt: the core's status message and the first lines of the screen (`promptNamed`). For example: `antigravity is not signed in (it says "Sign in required"; its screen shows "Welcome to the Antigravity CLI. You are currently not signed in. / Select login method: / 1. Google OAuth"); run agy in a terminal on this machine, sign in, and launch again`.

When that message shows: at the Mac, open Terminal, run `agy`, choose "1. Google OAuth" and finish the sign-in in the browser. FleetCommand never signs in for the owner. Once agy was signed in on the Mac, the same proof passed there:

```
FLEET_PROOF_CLASS=antigravity bun test --timeout 600000 test/class-dispatch-proof.test.ts
proof class dispatch antigravity darwin: launched in 2.5s; working; report done "proof ready" after 7.5s
```

The checks are the B24 tests in `test/adapters.test.ts`: the captured Mac screen, a bare `blocked`/`auth` status, a silent sign-in that succeeds, and a prompt nobody answers.

### Signed out within an hour (task P10.SS1.SH1.T96)

On 15 and 16 Dec Antigravity workers on the Mac failed to start with "Sign in required" five times, each within about an hour of a sign-in. What agy 1.5 does, read from its log (`~/.gemini/antigravity-cli/log/`) and its program:

- agy keeps its sign-in in the macOS Keychain (item `gemini` / `antigravity`) unless it believes it is in an ssh session, when it uses a file ("Using file-based token storage because SSH session detected"). It decides from `SSH_TTY` and the other ssh variables.
- A worker started by herdr-core cannot read the Keychain item: "Failed to load stored token from keyring, falling back to file: exit status 36".
- A sign-in made in one mode is not found by a process in the other. The First Mate signs in over ssh (file); a worker's mode depended on the environment herdr-core was started with.
- agy has its own switch for the file: `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` ("Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set").

- In file mode the sign-in is two files: `~/.gemini/antigravity-cli/antigravity-oauth-token-unified` (access token, refresh token, expiry; mode 600) and an empty `antigravity-oauth-token-unified-session` beside it.
- **The cause of the sign-outs.** An `agy` left running in a terminal in Keychain mode (on the Mac, process 9260, started 15 Dec 00:33 before the wrapper existed, in the owner's terminal) refreshes its own token into the Keychain every 55 minutes, and each refresh removes the file sign-in. Measured on 16 Dec: signed in through `fleetctl signin antigravity` at 16:31:55; the file was there until 17:21:42 and gone at 17:21:42, the second that process logged "token refreshed". Its refreshes at 14:36:41 and on 15 Dec fall between each earlier sign-in and the next failed launch. A worker already running keeps its token in memory, so only workers started after the refresh fail.
- `fleetctl signin antigravity` and `--check` name any such process (an `agy` or `agy-bin` whose environment, read with `ps`, has neither the switch nor an ssh variable), and `--check` fails while one runs, even when agy answers. Quit it with /quit in its terminal; FleetCommand does not stop the owner's programs.

Before this task the Mac had a hand-made wrapper at `~/.local/bin/agy` that set `SSH_TTY` and ran `agy-bin`; nothing in FleetCommand set the mode, so it held only while that wrapper did.

What FleetCommand did after this task, until task P10.SS1.SH1.T229 replaced it (below):

- Every Antigravity launch (`fleetctl dispatch --class antigravity`, `fleetctl agent launch antigravity`) carries `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` in the class's environment, whatever shell herdr-core came from.
- `fleetctl signin antigravity` starts agy in a herdr terminal named `signin-antigravity` (label `fleet.signin=antigravity`) with that same environment, so the sign-in lands where workers read it, whoever typed the command and from where. It chooses "Continue with Google" and prints Google's link on one line. Run again while one is open, it prints that sign-in's link again (a fresh one after a refused code).
- The owner opens the link in Chrome, already signed in to Google, allows, and the page shows a code. `fleetctl signin antigravity --code <code>` (or `--code -` to read it from standard input) types it into agy and says whether Google took it; refused, it prints a fresh link. No password passes through FleetCommand; the code is used once and is not stored or printed.
- Why the code is typed, not pasted: agy 1.5's code box garbles a bracketed paste. Measured on the Mac on 16 Dec with the same made-up code: typed key by key Google answered "Bad Request" (well formed, unknown), pasted with `hc send` it answered "Malformed auth code", the answer the First Mate got twice with a real code. herdr's `terminal.send` always pastes, and `terminal.keys` cannot type `_` or other shifted characters, so `--code` types through `hc attach` on a pseudo terminal (`script`) after emptying the box with ctrl+u.
- `fleetctl signin antigravity --check [--json]` asks agy one short question unattended, with a worker's environment and no standard input. Signed in: it answers and the command exits 0 (agy picks its own default model, so a renamed model is not read as a failed sign-in). Not signed in: agy prints "Authentication required", gives up after its own 60 s wait, and the command exits 1 naming `fleetctl signin antigravity`.
- A launch blocked at agy's sign-in menu said: `run \`fleetctl signin antigravity\` on this machine, sign in, and launch again`.

### The owner's own sign-in (task P10.SS1.SH1.T229)

On 21 Dec the owner, signed in to `agy` on the Mac and the ROG, saw Antigravity dispatches fail as "antigravity is not signed in", "signed out" lines in the team chat, and browser windows opening to sign in. What was found, read from agy 1.6.1's logs and the machines:

- The worker file (`antigravity-oauth-token-unified`) did not exist on the PC, the Mac or the ROG. The owner's sign-in was in the system store: the Mac's login Keychain and Windows Credential Manager (`LegacyGeneric:target=gemini:antigravity` on the PC and the ROG), both as `gemini` / `antigravity`.
- agy reads the system store first whatever ssh variables it sees: the owner's own agy on the Mac runs through the hand-made wrapper that sets `SSH_TTY` and still logs "ChainedAuth: authenticated via keyring". With `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` it reads only the file, so every worker saw no sign-in and showed "Select login method".
- **The browser windows.** agy in print mode (`agy -p`, the old `fleetctl signin antigravity --check`) with no sign-in it can read starts Google's sign-in at once: "Print mode: triggering interactive OAuth", "consumerOAuth: starting OAuth flow". The ROG's log has one of these every 15 minutes from 12:48 to 17:01 on 20 Dec, the Director's login check, each with the file switch set. Interactive agy (a worker) shows the menu and starts nothing until a choice is made.
- On the Mac, herdr-core's session cannot use the Keychain: `security show-keychain-info ~/Library/Keychains/login.keychain-db` answers "User interaction is not allowed" (exit 36), the error 36 of task P10.SS1.SH1.T96. Only the item's name can be read there. A one-off launchd job in the owner's GUI domain reads it (exit 0). On the PC and the ROG herdr-core runs in the owner's console session, which reads Credential Manager; an ssh logon with a key sees an empty list.

What FleetCommand does now:

- **No file switch.** The class does not set `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`, and a probe's environment removes it (`agyProbeEnv`).
- **The Mac hop.** The class's `ownerSession` flag makes every launch on a Mac `fleetctl owner-session -- agy ...` (`src/owner-session.ts`). Where the session reads the Keychain it runs agy as it is. Where it answers 36 it writes a launchd job for agy (the full path, the worker's folder and environment, the worker's terminal as input and output, run once), starts it with `launchctl bootstrap gui/<uid>`, passes on a resize and an interrupt with `launchctl kill`, ends it on a hang-up, and exits with agy's exit code. A job left by a hop that died is removed by the next hop. With nobody logged in at the Mac's desktop the job is refused, and the hop fails at once with the reason; nothing else starts. Proven on the Mac on 21 Dec: agy started this way logged "ChainedAuth: authenticated via keyring" as the owner.
- **The check reads the store, never agy.** `fleetctl signin antigravity [--check] [--json]` (`src/agy-store.ts`) answers `signed-in`, `signed-out` (the store says the entry is not there: `security` exit 44, or no entry in the owner's own Windows session), `unreachable` (a Mac with the entry but no desktop session) or `unknown` (the store cannot be read from here, such as a Windows ssh logon). It never reads the secret and never starts agy, a sign-in or a browser. Exit codes 0, 1, 1, 2. `--code` is refused: FleetCommand never signs in for the owner.
- **Probes.** `agy models` and any other agy command that could sign in runs only when the store is readable from that very process (`agySignedInHere`).
- **The Director.** Its login check records the store's state; only `signed-out` and `unreachable` hold AGY work back and post the once-a-day chat line, which names the machine and what the store answered. An answer from an older fleetctl, which judged by the file alone, is recorded as `unknown`.
- **FleetView.** The Log In button for Antigravity runs `fleetctl signin antigravity` instead of `agy`.
- A launch that still meets agy's sign-in menu is blocked at once, as before (bug B24), and says to run agy in a terminal on that machine.

## Codex and OpenCode on oMLX (plan task P8.SS1.SH1.T50)

Codex 0.172 on Windows, dispatched to a scratch Task on the local route through the tunnel to the Mac Studio's oMLX (`Qwen3.8-27B-Uncensored-oQ4e-mtp`), took its brief and ran `fleetctl report done` itself:

```
FLEET_PROOF_CLASS=codex FLEET_PROOF_LOCAL_MODEL=Qwen3.8-27B-Uncensored-oQ4e-mtp FLEET_PROOF_LOCAL_ON=macstudios-mac-studio bun test --timeout 600000 test/class-dispatch-proof.test.ts
proof class dispatch codex win32: launched in 14.0s; working; report done "proof ready" after 34.0s
```

Before the fixes the same run failed twice: the brief sat unsent as "[Pasted Content 1436 chars]" (idle for 5 minutes), then Codex's Windows sandbox could not start a process and it asked to approve `fleetctl report`. The tunnel came up 3 of 3 times from this PC's own herdr-core, on the Sector's ssh name and on the old `.local` destination alike: the 255 exit was not reproduced, so the change (the ssh name the owner's settings give, and ssh's words in the error) is the fix for a name that does not resolve, not a proven cause.

OpenCode 2.4.1 on the Mac (driven from the PC's core in a terminal on the Mac, not through this branch's dispatch, which the Mac does not have): `opencode run --standalone --auto --model fleet_local/Qwen3.8-27B-Uncensored-oQ4e-mtp <brief>` with the provider in `OPENCODE_CONFIG_CONTENT` ran the brief's shell command on oMLX and ended with exit code 0 in 37 s. Not proven then: an OpenCode dispatch end to end, and Codex on the local route from the Mac with this branch. Since bug B23 (2026-12-02) the PC's OpenCode 1.19.6 is started without `--standalone`, which it does not have, and OpenCode dispatch on the PC is proven end to end on OmniRoute's local-coder, by `--model omniroute/local-coder` and by `--local` (see `docs/development.md`, B23).

## Gemini CLI (plan task P8.SS1.SH1.T50)

`FLEET_PROOF_CLASS=gemini bun test --timeout 600000 test/class-dispatch-proof.test.ts` on Windows, Gemini CLI 0.56.0: the first run failed before the program started ("gemini.CMD is a batch file: it can't take an argument with a line break"; fixed by starting the program the npm shim runs). The run after the fix ends in 5 s with kind `blocked`: "gemini is not signed in (its screen asks for a login)". The screen says why: "Failed to sign in. Message: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products". Not proven: a Gemini Commander taking a brief. The owner set Gemini aside for now (2026-11-28); no API key is used for it. The Mac has `/usr/local/bin/gemini`; not run there.

## Perplexity in Chrome (plan task P8.SS1.SH1.T50)

Perplexity runs in the owner's Chrome, signed in at perplexity.ai; there is no API key and no Perplexity program that works in a berth (Comet and the Perplexity extension have no command line). The `perplexity` class is Claude Code with Claude in Chrome on (`claude --chrome`), its brief wrapped by `perplexityBrief`: open `https://www.perplexity.ai/search?q=<question>` in a new tab, wait for Finished, read the answer, close the tab, `fleetctl report done "<answer>"`.

By hand first: `perplexity.ai/search?q=What is the latest stable version of Bun ...` asked at once in the signed-in session and answered in 1 s ("The latest stable version of Bun is v1.4.5, released on November 19, 2026 ..."); shot `.fleet/shots/P8.SS1.SH1.T50/perplexity-chrome-query.jpg`.

A real dispatch on Windows (`FLEET_PROOF_CLASS=perplexity FLEET_PROOF_DESC="Ask Perplexity: what is the capital city of Australia? Report its answer." FLEET_PROOF_EXPECT=canberra`):

```
proof class dispatch perplexity win32: launched in 6.1s; working; report done "Perplexity answer for 'what is the capital city of Australia?': Canberra (Finished; Australian Capital Territory, the largest population centre there)." after 21.1s
```

Not proven: the Mac (not run there); several Perplexity workers driving one Chrome at once.

## Dispatch on the Mac with a core on the system PATH (bug B21, task P10.SS1.SH1.T25)

The Mac's herdr-core is started by launchd with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, so it could not start `claude` or `agy` (in `~/.local/bin`) or `opencode` (in `/opt/homebrew/bin`) by name: every dispatch there failed with `spawn_failed: cannot start "claude": No such file or directory`. The fix (`src/program-path.ts`, see `docs/development.md`, Ship Class adapters) finds the program itself when the core cannot and starts it by its full path. The core was not stopped, restarted or reconfigured.

Proof on the real Mac, 2 Dec 2026, over ssh from a shell whose own PATH was also only the system's: the branch's build was installed with `bun run upgrade` (`fleetctl --version` answered `0.1.0 (f355676 2026-12-02)`), then

```
$ ~/.local/bin/fleetctl dispatch P2.SS1.SH1.T1 --class claude-code
dispatched P2.SS1.SH1.T1 as t17b (claude-code) in .../FleetCommand/.fleet/spacedock/cmd-P2.SS1.SH1.T1; space FleetCommand, tab P2.SS1.SH1.T1
```

`hc get t17b --json` showed `argv` `["/Users/<owner>/.local/bin/claude"]`, `state` `live` and status `working` on the Task's brief, and the worker's `PATH` held `~/.local/bin`, `~/.bun/bin` and `/opt/homebrew/bin`, so it finds fleetctl and bun. Antigravity and OpenCode take the same path in the code and in `test/program-path.test.ts`; only Claude Code was dispatched for real.

## ACP programs (task P20.SS1.SH1.T3)

Seven more Ship Classes run agent programs that speak ACP: `hermes`, `droid`, `kimi`, `devin`, `openclaw`, `agent-zero` and `cursor`. They are not proven on a real machine yet: none is installed on the PC, and the proofs wait for the owner to install and sign in to the ones he wants (P20.SS1.SH1.T4). What is proven is the entries against the fake ACP program, the refusal when a program is not installed, and doctor's rows. The commands each entry uses are in `docs/development.md`, "The seven ACP program entries".
