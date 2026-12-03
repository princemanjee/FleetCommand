// The Berth sandbox on Linux (task P2.SS1.SH1.T49; decision D27, ADR 0002 decision 3; design in
// .scratch/install-and-linux/10-g6-linux-berth-sandbox-report.md). Landlock, not bubblewrap:
// it needs no privileges, no user namespaces and no package. The harness starts through a
// launcher built into fleetctl, `fleetctl sandbox exec --write <dir>... --file <f>... -- <argv>`:
// it applies a Landlock write boundary to itself and then execvp's the harness, which inherits
// the boundary and can never lift it. Only writes are confined, as on macOS; reads, the
// network and starting programs stay allowed.
//
// landlock_restrict_self binds the calling thread only, so the launcher restricts and execs on
// the same (main) thread, and it is only ever a start wrapper: the long-running fleetctl is
// never restricted. Every failure before exec fails closed: the harness never starts unbounded.
// libc is reached through Bun FFI (`libc.so.6`, glibc; musl distributions are out of scope).
import { statSync } from "node:fs";
import { dlopen, FFIType, ptr, read } from "bun:ffi";

/** Landlock's file-system rights, as bits of `handled_access_fs`. */
export const LL = {
  WRITE_FILE: 1n << 1n,
  REMOVE_DIR: 1n << 4n,
  REMOVE_FILE: 1n << 5n,
  MAKE_CHAR: 1n << 6n,
  MAKE_DIR: 1n << 7n,
  MAKE_REG: 1n << 8n,
  MAKE_SOCK: 1n << 9n,
  MAKE_FIFO: 1n << 10n,
  MAKE_BLOCK: 1n << 11n,
  MAKE_SYM: 1n << 12n,
  /** ABI 2 (kernel 5.19): renames and links across folders. */
  REFER: 1n << 13n,
  /** ABI 3 (kernel 6.2). */
  TRUNCATE: 1n << 14n,
} as const;

/** The lowest Landlock ABI the sandbox runs on: ABI 1 refuses every rename across folders, and git needs those. */
export const MIN_ABI = 2;

/** Exit code of a launcher that refused to start the program (as a shell's "cannot execute"). */
export const REFUSED = 126;
/** Exit code when the program itself could not be started. */
export const NOT_STARTED = 127;

/** The write rights the boundary handles on a kernel with this ABI. Not `ioctl-dev`: terminals need ioctl. */
export function writeRights(abi: number): bigint {
  let w =
    LL.WRITE_FILE |
    LL.REMOVE_DIR |
    LL.REMOVE_FILE |
    LL.MAKE_CHAR |
    LL.MAKE_DIR |
    LL.MAKE_REG |
    LL.MAKE_SOCK |
    LL.MAKE_FIFO |
    LL.MAKE_BLOCK |
    LL.MAKE_SYM;
  if (abi >= 2) w |= LL.REFER;
  if (abi >= 3) w |= LL.TRUNCATE;
  return w;
}

/** The rights a rule on a single file may grant: only those that act on a file's content. */
export function fileRights(abi: number): bigint {
  return writeRights(abi) & (LL.WRITE_FILE | LL.TRUNCATE);
}

/** What the launcher needs from the kernel and libc; tests pass a stand-in. */
export interface LandlockSys {
  /** The kernel's Landlock ABI, or 0 (or less) when Landlock is not available. */
  abi(): number;
  /** A ruleset handling `handled`; its file descriptor, or a negative number. */
  createRuleset(handled: bigint): number;
  /** An O_PATH descriptor for `path`, or a negative number. */
  openPath(path: string): number;
  /** Allow `access` beneath `fd`; 0, or a negative number. */
  addRule(ruleset: number, access: bigint, fd: number): number;
  close(fd: number): void;
  /** prctl(PR_SET_NO_NEW_PRIVS); 0, or a negative number. */
  noNewPrivs(): number;
  /** landlock_restrict_self; 0, or a negative number. */
  restrictSelf(ruleset: number): number;
  /** execvp; returns only when the program could not be started. */
  execvp(argv: readonly string[]): number;
  /** The last error number. */
  errno(): number;
}

/** What kind of thing a path is, or null when it does not exist. */
export type PathKind = (path: string) => "dir" | "file" | null;

function defaultKind(path: string): "dir" | "file" | null {
  try {
    return statSync(path).isDirectory() ? "dir" : "file";
  } catch {
    return null;
  }
}

