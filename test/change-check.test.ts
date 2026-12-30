// Task P15.SS1.SH1.T1: the change check. The watcher's timed sweep wakes the First Mate only for what needs it and no
// wake has told (test/p30-t77-sweep-once.test.ts); here that is a Task ready to start. A sweep with nothing new appends supervisor.sweep_skipped with a running count. Event wakes still go at once.
import {
  afterAll,
  beforeAll,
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
import { setTimeout as sleep } from "node:timers/promises";
import { launchAgent, type ShipClass } from "../src/adapters.ts";
import {
  canonical,
  changedParts,
  DEFAULT_SWEEP_MINUTES,
  describeChange,
  fingerprint,
  firstMateIsHere,
  firstMateIsRemote,
  readSweep,
  SWEEP_REASON,
  SWEEP_SKIPPED_KIND,
  setBaseline,
  sweepEveryMs,
  sweepPass,
  type WatchedState,
  watchedState,
} from "../src/change-check.ts";
import { commission } from "../src/commission.ts";
import { readFleetSettings, spacedockMirrorDir } from "../src/fleet-home.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { addHold } from "../src/hold.ts";
import { sendInbox } from "../src/inbox.ts";
import { appendEvent, ledgerPath } from "../src/ledger.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import {
  deliverWakes,
  enqueueWake,
  listPending,
  type WakeEntry,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher, type WatchOptions } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-change-check-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const T = "P1.SS1.SH1.T1";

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
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      {
        id: T,
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Build the thing",
        status: "doing",
        desc: "",
        ref: 1,
        after: [],
        priority: "high",
        started: "2026-12-18T06:00:00.000Z",
      },
    ],
  } as Plan;
}

