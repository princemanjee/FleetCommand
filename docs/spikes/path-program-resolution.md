# Scout: path and program resolution layer (P9.SS1.SH1.T2)

Question: is the "path and program resolution layer" from the PC's firstmate backlog (fc-t33-paths-a1, 2026-11-19) already on `main`? The number is not a live ticket: FleetCommand ticket 33 in `.scratch/working-slice/issues/` is the Windows test-runner crash, so the backlog number was reused.

## Answer: built, with the remainder small

The layer exists on `main`, from commit `024dd28` ("Add the path and program resolution layer with table tests", 2026-11-19, the same day as the backlog item). Its header names it as plan task P2.SS2.SH1.T1.

What is built:

- `src/paths.ts`: `normalizePath` (Windows drive, Git Bash `/w/x`, `~` and quote handling), `toGitBashPath`, `toLongPath` (MAX_PATH `\\?\`), `joinPath`, `isAbsolutePath`, `isReservedWindowsName`, `whichAll` / `resolveProgram` (PATH and PATHEXT search, `.cmd` shims), `needsShell`, `quoteForCmd`, `programInvocation` (cmd.exe quoting for shims). Pure functions with platform, PATH and file probe injected, so Windows rules are testable on macOS and Linux.
- `test/paths.test.ts`: 32 tests.
- Portable paths, landed later (`fedbbe1`): `src/portable-path.ts` (`projectsRoot`, `toPortable`, `fromPortable`), `fleetctl fleet root` in `src/fleets.ts`, documented in `docs/development.md` ("Portable paths"). `test/portable-path.test.ts`: 4 tests.

Verified in this berth: `bun install` (the berth had no `node_modules`; `smol-toml` was missing, which broke the import), then `bun test test/paths.test.ts test/portable-path.test.ts`: 49 pass, 0 fail.

## What is not yet routed through the layer

About 10 modules use `programInvocation` / `resolveProgram` (`hq`, `dispatch`, `editor-find`, `herdr/transport`, `secret-run`, `local-proof`, `dev-gate5`, and others). Several still spawn bare names:

- `src/editor-find.ts:209` and `src/providers.ts:170`: `spawn("ssh", ...)`.
- `src/memory-remote.ts:342`: `spawn(program, ...)` with `sshProgram` defaulting to `"ssh"`.
- `src/alerts.ts:134`: `powershell` / `osascript` / `notify-send`.
- `src/route-access.ts:170`: `icacls`.
- `src/dev-gate3.ts:293`, `src/proc.ts:18`: `tasklist`, `ps`, `taskkill`.
- Many `spawnSync("git", ...)` calls.

These are real `.exe` or system binaries on each platform, so a bare name works without the shim layer. The layer matters only for `.cmd` / `.bat` shims (npm-installed CLIs such as the agent tools), and those already go through `resolveProgram` where they are launched.

## Recommendation

Close the backlog item as built. Do not build a new layer. If the owner wants the rest, the only worthwhile follow-up is a small change: send the `ssh` spawns (`editor-find`, `providers`, `memory-remote`) through `resolveProgram` so a shim-installed ssh on Windows also works. Everything else is low value.

Open question for the owner: the backlog item may have listed more than `paths.ts` covers. The item text is not in this repo, so a check against the PC's firstmate backlog is needed to confirm nothing else was in scope.
