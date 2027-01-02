// A branch's new and changed test files, run once on every machine of the fleet before a long check (task
// P32.SS1.SH2.T3). A test that fails on one system only was found at the end of a whole test or a window check.
//
//   * `fleetctl report done` runs them (src/report.ts) and is refused when one fails, naming the file and the machine.
//     The whole test (scripts/test-all.ts) and the window check (src/window-check-whole.ts) do not start before they
//     pass; what has not run for the commit is run then. `bun run test:targeted --everywhere` runs them by hand.
//   * Each machine runs them in a copy of the exact commit, made in its own repository and removed after. The other
//     machines are reached through the fleet (src/services-fleet.ts) and take the commit from origin.
//   * One `bun test` for each file, one after another: its exit code names the file.
//   * A machine that is off is named "not reached, skipped" and refuses nothing. One that is on and could not run them
//     refuses: that is no pass.
//   * The result is `<repo>/.fleet/new-tests/results/<commit>/<machine>.json`. A pass stands; a failure stands for the
//     long checks, and a new done report runs it again.
//   * A machine vouches for its own pass: it keeps the result in its own repository too, and is asked for it before the
//     files are run there again, whichever machine asks. What only the asker's folder says of another machine is no pass.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mains } from "./accepted-commit.ts";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { getFleetHome, listSpacedocks, repoName } from "./fleet-home.ts";
import { shellArgv } from "./fleet-versions.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { testCases } from "./proof.ts";
import { writeAtomic } from "./rename-over.ts";
import type { Ran, ServicesFleet } from "./services-fleet.ts";
import { windowsWhichScript } from "./windows-path.ts";

/** The longest one file, or making the copy, may take on a machine (the fleet's own limit for one program). */
const STEP_MS = 600_000;
/** Ended by the machine itself before that, so that it can still answer. */
const INNER_MS = STEP_MS - 60_000;
const TEST_FILE = /\.test\.(ts|tsx|js|jsx)$/;
const SYSTEMS: Record<string, string> = {
  win32: "Windows",
  darwin: "macOS",
  linux: "Linux",
};

export interface MachineResult {
  at: string;
  commit: string;
  machine: string;
  /** `process.platform` there. */
  platform: string;
  state: "passed" | "failed";
  files: string[];
  /** The tests that ran and passed there, by file: a file can pass with a test of it skipped. */
  ran?: Record<string, string[]>;
  /** `tests`: the names of its failing tests, when it said them. */
  failed: { file: string; said: string; tests?: string[] }[];
}

export interface EverywhereOptions {
  /** How the fleet is reached; a test puts a stand-in here. */
  open?: () => Promise<ServicesFleet>;
  /** False: never push the branch. */
  push?: boolean;
  /** Run again on a machine where they failed before. */
  again?: boolean;
  /** The commit whose test files are run; default the one the checkout is on. */
  commit?: string;
}

export interface Everywhere {
  commit: string;
  files: string[];
  passed: string[];
  /** One line for each machine they were not run on, and why. */
  lines: string[];
  /** Why no long check may start; undefined when one may. */
  refusal?: string;
  /** What failed, as `file > test (on machine)`: what the whole test keeps on record when it does not start. */
  failures: string[];
  /** The machines that are on and could not run them, and why. */
  unrun: string[];
}

function git(cwd: string, args: string[]): string | undefined {
  const r = runGitHidden(cwd, args);
  return r.code === 0 ? r.out.trim() : undefined;
}

/** The test files the branch of `checkout` adds or changes against the default branch, as committed. */
export function changedTestFiles(checkout: string, head = "HEAD"): string[] {
  let best: { base: string; ahead: number } | undefined;
  // This machine's default branch may be behind origin's: the nearer fork point is the branch's own.
  for (const m of mains(checkout)) {
    const base = forkPoint(checkout, m, head);
    if (base === undefined) continue;
    const ahead = Number(
      git(checkout, ["rev-list", "--count", `${base}..${head}`]) ?? "NaN",
    );
    if (best === undefined || ahead < best.ahead) best = { base, ahead };
  }
  if (best === undefined) return [];
  const out = git(checkout, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-only",
    "--diff-filter=d",
    best.base,
    head,
  ]);
  return (out ?? "").split(/\r?\n/).filter((f) => TEST_FILE.test(f));
}

/** Whether the commit's own whole test is test-all, the long check this stands before. */
function hasLongCheck(checkout: string, head: string): boolean {
  try {
    const p = JSON.parse(
      git(checkout, ["show", `${head}:package.json`]) ?? "{}",
    ) as { scripts?: { test?: unknown } };
    return String(p.scripts?.test ?? "").includes("test-all.ts");
  } catch {
    return false;
  }
}

