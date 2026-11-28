# Quick Start: Windows (PC) notes

The Windows steps for the Quick Start, in PowerShell 7. Pictures: `docs/manuals/installation/img/pc-install-ui.png` and `docs/manuals/user/img/pc-dashboard.png`.

1. **Put the repos in the fleet root.** On the PC that is `W:\Code\Github`. FleetCommand itself lives at `W:\Code\Github\FleetCommand`.
2. **Install Herdr.** The installer puts `herdr-app.exe` in `%LOCALAPPDATA%\Programs\herdr-app\` and `hc.exe` in `%LOCALAPPDATA%\Programs\herdr-core\`. Check both:
   ```powershell
   herdr-app --version
   hc --version
   ```
3. **Install FleetCommand's screens.** In the folder that holds `fleetctl.exe` and its `layouts`, `mods` and `themes` folders:
   ```powershell
   .\fleetctl.exe install ui
   ```
4. **Commission a repo:**
   ```powershell
   cd W:\Code\Github\<repo>
   fleetctl commission
   ```
5. **Start the First Mate:** `fleetctl hq`. It runs in `W:\Code\Github\FleetCommand\.fleet\home\first-mate`.
6. **Open the window:** `herdr-app`. Then use Ctrl+K for the palette.

To try things without touching the real fleet, first run `$env:FLEET_HOME = "$env:TEMP\fleet-try"` and `$env:HERDR_APP_HOME = "$env:TEMP\herdr-try"` in the same PowerShell window.
