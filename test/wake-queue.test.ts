// Plan task 50: the wake queue and its delivery. A Commander reporting blocked produces one
// message in the First Mate's terminal within 10 seconds, and a routine working line produces
// none. The unit tests run against a scripted client; the timing test runs a real watcher and
// a fake harness as the First Mate in a private core, and skips where there is no `hc`.
// The same command in PowerShell and zsh: bun test --timeout 120000 test/wake-queue.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ShipClass } from "../src/adapters.ts";
import { CLASS_LABEL, launchAgent } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent, type LedgerRecord, makeRecord } from "../src/ledger.ts";
import {
  ANSWER_REASON,
  claimPending,
  deliverWakes,
  enqueueWake,
  FIRST_MATE_ROLE,
  formatWakeMessage,
  listPending,
  pendingCount,
  ROLE_LABEL,
  stopHookOutput,
  type WakeEntry,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-wq-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function report(state: string, line: string): LedgerRecord {
  return makeRecord({
    kind: "ship.report",
    actor: "berth-a",
    data: { state, line },
  });
}

describe("which records queue a wake", () => {
  test("blocked does; a routine working line does not", () => {
    expect(wakeFromRecord("p", report("blocked", "no key"))?.state).toBe(
      "blocked",
    );
    expect(wakeFromRecord("p", report("working", "step 2"))).toBeUndefined();
    expect(
      wakeFromRecord("p", makeRecord({ kind: "ship.dispatch" })),
    ).toBeUndefined();
  });
});

describe("the queue", () => {
  const paths = wakeQueuePaths(join(base, "home1"));
  test("a wake is queued once however often it is appended", () => {
    const e = wakeFromRecord("p", report("blocked", "x"));
    if (e === undefined) throw new Error("no wake");
    expect(enqueueWake(paths, e)).toBe(true);
    expect(enqueueWake(paths, e)).toBe(false);
    expect(listPending(paths)).toHaveLength(1);
  });
  test("the stop hook claims the queue once and prints the block decision", () => {
    const out = JSON.parse(stopHookOutput(paths));
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("blocked");
    expect(stopHookOutput(paths)).toBe("");
    expect(claimPending(paths)).toEqual([]);
  });
});

function term(over: Partial<Terminal>): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
    rows: 24,
    screen: "exact",
    state: "live",
    ...over,
  } as Terminal;
}

// What a real idle agent shows: its empty prompt.
const IDLE_SCREEN = "──────────────────────\n❯ \n──────────────────────";

function scripted(
  t: Terminal | undefined,
  failSend = false,
  text = IDLE_SCREEN,
) {
  const sent: string[] = [];
  const guards: (string | undefined)[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      if (method === "terminal.list")
        return { terminals: t ? [t] : [], hidden_finished: 0, machines: [] };
      if (method === "terminal.read") return { text };
      if (method === "terminal.send") {
        if (failSend) throw new Error("refused");
        sent.push(params.text);
        guards.push(params.if);
        return { turn: 1 };
      }
      return {};
    }) as never,
  };
  return { client, sent, guards };
}

