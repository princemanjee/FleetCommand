// The Director reviews blocked Tasks every pass (task P10.SS1.SH1.T172): every block records what it waits on, each
// pass checks it again and sets the Task to todo once that is gone, and a block with no reason goes to the First
// Mate once.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BlockChecks,
  formatBlockReason,
  impliedReason,
  parseBlockReason,
  reasonGone,
  reviewBlocked,
} from "../src/blocked-review.ts";
import { writeLoginBook } from "../src/director.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import {
  acceptItem,
  addItem,
  moveItem,
  type Plan,
  type PlanItem,
  readPlan,
  setItem,
} from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import {
  SUPERVISOR_RAISED_KIND,
  SUPERVISOR_UNBLOCKED_KIND,
} from "../src/supervisor-log.ts";
import { holdTask } from "../src/hold.ts";
import {
  makeStandinFleet,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";


describe("parseBlockReason", () => {
  test("reads each kind of reason, with or without words after a colon", () => {
    expect(parseBlockReason("decision P1.SS1.SH1.T2.D1")).toEqual({
      kind: "decision",
      id: "P1.SS1.SH1.T2.D1",
    });
    expect(parseBlockReason("after T3: needs the API first")).toEqual({
      kind: "after",
      task: "T3",
      words: "needs the API first",
    });
    expect(parseBlockReason("login rog claude-code")).toEqual({
      kind: "login",
      machine: "rog",
      class: "claude-code",
    });
    expect(parseBlockReason("machine ROG: it is offline")).toEqual({
      kind: "machine",
      machine: "ROG",
      words: "it is offline",
    });
    expect(parseBlockReason("owner dns-record: the owner adds the record")).toEqual(
      {
        kind: "owner",
        key: "dns-record",
        words: "the owner adds the record",
      },
    );
    expect(parseBlockReason("report gpu-wait")).toEqual({
      kind: "report",
      key: "gpu-wait",
    });
  });

  test("free words are a stated reason that cannot be checked", () => {
    expect(parseBlockReason("Waits on the owner's decision.")).toBeUndefined();
    expect(parseBlockReason("login rog")).toBeUndefined();
    expect(parseBlockReason("")).toBeUndefined();
  });

  test("formatBlockReason writes what parseBlockReason reads", () => {
    for (const s of [
      "decision P1.D2",
      "after T3: words",
      "login mac antigravity",
      "machine rog",
      "owner k1: do it",
      "report k2",
    ])
      expect(formatBlockReason(parseBlockReason(s) as never)).toBe(s);
  });
});

// ---------------------------------------------------------------------------

const task = (id: string, extra: Partial<PlanItem> = {}): PlanItem => ({
  id,
  level: "task",
  parent: "SH1",
  title: `task ${id}`,
  status: "todo",
  desc: "",
  ...extra,
});

const planOf = (...items: PlanItem[]): Plan => ({
  title: "p",
  project: "p",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items,
});

const checks = (over: Partial<BlockChecks> = {}): BlockChecks => ({
  signedIn: () => undefined,
  machineUp: () => undefined,
  reportResolved: () => false,
  openReportKey: () => undefined,
  ...over,
});

describe("reasonGone", () => {
  test("a decision is gone once answered, a dependency once done", () => {
    const plan = planOf(
      task("T1"),
      task("T2", { status: "done" }),
      task("T1.D1", {
        status: "blocked",
        hold: {
          origin: "T1",
          prompt: "q",
          options: [],
          reasons: "",
          state: "open",
        },
      } as Partial<PlanItem>),
      task("T1.D2", {
        status: "done",
        hold: {
          origin: "T1",
          prompt: "q",
          options: [],
          reasons: "",
          state: "answered",
        },
      } as Partial<PlanItem>),
    );
    const c = checks();
    const t1 = plan.items[0] as PlanItem;
    expect(reasonGone(plan, t1, { kind: "decision", id: "T1.D1" }, c)).toBe(
      undefined,
    );
    expect(reasonGone(plan, t1, { kind: "decision", id: "T1.D2" }, c)).toMatch(
      /T1\.D2 was answered/,
    );
    expect(reasonGone(plan, t1, { kind: "after", task: "T2" }, c)).toMatch(
      /T2 is done/,
    );
    expect(reasonGone(plan, t1, { kind: "after", task: "T1" }, c)).toBe(
      undefined,
    );
  });

  test("a login is gone once signed in, a machine once connected; unknown stays blocked", () => {
    const plan = planOf(task("T1"));
    const t1 = plan.items[0] as PlanItem;
    const c = checks({
      signedIn: (m, cls) => (m === "rog" ? cls === "claude-code" : undefined),
      machineUp: (m) => (m === "pc" ? true : m === "rog" ? false : undefined),
    });
    expect(
      reasonGone(
        plan,
        t1,
        { kind: "login", machine: "rog", class: "claude-code" },
        c,
      ),
    ).toMatch(/signed in/);
    expect(
      reasonGone(
        plan,
        t1,
        { kind: "login", machine: "rog", class: "antigravity" },
        c,
      ),
    ).toBeUndefined();
    expect(
      reasonGone(
        plan,
        t1,
        { kind: "login", machine: "mac", class: "claude-code" },
        c,
      ),
    ).toBeUndefined();
    expect(
      reasonGone(plan, t1, { kind: "machine", machine: "pc" }, c),
    ).toMatch(/pc is connected/);
    expect(
      reasonGone(plan, t1, { kind: "machine", machine: "rog" }, c),
    ).toBeUndefined();
    expect(
      reasonGone(plan, t1, { kind: "machine", machine: "mac" }, c),
    ).toBeUndefined();
  });

  test("an owner action or a worker's report is gone once its key is resolved", () => {
    const plan = planOf(task("T1"));
    const t1 = plan.items[0] as PlanItem;
    const c = checks({ reportResolved: (t, k) => t === "T1" && k === "dns" });
    expect(reasonGone(plan, t1, { kind: "owner", key: "dns" }, c)).toMatch(
      /dns was resolved/,
    );
    expect(reasonGone(plan, t1, { kind: "report", key: "x" }, c)).toBe(
      undefined,
    );
  });
});

describe("impliedReason", () => {
  test("an open decision, then a dependency not done, then an open report", () => {
    const hold = {
      origin: "T1",
      prompt: "q",
      options: [],
      reasons: "",
      state: "open",
    };
    const blocked = task("T1", { status: "blocked", after: ["T2"] });
    const withHold = planOf(
      blocked,
      task("T2"),
      task("T1.D1", { status: "blocked", hold } as Partial<PlanItem>),
    );
    expect(impliedReason(withHold, blocked, checks())).toEqual({
      kind: "decision",
      id: "T1.D1",
    });
    expect(impliedReason(planOf(blocked, task("T2")), blocked, checks())).toEqual(
      { kind: "after", task: "T2" },
    );
    const deps = planOf(blocked, task("T2", { status: "done" }));
    expect(impliedReason(deps, blocked, checks())).toBeUndefined();
    expect(
      impliedReason(deps, blocked, checks({ openReportKey: () => "k9" })),
    ).toEqual({ kind: "report", key: "k9" });
  });
});

describe("reviewBlocked", () => {
  test("unblocks exactly the Tasks whose reason is gone, records implied reasons, finds the unrecorded", () => {
    const plan = planOf(
      task("T1", { status: "blocked", blocked_reason: "after T9" }),
      task("T2", { status: "blocked", blocked_reason: "after T8" }),
      task("T3", { status: "blocked", after: ["T8"] }),
      task("T4", { status: "blocked" }),
      task("T5", { status: "blocked", blocked_reason: "Waits on the owner." }),
      task("T8"),
      task("T9", { status: "done" }),
    );
    const r = reviewBlocked(plan, checks());
    expect(r.unblock.map((u) => u.task)).toEqual(["T1"]);
    expect(r.unblock[0]?.why).toMatch(/after T9.*T9 is done/);
    expect(r.record).toEqual([{ task: "T3", reason: "after T8" }]);
    expect(r.unrecorded).toEqual(["T4"]);
  });

  test("a decision item and an item that is not a task are not reviewed", () => {
    const plan = planOf(
      task("T1.D1", {
        status: "blocked",
        hold: {
          origin: "T1",
          prompt: "q",
          options: [],
          reasons: "",
          state: "open",
        },
      } as Partial<PlanItem>),
      { ...task("SH1"), level: "sprint", status: "blocked" },
      task("T1"),
    );
    const r = reviewBlocked(plan, checks());
    expect(r.unblock).toEqual([]);
    expect(r.record).toEqual([]);
    expect(r.unrecorded).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The Director pass, in a throwaway fleet home

let fleet: StandinFleet | undefined;
afterEach(() => {
  fleet?.cleanup();
  fleet = undefined;
});

/** A throwaway fleet where nothing starts (every cloud class signed out, no local slot) so only the review acts. */
async function blockedFleet(): Promise<StandinFleet> {
  // start = false: the Director starts nothing here, so only the review moves Tasks.
  const f = await makeStandinFleet({
    tasks: 0,
    charter: ownerCharter().replace("start = true", "start = false"),
  });
  const add = (id: string, extra: Record<string, unknown> = {}) =>
    addItem(f.repo, {
      level: "task",
      id,
      parent: "SH1",
      title: `Task ${id}`,
      status: "todo",
      ...extra,
    });
  await add("DEP");
  await add("ASK");
  await add("B-DECISION");
  await add("B-AFTER", { after: ["DEP"] });
  await add("B-LOGIN");
  await add("B-MACHINE");
  await add("B-OWNER");
  await add("B-NONE");
  await add("B-WORDS");
  const held = await holdTask(f.repo, {
    origin: "ASK",
    prompt: "Which way?",
    options: [
      { text: "Left", reason: "short", recommended: true },
      { text: "Right", reason: "long", recommended: false },
    ],
    reasons: "a test",
  });
  await moveItem(f.repo, "B-DECISION", "block", {
    reason: `decision ${held.id}`,
  });
  await moveItem(f.repo, "B-AFTER", "block", {}); // its reason is implied
  await moveItem(f.repo, "B-LOGIN", "block", {
    reason: "login rog antigravity",
  });
  await moveItem(f.repo, "B-MACHINE", "block", { reason: "machine pc" });
  await moveItem(f.repo, "B-OWNER", "block", {
    reason: "owner dns: the owner adds the DNS record",
  });
  await setItem(f.repo, "B-NONE", { status: "blocked" });
  await moveItem(f.repo, "B-WORDS", "block", { reason: "Waits on a vendor." });
  // Nothing starts: every route is signed out, so only the review moves Tasks.
  f.logins = {
    mac: { "claude-code": false, antigravity: false },
    rog: { "claude-code": false, antigravity: false },
    pc: { "claude-code": false, antigravity: false },
  };
  const pc = f.machines.find((m) => m.name === "pc");
  if (pc !== undefined) pc.state = "disconnected" as never;
  return f;
}

/** The dependency is accepted and done, as the owner's acceptance leaves it. */
async function depDone(f: StandinFleet): Promise<void> {
  await acceptItem(f.repo, "DEP", "test: accepted");
  await setItem(f.repo, "DEP", { status: "done" });
}

const statusOf = (f: StandinFleet) =>
  Object.fromEntries(
    (readPlan(f.repo)?.items ?? [])
      .filter((i) => i.id.startsWith("B-"))
      .map((i) => [i.id, i.status]),
  );

describe("the Director pass reviews blocked Tasks", () => {
  test("a block made with no reason records the one it can see", async () => {
    fleet = await blockedFleet();
    const t = readPlan(fleet.repo)?.items.find((i) => i.id === "B-AFTER");
    expect(t?.blocked_reason).toBe("after DEP");
  });

  test("nothing is unblocked while every reason stands; each pass after its reason goes unblocks exactly that one", async () => {
    fleet = await blockedFleet();
    const f = fleet;
    const before = await f.pass();
    expect(before.unblocked).toEqual([]);
    expect(Object.values(statusOf(f)).every((s) => s === "blocked")).toBe(true);

    // Resolve each reason in turn: the next pass unblocks exactly that Task.
    const steps: [string, () => Promise<void>][] = [
      [
        "B-DECISION",
        async () => {
          const { answerHold } = await import("../src/hold.ts");
          const d = readPlan(f.repo)?.items.find(
            (i) => i.hold?.origin === "ASK",
          );
          await answerHold(f.repo, {
            id: d?.id as string,
            option: "Left",
            words: "left",
          });
        },
      ],
      ["B-AFTER", async () => depDone(f)],
      [
        "B-LOGIN",
        async () => {
          f.logins.rog = { "claude-code": false, antigravity: true };
          // The login book is written by the check; the pass reads the book.
          writeLoginBook(f.fleetHome, {
            machines: {
              mac: {},
              rog: {
                antigravity: { signedIn: true, detail: "ok", at: "" },
              },
              pc: {},
            },
          });
        },
      ],
      [
        "B-MACHINE",
        async () => {
          const pc = f.machines.find((m) => m.name === "pc");
          if (pc !== undefined) pc.state = "connected";
        },
      ],
      [
        "B-OWNER",
        async () => {
          await appendEvent(f.repo, {
            kind: REPORT_KIND,
            actor: "cmd-B-OWNER",
            data: {
              state: "resolved",
              line: "the record is in",
              key: "dns",
              status: "resolved",
            },
          });
        },
      ],
    ];
    for (const [id, resolve] of steps) {
      await resolve();
      // The login step's check result must stay: no new check rewrites the book in this pass.
      f.runtime.loginCheckedAt.set("rog", Date.now());
      f.runtime.loginCheckedAt.set("mac", Date.now());
      f.runtime.loginCheckedAt.set("pc", Date.now());
      const r = await f.pass();
      expect(r.unblocked.map((u) => u.task)).toEqual([id]);
      expect(statusOf(f)[id]).toBe("todo");
    }
    const left = statusOf(f);
    expect(left["B-NONE"]).toBe("blocked");
    expect(left["B-WORDS"]).toBe("blocked");

    const notes = readLedger(ledgerPath(f.repo)).records.filter(
      (x) => x.kind === SUPERVISOR_UNBLOCKED_KIND,
    );
    expect(notes.map((n) => n.data?.task)).toEqual(steps.map(([id]) => id));
    expect(notes.every((n) => n.actor === "director")).toBe(true);
    expect(String(notes[0]?.data?.why)).toMatch(/^unblocked: it waited on decision/);
  });

  test("a block with no reason is raised to the First Mate once", async () => {
    fleet = await blockedFleet();
    const f = fleet;
    const one = await f.pass();
    expect(one.raised.map((r) => r.task)).toEqual(["B-NONE"]);
    await f.pass();
    await f.pass();
    const raised = readLedger(ledgerPath(f.repo)).records.filter(
      (x) => x.kind === SUPERVISOR_RAISED_KIND,
    );
    expect(raised).toHaveLength(1);
    expect(raised[0]?.data?.task).toBe("B-NONE");
    const pending = join(f.fleetHome, "watcher", "wake", "pending");
    expect(existsSync(pending)).toBe(true);
    const wakes = readdirSync(pending).map((n) =>
      JSON.parse(readFileSync(join(pending, n), "utf8")),
    );
    expect(wakes).toHaveLength(1);
    expect(wakes[0].line).toMatch(
      /^B-NONE \(Task B-NONE\) is blocked with no recorded reason/,
    );
  });

  test("the notes show in the Ship's Log as supervisor entries", async () => {
    fleet = await blockedFleet();
    await depDone(fleet);
    await fleet.pass();
    const { readShipsLog } = await import("../src/ships-log.ts");
    const log = readShipsLog(fleet.repo);
    const un = log.entries.find(
      (x) => x.kind === "supervisor" && x.action === "unblocked",
    );
    expect(un?.task).toBe("B-AFTER");
    expect(un?.text).toContain("DEP is done");
    const up = log.entries.find(
      (x) => x.kind === "supervisor" && x.action === "raised",
    );
    expect(up?.task).toBe("B-NONE");
  });

  test("a dry run (director plan) says what it would unblock and changes nothing", async () => {
    fleet = await blockedFleet();
    await depDone(fleet);
    const { runDirectorPass } = await import("../src/director.ts");
    const r = await runDirectorPass(fleet.runtime, fleet.deps, {
      dryRun: true,
    });
    expect(r.unblocked.map((u) => u.task)).toEqual(["B-AFTER"]);
    expect(statusOf(fleet)["B-AFTER"]).toBe("blocked");
  });

  test("with start = true, a Task unblocked by the pass is started in that same pass", async () => {
    fleet = await makeStandinFleet({ tasks: 0 });
    await addItem(fleet.repo, {
      level: "task",
      id: "DEP",
      parent: "SH1",
      title: "Task DEP",
      status: "todo",
    });
    await addItem(fleet.repo, {
      level: "task",
      id: "B-AFTER",
      parent: "SH1",
      title: "Task B-AFTER",
      status: "todo",
      after: ["DEP"],
    });
    await moveItem(fleet.repo, "B-AFTER", "block", {});
    await depDone(fleet);
    const r = await fleet.pass();
    expect(r.unblocked.map((u) => u.task)).toEqual(["B-AFTER"]);
    expect(r.started.map((s) => s.task.id)).toEqual(["B-AFTER"]);
  });
});
