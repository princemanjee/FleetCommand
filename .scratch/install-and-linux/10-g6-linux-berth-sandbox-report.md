# G6: a Berth sandbox on Linux (design)

Scout report for task P2.SS1.SH1.T46 (mirror of P9.SS2.SH4.T25). Gap G6 of `10-linux-parity-inventory-report.md`: `sandboxUnavailable()` in `src/berth-sandbox.ts` says `linux has no Berth sandbox`, so `fleetctl sandbox on` is refused on Linux. No code shipped; this is the design and the evidence for it.

## Answer

Use **Landlock**, not bubblewrap. Start the harness through a small launcher **built into `fleetctl`** (Bun FFI, no extra package). The launcher applies a Landlock write boundary to itself and then `execvp`s the harness. That is the Linux version of `sandbox-exec -p <profile>`. Use the boundary `berthBoundary()` already computes. Reads, the network and starting programs stay allowed, and only writes are confined, which is what the macOS profile does.

D25 still holds: the setting stays off by default. Where Landlock is missing, `fleetctl sandbox on` is refused and a dispatch with it on is refused, as on an unready PC. The choice should be recorded as decision D27 and in ADR 0002 decision 3.

## Evidence (the six Linux containers, kernel 7.0.14-linuxkit, 2026-12-03)

| Check | ubuntu | debian | fedora | rocky | arch (amd64 emu) | ubuntu-x64 (emu) |
| --- | --- | --- | --- | --- | --- | --- |
| `bwrap` installed | no | no | no | no | no | no |
| `unshare -Ur true` (unprivileged user namespace) | fails: EPERM | fails | fails | fails | fails | fails |
| `setpriv` Landlock (util-linux) | 2.41.3 yes | 2.41.5 yes | 2.42.4 yes | 2.40.2 yes | 2.42.4 yes | 2.41.3 yes |
| Landlock syscalls | ABI 8 | works | works | works | ENOSYS | ENOSYS |
| `setpriv` boundary probe | pass | pass | pass | pass | refused, exit 127 | refused, exit 127 |
| FFI launcher prototype | pass | pass | pass | pass | refused, exit 126 | not run |

A probe passes when all of these hold inside the boundary:
- writing inside the allowed folder works;
- writing to a sibling folder and to `$HOME` is denied (`Permission denied`);
- a rename across directories and a `git add` plus `git commit` inside the allowed folder work;
- reads, `/dev/null` and `bun --version` work.

The FFI prototype also passes when built with `bun build --compile` (tested on Ubuntu). On the emulated amd64 containers the Landlock syscalls are not implemented by the emulator, and both routes **fail closed**: the program never starts.

## Why not bubblewrap

- It needs unprivileged user namespaces. Docker's default seccomp profile blocks them, so they fail in all six containers. That also covers any Sector that is itself a container. Ubuntu 23.10+ restricts them further through AppArmor (`kernel.apparmor_restrict_unprivileged_userns`) unless a profile allows `bwrap`.
- It is not installed by default on any of the six distributions, so it would be one more install step.
- It rebuilds the file system view in a mount namespace. That is more than we need: macOS only denies writes, on the real paths.

Landlock needs no privileges, no namespaces and no package. It restricts the calling process in place, its children inherit the restriction, and the restriction cannot be lifted.

## Why a built-in launcher, not `setpriv`

`setpriv --landlock-access/--landlock-rule` would be zero code, but it has three problems:
1. It needs util-linux 2.40 or later. Ubuntu 24.04 LTS (2.39.3) and Debian 12 (2.38.1) do not have it.
2. It fails on a rule path that does not exist. The boundary names optional folders (`~/.codex`, `~/.cache/opencode`, …).
3. It cannot drop rights an older kernel does not know.

The FFI launcher skips missing paths, asks the kernel for its Landlock ABI and handles only the rights that ABI knows. The prototype is about 40 lines (appendix).

## Design for the build task

