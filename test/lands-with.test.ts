// Task P30.SS1.SH1.T126: work finished inside another Task's merge closes by itself in the plan. On 27 Dec 2026 five
// Tasks stood open though finished: `settleReviews` closed only a Task in review with a branch of its own on main. A
// Task can now be tied to the one that carries it (`task lands-with`), a merge that holds another Task's whole branch
// ties and closes that Task, and one that only looks finished is named to the First Mate once and never closed.
// A bare origin and a clone in a temporary folder stand in for the project.
// bun test test/lands-with.test.ts
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AutoUnblockDeps, autoUnblockPass } from "../src/auto-unblock.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { enqueueLanding, runLandQueue } from "../src/land.ts";
import { ledgerPath } from "../src/ledger.ts";
import { readOrigin } from "../src/origin-read.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { foldPlan } from "../src/plan-fold.ts";
import { mergePlans } from "../src/plan-merge.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import {
  acceptItem,
  moveItem,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
  rejectItem,
  setItem,
  setLandsWith,
} from "../src/plan-store.ts";
import {
  isAutomatic,
  MERGED_WORDS,
  settleReviews,
} from "../src/review-close.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-lands-with-")));
const fleetHome = join(base, "home");
const wasHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (wasHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = wasHome;
  rmSync(base, { recursive: true, force: true });
});

const A = "P1.SS1.SH1.T1";
const B = "P1.SS1.SH1.T2";
const C = "P1.SS1.SH1.T3";
const D = "P1.SS1.SH1.T4";
const E = "P1.SS1.SH1.T5";
const STARTED = "2026-01-01T00:00:00Z";
const branch = (t: string) => `fleet/cmd/${t}`;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

const task = (
  t: string,
  status: PlanItem["status"],
  more: Partial<PlanItem> = {},
): PlanItem => ({
  id: t,
  level: "task",
  parent: "P1.SS1.SH1",
  title: `Build part ${t.slice(-1)}`,
  status,
  desc: "",
  ref: Number(t.slice(-1)),
  after: [],
  started: STARTED,
  ...more,
});

/** A Task that was accepted, landed and is done. */
const landed = (t: string, more: Partial<PlanItem> = {}) =>
  task(t, "done", {
    accepted: { words: "good", at: "2026-01-02T00:00:00Z" },
    completed: "2026-01-02T00:00:00Z",
    ...more,
  });

function plan(...tasks: PlanItem[]): Plan {
  const lvl = (
    i: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id: i, level, parent, title: i, status: "doing" as const, desc: "" });
  return {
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
  };
}

