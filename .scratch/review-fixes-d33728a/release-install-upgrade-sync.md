# Report: `fleetctl upgrade` and `fleetctl sync` on a release install

Ticket 15. This report proposes behaviour only. Neither command is changed by ticket 15; any change is a follow-up Task once the owner has read this.

## What a release install looks like

The download path of `scripts/new-machine.sh --download` and `scripts/new-machine.ps1 -Download` leaves:

- the unpacked release (the binary plus `layouts/`, `mods/`, `themes/`, `assets/`, `ui-history.json`) in `~/.local/share/fleetcommand/release` on a Mac and `%LOCALAPPDATA%\Programs\fleetctl-release` on Windows (kept out of the fleet home, `%LOCALAPPDATA%\FleetCommand`);
- the installed program at `~/.local/bin/fleetctl` or `%LOCALAPPDATA%\Programs\fleetctl\fleetctl.exe`, placed by the release's own `fleetctl upgrade --to <path>`;
- the FleetView mod in the Herdr home, whose `fleetctl.json` names the installed program;
- no FleetCommand clone, no Bun.

Running the script again with the same option is the upgrade today: it fetches the newest release, checks it against `SHA256SUMS`, replaces the unpacked folder and runs the new release's `fleetctl upgrade --to <path>`.

## `fleetctl upgrade` today, on a release install

Read from `src/upgrade.ts` and `src/install.ts` at the integration tip (not run on a release install, since no release exists yet):

- Run from the unpacked release folder (`<release>/fleetctl-... upgrade`): it works. The UI package is beside the running build, the release folder is not a git checkout so the stray-clone check passes, and the program is placed over the installed one (or at `--to`).
- Run as the installed program (`fleetctl upgrade` from `PATH`): it fails. `uiPackageRoot` looks beside the running program, and `~/.local/bin` or `Programs\fleetctl` holds no `layouts/` or `mods/`, so it stops with "no layout and mod package beside this build (run it from dist/ after `bun run release`, or pass --ui-dir <dir>)". With `--ui-dir <release folder>` it reinstalls the same build's UI and places nothing ("is the installed one, nothing to place"). Either way it cannot fetch a newer release: it only installs the build that runs it.
- The message points a release user at `bun run release`, which they cannot run.

## `fleetctl sync` today, on a release install

Read from `src/fleet-sync.ts`:

- It must run inside a FleetCommand checkout on `main` (`mainCheckoutOf`), fetches the other Sector's checkout over ssh, fast-forwards, pushes origin, and runs `bun run upgrade` on both machines. A release install has no checkout and no Bun, so it stops at once with "not inside a git repository".
- Mixed pairs fail too: a clone on one machine and a download on the other has no checkout on the second machine for steps 1, 5 and 6.
- What a release user actually needs from sync is the end state it reaches: both Sectors on the same `fleetctl` version, so `fleetctl fleet ls` does not mark the other as "version differs: not commanded".

## Proposed behaviour (for the owner to decide)

1. **`fleetctl upgrade` tells a release install what to do.** When the running program has no UI package beside it and is not a source run, say plainly that this is a release install and give the one command that upgrades it (the setup script with `--download` / `-Download`), instead of naming `bun run release`. No network access from `upgrade`; it stays "install the build that runs me". Smallest change, low risk.
2. **Optionally, a fetch step: `fleetctl upgrade --release [<tag>]`.** It would do what the installer's download path does (newest release via `gh release list`, `gh release download` of the one archive and `SHA256SUMS`, checksum, unpack into the release folder) and then start the new build's `fleetctl upgrade --to <installed path>`. This moves the download logic into the product, where it can be tested with stand-in runners like `scripts/publish-release.ts`, and the installers would call it. It needs `gh` and a signed-in GitHub account while the repository is private; once public, a plain HTTPS download would do. It touches the network, so it is a separate Task with its own tests.
3. **`fleetctl sync` on a release install brings versions level, not commits.** Outside a checkout, instead of "not inside a git repository": compare this machine's version with the other Sector's (`fleetctl fleet ls` already knows both), and when they differ run the release upgrade (option 2) on the older side, here and over ssh. Inside a checkout, today's behaviour stays. For a mixed pair, the checkout side syncs as today and the release side is upgraded to the release whose version matches, or the command says which machine to upgrade by hand. This depends on option 2.
4. **Version label.** A release build reports `0.1.0` with its commit and date; a clone build of a later commit reports the same `0.1.0` with a newer commit. `sameRelease` in `src/fleets.ts` compares only the number, so `fleet ls` treats those two as compatible although they may behave differently. Worth a look when versions start to move; no change proposed now.

The install locations chosen by the download path already fit the rest of the product: `~/.local/bin/fleetctl` is the first place a remote Mac Sector is searched for `fleetctl` (`FLEETCTL_INSTALL_PATHS` in `src/fleets.ts`), and on Windows `fleetctl upgrade` adds `%LOCALAPPDATA%\Programs\fleetctl` to the user path.

Recommendation: do option 1 now as a small follow-up, and decide on 2 and 3 together after v0.1.0 is published and a real download has been tried on a machine without Bun.
