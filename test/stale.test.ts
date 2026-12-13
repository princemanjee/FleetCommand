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
import {
  hashScreen,
  type StaleTracker,
  scanStale,
  taskIsDone,
} from "../src/stale.ts";
import { listPending, pruneWakes, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-st-")));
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
  test("the hash tells screens apart", () => {
    expect(hashScreen("a")).not.toBe(hashScreen("b"));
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
        session.close();
      }
    }, 300_000);
  },
);
