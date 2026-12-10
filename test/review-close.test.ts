// Task P4.SS1.SH1.T1: finished work never waits on the owner. `fleetctl bearings` (what the Decisions page reads,
// on every machine) closes a Task in review whose branch is already on main, and answers the fixed-option decision
// of any other Task in review under T84's rule, accepting the Task; outward work keeps its decision open. Done and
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

function machine(dir: string): string {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  commission(dir, { fleetHome });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan(), null, 1)}\n`);
  return dir;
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
  git(seed, "merge", "-q", "--ff-only", `fleet/cmd/${T1}`);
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
    expect(branchMerged(pc, T1)).toBe(true);
    expect(branchMerged(pc, T2)).toBe(false);
    expect(branchMerged(pc, T4)).toBe(false); // no branch at all
  });

  test("bearings closes it as done, accepted in words that say why, in the shared plan too", async () => {
    const { pc } = fleet();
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
    const r = await settleReviews(pc);
    expect(r.closed).toEqual([T1]);
    expect(r.accepted).toEqual([]);
    expect(item(pc, T2)?.status).toBe("review");
  });

  test("done on the Mac reaches the PC through the shared plan", async () => {
    const { pc, mac } = fleet();
    // The Mac lands nothing new: it only sees T1 is merged. The PC has not read its bearings yet.
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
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

  test("outward work keeps its decision open for the owner and is not accepted", async () => {
    const { pc } = fleet();
    const r = await settleReviews(pc);
    expect(r.waiting.map((w) => w.task)).toEqual([T3]);
    expect(item(pc, T3)?.accepted).toBeUndefined();
    const d = (readPlan(pc) as Plan).items.filter((i) => i.hold?.origin === T3);
    expect(d).toHaveLength(1);
    expect(d[0]?.hold?.state).toBe("open");
    await settleReviews(pc);
    expect(
      (readPlan(pc) as Plan).items.filter((i) => i.hold?.origin === T3),
    ).toHaveLength(1);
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

  test("an accepted Task is put on the landing queue through the given hook", async () => {
    const { pc } = fleet();
    const landed: string[] = [];
    await settleReviews(pc, { land: async (_r, t) => void landed.push(t) });
    expect(landed).toEqual([T2]);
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
