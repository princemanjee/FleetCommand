# 04: `fleetctl sector add` for Mac and PC targets

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `fleetctl sector add user@host`, run from any machine already in the fleet, connects over SSH, detects the target's OS, runs the matching installer there, then joins it with Herdr's machine-add so it appears in `fleetctl sector ls`. It refuses with the fix when SSH is unreachable, and refuses a Linux target as not ready yet. Running it again on a joined machine repairs, never duplicates. Programs start from argument lists, never a shell string.

**Blocked by:** 01, 02

**Status:** ready-for-review

- [x] Mac and PC targets detected from stand-in OS output and the right installer chosen
- [x] Herdr's machine-add is called to join
- [x] Unreachable host refused with the fix
- [x] Linux target refused as not ready
- [x] Tests through the fleetctl command entry with a stand-in SSH/Herdr runner; no real machine touched
- [x] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests

## Result

Built on branch `fleet/cmd/P2.SS1.SH1.T22` (Mac mirror of P9.SS2.SH4.T4), on top of Issues 01 and 02.

- `src/sector-add.ts`: `fleetctl sector add <user@host> [--name <name>]`. `uname -s` (then `cmd /c ver`) tells Mac, PC or Linux; the Mac gets `install.sh` through `sh -s`, the PC `install.ps1` through an encoded PowerShell bootstrap, both on standard input and built into `fleetctl`; then herdr-core `machine.add`, or `machine.connect` when already joined.
- Refusals: `unreachable` (ssh exit 255) with the fix, `not_ready` for Linux, `unknown_os`, `install_failed`.
- Check: `bun test test/sector-add.test.ts` (stand-in SSH runner and fake core).
- Docs: installation, how-to and support manuals, `docs/development.md`, `CHANGELOG.md`.

Follow-up, not done here: `docs/verb-map.md` still lists the screen's `vm add` (with a password) as planned; the screen control stays hidden.
