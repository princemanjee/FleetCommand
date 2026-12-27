// Task P30.SS1.SH1.T67: a Task is marked done as already merged only when its work is proven to be on the
// default branch. On 25 Dec 2026 the ROG held only an old origin/fleet/cmd/<task> from dispatch time, which was
// main itself, and set the Task done 24 s after its agent reported, while the agent's commit was on no main.
// A bare origin and clones stand in for the machines; the builder pushes as an agent's report does. Every
// commit is dated by the test's clock, so "before the Task was last started" and "since" are exact.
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
import { commission } from "../src/commission.ts";
import { gitStartCount } from "../src/git-run.ts";
import { branchHome } from "../src/land-branch.ts";
import { appendEvent, type LedgerRecord } from "../src/ledger.ts";
import {
  lastReportedCommit,
  mergedProof,
  ownChangedFiles,
} from "../src/merged-proof.ts";
import { originFresh, readOrigin, readOriginRead } from "../src/origin-read.ts";
import {
  type Plan,
  planPath,
  readPlan,
  stampStatus,
} from "../src/plan-store.ts";
import { settleReviews as sweep } from "../src/review-close.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-merged-proof-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const T = "P28.SS1.SH1.T1";
const BRANCH = `fleet/cmd/${T}`;
/** The times of the story: main as it was, an earlier round of the Task, its last start, and work since. */
const BEFORE = "2026-12-25T07:00:00Z";
const EARLIER = "2026-12-25T08:00:00Z";
const STARTED = "2026-12-25T09:00:00Z";
const SINCE = "2026-12-25T09:10:00Z";
const since = Date.parse(STARTED);

/** The date the next commits carry. */
let clock = SINCE;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: clock,
      GIT_COMMITTER_DATE: clock,
    },
  });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(started: string | undefined): Plan {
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
        ...(started === undefined ? {} : { started }),
      },
    ],
  };
}

function ident(dir: string): void {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
}

/** A clone of `origin` set up as a machine with the plan (the Task in review, landing off). */
function machine(
  origin: string,
  name: string,
  started: string | null = STARTED,
): string {
  const dir = join(base, name);
  git(base, "clone", "-q", origin, dir);
  ident(dir);
  commission(dir, { fleetHome });
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    "schema_version = 1\nland = { auto = false }\n",
  );
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    planPath(dir),
    `${JSON.stringify(plan(started ?? undefined), null, 1)}\n`,
  );
  return dir;
}

let n = 0;
/**
 * A bare origin whose main has one commit, the Task's branch pushed as it was at dispatch (main itself), the
 * machine `rog` cloned then, and `builder`: the clone the agent works in.
 */
function dispatched(): { origin: string; builder: string; rog: string } {
  n++;
  clock = BEFORE;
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
  const rog = machine(origin, `rog${n}`);
  clock = SINCE;
  return { origin, builder, rog };
}

/** The agent commits a file on the Task's branch and pushes it, as its report does. Returns the commit. */
function build(builder: string, file = "store.txt", subject = "the store") {
  git(builder, "checkout", "-q", BRANCH);
  writeFileSync(join(builder, file), `${subject}\n`);
  git(builder, "add", file);
  git(builder, "commit", "-q", "-m", subject);
  git(builder, "push", "-q", "origin", BRANCH);
  const sha = git(builder, "rev-parse", "HEAD");
  git(builder, "checkout", "-q", "main");
  return sha;
}

/** Main takes another Task's commit on origin. */
function mainMoves(builder: string, subject = "another Task's work"): void {
  git(builder, "checkout", "-q", "main");
  writeFileSync(join(builder, "other.txt"), `${subject}\n`);
  git(builder, "add", "other.txt");
  git(builder, "commit", "-q", "-m", subject);
  git(builder, "push", "-q", "origin", "main");
}

/** The Task's branch is merged into main with a merge commit in `fleetctl ship merge`'s words, and pushed. */
function mergeCommit(builder: string): void {
  git(builder, "checkout", "-q", "main");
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
}

/** The Task's branch is squashed into main as one commit named after the Task, and pushed. */
function squash(builder: string): void {
  git(builder, "checkout", "-q", "main");
  git(builder, "merge", "-q", "--squash", BRANCH);
  git(builder, "commit", "-q", "-m", `${T}: Build the store`);
  git(builder, "push", "-q", "origin", "main");
}

/**
 * The builder's machine holds the done report, as the live store tells the watcher: with none anywhere, merged work
 * is the First Mate's to look at (task P29.SS2.SH1.T1).
 */
const elsewhere = { reportedOn: async () => "builder" };

/** The watcher's reading of origin, then the sweep that `fleetctl bearings` runs. */
async function settleReviews(root: string) {
  await readOrigin(root);
  return sweep(root, elsewhere);
}

const status = (root: string) =>
  (readPlan(root) as Plan).items.find((i) => i.id === T)?.status;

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

describe("a clone that has the branch only as it was at dispatch", () => {
  test("its sweep leaves the Task in review while the agent's commit is on no main", async () => {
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
    const p = mergedProof(rog, T, { askOrigin: true, since });
    expect(p.merged).toBe(false);
    expect(p.origin).toBe(work);
    expect(p.why).toContain(`${work.slice(0, 8)} is not on main`);
  });

  test("the branch gone from origin and no record here: the machine cannot know, leaves it and says why", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    git(builder, "push", "-q", "origin", "--delete", BRANCH);
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true, origin: "gone" });
    expect(p.why).toContain("gone from origin");
    // The sweep's one fetch drops the old name: nothing of the branch is anywhere, and nothing is claimed.
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(status(rog)).toBe("review");
    expect(mergedProof(rog, T, { since, fresh: true })).toMatchObject({
      merged: false,
      origin: "gone",
    });
  });

  test("origin not reached and nothing recorded here: left alone", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    expect(mergedProof(rog, T, { since })).toMatchObject({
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
    const home = branchHome(rog, T, { base: "main", here: "rog", since });
    expect(home).toMatchObject({ kind: "origin", tip: work });
  });
});

