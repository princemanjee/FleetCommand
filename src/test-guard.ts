// No test writes a real plan, ledger or fleet home (task P30.SS1.SH1.T72).
//
// On 25 Dec 2026 an agent ran `cd test && bun test agent-template-new.test.ts`. Bun reads bunfig.toml from the
// current folder only, so test/preload.ts never ran, FLEET_HOME still named the real fleet home, and a test put its
// Task into the real plan, where the Director started an agent on it. So the rule cannot live in the preload alone:
// the code that writes such a file asks here first (`refuseRealWrite`). Reading is never refused.
//
// A process counts as a test only when it is one: `bun test` running a test file, or a program that descends from
// such a run while the run lives. The marker a run gives what it starts names the test file. A program without it (its
// test loads none of this code, or gave it an environment of its own making) is known by a `bun test` among its
// parents. NODE_ENV=test alone (a shell, a project's .env) says nothing, and a marker left over from another run, or
// from one that has ended, says nothing either: a shell or a core that a test left running is no test.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  commandLinesProc,
  isDescendant,
  sampleParents,
  type StartedOf,
  startedOnSystem,
} from "./process-tree.ts";

/** What a test run gives the programs it starts: `<its process id>|<its test file>`. */
export const TEST_RUN_ENV = "FLEET_TEST_RUN";

const TEST_FILE = /[._](test|spec)\.[cm]?[jt]sx?$/;

export function systemTempRoots(): string[] {
  const roots = [tmpdir(), "/tmp", "/private/tmp", "/var/tmp"];
  for (const r of [...roots]) {
    try {
      roots.push(realpathSync(r));
    } catch {
      // not there on this machine
    }
  }
  return roots;
}

/** True when `path` is the system's temporary folder or lies inside it (any spelling of it). */
export function isInTempFolder(path: string, tempRoots?: string[]): boolean {
  const norm = (s: string): string =>
    s.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const target = norm(path);
  return (tempRoots ?? systemTempRoots()).some((r) => {
    const root = norm(r);
    return root !== "" && (target === root || target.startsWith(`${root}/`));
  });
}

/** Read by a computed key: `bun build` replaces a plain process.env.NODE_ENV with the build's own value. */
const nodeEnvTest = (): boolean =>
  process.env[["NODE", "ENV"].join("_")] === "test";

/** The test file `bun test` runs in this very process, or null. */
function ownTestFile(): string | null {
  const main = typeof Bun === "undefined" ? "" : Bun.main;
  return nodeEnvTest() && TEST_FILE.test(main) ? main : null;
}

/** In a test process, marks the environment its programs inherit with the file running now. */
export function noteTestRun(): void {
  const file = ownTestFile();
  if (file !== null) process.env[TEST_RUN_ENV] = `${process.pid}|${file}`;
}

/**
 * Bun.spawn and Bun.spawnSync with no `env` give the environment the process began with, not the one it has: no
 * marker, and the FLEET_HOME from before the preload. In a test process they give the present one.
 */
function passEnvironmentOn(): void {
  for (const name of ["spawn", "spawnSync"] as const) {
    // biome-ignore lint/suspicious/noExplicitAny: two overloads, (argv, options) and (options)
    const was = Bun[name] as any;
    // biome-ignore lint/suspicious/noExplicitAny: as above
    (Bun as any)[name] = (first: any, options?: any) => {
      const env = { ...process.env };
      return Array.isArray(first)
        ? was(first, { ...options, env: options?.env ?? env })
        : was({ ...first, env: first?.env ?? env });
    };
  }
}

if (ownTestFile() !== null) {
  noteTestRun();
  passEnvironmentOn();
}

/** The test file of the run a marker names, when that run lives and process `pid` descends from it; else null. */
export function markedTest(
  marker: string | undefined,
  pid: number = process.pid,
  parents: () => Map<number, number> | undefined = sampleParents,
): string | null {
  const m = marker?.match(/^(\d+)\|(.+)$/);
  if (!m) return null;
  const tree = parents();
  const run = Number(m[1]);
  // A system that cannot say who started whom: the marker is all there is. Windows still tells the number of a
  // parent that has ended, so the run itself must be there too.
  if (tree !== undefined && !(tree.has(run) && isDescendant(tree, pid, run)))
    return null;
  return m[2] as string;
}

