// Task P10.SS1.SH1.T74: a decision whose recommended route is the generic fallback never reaches the owner. The
// watcher records the recommended answer itself, reopens the task and steers or re-dispatches its worker; a task
// that is ready for review goes to the First Mate's queue, never to a held decision.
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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AutoUnblockDeps, autoUnblockPass } from "../src/auto-unblock.ts";
import { commission } from "../src/commission.ts";
import { autoApproveSkip } from "../src/decision-files.ts";
import { fallbackOptions } from "../src/decision-options.ts";
import { addHold, holdBlockedTasks, holdTask } from "../src/hold.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  moveItem,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import { settleReviews } from "../src/review-close.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-auto-unblock-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const WORDS = "auto-approved: recommended route, owner order 7 Dec 07:45";
const T1 = "P10.SS1.SH1.T58";
const B45 =
  "Fix bug B45: two Mac spacedocks with one name hide each other on the PC";

function task(id: string, title: string, status: PlanItem["status"]): PlanItem {
  return {
    id,
    level: "task",
    parent: "P10.SS1.SH1",
    title,
    status,
    desc: "",
    ref: 1,
    after: [],
    priority: "high",
    ...(status === "todo" ? {} : { started: "2026-12-07T06:00:00.000Z" }),
  };
}

function plan(...tasks: PlanItem[]): Plan {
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
      lvl("P10", "epic", null),
      lvl("P10.SS1", "feature", "P10"),
      lvl("P10.SS1.SH1", "sprint", "P10.SS1"),
      ...tasks,
    ],
  };
}