const SYS_CREATE_RULESET = 444n; // the same on x86_64 and arm64
const SYS_ADD_RULE = 445n;
const SYS_RESTRICT_SELF = 446n;
const CREATE_RULESET_VERSION = 1n;
const RULE_PATH_BENEATH = 1n;
const PR_SET_NO_NEW_PRIVS = 38;
const O_PATH = 0o10000000;
const O_CLOEXEC = 0o2000000;

let real: LandlockSys | undefined;

/** The real kernel, through libc. Throws where libc.so.6 cannot be loaded. */
export function realLandlockSys(): LandlockSys {
  if (real !== undefined) return real;
  const { i64, i32, ptr: P } = FFIType;
  const libc = dlopen("libc.so.6", {
    syscall: { args: [i64, i64, i64, i64, i64], returns: i64 },
    open: { args: [P, i32], returns: i32 },
    close: { args: [i32], returns: i32 },
    prctl: { args: [i32, i64, i64, i64, i64], returns: i32 },
    execvp: { args: [P, P], returns: i32 },
    __errno_location: { args: [], returns: P },
  }).symbols;
  const cstr = (s: string) => Buffer.from(`${s}\0`);
  const sys = (...a: bigint[]) =>
    Number(
      libc.syscall(a[0] ?? 0n, a[1] ?? 0n, a[2] ?? 0n, a[3] ?? 0n, a[4] ?? 0n),
    );
  real = {
    abi: () => sys(SYS_CREATE_RULESET, 0n, 0n, CREATE_RULESET_VERSION),
    createRuleset: (handled) => {
      // landlock_ruleset_attr: only handled_access_fs (8 bytes), which every ABI accepts.
      const attr = new BigUint64Array([handled]);
      return sys(SYS_CREATE_RULESET, BigInt(ptr(attr)), 8n, 0n);
    },
    openPath: (path) => libc.open(cstr(path), O_PATH | O_CLOEXEC),
    addRule: (ruleset, access, fd) => {
      // landlock_path_beneath_attr, packed: u64 allowed_access, s32 parent_fd.
      const rule = Buffer.alloc(12);
      rule.writeBigUInt64LE(access, 0);
      rule.writeInt32LE(fd, 8);
      return sys(
        SYS_ADD_RULE,
        BigInt(ruleset),
        RULE_PATH_BENEATH,
        BigInt(ptr(rule)),
        0n,
      );
    },
    close: (fd) => {
      libc.close(fd);
    },
    noNewPrivs: () => libc.prctl(PR_SET_NO_NEW_PRIVS, 1n, 0n, 0n, 0n),
    restrictSelf: (ruleset) => sys(SYS_RESTRICT_SELF, BigInt(ruleset), 0n),
    execvp: (argv) => {
      const bufs = argv.map(cstr);
      const list = new BigUint64Array([
        ...bufs.map((b) => BigInt(ptr(b))),
        0n,
      ]);
      return libc.execvp(bufs[0] as Buffer, ptr(list));
    },
    errno: () => {
      const at = libc.__errno_location();
      return at === null ? 0 : read.i32(at, 0);
    },
  };
  return real;
}

/** The kernel's Landlock ABI here; 0 when it has none or libc cannot be reached. */
export function landlockAbi(sys?: () => LandlockSys): number {
  try {
    const abi = (sys ?? realLandlockSys)().abi();
    return abi > 0 ? abi : 0;
  } catch {
    return 0;
  }
}

/** Why this Linux system cannot run the Berth sandbox; null when it can. */
export type LinuxReadiness = () => string | null;

/** The real check: a Landlock ABI of at least MIN_ABI. */
export function linuxReadiness(sys?: () => LandlockSys): string | null {
  const abi = landlockAbi(sys);
  if (abi >= MIN_ABI) return null;
  if (abi === 1)
    return "its Landlock is too old (ABI 1; kernel 5.19+ is needed so git can move files between folders)";
  return "Landlock is not available (kernel 5.19+ with the Landlock LSM enabled is needed)";
}

export interface LaunchRequest {
  folders: string[];
  files: string[];
  argv: string[];
}

export const SANDBOX_EXEC_USAGE =
  "Usage: fleetctl sandbox exec [--write <folder>]... [--file <file>]... -- <program> [args...]";

/** `--write <dir>... --file <f>... -- <argv>`; null when malformed. */
export function parseExecArgs(args: readonly string[]): LaunchRequest | null {
  const folders: string[] = [];
  const files: string[] = [];
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === "--") break;
    const v = args[i + 1];
    if ((a === "--write" || a === "--file") && v !== undefined && v !== "--") {
      (a === "--write" ? folders : files).push(v);
      i++;
    } else return null;
  }
  const argv = args.slice(i + 1);
  if (i >= args.length || argv.length === 0) return null;
  return { folders, files, argv };
}

