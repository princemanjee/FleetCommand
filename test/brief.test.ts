import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX } from "../src/berth.ts";
import { berthOf, renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import type { Plan, PlanItem } from "../src/plan-store.ts";

// Each command asks git for the repository root, which is slow on a loaded machine.
setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-brief-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fixtureFile = join(import.meta.dir, "fixtures", "plan-sample.json");
const FIXTURE = JSON.parse(readFileSync(fixtureFile, "utf8")) as Plan;
const TASK = "P1.SS1.SH2.T1";
const task = FIXTURE.items.find((i) => i.id === TASK) as PlanItem;
const DEFAULT_CHARTER = parseCharter("schema_version = 1\n");

// The acceptance of plan task 43: the same input gives byte-identical text on Windows and
// on macOS. The snapshots below are that pin: they hold no path of the running machine,
// and this very file runs on both systems through verify:sectors.
const BUILD_SNAPSHOT = `Commander's brief: P1.SS1.SH2.T1 (build)

Task
  You are to build this task; the work ships from your berth.
  id: P1.SS1.SH2.T1
  title: Build the tool
  priority: high
  status: backlog
  depends on: Record the decisions (P1.SS1.SH1.T1)
  Build it. Done when: it runs.

Rules
  berth: .fleet/spacedock/cmd-P1.SS1.SH2.T1 on branch fleet/cmd/P1.SS1.SH2.T1
  merge: fast-forward
  harness: claude-code
  shell: none
  budget: none
  route: none
  commit: commit on your branch at each working step (WIP commits are fine), not only at the end
    every fleetctl report pushes your branch to origin; never leave work uncommitted
  If you cannot establish something, say so with \`fleetctl report unknown\`; a guess reported as fact is a failure.

Reporting  (run from the berth)
  fleetctl report working "what you are doing"
  fleetctl report needs-decision "the question" --key <slug> --option "<text>" --reason "<why>" --option "<text>" --reason "<why>" --recommend <number> [--multi] [--category taste|money|application|destructive|outside]
    A decision gives 2 to 4 options, each with its own --reason; --recommend marks the option(s) you advise; add --multi when more than one may be chosen.
    Give --category when it is about taste, money, submitting an application, a destructive or irreversible step, or something outside the ask: only the owner answers those.
  fleetctl report unknown "what you could not establish" --key <slug> [--step "<what would settle it>"]
  fleetctl report blocked "what is stuck" --key <slug>
  fleetctl report paused "what you are waiting for"
  fleetctl report resolved "what closed it" --key <slug>
  fleetctl proof run  (runs the try-it commands and keeps what they said; --command "<command>" adds a test of your own; commit first)
  fleetctl report done "what you delivered" --proof .fleet/proof/P1.SS1.SH2.T1.json
  fleetctl report failed "what went wrong"
  fleetctl inbox list P1.SS1.SH2.T1

Definition of done
  The task's description says what done means for this task; meet it.
  The work is committed on the berth's branch. Before done, run only the test files that cover the lines you changed (at most 15 files, one run at a time; say which in your report), then the lint and the type check; all pass.
  A run of more than 5 test files waits its turn in the machine's test queue. Do not run the project's whole check yourself: the landing runs it once, on your branch combined with the default branch.
  Report done with its proof and a line that says what you delivered.
`;

const SCOUT_SNAPSHOT = `Commander's brief: P1.SS1.SH2.T1 (scout)

Task
  You are to scout this task; answer it and report back, shipping no code.
  id: P1.SS1.SH2.T1
  title: Build the tool
  priority: high
  status: backlog
  depends on: Record the decisions (P1.SS1.SH1.T1)
  Build it. Done when: it runs.

Rules
  berth: .fleet/spacedock/cmd-P1.SS1.SH2.T1 on branch fleet/cmd/P1.SS1.SH2.T1
  merge: fast-forward
  harness: claude-code
  shell: none
  budget: none
  route: none
  commit: commit on your branch at each working step (WIP commits are fine), not only at the end
    every fleetctl report pushes your branch to origin; never leave work uncommitted
  If you cannot establish something, say so with \`fleetctl report unknown\`; a guess reported as fact is a failure.

Reporting  (run from the berth)
  fleetctl report working "what you are doing"
  fleetctl report needs-decision "the question" --key <slug> --option "<text>" --reason "<why>" --option "<text>" --reason "<why>" --recommend <number> [--multi] [--category taste|money|application|destructive|outside]
    A decision gives 2 to 4 options, each with its own --reason; --recommend marks the option(s) you advise; add --multi when more than one may be chosen.
    Give --category when it is about taste, money, submitting an application, a destructive or irreversible step, or something outside the ask: only the owner answers those.
  fleetctl report unknown "what you could not establish" --key <slug> [--step "<what would settle it>"]
  fleetctl report blocked "what is stuck" --key <slug>
  fleetctl report paused "what you are waiting for"
  fleetctl report resolved "what closed it" --key <slug>
  fleetctl report done "what you delivered"
  fleetctl report failed "what went wrong"
  fleetctl inbox list P1.SS1.SH2.T1

Definition of done
  The task's description says what to scout; answer it.
  Leave your notes on the berth's branch where the task says.
  Report done with a line that says what you found.
`;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A throwaway git repository, commissioned unless told otherwise. */
function sampleRepo(commissioned = true): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  if (commissioned) commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

interface Run {
  code: number;
  out: string[];
  err: string[];
}

async function fleetctl(args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

async function ok(args: string[]): Promise<string[]> {
  const r = await fleetctl(args);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  return r.out;
}

const brief = (repo: string, ...rest: string[]) =>
  fleetctl(["brief", "render", "--root", repo, ...rest]);

describe("the pinned snapshots", () => {
  test("the build brief is byte-identical for the same input", () => {
    const a = renderBrief({
      kind: "build",
      plan: FIXTURE,
      item: task,
      charter: DEFAULT_CHARTER,
    });
    const again = renderBrief({
      kind: "build",
      plan: structuredClone(FIXTURE),
      item: structuredClone(task),
      charter: parseCharter("schema_version = 1\n"),
    });
    expect(a).toBe(again);
    expect(a).toBe(BUILD_SNAPSHOT);
  });

  test("the scout brief is byte-identical for the same input", () => {
    const a = renderBrief({
      kind: "scout",
      plan: FIXTURE,
      item: task,
      charter: DEFAULT_CHARTER,
    });
    const again = renderBrief({
      kind: "scout",
      plan: structuredClone(FIXTURE),
      item: structuredClone(task),
      charter: parseCharter("schema_version = 1\n"),
    });
    expect(a).toBe(again);
    expect(a).toBe(SCOUT_SNAPSHOT);
  });

  test("the snapshots hold no path of the running machine", () => {
    for (const text of [BUILD_SNAPSHOT, SCOUT_SNAPSHOT]) {
      expect(text.includes("\\")).toBe(false);
      expect(text).not.toMatch(/^[A-Za-z]:[\\/]/m);
      expect(text).not.toContain("/Users/");
      expect(text).not.toContain("/home/");
      expect(text).not.toContain("AppData");
    }
  });
});

describe("the charter fills the rules", () => {
  test("charter values fill the rules; the berth is the charter's location forward-slash", () => {
    const charter = parseCharter(
      [
        "schema_version = 1",
        'name = "Testdock"',
        'ship.default_shell = "bash"',
        "ship.default_budget_usd = 25",
        'merge.policy = "squash"',
        'routes.commander = "claude-opus"',
        "[berth]",
        'location = "W:/berths/"',
        "",
      ].join("\n"),
    );
    const text = renderBrief({
      kind: "build",
      plan: FIXTURE,
      item: task,
      charter,
    });
    expect(text).toContain("  merge: squash");
    expect(text).toContain("  harness: claude-code");
    expect(text).toContain("  shell: bash");
    expect(text).toContain("  budget: 25 USD");
    expect(text).toContain("  route: claude-opus");
    // The expectation is built with the same helper the code uses, so it holds on every system.
    expect(text).toContain(
      `  berth: ${berthOf(charter, TASK)} on branch ${BERTH_BRANCH_PREFIX}${TASK}`,
    );
    expect(berthOf(charter, TASK)).toBe("W:/berths/cmd-P1.SS1.SH2.T1");
  });

  test("a Windows-spelled berth location is rendered forward-slash", () => {
    const charter = parseCharter(
      'schema_version = 1\n[berth]\nlocation = "W:\\\\berths"\n',
    );
    const text = renderBrief({
      kind: "build",
      plan: FIXTURE,
      item: task,
      charter,
    });
    expect(text).toContain(
      `  berth: ${berthOf(charter, TASK)} on branch ${BERTH_BRANCH_PREFIX}${TASK}`,
    );
    expect(berthOf(charter, TASK)).toBe("W:/berths/cmd-P1.SS1.SH2.T1");
  });

  test("an empty after is no dependency; a task without a description omits the line", () => {
    const plan = structuredClone(FIXTURE);
    const t1 = plan.items.find((i) => i.id === TASK) as PlanItem;
    const text = renderBrief({
      kind: "build",
      plan,
      item: { ...t1, after: [], desc: "" },
      charter: DEFAULT_CHARTER,
    });
    expect(text).toContain("  depends on: none\n\nRules");
    const done = renderBrief({
      kind: "scout",
      plan,
      item: t1,
      charter: DEFAULT_CHARTER,
    });
    expect(done).not.toBe(text);
  });
});

describe("through the command line", () => {
  test("brief render prints the pinned text, build by default and scout on request", async () => {
    const repo = sampleRepo();
    await ok(["plan", "import", "--root", repo, fixtureFile]);
    expect(
      await ok(["brief", "render", "--root", repo, "--task", TASK]),
    ).toEqual(BUILD_SNAPSHOT.replace(/\n$/, "").split("\n"));
    expect(
      await ok([
        "brief",
        "render",
        "--root",
        repo,
        "--task",
        TASK,
        "--kind",
        "scout",
      ]),
    ).toEqual(SCOUT_SNAPSHOT.replace(/\n$/, "").split("\n"));
  });

  test("the charter's berth location shows in the rendered brief", async () => {
    const repo = sampleRepo();
    await ok(["plan", "import", "--root", repo, fixtureFile]);
    const ops = join(repo, ".fleet", "ops.toml");
    writeFileSync(
      ops,
      'schema_version = 1\n[berth]\nlocation = "C:/berths/"\n',
    );
    const out = await ok(["brief", "render", "--root", repo, "--task", TASK]);
    const charter = parseCharter(readFileSync(ops, "utf8"));
    expect(out).toContain(
      `  berth: ${berthOf(charter, TASK)} on branch ${BERTH_BRANCH_PREFIX}${TASK}`,
    );
  });

  test("errors name what is wrong and exit 1", async () => {
    const plain = sampleRepo(false);
    expect((await brief(plain, "--task", TASK)).code).toBe(1);
    expect((await brief(plain, "--task", TASK)).err[0]).toContain(
      "run fleetctl commission first",
    );

    const repo = sampleRepo();
    expect((await brief(repo, "--task", TASK)).err[0]).toContain(
      "no plan in this repository yet",
    );
    await ok(["plan", "import", "--root", repo, fixtureFile]);
    expect((await brief(repo, "--task", "P9")).err[0]).toContain(
      "no such item: P9",
    );
    expect((await brief(repo, "--task", "P1")).err[0]).toContain(
      "P1 is an epic, not a task",
    );
    expect(
      (await brief(repo, "--task", TASK, "--kind", "yolo")).err[0],
    ).toContain('--kind: expected one of "build", "scout"');
    expect((await brief(repo)).err[0]).toContain("--task needs the task's id");
    expect((await brief(repo, "--nope")).err[0]).toContain(
      "unknown option --nope",
    );

    const bad = sampleRepo();
    await ok(["plan", "import", "--root", bad, fixtureFile]);
    writeFileSync(
      join(bad, ".fleet", "ops.toml"),
      'schema_version = 1\n[merge]\npolicy = "yolo"\n',
    );
    const r = await brief(bad, "--task", TASK);
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain('merge.policy: expected one of "fast-forward"');

    const noVerb = await fleetctl(["brief"]);
    expect(noVerb.code).toBe(1);
    expect(noVerb.err[0]).toBe(
      "Usage: fleetctl brief render --task <id> [--kind build|scout] [--root <path>]",
    );
  });
});
