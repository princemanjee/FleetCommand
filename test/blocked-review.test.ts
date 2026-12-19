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
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { type Plan, type PlanItem, readPlan } from "../src/plan-store.ts";
import {
  SUPERVISOR_RAISED_KIND,
  SUPERVISOR_UNBLOCKED_KIND,
} from "../src/supervisor-log.ts";
import {
  blockedStatus,
  CHECKED_BLOCKS,
  depDone,
  makeBlockedFleet,
  resolveBlock,
} from "../scripts/blocked-standin.ts";
import type { StandinFleet } from "../scripts/director-standin.ts";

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
    expect(
      parseBlockReason("owner dns-record: the owner adds the record"),
    ).toEqual({
      kind: "owner",
      key: "dns-record",
      words: "the owner adds the record",
    });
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
    expect(reasonGone(plan, t1, { kind: "machine", machine: "pc" }, c)).toMatch(
      /pc is connected/,
    );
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
    expect(
      impliedReason(planOf(blocked, task("T2")), blocked, checks()),
    ).toEqual({ kind: "after", task: "T2" });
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

const blockedFleet = () => makeBlockedFleet();
const statusOf = blockedStatus;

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
    for (const id of CHECKED_BLOCKS) {
      await resolveBlock(f, id);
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
    expect(notes.map((n) => n.data?.task)).toEqual([...CHECKED_BLOCKS]);
    expect(notes.every((n) => n.actor === "director")).toBe(true);
    expect(String(notes[0]?.data?.why)).toMatch(
      /^unblocked: it waited on decision/,
    );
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

  test("resolving several reasons at once unblocks exactly those in one pass", async () => {
    fleet = await blockedFleet();
    await fleet.pass();
    await resolveBlock(fleet, "B-LOGIN");
    await resolveBlock(fleet, "B-OWNER");
    const r = await fleet.pass();
    expect(r.unblocked.map((u) => u.task).sort()).toEqual([
      "B-LOGIN",
      "B-OWNER",
    ]);
  });

  test("with start = true, a Task unblocked by the pass is started in that same pass", async () => {
    fleet = await makeBlockedFleet({ start: true });
    await fleet.pass();
    expect(fleet.starts.map((s) => s.start.task.id).sort()).toEqual([
      "ASK",
      "DEP",
    ]);
    await depDone(fleet);
    const r = await fleet.pass();
    expect(r.unblocked.map((u) => u.task)).toEqual(["B-AFTER"]);
    expect(r.started.map((s) => s.task.id)).toEqual(["B-AFTER"]);
  });
});
