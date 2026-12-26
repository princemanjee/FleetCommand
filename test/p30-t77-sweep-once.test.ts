// Task P30.SS1.SH1.T77: a sweep wakes the First Mate only for what needs it and no wake has told, and an agent whose
// screen stands still is told once for each quiet stretch. Everything runs on a throwaway fleet home.
// The same command in PowerShell and zsh: bun test test/p30-t77-sweep-once.test.ts
import { afterAll, describe, expect, test } from "bun:test";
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
import {
  setBaseline,
  sweepFile,
  sweepPass,
  watchedState,
} from "../src/change-check.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { spacedockMirrorDir } from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { addHold } from "../src/hold.ts";
import { SLEEP_EVENT } from "../src/idle-sleep.ts";
import { sendInbox } from "../src/inbox.ts";
import { type LandEntry, landDir, landingWakes } from "../src/land.ts";
import { appendEvent } from "../src/ledger.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import {
  agentRuns,
  type RunLook,
  type StaleTracker,
  scanStale,
  staleAgainMs,
} from "../src/stale.ts";
import type { Proc, StuckLook } from "../src/stuck.ts";
import { markManualStop, SUPERVISOR_GAVE_UP_KIND } from "../src/supervisor.ts";
import {
  claimPending,
  enqueueWake,
  finishClaimed,
  listPending,
  type WakeEntry,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t77-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const MIN = 60_000;
const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const T3 = "P1.SS1.SH1.T3";
let n = 0;

function terminal(
  name: string,
  task: string,
  state: string,
  o: Partial<Terminal> = {},
): Terminal {
  return {
    address: `t-${task}`,
    argv: ["claude"],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {
      "fleet.role": "commander",
      "fleet.task": task,
      "fleet.spacedock": name,
    },
    state: "live",
    status: { state },
    ...o,
  } as unknown as Terminal;
}

/** A project with three Tasks at work, on its own fleet home. */
function fleet() {
  const name = `dock${++n}`;
  const root = join(base, name);
  const home = join(base, `home${n}`);
  mkdirSync(root);
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome: home });
  const level = (id: string, l: string, parent: string | null) => ({
    id,
    level: l,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  const plan = {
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
      level("P1", "epic", null),
      level("P1.SS1", "feature", "P1"),
      level("P1.SS1.SH1", "sprint", "P1.SS1"),
      ...[T1, T2, T3].map((id, i) => ({
        ...level(id, "task", "P1.SS1.SH1"),
        ref: i + 1,
        after: [],
        priority: "high",
      })),
    ],
  } as unknown as Plan;
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  const write = (p: Plan) =>
    writeFileSync(planPath(root), `${JSON.stringify(p, null, 1)}\n`);
  write(plan);
  const wakes = wakeQueuePaths(home);
  const docks = [{ name, path: root }];
  let clock = Date.now();
  const f = {
    name,
    root,
    home,
    wakes,
    docks,
    terminals: [] as Terminal[],
    write,
    set(id: string, change: Partial<PlanItem>) {
      const p = readPlan(root) as Plan;
      for (const i of p.items) if (i.id === id) Object.assign(i, change);
      write(p);
    },
    record: async (
      kind: string,
      actor: string,
      data: Record<string, unknown>,
    ) =>
      (
        await appendEvent(
          root,
          { kind, actor, data },
          { mirrorDir: spacedockMirrorDir(root, { fleetHome: home }) },
        )
      ).record,
    dispatch: (task: string) =>
      f.record(DISPATCH_EVENT, "fleetctl", { task, name: `cmd-${task}` }),
    /** A report, and the wake the watcher makes of it. */
    async report(task: string, state: string, line: string, key?: string) {
      const r = await f.record(REPORT_KIND, `cmd-${task}`, {
        state,
        line,
        ...(key === undefined ? {} : { key }),
      });
      const w = wakeFromRecord(name, r);
      if (w !== undefined) enqueueWake(wakes, w);
      return r;
    },
    landing(change: Partial<LandEntry>): LandEntry {
      const at = new Date(clock - 60 * MIN).toISOString();
      const e: LandEntry = {
        task: T3,
        accepted_at: at,
        state: "stuck",
        steps: [],
        step: "merge",
        reason: "a conflict in notes.md",
        catchups: 0,
        warnings: [],
        updated_at: at,
        ...change,
      };
      mkdirSync(landDir(root), { recursive: true });
      writeFileSync(
        join(landDir(root), "queue.json"),
        JSON.stringify({ schema_version: 1, entries: [e] }),
      );
      return e;
    },
    /** One sweep, half an hour after the last; the line of its wake, or undefined. */
    async sweep(): Promise<string | undefined> {
      clock += 30 * MIN;
      const r = await sweepPass({
        fleetHome: home,
        spacedocks: docks,
        terminals: f.terminals,
        wakes,
        now: () => new Date(clock),
      });
      return r.woke ? r.wake.line : undefined;
    },
    /** The First Mate is sent what waits. */
    deliver(): WakeEntry[] {
      const got = claimPending(wakes);
      finishClaimed(wakes, got);
      setBaseline(home, watchedState(docks, f.terminals, wakes));
      return got;
    },
    waiting: () => listPending(wakes).filter((e) => e.reason === "sweep"),
  };
  return f;
}