describe("delivery", () => {
  function queued(name: string) {
    const paths = wakeQueuePaths(join(base, name));
    const e = wakeFromRecord("p", report("blocked", "stuck"));
    if (e) enqueueWake(paths, e);
    return paths;
  }
  test("idle: one message, then nothing more", async () => {
    const paths = queued("d1");
    const m = scripted(term({ status: { state: "idle" } as never }));
    expect(await deliverWakes(m.client, paths)).toEqual({ delivered: 1 });
    expect(await deliverWakes(m.client, paths)).toEqual({
      held: "nothing-queued",
    });
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toContain("blocked from p/berth-a: stuck");
  });
  test("done (a finished turn) is idle: sent without the core's idle guard, which refuses done", async () => {
    const paths = queued("d1b");
    const m = scripted(term({ status: { state: "done" } as never }));
    expect(await deliverWakes(m.client, paths)).toEqual({ delivered: 1 });
    expect(m.guards).toEqual([undefined]);
    const idle = scripted(term({ status: { state: "idle" } as never }));
    expect(await deliverWakes(idle.client, queued("d1c"))).toEqual({
      delivered: 1,
    });
    expect(idle.guards).toEqual(["idle"]);
  });
  test("working: held, and still queued", async () => {
    const paths = queued("d2");
    const m = scripted(term({ status: { state: "working" } as never }));
    expect(await deliverWakes(m.client, paths)).toEqual({ held: "not-idle" });
    expect(m.sent).toHaveLength(0);
    expect(listPending(paths)).toHaveLength(1);
  });
  test("a working Claude Code First Mate is left to its stop hook", async () => {
    const paths = queued("d3");
    const m = scripted(
      term({
        status: { state: "working" } as never,
        labels: { [ROLE_LABEL]: FIRST_MATE_ROLE, [CLASS_LABEL]: "claude-code" },
      }),
    );
    expect(await deliverWakes(m.client, paths)).toEqual({ held: "hook" });
    expect(m.sent).toHaveLength(0);
  });
  test("the watcher waits until the First Mate has been idle for the dwell", async () => {
    const paths = queued("d5");
    const m = scripted(term({ status: { state: "idle" } as never }));
    const idle = {};
    let t = 1000;
    const o = { idle, idleMs: 60_000, now: () => t };
    expect(await deliverWakes(m.client, paths, o)).toEqual({
      held: "settling",
    });
    t += 59_000;
    expect(await deliverWakes(m.client, paths, o)).toEqual({
      held: "settling",
    });
    t += 2000;
    expect(await deliverWakes(m.client, paths, o)).toEqual({ delivered: 1 });
    expect(m.sent).toHaveLength(1);
    expect(pendingCount(paths)).toBe(0);
  });
  test("working resets the dwell", async () => {
    const paths = queued("d6");
    const idle = {};
    let t = 1000;
    const o = { idle, idleMs: 60_000, now: () => t };
    await deliverWakes(
      scripted(term({ status: { state: "idle" } as never })).client,
      paths,
      o,
    );
    t += 50_000;
    await deliverWakes(
      scripted(term({ status: { state: "working" } as never })).client,
      paths,
      o,
    );
    t += 50_000;
    const m = scripted(term({ status: { state: "idle" } as never }));
    expect(await deliverWakes(m.client, paths, o)).toEqual({
      held: "settling",
    });
    expect(m.sent).toHaveLength(0);
  });
  test("no First Mate: held; a failed send puts the wake back", async () => {
    const paths = queued("d4");
    expect(await deliverWakes(scripted(undefined).client, paths)).toEqual({
      held: "no-first-mate",
    });
    const bad = scripted(term({ status: { state: "idle" } as never }), true);
    await expect(deliverWakes(bad.client, paths)).rejects.toThrow("refused");
    expect(listPending(paths)).toHaveLength(1);
  });
});

