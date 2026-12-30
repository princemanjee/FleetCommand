// Plan task 51: a Commander whose screen stops changing while it still reports working
// causes exactly one wake after the threshold. Unit tests use a scripted client and a clock;
// the hang test runs a real watcher and a fake Commander in a private core and skips where
// there is no `hc`. Its waits are hang guards (a 120 s wait for the wake, a 300 s test
// timeout) so a busy machine running the whole suite cannot fail it; the product's own
// threshold is still asserted ("no wake before it", "one after it").
// The same command in PowerShell and zsh: bun test --timeout 300000 test/stale.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ShipClass } from "../src/adapters.ts";
import { launchAgent } from "../src/adapters.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { inboxHistory, listInbox } from "../src/inbox.ts";
import {
  DEFAULT_STALE_MS,
  hashScreen,
  type StaleTracker,
  scanStale,
  screenShowsWork,
  taskIsDone,
} from "../src/stale.ts";
import {
  deliverWakes,
  enqueueWake,
  listPending,
  pruneWakes,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-st-")));
// What a real idle agent shows: its empty prompt.
const IDLE_SCREEN = "──────────────────────\n❯ \n──────────────────────";
afterAll(() => rmSync(base, { recursive: true, force: true }));

function scripted(state: string, screen: { text: string }) {
  const t = {
    address: "t1",
    argv: [],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {
      "fleet.role": "commander",
      "fleet.task": "task-a",
      "fleet.spacedock": "proj",
    },
    rows: 24,
    screen: "exact",
    state: "live",
    status: { state } as never,
  } as Terminal;
  let typed = 0;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, _p: any) => {
      if (method === "terminal.list")
        return { terminals: [t], hidden_finished: 0, machines: [] };
      if (method === "terminal.read")
        return { complete: true, how: "screen", text: screen.text };
      typed += 1;
      return {};
    }) as never,
  };
  return { client, typed: () => typed, term: t };
}

