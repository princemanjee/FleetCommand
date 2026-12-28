// Task P4.SS1.SH1.T1: finished work never waits on the owner. `fleetctl bearings` (what the Decisions page reads,
// on every machine) closes a Task in review whose branch is already on main, and answers the fixed-option decision
// of any other Task in review under T84's rule, accepting the Task; outward work waits for the First Mate. Done and
// acceptance are written to the shared plan, so the other machine shows them after its pull. A bare origin and
// two clones stand in for the PC and the Mac.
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
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  AUTO_WORDS,
  commitDecisions,
  UNBLOCK_TEXT,
} from "../src/decision-files.ts";
import { pushDecisions } from "../src/decision-push.ts";
import { readLandQueue } from "../src/land.ts";
import { ledgerPath } from "../src/ledger.ts";
import { readOrigin } from "../src/origin-read.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import {
  acceptItem,
  moveItem,
  type Plan,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import {
  branchMerged,
  MERGED_WORDS,
  REVIEW_WORDS,
  settleReviews,
} from "../src/review-close.ts";
import { ownerGatePhrase, saysNeverMain } from "../src/review-hold-back.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-review-close-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const T1 = "P1.SS1.SH1.T1"; // merged
const T2 = "P1.SS1.SH1.T2"; // finished, not merged
const T3 = "P1.SS1.SH1.T3"; // outward work
const T4 = "P1.SS1.SH1.T4"; // still being worked on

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
  const task = (
    id: string,
    ref: number,
    title: string,
    status: "review" | "doing",
  ) => ({
    id,
    level: "task" as const,
    parent: "P1.SS1.SH1",
    title,
    status,
    desc: "",
    ref,
    after: [],
    priority: "normal" as const,
    // Started before any of its commits (task P30.SS1.SH1.T67: only work since the start counts as merged).
    started: "2026-01-01T00:00:00Z",
  });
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
      task(T1, 1, "Build the store", "review"),
      task(T2, 2, "Build the screen", "review"),
      task(T3, 3, "Publish the release notes", "review"),
      task(T4, 4, "Build the report", "doing"),
    ],
  };
}

function setLandAuto(root: string, auto: boolean): void {
  writeFileSync(
    join(root, ".fleet", "ops.toml"),
    `schema_version = 1\nland = { auto = ${auto} }\n`,
  );
}

