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
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mains } from "./accepted-commit.ts";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { getFleetHome, listSpacedocks, repoName } from "./fleet-home.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { writeAtomic } from "./rename-over.ts";
import type { Ran, ServicesFleet } from "./services-fleet.ts";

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
export function changedTestFiles(checkout: string): string[] {
  let best: { base: string; ahead: number } | undefined;
  // This machine's default branch may be behind origin's: the nearer fork point is the branch's own.
  for (const m of mains(checkout)) {
    const base = forkPoint(checkout, m, "HEAD");
    if (base === undefined) continue;
    const ahead = Number(
      git(checkout, ["rev-list", "--count", `${base}..HEAD`]) ?? "NaN",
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
    "HEAD",
  ]);
  return (out ?? "").split(/\r?\n/).filter((f) => TEST_FILE.test(f));
}

/** Whether the commit's own whole test is test-all, the long check this stands before. */
function hasLongCheck(checkout: string): boolean {
  try {
    const p = JSON.parse(
      git(checkout, ["show", "HEAD:package.json"]) ?? "{}",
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

export function keep(root: string, r: MachineResult): void {
  const name = `${r.machine.replace(/[^\w.-]/g, "_")}.json`;
  // Two checks of one commit may keep it at once: each writes under a temporary name of its own.
  writeAtomic(
    join(resultsDir(root, r.commit), name),
    `${JSON.stringify(r, null, 1)}\n`,
  );
}

// ---------------------------------------------------------------------------
// What runs on each machine

interface Step {
  step: "copy" | "test" | "remove";
  root: string;
  dir: string;
  commit: string;
  branch: string;
  file: string;
  limitMs: number;
}
interface Answer {
  ok: boolean;
  said: string;
  tests?: string[];
  platform: string;
}
const MARK = "@@new-tests@@";

/**
 * The program a machine's bun reads from its input, so nothing has to be installed there first and no shell reads a
 * path. It is handed over as text, so it uses nothing of this file and imports nothing by a statement.
 */
function there(s: Step, mark: string): void {
  const { spawnSync } = process.getBuiltinModule("node:child_process");
  const { existsSync, mkdirSync, rmSync } = process.getBuiltinModule("node:fs");
  const { dirname, join } = process.getBuiltinModule("node:path");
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
  const work = (): { ok: boolean; said: string; tests?: string[] } => {
    if (s.step === "remove") {
      run(["git", "worktree", "remove", "--force", s.dir], s.root);
      rmSync(s.dir, { recursive: true, force: true, maxRetries: 5 });
      run(["git", "worktree", "prune"], s.root);
      return { ok: true, said: "" };
    }
    if (s.step === "test") {
      const r = run(
        [process.execPath, "test", "--timeout", "120000", `./${s.file}`],
        s.dir,
      );
      if (r.ok) return { ok: true, said: "" };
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
  let a: { ok: boolean; said: string; tests?: string[] };
  try {
    a = work();
  } catch (e) {
    a = { ok: false, said: String(e) };
  }
  console.log(mark + JSON.stringify({ ...a, platform: process.platform }));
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
  const step = async (name: Step["step"], file = ""): Promise<Answer> => {
    const s: Step = {
      step: name,
      root: slash,
      dir,
      commit: o.commit,
      branch: o.branch,
      file,
      limitMs: INNER_MS,
    };
    const r = await fleet.run(machine.name, ["bun", "-"], {
      input: `(${there.toString()})(${JSON.stringify(s)}, ${JSON.stringify(MARK)});\n`,
      timeoutMs: STEP_MS,
    });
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
  try {
    const copy = await step("copy");
    if (!copy.ok) throw new Error(copy.said);
    const failed: MachineResult["failed"] = [];
    for (const file of o.files) {
      const a = await step("test", file);
      if (!a.ok) failed.push({ file, said: a.said, tests: a.tests ?? [] });
    }
    return {
      at: new Date().toISOString(),
      commit: o.commit,
      machine: machine.name,
      platform: copy.platform,
      state: failed.length === 0 ? "passed" : "failed",
      files: o.files,
      failed,
    };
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
  const commit = git(checkout, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  const common = git(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (commit === undefined || common === undefined) return undefined;
  const files = changedTestFiles(checkout);
  if (files.length === 0 || !hasLongCheck(checkout)) return undefined;
  const root = dirname(common);
  const kept = resultsOf(root, commit);
  const bad = kept.filter((r) => r.state === "failed");
  const all: Everywhere = {
    commit,
    files,
    passed: kept.filter((r) => r.state === "passed").map((r) => r.machine),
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
      const project =
        listSpacedocks().find((d) => sameFolder(d.path, root))?.name ??
        repoName(root);
      const branch =
        git(checkout, ["symbolic-ref", "--quiet", "--short", "HEAD"]) ?? "";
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
        const p = await pushBranches(checkout, [branch]);
        if ("error" in p) unpushed = p.error;
        else if ("skipped" in p) unpushed = p.skipped;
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
