// The process tree: the parent of every process and whether a process descends from a root.
// The phase 3 gate's PowerShell watch (dev/dev-gate3.ts) counts only processes under its own
// run with these, and the test preload (test/preload.ts) finds the processes a test file
// left behind with them. Nothing here starts a shell: Linux reads /proc (some images, such as
// Fedora's and Rocky's, have no `ps`), the Mac starts `ps` directly, and Windows reads the
// kernel32 process snapshot so no PowerShell is ever launched.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { processStarted } from "./check-procs.ts";

/**
 * Parent of every process, read with no process started; `undefined` where the system
 * cannot tell (the watch then counts every new PowerShell, as before). `names`, when given,
 * gets each process's program name.
 */
export function sampleParents(
  names?: Map<number, string>,
): Map<number, number> | undefined {
  if (process.platform === "win32") return sampleParentsWindows(names);
  if (process.platform === "linux") {
    const fromProc = sampleParentsProc("/proc", names);
    if (fromProc !== undefined) return fromProc;
  }
  const r = spawnSync("ps", ["-eo", "pid=,ppid=,comm="], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  if (r.error !== undefined || r.status !== 0) return undefined;
  const parents = new Map<number, number>();
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const [a, b, ...name] = line.trim().split(/\s+/);
    if (a === undefined || b === undefined) continue;
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) continue;
    parents.set(Number(a), Number(b));
    names?.set(Number(a), name.join(" ").split("/").at(-1) ?? "");
  }
  return parents.size > 0 ? parents : undefined;
}

/**
 * Linux: the parent of each process from `/proc/<pid>/stat`, with no program started. The
 * parent is the second field after the command name, which is in parentheses and may itself
 * hold spaces or parentheses, so the fields are read after its last `)`.
 */
export function sampleParentsProc(
  procDir = "/proc",
  names?: Map<number, string>,
): Map<number, number> | undefined {
  let entries: string[];
  try {
    entries = readdirSync(procDir);
  } catch {
    return undefined;
  }
  const parents = new Map<number, number>();
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    let stat: string;
    try {
      stat = readFileSync(`${procDir}/${name}/stat`, "utf8");
    } catch {
      continue; // the process ended while the folder was read
    }
    const ppid = stat
      .slice(stat.lastIndexOf(")") + 1)
      .trim()
      .split(/\s+/)[1];
    if (ppid === undefined || !/^\d+$/.test(ppid)) continue;
    parents.set(Number(name), Number(ppid));
    names?.set(
      Number(name),
      stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")),
    );
  }
  return parents.size > 0 ? parents : undefined;
}

/** Linux: the command line of each of `pids` from `/proc/<pid>/cmdline`, its words joined by spaces. */
export function commandLinesProc(
  pids: number[],
  procDir = "/proc",
): Map<number, string> {
  const out = new Map<number, string>();
  for (const pid of pids) {
    try {
      const words = readFileSync(`${procDir}/${pid}/cmdline`, "utf8");
      out.set(pid, words.split("\0").join(" ").trim());
    } catch {
      // the process has ended
    }
  }
  return out;
}

/**
 * Windows: the process snapshot from kernel32 (`wmic` is gone from current Windows, and asking
 * PowerShell would start the very process the watch looks for).
 */