describe("after the real merge", () => {
  test("every clone closes it: the stale one and a fresh one", async () => {
    const { origin, builder, rog } = dispatched();
    build(builder);
    mainMoves(builder);
    mergeCommit(builder);
    expect(status(rog)).toBe("review");
    const stale = await settleReviews(rog);
    expect(stale.closed).toEqual([T]);
    expect(stale.unproven).toEqual([]);
    expect(status(rog)).toBe("done");
    const fresh = machine(origin, `fresh${n}`);
    expect((await settleReviews(fresh)).closed).toEqual([T]);
    expect(status(fresh)).toBe("done");
  });

  test("a merged branch that has left origin still closes, by the merge made since the start", async () => {
    const { origin, builder } = dispatched();
    build(builder);
    mergeCommit(builder);
    git(builder, "push", "-q", "origin", "--delete", BRANCH);
    const fresh = machine(origin, `fresh${n}`);
    const p = mergedProof(fresh, T, { askOrigin: true, since });
    expect(p).toMatchObject({ merged: true, origin: "gone" });
    expect(branchHome(fresh, T, { base: "main", here: "pc", since }).kind).toBe(
      "in-origin",
    );
  });

  test("a squash merge still closes", async () => {
    const { origin, builder, rog } = dispatched();
    const work = build(builder);
    mainMoves(builder);
    squash(builder);
    // The branch's own commit is not in main; its changes are.
    expect(
      spawnSync("git", ["merge-base", "--is-ancestor", work, "main"], {
        cwd: builder,
      }).status,
    ).toBe(1);
    const p = mergedProof(rog, T, { since });
    expect(p.merged).toBe(true);
    expect(p.why).toContain("would change nothing");
    expect((await settleReviews(rog)).closed).toEqual([T]);
    const fresh = machine(origin, `fresh${n}`);
    expect((await settleReviews(fresh)).closed).toEqual([T]);
    expect(status(fresh)).toBe("done");
  });

  test("a fast-forward merge closes where its agent's report is on record; another clone cannot tell it from a branch moved up to main, and says so", async () => {
    const { origin, builder, rog } = dispatched();
    const work = build(builder);
    git(builder, "merge", "-q", "--ff-only", BRANCH);
    git(builder, "push", "-q", "origin", "main");
    // The machine the agent reported on: the report says the branch changed a file, at this commit.
    await appendEvent(rog, {
      kind: "ship.report",
      actor: `cmd-${T}`,
      data: { state: "done", line: "built", sha: work, changed: 1 },
    });
    git(rog, "fetch", "-q", "origin");
    const p = mergedProof(rog, T, { since });
    expect(p.merged).toBe(true);
    expect(p.why).toContain("reported 1 changed file");
    expect((await settleReviews(rog)).closed).toEqual([T]);
    expect(status(rog)).toBe("done");
    // A clone with no record of it.
    const fresh = machine(origin, `fresh${n}`);
    const q = mergedProof(fresh, T, { since });
    expect(q).toMatchObject({ merged: false, unknown: true });
    const r = await settleReviews(fresh);
    expect(r.closed).toEqual([]);
    expect(r.unproven.map((u) => u.task)).toEqual([T]);
    expect(status(fresh)).toBe("review");
  });

  test("a fast-forward or a merge by hand closes on the machine that made the commits; a commit and its revert there do not", async () => {
    const { rog } = dispatched();
    // The ROG builds it itself this time: the branch's own record there holds the commit.
    git(rog, "checkout", "-q", "-b", BRANCH, `origin/${BRANCH}`);
    writeFileSync(join(rog, "store.txt"), "the store\n");
    git(rog, "add", "store.txt");
    git(rog, "commit", "-q", "-m", "the store");
    git(rog, "revert", "--no-edit", "HEAD");
    git(rog, "push", "-q", "origin", BRANCH);
    git(rog, "checkout", "-q", "main");
    git(rog, "merge", "-q", "--ff-only", BRANCH);
    git(rog, "push", "-q", "origin", "main");
    // So far the branch changed nothing: a commit and its revert.
    expect(mergedProof(rog, T, { since }).merged).toBe(false);
    git(rog, "checkout", "-q", BRANCH);
    writeFileSync(join(rog, "screen.txt"), "the screen\n");
    git(rog, "add", "screen.txt");
    git(rog, "commit", "-q", "-m", "the screen");
    git(rog, "push", "-q", "origin", BRANCH);
    git(rog, "checkout", "-q", "main");
    expect(mergedProof(rog, T, { since }).merged).toBe(false); // not on main yet
    git(rog, "merge", "-q", "--no-ff", "-m", "hand merge", BRANCH);
    git(rog, "push", "-q", "origin", "main");
    const p = mergedProof(rog, T, { since });
    expect(p.merged).toBe(true);
    expect(p.why).toContain("was committed on");
    expect((await settleReviews(rog)).closed).toEqual([T]);
  });

  test("a fast-forward merge closes where fleetctl merged it", () => {
    const { builder, rog } = dispatched();
    const from = git(builder, "rev-parse", "main");
    const work = build(builder);
    git(builder, "merge", "-q", "--ff-only", BRANCH);
    git(builder, "push", "-q", "origin", "main");
    git(rog, "fetch", "-q", "origin");
    const merge = (to: string) => [
      rec("ship.merge", SINCE, { task: T, from, to, policy: "fast-forward" }),
    ];
    expect(mergedProof(rog, T, { since, records: merge(work) }).merged).toBe(
      true,
    );
    // A merge record that moved main nowhere is no work.
    expect(mergedProof(rog, T, { since, records: merge(from) }).merged).toBe(
      false,
    );
  });

  test("work pushed after the merge keeps it open: every known tip must be on main", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    mergeCommit(builder);
    build(builder, "more.txt", "a fix after review");
    expect(mergedProof(rog, T, { since })).toMatchObject({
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
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("commit of its own");
    // The branch here as well, as on the machine that dispatched it.
    git(rog, "branch", BRANCH, `origin/${BRANCH}`);
    expect(mergedProof(rog, T, { since }).merged).toBe(false);
    // A report from it that changed no file is no sign of work.
    const tip = git(rog, "rev-parse", BRANCH);
    const records = [
      rec("ship.report", SINCE, { sha: tip, changed: 0 }, `cmd-${T}`),
    ];
    expect(mergedProof(rog, T, { since, records }).merged).toBe(false);
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven.map((u) => u.task)).toEqual([T]);
    expect(status(rog)).toBe("review");
  });

  // Review of a99ec6c5: the report counted changed files against the machine's own main, which trails origin,
  // so a branch that only took origin's main in reported a changed file and that was read as proof.
  test("that only took origin's main in reports no changed file, while this machine's main trails origin", async () => {
    for (const how of ["--ff-only", "--no-ff"]) {
      const { origin, builder, rog } = dispatched();
      // Another machine moves origin's main; the builder's own main stays where it was.
      const other = join(base, `other${n}`);
      git(base, "clone", "-q", origin, other);
      ident(other);
      mainMoves(other);
      git(builder, "checkout", "-q", BRANCH);
      git(builder, "fetch", "-q", "origin", "main");
      git(builder, "merge", "-q", how, "-m", "take main in", "FETCH_HEAD");
      git(builder, "push", "-q", "origin", BRANCH);
      const tip = git(builder, "rev-parse", "HEAD");
      expect(git(builder, "diff", "--name-only", "main", "HEAD")).toBe(
        "other.txt",
      );
      expect(ownChangedFiles(builder)).toBe(0);
      // The machine that reads the report: nothing in it is a sign of work.
      git(rog, "fetch", "-q", "origin");
      git(rog, "branch", BRANCH, `origin/${BRANCH}`);
      const records = [
        rec(
          "ship.report",
          SINCE,
          { sha: tip, changed: ownChangedFiles(builder) },
          `cmd-${T}`,
        ),
      ];
      const p = mergedProof(rog, T, { since, records });
      expect(p).toMatchObject({ merged: false, unknown: true });
      // Moved up to main it has no commit of its own; with a merge commit, its own commits hold no change.
      expect(p.why).toMatch(/commit of its own|hold no change/);
      await appendEvent(rog, {
        kind: "ship.report",
        actor: `cmd-${T}`,
        data: { state: "done", line: "built", sha: tip, changed: 0 },
      });
      const r = await settleReviews(rog);
      expect(r.closed).toEqual([]);
      expect(status(rog)).toBe("review");
    }
  });

  test("counts only the branch's own commits: its files, not the ones a merge of main brought", () => {
    const { origin, builder } = dispatched();
    const other = join(base, `other${n}`);
    git(base, "clone", "-q", origin, other);
    ident(other);
    mainMoves(other);
    build(builder);
    git(builder, "checkout", "-q", BRANCH);
    expect(ownChangedFiles(builder)).toBe(1);
    git(builder, "fetch", "-q", "origin", "main");
    git(builder, "merge", "-q", "--no-ff", "-m", "take main in", "FETCH_HEAD");
    expect(ownChangedFiles(builder)).toBe(1);
    // A commit and its revert leave nothing; an empty commit is none.
    git(builder, "revert", "--no-edit", "HEAD^");
    git(builder, "commit", "-q", "--allow-empty", "-m", "nothing");
    expect(ownChangedFiles(builder)).toBe(0);
  });

  test("cannot be counted when origin's main cannot be fetched: the report says nothing of changed files", () => {
    const { builder } = dispatched();
    build(builder);
    git(builder, "checkout", "-q", BRANCH);
    git(
      builder,
      "remote",
      "set-url",
      "origin",
      join(base, "no-such-origin.git"),
    );
    expect(ownChangedFiles(builder)).toBeUndefined();
  });

  test("moved up to main, it is not merged because another Task's commit mentions it", async () => {
    const { builder, rog } = dispatched();
    // Main moves on with commits made since the start that name this Task: one in passing, one at its head.
    mainMoves(builder, `P28.SS1.SH1.T2: the screen, built on ${T}`);
    git(builder, "commit", "-q", "--allow-empty", "-m", `${T}: notes`);
    git(builder, "push", "-q", "origin", "main");
    // The branch is brought up to main with no work on it.
    git(builder, "branch", "-f", BRANCH, "main");
    git(builder, "push", "-q", "origin", BRANCH);
    git(rog, "fetch", "-q", "origin");
    git(rog, "branch", BRANCH, `origin/${BRANCH}`);
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(status(rog)).toBe("review");
  });

  test("a landing does not mark it done as already landed", () => {
    const { rog } = dispatched();
    git(rog, "branch", BRANCH, `origin/${BRANCH}`);
    const home = branchHome(rog, T, { base: "main", here: "rog", since });
    expect(home.kind).toBe("none");
    expect(home.kind === "none" ? home.reason : "").toContain(
      "the Task is not done",
    );
  });
});