let n = 0;
let fleetHome = "";
function repo(p: Plan): string {
  n++;
  fleetHome = join(base, `home${n}`);
  const root = join(base, `repo${n}`);
  mkdirSync(root);
  const r = spawnSync("git", ["init", "-q", "-b", "main", root]);
  if (r.status !== 0) throw new Error("git init failed");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(p, null, 1)}\n`);
  return root;
}

function held(
  root: string,
  input: {
    prompt?: string;
    options?: ReturnType<typeof fallbackOptions>;
    source?: string;
  },
): string {
  const options = input.options ?? fallbackOptions("task");
  const { plan: next, item } = addHold(readPlan(root) as Plan, {
    origin: T1,
    prompt: input.prompt ?? "Blocked in the plan",
    options,
    reasons: "r",
    ...(input.source === undefined ? {} : { source: input.source }),
  });
  writeFileSync(planPath(root), `${JSON.stringify(next, null, 1)}\n`);
  return item.id;
}

const item = (root: string, id: string) =>
  (readPlan(root) as Plan).items.find((i) => i.id === id);

function deps(o: { told?: "told" | "none" | "unknown"; berth?: boolean } = {}) {
  const steered: string[] = [];
  const dispatched: string[] = [];
  const queued: string[] = [];
  const d: AutoUnblockDeps = {
    hasBerth: () => o.berth !== false,
    steer: async (_root, t) => {
      steered.push(t);
      return o.told ?? "told";
    },
    dispatch: async (_root, t) => {
      dispatched.push(t);
    },
    firstMate: (t) => {
      queued.push(t);
    },
  };
  return { d, steered, dispatched, queued };
}

const was = {
  auto: process.env.FLEETCTL_NO_AUTO_APPROVE,
};
beforeEach(() => {
  delete process.env.FLEETCTL_NO_AUTO_APPROVE;
});
afterEach(() => {
  if (was.auto === undefined) delete process.env.FLEETCTL_NO_AUTO_APPROVE;
  else process.env.FLEETCTL_NO_AUTO_APPROVE = was.auto;
});

describe("which decisions are the recommended route", () => {
  test("the fixed blocked-task options, and a hold's fixed Yes / No / Not now", () => {
    expect(
      autoApproveSkip({ prompt: "q", options: fallbackOptions("task") }),
    ).toBeUndefined();
    expect(
      autoApproveSkip({ prompt: "q", options: fallbackOptions("hold") }),
    ).toBeUndefined();
  });

  test("Unblock it recommended beside fixed options of either kind", () => {
    const [unblock] = fallbackOptions("task");
    const [, no] = fallbackOptions("hold");
    expect(
      autoApproveSkip({
        prompt: "q",
        options: [unblock, no] as ReturnType<typeof fallbackOptions>,
      }),
    ).toBeUndefined();
  });

  test("Yes, go ahead typed as a real option is a real decision", () => {
    expect(
      autoApproveSkip({
        prompt: "q",
        options: fallbackOptions("hold").map(({ fallback: _f, ...o }) => o),
      }),
    ).toBeDefined();
  });

  test("a question a document records as the owner's stays", () => {
    expect(
      autoApproveSkip({
        prompt: "q",
        options: fallbackOptions("hold"),
        source: "docs/adr/0001.md",
      }),
    ).toBeDefined();
  });
});

describe("the watcher's pass", () => {
  test("the B45 case: a blocked task with no decision is held, approved and reopened", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const x = deps();
    await autoUnblockPass(root, x.d);
    const d = item(root, `${T1}.D1`)?.hold;
    expect(d?.state).toBe("answered");
    expect(d?.answer?.words).toBe(WORDS);
    expect(item(root, T1)?.status).toBe("doing");
    expect(x.steered).toEqual([T1]);
  });

  test("a fallback decision that is already open (held earlier, or on another machine) is answered", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const id = held(root, {});
    const x = deps();
    await autoUnblockPass(root, x.d);
    expect(item(root, id)?.hold?.answer?.words).toBe(WORDS);
    expect(item(root, T1)?.status).toBe("doing");
  });

  test("a hold with only Yes, go ahead / No / Not now is answered with Yes, go ahead", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const id = held(root, {
      prompt: "Carry on with the second half?",
      options: fallbackOptions("hold"),
    });
    await autoUnblockPass(root, deps().d);
    expect(item(root, id)?.hold?.answer?.option).toBe("Yes, go ahead");
  });

  test("a real decision stays open and nobody is steered", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const id = held(root, {
      prompt: "Which CDN?",
      options: [
        { text: "Cloudflare", recommended: true, reason: "free" },
        { text: "Bunny", recommended: false, reason: "cheap" },
      ],
    });
    const x = deps();
    await autoUnblockPass(root, x.d);
    expect(item(root, id)?.hold?.state).toBe("open");
    expect(item(root, T1)?.status).toBe("blocked");
    expect(x.steered).toEqual([]);
  });

  test("outward work stays open", async () => {
    const root = repo(plan(task(T1, "Publish the release notes", "blocked")));
    const id = held(root, {});
    await autoUnblockPass(root, deps().d);
    expect(item(root, id)?.hold?.state).toBe("open");
  });

  test("a worker whose terminal is gone is dispatched again", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const x = deps({ told: "none" });
    await autoUnblockPass(root, x.d);
    expect(x.dispatched).toEqual([T1]);
  });

  test("a task with no berth here is reopened and nobody is steered or dispatched", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const x = deps({ berth: false });
    await autoUnblockPass(root, x.d);
    expect(item(root, T1)?.status).toBe("doing");
    expect([x.steered, x.dispatched]).toEqual([[], []]);
  });

  test("once per answer: the next pass does nothing", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const x = deps();
    await autoUnblockPass(root, x.d);
    await autoUnblockPass(root, x.d);
    expect(x.steered).toEqual([T1]);
  });

  test("a core that did not answer is tried again on the next pass, with no dispatch", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const x = deps({ told: "unknown" });
    await autoUnblockPass(root, x.d);
    await autoUnblockPass(root, x.d);
    expect(x.steered).toEqual([T1, T1]);
    expect(x.dispatched).toEqual([]);
  });

  test("an answer bearings recorded first is still steered", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const { holdBlockedTasks } = await import("../src/hold.ts");
    await holdBlockedTasks(root);
    const x = deps();
    await autoUnblockPass(root, x.d);
    expect(x.steered).toEqual([T1]);
  });

  test("the standing order off: nothing is touched", async () => {
    process.env.FLEETCTL_NO_AUTO_APPROVE = "1";
    const root = repo(plan(task(T1, B45, "blocked")));
    const x = deps();
    await autoUnblockPass(root, x.d);
    expect(item(root, T1)?.status).toBe("blocked");
  });
});

// Task P10.SS1.SH1.T86: T70 was blocked until the ROG is back online, was reopened by the standing order, and was
// then dispatched again with nothing its worker could do.
describe("blocked on something outside the fleet", () => {
  const WHY = "the ROG is offline; check it when it is back";
  const blockedTask = () => repo(plan(task(T1, B45, "doing")));
  const report = (root: string, data: Record<string, unknown>) =>
    appendEvent(root, { kind: "ship.report", actor: `cmd-${T1}`, data });
  const stuck = (root: string, state = "blocked") =>
    report(root, { state, line: WHY, key: "rog-offline", status: "open" });

  test("blocked by the First Mate with a reason: stays blocked through every pass", async () => {
    const root = blockedTask();
    await moveItem(root, T1, "block", { reason: WHY });
    const x = deps({ told: "none" });
    for (let k = 0; k < 3; k++) await autoUnblockPass(root, x.d);
    expect(item(root, T1)?.status).toBe("blocked");
    expect(item(root, T1)?.blocked_reason).toBe(WHY);
    expect(item(root, `${T1}.D1`)).toBeUndefined();
    expect([x.steered, x.dispatched]).toEqual([[], []]);
  });

  // Task P30.SS1.SH1.T72: on 25 Dec the First Mate's block of P31.SS1.SH1.T1, with no reason, was undone in a minute.
  for (const args of [
    ["block", T1],
    ["set", T1, "--status", "blocked"],
  ])
    test(`blocked by hand with no reason (plan ${args[0]}): stays blocked; an agent's own block is reopened`, async () => {
      const block = async (callerRole?: string) => {
        const root = blockedTask();
        const err: string[] = [];
        const code = await runPlanCommand("plan", [...args, "--root", root], {
          out: () => {},
          err: (l) => err.push(l),
          cwd: tmpdir(),
          callerRole: async () => callerRole,
          // An agent changes only what it holds (src/plan-rights.ts): this Commander's Task is the one it blocks.
          callerLabels: async (): Promise<Record<string, string>> =>
            callerRole === undefined
              ? {}
              : { "fleet.role": callerRole, "fleet.task": T1 },
        });
        expect([code, err]).toEqual([0, []]);
        const x = deps({ told: "none" });
        for (let k = 0; k < 3; k++) await autoUnblockPass(root, x.d);
        return { root, x };
      };
      const hand = await block();
      expect(item(hand.root, T1)?.status).toBe("blocked");
      expect(item(hand.root, `${T1}.D1`)).toBeUndefined();
      expect(hand.x.dispatched).toEqual([]);
      const agent = await block("commander");
      expect(item(agent.root, T1)?.status).toBe("doing");
      expect(agent.x.dispatched).toEqual([T1]);
    });

  test("bearings' own call holds nothing on it either", async () => {
    const root = blockedTask();
    await moveItem(root, T1, "block", { reason: WHY });
    expect(await holdBlockedTasks(root)).toEqual([]);
  });

  test("an earlier automatic Unblock it does not license the next one", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    await autoUnblockPass(root, deps().d);
    expect(item(root, T1)?.status).toBe("doing");
    await moveItem(root, T1, "block", { reason: WHY });
    await autoUnblockPass(root, deps().d);
    expect(item(root, T1)?.status).toBe("blocked");
    expect(item(root, `${T1}.D2`)).toBeUndefined();
  });

  test("a fallback decision already open on it is not answered", async () => {
    const root = blockedTask();
    await moveItem(root, T1, "block", { reason: WHY });
    const id = held(root, {});
    await autoUnblockPass(root, deps().d);
    expect(item(root, id)?.hold?.state).toBe("open");
    expect(item(root, T1)?.status).toBe("blocked");
  });

  test("a fallback decision held on it is not answered as it is held", async () => {
    const root = blockedTask();
    await moveItem(root, T1, "block", { reason: WHY });
    const d = await holdTask(root, {
      origin: T1,
      prompt: "Carry on?",
      options: fallbackOptions("hold"),
      reasons: "r",
    });
    expect(d.hold?.state).toBe("open");
    expect(item(root, T1)?.status).toBe("blocked");
  });

  test("no reason in the plan, but its worker reported blocked and that is open (T70)", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    await stuck(root);
    const x = deps({ told: "none" });
    await autoUnblockPass(root, x.d);
    expect(item(root, T1)?.status).toBe("blocked");
    expect(x.dispatched).toEqual([]);
  });

  test("the same for a worker that reported paused", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    await stuck(root, "paused");
    await autoUnblockPass(root, deps().d);
    expect(item(root, T1)?.status).toBe("blocked");
  });

  test("resolving another question does not release it", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    await stuck(root);
    await report(root, {
      state: "resolved",
      line: "named",
      key: "naming",
      status: "resolved",
    });
    await autoUnblockPass(root, deps().d);
    expect(item(root, T1)?.status).toBe("blocked");
  });

  test("once the worker's blocked report is resolved, the work can move and is unblocked", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    await stuck(root);
    await report(root, {
      state: "resolved",
      line: "the ROG is back",
      key: "rog-offline",
      status: "resolved",
    });
    await autoUnblockPass(root, deps().d);
    expect(item(root, T1)?.status).toBe("doing");
  });

  test("a later working report supersedes the blocked one", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    await stuck(root);
    await report(root, { state: "working", line: "back at it" });
    await autoUnblockPass(root, deps().d);
    expect(item(root, T1)?.status).toBe("doing");
  });
});