function machine(dir: string): string {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  commission(dir, { fleetHome });
  // The automatic accept runs only where accepted work is not landed (task P30.SS1.SH1.T16).
  setLandAuto(dir, false);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan(), null, 1)}\n`);
  proofHeld(dir, T1, `origin/fleet/cmd/${T1}`);
  proofHeld(dir, T2, `origin/fleet/cmd/${T2}`);
  return dir;
}

/** `task` was reported done with a proof that held in a second run, as every accept needs (task P29.SS2.SH1.T1). */
function proofHeld(dir: string, task: string, ref: string): void {
  const commit = git(dir, "rev-parse", ref);
  const sha256 = task.slice(-1).repeat(64);
  const lines = [
    {
      kind: "ship.report",
      actor: `cmd-${task}`,
      data: { state: "done", line: "built", proof: { sha256, commit } },
    },
    {
      kind: "task.proof_checked",
      actor: "fleetctl",
      data: { task, sha256, commit, held: true },
    },
  ].map((r, i) =>
    JSON.stringify({
      v: 1,
      id: `${task}-${i}`,
      ts: "2026-12-01T00:00:00.000Z",
      ...r,
    }),
  );
  appendFileSync(ledgerPath(dir), `${lines.join("\n")}\n`);
}

let n = 0;
/** A bare origin and two clones; T1's branch is merged into main on origin, T2's is not. */
function fleet(): { pc: string; mac: string } {
  n++;
  const origin = join(base, `origin${n}.git`);
  const seed = join(base, `seed${n}`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", seed);
  git(seed, "config", "user.name", "Test");
  git(seed, "config", "user.email", "test@example.invalid");
  writeFileSync(join(seed, "README.md"), "x\n");
  git(seed, "add", "README.md");
  git(seed, "commit", "-q", "-m", "start");
  for (const t of [T1, T2]) {
    git(seed, "checkout", "-q", "-b", `fleet/cmd/${t}`, "main");
    writeFileSync(join(seed, `${t}.txt`), `${t}\n`);
    git(seed, "add", `${t}.txt`);
    git(seed, "commit", "-q", "-m", t);
  }
  git(seed, "checkout", "-q", "main");
  // A merge commit: a fast-forward is proven only where a record of the work is (task P30.SS1.SH1.T67).
  git(
    seed,
    "merge",
    "-q",
    "--no-ff",
    "-m",
    `Merge fleet/cmd/${T1} into main`,
    `fleet/cmd/${T1}`,
  );
  git(seed, "push", "-q", origin, "main", `fleet/cmd/${T1}`, `fleet/cmd/${T2}`);
  const pc = join(base, `pc${n}`);
  const mac = join(base, `mac${n}`);
  git(base, "clone", "-q", origin, pc);
  git(base, "clone", "-q", origin, mac);
  return { pc: machine(pc), mac: machine(mac) };
}

const item = (root: string, id: string) =>
  (readPlan(root) as Plan).items.find((i) => i.id === id);

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const ENV = ["FLEETCTL_NO_AUTO_APPROVE", "FLEETCTL_NO_SHARED_PLAN"] as const;
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
});

describe("a Task whose branch is already on main", () => {
  test("branchMerged reads origin's branch against origin's main", () => {
    const { pc } = fleet();
    const since = Date.parse("2026-01-01T00:00:00Z");
    expect(branchMerged(pc, T1, { since })).toBe(true);
    // With no start time known, its work cannot be told from an earlier round's (task P30.SS1.SH1.T67).
    expect(branchMerged(pc, T1)).toBe(false);
    expect(branchMerged(pc, T2, { since })).toBe(false);
    expect(branchMerged(pc, T4)).toBe(false); // no branch at all
  });

  test("bearings closes it as done, accepted in words that say why, in the shared plan too", async () => {
    const { pc } = fleet();
    await readOrigin(pc); // the watcher reads origin; bearings never does
    const r = await run("bearings", "--root", pc, "--json");
    expect(r.code).toBe(0);
    const t = item(pc, T1);
    expect(t?.status).toBe("done");
    expect(t?.accepted?.words).toBe(MERGED_WORDS);
    const shared = JSON.parse(readFileSync(sharedPlanPath(pc), "utf8"));
    expect(shared.items.find((i: { id: string }) => i.id === T1).status).toBe(
      "done",
    );
    // It is no longer work in flight anywhere in the bearings.
    const doc = JSON.parse(r.out);
    const inFlight = doc.work.flatMap((w: { inFlight: { id: string }[] }) =>
      w.inFlight.map((i) => i.id),
    );
    expect(inFlight).not.toContain(T1);
  });

  test("it closes even with the standing order off (merged work is not a decision)", async () => {
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
    const { pc } = fleet();
    await readOrigin(pc);
    const r = await settleReviews(pc);
    expect(r.closed).toEqual([T1]);
    expect(r.accepted).toEqual([]);
    expect(item(pc, T2)?.status).toBe("review");
  });

  test("done on the Mac reaches the PC through the shared plan", async () => {
    const { pc, mac } = fleet();
    // The Mac lands nothing new: it only sees T1 is merged. The PC has not read its bearings yet.
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
    await readOrigin(mac);
    await settleReviews(mac);
    expect(commitDecisions(mac).committed).toBe(true);
    expect(pushDecisions(mac).line).toMatch(/pushed/);
    expect(item(pc, T1)?.status).toBe("review");
    git(pc, "pull", "-q", "--no-rebase");
    expect(item(pc, T1)?.status).toBe("done");
    expect(item(pc, T1)?.accepted?.words).toBe(MERGED_WORDS);
  });
});

describe("a finished Task not merged yet", () => {
  test("its fixed-option decision is answered at once and the Task accepted; nothing waits on the owner", async () => {
    const { pc } = fleet();
    const r = await run("bearings", "--root", pc, "--json");
    expect(r.code).toBe(0);
    expect(item(pc, T2)?.accepted?.words).toBe(REVIEW_WORDS);
    const d = (readPlan(pc) as Plan).items.find((i) => i.hold?.origin === T2);
    expect(d?.hold?.state).toBe("answered");
    expect(d?.hold?.answer?.option).toBe(UNBLOCK_TEXT);
    expect(d?.hold?.answer?.words).toBe(AUTO_WORDS);
    const doc = JSON.parse(r.out);
    const open = doc.decisions.flatMap(
      (g: { holds: { gates: { id: string } }[] }) =>
        g.holds.map((h) => h.gates.id),
    );
    expect(open).not.toContain(T2);
    // A second read changes nothing: one decision, one acceptance.
    await run("bearings", "--root", pc, "--json");
    expect(
      (readPlan(pc) as Plan).items.filter((i) => i.hold?.origin === T2),
    ).toHaveLength(1);
  });

  test("outward work is not accepted and gets no decision for the owner: it waits for the First Mate", async () => {
    const { pc } = fleet();
    const r = await settleReviews(pc);
    expect(r.waiting.map((w) => w.task)).toEqual([T3]);
    expect(item(pc, T3)?.accepted).toBeUndefined();
    const d = (readPlan(pc) as Plan).items.filter((i) => i.hold?.origin === T3);
    expect(d).toEqual([]);
    expect((await settleReviews(pc)).waiting.map((w) => w.task)).toEqual([T3]);
  });

  test("the owner's own answer stands: kept back, the Task is not accepted", async () => {
    const { pc } = fleet();
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
    await run(
      "hold",
      T2,
      "--root",
      pc,
      "--prompt",
      "Ready for review: Build the screen",
      "--option",
      "Unblock it: carry on with the recommended next step",
      "--reason",
      "go",
      "--option",
      "Keep it blocked for now",
      "--reason",
      "wait",
      "--recommend",
      "1",
      "--no-suggest",
    );
    const id = (readPlan(pc) as Plan).items.find((i) => i.hold?.origin === T2)
      ?.id as string;
    await run(
      "hold",
      "answer",
      id,
      "--root",
      pc,
      "--option",
      "2",
      "--words",
      "not yet",
    );
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    const r = await settleReviews(pc);
    expect(r.accepted).not.toContain(T2);
    expect(item(pc, T2)?.accepted).toBeUndefined();
  });
});

/** Change task `id` in the plan at `root` (as a later `task set` would). */
function patch(root: string, id: string, p: Partial<PlanItemLike>): void {
  const doc = JSON.parse(readFileSync(planPath(root), "utf8")) as Plan;
  const i = doc.items.find((x) => x.id === id);
  if (i === undefined) throw new Error(`no ${id}`);
  Object.assign(i, p);
  writeFileSync(planPath(root), `${JSON.stringify(doc, null, 1)}\n`);
}
type PlanItemLike = Plan["items"][number];

/** Add a Task in review to the plan at `root`. */
function addReview(root: string, id: string, title: string, desc = ""): void {
  const doc = JSON.parse(readFileSync(planPath(root), "utf8")) as Plan;
  doc.items.push({
    id,
    level: "task",
    parent: "P1.SS1.SH1",
    title,
    status: "review",
    desc,
    ref: doc.items.length + 1,
    after: [],
    priority: "normal",
    started: "2026-01-01T00:00:00Z",
  });
  writeFileSync(planPath(root), `${JSON.stringify(doc, null, 1)}\n`);
}

/** Commit `file` on a new local branch `fleet/cmd/<task>` from `from`, with message `msg`. */
function branch(root: string, task: string, from: string, msg: string): void {
  git(root, "checkout", "-q", "-b", `fleet/cmd/${task}`, from);
  writeFileSync(join(root, `${task}.txt`), `${task}\n`);
  git(root, "add", `${task}.txt`);
  git(root, "commit", "-q", "-m", msg);
  git(root, "checkout", "-q", "main");
}

/** T2 (finished, not merged) is left waiting: not accepted, not landed, no new decision held, never automatic. */
async function leftForOwner(pc: string, why: RegExp): Promise<void> {
  const r = await settleReviews(pc);
  expect(r.accepted).not.toContain(T2);
  expect(item(pc, T2)?.accepted).toBeUndefined();
  expect(item(pc, T2)?.status).toBe("review");
  const w = r.waiting.find((x) => x.task === T2);
  expect(w?.why).toMatch(why);
  const holds = (readPlan(pc) as Plan).items.filter(
    (i) => i.hold?.origin === T2,
  );
  expect(holds.some((h) => h.hold?.answer?.words === AUTO_WORDS)).toBe(false);
  // A second read changes nothing: still left, no second decision.
  const again = await settleReviews(pc);
  expect(again.accepted).not.toContain(T2);
  expect(
    (readPlan(pc) as Plan).items.filter((i) => i.hold?.origin === T2),
  ).toHaveLength(holds.length);
}

describe("work that waits for the owner is never accepted automatically (P4.SS1.SH1.T11)", () => {
  test("the words that ask for the owner are read; ordinary words are not", () => {
    for (const s of [
      "Report done with the clip; the owner signs off.",
      "The owner's sign-off, with its date, goes under Comments.",
      "Done when the owner plays it on the PC.",
      "Waits until the owner approves the art.",
      "Owner check-in before landing.",
      "needs an owner check in on the Mac",
      "Owner has seen the Queen clip and signs off",
      "sign-off by the owner",
    ])
      expect(ownerGatePhrase(s)).toBeDefined();
    for (const s of [
      "Build the store. The owner's standing order: merge when done.",
      "Report to the supervisor, never to the owner.",
      "Owner notes that apply to every piece: no big strike star.",
    ])
      expect(ownerGatePhrase(s)).toBeUndefined();
    for (const s of [
      "Integration branch: never land on main.",
      "Do not merge into main; the integration branch takes it.",
      "never lands on main",
    ])
      expect(saysNeverMain(s)).toBe(true);
    expect(saysNeverMain("Land on main when done.")).toBe(false);
  });

  test("its desc asks for the owner's sign-off (the Queen, 10 Dec)", async () => {
    const { pc } = fleet();
    patch(pc, T2, {
      title: "14: The Queen to the quality bar",
      desc: "Tiara Beam in three sizes. Report done with the clip; the owner signs off.",
    });
    await leftForOwner(pc, /owner signs off/);
  });

  test("its ticket asks for the owner's sign-off: the issue numbered like the Task, in the feature that matches", async () => {
    const { pc } = fleet();
    patch(pc, T2, { title: "14: The Queen to the quality bar", desc: "" });
    const issues = (f: string) => join(pc, ".scratch", f, "issues");
    mkdirSync(issues("vfx-libraries"), { recursive: true });
    mkdirSync(issues("mvp"), { recursive: true });
    writeFileSync(
      join(issues("vfx-libraries"), "14-queen-to-quality-bar.md"),
      "# The Queen\n\nThe clip is linked under Comments. The owner's sign-off, with its date, goes under Comments.\n",
    );
    writeFileSync(
      join(issues("mvp"), "14-balance-soak-tool.md"),
      "# Balance soak tool\n\nRun 1000 duels.\n",
    );
    await leftForOwner(pc, /ticket 14-queen-to-quality-bar\.md/);
  });

  test("a ticket named by its path in the desc is read too, and one that asks nothing leaves the Task to the standing order", async () => {
    const { pc } = fleet();
    mkdirSync(join(pc, ".scratch", "f", "issues"), { recursive: true });
    writeFileSync(
      join(pc, ".scratch", "f", "issues", "03-store.md"),
      "Done when the owner plays the build on the PC.\n",
    );
    writeFileSync(
      join(pc, ".scratch", "f", "issues", "04-other.md"),
      "Build it.\n",
    );
    patch(pc, T2, { desc: "See .scratch/f/issues/03-store.md." });
    await leftForOwner(pc, /owner plays/);
    const { pc: pc2 } = fleet();
    mkdirSync(join(pc2, ".scratch", "f", "issues"), { recursive: true });
    writeFileSync(
      join(pc2, ".scratch", "f", "issues", "04-other.md"),
      "Build it.\n",
    );
    patch(pc2, T2, { desc: "See .scratch/f/issues/04-other.md." });
    expect((await settleReviews(pc2)).accepted).toContain(T2);
  });

  test("a Ship named for a ticket does not lend that ticket to each Task under it", async () => {
    const { pc } = fleet();
    patch(pc, "P1.SS1.SH1", { title: "Queen sprint: ticket 14" });
    mkdirSync(join(pc, ".scratch", "vfx", "issues"), { recursive: true });
    writeFileSync(
      join(pc, ".scratch", "vfx", "issues", "14-queen.md"),
      "The owner's sign-off goes under Comments.\n",
    );
    expect((await settleReviews(pc)).accepted).toContain(T2);
  });

  test("merged already but waiting for the owner's sign-off: not closed as done", async () => {
    const { pc } = fleet();
    await readOrigin(pc); // so T1 is proven merged
    patch(pc, T1, { desc: "The owner approves the clip before it counts." });
    const r = await settleReviews(pc);
    expect(r.closed).not.toContain(T1);
    expect(item(pc, T1)?.status).toBe("review");
    expect(item(pc, T1)?.accepted).toBeUndefined();
    expect(r.waiting.find((w) => w.task === T1)?.why).toMatch(/owner approves/);
  });

  test("only a ticket file is its ticket: owner words in CHANGELOG.md, a spec or a doc it names say nothing (P30.SS1.SH1.T99)", async () => {
    const { pc } = fleet();
    const words =
      "Another Task: the owner signs off. The owner approved the look.\n";
    const named = [
      "CHANGELOG.md",
      "docs/development.md",
      ".scratch/f/spec.md",
      ".scratch/f/issues/README.md",
    ];
    mkdirSync(join(pc, "docs"), { recursive: true });
    mkdirSync(join(pc, ".scratch", "f", "issues"), { recursive: true });
    for (const f of named) writeFileSync(join(pc, f), words);
    const desc = `Files: src/, test/, ${named.join(", ")}.`;
    await readOrigin(pc);
    patch(pc, T1, { desc });
    patch(pc, T2, { desc });
    const r = await settleReviews(pc);
    expect(r.waiting.map((w) => w.task)).not.toContain(T1);
    expect(r.waiting.map((w) => w.task)).not.toContain(T2);
    expect(r.closed).toContain(T1); // merged: done
    expect(r.accepted).toContain(T2); // finished: the standing order takes it
  });

  test("a ticket in an issues-<name> folder is read too", async () => {
    const { pc } = fleet();
    const dir = join(pc, ".scratch", "f", "issues-remaining");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "09-views.md"), "The owner signs off.\n");
    patch(pc, T2, { desc: "See .scratch/f/issues-remaining/09-views.md." });
    await leftForOwner(pc, /ticket 09-views\.md/);
  });

  test("merged and accepted: its sign-off is given, so it is closed as done and not reported (P30.SS1.SH1.T99)", async () => {
    const { pc } = fleet();
    await readOrigin(pc);
    patch(pc, T1, { desc: "The owner approves the clip before it counts." });
    await acceptItem(pc, T1, "seen, good");
    const r = await settleReviews(pc);
    expect(r.waiting.map((w) => w.task)).not.toContain(T1);
    expect(r.closed).toContain(T1);
    expect(item(pc, T1)?.status).toBe("done");
    expect(item(pc, T1)?.accepted?.words).toBe("seen, good");
  });

  test("done while the sweep runs: not reported as ready for review (P30.SS1.SH1.T99)", async () => {
    const { pc } = fleet();
    await readOrigin(pc);
    patch(pc, T2, { desc: "The owner signs off." });
    // The sweep has read the plan, with T2 in review, and closes T1: its clock is asked in that write, and T2
    // becomes accepted and done right after it, before the sweep goes on to T2.
    let sent = false;
    const planNow = () => {
      const at = new Date();
      if (!sent)
        queueMicrotask(() =>
          patch(pc, T2, {
            status: "done",
            accepted: { words: "seen, good", at: at.toISOString() },
          }),
        );
      sent = true;
      return at;
    };
    const r = await settleReviews(pc, { planNow });
    expect(r.closed).toContain(T1);
    expect(item(pc, T2)?.status).toBe("done");
    expect(r.waiting.map((w) => w.task)).not.toContain(T2);
  });

  test("a decision open on it", async () => {
    const { pc } = fleet();
    await run(
      "hold",
      T2,
      "--root",
      pc,
      "--prompt",
      "Approve the screen?",
      "--option",
      "Approve it",
      "--reason",
      "lands it",
      "--option",
      "Send it back",
      "--reason",
      "notes",
      "--recommend",
      "1",
      "--no-suggest",
    );
    await leftForOwner(pc, /decision on it is open/);
  });

  test("a decision the owner answered, even with Unblock it", async () => {
    const { pc } = fleet();
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
    await run(
      "hold",
      T2,
      "--root",
      pc,
      "--prompt",
      "Which colour for the screen?",
      "--option",
      "Unblock it: carry on with the recommended next step",
      "--reason",
      "go",
      "--option",
      "Keep it blocked for now",
      "--reason",
      "wait",
      "--recommend",
      "1",
      "--no-suggest",
    );
    const id = (readPlan(pc) as Plan).items.find((i) => i.hold?.origin === T2)
      ?.id as string;
    await run(
      "hold",
      "answer",
      id,
      "--root",
      pc,
      "--option",
      "1",
      "--words",
      "blue, then show me",
      "--owner-words",
    );
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    await leftForOwner(pc, /owner answered a decision/);
  });

  /** A question on T2, answered with its second option; by the First Mate unless `owners`. */
  async function answerSecond(
    pc: string,
    prompt: string,
    owners = false,
  ): Promise<void> {
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
    await run(
      "hold",
      T2,
      "--root",
      pc,
      "--prompt",
      prompt,
      "--option",
      "Blue",
      "--reason",
      "a",
      "--option",
      "Green",
      "--reason",
      "b",
      "--recommend",
      "1",
      "--no-suggest",
    );
    const id = (readPlan(pc) as Plan).items.find((i) => i.hold?.origin === T2)
      ?.id as string;
    if (owners)
      await run(
        "hold",
        "answer",
        id,
        "--root",
        pc,
        "--option",
        "2",
        "--words",
        "green",
        "--owner-words",
      );
    else await run("answer", id, "--root", pc, "--option", "2");
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    expect(item(pc, id)?.hold?.state).toBe("answered");
  }

  test("a question the First Mate answered holds nothing back (P30.SS1.SH1.T123)", async () => {
    const { pc } = fleet();
    await answerSecond(pc, "Which colour?");
    expect((await settleReviews(pc)).accepted).toContain(T2);
  });

  test("with landing by itself on, a Task the First Mate answered is listed for review, naming no owner", async () => {
    const { pc } = fleet();
    setLandAuto(pc, true);
    await answerSecond(pc, "Which colour?");
    const r = await settleReviews(pc);
    const why = r.waiting.find((w) => w.task === T2)?.why;
    expect(why).toBeDefined();
    expect(why).not.toMatch(/owner/i);
  });

  test("with landing by itself on, the line for a Task the owner answered names the owner", async () => {
    const { pc } = fleet();
    setLandAuto(pc, true);
    await answerSecond(pc, "Which colour?", true);
    const r = await settleReviews(pc);
    expect(r.waiting.find((w) => w.task === T2)?.why).toMatch(
      /the owner answered/,
    );
  });

  test("an answer to the review question other than unblock stands, whoever gave it", async () => {
    for (const owners of [false, true]) {
      const { pc } = fleet();
      await answerSecond(pc, "Ready for review: Build the screen", owners);
      const r = await settleReviews(pc);
      expect(r.accepted).not.toContain(T2);
      expect(item(pc, T2)?.accepted).toBeUndefined();
    }
  });

  test("its branch is stacked on another Task's branch that is not done", async () => {
    const { pc } = fleet();
    const T5 = "P1.SS1.SH1.T5";
    branch(pc, T4, "main", "Build the report");
    branch(pc, T5, `fleet/cmd/${T4}`, "Build the export");
    addReview(pc, T5, "Build the export");
    const r = await settleReviews(pc);
    expect(r.accepted).not.toContain(T5);
    expect(item(pc, T5)?.accepted).toBeUndefined();
    expect(r.waiting.find((w) => w.task === T5)?.why).toMatch(
      new RegExp(`carries ${T4.replace(/\./g, "\\.")}`),
    );
    // Once that Task is done, the stack no longer holds it back.
    patch(pc, T4, { status: "done" });
    const T6 = "P1.SS1.SH1.T6";
    branch(pc, T6, `fleet/cmd/${T4}`, "Build the import");
    addReview(pc, T6, "Build the import");
    // With no proof it waits, whatever else is settled.
    expect((await settleReviews(pc)).accepted).not.toContain(T6);
    proofHeld(pc, T6, `fleet/cmd/${T6}`);
    expect((await settleReviews(pc)).accepted).toContain(T6);
  });

  test("its branch carries a commit of another unfinished Task with no branch of its own", async () => {
    const { pc } = fleet();
    const T5 = "P1.SS1.SH1.T5";
    branch(pc, T5, "main", `Report numbers (${T4})`);
    addReview(pc, T5, "Build the export");
    const r = await settleReviews(pc);
    expect(r.accepted).not.toContain(T5);
    expect(r.waiting.find((w) => w.task === T5)?.why).toMatch(/not done/);
  });

  test("its desc says never land on main (integration-branch work)", async () => {
    const { pc } = fleet();
    patch(pc, T2, {
      desc: "Integration branch polish-packs: never land on main; the integration branch merges it.",
    });
    await leftForOwner(pc, /never lands on main/);
  });

  test("the ordinary finished Task beside them is still accepted", async () => {
    const { pc } = fleet();
    await readOrigin(pc);
    patch(pc, T3, { desc: "the owner signs off" });
    const r = await settleReviews(pc);
    expect(r.accepted).toEqual([T2]);
  });
});

describe("landing starts only on task accept (P30.SS1.SH1.T16)", () => {
  test("with land.auto on, a done report queues nothing; task accept queues it", async () => {
    const { pc } = fleet();
    setLandAuto(pc, true);

    expect((await run("bearings", "--root", pc, "--json")).code).toBe(0);
    const r = await settleReviews(pc);
    expect(r.accepted).toEqual([]);
    expect(r.waiting.find((w) => w.task === T2)?.why).toContain(
      "fleetctl task accept",
    );
    expect(item(pc, T2)?.accepted).toBeUndefined();
    expect(item(pc, T2)?.status).toBe("review");
    expect(readLandQueue(pc)).toEqual([]);

    const out: string[] = [];
    const code = await runPlanCommand(
      "task",
      ["accept", T2, "ship it", "--root", pc],
      {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        cwd: pc,
        env: {},
        callerRole: async () => undefined,
        land: {},
      },
    );
    expect(code).toBe(0);
    expect(readLandQueue(pc).map((e) => e.task)).toEqual([T2]);
  });
});

describe("task accept and task done write the shared plan", () => {
  test("each machine's next read shows the change, with no other write needed", async () => {
    const { pc } = fleet();
    const shared = () =>
      JSON.parse(readFileSync(sharedPlanPath(pc), "utf8")).items.find(
        (i: { id: string }) => i.id === T4,
      );
    // What `task accept` and `task done` run (the commands refuse inside an agent's copy, where this test runs).
    await acceptItem(pc, T4, "looks right");
    expect(shared().accepted.words).toBe("looks right");
    await moveItem(pc, T4, "done");
    expect(shared().status).toBe("done");
  });
});
