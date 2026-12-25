// Task P30.SS1.SH1.T67: a Task is marked done as already merged only when its work is proven to be on the
// default branch. On 25 Dec 2026 the ROG held only an old origin/fleet/cmd/<task> from dispatch time, which was
// main itself, and set the Task done 24 s after its agent reported, while the agent's commit was on no main.
// A bare origin and clones stand in for the machines; the builder pushes as an agent's report does.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { branchHome } from "../src/land-branch.ts";
import type { LedgerRecord } from "../src/ledger.ts";
import { lastReportedCommit, mergedProof } from "../src/merged-proof.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { settleReviews } from "../src/review-close.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-merged-proof-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const T = "P28.SS1.SH1.T1";
const BRANCH = `fleet/cmd/${T}`;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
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
      lvl("P28", "epic", null),
      lvl("P28.SS1", "feature", "P28"),
      lvl("P28.SS1.SH1", "sprint", "P28.SS1"),
      {
        id: T,
        level: "task",
        parent: "P28.SS1.SH1",
        title: "Build the store",
        status: "review",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
      },
    ],
  };
}

function ident(dir: string): void {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
}

/** A clone of `origin` set up as a machine with the plan (the Task in review, landing off). */
function machine(origin: string, name: string): string {
  const dir = join(base, name);
  git(base, "clone", "-q", origin, dir);
  ident(dir);
  commission(dir, { fleetHome });
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    "schema_version = 1\nland = { auto = false }\n",
  );
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan(), null, 1)}\n`);
  return dir;
}

let n = 0;
/**
 * A bare origin whose main has one commit, the Task's branch pushed as it was at dispatch (main itself), the
 * machine `rog` cloned then, and `builder`: the clone the agent works in.
 */
function dispatched(): { origin: string; builder: string; rog: string } {
  n++;
  const origin = join(base, `origin${n}.git`);
  const builder = join(base, `builder${n}`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", builder);
  ident(builder);
  writeFileSync(join(builder, "README.md"), "x\n");
  git(builder, "add", "README.md");
  git(builder, "commit", "-q", "-m", "start");
  git(builder, "remote", "add", "origin", origin);
  git(builder, "branch", BRANCH, "main");
  git(builder, "push", "-q", "origin", "main", BRANCH);
  return { origin, builder, rog: machine(origin, `rog${n}`) };
}

/** The agent commits its work on the Task's branch and pushes it, as its report does. Returns the commit. */
function build(builder: string, subject = "the store"): string {
  git(builder, "checkout", "-q", BRANCH);
  writeFileSync(join(builder, "store.txt"), `${subject}\n`);
  git(builder, "add", "store.txt");
  git(builder, "commit", "-q", "-m", subject);
  git(builder, "push", "-q", "origin", BRANCH);
  const sha = git(builder, "rev-parse", "HEAD");
  git(builder, "checkout", "-q", "main");
  return sha;
}

/** Main takes another Task's commit on origin, so the default branch has moved since dispatch. */
function mainMoves(builder: string): void {
  git(builder, "checkout", "-q", "main");
  writeFileSync(join(builder, "other.txt"), "other\n");
  git(builder, "add", "other.txt");
  git(builder, "commit", "-q", "-m", "another Task's work");
  git(builder, "push", "-q", "origin", "main");
}

const status = (root: string) =>
  (readPlan(root) as Plan).items.find((i) => i.id === T)?.status;

describe("a clone that has the branch only as it was at dispatch", () => {
  test("its sweep leaves the Task in review, and says why, while the agent's commit is on no main", async () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    // The ROG has origin/<branch> from dispatch time: main itself. It has not fetched since.
    expect(git(rog, "rev-parse", `origin/${BRANCH}`)).toBe(
      git(rog, "rev-parse", "origin/main"),
    );
    // The sweep first, on the clone exactly as the ROG was.
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(status(rog)).toBe("review");
    const p = mergedProof(rog, T, { askOrigin: true });
    expect(p.merged).toBe(false);
    expect(p.origin).toBe(work);
    expect(p.why).toContain(`${work.slice(0, 8)} is not on main`);
  });

  test("the branch gone from origin and no record here: the machine cannot know, leaves it and says why", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    git(builder, "push", "-q", "origin", "--delete", BRANCH);
    const p = mergedProof(rog, T);
    expect(p).toMatchObject({ merged: false, unknown: true, origin: "gone" });
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven.map((u) => u.task)).toEqual([T]);
    expect(r.unproven[0]?.why).toContain("gone from origin");
    expect(status(rog)).toBe("review");
  });

  test("origin not reached and nothing recorded here: left alone", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const p = mergedProof(rog, T);
    expect(p).toMatchObject({
      merged: false,
      unknown: true,
      origin: "unreachable",
    });
    expect((await settleReviews(rog)).closed).toEqual([]);
    expect(status(rog)).toBe("review");
  });

  test("a landing does not pass it as landed by another machine", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    const home = branchHome(rog, T, { base: "main", here: "rog" });
    expect(home).toMatchObject({ kind: "origin", tip: work });
  });
});

describe("after the real merge", () => {
  test("every clone closes it: the stale one and a fresh one", async () => {
    const { origin, builder, rog } = dispatched();
    build(builder);
    mainMoves(builder);
    git(
      builder,
      "merge",
      "-q",
      "--no-ff",
      "-m",
      `Merge ${BRANCH} into main`,
      BRANCH,
    );
    git(builder, "push", "-q", "origin", "main");
    expect(status(rog)).toBe("review");
    const stale = await settleReviews(rog);
    expect(stale.closed).toEqual([T]);
    expect(stale.unproven).toEqual([]);
    expect(status(rog)).toBe("done");
    const fresh = machine(origin, `fresh${n}`);
    expect((await settleReviews(fresh)).closed).toEqual([T]);
    expect(status(fresh)).toBe("done");
  });

  test("a fast-forward merge still closes", async () => {
    const { origin, builder, rog } = dispatched();
    build(builder, `${T}: the store`);
    git(builder, "merge", "-q", "--ff-only", BRANCH);
    git(builder, "push", "-q", "origin", "main");
    expect((await settleReviews(rog)).closed).toEqual([T]);
    expect(status(rog)).toBe("done");
    const fresh = machine(origin, `fresh${n}`);
    expect(mergedProof(fresh, T).why).toContain("names the Task");
    expect((await settleReviews(fresh)).closed).toEqual([T]);
  });

  test("a squash merge still closes", async () => {
    const { origin, builder, rog } = dispatched();
    const work = build(builder);
    mainMoves(builder);
    git(builder, "merge", "-q", "--squash", BRANCH);
    git(builder, "commit", "-q", "-m", `${T}: Build the store`);
    git(builder, "push", "-q", "origin", "main");
    // The branch's own commit is not in main; its changes are.
    expect(
      spawnSync("git", ["merge-base", "--is-ancestor", work, "main"], {
        cwd: builder,
      }).status,
    ).toBe(1);
    const p = mergedProof(rog, T);
    expect(p.merged).toBe(true);
    expect(p.why).toContain("would change nothing");
    expect((await settleReviews(rog)).closed).toEqual([T]);
    const fresh = machine(origin, `fresh${n}`);
    expect((await settleReviews(fresh)).closed).toEqual([T]);
    expect(status(fresh)).toBe("done");
  });

  test("work pushed after the merge keeps it open: every known tip must be on main", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    git(
      builder,
      "merge",
      "-q",
      "--no-ff",
      "-m",
      `Merge ${BRANCH} into main`,
      BRANCH,
    );
    git(builder, "push", "-q", "origin", "main");
    git(builder, "checkout", "-q", BRANCH);
    writeFileSync(join(builder, "more.txt"), "more\n");
    git(builder, "add", "more.txt");
    git(builder, "commit", "-q", "-m", "a fix after review");
    git(builder, "push", "-q", "origin", BRANCH);
    expect(mergedProof(rog, T)).toMatchObject({
      merged: false,
      unknown: false,
    });
    expect((await settleReviews(rog)).closed).toEqual([]);
    expect(status(rog)).toBe("review");
  });
});

describe("a branch with no commit of its own", () => {
  test("is never called merged, on origin only or here too, however far main has moved", async () => {
    const { builder, rog } = dispatched();
    mainMoves(builder);
    git(rog, "fetch", "-q", "origin");
    const p = mergedProof(rog, T);
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("commit of its own");
    // The branch here as well, as on the machine that dispatched it.
    git(rog, "branch", BRANCH, `origin/${BRANCH}`);
    expect(mergedProof(rog, T).merged).toBe(false);
    // Brought up to date from main with no work on it: still no commit of its own.
    git(builder, "branch", "-f", BRANCH, "main");
    git(builder, "push", "-q", "origin", BRANCH);
    expect(mergedProof(rog, T).merged).toBe(false);
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven.map((u) => u.task)).toEqual([T]);
    expect(status(rog)).toBe("review");
  });

  test("a landing does not mark it done as already landed", () => {
    const { rog } = dispatched();
    git(rog, "branch", BRANCH, `origin/${BRANCH}`);
    const home = branchHome(rog, T, { base: "main", here: "rog" });
    expect(home.kind).toBe("none");
    expect(home.kind === "none" ? home.reason : "").toContain(
      "the Task is not done",
    );
  });
});

describe("the commit the agent last reported", () => {
  const rec = (
    kind: string,
    ts: string,
    data: Record<string, unknown>,
    actor?: string,
  ): LedgerRecord => ({
    v: 1,
    id: `${kind}-${ts}`,
    ts,
    kind,
    ...(actor === undefined ? {} : { actor }),
    data,
  });

  test("is the latest ship.report or berth.push since the dispatch", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const records = [
      rec("berth.push", "2026-12-24T10:00:00Z", { task: T, sha: a }),
      rec("ship.dispatch", "2026-12-25T09:00:00Z", { task: T }),
    ];
    expect(lastReportedCommit(records, T)).toBeUndefined();
    records.push(
      rec("berth.push", "2026-12-25T09:20:00Z", { task: T, sha: a }),
      rec(
        "ship.report",
        "2026-12-25T09:30:00Z",
        { state: "done", line: "x", sha: b },
        `cmd-${T}`,
      ),
      rec("berth.push", "2026-12-25T09:31:00Z", {
        task: "P28.SS1.SH1.T12",
        sha: a,
      }),
    );
    expect(lastReportedCommit(records, T)).toBe(b);
  });

  test("holds the Task open when it is not on main, with origin unreachable and only the dispatch-time name here", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    git(rog, "fetch", "-q", "origin", work);
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const records = [
      rec("ship.report", new Date().toISOString(), { sha: work }, `cmd-${T}`),
    ];
    const p = mergedProof(rog, T, { records });
    expect(p).toMatchObject({ merged: false, unknown: false });
    expect(p.why).toContain("last reported");
  });

  test("closes the Task with origin unreachable once it is on main here", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    git(
      builder,
      "merge",
      "-q",
      "--no-ff",
      "-m",
      `Merge ${BRANCH} into main`,
      BRANCH,
    );
    git(builder, "push", "-q", "origin", "main");
    git(rog, "pull", "-q", "--no-rebase");
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const records = [
      rec("ship.report", new Date().toISOString(), { sha: work }, `cmd-${T}`),
    ];
    expect(mergedProof(rog, T).merged).toBe(false); // nothing recorded: not known
    expect(mergedProof(rog, T, { records }).merged).toBe(true);
  });
});
