// The process tree: the parent of every process and whether a process descends from a root.
// The phase 3 gate's PowerShell watch (dev/dev-gate3.ts) counts only processes under its own
// run with these, and the test preload (test/preload.ts) finds the processes a test file
// left behind with them. Nothing here starts a shell: `ps` is started directly, and Windows
// reads the kernel32 process snapshot so no PowerShell is ever launched.
import { spawnSync } from "node:child_process";

/**
 * Parent of every process, read with no process started; `undefined` where the system
 * cannot tell (the watch then counts every new PowerShell, as before).
 */
export function sampleParents(): Map<number, number> | undefined {
  if (process.platform === "win32") return sampleParentsWindows();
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
 * Windows: the process snapshot from kernel32 (`wmic` is gone from current Windows, and asking
 * PowerShell would start the very process the watch looks for).
 */
function sampleParentsWindows(): Map<number, number> | undefined {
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
    // PROCESSENTRY32W on 64-bit: 568 bytes; process id at 8, parent process id at 32.
    const buf = new Uint8Array(568);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 568, true);
    const parents = new Map<number, number>();
    let ok = k.symbols.Process32FirstW(snap, ptr(buf));
    while (ok) {
      parents.set(view.getUint32(8, true), view.getUint32(32, true));
      ok = k.symbols.Process32NextW(snap, ptr(buf));
    }
    k.symbols.CloseHandle(snap);
    return parents.size > 0 ? parents : undefined;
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
