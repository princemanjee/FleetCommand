# The Linux by-hand install skips FleetView when the Herdr app is missing

Status: needs-triage
Type: task

On a fresh Linux machine `fleetctl-linux-<arch> upgrade --to ...` places `fleetctl`, prints `fleetctl install ui: no herdr-app program`, and exits 0 without FleetView. With the Herdr app installed first (`curl -fsSL https://releases.herdr.dev/app/install.sh | sh` plus its desktop libraries) the same step installs FleetView and `herdr-app check` passes (proved by T94 in an Ubuntu 26.04 arm64 container). The Installation Guide now says to install the Herdr app first (T94); the step itself still exits 0 with FleetView skipped.

Done when: `upgrade` says plainly that FleetView was skipped and how to add it (or fails), with a test.

Work: task P10.SS1.SH1.T98 (16 Dec 2026), waiting for review. `upgrade` (through `install ui`) now says FleetView was not installed, how to install the Herdr app and to run `fleetctl install ui`, and exits 1 (it already exited 1, not 0 as written above: checked in a fresh Ubuntu container); `install.sh` checks for the app before FleetView and stops with what to install. Tests: `test/upgrade.test.ts`, `test/install-ui.test.ts`, `test/installers.test.ts`.