describe("a Task merged in an earlier round and started again with nothing new", () => {
  test("merge commit: the earlier merge, with the old tip as its parent, is no proof", async () => {
    const { origin, builder, rog } = dispatched();
    clock = EARLIER;
    build(builder);
    mergeCommit(builder);
    clock = SINCE;
    // Started again at STARTED; the branch still stands at the old tip.
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("since the Task was last started");
    expect((await settleReviews(rog)).closed).toEqual([]);
    expect(status(rog)).toBe("review");
    const fresh = machine(origin, `fresh${n}`);
    expect((await settleReviews(fresh)).closed).toEqual([]);
    // The branch left origin after that landing: the earlier merge is still no proof, for a landing either.
    git(builder, "push", "-q", "origin", "--delete", BRANCH);
    expect(mergedProof(fresh, T, { askOrigin: true, since }).merged).toBe(
      false,
    );
    expect(
      branchHome(fresh, T, { base: "main", here: "pc", since }).kind,
    ).not.toBe("in-origin");
    // New work since the start, merged: now it is.
    git(builder, "push", "-q", "origin", BRANCH);
    build(builder, "more.txt", "the second round");
    mergeCommit(builder);
    expect((await settleReviews(rog)).closed).toEqual([T]);
  });

  test("squash: the earlier round's commits are no proof, with an empty commit on top either", async () => {
    const { builder, rog } = dispatched();
    clock = EARLIER;
    build(builder);
    squash(builder);
    clock = SINCE;
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    git(builder, "checkout", "-q", BRANCH);
    git(builder, "commit", "-q", "--allow-empty", "-m", "nothing");
    git(builder, "push", "-q", "origin", BRANCH);
    git(builder, "checkout", "-q", "main");
    expect(mergedProof(rog, T, { since })).toMatchObject({
      merged: false,
      unknown: true,
    });
    expect((await settleReviews(rog)).closed).toEqual([]);
    expect(status(rog)).toBe("review");
  });

  test("with no start time known, nothing is taken as this round's work", async () => {
    const { origin, builder } = dispatched();
    build(builder);
    mergeCommit(builder);
    const fresh = machine(origin, `nostart${n}`, null);
    const p = mergedProof(fresh, T);
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("last started is not known");
    const r = await settleReviews(fresh);
    expect(r.closed).toEqual([]);
    expect(r.unproven[0]?.why).toContain("last started is not known");
  });

  test("a done Task that is reopened starts again at that moment in the plan", () => {
    const before = {
      ...(plan(STARTED).items[3] as Plan["items"][number]),
      status: "done" as const,
    };
    const again = stampStatus(before, "doing", "2026-12-26T10:00:00Z");
    expect(again.started).toBe("2026-12-26T10:00:00Z");
    // A Task that goes from review back to doing keeps its start.
    const inReview = { ...before, status: "review" as const };
    expect(stampStatus(inReview, "doing", "2026-12-26T10:00:00Z").started).toBe(
      STARTED,
    );
  });
});

