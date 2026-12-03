# Report: G10, `tar` fails in the emulated x86_64 Ubuntu container

Plan Task P2.SS1.SH1.T37 (mirror of P9.SS2.SH4.T20). Gap G10 of Report 10 (`10-linux-parity-inventory-report.md`, branch `fleet/cmd/P2.SS1.SH1.T28`), first seen in Report 11 (branch `fleet/cmd/P2.SS1.SH1.T27`). Date: 2026-12-02. All work ran in throwaway `docker run --rm` containers on the Mac. The running Sector containers were not touched. No source change.

## Answer

**Reproduced, and the cause is found. It is an artefact of the Mac's emulation, not a FleetCommand or Herdr bug.** A real x86_64 Ubuntu machine is not affected.

- Ubuntu's `tar` (`1.35+dfsg-4ubuntu0.4`) carries the security fix for CVE-2025-45582. Its changelog says: "Backport openat2 support in order to jailify the extraction directory". Since that fix, `tar` creates every entry below the top level of the archive with the `openat2` system call.
- Docker Desktop runs the amd64 containers through **Rosetta** (`/run/rosetta/rosetta` is mapped in every process, and the CPU is `VirtualApple`). Rosetta does not implement `openat2`, so it returns `ENOSYS`, which `tar` prints as `Function not implemented`.
- Linux has had `openat2` since kernel 5.6, and native arm64 containers on this Mac have it too, so real hardware is not affected.

## Why Report 10 could not reproduce it

Report 10 packed and unpacked one file at the top level of the archive. `tar` does not use `openat2` for those, so the extraction worked. Herdr's archive puts everything under `herdr-app/`, and every entry inside a directory fails.

## Evidence

| Check | `fc-ubuntu-x64` image (Rosetta) | `linux-arch` image (Rosetta) | `linux-ubuntu` image (native arm64) |
| --- | --- | --- | --- |
| GNU tar | 1.35, with Ubuntu's `openat2` patch | 1.35, no `openat2` patch | 1.35, with Ubuntu's `openat2` patch |
| `openat2` called directly (syscall 437) | `ENOSYS` (38) | `ENOSYS` (38) | works, with `RESOLVE_BENEATH` too |
| `tar cf` / `tar xf` of `d/s/f` | **fails**: `d/s: Cannot mkdir: Function not implemented` | works | works |
| `tar cf` / `tar xf` of one top-level file | works | works | works |
| Herdr installer (`releases.herdr.dev/app/install.sh`) | **fails**, exit 2: `herdr-app/herdr-app: Cannot open: Function not implemented` | works (Report 11) | works (Report 11) |
| Herdr installer with `tar` mapped to `bsdtar` | works: "Herdr is installed", `~/.local/bin/herdr-app` present | not needed | not needed |

The failure does not depend on `HOME=/tmp/h`, `--no-same-owner`, `-m` or `--no-same-permissions`. `tar -tvzf` lists the archive and `tar -xOf` extracts to standard output without error. Only creating files and directories below the top level fails.

## What this means

- Any release archive with folders inside (Herdr app, Herdr core, a future Linux `fleetctl` archive) cannot be unpacked with `tar` in `fc-ubuntu-x64` while Docker Desktop uses Rosetta. The FleetCommand x86_64 binary itself is not affected.
- Nothing in FleetCommand needs to change for real Linux machines.

## Workarounds (any one is enough)

1. Unpack with `bsdtar` in that container: `apt-get install libarchive-tools`, then put a `tar` shim first on `PATH` (`exec bsdtar "$@"`). Checked above with Herdr's installer.
2. Unpack on an arm64 host and copy the files in (what Report 11 did).
3. Turn off "Use Rosetta for x86_64/amd64 emulation on Apple Silicon" in Docker Desktop, so QEMU is used instead. This changes every amd64 container on the Mac and was **not** tried here, because the setting belongs to the owner.

## Follow-ups (not done here)

- **Docs:** when branch `fleet/cmd/P2.SS1.SH1.T24` lands, add to the "Under emulation" section of `containers/linux/README.md`: "Rosetta has no `openat2`, and Ubuntu's patched `tar` uses it for any archive entry below the top level, so `tar -x` of such an archive fails in `fc-ubuntu-x64` with `Function not implemented`. Use `bsdtar` (`libarchive-tools`) there. Real x86_64 machines are not affected." The file is not on `main`, so this branch does not change it.
- **Optional:** add `libarchive-tools` and a `tar` shim to the Ubuntu x86_64 image, so installers work there without help. This is a small Task. Choose between it and the README note.
- G10 in Report 10 can be closed as "reproduced, cause found: Rosetta lacks `openat2`; not a product bug".

## Reproduce

These commands run on the Mac only, in a throwaway container:

```sh
docker run --rm --platform linux/amd64 --entrypoint bash fleetcommand/linux-ubuntu-x64 -c '
  cd /tmp && mkdir -p d/s && echo hi > d/s/f && tar cf d.tar d && mkdir c && tar xf d.tar -C c; echo "tar exit $?"
  perl -e "my \$h=pack(q(QQQ),0,0,0); my \$p=q(/etc/hostname); print syscall(437,-100,\$p,\$h,24), qq( \$!\n)"
  grep -m1 rosetta /proc/self/maps'
# expected: "Cannot mkdir: Function not implemented", "tar exit 2", "-1 Function not implemented", a /run/rosetta/rosetta line
```

Herdr's installer, as in Report 11:

```sh
docker run --rm --platform linux/amd64 --entrypoint bash fleetcommand/linux-ubuntu-x64 -c '
  export HOME=/tmp/h PATH=/tmp/h/.local/bin:$PATH; mkdir -p $HOME
  curl -fsSL https://releases.herdr.dev/app/install.sh | sh'
# expected: four "Cannot open: Function not implemented" lines, exit 2
```
