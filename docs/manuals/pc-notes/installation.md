# Installation: Windows (PC) notes

Windows-only facts for the Installation manual. Checked on the owner's PC (Windows 11 Pro, PowerShell 7.7) on 2026-11-28.

## What the PC needs

| Program | Where it sits on the PC | Checked version |
| --- | --- | --- |
| Herdr window (`herdr-app.exe`) | `%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe` | 0.1.18 |
| herdr-core (`hc.exe`) | `%LOCALAPPDATA%\Programs\herdr-core\hc.exe` | 0.1.22 |
| Git for Windows | `C:\Program Files\Git\cmd\git.exe` | 2.53.0.windows.1 |
| PowerShell 7 (`pwsh`) | on `PATH` | 7.7.0 |
| Bun (only to build from source) | `%USERPROFILE%\.bun\bin\bun.exe` | 1.4.2 |
| OpenSSH client (to reach the Mac) | `C:\Windows\System32\OpenSSH\ssh.exe` | Windows built-in |

## The fleet root and the fleet home

- On the PC, the fleet root (the repos folder) is `W:\Code\Github`. FleetCommand checks it before `~/Documents/GitHub`, so nothing has to be set.
- The fleet home is `W:\Code\Github\FleetCommand\.fleet\home`. Git ignores it. The First Mate's folder is `W:\Code\Github\FleetCommand\.fleet\home\first-mate`.
- `$env:FLEET_ROOT` picks another fleet root, and `$env:FLEET_HOME` picks another fleet home. Use a throwaway `FLEET_HOME` for any trial run.
- An older fleet kept in `%LOCALAPPDATA%\FleetCommand` is moved with `fleetctl fleet move-home`. That command also copies `C:\fc-work` into `W:\Code\Github\FleetCommand\.fleet\fc-work`.

## Install from a release build

The Windows build is `fleetctl-windows-x64.exe`, or `fleetctl-windows-arm64.exe` on Windows on ARM. Keep the folders that come with it (`layouts\`, `mods\`, `themes\`, `assets\`) beside it. `install ui` reads the screens from the folder the program sits in.

```powershell
# in the folder that holds the build, renamed to fleetctl.exe
.\fleetctl.exe --version
.\fleetctl.exe install ui
```

![fleetctl install ui on the PC](../installation/img/pc-install-ui.png)

`install ui` copies the layouts, the `fleet-view` mod and the themes into the Herdr home, `%USERPROFILE%\.config\herdr-app`. `$env:HERDR_APP_HOME` or `--home <dir>` picks another. It then merges the mod's keys into `keys.json` and runs `herdr-app check` on the mod. On the PC the run also prints:

- `fleetctl: the screens run <path>\fleetctl.exe`: the program the screens call.
- REA lines. `REA program Ghidra: not installed (winget has no Ghidra package …)`: get Ghidra from https://ghidra-sre.org and put `ghidraRun` on `PATH`. On this PC, `REA program JADX: could not install, winget install --id Skylot.jadx … failed`. The rest of the install still completes.
- `omlx provider: omlx answers on macstudios-mac-studio`: the free oMLX provider on the Mac was found through herdr-core and set up.
- Two `WARN` lines from `herdr-app check`. They are normal: the check really runs `fleetctl`, and it leaves a few timers unsettled.

## Upgrade

Run the new build's own `upgrade`:

```powershell
.\new-build\fleetctl.exe upgrade
```

![fleetctl upgrade on the PC](../installation/img/pc-upgrade.png)

- The new program is placed over the `fleetctl` the installed screens run and over the `fleetctl` on `PATH`. `--to <path>` names one place instead. On the PC, the installed copy is `%USERPROFILE%\bin\fleetctl.exe`.
- Windows cannot overwrite a running program, so the old copy is first renamed to `fleetctl.exe.old`.
- If the folder is not on the user `PATH` yet, the upgrade adds it and says: `added <folder> to your Windows user path; new PowerShell windows will find fleetctl`. PowerShell windows that are already open do not see the change.
- If the installed copy is already this build, it says `is already this build`. The screens then report `up to date`, and `keys: no changes`.
- From a source checkout (`bun run fleetctl upgrade`), only the screens are upgraded, and they run that checkout. `bun run upgrade` builds the Windows release into `dist\` first and then runs its `upgrade`.

## The Starfleet insignia on Windows

`install ui` and `upgrade` rewrite the icon inside `herdr-app.exe` (window, taskbar, Alt-Tab), plus the Start-menu and desktop shortcuts to it. The original is kept in `<fleet home>\insignia\backups\`, and `fleetctl icon restore` puts it back. While Herdr is open, the swap waits for Herdr to close. `$env:FLEETCTL_NO_ICON = '1'` turns the step off. The screenshots above were taken with it off, in a throwaway Herdr home and fleet home.

## PowerShell notes

- Every `bun run …` and `fleetctl …` command in the manuals runs the same in PowerShell 7 and in Git Bash.
- PowerShell's environment syntax differs from zsh: `$env:FLEET_HOME = 'D:\scratch\fleet'`, not `FLEET_HOME=… fleetctl …`.
- The pre-commit hook for contributors is `git config core.hooksPath .githooks`, the same command as on the Mac.