describe("a sweep wakes only for what needs the First Mate", () => {
  test("three agents change state ten times: no sweep wake", async () => {
    const f = fleet();
    for (const t of [T1, T2, T3]) await f.dispatch(t);
    for (let i = 0; i < 10; i++) {
      f.terminals = [T1, T2, T3].map((t, k) =>
        terminal(f.name, t, ["working", "idle", "blocked"][(i + k) % 3] ?? ""),
      );
      expect(await f.sweep()).toBeUndefined();
    }
    expect(listPending(f.wakes)).toEqual([]);
  });

  test("the First Mate's own orders are no reason", async () => {
    const f = fleet();
    await f.dispatch(T1);
    f.terminals = [terminal(f.name, T1, "working")];
    await f.sweep();
    await sendInbox(f.root, T1, "commit your work");
    f.set(T2, { status: "backlog" as never });
    expect(await f.sweep()).toBeUndefined();
    // It stopped the agent itself.
    await markManualStop(`${f.name}/${T1}`, f.home);
    f.terminals = [];
    expect(await f.sweep()).toBeUndefined();
  });

  test("an agent that ends without a report: one wake that names it", async () => {
    const f = fleet();
    for (const t of [T1, T2]) await f.dispatch(t);
    await f.report(T1, "working", "reading the code");
    f.terminals = [T1, T2].map((t) => terminal(f.name, t, "working"));
    expect(await f.sweep()).toBeUndefined();
    f.terminals = [terminal(f.name, T2, "working")];
    expect(await f.sweep()).toBe(
      `timed sweep: ${f.name}: agent ended without a report: ${T1}`,
    );
    f.deliver();
    for (let i = 0; i < 3; i++) expect(await f.sweep()).toBeUndefined();
    // Started again and ended again: another thing.
    await f.dispatch(T1);
    expect(await f.sweep()).toContain(T1);
  });

  test("a program that ended in its shell has ended too", async () => {
    const f = fleet();
    await f.dispatch(T1);
    f.terminals = [
      terminal(f.name, T1, "", { argv: ["/bin/zsh"], status: null } as never),
    ];
    expect(await f.sweep()).toContain(`without a report: ${T1}`);
  });

  test("an agent that reported, sleeps, was torn down or was given up is not told", async () => {
    for (const how of ["done", "blocked", "sleep", "teardown", "gave-up"]) {
      const f = fleet();
      await f.dispatch(T1);
      if (how === "sleep") await f.record(SLEEP_EVENT, "watcher", { task: T1 });
      else if (how === "teardown")
        await f.record("ship.teardown", "fleetctl", { task: T1 });
      else if (how === "gave-up")
        await f.record(SUPERVISOR_GAVE_UP_KIND, T1, {});
      else await f.report(T1, how, "x");
      expect([how, await f.sweep()]).toEqual([how, undefined]);
    }
  });

  test("a question answered since does not count as its report", async () => {
    const f = fleet();
    await f.dispatch(T1);
    await f.report(T1, "blocked", "needs a key", "key");
    expect(await f.sweep()).toBeUndefined();
    await f.report(T1, "resolved", "here it is", "key");
    expect(await f.sweep()).toContain(`without a report: ${T1}`);
  });

  test("an agent of another machine that leaves the list is told, but not while its machine cannot be seen", async () => {
    const f = fleet();
    const beside = terminal(f.name, T2, "working", { address: "mac/t1" });
    const its = terminal(f.name, T1, "working", { address: "mac/t7" });
    f.terminals = [beside, its];
    expect(await f.sweep()).toBeUndefined();
    f.terminals = []; // the link is down
    expect(await f.sweep()).toBeUndefined();
    f.terminals = [beside];
    expect(await f.sweep()).toBe(
      `timed sweep: ${f.name}: agent ended without a report: ${T1} (mac/t7)`,
    );
    f.deliver();
    f.terminals = [];
    expect(await f.sweep()).toBeUndefined();
    f.terminals = [beside];
    expect(await f.sweep()).toBeUndefined();
  });

  test("a report another machine handed over speaks for its agent", async () => {
    const f = fleet();
    const beside = terminal(f.name, T2, "working", { address: "mac/t1" });
    f.terminals = [
      beside,
      terminal(f.name, T1, "working", { address: "mac/t7" }),
    ];
    await f.sweep();
    enqueueWake(f.wakes, {
      id: "r1",
      ts: new Date().toISOString(),
      spacedock: f.name,
      actor: `cmd-${T1}`,
      state: "done",
      line: "built",
      reason: "terminal",
      kind: REPORT_KIND,
      from: "mac",
    });
    f.deliver();
    f.terminals = [beside];
    expect(await f.sweep()).toBeUndefined();
  });

  test("a Task that gets ready is told once, though another wake was delivered in between", async () => {
    const f = fleet();
    f.set(T1, { status: "todo", after: [T2] });
    expect(await f.sweep()).toBeUndefined();
    f.set(T2, { status: "done" });
    // Another wake goes out first. It does not name the Task, so the sweep still does.
    await f.report(T2, "done", "built");
    f.deliver();
    expect(await f.sweep()).toBe(
      `timed sweep: ${f.name}: ready to start: ${T1}`,
    );
    f.deliver();
    expect(await f.sweep()).toBeUndefined();
  });

  test("an open question is told once, and not when its report told it", async () => {
    const f = fleet();
    const hold = (prompt: string, source?: string) => {
      const { plan } = addHold(readPlan(f.root) as Plan, {
        origin: T1,
        prompt,
        options: [
          { text: "A", recommended: true, reason: "a" },
          { text: "B", recommended: false, reason: "b" },
        ],
        reasons: "r",
        ...(source === undefined ? {} : { source }),
      });
      f.write(plan);
    };
    await f.report(T1, "needs-decision", "Which one?", "pick");
    hold("Which one?", `report:cmd-${T1}#pick`);
    expect(await f.sweep()).toBeUndefined();
    hold("What colour?");
    expect(await f.sweep()).toBe(
      `timed sweep: ${f.name}: open question: ${T1}.D2 (What colour?)`,
    );
    f.deliver();
    expect(await f.sweep()).toBeUndefined();
  });

  test("a landing that stopped is told once, and not when the overdue wake said that it is stuck", async () => {
    const f = fleet();
    // Stopped just now: the watcher's own wake for it comes ten minutes after it was accepted.
    f.landing({
      accepted_at: new Date(Date.now() + 25 * MIN).toISOString(),
    });
    expect(await f.sweep()).toBeUndefined();
    f.landing({});
    expect(await f.sweep()).toBe(
      `timed sweep: ${f.name}: landing stopped: ${T3} at merge (a conflict in notes.md)`,
    );
    f.deliver();
    expect(await f.sweep()).toBeUndefined();

    for (const state of ["stuck", "landing"] as const) {
      const g = fleet();
      const e = g.landing({ state });
      for (const w of landingWakes(g.name, [{ ...e, waited_ms: 60 * MIN }]))
        enqueueWake(g.wakes, w);
      g.deliver();
      // Told while it was still landing, the overdue wake did not say that it stopped.
      g.landing({ accepted_at: e.accepted_at });
      const line = await g.sweep();
      if (state === "stuck") expect(line).toBeUndefined();
      else expect(line).toContain(`landing stopped: ${T3}`);
    }
  });
});

