# Technical manual: Windows (PC) notes

## Paths on the PC

| What | Windows path |
| --- | --- |
| Fleet root | `W:\Code\Github` |
| Fleet home | `W:\Code\Github\FleetCommand\.fleet\home` |
| First Mate folder | `W:\Code\Github\FleetCommand\.fleet\home\first-mate` |
| Commanders' isolated copies | `W:\Code\Github\FleetCommand\.fleet\spacedock\cmd-<task>` |
| Old fleet home (before task P8.SS1.SH1.T43) | `%LOCALAPPDATA%\FleetCommand` |
| Old work folder | `C:\fc-work` (copied by `fleetctl fleet move-home` to `…\FleetCommand\.fleet\fc-work`) |
| Herdr home | `%USERPROFILE%\.config\herdr-app` (`$env:HERDR_APP_HOME` overrides) |
| Herdr window program | `%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe` (also looked for at `~\.local\bin\herdr-app.exe`; `$env:HERDR_APP_PATH` overrides) |
| herdr-core | `%LOCALAPPDATA%\Programs\herdr-core\hc.exe` |
| Installed `fleetctl` | where the upgrade placed it; on the PC, `%USERPROFILE%\bin\fleetctl.exe` |
| Insignia backups | `<fleet home>\insignia\backups\` |
| askpass helper for `fleetctl git`/`run` | `<fleet home>\tmp\` |

## The secret store

On Windows, secret values are kept in Windows Credential Manager. One value can be at most 2560 bytes, which is Credential Manager's blob limit. `<fleet home>\secrets.json` records only each secret's name, kind, owner and sharing, never the value. `fleetctl secret set <name> -` reads the value from standard input, so the value never appears on a command line.

## Processes

- Programs are started from argument lists, never through a shell string. Helper windows are started hidden (`windowsHide`), so no console window flashes up.
- `fleetctl upgrade` renames a running `fleetctl.exe` to `fleetctl.exe.old` before it copies the new one over it. If that `.old` file is still in use, the old copy gets a dated name (`.old-<time>`) instead.
- The user `PATH` is changed only by `upgrade`, and only when the installed folder is missing from it.
- Owner-idle detection, used before a step opens a window or takes a screenshot, reads `GetLastInputInfo`.

## Codex on Windows

- On Windows the local route passes `-c windows.sandbox="unelevated"` to Codex. Without it, Codex stops at its sandbox set-up menu, whose first choice needs Administrator rights.
- Codex 0.172's unelevated sandbox still could not start any process on the PC ("CreateProcessAsUserW failed: 5"). It then asked a person to approve every command, including `fleetctl report`. So on Windows the Codex local route also passes `--dangerously-bypass-approvals-and-sandbox`. The isolated copy, not Codex's sandbox, is the boundary.
- Codex 0.172 on Windows showed a long first brief as "[Pasted Content N chars]" and left it unsent. When a first message starts no turn, the adapter sends one more Enter.
- herdr-core holds a send until a person's draft is sent or cleared (at most 60 s after their last key), or for about 3 s of quiet. Claude Code dispatches on the PC failed when the client gave up after 10 s (task P10.SS1.SH1.T140). A send now waits 60 s plus 30 s, and a first message that still times out is checked for a late turn before one resend.
- The route also passes `features.shell_snapshot=false`, so Codex does not write its environment into `shell_snapshots/`.

## Reaching the Mac from the PC

See `pc-notes/instructions.md` for the SSH settings. herdr-core's destination for the Mac is `macstudio@MacStudios-Mac-Studio.local`. That `.local` name often fails to resolve from Windows (ssh exits with code 255). So for its tunnel, the local route uses the machine's own name when the PC's SSH config names a host for it.
