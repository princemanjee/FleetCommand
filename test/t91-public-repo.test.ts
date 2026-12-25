// Task P8.SS1.SH1.T91: the owner's plan and decisions never go to a public repository. In a repository whose origin
// is public (or not known to be private) `.fleet-plan/` and `.fleet-decisions/` are kept out of git, never committed,
// never pushed, and shared between the machines another way; a private repository keeps T84/T90's behaviour.
import {
  afterAll,
  afterEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pushBranches } from "../src/berth-push.ts";
import { main } from "../src/cli.ts";
import { commitDecisions, type DecisionRecord } from "../src/decision-files.ts";
import { pushDecisions } from "../src/decision-push.ts";
import { serializeShared, sharedPlanPath } from "../src/plan-share.ts";
import type { Plan } from "../src/plan-store.ts";
import {
  folderSide,
  pairBasePath,
  pickDecision,
  shareWithOther,
} from "../src/private-share.ts";
import {
  githubSlug,
  keepOutOfGit,
  publicPushProblem,
  repoVisibility,
} from "../src/repo-visibility.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t91-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const saved = process.env.FLEETCTL_REPO_VISIBILITY;
afterEach(() => {
  process.env.FLEETCTL_REPO_VISIBILITY = saved;
});
function visibility(v: "public" | "private" | "unknown"): void {
  process.env.FLEETCTL_REPO_VISIBILITY = v;
}

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: gitEnv,
  });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