let n = 0;
function setup(): { root: string; fleetHome: string; name: string } {
  n++;
  const fleetHome = join(base, `home${n}`);
  const root = join(base, `dock${n}`);
  mkdirSync(root);
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(plan(), null, 1)}\n`);
  return { root, fleetHome, name: `dock${n}` };
}

/** Something that needs the First Mate: the Task is ready to start. */
function makeReady(root: string): void {
  const p = readPlan(root) as Plan;
  for (const i of p.items) if (i.id === T) i.status = "todo";
  writeFileSync(planPath(root), `${JSON.stringify(p, null, 1)}\n`);
}

const commander = (dock: string, task: string, state: string): Terminal =>
  ({
    address: `t-${task}`,
    argv: [],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {
      "fleet.role": "commander",
      "fleet.task": task,
      "fleet.spacedock": dock,
    },
    state: "running",
    status: { state },
  }) as unknown as Terminal;

const skippedRecords = (root: string) =>
  existsSync(ledgerPath(root))
    ? readFileSync(ledgerPath(root), "utf8")
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as { kind: string; data: { count: number } })
        .filter((r) => r.kind === SWEEP_SKIPPED_KIND)
    : [];

const sweepWakes = (fleetHome: string): WakeEntry[] =>
  listPending(wakeQueuePaths(fleetHome)).filter(
    (e) => e.reason === SWEEP_REASON,
  );

/** An idle First Mate at this address (`t1` here, `machine/t1` elsewhere). */
const mateAt = (address: string): Terminal => ({
  ...commander("d", "T", "idle"),
  address,
  labels: { "fleet.role": "first-mate" },
});

/** Every other watcher pass off, so a test sees only the sweep and the ledger. */
const quiet = (fleetHome: string): WatchOptions => ({
  fleetHome,
  connect: null,
  pollMs: 20,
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
  macSecurityMs: null,
  brandMs: null,
  servicesMs: null,
  budgetCheckMs: null,
  supervisorMs: null,
  nudgePollMs: null,
  chatPollMs: null,
  unblockMs: null,
  homePullMs: null,
  answerMs: null,
  staleScanMs: 3_600_000,
});

describe("the fingerprint", () => {
  test("is the same for the same state gathered in another order, and differs on any change", () => {
    const a: WatchedState = {
      tasks: { "d/T1": "doing", "d/T2": "todo" },
      commanders: { "d/T1": "working" },
      holds: { "d/T1.D1": "open" },
      inbox: { "d/T1": "1,2" },
      queue: ["w1", "w2"],
    };
    const b: WatchedState = {
      tasks: { "d/T2": "todo", "d/T1": "doing" },
      commanders: { "d/T1": "working" },
      holds: { "d/T1.D1": "open" },
      inbox: { "d/T1": "1,2" },
      queue: ["w2", "w1"],
    };
    expect(canonical(a)).toBe(canonical(b));
    expect(fingerprint(a)).toBe(fingerprint(b));
    const stopped = { ...b, commanders: { "d/T1": "idle" } };
    expect(fingerprint(stopped)).not.toBe(fingerprint(a));
    expect(describeChange(changedParts(a, stopped))).toBe("1 Commander state");
    const more = { ...stopped, inbox: {}, queue: ["w1"] };
    expect(describeChange(changedParts(a, more))).toBe(
      "1 Commander state, 1 inbox, 1 queued wake",
    );
  });

  test("watchedState reads open Tasks, held decisions, unacknowledged inbox, Commanders and queued wakes, not sweep wakes", async () => {
    const { root, fleetHome, name } = setup();
    const { plan: next } = addHold(readPlan(root) as Plan, {
      origin: T,
      prompt: "Which?",
      options: [
        { text: "A", recommended: true, reason: "a" },
        { text: "B", recommended: false, reason: "b" },
      ],
      reasons: "r",
    });
    writeFileSync(planPath(root), `${JSON.stringify(next, null, 1)}\n`);
    await sendInbox(root, T, "commit your work");
    const wakes = wakeQueuePaths(fleetHome);
    enqueueWake(wakes, {
      id: "r1",
      ts: "2026-12-18T00:00:00.000Z",
      spacedock: name,
      state: "done",
      line: "x",
      reason: "terminal",
    });
    enqueueWake(wakes, {
      id: "sweep-1",
      ts: "2026-12-18T00:00:00.000Z",
      spacedock: "fleet",
      state: SWEEP_REASON,
      line: "x",
      reason: SWEEP_REASON,
    });
    const s = watchedState(
      [{ name, path: root }],
      [commander(name, T, "working")],
      wakes,
    );
    expect(s.tasks).toEqual({ [`${name}/${T}`]: "doing" });
    expect(Object.keys(s.holds)).toEqual([`${name}/${T}.D1`]);
    expect(s.inbox[`${name}/${T}`]).toBe("1");
    expect(s.commanders[`${name}/${T}`]).toBe("working");
    expect(s.queue).toEqual(["r1"]);
  });
});

describe("Commanders seen from two Sectors (T152)", () => {
  test("one Commander listed locally and as machine/t7 is one entry", () => {
    const { root, fleetHome, name } = setup();
    const wakes = wakeQueuePaths(fleetHome);
    const local = commander(name, T, "idle");
    const remote = { ...commander(name, T, "working"), address: "mac/t7" };
    const a = watchedState([{ name, path: root }], [remote, local], wakes);
    const b = watchedState([{ name, path: root }], [local, remote], wakes);
    expect(Object.keys(a.commanders)).toEqual([`${name}/${T}`]);
    expect(canonical(a)).toBe(canonical(b));
  });

  test("a Task ready to start wakes once; the next sweep does not", async () => {
    const { root, fleetHome, name } = setup();
    const wakes = wakeQueuePaths(fleetHome);
    const docks = [{ name, path: root }];
    setBaseline(fleetHome, watchedState(docks, [], wakes));
    const terms = [commander(name, T, "idle")];
    makeReady(root);
    const pass = () =>
      sweepPass({ fleetHome, spacedocks: docks, terminals: terms, wakes });
    expect((await pass()).woke).toBe(true);
    expect((await pass()).woke).toBe(false);
    expect((await pass()).woke).toBe(false);
    expect(sweepWakes(fleetHome).length).toBe(1);
  });
});

// On 24 Dec 2026 seven Linux containers lost their link to the First Mate's machine, swept because they saw no First
// Mate at all, kept the wake queued for seven hours and all sent it when the link was back.
describe("only the watcher beside the First Mate sweeps (P30.SS1.SH1.T35)", () => {
  const t = (
    address: string,
    state: string,
    labels: Record<string, string>,
    status?: string,
  ): Terminal =>
    ({
      address,
      state,
      labels,
      status: status === undefined ? null : { state: status },
    }) as unknown as Terminal;
  // fc-debian's own list at 2026-12-24T14:23:36Z: addresses, states and labels as they were.
  const linkUp = [
    t("t1", "live", { "fleet.role": "watcher" }),
    t("macstudios-mac-studio/t176", "live", { "fleet.role": "watcher" }),
    t("macstudios-mac-studio/t22t", "live", { "fleet.role": "watcher" }),
    t("macstudios-mac-studio/t2qj", "finished", {
      "hc.run": "61b672f73500a32938324d7b8c84d703",
    }),
    t("prince-desktop/t6s", "live", { "fleet.role": "watcher" }),
    t(
      "prince-desktop/t7r",
      "live",
      {
        "fleet.class": "claude-code",
        "fleet.role": "first-mate",
        "herdr.seen": "1278",
        "herdr.space": "fleet-hq",
        "herdr.tab": "first-mate",
        where: "First Mate / First Mate",
      },
      "done",
    ),
  ];
  const linkDown = linkUp.filter(
    (x) => !x.address.startsWith("prince-desktop/"),
  );

  /** Run a watcher on these terminals until it has swept `count` times. */
  async function sweeps(
    fleetHome: string,
    terminals: readonly Terminal[],
    count: number,
  ): Promise<void> {
    let swept = 0;
    const stop = new AbortController();
    const until = Date.now() + 20_000;
    await runWatcher({
      ...quiet(fleetHome),
      sweepMs: 200,
      sweepTerminals: async () => terminals,
      log: (l) => {
        if (l.startsWith("sweep: ")) swept++;
      },
      signal: stop.signal,
      onPass: () => {
        if (swept >= count || Date.now() > until) stop.abort();
      },
    });
    expect(swept).toBeGreaterThanOrEqual(count);
  }

  test("a container's real list says remote; with the link down the First Mate is not here either", () => {
    expect(firstMateIsRemote(linkUp)).toBe(true);
    expect(firstMateIsHere(linkUp)).toBe(false);
    expect(firstMateIsHere(linkDown)).toBe(false);
    expect(firstMateIsHere([])).toBe(false);
    expect(firstMateIsHere([mateAt("t1")])).toBe(true);
    expect(firstMateIsHere([mateAt("rog/t33"), mateAt("t1")])).toBe(true);
    expect(firstMateIsHere([{ ...mateAt("t1"), state: "finished" }])).toBe(
      false,
    );
    expect(firstMateIsRemote([mateAt("t1")])).toBe(false);
  });

  for (const [what, list] of [
    ["up", linkUp],
    ["down", linkDown],
  ] as const)
    test(`a restarted watcher on another machine queues no sweep while agents change, its link ${what}`, async () => {
      const { root, fleetHome, name } = setup();
      const wakes = wakeQueuePaths(fleetHome);
      setBaseline(fleetHome, watchedState([{ name, path: root }], [], wakes));
      await sweeps(fleetHome, [...list, commander(name, T, "working")], 3);
      expect(listPending(wakes)).toEqual([]);
      expect(skippedRecords(root)).toEqual([]);
    });

  test("what came up while the First Mate was away is told once, by its own watcher, when it is back", async () => {
    const { root, fleetHome, name } = setup();
    const wakes = wakeQueuePaths(fleetHome);
    const docks = [{ name, path: root }];
    setBaseline(
      fleetHome,
      watchedState(docks, [commander(name, T, "working")], wakes),
    );
    const stopped = commander(name, T, "idle");
    makeReady(root);
    // The machine's watcher is back before the First Mate is: it is kept, not marked as told.
    await sweeps(fleetHome, [stopped], 2);
    expect(sweepWakes(fleetHome)).toEqual([]);
    await sweeps(fleetHome, [mateAt("t1"), stopped], 3);
    const got = sweepWakes(fleetHome);
    expect(got.length).toBe(1);
    expect(got[0]?.line).toContain(`ready to start: ${T}`);
  });

  test("a sweep wake already queued is not sent to a First Mate on another machine; event wakes still are", async () => {
    const { fleetHome } = setup();
    const wakes = wakeQueuePaths(fleetHome);
    const queue = (id: string, reason: string, line: string) =>
      enqueueWake(wakes, {
        id,
        ts: "2026-12-24T15:23:36.748Z",
        spacedock: "fleet",
        state: reason,
        line,
        reason,
      });
    const sent: string[] = [];
    let terminals: readonly Terminal[] = linkUp;
    const client = {
      call: (async (method: string, params: { text: string }) => {
        if (method === "terminal.list") return { terminals };
        // What a real idle agent shows: its empty prompt.
        if (method === "terminal.read")
          return { text: "──────────────────────\n❯ \n──────────────────────" };
        if (method === "terminal.send") sent.push(params.text);
        return { turn: 1 };
      }) as never,
    };
    queue("sweep-1", SWEEP_REASON, "timed sweep: changed");
    expect(await deliverWakes(client, wakes)).toEqual({
      held: "first-mate-elsewhere",
    });
    queue("r1", "blocked", "needs a key");
    expect(await deliverWakes(client, wakes)).toEqual({ delivered: 1 });
    expect(sent.length).toBe(1);
    expect(sent[0]).toContain("needs a key");
    expect(sent[0]).not.toContain("timed sweep");
    expect(sweepWakes(fleetHome).length).toBe(1);
    // Beside the First Mate it goes, once.
    terminals = [mateAt("t1")];
    expect(await deliverWakes(client, wakes)).toEqual({ delivered: 1 });
    expect(sent[1]).toContain("timed sweep");
    expect(listPending(wakes)).toEqual([]);
  });
});

describe("one sweep", () => {
  test("nothing needed: no wake, a skipped record with the running count; a Task ready: one wake and a new baseline", async () => {
    const { root, fleetHome, name } = setup();
    const wakes = wakeQueuePaths(fleetHome);
    const docks = [{ name, path: root }];
    let terms = [commander(name, T, "working")];
    setBaseline(fleetHome, watchedState(docks, terms, wakes));
    const pass = () =>
      sweepPass({ fleetHome, spacedocks: docks, terminals: terms, wakes });
    const a = await pass();
    expect(a.woke).toBe(false);
    const b = await pass();
    expect(b.woke).toBe(false);
    expect(skippedRecords(root).map((r) => r.data.count)).toEqual([1, 2]);
    expect(sweepWakes(fleetHome)).toEqual([]);
    terms = [commander(name, T, "idle")];
    makeReady(root);
    const c = await pass();
    expect(c.woke).toBe(true);
    if (c.woke) expect(c.told.map((x) => x.text)).toEqual([T]);
    expect(sweepWakes(fleetHome).length).toBe(1);
    const d = await pass();
    expect(d.woke).toBe(false);
    expect(sweepWakes(fleetHome).length).toBe(1);
    expect(readSweep(fleetHome)?.skipped).toBe(3);
    expect(readSweep(fleetHome)?.sinceWake).toBe(1);
  });

  test("the skipped record goes to the throwaway fleet home's mirror, not the real one", async () => {
    const { root, fleetHome, name } = setup();
    const wakes = wakeQueuePaths(fleetHome);
    const docks = [{ name, path: root }];
    setBaseline(fleetHome, watchedState(docks, [], wakes));
    await sweepPass({ fleetHome, spacedocks: docks, terminals: [], wakes });
    const mirror = join(
      spacedockMirrorDir(root, { fleetHome }),
      "events.jsonl",
    );
    expect(readFileSync(mirror, "utf8")).toContain(SWEEP_SKIPPED_KIND);
  });
});

describe("the watcher's timed sweep", () => {
  test("with nothing changing, two sweep periods deliver no sweep wake and append supervisor.sweep_skipped twice", async () => {
    const { root, fleetHome } = setup();
    const stop = new AbortController();
    const until = Date.now() + 20_000;
    await runWatcher({
      ...quiet(fleetHome),
      sweepMs: 300,
      sweepTerminals: async () => [mateAt("t1")],
      signal: stop.signal,
      onPass: () => {
        if (skippedRecords(root).length >= 2 || Date.now() > until)
          stop.abort();
      },
    });
    expect(skippedRecords(root).map((r) => r.data.count)).toEqual([1, 2]);
    expect(sweepWakes(fleetHome)).toEqual([]);
    expect(listPending(wakeQueuePaths(fleetHome))).toEqual([]);
  });

  test("a Task that gets ready between sweeps produces exactly one sweep wake", async () => {
    const { root, fleetHome, name } = setup();
    let state = "working";
    const stop = new AbortController();
    const until = Date.now() + 20_000;
    let wokeAt: number | undefined;
    await runWatcher({
      ...quiet(fleetHome),
      sweepMs: 300,
      sweepTerminals: async () => [mateAt("t1"), commander(name, T, state)],
      signal: stop.signal,
      onPass: () => {
        const skipped = skippedRecords(root).length;
        // After one quiet sweep, the Commander stops and the Task is ready.
        if (skipped >= 1 && state === "working") {
          state = "idle";
          makeReady(root);
        }
        if (wokeAt === undefined && sweepWakes(fleetHome).length > 0)
          wokeAt = skipped;
        // Two more sweeps after the wake: neither may wake again.
        if (
          (wokeAt !== undefined && skipped >= wokeAt + 2) ||
          Date.now() > until
        )
          stop.abort();
      },
    });
    expect(wokeAt).toBe(1);
    const got = sweepWakes(fleetHome);
    expect(got.length).toBe(1);
    expect(got[0]?.line).toContain(`ready to start: ${T}`);
    expect(skippedRecords(root).map((r) => r.data.count)).toEqual([1, 2, 3]);
  });

  test("terminal reports (done, blocked, needs-decision, failed) still wake at once, long before a sweep", async () => {
    for (const state of ["done", "blocked", "needs-decision", "failed"])
      expect(
        wakeFromRecord("d", {
          id: `r-${state}`,
          ts: "2026-12-18T00:00:00.000Z",
          kind: REPORT_KIND,
          actor: `cmd-${T}`,
          data: { state, line: `${state} line` },
        } as never)?.state,
      ).toBe(state);
    const { root, fleetHome } = setup();
    const stop = new AbortController();
    const until = Date.now() + 20_000;
    let sent = false;
    await runWatcher({
      ...quiet(fleetHome),
      sweepMs: 3_600_000,
      signal: stop.signal,
      onPass: () => {
        if (!sent) {
          sent = true;
          void appendEvent(
            root,
            {
              kind: REPORT_KIND,
              actor: `cmd-${T}`,
              data: { state: "blocked", line: "needs a key" },
            },
            { mirrorDir: spacedockMirrorDir(root, { fleetHome }) },
          );
        }
        if (
          listPending(wakeQueuePaths(fleetHome)).length > 0 ||
          Date.now() > until
        )
          stop.abort();
      },
    });
    const got = listPending(wakeQueuePaths(fleetHome));
    expect(got.map((e) => e.state)).toEqual(["blocked"]);
    expect(skippedRecords(root)).toEqual([]);
  });
});

describe("the setting", () => {
  test("supervisor_sweep_minutes is read from the fleet settings: unset 30, a number its minutes, 0 off", () => {
    const home = join(base, "settings-home");
    mkdirSync(home, { recursive: true });
    expect(sweepEveryMs(home)).toBe(DEFAULT_SWEEP_MINUTES * 60_000);
    expect(DEFAULT_SWEEP_MINUTES).toBe(30);
    const file = join(home, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({ fleet_name: "f", supervisor_sweep_minutes: 5 }),
    );
    expect(readFleetSettings(home)?.supervisor_sweep_minutes).toBe(5);
    expect(sweepEveryMs(home)).toBe(300_000);
    writeFileSync(
      file,
      JSON.stringify({ fleet_name: "f", supervisor_sweep_minutes: 0 }),
    );
    expect(sweepEveryMs(home)).toBeNull();
    writeFileSync(
      file,
      JSON.stringify({ fleet_name: "f", supervisor_sweep_minutes: "x" }),
    );
    expect(sweepEveryMs(home)).toBe(30 * 60_000);
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "a real watcher, a First Mate and a Commander in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    const fake: ShipClass = {
      name: "fake",
      description: "test harness",
      program: process.execPath,
      args: [join(import.meta.dir, "fixtures", "fake-harness.mjs")],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    };
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    test("two quiet sweeps give the First Mate no turn; the Commander stopping gives it exactly one", async () => {
      const { root, fleetHome, name } = setup();
      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const mate = await launchAgent(client, fake, {
        name: "mate",
        labels: { "fleet.role": "first-mate" },
        readyTimeoutMs: 40_000,
      });
      const cmd = await launchAgent(client, fake, {
        name: "cmd",
        labels: {
          "fleet.role": "commander",
          "fleet.task": T,
          "fleet.spacedock": name,
        },
        readyTimeoutMs: 40_000,
      });
      const turn = async (): Promise<number> =>
        (await client.call("terminal.get", { terminal: mate.address })).turn ??
        0;
      const stop = new AbortController();
      const watching = runWatcher({
        ...quiet(fleetHome),
        connect: { env: core.env },
        wakeIdleMs: 0,
        sweepMs: 2_000,
        signal: stop.signal,
      });
      const untilSkipped = async (k: number) => {
        const t0 = Date.now();
        while (skippedRecords(root).length < k && Date.now() - t0 < 60_000)
          await sleep(100);
        expect(skippedRecords(root).length).toBeGreaterThanOrEqual(k);
      };
      try {
        await untilSkipped(2);
        expect(await turn()).toBe(0);
        expect(sweepWakes(fleetHome)).toEqual([]);
        // The Commander stops: its terminal ends.
        await client.call("terminal.kill", { terminal: cmd.address });
        const t0 = Date.now();
        while ((await turn()) < 1 && Date.now() - t0 < 60_000) await sleep(100);
        expect(await turn()).toBe(1);
        // Two more sweeps: nothing changed since that wake, so no second one.
        const had = skippedRecords(root).length;
        await untilSkipped(had + 2);
        expect(await turn()).toBe(1);
        expect(listPending(wakeQueuePaths(fleetHome))).toEqual([]);
        // The baseline no longer holds the Commander as running (a killed terminal leaves the core's list).
        expect(readSweep(fleetHome)?.state.commanders[`${name}/${T}`]).not.toBe(
          "idle",
        );
      } finally {
        stop.abort();
        await watching;
        session.close();
      }
    }, 240_000);
  },
);