const resultsDir = (root: string, commit: string): string =>
  join(root, ".fleet", "new-tests", "results", commit);

/** What is kept of `commit`, by machine name. */
export function resultsOf(root: string, commit: string): MachineResult[] {
  const dir = resultsDir(root, commit);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()
    .flatMap((n) => {
      try {
        const r = JSON.parse(
          readFileSync(join(dir, n), "utf8"),
        ) as MachineResult;
        return r.commit === commit && Array.isArray(r.failed) ? [r] : [];
      } catch {
        return [];
      }
    });
}

/** What ran and passed on each machine that passes the commit now; a file left from a machine not asked counts not. */
export function ranOn(
  checkout: string,
  r: Everywhere | undefined,
): Record<string, string[]>[] {
  const common = git(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (r === undefined || common === undefined) return [];
  return resultsOf(dirname(common), r.commit).flatMap((k) =>
    r.passed.includes(k.machine) && k.ran !== undefined ? [k.ran] : [],
  );
}

/** The tests that ran and passed in every pass of `commit` kept here: what is known without asking or running. */
export function ranKept(
  checkout: string,
  commit: string,
): Record<string, string[]>[] {
  const common = git(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (common === undefined) return [];
  return resultsOf(dirname(common), commit).flatMap((k) =>
    k.state === "passed" && k.ran !== undefined ? [k.ran] : [],
  );
}

const resultName = (machine: string): string =>
  `${machine.replace(/[^\w.-]/g, "_")}.json`;

export function keep(root: string, r: MachineResult): void {
  // Two checks of one commit may keep it at once: each writes under a temporary name of its own.
  writeAtomic(
    join(resultsDir(root, r.commit), resultName(r.machine)),
    `${JSON.stringify(r, null, 1)}\n`,
  );
}

// ---------------------------------------------------------------------------
// What runs on each machine

interface Step {
  /** `ask` reads the machine's own result of the commit, `keep` writes it. */
  step: "ask" | "copy" | "test" | "keep" | "remove";
  root: string;
  dir: string;
  commit: string;
  branch: string;
  /** The test file to run, or the result to read or write. */
  file: string;
  /** What `keep` writes. */
  text: string;
  limitMs: number;
}
interface Answer {
  ok: boolean;
  said: string;
  tests?: string[];
  /** The JUnit report of a test step. */
  xml?: string;
  platform: string;
}
const MARK = "@@new-tests@@";

/**
 * The program a machine's bun reads from its input, so nothing has to be installed there first and no shell reads a
 * path. It is handed over as text, so it uses nothing of this file and imports nothing by a statement.
 */
function there(s: Step, mark: string): void {
  const { spawnSync } = process.getBuiltinModule("node:child_process");
  const {
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
  } = process.getBuiltinModule("node:fs");
  const { delimiter, dirname, join } = process.getBuiltinModule("node:path");
  // This bun may not be in the PATH it was started with, and a test file may start it by name. Windows says `Path`.
  const pathName =
    Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const path = [process.env[pathName], dirname(process.execPath)]
    .filter(Boolean)
    .join(delimiter);
  const run = (argv: string[], cwd: string) => {
    const r = spawnSync(argv[0] as string, argv.slice(1), {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: s.limitMs,
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        [pathName]: path,
        CI: "true",
        HUSKY: "0",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    const late = (r.error as { code?: string } | undefined)?.code;
    return {
      ok: r.status === 0,
      text: `${r.stdout ?? ""}\n${r.stderr ?? ""}`,
      late: late === "ETIMEDOUT",
    };
  };
  const tail = (text: string) => text.trim().split(/\r?\n/).slice(-3).join(" ");
  const has = () =>
    run(["git", "cat-file", "-e", `${s.commit}^{commit}`], s.root).ok;
  const work = (): Omit<Answer, "platform"> => {
    if (s.step === "ask")
      return existsSync(s.file)
        ? { ok: true, said: readFileSync(s.file, "utf8") }
        : { ok: false, said: "" };
    if (s.step === "keep") {
      mkdirSync(dirname(s.file), { recursive: true });
      const own = `${s.file}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(own, s.text);
      try {
        renameSync(own, s.file);
      } catch (e) {
        rmSync(own, { force: true });
        throw e;
      }
      return { ok: true, said: "" };
    }
    if (s.step === "remove") {
      run(["git", "worktree", "remove", "--force", s.dir], s.root);
      rmSync(s.dir, { recursive: true, force: true, maxRetries: 5 });
      run(["git", "worktree", "prune"], s.root);
      return { ok: true, said: "" };
    }
    if (s.step === "test") {
      // Beside the copy, not in it: a test may look for files that are not committed.
      const report = `${s.dir}.xml`;
      const r = run(
        [
          process.execPath,
          "test",
          "--timeout",
          "120000",
          "--reporter=junit",
          `--reporter-outfile=${report}`,
          `./${s.file}`,
        ],
        s.dir,
      );
      const xml = existsSync(report) ? readFileSync(report, "utf8") : "";
      rmSync(report, { force: true });
      if (r.ok) return { ok: true, said: "", xml };
      if (r.late) return { ok: false, said: "it did not end in time" };
      const fails = r.text.split(/\r?\n/).filter((l) => l.startsWith("(fail)"));
      return {
        ok: false,
        said: fails.slice(0, 3).join("; ") || tail(r.text),
        tests: fails.map((l) =>
          l.replace(/^\(fail\) /, "").replace(/ \[[\d.]+m?s\]$/, ""),
        ),
      };
    }
    if (!has()) {
      // A detached checkout, as a long check's often is, names no branch: then any of origin's may hold the commit.
      const what = s.branch || "+refs/heads/*:refs/remotes/origin/*";
      const f = run(["git", "fetch", "--quiet", "origin", what], s.root);
      if (!f.ok && !has())
        return {
          ok: false,
          said: `it could not fetch from origin: ${tail(f.text)}`,
        };
    }
    if (!has())
      return {
        ok: false,
        said: "the commit is not on origin: push the branch first",
      };
    mkdirSync(dirname(s.dir), { recursive: true });
    const add = run(
      ["git", "worktree", "add", "--detach", "--quiet", s.dir, s.commit],
      s.root,
    );
    if (!add.ok) return { ok: false, said: tail(add.text) };
    if (existsSync(join(s.dir, "bun.lock"))) {
      const r = run([process.execPath, "install", "--frozen-lockfile"], s.dir);
      if (!r.ok)
        return { ok: false, said: `bun install failed: ${tail(r.text)}` };
    }
    return { ok: true, said: "" };
  };
  let a: Omit<Answer, "platform">;
  try {
    a = work();
  } catch (e) {
    a = { ok: false, said: String(e) };
  }
  // Not `process.platform`: a built fleetctl has its own system's name written there, and this text runs elsewhere.
  const platform = process.getBuiltinModule("node:os").platform();
  console.log(mark + JSON.stringify({ ...a, platform }));
}

/** The machine did not take the call: it is off, or went away. */
class NotReached extends Error {}

const firstLine = (r: Ran): string =>
  `${r.err}\n${r.out}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? `it ended with ${r.code}`;

/** Where the project is on another machine; undefined when it has none. */
async function rootOn(
  fleet: ServicesFleet,
  machine: string,
  project: string,
): Promise<string | undefined> {
  const r = await fleet.fleetctl(machine, ["spacedock", "ls", "--json"], {
    timeoutMs: 60_000,
  });
  if (r.code === 124 || r.code === 126) throw new NotReached(firstLine(r));
  if (r.code !== 0) throw new Error(firstLine(r));
  const all = JSON.parse(r.out) as {
    name: string;
    path: string;
    exists: boolean;
  }[];
  return all.find(
    (d) => d.exists && d.name.toLowerCase() === project.toLowerCase(),
  )?.path;
}

/**
 * The full path of a machine's bun when it is not in the PATH its programs are started with (on a Mac the system folders
 * alone): where bun's installer puts it, else where fleetctl looks for a machine's programs. Only looks.
 */
async function bunOn(
  fleet: ServicesFleet,
  machine: string,
  root: string,
): Promise<string | undefined> {
  const r = await fleet.run(
    machine,
    shellArgv(
      root.startsWith("/") ? "Linux" : "Windows",
      `b="$HOME/.bun/bin/bun"; [ -x "$b" ] || b=$(command -v bun) || exit 1; printf '%s\\n' "$b"`,
      `$b = Join-Path $env:USERPROFILE '.bun\\bin\\bun.exe'; if (Test-Path -LiteralPath $b) { [Console]::Out.Write($b); exit 0 }; ${windowsWhichScript("bun")}`,
    ),
    { timeoutMs: 30_000 },
  );
  // A login shell's start files may print lines of their own first.
  const path = r.out.trim().split(/\r?\n/).at(-1) ?? "";
  return r.code === 0 && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(path)
    ? path
    : undefined;
}

/** The pass in a machine's own words, when it is one of this commit and of every one of these files. */
function passIn(
  text: string,
  machine: string,
  o: { commit: string; files: string[] },
): MachineResult | undefined {
  try {
    const r = JSON.parse(text) as MachineResult;
    return r.commit === o.commit &&
      r.machine === machine &&
      r.state === "passed" &&
      r.failed.length === 0 &&
      r.ran !== undefined &&
      o.files.every((f) => r.files.includes(f))
      ? r
      : undefined;
  } catch {
    return undefined;
  }
}

async function runOn(
  fleet: ServicesFleet,
  machine: { name: string; here: boolean },
  root: string,
  project: string,
  o: { commit: string; branch: string; files: string[] },
): Promise<MachineResult> {
  const slash = root.replaceAll("\\", "/");
  const unique = `${process.pid}-${Date.now().toString(36)}`;
  const dir = `${slash}/.fleet/new-tests/${o.commit.slice(0, 12)}-${unique}`;
  const own = `${slash}/.fleet/new-tests/results/${o.commit}/${resultName(machine.name)}`;
  let bun = "bun";
  const step = async (
    name: Step["step"],
    file = "",
    text = "",
  ): Promise<Answer> => {
    const s: Step = {
      step: name,
      root: slash,
      dir,
      commit: o.commit,
      branch: o.branch,
      file,
      text,
      limitMs: INNER_MS,
    };
    const start = () =>
      fleet.run(machine.name, [bun, "-"], {
        input: `(${there.toString()})(${JSON.stringify(s)}, ${JSON.stringify(MARK)});\n`,
        timeoutMs: STEP_MS,
      });
    let r = await start();
    // The program was not started, so nothing of the step has run yet.
    if (bun === "bun" && r.code === 126 && r.err.includes("spawn_failed")) {
      const found = await bunOn(fleet, machine.name, slash);
      if (found !== undefined) {
        bun = found;
        r = await start();
      }
    }
    const line = r.out
      .split(/\r?\n/)
      .filter((l) => l.startsWith(MARK))
      .at(-1);
    if (line !== undefined)
      return JSON.parse(line.slice(MARK.length)) as Answer;
    // The same code says "gone" and "no such program": a machine that still answers was reached.
    if (!machine.here && (r.code === 124 || r.code === 126))
      await rootOn(fleet, machine.name, project);
    throw new Error(firstLine(r));
  };
  if (!machine.here) {
    const a = await step("ask", own);
    const pass = a.ok ? passIn(a.said, machine.name, o) : undefined;
    if (pass !== undefined) return pass;
  }
  try {
    const copy = await step("copy");
    if (!copy.ok) throw new Error(copy.said);
    const failed: MachineResult["failed"] = [];
    const ran: Record<string, string[]> = {};
    for (const file of o.files) {
      const a = await step("test", file);
      ran[file] = [...testCases(a.xml ?? "")]
        .filter(([, ended]) => ended === "passed")
        .map(([name]) => name);
      if (!a.ok) failed.push({ file, said: a.said, tests: a.tests ?? [] });
    }
    const result: MachineResult = {
      at: new Date().toISOString(),
      commit: o.commit,
      machine: machine.name,
      platform: copy.platform,
      state: failed.length === 0 ? "passed" : "failed",
      files: o.files,
      ran,
      failed,
    };
    // A pass it could not keep is still one: the files are run there again the next time.
    if (!machine.here && result.state === "passed")
      await step("keep", own, `${JSON.stringify(result, null, 1)}\n`).catch(
        () => {},
      );
    return result;
  } finally {
    await step("remove").catch(() => {});
  }
}

// ---------------------------------------------------------------------------

const failLines = (r: MachineResult): string[] =>
  r.failed.map(
    (f) =>
      `${f.file} fails on ${r.machine} (${SYSTEMS[r.platform] ?? r.platform}): ${f.said}`,
  );

const failedTests = (r: MachineResult): string[] =>
  r.failed.flatMap((f) =>
    (f.tests?.length ? f.tests : [f.said]).map(
      (t) => `${f.file} > ${t} (on ${r.machine})`,
    ),
  );

/**
 * Run the new and changed test files of the commit of `checkout` on every machine that has not run them yet. Undefined
 * when there is nothing to run: outside git, no such file, or a project without the long check.
 */
export async function newTestsEverywhere(
  checkout: string,
  o: EverywhereOptions = {},
): Promise<Everywhere | undefined> {
  const head = o.commit ?? "HEAD";
  const commit = git(checkout, ["rev-parse", "--verify", "--quiet", head]);
  const common = git(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (commit === undefined || common === undefined) return undefined;
  const files = changedTestFiles(checkout, commit);
  if (files.length === 0 || !hasLongCheck(checkout, commit)) return undefined;
  const root = dirname(common);
  const kept = resultsOf(root, commit);
  const bad = kept.filter((r) => r.state === "failed");
  const all: Everywhere = {
    commit,
    files,
    passed: [],
    lines: [],
    failures: [],
    unrun: [],
  };
  const problems: string[] = [];
  if (bad.length > 0 && o.again !== true) {
    problems.push(...bad.flatMap(failLines));
    all.failures = bad.flatMap(failedTests);
  } else {
    const { openFleet } = await import("./services-fleet.ts");
    const { sameFolder } = await import("./clones.ts");
    const fleet = await (o.open ?? (() => openFleet(getFleetHome())))();
    try {
      // This machine's own pass stands here; every other machine is asked for its own (runOn).
      all.passed = kept
        .filter((r) => r.state === "passed" && r.machine === fleet.here)
        .map((r) => r.machine);
      const project =
        listSpacedocks().find((d) => sameFolder(d.path, root))?.name ??
        repoName(root);
      // A named commit may not be the checkout's branch: then any of origin's branches may hold it.
      const branch =
        o.commit !== undefined
          ? ""
          : (git(checkout, ["symbolic-ref", "--quiet", "--short", "HEAD"]) ??
            "");
      const waiting = fleet.machines.filter(
        (m) => !all.passed.includes(m.name),
      );
      // The other machines take the commit from origin.
      let unpushed: string | undefined;
      if (
        o.push !== false &&
        branch.startsWith(BERTH_BRANCH_PREFIX) &&
        waiting.some((m) => !m.here && m.away === undefined)
      ) {
        const { pushBranches } = await import("./berth-push.ts");
        const { notForPush } = await import("./dereg-stop.ts");
        unpushed = notForPush(checkout, [branch]).get(branch);
        if (unpushed === undefined) {
          const p = await pushBranches(checkout, [branch]);
          if ("error" in p) unpushed = p.error;
          else if ("skipped" in p) unpushed = p.skipped;
        }
      }
      await Promise.all(
        waiting.map(async (m) => {
          const skip = (why: string) => {
            all.lines.push(`${m.name}: not reached, skipped (${why})`);
          };
          if (m.away !== undefined) return skip(m.away);
          if (!m.here && unpushed !== undefined)
            return skip(`the branch could not be pushed: ${unpushed}`);
          try {
            const at = m.here ? root : await rootOn(fleet, m.name, project);
            if (at === undefined) {
              all.lines.push(`${m.name}: has no copy of this project, skipped`);
              return;
            }
            const r = await runOn(fleet, m, at, project, {
              commit,
              branch,
              files,
            });
            keep(root, r);
            if (r.state === "passed") all.passed.push(m.name);
            else {
              problems.push(...failLines(r));
              all.failures.push(...failedTests(r));
            }
          } catch (e) {
            const why = e instanceof Error ? e.message : String(e);
            if (e instanceof NotReached) skip(why);
            else all.unrun.push(`${m.name} could not run them: ${why}`);
          }
        }),
      );
    } finally {
      fleet.close();
    }
  }
  all.passed.sort();
  all.lines.sort();
  problems.push(...all.unrun);
  if (problems.length > 0)
    all.refusal = [
      `the branch's new and changed test files do not pass on every machine (commit ${commit.slice(0, 7)}):`,
      ...problems.sort(),
      ...all.lines,
    ].join("\n");
  return all;
}

/**
 * Why a long check of `checkout` may not start; undefined when it may. What has not run for the commit runs now.
 * `outcome` is what the whole test keeps on record in place of a run: the red tests by name, and always a line that it
 * did not start, which no failure of the default branch excuses.
 */
export async function longCheck(
  checkout: string,
  o: EverywhereOptions = {},
): Promise<
  | { refusal: string; outcome: { failures: string[]; unnamed: string[] } }
  | undefined
> {
  const r = await newTestsEverywhere(checkout, o);
  if (r?.refusal === undefined) return undefined;
  return {
    refusal: `the long check does not start: ${r.refusal}\nMend it and commit, or run them again: bun run test:targeted --everywhere`,
    outcome: {
      failures: r.failures.sort(),
      unnamed: [
        "the whole test did not start: its new and changed test files do not pass on every machine",
        ...r.unrun,
      ],
    },
  };
}

/** The words of `longCheck` alone. */
export const longCheckRefusal = async (
  checkout: string,
  o: EverywhereOptions = {},
): Promise<string | undefined> => (await longCheck(checkout, o))?.refusal;
