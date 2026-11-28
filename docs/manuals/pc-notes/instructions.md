# Instructions: Windows (PC) notes

## SSH from the PC to the Mac

The PC reaches the Mac Studio with Windows' own OpenSSH client (`C:\Windows\System32\OpenSSH\ssh.exe`). The host block sits in `%USERPROFILE%\.ssh\config`:

```
Host macstudios-mac-studio
  HostName 10.0.0.214
  User macstudio
  HostKeyAlias MacStudios-Mac-Studio.local
  BatchMode yes
```

- The `Host` name matches the machine name herdr-core gives the Mac (`hc machine ls` shows `macstudios-mac-studio`).
- `HostName` is the Mac's LAN address. The `.local` name often fails to resolve from Windows.
- `HostKeyAlias` lets the address and the `.local` name share one `known_hosts` entry.
- `BatchMode yes`: ssh never asks for a password. The tunnel and `hc exec --on` need key login, so the PC's public key must be in the Mac's `~/.ssh/authorized_keys`. The block names no `IdentityFile`, so OpenSSH's default keys (`%USERPROFILE%\.ssh\id_ed25519` and the rest) are tried.

Check it from PowerShell:

```powershell
ssh macstudios-mac-studio "echo ok"
hc machine ls
```

To run a command on the Mac with the Mac's tools on its `PATH`:

```powershell
ssh macstudios-mac-studio 'export PATH=$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH; cd ~/Documents/GitHub/FleetCommand && fleetctl --version'
```

Use single quotes in PowerShell, so that `$HOME` and `$PATH` reach the Mac's shell unexpanded.

## Everyday PowerShell commands

| Task | PowerShell |
| --- | --- |
| Try something on a throwaway fleet | `$env:FLEET_HOME = "$env:TEMP\fleet-try"` |
| Try the screens in a throwaway Herdr home | `$env:HERDR_APP_HOME = "$env:TEMP\herdr-try"` |
| Turn the insignia step off | `$env:FLEETCTL_NO_ICON = '1'` |
| Put a secret in without it showing on the command line | `Get-Content .\value.txt -Raw \| fleetctl secret set <name> -`, then delete the file |
| Open a FleetView screen from a script | `herdr-app do fleet-view.dashboard` or `herdr-app do fleet-view.decisions` |
| Save the window as a picture | `herdr-app shot "$env:TEMP\shot.png"` |
| See what the window shows | `herdr-app status` and `herdr-app ls` |

Environment variables set this way last only for that PowerShell window.