describe("commits that hold no change", () => {
  test("an empty commit is not merged work, and the reason says it holds no change", async () => {
    const { builder, rog } = dispatched();
    mainMoves(builder);
    git(builder, "checkout", "-q", BRANCH);
    git(builder, "commit", "-q", "--allow-empty", "-m", "nothing");
    git(builder, "push", "-q", "origin", BRANCH);
    git(builder, "checkout", "-q", "main");
    git(rog, "fetch", "-q", "origin", "main");
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("hold no change");
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven[0]?.why).toContain("hold no change");
    expect(status(rog)).toBe("review");
  });

  test("a commit and its revert are not merged work", async () => {
    const { builder, rog } = dispatched();
    mainMoves(builder);
    build(builder);
    git(builder, "checkout", "-q", BRANCH);
    git(builder, "revert", "--no-edit", "HEAD");
    git(builder, "push", "-q", "origin", BRANCH);
    git(builder, "checkout", "-q", "main");
    git(rog, "fetch", "-q", "origin", "main");
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("hold no change");
    expect((await settleReviews(rog)).closed).toEqual([]);
  });

  test("a merge commit of a branch whose commits hold no change is not merged work", async () => {
    const { builder, rog } = dispatched();
    git(builder, "checkout", "-q", BRANCH);
    git(builder, "commit", "-q", "--allow-empty", "-m", "nothing");
    git(builder, "push", "-q", "origin", BRANCH);
    mergeCommit(builder);
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect((await settleReviews(rog)).closed).toEqual([]);
    expect(status(rog)).toBe("review");
  });
});

