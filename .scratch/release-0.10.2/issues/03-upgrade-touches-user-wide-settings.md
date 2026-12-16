# A throwaway-home install still changes user-wide settings

Status: needs-triage
Type: task

Proving the release in a throwaway home (fresh `HOME`, `FLEET_HOME`, `HERDR_APP_HOME`, `HC_SESSION`) still reached two settings outside it:

- On the Mac, `fleetctl upgrade` re-registered the user's launchd job `com.fleetcommand.watcher` to the throwaway copy (launchd labels are per user, not per home). T94 put the real one back with `launchctl bootout` and `bootstrap`. `FLEETCTL_NO_AUTOSTART=1` avoids it.
- On Windows, `fleetctl upgrade --to` adds its folder to the real User PATH (`HKCU\\Environment`) with no switch to skip it; T94 saved and restored the value around the PC proof.

Either add a `FLEETCTL_NO_PATH_EDIT` switch (and document the switches a test install should set), or have an install under a non-default `FLEET_HOME` skip user-wide registrations.

Done when: an install into a throwaway home changes nothing outside it, with a test.