describe("ready for you goes to the First Mate", () => {
  test("outward work in review gets no decision for the owner; it is queued for the First Mate", async () => {
    const root = repo(plan(task(T1, "Publish the release notes", "review")));
    const x = deps();
    await autoUnblockPass(root, x.d);
    expect(
      (readPlan(root) as Plan).items.filter((i) => i.hold !== undefined),
    ).toEqual([]);
    expect(x.queued).toEqual([T1]);
  });

  test("settleReviews holds no decision for work that asks for the owner's sign-off", async () => {
    const t = task(T1, "The Queen", "review");
    t.desc = "Report done with the clip; the owner signs off.";
    const root = repo(plan(t));
    const r = await settleReviews(root);
    expect(r.waiting.map((w) => w.task)).toEqual([T1]);
    expect(
      (readPlan(root) as Plan).items.filter((i) => i.hold !== undefined),
    ).toEqual([]);
  });
});

describe("the watcher runs it", () => {
  test("a running watcher approves a blocked task of a registered spacedock", async () => {
    const root = repo(plan(task(T1, B45, "blocked")));
    const stop = new AbortController();
    const until = Date.now() + 20_000;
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
        if (
          item(root, `${T1}.D1`)?.hold?.state === "answered" ||
          Date.now() > until
        )
          stop.abort();
      },
    });
    expect(item(root, `${T1}.D1`)?.hold?.answer?.words).toBe(WORDS);
  });
});