let n = 0;
/** A bare origin and a clone of it on main with one commit pushed. */
function repo(): { origin: string; dir: string } {
  const root = join(base, `r${n++}`);
  mkdirSync(root);
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  const dir = join(root, "work");
  git(root, "clone", "-q", origin, dir);
  git(dir, "checkout", "-q", "-B", "main");
  writeFileSync(join(dir, "README.md"), "hi\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  git(dir, "push", "-q", "-u", "origin", "main");
  return { origin, dir };
}

function decision(
  id: string,
  state: DecisionRecord["state"],
  over: Partial<DecisionRecord> = {},
): DecisionRecord {
  return {
    id,
    origin: "P1.SS1.SH1.T1",
    origin_title: "t",
    title: id,
    prompt: "which?",
    options: [{ text: "a" }, { text: "b" }],
    reasons: ["", ""],
    state,
    held_on: "pc",
    ...over,
  } as DecisionRecord;
}

function writeDecision(dir: string, r: DecisionRecord): void {
  mkdirSync(join(dir, ".fleet-decisions"), { recursive: true });
  writeFileSync(
    join(dir, ".fleet-decisions", `${r.id}.json`),
    `${JSON.stringify(r, null, 1)}\n`,
  );
}

describe("T91: which repositories are private", () => {
  test("GitHub remotes in every form name owner/repo; others name nothing", () => {
    expect(githubSlug("https://github.com/princemanjee/FleetCommand.git")).toBe(
      "princemanjee/FleetCommand",
    );
    expect(githubSlug("git@github.com:o/r.git")).toBe("o/r");
    expect(githubSlug("ssh://git@github.com/o/r")).toBe("o/r");
    expect(githubSlug("https://gitlab.com/o/r.git")).toBeUndefined();
    expect(githubSlug("/some/folder/origin.git")).toBeUndefined();
  });

  test("only a GitHub repository GitHub says is private counts as private", () => {
    const { dir } = repo();
    const env = {};
    // A folder remote: unknown, so treated as public.
    expect(repoVisibility(dir, { env, ask: () => "private" })).toBe("unknown");
    git(dir, "remote", "set-url", "origin", "https://github.com/o/r.git");
    expect(repoVisibility(dir, { env, ask: () => "public" })).toBe("public");
    expect(repoVisibility(dir, { env, ask: () => "unknown" })).toBe("unknown");
    let asked = 0;
    const ask = () => {
      asked++;
      return "private" as const;
    };
    expect(repoVisibility(dir, { env, ask })).toBe("private");
    // A private answer is kept a while; not asked again.
    expect(repoVisibility(dir, { env, ask })).toBe("private");
    expect(asked).toBe(1);
    git(dir, "remote", "remove", "origin");
    expect(repoVisibility(dir, { env, ask })).toBe("unknown");
  });
});

describe("T91: a public repository keeps the plan and decisions out of git", () => {
  test("nothing is committed; both folders are ignored; tracked files are untracked but stay on disk", () => {
    const { dir } = repo();
    // As FleetCommand was: decision and plan files already committed by T84/T90.
    writeDecision(dir, decision("P1.SS1.SH1.T1.D1", "open"));
    mkdirSync(join(dir, ".fleet-plan"));
    writeFileSync(join(dir, ".fleet-plan", "plan.json"), "{}\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "old T90 commit");
    const before = git(dir, "rev-parse", "HEAD");
    writeDecision(dir, decision("P1.SS1.SH1.T1.D2", "answered"));
    visibility("public");
    const c = commitDecisions(dir);
    expect(c.committed).toBe(false);
    expect(c.line).toStartWith("kept out of git");
    expect(git(dir, "rev-parse", "HEAD")).toBe(before);
    expect(git(dir, "ls-files", "--", ".fleet-plan", ".fleet-decisions")).toBe(
      "",
    );
    expect(
      git(
        dir,
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        ".fleet-plan",
        ".fleet-decisions",
      ),
    ).not.toContain("??");
    expect(
      existsSync(join(dir, ".fleet-decisions", "P1.SS1.SH1.T1.D1.json")),
    ).toBe(true);
    expect(
      existsSync(join(dir, ".fleet-decisions", "P1.SS1.SH1.T1.D2.json")),
    ).toBe(true);
    const exclude = readFileSync(join(dir, ".git", "info", "exclude"), "utf8");
    expect(exclude).toContain("/.fleet-plan/");
    expect(exclude).toContain("/.fleet-decisions/");
    // Said once only.
    keepOutOfGit(dir);
    expect(readFileSync(join(dir, ".git", "info", "exclude"), "utf8")).toBe(
      exclude,
    );
  });

  test("`fleetctl hold commit` in a public repository commits and pushes nothing and exits 0", async () => {
    const { origin, dir } = repo();
    visibility("public");
    writeDecision(dir, decision("P1.SS1.SH1.T1.D1", "open"));
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      ["hold", "commit", "--root", dir],
      (l: string) => out.push(l),
      (l: string) => err.push(l),
    );
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("kept out of git");
    expect(git(origin, "ls-tree", "-r", "--name-only", "main")).toBe(
      "README.md",
    );
  });

  test("a private repository keeps T84/T90: committed and pushed", () => {
    const { origin, dir } = repo();
    visibility("private");
    writeDecision(dir, decision("P1.SS1.SH1.T1.D1", "open"));
    expect(commitDecisions(dir).committed).toBe(true);
    expect(pushDecisions(dir).line).toBe("pushed to origin/main");
    expect(git(origin, "ls-tree", "-r", "--name-only", "main")).toContain(
      ".fleet-decisions/P1.SS1.SH1.T1.D1.json",
    );
  });
});

describe("T91: no push carries the plan or decisions to a public origin", () => {
  function carrying(): { origin: string; dir: string; tip: string } {
    const { origin, dir } = repo();
    writeDecision(dir, decision("P1.SS1.SH1.T1.D1", "open"));
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "Decisions: P1.SS1.SH1.T1.D1");
    return { origin, dir, tip: git(dir, "rev-parse", "HEAD") };
  }

  test("the check: refused when public or unknown, allowed when private or when nothing is carried", () => {
    const { dir } = carrying();
    expect(
      publicPushProblem(dir, ["HEAD"], "origin", {
        env: {},
        ask: () => "public",
      }),
    ).toContain("never go to a public repository");
    visibility("unknown");
    expect(publicPushProblem(dir, ["HEAD"])).toContain(
      "not known to be private",
    );
    visibility("private");
    expect(publicPushProblem(dir, ["HEAD"])).toBeUndefined();
    visibility("public");
    expect(publicPushProblem(dir, ["HEAD~1"])).toBeUndefined();
    // Removing them in a new commit still leaves them in the commits being pushed.
    git(dir, "rm", "-r", "-q", ".fleet-decisions");
    git(dir, "commit", "-q", "-m", "drop");
    expect(publicPushProblem(dir, ["HEAD"])).toContain("P1.SS1.SH1.T1.D1.json");
  });

  test("the decisions push and a berth's push are refused; origin is unchanged", async () => {
    const { origin, dir } = carrying();
    visibility("public");
    const before = git(origin, "rev-parse", "main");
    expect(pushDecisions(dir).line).toContain(
      "never go to a public repository",
    );
    const r = await pushBranches(dir, ["main"]);
    expect("error" in r && r.error).toContain(
      "never go to a public repository",
    );
    expect(git(origin, "rev-parse", "main")).toBe(before);
  });
});