/** The command line of each of the processes `pids` the system tells of. */
function commandLines(all: number[]): Map<number, string> {
  let pids = all;
  if (process.platform === "linux") {
    // Some images have no `ps`.
    const fromProc = commandLinesProc(pids);
    if (fromProc.size > 0) return fromProc;
  }
  if (process.platform === "win32") {
    // Every program asks this before its first real write; PowerShell is started only when a parent is a Bun.
    const names = new Map<number, string>();
    if (sampleParents(names) !== undefined)
      pids = pids.filter((p) => /^bun(\.exe)?$/i.test(names.get(p) ?? ""));
    if (pids.length === 0) return new Map();
  }
  const r =
    process.platform === "win32"
      ? spawnSync(
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `Get-CimInstance Win32_Process -Filter '${pids.map((p) => `ProcessId=${p}`).join(" or ")}' | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`,
          ],
          { encoding: "utf8", windowsHide: true, timeout: 20_000 },
        )
      : spawnSync("ps", ["-ww", "-o", "pid=,args=", "-p", pids.join(",")], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 20_000,
        });
  const out = new Map<number, string>();
  for (const l of (r.stdout ?? "").split(/\r?\n/)) {
    const m = l.match(/^\s*(\d+) (.*)$/);
    if (m) out.set(Number(m[1]), (m[2] as string).trim());
  }
  return out;
}

/** The test file (or the arguments) a `bun test` command line names; null for any other command. */
export function bunTestOf(line: string): string | null {
  const m = line.match(
    /^(?:"[^"]*[\\/]bun(?:\.exe)?"|(?:\S*[\\/])?bun(?:\.exe)?)\s+(?:-\S+\s+)*test(?:\s+(.*))?$/i,
  );
  if (!m) return null;
  const args = m[1]?.trim() ?? "";
  return (
    args.match(/[^\s"]+[._](?:test|spec)\.[cm]?[jt]sx?/)?.[0] ??
    `(bun test ${args})`
  );
}

/** The nearest `bun test` run among the parents of process `pid`, or null. */
export function testAbove(
  pid: number = process.pid,
  parents: () => Map<number, number> | undefined = sampleParents,
  commands: (pids: number[]) => Map<number, string> = commandLines,
  startedOf: StartedOf = startedOnSystem,
): string | null {
  const tree = parents();
  const pids: number[] = [];
  let child = pid;
  let at = tree?.get(pid);
  while (at !== undefined && at > 0 && !pids.includes(at)) {
    // A parent that started after its child is a reused number, not a parent (Windows keeps the number of an ended one).
    const born = startedOf(child);
    const parentBorn = startedOf(at);
    if (born !== undefined && parentBorn !== undefined && parentBorn > born)
      break;
    pids.push(at);
    child = at;
    at = tree?.get(at);
  }
  if (pids.length === 0) return null;
  const lines = commands(pids);
  for (const p of pids) {
    const test = bunTestOf(lines.get(p) ?? "");
    if (test !== null) return test;
  }
  return null;
}

let noTestAbove = false;
/**
 * `testAbove` for this process. That there is none is read once (it starts a program, and a process gets no new
 * parents of that kind); a test found is looked for again each time, because its run may have ended since.
 */
function testAboveHere(): string | null {
  if (noTestAbove) return null;
  const test = testAbove();
  noTestAbove = test === null;
  return test;
}

/** The test this process runs or was started by; null when it is no test. */
export function runningTest(): string | null {
  return (
    ownTestFile() ?? markedTest(process.env[TEST_RUN_ENV]) ?? testAboveHere()
  );
}

/** `path` with the links in the part of it that exists resolved. */
function realPart(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const up = dirname(full);
    return up === full ? full : join(realPart(up), basename(full));
  }
}

/** A checkout's own place for tests that cannot use the temporary folder (src/scratch.ts refuses some there). */
const SCRATCH = /[\\/]\.fleet[\\/]test-scratch[\\/]/;
/** The checkout this code runs from. It may itself lie in the temporary folder, and is not a test's to write in. */
const CHECKOUT = realPart(join(import.meta.dir, ".."));

/** Whether a test may write `path`: in the temporary folder or a scratch folder, and not in the checkout itself. */
export function freeForTests(path: string, tempRoots?: string[]): boolean {
  const real = realPart(path);
  if (SCRATCH.test(real)) return true;
  return !isInTempFolder(real, [CHECKOUT]) && isInTempFolder(real, tempRoots);
}

/**
 * Throws in a test process when `path` (part of `what`) is a real one. The run also ends as failed (its exit code),
 * so code that catches the error cannot hide it.
 */
export function refuseRealWrite(path: string, what: string): void {
  // Cheap for everyone else: once this process knows it is under no test, nothing more is read.
  if (noTestAbove && !nodeEnvTest() && !process.env[TEST_RUN_ENV]) return;
  if (freeForTests(path)) return;
  const test = runningTest();
  if (test === null) return;
  const why = `the test ${test} tried to write ${what}: ${path}. A test writes only in the temporary folder. Run bun test from the checkout's top folder, so test/preload.ts gives the run its own fleet home, and give the test a project of its own in a temporary folder.`;
  process.exitCode = 1;
  console.error(`REFUSED: ${why}`);
  throw new Error(why);
}
