# How-To: Windows (PC) notes

## Run the check on the PC

```powershell
cd W:\Code\Github\FleetCommand
bun install
bun run check
```

The same commands work in Git Bash. On this PC Bun 1.4.2 sometimes crashes with "panic(main thread): Segmentation fault at address 0xFFFFFFFFFFFFFFFF" part way through a long test run. `bun run test` splits the files into four groups and reruns a group that crashes, so a crash does not show up as a failure. If one group still dies, run it again.

## Check both machines from the PC

```powershell
bun run verify:sectors
```

This runs the check here and on the Mac through herdr-core (`hc exec --on`), then prints one `windows: pass|fail` line and one `macos: pass|fail` line. Name the Mac with `--machine macstudios-mac-studio --remote-path ~/Documents/GitHub/FleetCommand`, or copy `verify-sectors.example.json` to `.verify-sectors.json`.

## Run the Linux smoke test from Windows

`bun run smoke:linux` needs WSL with a distribution that has git, sh and node. If WSL is missing, it prints `linux smoke: SKIPPED (<reason>)`.

## Build the Windows release

```powershell
bun run release
bun run release:verify
```

This writes `dist\fleetctl-windows-x64.exe`, which carries the insignia as its icon, along with the macOS and Linux builds and the UI package beside them.

## Move an old fleet into the repos folder

```powershell
fleetctl fleet move-home --dry-run
fleetctl fleet move-home
fleetctl fleet leftovers
```

This copies `%LOCALAPPDATA%\FleetCommand` and `C:\fc-work` into `W:\Code\Github\FleetCommand\.fleet\`. It deletes nothing. Afterwards, close the First Mate's terminal and run `fleetctl hq` again.

## Put the original Herdr icon back

```powershell
fleetctl icon restore
```