describe("the scan", () => {
  test("one wake after the threshold, none more until the screen changes", async () => {
    const paths = wakeQueuePaths(join(base, "u1"));
    const screen = { text: "a" };
    const m = scripted("working", screen);
    const tr: StaleTracker = new Map();
    const run = (now: number) =>
      scanStale(m.client, tr, paths, { staleMs: 1000, now });
    await run(0);
    await run(900);
    expect(listPending(paths)).toHaveLength(0);
    expect(await run(1000)).toEqual(["t1"]);
    await run(5000);
    await run(9000);
    expect(listPending(paths)).toHaveLength(1);
    expect(listPending(paths)[0]?.state).toBe("stale");
    // The screen changes, then hangs again: one more wake.
    screen.text = "b";
    await run(10_000);
    await run(11_000);
    expect(listPending(paths)).toHaveLength(2);
    expect(m.typed()).toBe(0); // reading only
  });
  test("a terminal that is not working is not escalated", async () => {
    const paths = wakeQueuePaths(join(base, "u2"));
    const m = scripted("idle", { text: "a" });
    const tr: StaleTracker = new Map();
    await scanStale(m.client, tr, paths, { staleMs: 10, now: 0 });
    await scanStale(m.client, tr, paths, { staleMs: 10, now: 100 });
    expect(listPending(paths)).toHaveLength(0);
  });
  test("a task that is done is never woken for, and a closed one's hash is dropped", async () => {
    const paths = wakeQueuePaths(join(base, "u3"));
    const m = scripted("working", { text: "a" });
    const tr: StaleTracker = new Map();
    let done = false;
    const run = (now: number) =>
      scanStale(m.client, tr, paths, {
        staleMs: 10,
        now,
        closed: (d, t) => done && d === "proj" && t === "task-a",
      });
    await run(0);
    done = true;
    expect(await run(100)).toEqual([]);
    expect(await run(1000)).toEqual([]);
    expect(listPending(paths)).toHaveLength(0);
    expect(tr.size).toBe(0);
  });
  test("a queued stale wake for a task now done is dropped, and identical items collapse", () => {
    const e = (id: string, o: object = {}) => ({
      id,
      ts: "2026-12-12T00:00:00Z",
      spacedock: "proj",
      actor: "task-a",
      state: "stale",
      line: "its screen has not changed for 10 minute(s) while it reports working",
      reason: "stale-screen",
      ...o,
    });
    expect(pruneWakes([e("1"), e("2")], () => false).map((x) => x.id)).toEqual([
      "1",
    ]);
    expect(pruneWakes([e("1")], () => true)).toEqual([]);
    expect(
      pruneWakes([e("1"), e("2", { actor: "task-b" })]).map((x) => x.id),
    ).toEqual(["1", "2"]);
  });
  test("a task whose plan lags but whose berth was torn down is done (T6 at 03:17, 13 Dec)", () => {
    const home = join(base, "home-td");
    const repo = join(base, "repo-td");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(home, "spacedocks.json"),
      JSON.stringify([
        { name: "proj", path: repo, registered_at: "2026-01-01T00:00:00Z" },
      ]),
    );
    const rec = (id: string, kind: string, data: object, actor?: string) =>
      JSON.stringify({
        v: 1,
        id,
        ts: "2026-12-13T09:00:00.000Z",
        kind,
        ...(actor === undefined ? {} : { actor }),
        data,
      });
    const ledger = join(repo, ".fleet", "ledger", "events.jsonl");
    const o = { fleetHome: home };
    // dispatched and working: not done
    writeFileSync(
      ledger,
      `${rec("1", "ship.dispatch", { task: "task-a" })}\n${rec("2", "ship.report", { state: "working", line: "x" }, "cmd-task-a")}\n`,
    );
    expect(taskIsDone("proj", "task-a", o)).toBe(false);
    // its worker reported done: done
    writeFileSync(
      ledger,
      `${rec("1", "ship.dispatch", { task: "task-a" })}\n${rec("2", "ship.report", { state: "done", line: "x" }, "cmd-task-a")}\n`,
    );
    expect(taskIsDone("proj", "task-a", o)).toBe(true);
    // torn down (its terminal is gone), plan says nothing: done
    writeFileSync(
      ledger,
      `${rec("1", "ship.dispatch", { task: "task-a" })}\n${rec("2", "ship.report", { state: "working", line: "x" }, "cmd-task-a")}\n${rec("3", "ship.teardown", { task: "task-a" })}\n`,
    );
    expect(taskIsDone("proj", "task-a", o)).toBe(true);
    // dispatched again after the teardown: live again
    writeFileSync(
      ledger,
      `${rec("1", "ship.dispatch", { task: "task-a" })}\n${rec("3", "ship.teardown", { task: "task-a" })}\n${rec("4", "ship.dispatch", { task: "task-a" })}\n`,
    );
    expect(taskIsDone("proj", "task-a", o)).toBe(false);
    expect(taskIsDone("proj", "other", o)).toBe(false);
  });
  test("a resolved after the done report does not make the task live again (T89)", () => {
    const home = join(base, "home-rs");
    const repo = join(base, "repo-rs");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(home, "spacedocks.json"),
      JSON.stringify([
        { name: "proj", path: repo, registered_at: "2026-01-01T00:00:00Z" },
      ]),
    );
    const write = (...states: string[]) =>
      writeFileSync(
        join(repo, ".fleet", "ledger", "events.jsonl"),
        [
          { kind: "ship.dispatch", data: { task: "task-a" } },
          ...states.map((state) => ({
            kind: "ship.report",
            actor: "cmd-task-a",
            data: { state, line: "x" },
          })),
        ]
          .map(
            (r, i) =>
              `${JSON.stringify({ v: 1, id: String(i), ts: "2026-12-16T09:00:00.000Z", ...r })}\n`,
          )
          .join(""),
      );
    const o = { fleetHome: home };
    write("done", "resolved");
    expect(taskIsDone("proj", "task-a", o)).toBe(true);
    write("blocked", "resolved");
    expect(taskIsDone("proj", "task-a", o)).toBe(false);
    write("done", "working", "resolved");
    expect(taskIsDone("proj", "task-a", o)).toBe(false);
  });
  test("a queued stale wake whose terminal is gone is withdrawn by the next scan (T89)", async () => {
    for (const gone of ["closed", "finished"]) {
      const paths = wakeQueuePaths(join(base, `u4-${gone}`));
      const m = scripted("working", { text: "a" });
      let terminals = [m.term];
      const client = {
        call: (async (method: string) =>
          method === "terminal.list"
            ? { terminals, hidden_finished: 0, machines: [] }
            : { complete: true, how: "screen", text: "a" }) as never,
      };
      const tr: StaleTracker = new Map();
      const run = (now: number) =>
        scanStale(client, tr, paths, { staleMs: 10, now });
      await run(0);
      await run(100);
      enqueueWake(paths, {
        id: "report-1",
        ts: "2026-12-16T00:00:00Z",
        spacedock: "proj",
        state: "blocked",
        line: "x",
        reason: "terminal-verb",
      });
      await run(200);
      expect(listPending(paths)).toHaveLength(2); // still live: kept
      terminals = gone === "closed" ? [] : [{ ...m.term, state: "finished" }];
      await run(300);
      expect(listPending(paths).map((e) => e.id)).toEqual(["report-1"]);
    }
  });
  test("delivery does not tell a stale wake whose terminal is gone (T89)", async () => {
    const paths = wakeQueuePaths(join(base, "u5"));
    const e = (id: string, actor: string) => ({
      id,
      ts: "2026-12-16T00:00:00Z",
      spacedock: "proj",
      actor,
      state: "stale",
      line: "its screen has not changed for 10 minute(s) while it reports working",
      reason: "stale-screen",
    });
    enqueueWake(paths, e("stale-t91-1796740354003", "task-gone"));
    enqueueWake(paths, e("stale-t2-1796740354003", "task-here"));
    const term = (address: string, labels: object, state: string) => ({
      address,
      labels,
      state: "live",
      status: { state },
    });
    const sent: string[] = [];
    const client = {
      call: (async (method: string, p: { text?: string }) => {
        if (method === "terminal.list")
          return {
            terminals: [
              term("t1", { "fleet.role": "first-mate" }, "idle"),
              term("t2", { "fleet.role": "commander" }, "working"),
            ],
          };
        if (method === "terminal.read" || method === "terminal.get")
          return { text: IDLE_SCREEN };
        if (typeof p.text === "string") sent.push(p.text);
        return {};
      }) as never,
    };
    expect(await deliverWakes(client, paths)).toEqual({ delivered: 1 });
    expect(sent.join(" ")).toContain("task-here");
    expect(sent.join(" ")).not.toContain("task-gone");
    expect(listPending(paths)).toEqual([]);
  });
  test("a screen showing a running shell or spinner is raised only after the longer limit (T139)", async () => {
    const screens = [
      "● Running bun run check\n\n✻ Billowing… (12m 3s · ↓ 1.2k tokens)\n  ⏵⏵ bypass permissions on · 1 shell still running",
      "  ⏵⏵ bypass permissions on · 2 shells still running",
      "• Working (14m 02s • esc to interrupt)",
      "   ■■⬝⬝  esc interrupt",
    ];
    for (const [i, text] of screens.entries()) {
      expect(screenShowsWork(text)).toBe(true);
      const paths = wakeQueuePaths(join(base, `busy-${i}`));
      const m = scripted("working", { text });
      const tr: StaleTracker = new Map();
      const run = (now: number) =>
        scanStale(m.client, tr, paths, { staleMs: 1000, busyMs: 5000, now });
      await run(0);
      expect(await run(1000)).toEqual([]); // past staleMs, within busyMs
      expect(await run(4999)).toEqual([]);
      expect(await run(5000)).toEqual(["t1"]); // past the longer limit
      expect(listPending(paths)).toHaveLength(1);
    }
    // the default longer limit is 45 minutes
    const paths = wakeQueuePaths(join(base, "busy-default"));
    const m = scripted("working", { text: screens[0] as string });
    const tr: StaleTracker = new Map();
    const run = (now: number) =>
      scanStale(m.client, tr, paths, { staleMs: 600_000, now });
    await run(0);
    expect(await run(44 * 60_000)).toEqual([]);
    expect(await run(45 * 60_000)).toEqual(["t1"]);
  });
  test("a screen with no sign of work, or only an old one far up, keeps the short limit (T139)", async () => {
    const idle = "● Done thinking.\n$ ";
    const old = `✻ Billowing… (1m 3s · ↓ 1k tokens)\n${"line\n".repeat(40)}> waiting`;
    expect(screenShowsWork(idle)).toBe(false);
    expect(screenShowsWork(old)).toBe(false);
    const paths = wakeQueuePaths(join(base, "busy-none"));
    const m = scripted("working", { text: old });
    const tr: StaleTracker = new Map();
    const run = (now: number) =>
      scanStale(m.client, tr, paths, { staleMs: 1000, busyMs: 5000, now });
    await run(0);
    expect(await run(1000)).toEqual(["t1"]);
  });
  test("the hash tells screens apart", () => {
    expect(hashScreen("a")).not.toBe(hashScreen("b"));
  });
});