let n = 0;
/** A made-up project: a bare origin and a clone, with the plan. The clone's folder. */
function project(...tasks: PlanItem[]): string {
  n++;
  const origin = join(base, `origin${n}.git`);
  const dir = join(base, `project${n}`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", dir);
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "remote", "add", "origin", origin);
  writeFileSync(join(dir, "README.md"), "x\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "-m", "start");
  git(dir, "push", "-q", "origin", "main");
  commission(dir, { fleetHome });
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    "schema_version = 1\nland = { auto = false }\n",
  );
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan(...tasks), null, 1)}\n`);
  return dir;
}

/** A commit of its own on the Task's branch, made from main (or carried on), pushed. Returns the commit. */
function build(dir: string, t: string, file = `${t}.txt`): string {
  const has =
    spawnSync("git", ["rev-parse", "-q", "--verify", branch(t)], { cwd: dir })
      .status === 0;
  git(dir, "checkout", "-q", ...(has ? [] : ["-b"]), branch(t));
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `${file} of ${t}`);
  const sha = git(dir, "rev-parse", "HEAD");
  git(dir, "push", "-q", "origin", branch(t));
  git(dir, "checkout", "-q", "main");
  return sha;
}

/** `from`'s branch taken into `into`'s, as when branches are joined; pushed. */
function joinBranch(dir: string, from: string, into: string): void {
  git(dir, "checkout", "-q", branch(into));
  git(dir, "merge", "-q", "--no-ff", "-m", `join ${from}`, branch(from));
  git(dir, "push", "-q", "origin", branch(into));
  git(dir, "checkout", "-q", "main");
}

/** The Task's branch merged into main here as the landing does it. Returns the merge commit. */
function mergeHere(dir: string, t: string): string {
  const words = `Merge ${branch(t)} into main`;
  git(dir, "merge", "-q", "--no-ff", "-m", words, branch(t));
  return git(dir, "rev-parse", "HEAD");
}

/** The same, pushed to origin. */
function land(dir: string, t: string): string {
  const merge = mergeHere(dir, t);
  git(dir, "push", "-q", "origin", "main");
  return merge;
}

let recorded = 0;
function record(
  dir: string,
  kind: string,
  actor: string,
  data: Record<string, unknown>,
): void {
  recorded++;
  // Every record a second after the one before, all after the Tasks' start.
  const ts = new Date(
    Date.parse("2026-06-01T00:00:00Z") + recorded * 1000,
  ).toISOString();
  appendFileSync(
    ledgerPath(dir),
    `${JSON.stringify({ v: 1, id: `r${recorded}`, ts, kind, actor, data })}\n`,
  );
}

/** The Task's agent reported it done at `sha`, with a proof that held in a second run unless `held` is false. */
function reportDone(dir: string, t: string, sha: string, held = true): void {
  const sha256 = t.slice(-1).repeat(64);
  record(dir, "ship.report", `cmd-${t}`, {
    state: "done",
    line: "built",
    sha,
    changed: 1,
    proof: { sha256, commit: sha },
  });
  if (held)
    record(dir, "task.proof_checked", "fleetctl", {
      task: t,
      sha256,
      commit: sha,
      held: true,
    });
}

const item = (dir: string, t: string) =>
  (readPlan(dir) as Plan).items.find((i) => i.id === t) as PlanItem;

async function command(dir: string, args: string[], callerRole?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", [...args, "--root", dir], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: dir,
    callerRole: async () => callerRole,
    callerLabels: async (): Promise<Record<string, string>> =>
      callerRole === undefined ? {} : { "fleet.role": callerRole },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

let saved: Record<string, string | undefined> = {};
const ENV = ["FLEETCTL_NO_AUTO_APPROVE", "FLEETCTL_NO_SHARED_PLAN"];
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

describe("fleetctl task lands-with", () => {
  test("ties a Task to its carrier, shows it, and takes it off again", async () => {
    const dir = project(task(A, "doing"), task(B, "backlog"));
    const tied = await command(dir, ["lands-with", B, A]);
    expect(tied.err).toBe("");
    expect(tied.code).toBe(0);
    expect(tied.out).toContain(A);
    expect(item(dir, B).lands_with).toBe(A);
    expect((await command(dir, ["show", B])).out).toContain(`lands with: ${A}`);
    expect((await command(dir, ["lands-with", B, A])).out).toContain(
      "no change",
    );
    expect((await command(dir, ["lands-with", B, "--clear"])).code).toBe(0);
    expect(item(dir, B).lands_with).toBeUndefined();
  });

  test("a circle, a missing Task, itself, a Ship and a done Task are refused", async () => {
    const dir = project(
      task(A, "doing"),
      task(B, "todo", { lands_with: A }),
      task(C, "todo", { lands_with: B }),
      task(D, "todo", { after: [E] }),
      task(E, "todo"),
    );
    for (const [t, carrier, why] of [
      [A, C, "circle"],
      [A, A, "itself"],
      [E, D, "circle"], // D waits for E, so E cannot wait for D
      [A, "P9.SS1.SH1.T1", "no such item"],
      ["P9.SS1.SH1.T1", A, "no such item"],
      [A, "P1.SS1.SH1", "not a task"],
    ] as const) {
      const x = await command(dir, ["lands-with", t, carrier]);
      expect([x.code, x.err]).toEqual([1, expect.stringContaining(why)]);
    }
    expect(item(dir, A).lands_with).toBeUndefined();
    const over = project(landed(A), task(B, "todo"));
    expect((await command(over, ["lands-with", A, B])).err).toContain(
      "already done",
    );
  });

  test("an agent cannot tie a Task: that would close its own work", async () => {
    const dir = project(landed(A), task(B, "doing"));
    const x = await command(dir, ["lands-with", B, A], "commander");
    expect(x.code).toBe(1);
    expect(item(dir, B).lands_with).toBeUndefined();
  });

  test("a carrier other Tasks are tied to is not removed", async () => {
    const dir = project(task(A, "todo"), task(B, "todo", { lands_with: A }));
    expect((await command(dir, ["rm", A])).err).toContain(B);
    expect(item(dir, A)).toBeDefined();
  });
});

describe("a tied Task", () => {
  for (const status of ["backlog", "todo", "doing", "review"] as const)
    test(`${status}: closes with its carrier, in words that name it and the merge commit`, async () => {
      const dir = project(landed(A), task(B, status, { lands_with: A }));
      build(dir, A);
      const merge = land(dir, A);
      const s = await settleReviews(dir);
      expect(s.closed).toEqual([B]);
      const b = item(dir, B);
      expect(b.status).toBe("done");
      expect(b.accepted?.words).toContain(A);
      expect(b.accepted?.words).toContain(merge.slice(0, 12));
      expect(isAutomatic(b.accepted?.words)).toBe(true);
      const shared = JSON.parse(
        readFileSync(sharedPlanPath(dir), "utf8"),
      ) as Plan;
      expect(shared.items.find((i) => i.id === B)?.status).toBe("done");
      expect((await settleReviews(dir)).closed).toEqual([]);
    });

  test("fleetctl bearings closes it", async () => {
    const dir = project(landed(A), task(B, "todo", { lands_with: A }));
    build(dir, A);
    land(dir, A);
    const code = await main(
      ["bearings", "--root", dir, "--json"],
      () => {},
      () => {},
    );
    expect(code).toBe(0);
    expect(item(dir, B).status).toBe("done");
  });

  test("a carrier merged and closed in the same pass takes it along, and one tied to that one", async () => {
    const dir = project(
      task(A, "review"),
      task(B, "todo", { lands_with: A }),
      task(C, "todo", { lands_with: B }),
    );
    reportDone(dir, A, build(dir, A));
    land(dir, A);
    await readOrigin(dir);
    const s = await settleReviews(dir);
    expect(s.closed.sort()).toEqual([A, B, C]);
    expect(item(dir, C).accepted?.words).toContain(B);
  });

  test("an unfinished, rejected or unmerged carrier closes nothing", async () => {
    // Still being worked on, though an earlier part of it was merged.
    const open = project(task(A, "doing"), task(B, "todo", { lands_with: A }));
    build(open, A);
    land(open, A);
    expect((await settleReviews(open)).closed).toEqual([]);
    // Merged and done, then sent back.
    const back = project(landed(A), task(B, "todo", { lands_with: A }));
    build(back, A);
    land(back, A);
    await rejectItem(back, A);
    expect((await settleReviews(back)).closed).toEqual([]);
    // Closed by hand with nothing merged (cancelled): named, not closed.
    const none = project(landed(A), task(B, "todo", { lands_with: A }));
    const s = await settleReviews(none);
    expect(s.closed).toEqual([]);
    expect(s.looks).toEqual([
      { task: B, kind: "tie", why: expect.stringContaining(A) },
    ]);
    for (const d of [open, back, none]) expect(item(d, B).status).toBe("todo");
  });

  test("a merge that is only on this machine's main closes nothing", async () => {
    const dir = project(landed(A), task(B, "todo", { lands_with: A }));
    build(dir, A);
    mergeHere(dir, A);
    expect((await settleReviews(dir)).closed).toEqual([]);
  });

  test("its own work not on main, an agent at work on it, or a block by hand keeps it open and names it", async () => {
    const withLanded = (b: PlanItem) => {
      const dir = project(landed(A), b);
      build(dir, A);
      land(dir, A);
      return dir;
    };
    const own = withLanded(task(B, "doing", { lands_with: A }));
    build(own, B);
    const busy = withLanded(task(B, "doing", { lands_with: A }));
    record(busy, "ship.dispatch", "fleetctl", { task: B });
    // Dispatched on another machine: only the plan says so.
    const other = withLanded(
      task(B, "doing", {
        lands_with: A,
        detail: { worktree: "/x/cmd", started: "2026-05-01T00:00:00Z" },
      }),
    );
    const blocked = withLanded(
      task(B, "blocked", { lands_with: A, blocked_reason: "owner login" }),
    );
    for (const dir of [own, busy, other, blocked]) {
      const s = await settleReviews(dir);
      expect(s.closed).toEqual([]);
      expect(s.looks.map((l) => [l.task, l.kind])).toEqual([[B, "tie"]]);
      expect(item(dir, B).status).not.toBe("done");
    }
  });

  test("an open question and the owner's sign-off hold it back", async () => {
    const asked = project(landed(A), task(B, "todo", { lands_with: A }));
    build(asked, A);
    land(asked, A);
    const question = {
      id: `${B}.D1`,
      level: "task" as const,
      parent: "P1.SS1.SH1",
      title: "Which colour?",
      status: "todo" as const,
      desc: "",
      ref: 9,
      after: [],
      hold: {
        origin: B,
        prompt: "Which colour?",
        options: [
          { text: "Red", recommended: true, reason: "warm" },
          { text: "Blue", recommended: false, reason: "calm" },
        ],
        reasons: "warm",
        state: "open" as const,
      },
    };
    const p = readPlan(asked) as Plan;
    writeFileSync(
      planPath(asked),
      `${JSON.stringify({ ...p, items: [...p.items, question] }, null, 1)}\n`,
    );
    expect((await settleReviews(asked)).closed).toEqual([]);
    expect(item(asked, B).status).toBe("todo");

    const gate = project(
      landed(A),
      task(B, "todo", { lands_with: A, desc: "The owner signs it off." }),
    );
    build(gate, A);
    land(gate, A);
    const s = await settleReviews(gate);
    expect(s.closed).toEqual([]);
    expect(s.looks[0]?.why).toContain("owner signs it off");
  });

  test("one reported done whose proof has not held waits for it", async () => {
    const dir = project(landed(A), task(B, "review", { lands_with: A }));
    build(dir, A);
    const b = build(dir, B);
    joinBranch(dir, B, A);
    land(dir, A);
    reportDone(dir, B, b, false);
    expect((await settleReviews(dir)).closed).toEqual([]);
    expect(item(dir, B).status).toBe("review");
  });

  test("reopened or rejected, it loses its tie and stays open", async () => {
    const dir = project(landed(A), task(B, "todo", { lands_with: A }));
    build(dir, A);
    land(dir, A);
    await settleReviews(dir);
    expect(item(dir, B).status).toBe("done");
    await setItem(dir, B, { status: "todo" });
    expect(item(dir, B).lands_with).toBeUndefined();
    expect((await settleReviews(dir)).closed).toEqual([]);
    await setLandsWith(dir, B, A);
    await rejectItem(dir, B);
    expect(item(dir, B).lands_with).toBeUndefined();
  });
});

describe("a merge that holds other Tasks' whole branches", () => {
  /** C and D are built and joined into E; the commits C and D stand at. */
  function joined(c: PlanItem, d: PlanItem, e: PlanItem) {
    const dir = project(c, d, e);
    const shas = [build(dir, C), build(dir, D)] as const;
    build(dir, E);
    joinBranch(dir, C, E);
    joinBranch(dir, D, E);
    return { dir, shas };
  }

  test("C and D reported done, E merged: both are tied to E and done", async () => {
    const { dir, shas } = joined(
      task(C, "review"),
      task(D, "doing"),
      landed(E),
    );
    reportDone(dir, C, shas[0]);
    reportDone(dir, D, shas[1]);
    expect((await settleReviews(dir)).closed).toEqual([]); // not merged yet
    const merge = land(dir, E);
    expect((await settleReviews(dir)).closed.sort()).toEqual([C, D]);
    for (const t of [C, D]) {
      expect(item(dir, t)).toMatchObject({ status: "done", lands_with: E });
      expect(item(dir, t).accepted?.words).toContain(E);
      expect(item(dir, t).accepted?.words).toContain(merge.slice(0, 12));
    }
  });

  test("backlog closes too; one with a later commit, never reported done, or at work again does not", async () => {
    const { dir, shas } = joined(
      task(C, "backlog"),
      task(D, "todo"),
      landed(E),
    );
    reportDone(dir, C, shas[0]);
    reportDone(dir, D, shas[1]);
    land(dir, E);
    build(dir, D, "later.txt"); // pushed after the merge
    expect((await settleReviews(dir)).closed).toEqual([C]);
    expect(item(dir, D).status).toBe("todo");

    const x = joined(task(C, "doing"), task(D, "doing"), landed(E));
    reportDone(x.dir, D, x.shas[1]);
    record(x.dir, "ship.report", `cmd-${D}`, { state: "working", line: "on" });
    land(x.dir, E);
    const t = await settleReviews(x.dir);
    expect(t.closed).toEqual([]);
    expect(t.looks.map((l) => [l.task, l.kind])).toEqual([
      [C, "branch"],
      [D, "branch"],
    ]);
  });

  test("a commit only origin has, pushed after the merge from another machine, keeps it open", async () => {
    const { dir, shas } = joined(task(C, "doing"), landed(D), landed(E));
    reportDone(dir, C, shas[0]);
    land(dir, E);
    const other = join(base, `other${n}`);
    git(base, "clone", "-q", join(base, `origin${n}.git`), other);
    git(other, "config", "user.name", "Test");
    git(other, "config", "user.email", "test@example.invalid");
    git(other, "checkout", "-q", branch(C));
    writeFileSync(join(other, "more.txt"), "more\n");
    git(other, "add", "more.txt");
    git(other, "commit", "-q", "-m", "more");
    git(other, "push", "-q", "origin", branch(C));
    expect((await settleReviews(dir)).closed).toEqual([]);
    expect(item(dir, C).status).toBe("doing");
  });

  test("rejected after its done report, it stays open", async () => {
    const { dir, shas } = joined(task(C, "review"), landed(D), landed(E));
    reportDone(dir, C, shas[0]);
    await rejectItem(dir, C);
    land(dir, E);
    expect((await settleReviews(dir)).closed).toEqual([]);
    expect(item(dir, C).status).toBe("doing");
  });

  test("an unfinished carrier closes nothing", async () => {
    const { dir, shas } = joined(task(C, "doing"), landed(D), task(E, "doing"));
    reportDone(dir, C, shas[0]);
    land(dir, E);
    expect((await settleReviews(dir)).closed).toEqual([]);
  });

  test("its own branch merged while the plan still says doing: closed as merged", async () => {
    const dir = project(task(C, "doing"));
    reportDone(dir, C, build(dir, C));
    land(dir, C);
    expect((await settleReviews(dir)).closed).toEqual([C]);
    expect(item(dir, C).accepted?.words).toBe(MERGED_WORDS);
  });
});

describe("a Task that only looks finished", () => {
  const note = (text: string) => ({
    notes: [{ ts: "2026-06-01T00:00:00Z", by: "first-mate", text }],
  });

  test("a note that says it was built or taken over elsewhere names it; other notes do not", async () => {
    for (const text of [
      `Built in ${A} (27 Dec, on the owner's order); closed with it.`,
      `Built on the branch of ${A}, after the owner's yes; lands with it.`,
      `Taken over by ${A} (25 Dec): its branch is read first there.`,
      `Built and merged in ${A}; it should have been closed with it.`,
      `Its commits are on main and ${A}, which took it over, is done.`,
    ]) {
      const dir = project(landed(A), task(B, "todo", note(text)));
      const s = await settleReviews(dir);
      expect(s.closed).toEqual([]);
      expect(s.looks).toEqual([
        { task: B, kind: "note", why: expect.stringContaining("note") },
      ]);
      expect(item(dir, B).status).toBe("todo");
    }
    for (const text of [
      `Not built in ${A}: it needs its own branch.`,
      `This will be built in ${A}.`,
      `Read ${A} first.`,
      "Built the first half.",
    ]) {
      const dir = project(landed(A), task(B, "todo", note(text)));
      expect((await settleReviews(dir)).looks).toEqual([]);
    }
  });

  test("part of its branch on main names it; a branch just started does not", async () => {
    const dir = project(task(C, "doing"), task(D, "doing"));
    build(dir, C);
    land(dir, C);
    build(dir, C, "second.txt");
    git(dir, "branch", branch(D), "main");
    const s = await settleReviews(dir);
    expect(s.closed).toEqual([]);
    expect(s.looks.map((l) => [l.task, l.kind])).toEqual([[C, "branch"]]);
  });

  test("the First Mate is told once for each state", async () => {
    const dir = project(landed(A), task(B, "todo", note(`Built in ${A}.`)));
    const told: string[] = [];
    const deps: AutoUnblockDeps = {
      hasBerth: () => false,
      steer: async () => "told",
      dispatch: async () => {},
      firstMate: (t) => told.push(`review ${t}`),
      looksDone: (l) => told.push(`${l.kind} ${l.task}: ${l.why}`),
    };
    await autoUnblockPass(dir, deps);
    await autoUnblockPass(dir, deps);
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith(`note ${B}`);
    expect(told[0]).toContain(`Built in ${A}`);
    // Tied, and the tie cannot close it (nothing of A was merged): another state, told once more.
    await setLandsWith(dir, B, A);
    await autoUnblockPass(dir, deps);
    await autoUnblockPass(dir, deps);
    expect(told).toHaveLength(2);
    expect(told[1]).toStartWith(`tie ${B}`);
  });

  test("a running watcher queues one wake for it, which does not call it ready for review", async () => {
    const dir = project(landed(A), task(B, "todo", note(`Built in ${A}.`)));
    const { pending } = wakeQueuePaths(fleetHome);
    const wakes = () =>
      (existsSync(pending) ? readdirSync(pending) : [])
        .filter((f) => f.endsWith(".json") && !f.startsWith("."))
        .map((f) => JSON.parse(readFileSync(join(pending, f), "utf8")))
        .filter((w) => w.spacedock === `project${n}` && w.line.includes(B));
    const stop = new AbortController();
    const until = Date.now() + 20_000;
    let after = 0;
    await runWatcher({
      fleetHome,
      connect: null,
      pollMs: 50,
      verifyMs: null,
      landMs: null,
      monitorMs: null,
      clonesMs: null,
      rosterMs: null,
      presenceMs: null,
      berthPushMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      kernelMs: null,
      brandMs: null,
      budgetCheckMs: null,
      supervisorMs: null,
      nudgePollMs: null,
      chatPollMs: null,
      unblockMs: 100,
      signal: stop.signal,
      onPass: () => {
        if (wakes().length > 0) after++;
        if (after > 20 || Date.now() > until) stop.abort();
      },
    });
    expect(wakes()).toHaveLength(1);
    const { line } = wakes()[0] as { line: string };
    expect(line).toContain("looks finished, and was not closed");
    expect(line).toContain(`fleetctl task lands-with ${B} ${A}`);
    expect(line).not.toContain("ready for review");
    expect(item(dir, B).status).toBe("todo");
  });
});