describe("a reported commit that was rebased with a solved conflict, then merged", () => {
  /** Main changes the same file, the branch is rebased on it with the conflict solved, and main takes it. */
  function rebasedAndMerged(builder: string): { from: string; to: string } {
    git(builder, "checkout", "-q", "main");
    writeFileSync(join(builder, "store.txt"), "main's own store\n");
    git(builder, "add", "store.txt");
    git(builder, "commit", "-q", "-m", "another Task writes the same file");
    git(builder, "push", "-q", "origin", "main");
    const from = git(builder, "rev-parse", "main");
    git(builder, "checkout", "-q", BRANCH);
    const r = spawnSync("git", ["rebase", "main"], {
      cwd: builder,
      encoding: "utf8",
    });
    expect(r.status).not.toBe(0); // the conflict is real
    writeFileSync(join(builder, "store.txt"), "both stores\n");
    git(builder, "add", "store.txt");
    git(builder, "-c", "core.editor=true", "rebase", "--continue");
    const to = git(builder, "rev-parse", "HEAD");
    git(builder, "push", "-q", "--force", "origin", BRANCH);
    git(builder, "checkout", "-q", "main");
    git(builder, "merge", "-q", "--ff-only", BRANCH);
    git(builder, "push", "-q", "origin", "main");
    return { from, to };
  }

  test("the landing's own merge record closes it; without one the old commit keeps it open", async () => {
    const { builder, rog } = dispatched();
    const reported = build(builder);
    git(rog, "fetch", "-q", "origin", reported);
    const { from, to } = rebasedAndMerged(builder);
    // The reported commit is on no main and never will be: main does not hold it, and merging it conflicts.
    expect(
      spawnSync("git", ["merge-base", "--is-ancestor", reported, to], {
        cwd: builder,
      }).status,
    ).toBe(1);
    const report = rec(
      "ship.report",
      "2026-12-25T09:20:00Z",
      { sha: reported, changed: 1 },
      `cmd-${T}`,
    );
    const stuck = mergedProof(rog, T, { since, records: [report] });
    expect(stuck.merged).toBe(false);
    expect(stuck.why).toContain("last reported");
    // The landing merged it here and wrote its record.
    const merge = rec("ship.merge", "2026-12-25T09:40:00Z", {
      task: T,
      from,
      to,
      policy: "fast-forward",
    });
    const p = mergedProof(rog, T, { since, records: [report, merge] });
    expect(p.merged).toBe(true);
    expect(p.why).toContain("fleetctl merged it here");
    // The branch is here too, at the rebased commit: the landing queue passes it as landed, not as elsewhere.
    git(rog, "branch", BRANCH, to);
    await appendEvent(rog, {
      kind: "ship.report",
      actor: `cmd-${T}`,
      data: { state: "done", line: "built", sha: reported, changed: 1 },
    });
    await appendEvent(rog, {
      kind: "ship.merge",
      actor: "fleetctl",
      data: { task: T, from, to, policy: "fast-forward" },
    });
    expect(branchHome(rog, T, { base: "main", here: "rog", since }).kind).toBe(
      "in-origin",
    );
    expect((await settleReviews(rog)).closed).toEqual([T]);
    expect(status(rog)).toBe("done");
  });

  test("a commit reported after that merge, and not on main, keeps it open", () => {
    const { builder, rog } = dispatched();
    const reported = build(builder);
    const { from, to } = rebasedAndMerged(builder);
    const later = build(builder, "more.txt", "a fix after the landing");
    git(rog, "fetch", "-q", "origin", reported);
    const records = [
      rec(
        "ship.report",
        "2026-12-25T09:20:00Z",
        { sha: reported, changed: 1 },
        `cmd-${T}`,
      ),
      rec("ship.merge", "2026-12-25T09:40:00Z", { task: T, from, to }),
      rec(
        "ship.report",
        "2026-12-25T09:50:00Z",
        { sha: later, changed: 2 },
        `cmd-${T}`,
      ),
    ];
    const p = mergedProof(rog, T, { since, records });
    expect(p).toMatchObject({ merged: false, unknown: false });
    expect(p.why).toContain(`${later.slice(0, 8)} is not on main`);
  });

  test("a merge record from before the Task was last started is no proof", () => {
    const { builder, rog } = dispatched();
    clock = EARLIER;
    const reported = build(builder);
    const { from, to } = rebasedAndMerged(builder);
    clock = SINCE;
    git(rog, "fetch", "-q", "origin", reported);
    const records = [
      rec(
        "ship.report",
        "2026-12-25T08:20:00Z",
        { sha: reported, changed: 1 },
        `cmd-${T}`,
      ),
      rec("ship.merge", "2026-12-25T08:40:00Z", { task: T, from, to }),
    ];
    expect(mergedProof(rog, T, { since, records }).merged).toBe(false);
  });

  test("a commit reported before the Task was last started is not what a later merge record took in", () => {
    const { builder, rog } = dispatched();
    const reported = build(builder);
    const { from, to } = rebasedAndMerged(builder);
    git(rog, "fetch", "-q", "origin", reported);
    const merge = rec("ship.merge", "2026-12-25T09:40:00Z", {
      task: T,
      from,
      to,
    });
    const report = (ts: string) =>
      rec("ship.report", ts, { sha: reported, changed: 1 }, `cmd-${T}`);
    // Reported in an earlier round: the merge of this round did not take it in, and it is on no main.
    expect(
      mergedProof(rog, T, {
        since,
        records: [report("2026-12-25T08:20:00Z"), merge],
      }).merged,
    ).toBe(false);
    // Reported in this round, before the merge: taken in.
    expect(
      mergedProof(rog, T, {
        since,
        records: [report("2026-12-25T09:20:00Z"), merge],
      }).merged,
    ).toBe(true);
  });
});

describe("a merge that is only on this machine's main, never pushed", () => {
  test("does not close the Task: done needs origin's main", async () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    git(rog, "fetch", "-q", "origin");
    git(rog, "branch", BRANCH, `origin/${BRANCH}`);
    git(
      rog,
      "merge",
      "-q",
      "--no-ff",
      "-m",
      `Merge ${BRANCH} into main`,
      BRANCH,
    );
    const records = [
      rec("ship.report", SINCE, { sha: work, changed: 1 }, `cmd-${T}`),
    ];
    const p = mergedProof(rog, T, { since, records });
    expect(p.merged).toBe(false);
    expect(p.why).toContain("is not on main");
    expect((await settleReviews(rog)).closed).toEqual([]);
    expect(status(rog)).toBe("review");
    // Pushed, it is on origin's main and closes.
    git(rog, "push", "-q", "origin", "main");
    expect((await settleReviews(rog)).closed).toEqual([T]);
  });
});

describe("a squash merge whose file main changes afterwards", () => {
  test("cannot be proven either way: the Task is left and listed as unproven", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    squash(builder);
    // Before main changes the file again, the squash is seen.
    expect(mergedProof(rog, T, { since }).merged).toBe(true);
    writeFileSync(join(builder, "store.txt"), "the store, changed on main\n");
    git(builder, "add", "store.txt");
    git(builder, "commit", "-q", "-m", "another Task changes the store");
    git(builder, "push", "-q", "origin", "main");
    // Once this machine sees main as it now is, merging the branch again would change the file.
    git(rog, "fetch", "-q", "origin");
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("cannot prove");
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven.map((u) => u.task)).toEqual([T]);
    expect(r.unproven[0]?.why).toContain("may be a squash");
    expect(status(rog)).toBe("review");
  });

  test("a branch never merged, while main changed other files, is a plain not on main and is not listed", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    mainMoves(builder);
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: false });
    expect((await settleReviews(rog)).unproven).toEqual([]);
  });

  test("a one-file branch never merged, while a commit on main changes the same file to other content, is not merged and is not listed", async () => {
    const { builder, rog } = dispatched();
    build(builder);
    git(builder, "checkout", "-q", "main");
    writeFileSync(join(builder, "store.txt"), "another Task's own store\n");
    git(builder, "add", "store.txt");
    git(builder, "commit", "-q", "-m", "another Task writes the same file");
    git(builder, "push", "-q", "origin", "main");
    git(rog, "fetch", "-q", "origin");
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: false });
    expect(p.why).toContain("is not on main");
    expect((await settleReviews(rog)).unproven).toEqual([]);
    expect(status(rog)).toBe("review");
  });
});