function sampleParentsWindows(
  names?: Map<number, string>,
): Map<number, number> | undefined {
  try {
    // biome-ignore lint/style/noCommonJs: bun:ffi is loaded only on Windows.
    const { dlopen, FFIType, ptr } =
      require("bun:ffi") as typeof import("bun:ffi");
    const k = dlopen("kernel32.dll", {
      CreateToolhelp32Snapshot: {
        args: [FFIType.u32, FFIType.u32],
        returns: FFIType.ptr,
      },
      Process32FirstW: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      Process32NextW: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    const snap = k.symbols.CreateToolhelp32Snapshot(0x2, 0); // TH32CS_SNAPPROCESS
    if (snap === null || Number(snap) === -1) return undefined;
    // PROCESSENTRY32W on 64-bit: 568 bytes; process id at 8, parent process id at 32, program name at 44.
    const buf = new Uint8Array(568);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 568, true);
    const parents = new Map<number, number>();
    let ok = k.symbols.Process32FirstW(snap, ptr(buf));
    while (ok) {
      parents.set(view.getUint32(8, true), view.getUint32(32, true));
      names?.set(
        view.getUint32(8, true),
        Buffer.from(buf.subarray(44, 564)).toString("utf16le").split("\0")[0] ??
          "",
      );
      ok = k.symbols.Process32NextW(snap, ptr(buf));
    }
    k.symbols.CloseHandle(snap);
    return parents.size > 0 ? parents : undefined;
  } catch {
    return undefined;
  }
}

/** The names of the programs `pid` started that still run; `undefined` where the system cannot tell. */
export function childNames(pid: number): string[] | undefined {
  const names = new Map<number, string>();
  const parents = sampleParents(names);
  if (parents === undefined) return undefined;
  return [...parents]
    .filter(([child, parent]) => parent === pid && child !== pid)
    .map(([child]) => names.get(child) || `process ${child}`);
}

/** When the process with this number started; undefined when that cannot be told. */
export type StartedOf = (pid: number) => bigint | undefined;

/**
 * Windows keeps a process's parent number after the parent has ended, and gives that number out
 * again, so a start time is what tells a child from an older program (task P30.SS1.SH1.T129).
 * Elsewhere a process whose parent ends is handed to another parent at once, so nothing is read.
 * A function declaration: check-procs.ts, proc.ts and this file import each other in a circle.
 */
export function startedOnSystem(pid: number): bigint | undefined {
  if (process.platform !== "win32") return undefined;
  const started = processStarted(pid);
  return started === undefined ? undefined : BigInt(started);
}

/**
 * True when `pid` is `root` or one of its descendants in `parents`. A process counts as a child
 * only when it started at or after its parent did. Where a parent's start cannot be told (it has
 * ended and nothing has its number), the nearest one above it whose start is known counts, so an
 * older program under such a number is still told apart (task P30.SS2.SH5.T18). Where none is
 * known, the parent number is all there is.
 */
export function isDescendant(
  parents: Map<number, number>,
  pid: number,
  root: number,
  startedOf: StartedOf = startedOnSystem,
): boolean {
  const path: number[] = [];
  const seen = new Set<number>();
  let at: number | undefined = pid;
  while (at !== undefined && !seen.has(at)) {
    path.push(at);
    // Start times are read only for a path that reaches the root.
    if (at === root) return startedInOrder(path, startedOf);
    seen.add(at);
    at = parents.get(at);
  }
  return false;
}

/** Whether no process on `path` (child first, then each parent) started before the nearest known start above it. */
function startedInOrder(path: number[], startedOf: StartedOf): boolean {
  let child: bigint | undefined;
  for (const pid of path) {
    const since = startedOf(pid);
    if (since === undefined) continue;
    if (child !== undefined && child < since) return false;
    child = since;
  }
  return true;
}

/** Every pid in `parents` that is `root` or descends from `root`. */
export function descendantsOf(
  parents: Map<number, number>,
  root: number,
  startedOf: StartedOf = startedOnSystem,
): number[] {
  const out: number[] = [];
  for (const pid of parents.keys())
    if (isDescendant(parents, pid, root, startedOf)) out.push(pid);
  return out;
}

/**
 * As `descendantsOf`, where start times can be told (Windows): only what is reached through numbers
 * whose start can be read, `root` included. Whose child a program under any other number is cannot
 * be told, even one that started after `root` (task P30.SS2.SH5.T18).
 */
export function readDescendantsOf(
  parents: Map<number, number>,
  root: number,
  startedOf: StartedOf,
): number[] {
  if (startedOf(root) === undefined) return [];
  const found = descendantsOf(parents, root, startedOf);
  const unread = new Set(found.filter((p) => startedOf(p) === undefined));
  if (unread.size === 0) return found;
  return descendantsOf(
    new Map([...parents].filter(([p]) => !unread.has(p))),
    root,
    startedOf,
  );
}