/** The launcher's arguments for a boundary and a program (the reverse of parseExecArgs). */
export function execArgs(
  folders: readonly string[],
  files: readonly string[],
  argv: readonly string[],
): string[] {
  return [
    ...folders.flatMap((f) => ["--write", f]),
    ...files.flatMap((f) => ["--file", f]),
    "--",
    ...argv,
  ];
}

/** Folders every program needs to write to on Linux: the terminal and null devices live in /dev. */
export const ALWAYS_WRITABLE = ["/dev"];

/**
 * Restrict this thread to writing inside `folders` and `files`, then start `argv` in its place.
 * Returns only on failure, with REFUSED (no boundary could be made, so nothing started) or
 * NOT_STARTED (the boundary holds, the program could not be started). A rule path that does
 * not exist is skipped; any other failure refuses.
 */
export function runLandlocked(
  req: LaunchRequest,
  err: (line: string) => void,
  sys: LandlockSys = realLandlockSys(),
  kind: PathKind = defaultKind,
): number {
  const refuse = (what: string): number => {
    err(
      `fleetctl sandbox exec: ${what}; ${req.argv[0]} was not started (the Berth sandbox never runs a program unbounded)`,
    );
    return REFUSED;
  };
  const abi = sys.abi();
  if (abi < MIN_ABI)
    return refuse(
      abi === 1
        ? "this kernel's Landlock is too old (ABI 1; 5.19+ is needed)"
        : `Landlock is not available here (errno ${sys.errno()}; kernel 5.19+ with the Landlock LSM is needed)`,
    );
  const dirRights = writeRights(abi);
  const ruleset = sys.createRuleset(dirRights);
  if (ruleset < 0)
    return refuse(`the Landlock ruleset was not made (errno ${sys.errno()})`);
  try {
    const rules: [string, bigint][] = [
      ...[...ALWAYS_WRITABLE, ...req.folders].map(
        (p): [string, bigint] => [p, dirRights],
      ),
      ...req.files.map((p): [string, bigint] => [p, fileRights(abi)]),
    ];
    for (const [path, wanted] of rules) {
      const k = kind(path);
      if (k === null) continue; // an optional folder that is not there
      // A folder named as a file, or a file named as a folder, gets only what fits it.
      const access = k === "dir" ? wanted : wanted & fileRights(abi);
      const fd = sys.openPath(path);
      if (fd < 0) {
        if (kind(path) === null) continue; // removed in between
        return refuse(`${path} could not be opened (errno ${sys.errno()})`);
      }
      const added = sys.addRule(ruleset, access, fd);
      const errno = added < 0 ? sys.errno() : 0;
      sys.close(fd);
      if (added < 0)
        return refuse(`the rule for ${path} was not added (errno ${errno})`);
    }
    if (sys.noNewPrivs() < 0)
      return refuse(`no_new_privs was not set (errno ${sys.errno()})`);
    if (sys.restrictSelf(ruleset) < 0)
      return refuse(`the Landlock boundary was not applied (errno ${sys.errno()})`);
  } finally {
    sys.close(ruleset);
  }
  sys.execvp(req.argv);
  err(
    `fleetctl sandbox exec: ${req.argv[0]} could not be started (errno ${sys.errno()})`,
  );
  return NOT_STARTED;
}

/** `fleetctl sandbox exec ...`: the launcher. Only `sandboxedArgv` starts it. */
export function runSandboxExec(
  args: readonly string[],
  o: {
    err: (line: string) => void;
    platform?: string;
    sys?: LandlockSys;
    kind?: PathKind;
  },
): number {
  const req = parseExecArgs(args);
  if (req === null) {
    o.err(SANDBOX_EXEC_USAGE);
    return 2;
  }
  if ((o.platform ?? process.platform) !== "linux") {
    o.err(
      "fleetctl sandbox exec: the Landlock launcher is for Linux only; nothing was started",
    );
    return REFUSED;
  }
  let sys: LandlockSys;
  try {
    sys = o.sys ?? realLandlockSys();
  } catch (e) {
    o.err(
      `fleetctl sandbox exec: libc could not be loaded (${(e as Error).message}); ${req.argv[0]} was not started`,
    );
    return REFUSED;
  }
  return runLandlocked(req, o.err, sys, o.kind);
}

