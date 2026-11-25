# 36: The product shows as FleetCommand, not Herdr, from a single install

**What to build:** FleetCommand installs Herdr, herdr-core, fleetctl and FleetView as one product, and the owner wants it to show by the name FleetCommand everywhere the install reaches. Today the Start menu has only `Herdr.lnk` (it carries the insignia since ticket 34, but it is named Herdr), so searching Start for "FleetCommand" finds nothing. `fleetctl install ui` and `fleetctl upgrade`:
- on Windows, create a `FleetCommand` Start-menu shortcut with the insignia, and a `FleetCommand` desktop shortcut where a Herdr desktop shortcut exists today;
- remove the old Herdr shortcuts, so Start search finds only FleetCommand;
- on the Mac, make the app show as FleetCommand in Applications, Spotlight and the Dock;
- make the window title read FleetCommand.

`fleetctl icon restore` undoes all of it: the Herdr shortcuts, name and title come back. A Herdr update that puts its own shortcut or name back is put right again by the next `fleetctl upgrade`, and a second upgrade changes nothing. If Herdr is open, nothing closes or restarts it; what needs a reopen waits and says so.

**Blocked by:** None (builds on ticket 34's icon work in `src/insignia.ts`)

**Status:** ready-for-agent

- [ ] Searching Start for "FleetCommand" finds the FleetCommand shortcut with the insignia, and finds no Herdr shortcut
- [ ] The desktop shortcut (where one existed) is named FleetCommand
- [ ] On the Mac, Applications, Spotlight and the Dock show FleetCommand
- [ ] The window title reads FleetCommand
- [ ] `fleetctl icon restore` puts the Herdr names back
- [ ] A second upgrade changes nothing
- [ ] Nothing closes or restarts the owner's open Herdr

## Try it (the owner runs these)

1. Run `fleetctl upgrade`, then search Start for "FleetCommand": one result, with the insignia.
2. Close Herdr and open it again from that shortcut: the window title reads FleetCommand.
3. On the Mac, the same in Spotlight and the Dock.

## Result (agent, built on stand-in shortcuts and a stand-in app bundle in a scratch home; the owner tries it on the real install)

- Built and tested here, not seen on screen: the Start search, desktop shortcut, window title and Mac Spotlight/Dock boxes stay unticked until the owner runs the steps above.
- Windows: `fleetctl install ui` and `fleetctl upgrade` replace each Herdr shortcut to `herdr-app` (Start menu, desktop, machine-wide Start menu) with a `FleetCommand.lnk` beside it, same target and arguments, insignia icon; the Herdr shortcut is kept byte for byte and removed. A desktop shortcut is made only where a Herdr one existed; a Start-menu one is made if none existed. A `FleetCommand.lnk` that is not ours is never replaced. A Herdr update that puts `Herdr.lnk` back is removed again by the next run; a second run changes nothing. Shortcuts are changed even while Herdr is open (nothing is closed). A machine-wide Start-menu shortcut that needs administrator rights is reported and left.
- Window title: install and upgrade write `FleetCommand` to `<fleet home>/insignia/title.txt`; FleetView (`mods/fleet-view/windowtitle.js`) reads it when Herdr starts and calls `setWindowTitle`. It shows after Herdr is reopened (and the updated FleetView mod is in place); install and upgrade say so.
- Mac: the app bundle's `CFBundleName` and `CFBundleDisplayName` are set to FleetCommand (vendor values kept), the bundle is re-signed ad hoc; an open app is left alone and a helper waits. Not renamed on disk: the folder is still `Herdr.app`, so Finder may keep showing that file name; if Spotlight still finds "Herdr", the bundle folder rename is the next step. Nothing ran on the Mac.
- `fleetctl icon restore` puts the Herdr shortcuts back, removes the FleetCommand ones and the title file, and puts the Mac names back.
- Checked: `test/branding.test.ts` (stand-in shortcuts through the real Windows shortcut object, a stand-in plist tool), `test/insignia.test.ts`.
