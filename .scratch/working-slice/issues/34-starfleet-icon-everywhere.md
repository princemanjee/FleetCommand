# 34: The Starfleet insignia is the icon everywhere the install reaches

**What to build:** FleetCommand installs Herdr, herdr-core, fleetctl and FleetView as one product, and the owner wants the product's icon to be the Starfleet admiral insignia (`mods/fleet-view/icons/logo.svg`) everywhere, not only in FleetView's title bar. `fleetctl install ui` and `fleetctl upgrade` put the insignia on:
- the Herdr window and its taskbar button (Windows takes these from the icon inside `herdr-app.exe`, so swap that icon, keeping a backup of the original program file);
- the Start-menu and desktop shortcuts;
- `fleetctl.exe`;
- on the Mac, the Herdr app bundle's icon and its Dock icon.

A Herdr update puts its own icon back, so every `fleetctl upgrade` checks and swaps it again. If Herdr is open, the swap waits and tells the owner it shows after Herdr is reopened; it never closes his Herdr.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] After `fleetctl upgrade` and a Herdr restart, the PC's taskbar button, Alt-Tab and window icon show the insignia
- [ ] The Start-menu shortcut and `fleetctl.exe` show the insignia
- [ ] On the Mac, the Herdr app and its Dock icon show the insignia
- [x] The original program file is backed up once and can be put back with one command (`fleetctl icon restore`)
- [x] A second upgrade changes nothing when the icon is already in place
- [x] Nothing closes or restarts the owner's open Herdr

## Try it (the owner runs these)

1. Run `fleetctl upgrade`, close Herdr and open it again: the taskbar shows the insignia.
2. On the Mac, the same: the Dock shows the insignia.

## Result (agent, built on a stand-in program file; the owner tries it on the real install)

- Built and tested here, not seen on screen: the taskbar, Alt-Tab, window, Start-menu shortcut and Mac Dock boxes stay unticked until the owner runs the steps above.
- Proved on a copy of a system program (never the real `herdr-app.exe`): the icon is written, the original is backed up once, `fleetctl icon restore` puts it back, a second run changes nothing, an update that puts the old icon back is swapped again, and an open program is left alone while a helper waits and swaps after it closes.
- `bun run release` builds `fleetctl.exe` with the insignia as its icon (checked: the built file carries it and runs).
- The Mac part is built and unit-tested with stand-in tools; nothing ran on the Mac.