// Read from live Claude Code 2.1.358 sessions, 27 Dec 2026: with its turn ended and work left in the background the
// core still says `working`. A shell or monitor is named in `status.msg`; a background agent only on the screen.
describe("a First Mate whose turn has ended while background work runs (P30.SS1.SH1.T113)", () => {
  const RULE = "─".repeat(80);
  const screen = (last: string) =>
    ["⏺ STARTED", "", last, "", RULE, "❯ ", RULE, "  ⏵⏵ auto mode on"].join(
      "\n",
    );
  const AGENT = screen("✻ Waiting for 1 background agent to finish");
  const mate = (msg?: string, records = true) =>
    term({
      status: {
        app: "claude-code",
        state: "working",
        ...(msg === undefined ? {} : { msg }),
      },
      ...(records
        ? { records: { b1: { app: "claude-code", state: "working" } } }
        : {}),
      labels: { [ROLE_LABEL]: FIRST_MATE_ROLE, [CLASS_LABEL]: "claude-code" },
    });
  const answer: WakeEntry = {
    id: "answer-p-D1",
    ts: "2026-12-26T17:21:00.000Z",
    spacedock: "p",
    state: "answered",
    line: "the words",
    reason: ANSWER_REASON,
  };
  const other: WakeEntry = {
    ...answer,
    id: "r1",
    state: "done",
    line: "built it",
    reason: "x",
  };
  /** The seconds after which the queued wake is sent, looked at each second; undefined when it is not in 6 minutes. */
  async function sentAfter(
    name: string,
    wake: WakeEntry,
    t: Terminal,
    text = IDLE_SCREEN,
  ) {
    const paths = wakeQueuePaths(join(base, name));
    enqueueWake(paths, wake);
    const m = scripted(t, false, text);
    const idle = {};
    for (let s = 0; s <= 360; s++) {
      const r = await deliverWakes(m.client, paths, {
        idle,
        now: () => 1000 + s * 1000,
      });
      if ("delivered" in r) {
        // The core's own word is `working`, so its idle guard would refuse the text.
        expect(m.guards).toEqual([undefined]);
        expect(m.sent[0]).toContain(wake.line);
        return s;
      }
    }
    expect(m.sent).toEqual([]);
    return undefined;
  }

  test("an answer goes in within a minute behind a shell, a monitor or an agent", async () => {
    expect(
      await sentAfter("b1", answer, mate("1 shell still running")),
    ).toBeLessThan(45);
    expect(
      await sentAfter("b2", answer, mate("1 shell, 1 monitor still running")),
    ).toBeLessThan(45);
    expect(await sentAfter("b3", answer, mate(undefined), AGENT)).toBeLessThan(
      45,
    );
  });
  test("an answer to an idle First Mate goes in within a minute too", async () => {
    const t = term({ status: { state: "done" } as never });
    expect(await sentAfter("b4", answer, t)).toBeLessThan(45);
  });
  test("any other wake goes in within 5 minutes, after the usual quiet time", async () => {
    const s = await sentAfter("b5", other, mate("2 shells still running"));
    expect(s).toBeGreaterThanOrEqual(60);
    expect(s).toBeLessThan(300);
  });
  test("a turn in progress is left to the Stop hook, whatever runs beside it", async () => {
    const turn = screen("✻ Billowing… (12s · ↓ 1.2k tokens)");
    // The line of an earlier turn, further up, says nothing of this one.
    const later = `✻ Waiting for 1 background agent to finish\n\n❯ go on\n${turn}`;
    expect(
      await sentAfter("b6", answer, mate(undefined), turn),
    ).toBeUndefined();
    expect(
      await sentAfter("b7", answer, mate(undefined), later),
    ).toBeUndefined();
    expect(
      await sentAfter("b8", answer, mate(undefined, false), ""),
    ).toBeUndefined();
  });
  test("a screen that cannot be read counts as a turn in progress", async () => {
    const paths = wakeQueuePaths(join(base, "b9"));
    enqueueWake(paths, answer);
    const m = scripted(mate(undefined));
    const call = m.client.call as (method: string, p: unknown) => unknown;
    const client = {
      call: (async (method: string, p: unknown) => {
        if (method === "terminal.read") throw new Error("gone");
        return call(method, p);
      }) as never,
    };
    expect(await deliverWakes(client, paths)).toEqual({ held: "hook" });
    expect(listPending(paths)).toHaveLength(1);
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "a real watcher and a First Mate in a private core (skipped without hc)",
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
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    test("blocked gives exactly one message; working gives none", async () => {
      const fleetHome = join(base, "home-live");
      mkdirSync(fleetHome, { recursive: true });
      process.env.FLEET_HOME = fleetHome;
      const repo = join(base, "repo");
      mkdirSync(repo);
      spawnSync("git", ["init", "-q"], { cwd: repo });
      commission(repo);

      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const mate = await launchAgent(client, fake, {
        name: "mate",
        labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
        readyTimeoutMs: 40_000,
      });
      const turn = async (): Promise<number> =>
        (await client.call("terminal.get", { terminal: mate.address })).turn ??
        0;

      const stop = new AbortController();
      let passes = 0;
      const watching = runWatcher({
        fleetHome,
        pollMs: 100,
        wakeIdleMs: 0,
        connect: { env: core.env },
        signal: stop.signal,
        onPass: () => {
          passes++;
        },
      });
      // Wait for passes of the watcher loop, not for time.
      const afterPasses = async (n: number) => {
        const target = passes + n;
        const t0 = Date.now();
        while (passes < target && Date.now() - t0 < 120_000) await sleep(20);
        expect(passes).toBeGreaterThanOrEqual(target);
      };
      try {
        await appendEvent(repo, {
          kind: "ship.report",
          actor: "berth-a",
          data: { state: "working", line: "step 1" },
        });
        await afterPasses(30);
        expect(await turn()).toBe(0);

        const t0 = Date.now();
        await appendEvent(repo, {
          kind: "ship.report",
          actor: "berth-a",
          data: { state: "blocked", line: "needs a key" },
        });
        // The upper bound is only a hang guard; the delivery itself is what is asserted.
        while ((await turn()) < 1 && Date.now() - t0 < 90_000) await sleep(100);
        expect(await turn()).toBe(1);
        // Not delivered twice.
        await afterPasses(30);
        expect(await turn()).toBe(1);
        expect(listPending(wakeQueuePaths(fleetHome))).toHaveLength(0);
      } finally {
        stop.abort();
        await watching;
        session.close();
      }
    }, 420_000);
  },
);

describe("a backlog is one short summary (T22)", () => {
  const many = Array.from({ length: 50 }, (_, i) => ({
    id: `r${i}`,
    ts: `2026-11-25T03:${String(i).padStart(2, "0")}:00.000Z`,
    spacedock: "FleetCommand",
    actor: `cmd-T${i}`,
    state: i % 5 === 0 ? "blocked" : "done",
    line: `finished thing number ${i} with a fairly long description of the work`,
    reason: "x",
  }));
  test("50 wakes make one short line with counts, not 50 items", () => {
    const text = formatWakeMessage(many);
    expect(text).toContain("50 items need you");
    expect(text).toContain("40 done");
    expect(text).toContain("10 blocked");
    expect(text).toContain("fleetctl events");
    expect(text.length).toBeLessThan(600);
    expect(text).not.toContain("number 7 ");
  });
  test("the newest ten are named, also when all came in at the same moment", () => {
    const received = "2026-11-25T05:00:00.000Z";
    for (const batch of [many, many.map((e) => ({ ...e, received }))]) {
      const text = formatWakeMessage(batch);
      expect(text).toContain("The newest 10: FleetCommand/T49 (done), ");
      expect(text).toContain("FleetCommand/T40 (blocked). ");
      expect(text).not.toContain("T39");
    }
  });
  test("a few wakes are still listed in full", () => {
    expect(formatWakeMessage(many.slice(0, 2))).toContain("number 1 ");
  });
});

describe("the installed hook command works end to end (T22)", () => {
  test("`fleetctl wake hook` as a real process hands the queue over once", () => {
    const home = join(base, "home-hookproc");
    const paths = wakeQueuePaths(home);
    const e = wakeFromRecord("p", report("done", "task finished"));
    if (e === undefined) throw new Error("no wake");
    enqueueWake(paths, e);
    const run = () =>
      spawnSync(
        process.execPath,
        [join(import.meta.dir, "..", "src", "cli.ts"), "wake", "hook"],
        { env: { ...process.env, FLEET_HOME: home }, encoding: "utf8" },
      );
    const first = run();
    expect(JSON.parse(first.stdout).decision).toBe("block");
    expect(JSON.parse(first.stdout).reason).toContain("task finished");
    expect(run().stdout).toBe("");
  });
});