describe("silent Fighters (P15.SS4.SH1.T2)", () => {
  function setupDock(name: string) {
    const dir = join(base, name);
    const home = join(dir, "home");
    const repo = join(dir, "repo");
    mkdirSync(home, { recursive: true });
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(home, "spacedocks.json"),
      JSON.stringify([
        { name: "proj", path: repo, registered_at: "2026-01-01T00:00:00Z" },
      ]),
    );
    return { home, repo, wakes: wakeQueuePaths(home) };
  }

  function makeTerm(
    address: string,
    labels: Record<string, string>,
    state = "working",
    extra: Partial<Terminal> = {},
  ): Terminal {
    return {
      address,
      argv: [],
      cols: 80,
      created_ms: 0,
      cwd: "/",
      labels,
      rows: 24,
      screen: "exact",
      state: "live",
      status: { state } as never,
      ...extra,
    } as Terminal;
  }

  function scriptedMany(
    getTerminals: () => Terminal[],
    screens: Record<string, string>,
  ) {
    let typed = 0;
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, p: any) => {
        if (method === "terminal.list")
          return {
            terminals: getTerminals(),
            hidden_finished: 0,
            machines: [],
          };
        if (method === "terminal.read")
          return {
            complete: true,
            how: "screen",
            text: screens[p.terminal as string] ?? "",
          };
        typed += 1;
        return {};
      }) as never,
    };
    return { client, typed: () => typed };
  }

  test("a Fighter silent for 10 minutes sends one inbox message to its Commander, not a First Mate wake, and does not repeat until it changes and goes silent again", async () => {
    const { home, repo, wakes } = setupDock("ftr-1");
    const screens: Record<string, string> = { f1: "working step 1" };
    const fighter = makeTerm(
      "f1",
      {
        "fleet.role": "fighter",
        "fleet.task": "task-a",
        "fleet.target": "P15.SS4.SH1.T2.TG1",
        "fleet.spacedock": "proj",
      },
      "working",
      { parent: "c1" },
    );
    const m = scriptedMany(() => [fighter], screens);
    const tr: StaleTracker = new Map();
    const run = (now: number) =>
      scanStale(m.client, tr, wakes, {
        staleMs: DEFAULT_STALE_MS,
        now,
        fleetHome: home,
      });

    // Before 10 minutes: neither inbox message nor First Mate wake.
    expect(await run(0)).toEqual([]);
    expect(await run(DEFAULT_STALE_MS - 1_000)).toEqual([]);
    expect(listInbox(repo, "task-a")).toHaveLength(0);
    expect(listPending(wakes)).toHaveLength(0);

    // At 10 minutes: one inbox message to its Commander, no First Mate wake, nothing typed.
    expect(await run(DEFAULT_STALE_MS)).toEqual(["f1"]);
    const msgs1 = listInbox(repo, "task-a");
    expect(msgs1).toHaveLength(1);
    expect(msgs1[0]?.line).toContain("P15.SS4.SH1.T2.TG1");
    expect(msgs1[0]?.line).toContain("f1");
    expect(msgs1[0]?.line).toContain("10 minute(s)");
    expect(inboxHistory(repo, "task-a")[0]?.from).toBe("watcher");
    expect(listPending(wakes)).toHaveLength(0);
    expect(m.typed()).toBe(0);

    // Continued silence does not repeat the message.
    expect(await run(DEFAULT_STALE_MS + 300_000)).toEqual([]);
    expect(await run(DEFAULT_STALE_MS + 900_000)).toEqual([]);
    expect(listInbox(repo, "task-a")).toHaveLength(1);
    expect(listPending(wakes)).toHaveLength(0);

    // Screen changes, then stays silent for another 10 minutes: one more message.
    screens.f1 = "working step 2";
    const changedAt = 2_000_000;
    expect(await run(changedAt)).toEqual([]);
    expect(await run(changedAt + DEFAULT_STALE_MS - 1_000)).toEqual([]);
    expect(listInbox(repo, "task-a")).toHaveLength(1);
    expect(await run(changedAt + DEFAULT_STALE_MS)).toEqual(["f1"]);
    expect(listInbox(repo, "task-a")).toHaveLength(2);
    expect(listPending(wakes)).toHaveLength(0);

    // Does not repeat again while still on step 2.
    expect(await run(changedAt + DEFAULT_STALE_MS + 600_000)).toEqual([]);
    expect(listInbox(repo, "task-a")).toHaveLength(2);
    expect(m.typed()).toBe(0);
  });

  test("resolves the parent Commander from the parent terminal when task label is absent", async () => {
    const { home, repo, wakes } = setupDock("ftr-parent");
    const commander = makeTerm(
      "c1",
      {
        "fleet.role": "commander",
        "fleet.task": "task-parent",
        "fleet.spacedock": "proj",
      },
      "idle",
    );
    const fighter = makeTerm("f2", { "fleet.role": "fighter" }, "working", {
      parent: "c1",
    });
    const m = scriptedMany(() => [commander, fighter], { f2: "stuck" });
    const tr: StaleTracker = new Map();
    await scanStale(m.client, tr, wakes, {
      staleMs: 1_000,
      now: 0,
      fleetHome: home,
    });
    expect(
      await scanStale(m.client, tr, wakes, {
        staleMs: 1_000,
        now: 1_000,
        fleetHome: home,
      }),
    ).toEqual(["f2"]);
    expect(listInbox(repo, "task-parent")).toHaveLength(1);
    expect(listPending(wakes)).toHaveLength(0);
  });

  test("an idle, finished or closed Fighter is not reported", async () => {
    const { home, repo, wakes } = setupDock("ftr-skip");
    const idleFighter = makeTerm(
      "f-idle",
      {
        "fleet.role": "fighter",
        "fleet.task": "task-a",
        "fleet.target": "tg-1",
        "fleet.spacedock": "proj",
      },
      "idle",
    );
    const closedFighter = makeTerm(
      "f-done",
      {
        "fleet.role": "fighter",
        "fleet.task": "task-a",
        "fleet.target": "tg-done",
        "fleet.spacedock": "proj",
      },
      "working",
    );
    const m = scriptedMany(() => [idleFighter, closedFighter], {
      "f-idle": "waiting",
      "f-done": "still open",
    });
    const tr: StaleTracker = new Map();
    const closed = (_d: string, id: string | undefined) => id === "tg-done";
    await scanStale(m.client, tr, wakes, {
      staleMs: 100,
      now: 0,
      closed,
      fleetHome: home,
    });
    expect(
      await scanStale(m.client, tr, wakes, {
        staleMs: 100,
        now: 500,
        closed,
        fleetHome: home,
      }),
    ).toEqual([]);
    expect(listInbox(repo, "task-a")).toHaveLength(0);
    expect(listPending(wakes)).toHaveLength(0);
    expect(tr.size).toBe(0);
  });

  test("a silent Commander wakes the First Mate while its silent Fighter messages the Commander", async () => {
    const { home, repo, wakes } = setupDock("ftr-both");
    const commander = makeTerm(
      "c1",
      {
        "fleet.role": "commander",
        "fleet.task": "task-a",
        "fleet.spacedock": "proj",
      },
      "working",
    );
    const fighter = makeTerm(
      "f1",
      {
        "fleet.role": "fighter",
        "fleet.task": "task-a",
        "fleet.target": "tg-1",
        "fleet.spacedock": "proj",
      },
      "working",
      { parent: "c1" },
    );
    const m = scriptedMany(() => [commander, fighter], {
      c1: "cmd-screen",
      f1: "ftr-screen",
    });
    const tr: StaleTracker = new Map();
    await scanStale(m.client, tr, wakes, {
      staleMs: 1_000,
      now: 0,
      fleetHome: home,
    });
    expect(
      await scanStale(m.client, tr, wakes, {
        staleMs: 1_000,
        now: 1_000,
        fleetHome: home,
      }),
    ).toEqual(["c1", "f1"]);
    expect(listPending(wakes)).toHaveLength(1);
    expect(listPending(wakes)[0]?.actor).toBe("task-a");
    expect(listInbox(repo, "task-a")).toHaveLength(1);
    expect(listInbox(repo, "task-a")[0]?.line).toContain("tg-1");
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "a hung Commander in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    const FAKE = join(import.meta.dir, "fixtures", "fake-harness.mjs");
    const fake: ShipClass = {
      name: "fake",
      description: "test harness",
      program: process.execPath,
      args: [FAKE],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    };
    let stop: AbortController | undefined;
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => {
      // A test bun kills for timeout keeps its watcher running in this process;
      // the hook runs either way, so a late test leaves no watcher behind.
      stop?.abort();
      core?.stop();
    });

    test("exactly one wake after the threshold, none before", async () => {
      const fleetHome = join(base, "home-live");
      mkdirSync(fleetHome, { recursive: true });
      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const cmd = await launchAgent(client, fake, {
        name: "cmd",
        labels: {
          "fleet.role": "commander",
          "fleet.task": "task-h",
          "fleet.spacedock": "proj",
        },
        readyTimeoutMs: 40_000,
      });
      const queue = wakeQueuePaths(fleetHome);
      stop = new AbortController();
      const watching = runWatcher({
        fleetHome,
        pollMs: 100,
        connect: { env: core.env },
        staleMs: 4000,
        staleScanMs: 500,
        signal: stop.signal,
      });
      try {
        await client.call("terminal.send", {
          terminal: cmd.address,
          text: "hang",
        });
        const t0 = Date.now();
        await sleep(1000);
        // "None before the threshold" is asserted for a look taken before the threshold;
        // on a busy machine the sleep may overshoot, and then there is nothing to assert.
        const early = listPending(queue).length;
        if (Date.now() - t0 < 4000) expect(early).toBe(0);
        while (listPending(queue).length < 1 && Date.now() - t0 < 120_000)
          await sleep(200);
        expect(listPending(queue)).toHaveLength(1);
        expect(Date.now() - t0).toBeGreaterThanOrEqual(4000);
        // Once is once: the wake is not repeated while the Commander stays hung.
        await sleep(4000);
        expect(listPending(queue)).toHaveLength(1);
      } finally {
        stop.abort();
        await watching;
        await client
          .call("terminal.kill", { terminal: cmd.address })
          .catch(() => {});
        session.close();
      }
    }, 300_000);

    test("a hung Fighter sends one inbox message to its Commander and no First Mate wake", async () => {
      const fleetHome = join(base, "home-live-fighter");
      const repo = join(base, "repo-live-fighter");
      mkdirSync(fleetHome, { recursive: true });
      mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
      writeFileSync(
        join(fleetHome, "spacedocks.json"),
        JSON.stringify([
          { name: "proj", path: repo, registered_at: "2026-01-01T00:00:00Z" },
        ]),
      );
      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const ftr = await launchAgent(client, fake, {
        name: "ftr",
        labels: {
          "fleet.role": "fighter",
          "fleet.task": "task-f",
          "fleet.target": "P15.SS4.SH1.T2.TG1",
          "fleet.spacedock": "proj",
        },
        readyTimeoutMs: 40_000,
      });
      const queue = wakeQueuePaths(fleetHome);
      stop = new AbortController();
      const watching = runWatcher({
        fleetHome,
        pollMs: 100,
        connect: { env: core.env },
        staleMs: 4000,
        staleScanMs: 500,
        signal: stop.signal,
      });
      try {
        await client.call("terminal.send", {
          terminal: ftr.address,
          text: "hang",
        });
        const t0 = Date.now();
        await sleep(1000);
        const early = listInbox(repo, "task-f").length;
        if (Date.now() - t0 < 4000) expect(early).toBe(0);
        while (
          listInbox(repo, "task-f").length < 1 &&
          Date.now() - t0 < 120_000
        )
          await sleep(200);
        expect(listInbox(repo, "task-f")).toHaveLength(1);
        expect(listPending(queue)).toHaveLength(0);
        expect(Date.now() - t0).toBeGreaterThanOrEqual(4000);
        // Once is once: no repeat while the Fighter stays silent.
        await sleep(4000);
        expect(listInbox(repo, "task-f")).toHaveLength(1);
        expect(listPending(queue)).toHaveLength(0);
      } finally {
        stop.abort();
        await watching;
        await client
          .call("terminal.kill", { terminal: ftr.address })
          .catch(() => {});
        session.close();
      }
    }, 300_000);
  },
);