1. **`src/berth-sandbox-linux.ts`** (new):
   - `landlockAbi()`: `syscall(444, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION)`. Returns 0 when Landlock is not available.
   - `runLandlocked(folders, files, argv)`: create a ruleset that handles the write rights:
     - `write-file`, `remove-dir`, `remove-file`, `make-*`;
     - `refer` when the ABI is 2 or more;
     - `truncate` when the ABI is 3 or more.

     Add one `path-beneath` rule per folder or file that exists, plus `/dev`. Then call `prctl(PR_SET_NO_NEW_PRIVS)`, `landlock_restrict_self` and `execvp`. Do not handle `ioctl-dev`, because terminals need `ioctl`. Syscall numbers 444, 445 and 446 are the same on x86_64 and arm64. Load libc as `libc.so.6` (glibc; Alpine is out of scope).
2. **A hidden subcommand** that runs the launcher, for example `fleetctl sandbox exec --write <dir>… --file <f>… -- <argv>`. It must only be used as a start wrapper. `landlock_restrict_self` binds the **calling thread** only, so restrict and then `execvp` on the same thread. Never restrict the long-running `fleetctl` process.
3. **`sandboxUnavailable("linux")`**: return null when `landlockAbi() >= 2`. ABI 1 refuses every rename across directories, and git needs those (loose objects move into `objects/xx/`). Otherwise say why: "Landlock is not available (kernel 5.19+ with the Landlock LSM enabled is needed)". Inject the probe the way `WindowsReadiness` is injected, so tests can pass a stand-in.
4. **`sandboxedArgv(…, "linux")`**: return `[<fleetctl>, "sandbox", "exec", ...flags, "--", ...argv]`. For `<fleetctl>`, use the compiled binary's `process.execPath`; from a source checkout use `bun <repo>/src/cli.ts`.
5. **`berthBoundary()` on Linux**: add `/tmp`, `/var/tmp`, `/dev/shm` and `$XDG_RUNTIME_DIR` in place of macOS's `/private/tmp` and `/private/var/folders`. The macOS-only entries can stay, because missing paths are skipped.
6. **`sandboxedClassArgs("codex")`**: on macOS Codex's own sandbox is turned off because Seatbelt cannot nest. Landlock domains **can** stack, so on Linux Codex's own sandbox could stay on. The build task should check which sandbox the pinned Codex uses on Linux. If it needs user namespaces, it fails on these containers whatever we choose.
7. **`fleetctl sandbox setup`** stays Windows-only. Linux needs no setup.

## Risks the build must test with real harnesses

- **Single files.** The macOS profile allows the file and anything whose name starts with it (`~/.claude.json`, plus its `.lock` and backup files beside it). Landlock cannot match name prefixes. A file rule allows writing and truncating that file only, not creating or renaming files next to it in `$HOME`. If Claude Code saves `~/.claude.json` by writing a temp file and renaming it, the save fails inside the sandbox. The sandbox still holds; only the harness fails. Check this on a container. If it fails, the fixes to consider are: allow the harness's state through `CLAUDE_CONFIG_DIR` (this changes where the config lives, so test sign-in), or accept a documented limitation.
- **Kernel floor.** Landlock arrived in 5.13, `refer` in 5.19 and `truncate` in 6.2. Distributions that enable the Landlock LSM by default include Ubuntu, Fedora, Arch, Debian 12+ and RHEL/Rocky 9+. An older or custom kernel is refused, never run unbounded.
- **Emulated amd64 containers.** These refuse the sandbox, as the table shows. `smoke:linux` should expect "refused" there and "pass" on the four native containers.
- **Network and reads** stay open, as on macOS. A read or network boundary is a separate question (Landlock ABI 4+ can restrict TCP ports).

## Docs a build touches

- `docs/adr/0002-ship-class-approvals-and-the-berth-boundary.md` decision 3.
- `docs/decisions.md`: a new D27.
- `docs/development.md` (the sandbox paragraph).
- The `runSandboxCommand` messages and `fleetctl sandbox setup`'s "on macOS needs no setup" line, which should also name Linux.
- `10-linux-parity-inventory-report.md` G6, to point here.

