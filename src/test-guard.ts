// No test writes a real plan, ledger or fleet home (task P30.SS1.SH1.T72).
//
// On 25 Dec 2026 an agent ran `cd test && bun test agent-template-new.test.ts`. Bun reads bunfig.toml from the
// current folder only, so test/preload.ts never ran, FLEET_HOME still named the real fleet home, and a test put its
// Task into the real plan, where the Director started an agent on it. So the rule cannot live in the preload alone:
// the code that writes asks here, and in a test process it writes only inside the system's temporary folder.
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

/** Names the running test file to the programs a test starts. */
export const TEST_FILE_ENV = "FLEET_TEST_FILE";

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

/**
 * The test this process runs or was started by; null outside a test. `bun test` sets NODE_ENV to "test" and
 * Bun.main to the file it is running, and programs a test starts inherit NODE_ENV.
 */
export function runningTest(): string | null {
  const main = typeof Bun === "undefined" ? "" : Bun.main;
  // Read by a computed key: `bun build` replaces a plain process.env.NODE_ENV with the build's own value.
  const inTest = process.env[["NODE", "ENV"].join("_")] === "test";
  if (inTest && TEST_FILE.test(main)) return main;
  const parent = process.env[TEST_FILE_ENV];
  if (parent) return parent;
  return inTest ? `unknown (process ${main || process.argv0})` : null;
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

/** Why `test` may not write `path`, or null when it may: outside a test, or inside the temporary or scratch folder. */
export function realWriteRefusal(
  path: string,
  what: string,
  test: string | null = runningTest(),
  tempRoots?: string[],
): string | null {
  if (test === null) return null;
  const real = realPart(path);
  if (SCRATCH.test(real) || isInTempFolder(real, tempRoots)) return null;
  return `the test ${test} tried to write ${what}: ${path}. A test writes only in the temporary folder. Run bun test from the checkout's top folder, so test/preload.ts gives the run its own fleet home, and give the test a project of its own in a temporary folder.`;
}

/**
 * Throws in a test process when `path` (part of `what`) is a real one. The run also ends as failed (its exit code),
 * so code that catches the error cannot hide it.
 */
export function refuseRealWrite(path: string, what: string): void {
  const why = realWriteRefusal(path, what);
  if (why === null) return;
  process.exitCode = 1;
  console.error(`REFUSED: ${why}`);
  throw new Error(why);
}