describe("what counts as work since the Task was last started", () => {
  test("a report recorded before the start is no sign of this round's work; one since is", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    git(builder, "checkout", "-q", "main");
    git(builder, "merge", "-q", "--ff-only", BRANCH);
    git(builder, "push", "-q", "origin", "main");
    const report = (ts: string) => [
      rec("ship.report", ts, { sha: work, changed: 1 }, `cmd-${T}`),
    ];
    expect(
      mergedProof(rog, T, { since, records: report(EARLIER) }),
    ).toMatchObject({ merged: false, unknown: true });
    expect(mergedProof(rog, T, { since, records: report(SINCE) }).merged).toBe(
      true,
    );
  });

  test("squashed: only empty commits since the start, on work an older commit brought in by a merge, is no proof", () => {
    const { builder, rog } = dispatched();
    // A side branch whose commit is older than the start.
    clock = EARLIER;
    git(builder, "checkout", "-q", "-b", "side", "main");
    writeFileSync(join(builder, "side.txt"), "older work\n");
    git(builder, "add", "side.txt");
    git(builder, "commit", "-q", "-m", "older work");
    clock = SINCE;
    // Since the start the Task's branch only merges it in and adds an empty commit.
    git(builder, "checkout", "-q", BRANCH);
    git(builder, "merge", "-q", "--no-ff", "-m", "take side in", "side");
    git(builder, "commit", "-q", "--allow-empty", "-m", "nothing");
    git(builder, "push", "-q", "origin", BRANCH);
    squash(builder);
    expect(mergedProof(rog, T, { since })).toMatchObject({
      merged: false,
      unknown: true,
    });
  });

  test("squashed: a commit and its revert since the start, on an earlier round's work, is no proof", () => {
    const { builder, rog } = dispatched();
    clock = EARLIER;
    build(builder);
    squash(builder);
    clock = SINCE;
    git(builder, "checkout", "-q", BRANCH);
    writeFileSync(join(builder, "more.txt"), "tried\n");
    git(builder, "add", "more.txt");
    git(builder, "commit", "-q", "-m", "tried");
    git(builder, "revert", "--no-edit", "HEAD");
    git(builder, "push", "-q", "origin", BRANCH);
    git(builder, "checkout", "-q", "main");
    expect(mergedProof(rog, T, { since })).toMatchObject({
      merged: false,
      unknown: true,
    });
  });
});

describe("a landing that cannot reach origin", () => {
  test("says it cannot know of a reported commit that is not on main as last seen, never a plain not on main", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    git(rog, "fetch", "-q", "origin", work);
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const records = [
      rec("ship.report", SINCE, { sha: work, changed: 1 }, `cmd-${T}`),
    ];
    const p = mergedProof(rog, T, { since, records, askOrigin: true });
    expect(p).toMatchObject({
      merged: false,
      unknown: true,
      origin: "unreachable",
    });
    expect(p.why).toContain("cannot know");
  });
});

describe("a commit pushed after the merge and after the watcher's last reading (P30.SS1.SH1.T89)", () => {
  /** Merged on origin and read by the watcher here; then `late` is pushed, which that reading does not hold. */
  async function lateCommit(merge: (builder: string) => void) {
    const { builder, rog } = dispatched();
    build(builder);
    merge(builder);
    await readOrigin(rog);
    const late = build(builder, "late.txt", "one more");
    return { builder, rog, late };
  }

  for (const [how, merge] of [
    ["a merge commit", mergeCommit],
    ["a squash", squash],
  ] as const)
    test(`${how}: the Task stays in review and the sweep names the commit that is not on main`, async () => {
      const { rog, late } = await lateCommit(merge);
      const r = await sweep(rog);
      expect(r.closed).toEqual([]);
      expect(status(rog)).toBe("review");
      expect(r.unproven.map((u) => u.task)).toEqual([T]);
      expect(r.unproven[0]?.why).toContain(
        `${late.slice(0, 8)} is not on main`,
      );
    });

  test("it is still named once the watcher has read the new commit, and closes when that is merged too", async () => {
    const { builder, rog, late } = await lateCommit(mergeCommit);
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven[0]?.why).toContain(`${late.slice(0, 8)} is not on main`);
    expect(r.unproven[0]?.why).toContain("merged an earlier part");
    mergeCommit(builder);
    expect((await settleReviews(rog)).closed).toEqual([T]);
    expect(status(rog)).toBe("done");
  });

  test("origin does not answer: the Task stays in review and says so, also with the agent's report on record here", async () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    mergeCommit(builder);
    await readOrigin(rog);
    await appendEvent(rog, {
      kind: "ship.report",
      actor: `cmd-${T}`,
      data: { state: "done", line: "built", sha: work, changed: 1 },
    });
    const url = git(rog, "remote", "get-url", "origin");
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const r = await sweep(rog);
    expect(r.closed).toEqual([]);
    expect(status(rog)).toBe("review");
    expect(r.unproven.map((u) => u.task)).toEqual([T]);
    expect(r.unproven[0]?.why).toContain("origin did not answer");
    git(rog, "remote", "set-url", "origin", url);
    expect((await sweep(rog)).closed).toEqual([T]);
  });

  test("a landing does not pass it as landed while origin does not answer", async () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    mergeCommit(builder);
    git(rog, "fetch", "-q", "origin");
    git(rog, "branch", "-f", "--no-track", BRANCH, work);
    const at = { base: "main", here: "rog", since };
    expect(branchHome(rog, T, at).kind).toBe("in-origin");
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    // The branch is here with nothing reported, then with its report on record.
    expect(branchHome(rog, T, at).kind).toBe("elsewhere");
    await appendEvent(rog, {
      kind: "ship.report",
      actor: `cmd-${T}`,
      data: { state: "done", line: "built", sha: work, changed: 1 },
    });
    const home = branchHome(rog, T, at);
    expect(home).toMatchObject({ kind: "elsewhere" });
    expect(home.kind === "elsewhere" && home.reason).toContain(
      "origin did not answer",
    );
  });

  test("the reading before a close leaves the watcher's own record as it was", async () => {
    const { rog } = await lateCommit(mergeCommit);
    const kept = readOriginRead(rog);
    await sweep(rog);
    expect(readOriginRead(rog)).toEqual(kept);
  });
});

