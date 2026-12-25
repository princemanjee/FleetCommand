// What a merge check has running (task P30.SS1.SH1.T22). Each check keeps a record beside its
// worktree, `.fleet/merge-check/<dir>.procs.json`, of the process running it and of every process
// its steps started. A check whose runner was killed leaves that record behind, so the next check
// and `fleetctl land cancel` can end what is still running, even a process whose parent has gone.
// A process is named by its pid and its start time, so a reused pid is never ended.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { processTreeEnd } from "./proc.ts";
import { descendantsOf, sampleParents } from "./process-tree.ts";

interface Proc {
  pid: number;
  started: string;
}

interface CheckRecord {
  task: string;
  runner: Proc;
  procs: Proc[];
}

const RECORD = ".procs.json";
const CANCEL = ".cancel";
/** How often a running step's process tree is looked at. */
const WATCH_MS = 500;

/** When the process with this pid started, or undefined when there is none. */
export function processStarted(pid: number): string | undefined {
  if (process.platform === "win32") return startedWindows(pid);
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat
        .slice(stat.lastIndexOf(")") + 1)
        .trim()
        .split(/\s+/);
      // Field 3 (state) is first here; a zombie has ended. Field 22 is the start time.
      return fields[0] === "Z" ? undefined : fields[19];
    } catch {
      return undefined;
    }
  }
  const r = spawnSync("ps", ["-o", "stat=,lstart=", "-p", String(pid)], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5_000,
  });
  const line = (r.stdout ?? "").trim();
  if (r.status !== 0 || line === "" || line.startsWith("Z")) return undefined;
  return line.slice(line.indexOf(" ") + 1).trim();
}

let kernel: ReturnType<typeof openKernel> | undefined;

