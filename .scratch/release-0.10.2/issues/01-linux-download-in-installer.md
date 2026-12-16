# The one-line installer downloads the Linux release

Status: needs-triage
Type: task

The release now carries `fleetctl-linux-x64.tar.gz` and `fleetctl-linux-arm64.tar.gz` (decision D27), but `scripts/install.sh --download` stops on Linux and always clones and builds with Bun. Teach it to pick the archive from `uname -m` (`linuxTargetFor` in `scripts/release-targets.ts` already maps it), check it against `SHA256SUMS` and run its `upgrade --to ~/.local/bin/fleetctl`, as the Mac path does. The by-hand steps in the Installation Guide's Linux section were proved in fresh Ubuntu 26.04 containers (arm64 and x64) by T94.

Done when: `sh install.sh --download` installs the published Linux release in a fresh container with no Bun, and `bun test test/installers.test.ts` covers it.
