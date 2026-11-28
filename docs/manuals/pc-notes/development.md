# Development manual: Windows (PC) notes

- **Checkout:** `W:\Code\Github\FleetCommand`. Commanders work in `W:\Code\Github\FleetCommand\.fleet\spacedock\cmd-<task>`, each a git worktree on `fleet/cmd/<task>`.
- **Tools on the PC:** Bun 1.4.2 at `%USERPROFILE%\.bun\bin\bun.exe`, Git 2.53 for Windows, PowerShell 7.7. `bun run check` is the same command in PowerShell and Git Bash.
- **Line endings:** LF everywhere (`.gitattributes`). Do not let an editor turn them into CRLF.
- **Tests and `process.env`:** on Windows, assigning a new object to `process.env` cuts it off from the real environment. Later changes to `TEMP` or `TMP` then no longer reach `os.tmpdir()`. Change keys in place; never write `process.env = saved`.
- **Bun crash:** an intermittent Bun segmentation fault in long Windows runs. See `pc-notes/how-to.md`. `scripts/test-all.ts` splits the run and reruns a crashed group.
- **Throwaway homes:** every test and trial sets `FLEET_HOME`. A test that opens a window also sets `HERDR_APP_HOME` and uses a private core, and it waits for the owner to be idle (`holdForOwner`, which reads `GetLastInputInfo` on Windows). The test preload sets `FLEETCTL_NO_ICON=1`, so tests never rewrite the real `herdr-app.exe`.
- **Insignia test:** `bun test test/insignia.test.ts` uses a copy of a system program in place of `herdr-app.exe` and never touches the real one.
- **Paths in commits:** never commit `C:\Users\<name>\…` paths. Write `%USERPROFILE%`, `%LOCALAPPDATA%` or `~`. The pre-commit hook (`git config core.hooksPath .githooks`) rejects them.