describe("T91: the plan and decisions shared another way", () => {
  test("decisions go to the side that lacks them or holds them at an earlier state", async () => {
    const { dir: here } = repo();
    const there = join(base, `there${n++}`);
    writeDecision(
      here,
      decision("P1.SS1.SH1.T1.D1", "answered", {
        answer: { option: "a", at: "2026-12-08T05:00:00Z" },
      } as never),
    );
    writeDecision(here, decision("P1.SS1.SH1.T1.D2", "open"));
    writeDecision(there, decision("P1.SS1.SH1.T1.D1", "open"));
    writeDecision(
      there,
      decision("P1.SS1.SH1.T1.D3", "deferred", { held_on: "mac" }),
    );
    const r = await shareWithOther(here, folderSide(there), { machine: "pc" });
    expect(r.here).toEqual(["P1.SS1.SH1.T1.D3"]);
    expect(r.there.sort()).toEqual(["P1.SS1.SH1.T1.D1", "P1.SS1.SH1.T1.D2"]);
    const read = (d: string, id: string) =>
      JSON.parse(
        readFileSync(join(d, ".fleet-decisions", `${id}.json`), "utf8"),
      ).state;
    expect(read(there, "P1.SS1.SH1.T1.D1")).toBe("answered");
    expect(read(there, "P1.SS1.SH1.T1.D2")).toBe("open");
    expect(read(here, "P1.SS1.SH1.T1.D3")).toBe("deferred");
    // Again: nothing left to move.
    const again = await shareWithOther(here, folderSide(there), {
      machine: "pc",
    });
    expect([again.here, again.there]).toEqual([[], []]);
  });

  test("the plan: both sides' changes merged against what the two last agreed, written to both", async () => {
    const { dir: here } = repo();
    mkdirSync(join(here, ".fleet", "ledger"), { recursive: true });
    const there = join(base, `there${n++}`);
    const lvl = (
      id: string,
      level: "epic" | "feature" | "sprint",
      parent: string | null,
    ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
    const task = (id: string, ref: number, title: string) => ({
      id,
      level: "task" as const,
      parent: "P1.SS1.SH1",
      title,
      status: "backlog" as const,
      desc: "",
      ref,
      after: [],
      priority: "normal" as const,
    });
    const plan = (tasks: ReturnType<typeof task>[]): Plan =>
      ({
        title: "t",
        project: "p",
        labels: {
          epic: "Planet",
          feature: "Space Station",
          sprint: "Ship",
          task: "Task",
          item: "Target",
        },
        items: [
          lvl("P1", "epic", null),
          lvl("P1.SS1", "feature", "P1"),
          lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
          ...tasks,
        ],
      }) as Plan;
    const t1 = task("P1.SS1.SH1.T1", 1, "one");
    const baseText = serializeShared(plan([t1]));
    // What this machine and the mac last agreed (task P10.SS1.SH1.T105: never this machine's own last write).
    writeFileSync(pairBasePath(here, "mac"), baseText);
    // This machine renamed T1; the other added T2.
    mkdirSync(join(here, ".fleet-plan"), { recursive: true });
    writeFileSync(
      sharedPlanPath(here),
      serializeShared(plan([{ ...t1, title: "one, renamed" }])),
    );
    mkdirSync(join(there, ".fleet-plan"), { recursive: true });
    writeFileSync(
      join(there, ".fleet-plan", "plan.json"),
      serializeShared(plan([t1, task("P1.SS1.SH1.T2", 2, "two")])),
    );
    const r = await shareWithOther(here, folderSide(there), {
      machine: "pc",
      otherName: "mac",
    });
    expect(r.plan).toBe("merged");
    const mine = readFileSync(sharedPlanPath(here), "utf8");
    expect(readFileSync(join(there, ".fleet-plan", "plan.json"), "utf8")).toBe(
      mine,
    );
    expect(mine).toContain("one, renamed");
    expect(mine).toContain("P1.SS1.SH1.T2");
    expect(
      (
        await shareWithOther(here, folderSide(there), {
          machine: "pc",
          otherName: "mac",
        })
      ).plan,
    ).toBe("same");
    expect(readFileSync(pairBasePath(here, "mac"), "utf8")).toBe(mine);
  });

  test("one state: a later answer wins, else the machine that held it", () => {
    const a = decision("X.D1", "answered", {
      answer: { option: "a", at: "2026-12-08T06:00:00Z" },
    } as never);
    const b = decision("X.D1", "answered", {
      answer: { option: "b", at: "2026-12-08T05:00:00Z" },
    } as never);
    expect(pickDecision(a, b, "pc")).toBe("here");
    expect(pickDecision(b, a, "pc")).toBe("there");
    const mine = decision("X.D2", "open", { held_on: "pc", prompt: "mine" });
    const theirs = decision("X.D2", "open", {
      held_on: "pc",
      prompt: "theirs",
    });
    expect(pickDecision(mine, theirs, "pc")).toBe("here");
    expect(pickDecision(mine, theirs, "mac")).toBe("there");
    expect(pickDecision(mine, { ...mine, held_on: "mac" }, "pc")).toBe("same");
  });
});
