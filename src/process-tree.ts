// The process tree: the parent of every process and whether a process descends from a root.
// The phase 3 gate's PowerShell watch (dev/dev-gate3.ts) counts only processes under its own
// run with these, and the test preload (test/preload.ts) finds the processes a test file
// left behind with them. Nothing here starts a shell: Linux reads /proc (some images, such as
// Fedora's and Rocky's, have no `ps`), the Mac starts `ps` directly, and Windows reads the
// kernel32 process snapshot so no PowerShell is ever launched.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

/**
 * Parent of every process, read with no process started; `undefined` where the system
 * cannot tell (the watch then counts every new PowerShell, as before).
 */
export function sampleParents(): Map<number, number> | undefined {
  if (process.platform === "win32") return sampleParentsWindows();
  if (process.platform === "linux") {
    const fromProc = sampleParentsProc();
    if (fromProc !== undefined) return fromProc;
  }
  const r = spawnSync("ps", ["-eo", "pid=,ppid="], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  if (r.error !== undefined || r.status !== 0) return undefined;
  const parents = new Map<number, number>();
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const [a, b] = line.trim().split(/\s+/);
    if (a === undefined || b === undefined) continue;
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) continue;
    parents.set(Number(a), Number(b));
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
): Map<number, number> | undefined {
  let names: string[];
  try {
    names = readdirSync(procDir);
  } catch {
    return undefined;
  }
  const parents = new Map<number, number>();
  for (const name of names) {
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
    if (ppid !== undefined && /^\d+$/.test(ppid))
      parents.set(Number(name), Number(ppid));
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
function sampleParentsWindows(): Map<number, number> | undefined {
  const all = processesWindows();
  return all && new Map(all.map((p) => [p.pid, p.ppid]));
}

/** Windows: the program file's name (`bun.exe`) of every process, with no program started. */
export function programNamesWindows(): Map<number, string> | undefined {
  const all = processesWindows();
  return all && new Map(all.map((p) => [p.pid, p.name]));
}

function processesWindows():
  | { pid: number; ppid: number; name: string }[]
  | undefined {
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
    // PROCESSENTRY32W on 64-bit: 568 bytes; process id at 8, parent process id at 32, the program
    // file's name at 44 (260 UTF-16 characters, ended by a zero).
    const buf = new Uint8Array(568);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 568, true);
    const utf16 = new TextDecoder("utf-16le");
    const all: { pid: number; ppid: number; name: string }[] = [];
    let ok = k.symbols.Process32FirstW(snap, ptr(buf));
    while (ok) {
      all.push({
        pid: view.getUint32(8, true),
        ppid: view.getUint32(32, true),
        name: utf16.decode(buf.subarray(44, 564)).split("\0")[0] as string,
      });
      ok = k.symbols.Process32NextW(snap, ptr(buf));
    }
    k.symbols.CloseHandle(snap);
    return all.length > 0 ? all : undefined;
  } catch {
    return undefined;
  }
}

/** True when `pid` is `root` or one of its descendants in `parents`. */
export function isDescendant(
  parents: Map<number, number>,
  pid: number,
  root: number,
): boolean {
  const seen = new Set<number>();
  let at: number | undefined = pid;
  while (at !== undefined && !seen.has(at)) {
    if (at === root) return true;
    seen.add(at);
    at = parents.get(at);
  }
  return false;
}

/** Every pid in `parents` that is `root` or descends from `root`. */
export function descendantsOf(
  parents: Map<number, number>,
  root: number,
): number[] {
  const out: number[] = [];
  for (const pid of parents.keys())
    if (isDescendant(parents, pid, root)) out.push(pid);
  return out;
}
