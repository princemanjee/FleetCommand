// No test writes a real plan, ledger or fleet home (task P30.SS1.SH1.T72).
//
// On 25 Dec 2026 an agent ran `cd test && bun test agent-template-new.test.ts`. Bun reads bunfig.toml from the
// current folder only, so test/preload.ts never ran, FLEET_HOME still named the real fleet home, and a test put its
// Task into the real plan, where the Director started an agent on it. So the rule cannot live in the preload alone:
// the code that writes such a file asks here first (`refuseRealWrite`). Reading is never refused.
//
// A process counts as a test only when it is one: `bun test` running a test file, or a program that carries the
// marker such a run gives what it starts and that descends from it. A test that loads none of this code sets no
// marker; what it starts still inherits NODE_ENV=test, and then a `bun test` among its parents decides. NODE_ENV=test
// alone (a shell, a project's .env) says nothing, and a marker left over from another run says nothing either.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isDescendant, sampleParents } from "./process-tree.ts";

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

/** The test file of the run a marker names, when process `pid` descends from that run; else null. */
export function markedTest(
  marker: string | undefined,
  pid: number = process.pid,
  parents: () => Map<number, number> | undefined = sampleParents,
): string | null {
  const m = marker?.match(/^(\d+)\|(.+)$/);
  if (!m) return null;
  const tree = parents();
  // A system that cannot say who started whom: the marker is all there is.
  if (tree !== undefined && !isDescendant(tree, pid, Number(m[1]))) return null;
  return m[2] as string;
}

/** The command line of each of the processes `pids` the system tells of. */
function commandLines(pids: number[]): Map<number, string> {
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
): string | null {
  const tree = parents();
  const pids: number[] = [];
  let at = tree?.get(pid);
  while (at !== undefined && at > 0 && !pids.includes(at)) {
    pids.push(at);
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

let above: string | null | undefined;
/** `testAbove` for this process, read once: it starts a program. */
function testAboveHere(): string | null {
  if (above === undefined) above = testAbove();
  return above;
}

/** The test this process runs or was started by; null when it is no test. */
export function runningTest(): string | null {
  return (
    ownTestFile() ??
    markedTest(process.env[TEST_RUN_ENV]) ??
    (nodeEnvTest() ? testAboveHere() : null)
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
  // Cheap for everyone else: outside a test there is neither.
  if (!nodeEnvTest() && !process.env[TEST_RUN_ENV]) return;
  if (freeForTests(path)) return;
  const test = runningTest();
  if (test === null) return;
  const why = `the test ${test} tried to write ${what}: ${path}. A test writes only in the temporary folder. Run bun test from the checkout's top folder, so test/preload.ts gives the run its own fleet home, and give the test a project of its own in a temporary folder.`;
  process.exitCode = 1;
  console.error(`REFUSED: ${why}`);
  throw new Error(why);
}