## Reproduce

On the Mac, with the containers running (`bun run linux:containers`):

```sh
ssh -p 2221 fleet@127.0.0.1 'unshare -Ur true'            # bubblewrap's prerequisite: Operation not permitted
ssh -p 2221 fleet@127.0.0.1 'd=$(mktemp -d); W=write-file,make-reg,remove-file,refer,truncate;
  setpriv --landlock-access fs:$W --landlock-rule path-beneath:$W:$d --landlock-rule path-beneath:$W:/dev \
  -- sh -c "echo x > $d/ok && echo inside-ok; echo x > ~/nope || echo home-denied"'
ssh -p 2225 fleet@127.0.0.1 'setpriv --landlock-access fs:write-file -- true'   # emulated: Function not implemented
```

## Appendix: the FFI launcher prototype (tested, not production code)

```ts
// bun ll.ts <allowed-dir>... -- <argv...>
import { dlopen, FFIType, ptr, read } from "bun:ffi";
const { i64, i32, ptr: P } = FFIType;
const libc = dlopen("libc.so.6", {
  syscall: { args: [i64, i64, i64, i64, i64], returns: i64 },
  open: { args: [P, i32], returns: i32 },
  prctl: { args: [i32, i64, i64, i64, i64], returns: i32 },
  execvp: { args: [P, P], returns: i32 },
  __errno_location: { args: [], returns: P },
}).symbols;
const errno = () => read.i32(libc.__errno_location()!, 0);
const cstr = (s: string) => Buffer.from(`${s}\0`);
const sep = process.argv.indexOf("--");
const allow = process.argv.slice(2, sep), cmd = process.argv.slice(sep + 1);
const abi = Number(libc.syscall(444n, 0n, 0n, 1n, 0n)); // LANDLOCK_CREATE_RULESET_VERSION
if (abi < 1) { console.error(`landlock unavailable (errno ${errno()})`); process.exit(126); }
let W = (1n << 1n) | (1n << 4n) | (1n << 5n);              // write-file, remove-dir, remove-file
for (let b = 6n; b <= 12n; b++) W |= 1n << b;               // make-*
if (abi >= 2) W |= 1n << 13n;                               // refer
if (abi >= 3) W |= 1n << 14n;                               // truncate
const attr = new BigUint64Array([W, 0n, 0n]);
const size = abi >= 6 ? 24 : abi >= 4 ? 16 : 8;
const rs = Number(libc.syscall(444n, BigInt(ptr(attr)), BigInt(size), 0n, 0n));
if (rs < 0) process.exit(126);
for (const dir of [...allow, "/dev"]) {
  const fd = libc.open(cstr(dir), 0o10000000 | 0o2000000); // O_PATH | O_CLOEXEC
  if (fd < 0) continue;                                     // a missing path is skipped
  const rule = Buffer.alloc(12); rule.writeBigUInt64LE(W, 0); rule.writeInt32LE(fd, 8);
  libc.syscall(445n, BigInt(rs), 1n, BigInt(ptr(rule)), 0n); // LANDLOCK_RULE_PATH_BENEATH
}
if (libc.prctl(38, 1n, 0n, 0n, 0n) !== 0) process.exit(126); // PR_SET_NO_NEW_PRIVS
if (Number(libc.syscall(446n, BigInt(rs), 0n, 0n, 0n)) !== 0) process.exit(126);
const bufs = cmd.map(cstr);
libc.execvp(bufs[0]!, ptr(new BigUint64Array([...bufs.map((b) => BigInt(ptr(b))), 0n])));
process.exit(127);
```

A production version must also do these things:
- check every `add_rule` result and fail closed;
- close the rule file descriptors;
- report errors in the fleet's own words;
- have unit tests that inject the libc layer.