describe("no wake is lost", () => {
  test("a sweep wake that still waits is replaced by one that names both, and drops what is over", async () => {
    const f = fleet();
    f.set(T1, { status: "todo" });
    await f.sweep();
    f.set(T2, { status: "todo" });
    expect(await f.sweep()).toContain(`ready to start: ${T1}, ${T2}`);
    expect(f.waiting()).toHaveLength(1);
    f.set(T1, { status: "doing" });
    expect(await f.sweep()).toBeUndefined();
    expect(f.waiting().map((e) => e.line)).toEqual([
      `timed sweep: ${f.name}: ready to start: ${T2}`,
    ]);
    f.set(T2, { status: "doing" });
    await f.sweep();
    expect(f.waiting()).toEqual([]);
  });

  test("a lost list tells everything again; a plan that cannot be read for a while tells nothing twice", async () => {
    const f = fleet();
    f.set(T1, { status: "todo" });
    await f.sweep();
    f.deliver();
    const good = readFileSync(planPath(f.root), "utf8");
    writeFileSync(planPath(f.root), "{ torn");
    expect(await f.sweep()).toBeUndefined();
    writeFileSync(planPath(f.root), good);
    expect(await f.sweep()).toBeUndefined();
    writeFileSync(sweepFile(f.home), "{ torn");
    expect(await f.sweep()).toContain(T1);
  });
});

