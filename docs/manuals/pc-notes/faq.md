# FAQ: Windows (PC) notes

**Where is my fleet on Windows?**
In `W:\Code\Github\FleetCommand\.fleet\home`, inside the repos folder and not in your profile. `$env:FLEET_HOME` overrides it.

**Why does `fleetctl` not run in a PowerShell window that was already open after `upgrade`?**
`upgrade` adds the program's folder to your user `PATH`, and only new PowerShell windows read that change. Open a new window.

**What is `fleetctl.exe.old`?**
It is the previous program. Windows cannot overwrite a program that is running, so `upgrade` renames it first. Delete it once nothing is using it.

**Why does the install say Ghidra or JADX is not installed?**
winget has no Ghidra package, and the JADX winget install failed on this PC. Install them by hand if you need REA. The rest of the install completes either way.

**Why does Codex on Windows run without its sandbox?**
Codex's Windows sandbox could not start any process on the PC ("CreateProcessAsUserW failed: 5"). It then asked a person to approve every command. The agent's isolated copy is its boundary instead.

**`ssh` to the Mac fails with exit code 255. What now?**
The `.local` name did not resolve. Use the SSH config host `macstudios-mac-studio`, which points at the Mac's LAN address (see `pc-notes/instructions.md`).

**Can I take a screenshot of FleetView without it covering my screen?**
Yes. Run `herdr-app shot <file>.png`. It saves the app's own frame, even while the window is covered or minimised.
