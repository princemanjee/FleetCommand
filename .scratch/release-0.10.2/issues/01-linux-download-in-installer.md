# The one-line installer downloads the Linux release

Status: needs-triage
Type: task

The release now carries `fleetctl-linux-x64.tar.gz` and `fleetctl-linux-arm64.tar.gz` (decision D27), but `scripts/install.sh --download` stops on Linux and always clones and builds with Bun. Teach it to pick the archive from `uname -m` (`linuxTargetFor` in `scripts/release-targets.ts` already maps it), check it against `SHA256SUMS` and run its `upgrade --to ~/.local/bin/fleetctl`, as the Mac path does. The by-hand steps in the Installation Guide's Linux section were proved in fresh Ubuntu 26.04 containers (arm64 and x64) by T94.

Done when: `sh install.sh --download` installs the published Linux release in a fresh container with no Bun, and `bun test test/installers.test.ts` covers it.

Work: task P10.SS1.SH1.T98 (16 Dec 2026), waiting for review. `install.sh` picks the Linux archive from `uname -m`, checks it with `sha256sum` and runs its `upgrade --to`; `bun test test/installers.test.ts` covers it, with a real run from a release folder (`FLEET_INSTALL_RELEASE_URL`). Proved in fresh Ubuntu containers on the Mac without Bun; see `proof.md` in this folder.