/** An agent whose screen the test sets, scanned every 30 seconds. */
function quietAgent(o: { runs?: (l: RunLook) => boolean } = {}) {
  const home = join(base, `quiet${++n}`);
  const queue = wakeQueuePaths(home);
  const a = { screen: "Reading files", state: "working", now: 0 };
  let tracker: StaleTracker = new Map();
  const client = {
    call: (async (method: string) =>
      method === "terminal.list"
        ? { terminals: [terminal("proj", T1, a.state, { pid: null })] }
        : { complete: true, how: "screen", text: a.screen }) as never,
  };
  return {
    a,
    restart: () => {
      tracker = new Map();
    },
    /** Lets this many minutes pass; how many alerts were raised in them. */
    async pass(minutes: number, each?: (i: number) => void): Promise<number> {
      let alerts = 0;
      for (let i = 0; i < minutes * 2; i++) {
        a.now += 30_000;
        each?.(i);
        const had = listPending(queue).length;
        await scanStale(client, tracker, queue, {
          staleMs: 10 * MIN,
          now: a.now,
          keptFile: join(home, "watcher", "quiet.json"),
          ...(o.runs === undefined
            ? {}
            : { runs: (l) => ({ runs: o.runs?.(l) === true }) }),
        });
        alerts += listPending(queue).length - had;
      }
      return alerts;
    },
  };
}

describe("a quiet agent is told once for each quiet stretch", () => {
  test("one alert in 30 minutes, and again only after the long wait", async () => {
    const q = quietAgent();
    expect(await q.pass(30)).toBe(1);
    expect(await q.pass(90)).toBe(0);
    expect(await q.pass(30)).toBe(1);
  });

  test("a clock, a status that flips and a restarted watcher do not start a new stretch", async () => {
    const q = quietAgent();
    expect(await q.pass(12)).toBe(1);
    q.a.screen = "Reading files 12:01";
    expect(await q.pass(15)).toBe(0);
    q.a.state = "idle";
    expect(await q.pass(1)).toBe(0);
    q.a.state = "working";
    expect(await q.pass(15)).toBe(0);
    q.restart();
    expect(await q.pass(15)).toBe(0);
    // Something new on the screen, then quiet again: told again.
    q.a.screen = "Writing the test";
    expect(await q.pass(15)).toBe(1);
  });

  test("none while a check, build or landing runs; its time starts when that ends", async () => {
    let going = true;
    const q = quietAgent({ runs: () => going });
    expect(await q.pass(60)).toBe(0);
    going = false;
    expect(await q.pass(9)).toBe(0);
    expect(await q.pass(12)).toBe(1);
  });

  test("the wait is a setting: 120 minutes when unset, 0 never again", () => {
    const home = join(base, `settings${++n}`);
    mkdirSync(home);
    const set = (v: unknown) =>
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ fleet_name: "f", stale_again_minutes: v }),
      );
    expect(staleAgainMs(home)).toBe(120 * MIN);
    set(45);
    expect(staleAgainMs(home)).toBe(45 * MIN);
    set(0);
    expect(staleAgainMs(home)).toBeNull();
    set("x");
    expect(staleAgainMs(home)).toBe(120 * MIN);
  });
});

describe("whether a check, build or landing runs", () => {
  const proc = (command: string): Proc => ({
    pid: 2,
    ppid: 1,
    started: 0,
    command,
  });
  const seen =
    (command: string, o: Partial<StuckLook> = {}) =>
    () =>
      ({
        commands: [proc(command)],
        all: [],
        outputAt: null,
        limitUntil: null,
        cpu: { at: 0, used: new Map() },
        ...o,
      }) as StuckLook;
  const at = (o: Partial<RunLook> = {}): RunLook => ({
    terminal: terminal("proj", T1, "working", { pid: 1 }),
    root: undefined,
    task: T1,
    screen: "",
    freshMs: 10 * MIN,
    now: 100 * MIN,
    before: { at: 0, used: new Map() },
    ...o,
  });

  test("a check or build that works runs; one that hangs, and a server, do not", () => {
    const busy = { busy: true };
    for (const c of ["bun run check", "zsh -c bun test x", "tsc --noEmit"])
      expect([c, agentRuns(at(), seen(c, busy)).runs]).toEqual([c, true]);
    const wrote = { outputAt: 95 * MIN };
    expect(agentRuns(at(), seen("cargo build", wrote)).runs).toBe(true);
    expect(agentRuns(at(), seen("bun run check")).runs).toBe(false);
    const old = { outputAt: 80 * MIN };
    expect(agentRuns(at(), seen("bun run check", old)).runs).toBe(false);
    expect(agentRuns(at(), seen("bun run dev", busy)).runs).toBe(false);
    // What cannot be seen is told.
    expect(agentRuns(at(), () => undefined).runs).toBe(false);
  });

  test("a Task that lands runs; one whose landing stopped does not", () => {
    const f = fleet();
    const o = at({ root: f.root, task: T3 });
    const none = () => undefined;
    expect(agentRuns(o, none).runs).toBe(false);
    f.landing({ state: "landing" });
    expect(agentRuns(o, none).runs).toBe(true);
    f.landing({ state: "stuck" });
    expect(agentRuns(o, none).runs).toBe(false);
  });
});
