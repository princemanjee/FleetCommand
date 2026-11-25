# 32: Test and scratch repos never stay registered

**What to build:** The checks and tests never leave scratch repos registered in the real fleet. Today the Mac's fleet lists dozens of repos under its temp folders, all missing, and FleetView on the PC shows "spacedock list failed on macstudios-mac-studio" in its sidebar. Find what registers them, make it use a throwaway fleet home or remove its registration when done, and make FleetView's sidebar show a missing repo as missing instead of failing the whole machine's list.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Running the dev gates and the test suite leaves no new repo registered in the real fleet
- [ ] A registered repo whose folder is gone does not make a machine's list fail in FleetView
- [ ] A test covers each of the two

## Try it (the owner runs these)

1. Run `fleetctl spacedock ls`, then `fleetctl dev gate 1`, then `fleetctl spacedock ls` again: the list is the same.
2. Open FleetView: the sidebar shows no "spacedock list failed" warning for the Mac.

- 2026-11-25 (supervisor): first part merged. Commissioning a repo under the system temp folder no longer registers it in the real fleet, and one unreadable path no longer fails `spacedock ls`. The FleetView warning has another cause: the PC refuses to command the Mac's fleet because their fleetctl copies differ ("fleet macstudios-mac-studio runs fleetctl 0.1.0, this is 0.1.0 (source checkout): refusing to command it"); the Mac's copy is behind main. Still open: clear the Mac's existing stale registrations, and bring the Mac's copy up to date.
