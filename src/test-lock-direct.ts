// A direct `bun test` of many files takes the machine's test lock too (task P10.SS1.SH1.T238; the
// lock itself is src/test-lock.ts). Seen on the PC on 24 Dec: `bun.exe test test/` ran the whole
// folder while nobody held the lock, and an agent's tool list allows `bun test`. The preload of
// every run (test/preload.ts, bunfig.toml) calls `gateDirectTestRun`: a run of more than
// FREE_TEST_FILES files waits for the lock, saying whose run holds it; a smaller run is free.
import { CString, dlopen, read } from "bun:ffi";
import { Glob } from "bun";
import { afterAll } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
  TEST_LOCK_HELD_ENV,
  takeTestLock,
  runningSuites,
  testLockPath,
} from "./test-lock.ts";

/** The most test files a direct `bun test` runs without the lock. */
export const FREE_TEST_FILES = 5;

/** `bun test` flags whose value is the next argument, so it is not a file name. */
const VALUE_FLAGS = new Set([
  ..."-t -r -c -d -l".split(" "),
  ..."--test-name-pattern --timeout --rerun-each --retry --seed".split(" "),
  ..."--coverage-reporter --coverage-dir --reporter --reporter-outfile".split(
    " ",
  ),
  ..."--reporter-junit-suites --max-concurrency --path-ignore-patterns".split(
    " ",
  ),
  ..."--shard --timings --environment --globals --parallel-delay".split(" "),
  ..."--preload --require --import --env-file --config --cwd".split(" "),
  ..."--conditions --define --loader --tsconfig-override".split(" "),
]);

/** Split a Windows command line into arguments by the rules of the C runtime. */
export function splitWindowsCommandLine(line: string): string[] {
  const args: string[] = [];
  let arg: string | undefined;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (c === "\\") {
      let n = 1;
      while (line[i + n] === "\\") n++;
      if (line[i + n] === '"') {
        // Before a quote, two backslashes are one; an odd one makes the quote a plain character.
        arg = (arg ?? "") + "\\".repeat(Math.floor(n / 2));
        if (n % 2 === 1) arg += '"';
        else quoted = !quoted;
        i += n;
      } else {
        arg = (arg ?? "") + "\\".repeat(n);
        i += n - 1;
      }
    } else if (c === '"') {
      arg ??= "";
      quoted = !quoted;
    } else if (!quoted && (c === " " || c === "\t")) {
      if (arg !== undefined) args.push(arg);
      arg = undefined;
    } else arg = (arg ?? "") + c;
  }
  if (arg !== undefined) args.push(arg);
  return args;
}

/**
 * This process's full command line. `process.argv` in a test run does not have it (it holds the
 * first test file only), so it is asked of the system, with no process started. Undefined when the
 * system cannot be asked.
 */
export function ownArgv(): string[] | undefined {
  try {
    if (process.platform === "linux")
      return readFileSync("/proc/self/cmdline", "utf8")
        .split("\0")
        .slice(0, -1);
    if (process.platform === "win32") {
      const kernel = dlopen("kernel32.dll", {
        GetCommandLineW: { args: [], returns: "ptr" },
        lstrlenW: { args: ["ptr"], returns: "i32" },
      });
      const at = kernel.symbols.GetCommandLineW() as never;
      const length = kernel.symbols.lstrlenW(at) as number;
      const chars = new Uint16Array(length);
      for (let i = 0; i < length; i++) chars[i] = read.u16(at, i * 2);
      return splitWindowsCommandLine(new TextDecoder("utf-16le").decode(chars));
    }
    const system = dlopen("libSystem.B.dylib", {
      _NSGetArgc: { args: [], returns: "ptr" },
      _NSGetArgv: { args: [], returns: "ptr" },
    });
    const count = read.i32(system.symbols._NSGetArgc() as never);
    const argv = read.ptr(system.symbols._NSGetArgv() as never) as never;
    return Array.from({ length: count }, (_, i) =>
      new CString(read.ptr(argv, i * 8) as never).toString(),
    );
  } catch {
    return undefined;
  }
}

function testFiles(cwd: string): string[] {
  return [
    ...new Glob(
      "**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}",
    ).scanSync({ cwd, dot: false }),
  ]
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => !f.split("/").includes("node_modules"));
}

/** How many test files `argv` (a whole `bun ... test ...` command line) runs from `cwd`. */
export function testRunFiles(argv: string[], cwd: string): number {
  const args = argv.slice(argv.indexOf("test", 1) + 1);
  const names: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--files-from" || a.startsWith("--files-from=")) {
      const list = a.includes("=")
        ? a.slice(a.indexOf("=") + 1)
        : (args[++i] ?? "");
      names.push(
        ...readFileSync(resolve(cwd, list), "utf8")
          .split(/\r?\n/)
          .filter((l) => l.trim() !== ""),
      );
    } else if (VALUE_FLAGS.has(a)) i++;
    else if (!a.startsWith("-")) names.push(a);
  }
  const all = testFiles(cwd);
  if (names.length === 0) return all.length;
  const run = new Set<string>();
  for (const name of names) {
    // A path (a file or a folder) as written; otherwise Bun takes the name as part of a path.
    const path = resolve(cwd, name);
    const under = relative(cwd, path).replaceAll("\\", "/");
    let kind: "file" | "folder" | undefined;
    try {
      kind = statSync(path).isDirectory() ? "folder" : "file";
    } catch {
      kind = undefined;
    }
    if (kind === "file") run.add(under);
    else {
      const part = name.replaceAll("\\", "/").replace(/^\.\//, "");
      for (const f of all)
        if (
          kind === "folder"
            ? under === "" || f.startsWith(`${under}/`)
            : f.includes(part)
        )
          run.add(f);
    }
  }
  return run.size;
}

/**
 * Called by the preload before any test file loads. Takes the machine's test lock when this run
 * is more than FREE_TEST_FILES files, tells its own children it is held, and lets it go when the
 * last file ended. A run whose command line cannot be read counts as a whole suite.
 */
export async function gateDirectTestRun(): Promise<void> {
  const path = testLockPath();
  if (path === null || process.env[TEST_LOCK_HELD_ENV] === path) return;
  const argv = ownArgv();
  if (argv && testRunFiles(argv, process.cwd()) <= FREE_TEST_FILES) return;
  // A `--parallel` worker takes the lock in the name of the run that started it, which its sibling
  // workers then find held; it is taken over once that run has ended.
  const worker = argv?.includes("--test-worker") === true;
  if (worker && runningSuites(path).some((r) => r.pid === process.ppid)) {
    process.env[TEST_LOCK_HELD_ENV] = path;
    return;
  }
  let release: () => void;
  try {
    release = await takeTestLock({
      log: (l) => console.log(l),
      ...(worker ? { pid: process.ppid } : {}),
    });
  } catch (e) {
    console.error(`FAILED: ${(e as Error).message}`);
    process.exit(1);
  }
  process.env[TEST_LOCK_HELD_ENV] = path;
  if (!worker) afterAll(release);
}