describe("the tie where two copies of a plan meet", () => {
  const opts = { machine: "m", now: "2026-06-01T00:00:00Z" };

  test("a carrier given a new id is followed", () => {
    const ours = plan(
      task(A, "todo", { title: "One", created: "2026-05-01T00:00:00Z" }),
    );
    const theirs = plan(
      task(A, "todo", { title: "Other", created: "2026-05-02T00:00:00Z" }),
      task(B, "todo", {
        title: "Tied",
        created: "2026-05-03T00:00:00Z",
        lands_with: A,
      }),
    );
    for (const p of [
      mergePlans(plan(), ours, theirs, opts).plan,
      foldPlan(ours, theirs, { from: "x", ...opts }).plan,
    ]) {
      const tied = p.items.find((i) => i.title === "Tied");
      const carrier = p.items.find((i) => i.id === tied?.lands_with);
      expect(carrier?.title).toBe("Other");
    }
  });

  test("a tie one side made stands, and copies without the field merge as before", () => {
    const old = plan(task(A, "todo"), task(B, "todo"));
    const tied = plan(task(A, "todo"), task(B, "todo", { lands_with: A }));
    for (const [o, t] of [
      [old, tied],
      [tied, old],
    ] as const) {
      const m = mergePlans(old, o, t, opts);
      expect(m.plan.items.find((i) => i.id === B)?.lands_with).toBe(A);
      expect(m.added).toEqual([]);
    }
    const same = mergePlans(old, old, old, opts);
    expect(same.plan.items).toEqual(old.items);
    expect(JSON.stringify(same.plan)).not.toContain("lands_with");
  });
});