function openKernel() {
  // biome-ignore lint/style/noCommonJs: bun:ffi is loaded only on Windows.
  const { dlopen, FFIType, ptr } =
    require("bun:ffi") as typeof import("bun:ffi");
  const k = dlopen("kernel32.dll", {
    OpenProcess: {
      args: [FFIType.u32, FFIType.i32, FFIType.u32],
      returns: FFIType.ptr,
    },
    GetProcessTimes: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    GetExitCodeProcess: {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    QueryFullProcessImageNameW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    TerminateProcess: {
      args: [FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    CreateJobObjectW: {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
    AssignProcessToJobObject: {
      args: [FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    QueryInformationJobObject: {
      args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  return { symbols: k.symbols, ptr };
}

/** Windows job objects that hold processes together with all they start from then on. */
export interface ProcessJobs {
  /**
   * Put the process `pid` in a new job of its own, but only while it is the one that started
   * at `started`. True when it is in; false when it is gone, is another program now, or the
   * system refused.
   */
  add(pid: number, started: string): boolean;
  /** The numbers of every process in these jobs now. */
  members(): number[];
  /** Let the jobs go. Their processes are not ended by it. */
  close(): void;
}

/**
 * A set of Windows job objects (task P30.SS2.SH5.T5); undefined on other systems. A process
 * started by one that is in a job is in that job too, whether its parent still runs or not,
 * so a child born in the instant its parent ended is still found. No limit is set on the
 * jobs: closing them ends nothing.
 */
export function processJobs(): ProcessJobs | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    kernel ??= openKernel();
  } catch {
    return undefined;
  }
  const { symbols: k, ptr } = kernel;
  const jobs: NonNullable<ReturnType<typeof k.CreateJobObjectW>>[] = [];
  return {
    add: (pid, started) => {
      // PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION
      const h = k.OpenProcess(0x1101, 0, pid);
      if (h === null || Number(h) === 0) return false;
      try {
        const code = new Uint32Array(1);
        if (!k.GetExitCodeProcess(h, ptr(code)) || code[0] !== 259)
          return false;
        const times = new BigUint64Array(4);
        const at = (i: number) => ptr(times, i * 8);
        if (!k.GetProcessTimes(h, at(0), at(1), at(2), at(3))) return false;
        if (String(times[0]) !== started) return false;
        const job = k.CreateJobObjectW(null, null);
        if (job === null || Number(job) === 0) return false;
        if (!k.AssignProcessToJobObject(job, h)) {
          k.CloseHandle(job);
          return false;
        }
        jobs.push(job);
        return true;
      } finally {
        k.CloseHandle(h);
      }
    },
    members: () => {
      const out = new Set<number>();
      // JOBOBJECT_BASIC_PROCESS_ID_LIST: two 32-bit counts, then one 64-bit number for each.
      const room = 2048;
      const buf = new Uint8Array(8 + room * 8);
      const view = new DataView(buf.buffer);
      const got = new Uint32Array(1);
      for (const job of jobs) {
        buf.fill(0, 0, 8);
        // 3: JobObjectBasicProcessIdList. A list too long for the room still fills what fits.
        k.QueryInformationJobObject(job, 3, ptr(buf), buf.length, ptr(got));
        const n = Math.min(view.getUint32(4, true), room);
        for (let i = 0; i < n; i++)
          out.add(Number(view.getBigUint64(8 + i * 8, true)));
      }
      return [...out];
    },
    close: () => {
      for (const job of jobs.splice(0)) k.CloseHandle(job);
    },
  };
}

/**
 * Windows: end the process `pid` outright, but only while it is the one that started at
 * `started`. The start is read and the process ended through the same opened handle, so a
 * number the system gave to another program meanwhile is never ended. No program is started
 * for it (`taskkill` took a second for each process on a busy machine, task P30.SS2.SH5.T5).
 * True: ended, or already gone, or the number now belongs to another program (left alone).
 * False: it runs and could not be ended from here (another user's, or a protected one).
 */
export function processEndExact(pid: number, started: string): boolean {
  if (process.platform !== "win32") return false;
  kernel ??= openKernel();
  const { symbols: k, ptr } = kernel;
  // PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION
  const h = k.OpenProcess(0x1001, 0, pid);
  if (h === null || Number(h) === 0)
    // No such process any more; or one that may not be opened for ending.
    return startedWindows(pid) === undefined;
  try {
    const code = new Uint32Array(1);
    if (!k.GetExitCodeProcess(h, ptr(code))) return false;
    if (code[0] !== 259) return true; // already ended
    const times = new BigUint64Array(4);
    const at = (i: number) => ptr(times, i * 8);
    if (!k.GetProcessTimes(h, at(0), at(1), at(2), at(3))) return false;
    if (String(times[0]) !== started) return true; // another program now: not ours to end
    return k.TerminateProcess(h, 1) !== 0;
  } finally {
    k.CloseHandle(h);
  }
}

/**
 * The file name of the program a running process is (`bun.exe`, `node`), with no program
 * started to find it on Windows and Linux; undefined when there is none, and on other systems.
 */
export function processName(pid: number): string | undefined {
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/comm`, "utf8").trim() || undefined;
    } catch {
      return undefined;
    }
  }
  if (process.platform !== "win32") return undefined;
  kernel ??= openKernel();
  const { symbols: k, ptr } = kernel;
  const h = k.OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (h === null || Number(h) === 0) return undefined;
  try {
    const buf = new Uint16Array(1024);
    const size = new Uint32Array([buf.length]);
    if (!k.QueryFullProcessImageNameW(h, 0, ptr(buf), ptr(size)))
      return undefined;
    const path = String.fromCharCode(...buf.subarray(0, size[0]));
    return path.split(/[\\/]/).pop() || undefined;
  } finally {
    k.CloseHandle(h);
  }
}

function startedWindows(pid: number): string | undefined {
  kernel ??= openKernel();
  const { symbols: k, ptr } = kernel;
  const h = k.OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (h === null || Number(h) === 0) return undefined;
  try {
    const code = new Uint32Array(1);
    // 259 is STILL_ACTIVE: an ended process whose handle is still held elsewhere opens too.
    if (!k.GetExitCodeProcess(h, ptr(code)) || code[0] !== 259)
      return undefined;
    const times = new BigUint64Array(4);
    const at = (i: number) => ptr(times, i * 8);
    if (!k.GetProcessTimes(h, at(0), at(1), at(2), at(3))) return undefined;
    return String(times[0]);
  } finally {
    k.CloseHandle(h);
  }
}

const running = (p: Proc) => processStarted(p.pid) === p.started;

function readRecord(file: string): CheckRecord | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as CheckRecord;
  } catch {
    return undefined;
  }
}

/** End every recorded process that is still the one recorded. */
function endProcs(procs: Proc[]): void {
  for (const p of procs)
    if (p.pid !== process.pid && running(p)) processTreeEnd(p.pid);
}

export interface CheckWatch {
  /** Note a step's process and, from then on, everything it starts. */
  step(pid: number): void;
  /** End what the steps started and is still running. */
  endStrays(): void;
  cancelled(): boolean;
  /** End the strays and drop the record; true when the check was cancelled meanwhile. */
  close(): boolean;
}

/** Keep the record of the check running in the worktree `dir` for `task`. */
export function watchCheck(dir: string, task: string): CheckWatch {
  const file = `${dir}${RECORD}`;
  const cancel = `${dir}${CANCEL}`;
  const record: CheckRecord = {
    task,
    runner: { pid: process.pid, started: processStarted(process.pid) ?? "" },
    procs: [],
  };
  const save = () => {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(record));
      renameSync(`${file}.tmp`, file);
    } catch {
      // the record only helps a later cleanup; it never fails a check
    }
  };
  const seen = new Set<string>();
  const add = (pid: number): boolean => {
    const started = processStarted(pid);
    if (started === undefined || seen.has(`${pid}:${started}`)) return false;
    seen.add(`${pid}:${started}`);
    record.procs.push({ pid, started });
    return true;
  };
  const look = () => {
    const parents = sampleParents();
    if (parents === undefined) return;
    let changed = false;
    for (const known of record.procs.filter(running))
      for (const d of descendantsOf(parents, known.pid))
        if (d !== process.pid && add(d)) changed = true;
    if (changed) save();
  };
  save();
  const timer = setInterval(look, WATCH_MS);
  timer.unref();
  return {
    step(pid) {
      if (add(pid)) save();
    },
    endStrays() {
      endProcs(record.procs);
    },
    cancelled: () => existsSync(cancel),
    close() {
      clearInterval(timer);
      endProcs(record.procs);
      // The record goes first: `cancelChecks` counts a check as stopped only while it is there.
      rmSync(file, { force: true });
      const was = existsSync(cancel);
      rmSync(cancel, { force: true });
      return was;
    },
  };
}

/** The check records under `<root>/.fleet/merge-check` for `task`. */
function records(
  root: string,
  task: string,
): { dir: string; record: CheckRecord }[] {
  const home = join(root, ".fleet", "merge-check");
  let names: string[];
  try {
    names = readdirSync(home);
  } catch {
    return [];
  }
  const out: { dir: string; record: CheckRecord }[] = [];
  for (const name of names) {
    if (!name.endsWith(RECORD)) continue;
    const record = readRecord(join(home, name));
    if (record?.task === task)
      out.push({ dir: join(home, name.slice(0, -RECORD.length)), record });
  }
  return out;
}

/** The worktrees of `task` that a live check is using now. */
export function liveCheckDirs(root: string, task: string): Set<string> {
  return new Set(
    records(root, task)
      .filter((r) => running(r.record.runner))
      .map((r) => r.dir),
  );
}

/** End the processes left by checks of `task` whose runner has gone, and drop their records. */
export function endDeadChecks(root: string, task: string): void {
  for (const { dir, record } of records(root, task)) {
    if (running(record.runner)) continue;
    endProcs(record.procs);
    rmSync(`${dir}${RECORD}`, { force: true });
    rmSync(`${dir}${CANCEL}`, { force: true });
  }
}

/**
 * Stop every check of `task`: a live one is told it is cancelled and its processes are ended (the
 * runner itself goes on, and merges nothing); a dead one's leftovers are ended. Returns true when
 * a live check was stopped.
 */
export function cancelChecks(root: string, task: string): boolean {
  endDeadChecks(root, task);
  let stopped = false;
  for (const { dir, record } of records(root, task)) {
    writeFileSync(`${dir}${CANCEL}`, "");
    if (!existsSync(`${dir}${RECORD}`)) continue;
    stopped = true;
    endProcs(record.procs);
  }
  return stopped;
}