/** A path as git's shell reads it on every system: forward slashes (it eats a backslash). */
const fwd = (path: string) => path.replaceAll("\\", "/");
/** The command git runs for a script at `path`: through sh, the path quoted. */
const viaSh = (path: string) => `sh "${fwd(path)}"`;

describe("a sweep over many Tasks", () => {
  const COUNT = 25;
  const ids = Array.from({ length: COUNT }, (_, i) => `P28.SS1.SH1.T${i + 1}`);
  /**
   * What a sweep may take beyond its one wait for origin: a guard against one that hangs, not a measure of its speed: on a
   * busy PC a sound sweep took 6.8 s (task P30.SS1.SH1.T97). What it costs is held by the counts of git starts and
   * of times origin is asked, which are the same on every machine.
   */
  const HANG_MS = 30_000;
  /** The wait for an origin that does not answer (CLOSE_READ_MS in src/review-close.ts). */
  const ORIGIN_WAIT_MS = 10_000;
  /** A whole test's limit: above the guards, so that a hang is named by them. */
  const TEST_MS = 120_000;

  /** 25 Tasks in review, each built and pushed; the first five merged. `rog` counts each time origin is asked. */
  function fleet(): {
    rog: string;
    calls: () => number;
    slowFrom: (call: number) => void;
  } {
    const { builder, rog } = dispatched();
    for (const id of ids) {
      git(builder, "checkout", "-q", "-b", `sweep/${id}`, "main");
      writeFileSync(join(builder, `${id}.txt`), `${id}\n`);
      git(builder, "add", `${id}.txt`);
      git(builder, "commit", "-q", "-m", id);
      git(builder, "branch", "-f", `fleet/cmd/${id}`, "HEAD");
    }
    git(builder, "checkout", "-q", "main");
    for (const id of ids.slice(0, 5))
      git(
        builder,
        "merge",
        "-q",
        "--no-ff",
        "-m",
        `Merge fleet/cmd/${id} into main`,
        `fleet/cmd/${id}`,
      );
    git(
      builder,
      "push",
      "-q",
      "--force",
      "origin",
      "main",
      "refs/heads/fleet/cmd/*",
    );
    const p = plan(STARTED);
    const one = p.items.find((i) => i.id === T) as Plan["items"][number];
    p.items = [
      ...p.items.filter((i) => i.id !== T),
      ...ids.map((id, i) => ({ ...one, id, ref: i + 1 })),
    ];
    writeFileSync(planPath(rog), `${JSON.stringify(p, null, 1)}\n`);
    // A stand-in for origin: every time this machine asks it (an ls-remote or a fetch) one line is written,
    // and from the call numbered in `slow` on (counted from 0) it does not answer in time.
    const log = join(base, `asked${n}.log`);
    const slow = join(base, `slow-from${n}`);
    const pack = join(base, `upload-pack${n}.sh`);
    writeFileSync(
      pack,
      [
        "#!/bin/sh",
        `n=$(wc -l < "${fwd(log)}" | tr -d ' ')`,
        `echo asked >> "${fwd(log)}"`,
        `if [ "$n" -ge "$(cat "${fwd(slow)}")" ]; then sleep 12 >/dev/null 2>&1; exit 1; fi`,
        'exec git upload-pack "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    writeFileSync(log, "");
    writeFileSync(slow, "9999\n");
    git(rog, "config", "remote.origin.uploadpack", viaSh(pack));
    return {
      rog,
      calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean).length,
      slowFrom: (call: number) => writeFileSync(slow, `${call}\n`),
    };
  }

  test(
    "the sweep asks origin only about what it closes: 25 Tasks are swept with few git starts on what the watcher read",
    async () => {
      const { rog, calls } = fleet();
      // Nothing read yet: the sweep asks nobody, closes nothing and says why.
      let t0 = performance.now();
      const g0 = gitStartCount();
      const first = await sweep(rog, elsewhere);
      // Git is started a few times for the whole sweep, not several times for each Task.
      expect(gitStartCount() - g0).toBeLessThan(10);
      expect(performance.now() - t0).toBeLessThan(HANG_MS);
      expect(calls()).toBe(0);
      expect(first.closed).toEqual([]);
      expect(first.unproven.length).toBe(COUNT);
      expect(first.unproven[0]?.why).toContain("has not been read");
      expect(first.originRead).toBeUndefined();
      // The watcher's pass: one ls-remote, main, and the 25 branches five at a time.
      const read = await readOrigin(rog);
      expect(read).toMatchObject({ ok: true, left: [] });
      expect(read.read.length).toBe(COUNT);
      const asked = calls();
      expect(asked).toBe(1 + 1 + COUNT / 5);
      t0 = performance.now();
      const g1 = gitStartCount();
      const r = await sweep(rog, elsewhere);
      expect(gitStartCount() - g1).toBeLessThan(120);
      expect(performance.now() - t0).toBeLessThan(HANG_MS);
      // The five it closes are read on origin once more, in one ls-remote; nothing moved, so nothing is fetched.
      expect(calls()).toBe(asked + 1);
      expect(r.closed.sort()).toEqual(ids.slice(0, 5).sort());
      expect(r.unproven).toEqual([]);
      expect(Date.now() - Date.parse(r.originRead ?? "")).toBeLessThan(60_000);
    },
    TEST_MS,
  );

  test(
    "a slow origin: each finished group is kept, the next pass goes on from there, and the sweep waits for it once and closes nothing",
    async () => {
      const { rog, calls, slowFrom } = fleet();
      // The ls-remote, main and the first two groups arrive; after that origin does not answer in time.
      slowFrom(4);
      const cut = await readOrigin(rog, { timeoutMs: 5000, budgetMs: 6000 });
      expect(cut.ok).toBe(true);
      expect(cut.read).toEqual(ids.slice(0, 10));
      expect(cut.left.length).toBe(15);
      // The sweep goes by the ten that were read. It asks origin once about the five that look merged, for 10 s at
      // most, and closes none of them without an answer; the rest have not been read.
      const before = calls();
      const t0 = performance.now();
      const r = await sweep(rog, elsewhere);
      expect(performance.now() - t0).toBeLessThan(ORIGIN_WAIT_MS + HANG_MS);
      expect(calls()).toBe(before + 1);
      expect(r.closed).toEqual([]);
      const why = new Map(r.unproven.map((u) => [u.task, u.why]));
      expect([...why.keys()].sort()).toEqual(
        [...ids.slice(0, 5), ...ids.slice(10)].sort(),
      );
      expect(why.get(ids[0] as string)).toContain("origin did not answer");
      expect(why.get(ids[10] as string)).toContain("has not been read");
      // Origin answers again: the ten read are not fetched again, the 15 left are.
      slowFrom(9999);
      const asked = calls();
      const rest = await readOrigin(rog);
      expect(rest).toMatchObject({ ok: true, left: [] });
      expect(rest.read.length).toBe(COUNT);
      expect(calls() - asked).toBe(1 + 15 / 5);
      const last = await sweep(rog, elsewhere);
      expect(last.closed.sort()).toEqual(ids.slice(0, 5).sort());
      expect(last.unproven).toEqual([]);
    },
    TEST_MS,
  );

  test("an origin that does not answer at all changes nothing, and an old reading is not gone by", async () => {
    const { rog, slowFrom } = fleet();
    await readOrigin(rog);
    const kept = readFileSync(
      join(rog, ".fleet", "ledger", "origin-read.json"),
      "utf8",
    );
    slowFrom(0);
    const r = await readOrigin(rog, { timeoutMs: 1500, budgetMs: 2500 });
    expect(r).toMatchObject({ ok: false, read: [] });
    expect(
      readFileSync(join(rog, ".fleet", "ledger", "origin-read.json"), "utf8"),
    ).toBe(kept);
    const seen = readOriginRead(rog);
    const id = ids[10] as string;
    expect(originFresh(seen, id)).toEqual({ fresh: true });
    const later = originFresh(seen, id, Date.now() + 3 * 3600_000);
    expect(later.fresh).toBe(false);
    expect(later.unreached).toContain("3 h ago");
    expect(originFresh(seen, "P28.SS1.SH1.T99").fresh).toBe(false);
  });
});

describe("a machine whose origin/main is old", () => {
  /** The work is merged on origin; the ROG has the branch's tip but main as it was at dispatch. */
  function mergedButMainOldHere(): { rog: string; work: string } {
    const { builder, rog } = dispatched();
    const work = build(builder);
    mergeCommit(builder);
    git(
      rog,
      "fetch",
      "-q",
      "origin",
      `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`,
    );
    expect(git(rog, "rev-parse", `origin/${BRANCH}`)).toBe(work);
    expect(
      spawnSync("git", ["merge-base", "--is-ancestor", work, "origin/main"], {
        cwd: rog,
      }).status,
    ).toBe(1); // main here does not hold it yet
    return { rog, work };
  }

  test("fetches main before it says not on main, and closes the Task", async () => {
    const { rog, work } = mergedButMainOldHere();
    const p = mergedProof(rog, T, { since });
    expect(p.merged).toBe(true);
    expect(
      spawnSync("git", ["merge-base", "--is-ancestor", work, "origin/main"], {
        cwd: rog,
      }).status,
    ).toBe(0);
  });

  test("the sweep fetches main once and closes it", async () => {
    const { rog } = mergedButMainOldHere();
    expect((await settleReviews(rog)).closed).toEqual([T]);
    expect(status(rog)).toBe("done");
  });

  test("with origin out of reach it says it cannot know, never a plain not on main", async () => {
    const { rog } = mergedButMainOldHere();
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("cannot know");
    // Told by the caller that the fetch failed: the same, with no second try.
    expect(mergedProof(rog, T, { since, fresh: false })).toMatchObject({
      merged: false,
      unknown: true,
    });
    const r = await settleReviews(rog);
    expect(r.closed).toEqual([]);
    expect(r.unproven[0]?.why).toContain("cannot know");
    expect(status(rog)).toBe("review");
  });

  test("a branch truly not on main, with main fetched, is a plain not on main", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    git(rog, "fetch", "-q", "origin");
    const p = mergedProof(rog, T, { since });
    expect(p).toMatchObject({ merged: false, unknown: false });
    expect(p.why).toContain(`${work.slice(0, 8)} is not on main`);
  });
});

describe("the commit the agent last reported", () => {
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
      rec("ship.report", SINCE, { sha: work, changed: 1 }, `cmd-${T}`),
    ];
    // Not merged as far as this machine sees; but main here may be old and origin cannot be asked.
    const p = mergedProof(rog, T, { records, since });
    expect(p).toMatchObject({ merged: false, unknown: true });
    expect(p.why).toContain("last reported");
    expect(p.why).toContain("cannot know");
  });

  test("closes the Task with origin unreachable once it is on main here", () => {
    const { builder, rog } = dispatched();
    const work = build(builder);
    mergeCommit(builder);
    git(rog, "pull", "-q", "--no-rebase");
    git(rog, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const records = [
      rec("ship.report", SINCE, { sha: work, changed: 1 }, `cmd-${T}`),
    ];
    expect(mergedProof(rog, T, { since }).merged).toBe(false); // nothing recorded: not known
    expect(mergedProof(rog, T, { records, since }).merged).toBe(true);
  });
});