test("the Try it steps: B tied to A, C and D joined into E, and a note that says built in A", async () => {
  const X = "P1.SS1.SH1.T6";
  const dir = project(
    task(A, "review"),
    task(B, "backlog"),
    task(C, "doing"),
    task(D, "doing"),
    task(E, "doing"),
    task(X, "todo"),
  );
  const bearings = async () =>
    expect(
      await main(
        ["bearings", "--root", dir],
        () => {},
        () => {},
      ),
    ).toBe(0);
  // Accepted by the owner or the First Mate and landed: done.
  const finish = async (t: string) => {
    land(dir, t);
    await acceptItem(dir, t, "good");
    await moveItem(dir, t, "done");
  };
  expect((await command(dir, ["lands-with", B, A])).code).toBe(0);
  expect(
    (await command(dir, ["note", X, `Built in ${A}.`, "--by", "alice"])).code,
  ).toBe(0);
  build(dir, A);
  await bearings();
  expect(item(dir, B).status).toBe("backlog");
  await finish(A);
  await bearings();
  expect(item(dir, B).status).toBe("done");
  expect(item(dir, B).accepted?.words).toContain(A);

  const [c, d] = [build(dir, C), build(dir, D)];
  build(dir, E);
  joinBranch(dir, C, E);
  joinBranch(dir, D, E);
  reportDone(dir, C, c);
  reportDone(dir, D, d);
  await bearings();
  expect([C, D].map((t) => item(dir, t).status)).toEqual(["doing", "doing"]);
  await finish(E);
  await bearings();
  expect([C, D].map((t) => item(dir, t).status)).toEqual(["done", "done"]);
  expect(item(dir, X).status).toBe("todo");
  expect((await settleReviews(dir)).looks.map((l) => l.task)).toEqual([X]);
});

describe("a landing", () => {
  test("closes what is tied to the Task it lands", async () => {
    const dir = project(
      task(A, "review", {
        accepted: { words: "good", at: "2026-06-01T00:00:00Z" },
      }),
      task(B, "backlog", { lands_with: A }),
    );
    build(dir, A);
    writeFileSync(
      join(dir, ".fleet", "ops.toml"),
      "schema_version = 1\nland = { auto = true, push = true }\n",
    );
    const o = {
      icon: false,
      teardown: async () => "none",
      merge: async () =>
        ({
          outcome: "merged",
          branch: "main",
          head: mergeHere(dir, A),
          warnings: [],
        }) as never,
    };
    await enqueueLanding(dir, A, { ...o, clashChecked: true });
    const ran = await runLandQueue(dir, o);
    expect(ran.stuck).toEqual([]);
    expect(ran.landed).toEqual([A]);
    expect(item(dir, A).status).toBe("done");
    expect(item(dir, B).status).toBe("done");
  });
});
