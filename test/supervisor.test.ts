// Plan task 80: Move supervisor timers into the watcher.
// Unit tests verify every restart and nudge rule with its exact threshold against a scripted
// core and virtual clock; screen tests verify no supervisor/nudge timers remain in
// mods/fleet-view/; the live acceptance test starts a real watcher and an idle agent with an
// assigned task in a private herdr-core with NO Herdr window open and verifies the agent still
// receives a nudge (skipped cleanly where there is no `hc`).
// Same command in PowerShell and zsh: bun test --timeout 120000 test/supervisor.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import { setTimeout as sleep } from "node:timers/promises";
import { launchAgent, type ShipClass } from "../src/adapters.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  DISPATCH_EVENT,
  LABEL_HERDR_SPACE,
  LABEL_HERDR_TAB,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "../src/dispatch.ts";
import {
  readSpacedockRegistry,
  spacedockMirrorDir,
  thisSector,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { ADMIRAL, acknowledge, say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { acceptItem, addItem, type Plan, setItem } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import { joinAgent, runRosterCommand } from "../src/roster.ts";
import { screenProgress } from "../src/stuck.ts";
import {
  ASK_FRESH_MS,
  buildHandoffText,
  CHAT_NUDGE_EVERY_MS,
  CHAT_POLL_MS,
  createSupervisorRuntime,
  flushOwnerNudges,
  hasPendingChatMessages,
  IDLE_READY_MS,
  LABEL_AGENT,
  LIMIT_MIN_PCT,
  LIMIT_WARN_EVERY_MS,
  leasesFilePath,
  MAX_RESTARTS,
  markManualStop,
  NUDGE_POLL_MS,
  NUDGE_WAIT_MS,
  queueOwnerNudge,
  READY_EVERY_MS,
  RESTART_WINDOW_MS,
  readSupervisorState,
  readyTasksFor,
  resetRestarts,
  runSupervisorPass,
  STUCK_MS,
  STUCK_TELL_MS,
  SUPERVISOR_EVERY_MS,
  SUPERVISOR_GAVE_UP_KIND,
  SUPERVISOR_INITIAL_DELAY_MS,
  SUPERVISOR_NUDGE_KIND,
  SUPERVISOR_RESTART_KIND,
  scanChatNudges,
  teamAnswerer,
} from "../src/supervisor.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const PLAT = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(PLAT, tmpdir(), "fc-sup-")));
const savedHome = process.env.FLEET_HOME;

afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let seq = 0;

async function makeSpacedock(
  name: string,
  fleetHome: string,
  tasks: Array<{
    id: string;
    title: string;
    status: "backlog" | "todo" | "doing" | "done" | "blocked";
    after?: string[];
    priority?: "urgent" | "high" | "normal" | "low";
  }> = [],
): Promise<string> {
  const dir = joinPath(PLAT, base, `${name}-${seq++}`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "sup@example.invalid");
  git(dir, "config", "user.name", "sup");
  writeFileSync(joinPath(PLAT, dir, "README.md"), "ok\n");
  git(dir, "add", "README.md");
  git(dir, "commit", "-q", "-m", "init");
  process.env.FLEET_HOME = fleetHome;
  commission(dir, { fleetHome });
  const plan: Plan = {
    title: "Test plan",
    project: name,
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [],
  };
  writeFileSync(
    joinPath(PLAT, dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify(plan, null, 1)}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet 1" });
  await addItem(dir, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "Station 1",
  });
  await addItem(dir, {
    level: "sprint",
    id: "SH1",
    parent: "SS1",
    title: "Ship 1",
  });
  for (const t of tasks) {
    await addItem(dir, {
      level: "task",
      id: t.id,
      parent: "SH1",
      title: t.title,
      status: t.status,
      after: t.after ?? [],
      priority: t.priority ?? "normal",
    });
  }
  return dir;
}

function makeTerminal(over: Partial<Terminal> & { address: string }): Terminal {
  return {
    argv: ["fake"],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {},
    rows: 24,
    screen: "exact",
    state: "live",
    status: { state: "idle" } as never,
    ...over,
  } as Terminal;
}

/** What a real idle agent shows: its empty prompt. */
const IDLE_SCREEN = "──────────────────────\n❯ \n──────────────────────";

function scriptedCore(
  terminals: Terminal[],
  screens: Record<string, string> = {},
) {
  const sent: Array<{ terminal: string; text: string; if?: string }> = [];
  const removed: string[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
    call: (async (method: string, params: any) => {
      if (method === "terminal.list")
        return {
          terminals: params?.all
            ? terminals
            : terminals.filter((t) => t.state !== "finished"),
          hidden_finished: 0,
          machines: [],
        };
      if (method === "terminal.read")
        return {
          complete: true,
          how: "screen",
          text: screens[params.terminal] ?? IDLE_SCREEN,
        };
      if (method === "terminal.send") {
        sent.push({
          terminal: params.terminal,
          text: params.text,
          if: params.if,
        });
        return { turn: sent.length };
      }
      if (method === "terminal.rm") {
        removed.push(params.terminal);
        return { removed: true };
      }
      return {};
    }) as never,
  };
  return { client, sent, removed };
}

describe("thresholds and pure helpers", () => {
  test("thresholds match the original screen timers", () => {
    expect(SUPERVISOR_EVERY_MS).toBe(30_000);
    expect(SUPERVISOR_INITIAL_DELAY_MS).toBe(8_000);
    expect(RESTART_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(MAX_RESTARTS).toBe(3);
    expect(ASK_FRESH_MS).toBe(30 * 60 * 1000);
    expect(IDLE_READY_MS).toBe(2 * 60 * 1000);
    expect(READY_EVERY_MS).toBe(10 * 60 * 1000);
    expect(STUCK_MS).toBe(20 * 60 * 1000);
    expect(STUCK_TELL_MS).toBe(15 * 60 * 1000);
    expect(LIMIT_MIN_PCT).toBe(10);
    expect(LIMIT_WARN_EVERY_MS).toBe(30 * 60 * 1000);
    expect(NUDGE_POLL_MS).toBe(2_500);
    expect(NUDGE_WAIT_MS).toBe(5_000);
    expect(CHAT_POLL_MS).toBe(3_000);
    expect(CHAT_NUDGE_EVERY_MS).toBe(20_000);
  });

  test("screenProgress ignores thinking/token/interrupt lines and spinners", () => {
    const a =
      "Compiling module...\n⠋ Thinking (1234 tokens, esc to interrupt)\nDone step 1";
    const b =
      "Compiling module...\n⠙ Thinking (9999 tokens, esc to interrupt)\nDone step 1";
    expect(screenProgress(a)).toBe(screenProgress(b));
    expect(screenProgress(`${a}\nDone step 2`)).not.toBe(screenProgress(a));
  });

  test("readyTasksFor filters todo tasks with satisfied deps and sorts by priority", () => {
    const plan: Plan = {
      title: "p",
      project: "p",
      labels: {
        epic: "P",
        feature: "SS",
        sprint: "SH",
        task: "T",
        item: "TG",
      },
      items: [
        {
          id: "P1",
          level: "epic",
          parent: null,
          title: "P",
          status: "doing",
          desc: "",
        },
        {
          id: "SS1",
          level: "feature",
          parent: "P1",
          title: "S",
          status: "doing",
          desc: "",
        },
        {
          id: "SH1",
          level: "sprint",
          parent: "SS1",
          title: "SH",
          status: "doing",
          desc: "",
        },
        {
          id: "T1",
          level: "task",
          parent: "SH1",
          title: "Done",
          status: "done",
          desc: "",
          ref: 1,
          after: [],
          priority: "normal",
        },
        {
          id: "T2",
          level: "task",
          parent: "SH1",
          title: "Blocked dep",
          status: "todo",
          desc: "",
          ref: 2,
          after: ["T3"],
          priority: "urgent",
        },
        {
          id: "T3",
          level: "task",
          parent: "SH1",
          title: "Normal",
          status: "todo",
          desc: "",
          ref: 3,
          after: ["T1"],
          priority: "normal",
        },
        {
          id: "T4",
          level: "task",
          parent: "SH1",
          title: "Urgent",
          status: "todo",
          desc: "",
          ref: 4,
          after: [],
          priority: "urgent",
        },
        {
          id: "T5",
          level: "task",
          parent: "SH1",
          title: "Backlog",
          status: "backlog",
          desc: "",
          ref: 5,
          after: [],
          priority: "urgent",
        },
      ],
    };
    expect(readyTasksFor(plan).map((x) => x.id)).toEqual(["T4", "T3"]);
  });

  test("buildHandoffText includes clipped tail and doing task", () => {
    const h = buildHandoffText("line 1\nline 2\n", {
      id: "T1",
      level: "task",
      parent: "SH1",
      title: "Fix bug",
      status: "doing",
      desc: "",
    });
    expect(h).toContain("line 1 | line 2");
    expect(h).toContain("In Progress task T1: Fix bug");
  });
});

describe("watcher supervisor rules (unit)", () => {
  test("idle agent with assigned task receives a nudge after IDLE_READY_MS (2 min) and does not spam", async () => {
    const home = joinPath(PLAT, base, "u-idle-ready");
    const repo = await makeSpacedock("alpha", home, [
      { id: "T1", title: "Build engine", status: "todo" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const term = makeTerminal({
      address: "t1",
      name: "cmd-t1",
      labels: {
        [LABEL_ROLE]: "commander",
        [LABEL_SPACEDOCK]: dockName,
        [LABEL_TASK]: "T1",
      },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([term], { t1: "ready" });
    const rt = createSupervisorRuntime(0);

    // First pass seeds known tasks and idle start time (t = 1000).
    await runSupervisorPass(core.client, rt, { fleetHome: home, now: 1_000 });
    expect(core.sent).toHaveLength(0);

    // Just before 2 min threshold: no nudge yet.
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 1_000 + IDLE_READY_MS - 1,
    });
    expect(core.sent).toHaveLength(0);

    // At 2 min threshold: nudged once.
    const actions = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 1_000 + IDLE_READY_MS,
    });
    expect(core.sent).toHaveLength(1);
    expect(core.sent[0]?.text).toContain("T1");
    expect(core.sent[0]?.text).toContain("Build engine");
    expect(actions.map((a) => a.kind)).toContain("ready_work");

    // Repeated passes with same signature do not spam.
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 1_000 + IDLE_READY_MS + READY_EVERY_MS + 10_000,
    });
    expect(core.sent).toHaveLength(1);

    // Ledger and supervisor state recorded the nudge for the screens to display.
    const recs = readLedger(ledgerPath(repo)).records;
    expect(recs.some((r) => r.kind === SUPERVISOR_NUDGE_KIND)).toBe(true);
    const snap = readSupervisorState(home);
    expect(snap.actions.some((a) => a.kind === "ready_work")).toBe(true);
  });

  test("newly assigned active task nudges idle agent immediately; backlog never nudges", async () => {
    const home = joinPath(PLAT, base, "u-new-task");
    const repo = await makeSpacedock("beta", home, [
      { id: "T1", title: "Queued work", status: "backlog" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const term = makeTerminal({
      address: "t1",
      labels: {
        [LABEL_ROLE]: "commander",
        [LABEL_SPACEDOCK]: dockName,
        [LABEL_TASK]: "T1",
      },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([term]);
    const rt = createSupervisorRuntime(0);

    // Backlog task: never nudges even after IDLE_READY_MS.
    await runSupervisorPass(core.client, rt, { fleetHome: home, now: 1_000 });
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 1_000 + IDLE_READY_MS + 60_000,
    });
    expect(core.sent).toHaveLength(0);

    // Move task to `todo`: nudged on the very next pass.
    await setItem(repo, "T1", { status: "todo" });
    const actions = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 1_000 + IDLE_READY_MS + 90_000,
    });
    expect(core.sent).toHaveLength(1);
    expect(core.sent[0]?.text).toContain("New task for you: T1");
    expect(actions[0]?.kind).toBe("new_task");
  });

  // Task P30.SS2.SH5.T1: on 28 Dec an agent whose question was answered got "New task for you" for its own Task.
  test("an agent that waited for an answer and went on is not told its own Task is new", async () => {
    const home = joinPath(PLAT, base, "u-went-on");
    const repo = await makeSpacedock("wenton", home, [
      { id: "T1", title: "Asked once", status: "doing" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const said = (state: string) =>
      appendEvent(repo, {
        kind: REPORT_KIND,
        actor: "cmd-T1",
        data: { state, line: state, key: "q" },
      });
    await appendEvent(repo, {
      kind: DISPATCH_EVENT,
      data: { task: "T1", class: "claude-code", kind: "build" },
    });
    await said("needs-decision");
    const core = scriptedCore([
      makeTerminal({
        address: "t1",
        labels: {
          [LABEL_ROLE]: "commander",
          [LABEL_SPACEDOCK]: dockName,
          [LABEL_TASK]: "T1",
        },
      }),
    ]);
    const rt = createSupervisorRuntime(0);
    await runSupervisorPass(core.client, rt, { fleetHome: home, now: 1_000 });
    await said("resolved");
    await said("working");
    await runSupervisorPass(core.client, rt, { fleetHome: home, now: 31_000 });
    expect(core.sent).toEqual([]);
  });

  // Task P30.SS2.SH5.T1: on 27 Dec a repair worker that paused was told "New task for you" and started the finished Task again.
  test("a worker sent to repair a finished Task is never told of the Task as new or ready work", async () => {
    const home = joinPath(PLAT, base, "u-repair");
    const repo = await makeSpacedock("repair", home, [
      { id: "T1", title: "Finished once", status: "doing" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const said = (state: string, more: Record<string, unknown> = {}) =>
      appendEvent(repo, {
        kind: REPORT_KIND,
        actor: "cmd-T1",
        data: { state, line: state, ...more },
      });
    const sent = () =>
      appendEvent(repo, {
        kind: DISPATCH_EVENT,
        data: { task: "T1", class: "claude-code", kind: "build" },
      });
    await sent();
    await said("done");
    await sent(); // for the repair
    await said("paused", { key: "merge" });
    const core = scriptedCore([
      makeTerminal({
        address: "t1",
        labels: {
          [LABEL_ROLE]: "commander",
          [LABEL_SPACEDOCK]: dockName,
          [LABEL_TASK]: "T1",
        },
      }),
    ]);
    const rt = createSupervisorRuntime(0);
    await runSupervisorPass(core.client, rt, { fleetHome: home, now: 1_000 });
    await said("working");
    for (const now of [31_000, 61_000 + IDLE_READY_MS + READY_EVERY_MS])
      await runSupervisorPass(core.client, rt, { fleetHome: home, now });
    expect(core.sent).toEqual([]);

    // Sent back, the whole Task is its agent's again.
    await appendEvent(repo, {
      kind: "task.rejected",
      data: { task: "T1", words: "not yet" },
    });
    await sent();
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 100_000 + 2 * (IDLE_READY_MS + READY_EVERY_MS),
    });
    expect(core.sent.map((s) => s.text).join()).toContain("T1");
  });

  test("dependency unblocked transitions waiting -> ready and nudges idle agent", async () => {
    const home = joinPath(PLAT, base, "u-unblock");
    const repo = await makeSpacedock("gamma", home, [
      { id: "T1", title: "Prereq", status: "doing" },
      { id: "T2", title: "Dependent", status: "todo", after: ["T1"] },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const term = makeTerminal({
      address: "t2",
      labels: {
        [LABEL_ROLE]: "commander",
        [LABEL_SPACEDOCK]: dockName,
        [LABEL_TASK]: "T2",
      },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([term]);
    const rt = createSupervisorRuntime(0);

    // First pass sees T2 waiting on T1.
    await runSupervisorPass(core.client, rt, { fleetHome: home, now: 1_000 });
    expect(core.sent).toHaveLength(0);

    // Finish T1 -> next pass nudges T2 as unblocked.
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, "T1", "accepted for the test");
    await setItem(repo, "T1", { status: "done" });
    const actions = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 31_000,
    });
    expect(actions.some((a) => a.kind === "unblocked" && a.task === "T2")).toBe(
      true,
    );
    expect(core.sent[0]?.text).toContain("T2 (Dependent) is unblocked");
  });

  test("quiet working agent is asked at 20 min (STUCK_MS) and escalated 15 min later (STUCK_TELL_MS)", async () => {
    const home = joinPath(PLAT, base, "u-stuck");
    await makeSpacedock("delta", home, [
      { id: "T1", title: "Long job", status: "doing" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const term = makeTerminal({
      address: "t1",
      labels: {
        [LABEL_ROLE]: "commander",
        [LABEL_SPACEDOCK]: dockName,
        [LABEL_TASK]: "T1",
      },
      status: { state: "working" } as never,
    });
    const screens = {
      t1: "Building project\n⠋ Thinking (100 tokens, esc to interrupt)",
    };
    const core = scriptedCore([term], screens);
    const rt = createSupervisorRuntime(0);
    const wakes = wakeQueuePaths(home);

    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: 0,
    });
    // Only the thinking/token line changes -> screenProgress is identical -> still quiet.
    screens.t1 = "Building project\n⠙ Thinking (500 tokens, esc to interrupt)";
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: STUCK_MS - 1_000,
    });
    expect(core.sent).toHaveLength(0);

    // At 20 min: asks the agent.
    const a1 = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: STUCK_MS,
    });
    expect(a1.some((a) => a.kind === "stuck_nudge")).toBe(true);
    expect(core.sent).toHaveLength(1);
    expect(core.sent[0]?.text).toContain("no visible progress");
    expect(listPending(wakes)).toHaveLength(0);

    // Before +15 min: no escalation yet.
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: STUCK_MS + STUCK_TELL_MS - 1_000,
    });
    expect(listPending(wakes)).toHaveLength(0);

    // At +15 min: escalates to wake queue.
    const a2 = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: STUCK_MS + STUCK_TELL_MS,
    });
    expect(a2.some((a) => a.kind === "stuck_escalate")).toBe(true);
    expect(listPending(wakes)).toHaveLength(1);
  });

  test("auto-restart enforces MAX_RESTARTS=3 in 15 min, respects manualStop, resetRestarts and provider limits", async () => {
    const home = joinPath(PLAT, base, "u-restart");
    const repo = await makeSpacedock("eps", home, [
      { id: "T1", title: "Recover me", status: "doing" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    await appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: {
          task: "T1",
          spacedock: dockName,
          class: "claude-code",
          kind: "build",
        },
      },
      { mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }) },
    );

    const launched: string[] = [];
    const resumeLaunch = async (_client: unknown, input: { task: string }) => {
      launched.push(input.task);
      return { how: "fresh" as const, reason: "its session is missing" };
    };
    const core = scriptedCore([]); // no live terminal!
    const rt = createSupervisorRuntime(0);
    const wakes = wakeQueuePaths(home);

    // Limits guard: < 10% left holds restart and warns once per 30 min.
    const held1 = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: 1_000,
      getProviderLeftPct: () => 5,
      resumeLaunch,
    });
    expect(held1.some((a) => a.kind === "limit_hold")).toBe(true);
    expect(launched).toHaveLength(0);
    const held2 = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: 1_000 + LIMIT_WARN_EVERY_MS - 1,
      getProviderLeftPct: () => 5,
      resumeLaunch,
    });
    expect(held2.some((a) => a.kind === "limit_hold")).toBe(false);

    // Limits ok: 3 restarts succeed within 15 min window.
    for (let i = 0; i < MAX_RESTARTS; i++) {
      const r = await runSupervisorPass(core.client, rt, {
        fleetHome: home,
        wakes,
        now: 100_000 + i * 60_000,
        getProviderLeftPct: () => 80,
        resumeLaunch,
      });
      expect(r.some((a) => a.kind === "restart")).toBe(true);
    }
    expect(launched).toHaveLength(3);

    // 4th attempt within 15 min gives up and queues a wake.
    const gave = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: 100_000 + 3 * 60_000,
      getProviderLeftPct: () => 80,
      resumeLaunch,
    });
    expect(gave.some((a) => a.kind === "gave_up")).toBe(true);
    expect(launched).toHaveLength(3);
    expect(listPending(wakes)).toHaveLength(1);
    expect(
      readLedger(ledgerPath(repo)).records.some(
        (r) => r.kind === SUPERVISOR_GAVE_UP_KIND,
      ),
    ).toBe(true);
    expect(
      readLedger(ledgerPath(repo)).records.some(
        (r) => r.kind === SUPERVISOR_RESTART_KIND,
      ),
    ).toBe(true);

    // Manual resetRestarts clears gaveUp and lets auto-restart run again.
    await resetRestarts(`${dockName}/T1`, home, 400_000);
    const afterReset = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: 400_001,
      getProviderLeftPct: () => 80,
      resumeLaunch,
    });
    expect(afterReset.some((a) => a.kind === "restart")).toBe(true);
    expect(launched).toHaveLength(4);

    // markManualStop suppresses auto-restart until resetRestarts.
    await markManualStop(`${dockName}/T1`, home, 450_000);
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      wakes,
      now: 460_000,
      getProviderLeftPct: () => 80,
      resumeLaunch,
    });
    expect(launched).toHaveLength(4);
  });

  // Task P16.SS1.SH1.T3: the restart resumes a Commander whose native session is ready, and
  // records supervisor.retried with how; one that is not ready is started fresh and says why, by the
  // same resumeTask (task P30.SS1.SH1.T31; its limits: test/resume-same-launch.test.ts).
  test("auto-restart resumes when the session is ready and records supervisor.retried with resume; otherwise fresh with the reason", async () => {
    const setup = async (
      name: string,
      started: { how: "resume" | "fresh"; reason: string | null },
    ) => {
      const home = joinPath(PLAT, base, `u-resume-${name}`);
      const repo = await makeSpacedock(`resume-${name}`, home, [
        { id: "T1", title: "Come back", status: "doing" },
      ]);
      const dockName = readSpacedockRegistry(home)[0]?.name as string;
      const mirrorDir = spacedockMirrorDir(repo, { fleetHome: home });
      await appendEvent(
        repo,
        {
          kind: DISPATCH_EVENT,
          data: {
            task: "T1",
            spacedock: dockName,
            class: "claude-code",
            kind: "build",
          },
        },
        { mirrorDir },
      );
      const resumed: string[] = [];
      const fresh: string[] = [];
      const actions = await runSupervisorPass(
        scriptedCore([]).client,
        createSupervisorRuntime(0),
        {
          fleetHome: home,
          wakes: wakeQueuePaths(home),
          now: 100_000,
          getProviderLeftPct: () => 80,
          resumeLaunch: async (_c, input) => {
            resumed.push(`${input.task} ${input.by}`);
            return started;
          },
          restartLaunch: async (_c, req) => {
            fresh.push(req.message);
          },
        },
      );
      const retried = readLedger(ledgerPath(repo)).records.filter(
        (r) => r.kind === "supervisor.retried",
      );
      return { actions, resumed, fresh, retried };
    };

    const ready = await setup("ready", { how: "resume", reason: null });
    expect(ready.resumed).toEqual(["T1 supervisor"]);
    expect(ready.fresh).toEqual([]);
    expect(ready.actions.find((a) => a.kind === "restart")?.detail).toContain(
      "resumed T1 into its own conversation",
    );
    expect(ready.retried).toHaveLength(1);
    expect(ready.retried[0]?.data).toMatchObject({ task: "T1", how: "resume" });

    const missing = await setup("missing", {
      how: "fresh",
      reason: "its native session is missing: no file",
    });
    expect(missing.resumed).toEqual(["T1 supervisor"]);
    expect(missing.fresh).toEqual([]);
    expect(missing.retried[0]?.data).toMatchObject({
      task: "T1",
      how: "fresh",
    });
    expect(String(missing.retried[0]?.data?.reason)).toContain(
      "its native session is missing",
    );
    expect(missing.actions.find((a) => a.kind === "restart")?.detail).toContain(
      "not resumed: its native session is missing",
    );
  });

  // Task P16.SS2.SH1.T1: an asleep Commander's terminal was closed on purpose; only a message wakes it.
  test("an asleep Commander is not auto-restarted; once woken (ship.wake) it is supervised again", async () => {
    const home = joinPath(PLAT, base, "u-asleep");
    const repo = await makeSpacedock("asleep", home, [
      { id: "T1", title: "Sleep", status: "doing" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const mirrorDir = spacedockMirrorDir(repo, { fleetHome: home });
    const add = (kind: string, data: Record<string, unknown>) =>
      appendEvent(repo, { kind, data }, { mirrorDir });
    await add(DISPATCH_EVENT, {
      task: "T1",
      spacedock: dockName,
      class: "claude-code",
      kind: "build",
    });
    await add("ship.sleep", { task: "T1", terminal: "t1", session: "s" });
    const fresh: string[] = [];
    const run = () =>
      runSupervisorPass(scriptedCore([]).client, createSupervisorRuntime(0), {
        fleetHome: home,
        wakes: wakeQueuePaths(home),
        now: 100_000,
        getProviderLeftPct: () => 80,
        resumeLaunch: async (_c, input) => {
          fresh.push(input.task);
          return { how: "fresh", reason: "its session is missing" };
        },
      });
    const asleep = await run();
    expect(asleep.some((a) => a.kind === "restart")).toBe(false);
    expect(fresh).toEqual([]);
    await add("ship.wake", { task: "T1", terminal: "t2" });
    const woken = await run();
    expect(woken.some((a) => a.kind === "restart")).toBe(true);
  });

  for (const state of ["blocked", "paused"]) {
    test(`a doing task whose last report is an open ${state} is not restarted until that key is resolved`, async () => {
      const home = joinPath(PLAT, base, `u-open-${state}`);
      const repo = await makeSpacedock(`open-${state}`, home, [
        { id: "T1", title: "Wait for the ROG", status: "doing" },
      ]);
      const dockName = readSpacedockRegistry(home)[0]?.name as string;
      const mirrorDir = spacedockMirrorDir(repo, { fleetHome: home });
      const report = (data: Record<string, string>) =>
        appendEvent(
          repo,
          { kind: REPORT_KIND, actor: "cmd-T1", data },
          { mirrorDir },
        );
      await appendEvent(
        repo,
        {
          kind: DISPATCH_EVENT,
          data: {
            task: "T1",
            spacedock: dockName,
            class: "claude-code",
            kind: "build",
          },
        },
        { mirrorDir },
      );

      const launched: string[] = [];
      const core = scriptedCore([]); // no live terminal
      const rt = createSupervisorRuntime(0);
      const pass = (now: number) =>
        runSupervisorPass(core.client, rt, {
          fleetHome: home,
          wakes: wakeQueuePaths(home),
          now,
          getProviderLeftPct: () => 80,
          resumeLaunch: async (_c, input) => {
            launched.push(input.task);
            return { how: "resume", reason: null };
          },
        });

      await report({ state, line: "the ROG is offline", key: "rog-offline" });
      expect((await pass(100_000)).some((a) => a.kind === "restart")).toBe(
        false,
      );
      expect(launched).toEqual([]);

      // Another question closing does not end this wait.
      await report({ state: "resolved", line: "other", key: "other" });
      expect((await pass(160_000)).some((a) => a.kind === "restart")).toBe(
        false,
      );
      expect(launched).toEqual([]);

      await report({
        state: "resolved",
        line: "ROG is back",
        key: "rog-offline",
      });
      expect((await pass(220_000)).some((a) => a.kind === "restart")).toBe(
        true,
      );
      expect(launched).toEqual(["T1"]);
    });
  }

  // Task P10.SS1.SH1.T235: P30.SS1.SH1.T2 was resumed four times after the First Mate closed it,
  // though it was accepted and only its landing had failed. An accepted Task, or one whose own
  // report is done (also before a later catch-up dispatch), is never auto-restarted.
  for (const why of ["accepted", "done before a catch-up dispatch"]) {
    test(`a doing task that is ${why} is never auto-restarted`, async () => {
      const home = joinPath(PLAT, base, `u-${why.replace(/\W+/g, "-")}`);
      const repo = await makeSpacedock(`closed-${why.length}`, home, [
        { id: "T1", title: "Landing failed on load", status: "doing" },
      ]);
      const dockName = readSpacedockRegistry(home)[0]?.name as string;
      const mirrorDir = spacedockMirrorDir(repo, { fleetHome: home });
      const dispatch = () =>
        appendEvent(
          repo,
          {
            kind: DISPATCH_EVENT,
            data: {
              task: "T1",
              spacedock: dockName,
              class: "claude-code",
              kind: "build",
            },
          },
          { mirrorDir },
        );
      await dispatch();
      if (why === "accepted")
        await acceptItem(repo, "T1", "accepted for the test");
      else {
        await appendEvent(
          repo,
          {
            kind: REPORT_KIND,
            actor: "cmd-T1",
            data: { state: "done", line: "built it" },
          },
          { mirrorDir },
        );
        await dispatch(); // a catch-up worker on the same Task, then closed
      }
      const launched: string[] = [];
      const actions = await runSupervisorPass(
        scriptedCore([]).client,
        createSupervisorRuntime(0),
        {
          fleetHome: home,
          wakes: wakeQueuePaths(home),
          now: 100_000,
          getProviderLeftPct: () => 80,
          resumeLaunch: async (_c, input) => {
            launched.push(input.task);
            return { how: "resume", reason: null };
          },
        },
      );
      expect(actions.some((a) => a.kind === "restart")).toBe(false);
      expect(launched).toEqual([]);
    });
  }

  test("unanswered fresh human message wakes a stopped roster agent with autorestart on", async () => {
    const home = joinPath(PLAT, base, "u-human-ask");
    const repo = await makeSpacedock("zeta", home, []);
    process.env.FLEET_HOME = home;
    joinAgent("lead-bot", { role: "lead", class: "claude-code" });
    runRosterCommand(
      "set",
      ["lead-bot", "--lead", "on", "--autorestart", "on"],
      {
        out: () => {},
        err: () => {},
      },
    );
    const m = await say(repo, ADMIRAL, "all", "Can someone check the build?", {
      mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }),
    });
    const msgTs = Date.parse(m.ts);

    const launched: Array<{ agent: string; message: string }> = [];
    const core = scriptedCore([]);
    const rt = createSupervisorRuntime(msgTs - 10_000);

    const actions = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: msgTs + 5_000,
      restartLaunch: async (_c, req) => {
        launched.push({ agent: req.agent, message: req.message });
      },
    });
    expect(
      actions.some((a) => a.kind === "restart" && a.agent === "lead-bot"),
    ).toBe(true);
    expect(launched).toHaveLength(1);
    expect(launched[0]?.message).toContain("team lead");

    // Same message does not wake twice.
    await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: msgTs + 60_000,
      restartLaunch: async (_c, req) => {
        launched.push({ agent: req.agent, message: req.message });
      },
    });
    expect(launched).toHaveLength(1);
  });

  // Task P10.SS1.SH1.T73: a roster agent's name is the same in every repo, so a bare tab id put
  // two repos' restarted agents in one tab.
  test("a woken roster agent's tab carries its repo", async () => {
    const home = joinPath(PLAT, base, "u-human-ask-tab");
    const repo = await makeSpacedock("zetatab", home, []);
    process.env.FLEET_HOME = home;
    joinAgent("lead-bot", { role: "lead", class: "claude-code" });
    runRosterCommand(
      "set",
      ["lead-bot", "--lead", "on", "--autorestart", "on"],
      { out: () => {}, err: () => {} },
    );
    const m = await say(repo, ADMIRAL, "all", "Can someone check the build?", {
      mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }),
    });
    const msgTs = Date.parse(m.ts);
    const seen: Array<{ spacedock: string; labels: Record<string, string> }> =
      [];
    await runSupervisorPass(
      scriptedCore([]).client,
      createSupervisorRuntime(msgTs - 10_000),
      {
        fleetHome: home,
        now: msgTs + 5_000,
        restartLaunch: async (_c, req) => {
          seen.push({ spacedock: req.spacedock, labels: req.labels });
        },
      },
    );
    expect(seen).toHaveLength(1);
    // Headless (task P10.SS1.SH1.T171): the tab id rides on fleet.tab, no window label.
    expect(seen[0]?.labels["fleet.tab"]).toBe(`${seen[0]?.spacedock}:lead-bot`);
    expect(seen[0]?.labels[LABEL_HERDR_TAB]).toBeUndefined();
  });

  test("expired task lease nudges idle owner or releases when owner will not restart", async () => {
    const home = joinPath(PLAT, base, "u-lease");
    const repo = await makeSpacedock("eta", home, [
      { id: "T1", title: "Leased live", status: "doing" },
      { id: "T2", title: "Leased dead", status: "doing" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    writeFileSync(
      leasesFilePath(repo),
      JSON.stringify({
        T1: { by: "alice", until: new Date(10_000).toISOString() },
        T2: { by: "bob", until: new Date(10_000).toISOString() },
      }),
    );
    const term = makeTerminal({
      address: "t1",
      labels: {
        [LABEL_SPACEDOCK]: dockName,
        [LABEL_TASK]: "T1",
        [LABEL_AGENT]: "alice",
      },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([term]);
    const rt = createSupervisorRuntime(0);

    const actions = await runSupervisorPass(core.client, rt, {
      fleetHome: home,
      now: 20_000,
    });
    expect(
      actions.some((a) => a.kind === "lease_nudge" && a.task === "T1"),
    ).toBe(true);
    expect(
      actions.some((a) => a.kind === "lease_released" && a.task === "T2"),
    ).toBe(true);
    const remaining = JSON.parse(readFileSync(leasesFilePath(repo), "utf8"));
    expect(remaining.T2).toBeUndefined();
    expect(remaining.T1).toBeDefined();
  });

  test("owner task-change nudges debounce for NUDGE_WAIT_MS (5 s), flush and nudge idle owner", async () => {
    const home = joinPath(PLAT, base, "u-owner-nudge");
    const repo = await makeSpacedock("theta", home, [
      { id: "T1", title: "Update me", status: "todo" },
    ]);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    const term = makeTerminal({
      address: "t1",
      labels: {
        [LABEL_SPACEDOCK]: dockName,
        [LABEL_AGENT]: "alice",
        [LABEL_TASK]: "T1",
      },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([term]);
    const rt = createSupervisorRuntime(0);

    await queueOwnerNudge(repo, {
      task: "T1",
      agent: "alice",
      text: "priority raised to urgent",
      ts: 10_000,
    });

    // Before 5 s: not flushed yet.
    expect(
      await flushOwnerNudges(core.client, rt, {
        fleetHome: home,
        now: 10_000 + NUDGE_WAIT_MS - 1,
      }),
    ).toHaveLength(0);
    expect(core.sent).toHaveLength(0);

    // At 5 s: flushed and nudged.
    const flushed = await flushOwnerNudges(core.client, rt, {
      fleetHome: home,
      now: 10_000 + NUDGE_WAIT_MS,
    });
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.kind).toBe("owner_nudge");
    expect(core.sent[0]?.text).toContain("priority raised to urgent");
  });

  test("chat/mailbox nudges follow calm protocol with 20 s throttle and respect paused spacedocks", async () => {
    const home = joinPath(PLAT, base, "u-chat");
    const repo = await makeSpacedock("iota", home, []);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    process.env.FLEET_HOME = home;
    joinAgent("alice", { role: "lead" });
    joinAgent("bob", { role: "coder" });
    runRosterCommand("set", ["alice", "--lead", "on"], {
      out: () => {},
      err: () => {},
    });

    const tAlice = makeTerminal({
      address: "ta",
      labels: { [LABEL_SPACEDOCK]: dockName, [LABEL_AGENT]: "alice" },
      status: { state: "idle" } as never,
    });
    const tBob = makeTerminal({
      address: "tb",
      labels: { [LABEL_SPACEDOCK]: dockName, [LABEL_AGENT]: "bob" },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([tAlice, tBob]);
    const rt = createSupervisorRuntime(0);

    // Historical message before seed is ignored.
    const mirror = { mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }) };
    await say(repo, ADMIRAL, "alice", "old message", mirror);
    expect(
      await scanChatNudges(core.client, rt, { fleetHome: home, now: 1_000 }),
    ).toHaveLength(0);

    // A proof window's lines on a real project wake nobody (task P30.SS1.SH1.T21).
    await say(repo, "proof", "alice", "a test line", mirror);
    await say(repo, "proof", "all", "Hey @bob, a test line", mirror);
    expect(
      await scanChatNudges(core.client, rt, { fleetHome: home, now: 2_000 }),
    ).toHaveLength(0);

    // Team message with @bob wakes only bob (not lead alice).
    await say(repo, ADMIRAL, "all", "Hey @bob check this", mirror);
    const a1 = await scanChatNudges(core.client, rt, {
      fleetHome: home,
      now: 5_000,
    });
    expect(a1.map((x) => x.agent)).toEqual(["bob"]);
    expect(core.sent[0]?.text).toContain("@mentioned");

    // Another message to bob within 20 s is throttled.
    await say(repo, ADMIRAL, "bob", "second ping", mirror);
    const a2 = await scanChatNudges(core.client, rt, {
      fleetHome: home,
      now: 5_000 + CHAT_NUDGE_EVERY_MS - 1,
    });
    expect(a2).toHaveLength(0);

    // A message to the First Mate reaches its terminal, though it lives in its own space and is not supervised.
    const tMate = makeTerminal({
      address: "tm",
      name: "first-mate",
      labels: {
        "fleet.role": "first-mate",
        "herdr.space": "fleet-hq",
        "herdr.tab": "first-mate",
      },
      status: { state: "done" } as never,
    });
    const mateCore = scriptedCore([tAlice, tBob, tMate]);
    await say(repo, ADMIRAL, "first-mate", "are you there?", mirror);
    const am = await scanChatNudges(mateCore.client, rt, {
      fleetHome: home,
      now: 5_000 + 1,
    });
    expect(am.map((x) => x.agent)).toEqual(["first-mate"]);
    expect(mateCore.sent[0]?.terminal).toBe("tm");

    // Team message without @mentions wakes lead alice, with its words and how to answer; bob's throttled
    // "second ping" is delivered now that the throttle is over, not dropped.
    await say(repo, ADMIRAL, "all", "Status update please", mirror);
    const a3 = await scanChatNudges(core.client, rt, {
      fleetHome: home,
      now: 5_000 + CHAT_NUDGE_EVERY_MS,
    });
    expect(a3.map((x) => x.agent).sort()).toEqual(["alice", "bob"]);
    const toAlice = core.sent.find((m) => m.terminal === "ta")?.text ?? "";
    expect(toAlice).toContain("You answer for the team");
    expect(toAlice).toContain('"Status update please"');
    expect(toAlice).toContain("fleetctl say admiral");
    expect(toAlice).toContain("--from alice");

    // Paused spacedock skips nudges completely.
    const reg = readSpacedockRegistry(home);
    if (reg[0]) reg[0].status = "paused";
    writeSpacedockRegistry(home, reg);
    await say(repo, ADMIRAL, "bob", "while paused", mirror);
    const a4 = await scanChatNudges(core.client, rt, {
      fleetHome: home,
      now: 5_000 + CHAT_NUDGE_EVERY_MS * 3,
    });
    expect(a4).toHaveLength(0);
  });

  test("a First Mate line the chat already typed into its terminal (say --delivered terminal) is kept, never nudged (P10.SS1.SH1.T132)", async () => {
    const home = joinPath(PLAT, base, "u-chat-t132");
    const repo = await makeSpacedock("kappa", home, []);
    process.env.FLEET_HOME = home;
    const tMate = makeTerminal({
      address: "tm",
      name: "first-mate",
      labels: {
        "fleet.role": "first-mate",
        "herdr.space": "fleet-hq",
        "herdr.tab": "first-mate",
      },
      status: { state: "idle" } as never,
    });
    const core = scriptedCore([tMate]);
    const rt = createSupervisorRuntime(0);
    const mirror = { mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }) };
    await say(repo, ADMIRAL, "first-mate", "seed", mirror);
    expect(
      await scanChatNudges(core.client, rt, { fleetHome: home, now: 1_000 }),
    ).toHaveLength(0);
    // Typed into its terminal by the chat, and its answer read back: no nudge for either.
    await say(repo, "ty", "first-mate", "why are my messages gone?", {
      ...mirror,
      delivered: "terminal",
    });
    await say(repo, "first-mate", ADMIRAL, "Looking now.", {
      ...mirror,
      delivered: "terminal",
    });
    expect(
      await scanChatNudges(core.client, rt, { fleetHome: home, now: 2_000 }),
    ).toHaveLength(0);
    expect(core.sent).toHaveLength(0);
    // A line written in the ledger only still reaches it.
    await say(repo, ADMIRAL, "first-mate", "are you there?", mirror);
    const a = await scanChatNudges(core.client, rt, {
      fleetHome: home,
      now: 3_000,
    });
    expect(a.map((x) => x.agent)).toEqual(["first-mate"]);
  });

  test("a team message with no roster lead goes to the First Mate: typed when idle or busy, a wake only when the type fails (P8.SS1.SH1.T34, T38)", async () => {
    const home = joinPath(PLAT, base, "u-chat-fm");
    const repo = await makeSpacedock("kappa", home, []);
    const dockName = readSpacedockRegistry(home)[0]?.name as string;
    process.env.FLEET_HOME = home;
    expect(teamAnswerer(null)).toBe("first-mate");
    const mate = (state: string) =>
      makeTerminal({
        address: "tm",
        name: "first-mate",
        labels: {
          "fleet.role": "first-mate",
          "herdr.space": "fleet-hq",
          "herdr.tab": "first-mate",
        },
        status: { state } as never,
      });
    const rt = createSupervisorRuntime(0);
    const mirror = { mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }) };
    const idle = scriptedCore([mate("idle")]);
    const busy = scriptedCore([mate("working")]);
    const none = scriptedCore([]);
    expect(
      await scanChatNudges(idle.client, rt, { fleetHome: home, now: 1_000 }),
    ).toHaveLength(0); // seeds

    // Idle: the words and the command that answers in the chat are typed into its terminal.
    await say(repo, "ty", "all", "Is the chat working now?", mirror);
    const a = await scanChatNudges(idle.client, rt, {
      fleetHome: home,
      now: 2_000,
    });
    expect(a.map((x) => [x.spacedock, x.agent])).toEqual([
      [dockName, "first-mate"],
    ]);
    expect(idle.sent[0]?.terminal).toBe("tm");
    expect(idle.sent[0]?.text).toContain('"Is the chat working now?"');
    expect(idle.sent[0]?.text).toContain(
      `fleetctl say admiral "<your answer>" --from first-mate --root "${repo}"`,
    );
    expect(hasPendingChatMessages(rt, home)).toBe(false);

    // Busy (it nearly always is): typed at once, unguarded, since a Claude Code terminal takes input mid-turn
    // (P8.SS1.SH1.T38: the wake queue alone waited for a turn's end); nothing goes on the wake queue.
    await say(repo, "ty", "all", "Still there?", mirror);
    const b = await scanChatNudges(busy.client, rt, {
      fleetHome: home,
      now: 60_000,
    });
    expect(b.map((x) => x.agent)).toEqual(["first-mate"]);
    expect(b[0]?.detail).toContain("typed to first-mate");
    expect(busy.sent).toHaveLength(1);
    expect(busy.sent[0]?.terminal).toBe("tm");
    expect(busy.sent[0]?.if).toBeUndefined();
    expect(busy.sent[0]?.text).toContain('"Still there?"');
    expect(busy.sent[0]?.text).toContain("--from first-mate");
    expect(listPending(wakeQueuePaths(home))).toHaveLength(0);
    expect(hasPendingChatMessages(rt, home)).toBe(false);

    // Busy and the type fails: the wake queue is the fallback.
    const failing = {
      // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
      call: (async (method: string, params: any) => {
        if (method === "terminal.send") throw new Error("send refused");
        return (busy.client.call as (m: string, p: unknown) => unknown)(
          method,
          params,
        );
      }) as never,
    };
    await say(repo, "ty", "all", "Hello?", mirror);
    const f = await scanChatNudges(failing, rt, {
      fleetHome: home,
      now: 95_000,
    });
    expect(f.map((x) => x.agent)).toEqual(["first-mate"]);
    expect(f[0]?.detail).toContain("queued a wake");
    const wakes = listPending(wakeQueuePaths(home));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.state).toBe("message");
    expect(wakes[0]?.line).toContain('"Hello?"');
    expect(wakes[0]?.line).toContain("--from first-mate");
    expect(hasPendingChatMessages(rt, home)).toBe(false);

    // Not running at all: kept until it is back, however long that takes (task P30.SS1.SH1.T96; it was dropped before).
    await say(repo, "ty", "all", "anyone?", mirror);
    await scanChatNudges(none.client, rt, { fleetHome: home, now: 130_000 });
    expect(hasPendingChatMessages(rt, home)).toBe(true);
    await scanChatNudges(none.client, rt, {
      fleetHome: home,
      now: 130_000 + ASK_FRESH_MS + 1,
    });
    expect(hasPendingChatMessages(rt, home)).toBe(true);
  });

  // Task P30.SS2.SH5.T11: what was seen and what is still to be told survive the watcher.
  describe("a chat message waiting to be told", () => {
    async function waiting(name: string) {
      const home = joinPath(PLAT, base, name);
      const repo = await makeSpacedock(name, home, []);
      const dock = readSpacedockRegistry(home)[0]?.name as string;
      const core = scriptedCore([
        makeTerminal({
          address: "tb",
          labels: { [LABEL_SPACEDOCK]: dock, [LABEL_AGENT]: "bob" },
          status: { state: "idle" } as never,
        }),
      ]);
      const mirror = {
        mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }),
      };
      const logged: string[] = [];
      let rt = createSupervisorRuntime(0);
      const scan = (now: number) =>
        scanChatNudges(core.client, rt, {
          fleetHome: home,
          now,
          log: (l) => logged.push(l),
        });
      const boot = () => {
        rt = createSupervisorRuntime(0);
      };
      const tell = (text: string) => say(repo, ADMIRAL, "bob", text, mirror);
      const due = () => hasPendingChatMessages(rt, home);
      const file = joinPath(PLAT, home, "watcher", "chat-nudges.json");
      await scan(1_000); // the first look: what is there already is history
      /** One message told at 2 s, a second held back by the time limit. */
      const heldBack = async () => {
        await tell("first");
        expect(await scan(2_000)).toHaveLength(1);
        const second = await tell("second");
        expect(await scan(3_000)).toHaveLength(0);
        return second;
      };
      const after = 2_000 + CHAT_NUDGE_EVERY_MS;
      return {
        home,
        repo,
        core,
        scan,
        boot,
        tell,
        due,
        file,
        logged,
        heldBack,
        after,
        mirror,
      };
    }

    test("held back by the time limit, it is told once by the watcher started again, and never again", async () => {
      const s = await waiting("c-held");
      await s.heldBack();
      s.boot();
      expect(s.due()).toBe(true);
      // The limit still holds across the restart.
      expect(await s.scan(4_000)).toHaveLength(0);
      expect(await s.scan(s.after)).toHaveLength(1);
      expect(s.core.sent).toHaveLength(2);
      s.boot();
      expect(s.due()).toBe(false);
      expect(await s.scan(s.after + CHAT_NUDGE_EVERY_MS)).toHaveLength(0);
      expect(s.core.sent).toHaveLength(2);
    });

    test("said while no watcher ran, it is told by the next one", async () => {
      const s = await waiting("c-down");
      s.boot();
      await s.tell("are you there?");
      expect(s.due()).toBe(true);
      expect(await s.scan(2_000)).toHaveLength(1);
    });

    test("after a watcher was away for 2 hours, the lines that wait and those said meanwhile are told once", async () => {
      const s = await waiting("c-away");
      await s.heldBack();
      s.boot();
      await s.tell("said while away");
      const back = 3_000 + 2 * 60 * 60_000;
      expect(await s.scan(back)).toHaveLength(1);
      expect(s.core.sent).toHaveLength(2);
      s.boot();
      expect(await s.scan(back + CHAT_NUDGE_EVERY_MS)).toHaveLength(0);
      expect(s.core.sent).toHaveLength(2);
    });

    test("a line dropped after 30 minutes of a running watcher is logged with its agent", async () => {
      const s = await waiting("c-dropped");
      await s.heldBack();
      expect(await s.scan(3_000 + ASK_FRESH_MS + 1)).toHaveLength(0);
      expect(s.core.sent).toHaveLength(1);
      expect(s.logged).toHaveLength(1);
      expect(s.logged[0]).toContain("bob");
      // bob has no Task to raise it on: the First Mate is told, once (task P30.SS2.SH5.T1).
      s.boot();
      await s.scan(3_000 + 2 * ASK_FRESH_MS);
      const told = listPending(wakeQueuePaths(s.home));
      expect(told).toHaveLength(1);
      expect(told[0]?.line).toContain("a chat line for bob waited");
    });

    test("a message the agent has read in the meantime is not told", async () => {
      const s = await waiting("c-read");
      const second = await s.heldBack();
      await acknowledge(s.repo, "bob", [second.id]);
      s.boot();
      expect(await s.scan(s.after)).toHaveLength(0);
      expect(s.core.sent).toHaveLength(1);
      expect(s.due()).toBe(false);
    });

    test("a read direct message leaves the team message that waits with it to be told", async () => {
      const s = await waiting("c-read-team");
      joinAgent("bob", { role: "coder" });
      const second = await s.heldBack();
      await say(s.repo, ADMIRAL, "all", "@bob the team words", s.mirror);
      expect(await s.scan(4_000)).toHaveLength(0);
      await acknowledge(s.repo, "bob", [second.id]);
      s.boot();
      expect(await s.scan(s.after)).toHaveLength(1);
      expect(s.core.sent[1]?.text).toContain('"@bob the team words"');
      expect(s.core.sent[1]?.text).not.toContain("mailbox inbox");
    });

    test("a kept file that is broken or of another shape is read as empty, with a line in the log", async () => {
      const s = await waiting("c-broken");
      for (const text of ["{ not json", "null", "[]"]) {
        writeFileSync(s.file, text);
        s.boot();
        s.logged.length = 0;
        expect(await s.scan(2_000)).toEqual([]);
        expect(s.logged.join("\n")).toContain("chat-nudges.json");
      }
      writeFileSync(
        s.file,
        '{"version":1,"seen":{"x":"y"},"nudgedAt":[1],"pending":{"a":null,"b":{"agent":3}}}',
      );
      s.boot();
      expect(await s.scan(3_000)).toEqual([]);
      // A missing one is the ordinary first start: nothing to say.
      rmSync(s.file);
      s.boot();
      s.logged.length = 0;
      expect(await s.scan(4_000)).toEqual([]);
      expect(s.logged).toEqual([]);
    });
  });

  test("fleetctl watch supervisor|manual-stop|reset-restarts CLI works", async () => {
    const home = joinPath(PLAT, base, "u-cli");
    mkdirSync(home, { recursive: true });
    process.env.FLEET_HOME = home;
    const run = async (args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main(
        args,
        (l) => out.push(l),
        (l) => err.push(l),
      );
      return { code, out, err };
    };
    const empty = await run(["watch", "supervisor", "--json"]);
    expect(empty.code).toBe(0);
    expect(JSON.parse(empty.out.join("\n"))).toEqual({
      updated: "",
      status: {},
      actions: [],
    });
    const ms = await run(["watch", "manual-stop", "dock/alice"]);
    expect(ms.code).toBe(0);
    expect(ms.out[0]).toContain("dock/alice");
    const rr = await run(["watch", "reset-restarts", "dock/alice"]);
    expect(rr.code).toBe(0);
    expect(rr.out[0]).toContain("dock/alice");
  });
});

// Task P30.SS2.SH5.T3 (cause G of the fix plan): each supervisor acts on its own machine's agents only, and
// what it gave up on and already said is on disk, so a restarted watcher does not forget it.
const commander = (
  dock: string,
  address: string,
  task: string,
  state = "idle",
): Terminal =>
  makeTerminal({
    address,
    labels: {
      [LABEL_ROLE]: "commander",
      [LABEL_SPACEDOCK]: dock,
      [LABEL_TASK]: task,
    },
    status: { state } as never,
  });

describe("each supervisor looks after its own machine", () => {
  const dockOf = (home: string) =>
    readSpacedockRegistry(home)[0]?.name as string;
  const dispatched = (repo: string, home: string, task: string, more = {}) =>
    appendEvent(
      repo,
      {
        kind: DISPATCH_EVENT,
        data: { task, class: "claude-code", kind: "build", ...more },
      },
      { mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }) },
    );

  test("an idle agent of another machine gets no continue-working message; one here does", async () => {
    const home = joinPath(PLAT, base, "m-idle");
    const repo = await makeSpacedock("m-idle", home, [
      { id: "T1", title: "Runs on the Mac", status: "doing" },
      { id: "T2", title: "Runs here", status: "doing" },
    ]);
    const dock = dockOf(home);
    const core = scriptedCore([
      commander(dock, "mac/t1", "T1"),
      commander(dock, "t2", "T2"),
    ]);
    const rt = createSupervisorRuntime(0);
    for (const now of [1_000, 1_000 + IDLE_READY_MS, 30 * 60_000])
      await runSupervisorPass(core.client, rt, { fleetHome: home, now });
    expect(core.sent.map((s) => s.terminal)).toEqual(["t2"]);
    expect(
      readLedger(ledgerPath(repo)).records.filter(
        (r) => r.kind === SUPERVISOR_NUDGE_KIND,
      ),
    ).toHaveLength(1);
  });

  test("a quiet working agent, an unblocked Task and an expired claim of another machine are left to it", async () => {
    const home = joinPath(PLAT, base, "m-quiet");
    const repo = await makeSpacedock("m-quiet", home, [
      { id: "T1", title: "First", status: "doing" },
      { id: "T2", title: "Waits", status: "todo", after: ["T1"] },
      { id: "T3", title: "Long", status: "doing" },
      { id: "T4", title: "Claimed", status: "doing" },
    ]);
    const dock = dockOf(home);
    const lease = { T4: { by: "T4", until: new Date(5_000).toISOString() } };
    writeFileSync(leasesFilePath(repo), JSON.stringify(lease));
    const wakes = wakeQueuePaths(home);
    const core = scriptedCore([
      commander(dock, "mac/t2", "T2"),
      commander(dock, "mac/t3", "T3", "working"),
      commander(dock, "mac/t4", "T4"),
    ]);
    const rt = createSupervisorRuntime(0);
    const pass = (now: number) =>
      runSupervisorPass(core.client, rt, { fleetHome: home, wakes, now });
    await pass(1_000);
    await acceptItem(repo, "T1", "accepted for the test");
    await setItem(repo, "T1", { status: "done" });
    for (const now of [
      31_000,
      31_000 + STUCK_MS,
      31_000 + STUCK_MS + STUCK_TELL_MS,
    ])
      expect(await pass(now)).toEqual([]);
    expect(core.sent).toEqual([]);
    expect(listPending(wakes)).toEqual([]);
    expect(JSON.parse(readFileSync(leasesFilePath(repo), "utf8"))).toEqual(
      lease,
    );
  });

  test("a Task the plan has on another machine is not started here while that machine is out of reach", async () => {
    const home = joinPath(PLAT, base, "m-away");
    const repo = await makeSpacedock("m-away", home, [
      { id: "T1", title: "Moved on", status: "doing" },
      { id: "T2", title: "Teleported here", status: "doing" },
      { id: "T3", title: "Here", status: "doing" },
    ]);
    await dispatched(repo, home, "T1");
    await dispatched(repo, home, "T2", { teleported_from: "far-box" });
    await dispatched(repo, home, "T3");
    await setItem(repo, "T1", { machine: "far-box" });
    // A teleport leaves the plan's machine as it was.
    await setItem(repo, "T2", { machine: "far-box" });
    await setItem(repo, "T3", { machine: thisSector({ fleetHome: home }) });
    const launched: string[] = [];
    await runSupervisorPass(
      scriptedCore([]).client,
      createSupervisorRuntime(0),
      {
        fleetHome: home,
        now: 1_000,
        resumeLaunch: async (_c, input) => {
          launched.push(input.task);
          return { how: "fresh", reason: null };
        },
      },
    );
    expect(launched).toEqual(["T2", "T3"]);
  });

  test("a finished terminal of the same Task on another machine is not removed at a restart", async () => {
    const home = joinPath(PLAT, base, "m-finished");
    const repo = await makeSpacedock("m-finished", home, [
      { id: "T1", title: "Again", status: "doing" },
    ]);
    await dispatched(repo, home, "T1");
    const dock = dockOf(home);
    const core = scriptedCore([
      { ...commander(dock, "mac/t1", "T1"), state: "finished" },
      { ...commander(dock, "t9", "T1"), state: "finished" },
    ]);
    await runSupervisorPass(core.client, createSupervisorRuntime(0), {
      fleetHome: home,
      now: 1_000,
      resumeLaunch: async () => ({ how: "fresh", reason: null }),
    });
    expect(core.removed).toEqual(["t9"]);
  });
});

describe("a restarted watcher remembers", () => {
  const LATER = 24 * 60 * 60_000;

  /** A Task whose agent keeps stopping; `boot()` is the watcher started again. */
  async function stopping(name: string) {
    const home = joinPath(PLAT, base, name);
    const repo = await makeSpacedock(name, home, [
      { id: "T1", title: "Keeps stopping", status: "doing" },
    ]);
    const dispatch = () =>
      appendEvent(repo, {
        kind: DISPATCH_EVENT,
        data: { task: "T1", class: "claude-code", kind: "build" },
      });
    await dispatch();
    const key = `${readSpacedockRegistry(home)[0]?.name}/T1`;
    const wakes = wakeQueuePaths(home);
    const launched: number[] = [];
    let rt = createSupervisorRuntime(0);
    const pass = (now: number, left = 80) =>
      runSupervisorPass(scriptedCore([]).client, rt, {
        fleetHome: home,
        wakes,
        now,
        getProviderLeftPct: () => left,
        resumeLaunch: async () => {
          launched.push(now);
          return { how: "fresh", reason: null };
        },
      });
    const boot = () => {
      rt = createSupervisorRuntime(0);
    };
    const giveUp = async () => {
      for (const now of [1_000, 31_000, 61_000, 91_000]) await pass(now);
      expect(launched).toHaveLength(MAX_RESTARTS);
      expect(listPending(wakes)).toHaveLength(1);
    };
    const file = joinPath(PLAT, home, "watcher", "supervisor-memory.json");
    return { home, key, wakes, launched, pass, boot, giveUp, dispatch, file };
  }

  test("an agent it gave up on is not started again, and that is not told twice", async () => {
    const s = await stopping("r-gave-up");
    await s.giveUp();
    s.boot();
    expect(await s.pass(LATER)).toEqual([]);
    expect(s.launched).toHaveLength(MAX_RESTARTS);
    expect(listPending(s.wakes)).toHaveLength(1);
    const state = readSupervisorState(s.home);
    expect(Object.values(state.status)[0]?.T1?.gaveUp).toBe(true);
    // What the screens show of what it did is still there too.
    expect(state.actions.some((a) => a.kind === "gave_up")).toBe(true);
  });

  test("restarts before the watcher's own restart count in the same 15 minutes", async () => {
    const s = await stopping("r-count");
    for (const now of [1_000, 31_000, 61_000, 91_000, 121_000]) {
      s.boot();
      await s.pass(now);
    }
    expect(s.launched).toEqual([1_000, 31_000, 61_000]);
    expect(listPending(s.wakes)).toHaveLength(1);
  });

  test("a manual start or a new dispatch ends the giving up; an older manual start does not", async () => {
    const s = await stopping("r-reset");
    await resetRestarts(s.key, s.home, 500);
    await s.giveUp();
    s.boot();
    await s.pass(LATER);
    expect(s.launched).toHaveLength(3);
    await resetRestarts(s.key, s.home, LATER + 1);
    s.boot();
    await s.pass(LATER + 2);
    expect(s.launched).toHaveLength(4);
    for (const i of [1, 2, 3]) await s.pass(LATER + 2 + i * 1_000);
    expect(s.launched).toHaveLength(6);
    await s.dispatch();
    s.boot();
    await s.pass(2 * LATER);
    expect(s.launched).toHaveLength(7);
  });

  test("a low limit is warned about once per 30 min across a restart", async () => {
    const s = await stopping("r-limit");
    expect((await s.pass(1_000, 5)).map((a) => a.kind)).toEqual(["limit_hold"]);
    s.boot();
    expect(await s.pass(31_000, 5)).toEqual([]);
  });

  test("a kept file that is missing, broken or of another shape stops nothing", async () => {
    const s = await stopping("r-broken");
    await s.giveUp();
    for (const text of [
      "{ not json",
      "null",
      "[]",
      '{"version":99,"gaveUp":[1],"restarts":{"a":"b","c":[null,"x"]},"readyNudged":{"a":null},"activity":3,"stuck":{"a":{"asked":"yes"}}}',
    ]) {
      writeFileSync(s.file, text);
      s.boot();
      await s.pass(LATER);
      // The state file the screens read says it gave up, so that is not lost either.
      expect(s.launched).toHaveLength(MAX_RESTARTS);
    }
    // From before this build there is no kept file at all.
    rmSync(s.file);
    s.boot();
    await s.pass(LATER + 1);
    expect(s.launched).toHaveLength(MAX_RESTARTS);
    // With both unusable it starts from nothing.
    rmSync(s.file);
    writeFileSync(
      joinPath(PLAT, s.home, "watcher", "supervisor-state.json"),
      '{"status":{"x":null,"y":{"z":null}},"actions":[null,1]}',
    );
    s.boot();
    await s.pass(LATER + 2);
    expect(s.launched).toHaveLength(MAX_RESTARTS + 1);
  });

  test("an idle or stuck agent is not told the same again, nor the First Mate about it", async () => {
    const home = joinPath(PLAT, base, "r-said");
    await makeSpacedock("r-said", home, [
      { id: "T1", title: "Idle", status: "doing" },
      { id: "T2", title: "Quiet", status: "doing" },
    ]);
    const dock = readSpacedockRegistry(home)[0]?.name as string;
    const secret = "SCREEN-TEXT-9311";
    const core = scriptedCore(
      [commander(dock, "t1", "T1"), commander(dock, "t2", "T2", "working")],
      { t2: `Running ${secret}` },
    );
    const wakes = wakeQueuePaths(home);
    const asked = 2_000 + STUCK_MS;
    // Each time a new watcher, with the two passes an idle agent's nudge takes.
    for (const at of [
      1_000,
      60_000,
      asked,
      asked + 60_000,
      asked + STUCK_TELL_MS,
      asked + STUCK_TELL_MS + 60_000,
    ]) {
      const rt = createSupervisorRuntime(0);
      for (const now of [at, at + 1])
        await runSupervisorPass(core.client, rt, {
          fleetHome: home,
          wakes,
          now,
          thresholds: { idleReadyMs: 0 },
        });
    }
    expect(core.sent.map((s) => s.terminal)).toEqual(["t1", "t2"]);
    expect(listPending(wakes)).toHaveLength(1);
    // What an agent's screen says is not kept.
    expect(
      readFileSync(
        joinPath(PLAT, home, "watcher", "supervisor-memory.json"),
        "utf8",
      ),
    ).not.toContain(secret);
  });

  test("an agent that takes a dead one's place is told about its work again", async () => {
    const home = joinPath(PLAT, base, "r-next");
    await makeSpacedock("r-next", home, [
      { id: "T1", title: "Idle", status: "doing" },
    ]);
    const dock = readSpacedockRegistry(home)[0]?.name as string;
    const sent: string[] = [];
    for (const address of ["t1", "t1", "t5"]) {
      const core = scriptedCore([commander(dock, address, "T1")]);
      const rt = createSupervisorRuntime(0);
      for (const now of [1_000, 1_001])
        await runSupervisorPass(core.client, rt, {
          fleetHome: home,
          now,
          thresholds: { idleReadyMs: 0 },
        });
      sent.push(...core.sent.map((s) => s.terminal));
    }
    expect(sent).toEqual(["t1", "t5"]);
  });
});

describe("screens have no supervisor or nudge timers", () => {
  const modDir = joinPath(PLAT, import.meta.dir, "..", "mods", "fleet-view");

  test("mods/fleet-view/supervisor.js runs no timers, sends no nudges, and starts no agents", () => {
    const text = readFileSync(joinPath(PLAT, modDir, "supervisor.js"), "utf8");
    expect(text).not.toContain("startSupervisor");
    expect(text).not.toContain("cx.timer");
    expect(text).not.toContain("repeat(");
    expect(text).not.toContain("startAgent(");
    expect(text).not.toContain('hc(["send"');
    expect(text).not.toContain("nudges.json");
    expect(text).toContain("loadSupervisorState");
    expect(text).toContain("markManualStop");
    expect(text).toContain("resetRestarts");
  });

  test("mods/fleet-view/views.js does not start a screen supervisor", () => {
    const text = readFileSync(joinPath(PLAT, modDir, "views.js"), "utf8");
    expect(text).not.toContain("startSupervisor");
    expect(text).not.toContain("./supervisor.js");
  });

  test("mods/fleet-view/chat.js does not nudge agents on its reload timer", () => {
    const text = readFileSync(joinPath(PLAT, modDir, "chat.js"), "utf8");
    expect(text).not.toContain('hc(["send"');
    expect(text).not.toContain("this.nudge(");
    expect(text).not.toContain("NUDGE_EVERY");
    expect(text).not.toContain("__fvNudged");
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "acceptance: watcher nudges idle agent with assigned task with Herdr window closed (skipped without hc)",
  () => {
    let core: PrivateCore;
    let stop: AbortController | undefined;
    const FAKE = joinPath(
      PLAT,
      import.meta.dir,
      "fixtures",
      "fake-harness.mjs",
    );
    const fakeClass: ShipClass = {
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
    afterAll(() => {
      // A test bun kills for timeout keeps its watcher running in this process;
      // the hook runs either way, so a late test leaves no watcher behind.
      stop?.abort();
      core?.stop();
    });

    test("with the Herdr window closed, an idle agent with an assigned task receives a nudge", async () => {
      const liveHome = joinPath(PLAT, base, "home-live-nudge");
      mkdirSync(liveHome, { recursive: true });
      const repo = await makeSpacedock("live-dock", liveHome, [
        { id: "T1", title: "Ship the feature", status: "todo" },
      ]);
      const dockName = readSpacedockRegistry(liveHome)[0]?.name as string;

      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();

      // Launch an idle agent with assigned task T1 in the private core (no Herdr window open).
      const agent = await launchAgent(client, fakeClass, {
        name: "cmd-t1-idle",
        labels: {
          [LABEL_ROLE]: "commander",
          [LABEL_SPACEDOCK]: dockName,
          [LABEL_TASK]: "T1",
          [LABEL_HERDR_SPACE]: dockName,
          [LABEL_HERDR_TAB]: "T1",
        },
        readyTimeoutMs: 40_000,
      });

      const turnOf = async (): Promise<number> =>
        (await client.call("terminal.get", { terminal: agent.address })).turn ??
        0;
      expect(await turnOf()).toBe(0);

      stop = new AbortController();
      const watching = runWatcher({
        fleetHome: liveHome,
        pollMs: 100,
        connect: { env: core.env },
        supervisorMs: 250,
        supervisorInitialDelayMs: 50,
        nudgePollMs: 250,
        chatPollMs: 250,
        supervisor: { idleReadyMs: 400 },
        signal: stop.signal,
      });

      try {
        // Wait for the watcher to nudge the idle agent with no Herdr window open. The
        // 120 s is a hang guard, not a product limit: the rule is "nudge an agent that has
        // been idle past its threshold with assigned work", not "within N seconds".
        const deadline = Date.now() + 120_000;
        while ((await turnOf()) < 1 && Date.now() < deadline) await sleep(100);
        expect(await turnOf()).toBe(1);

        // Wait a little longer to ensure it does not spam duplicate nudges.
        await sleep(1_200);
        expect(await turnOf()).toBe(1);

        // Verify the ledger and supervisor state recorded the nudge for the screens to display.
        const ledger = readLedger(ledgerPath(repo)).records;
        expect(
          ledger.some(
            (r) =>
              r.kind === SUPERVISOR_NUDGE_KIND && r.data?.kind === "ready_work",
          ),
        ).toBe(true);
        const snap = readSupervisorState(liveHome);
        expect(
          snap.actions.some(
            (a) =>
              a.spacedock === dockName &&
              a.task === "T1" &&
              a.kind === "ready_work",
          ),
        ).toBe(true);
      } finally {
        stop.abort();
        await watching;
        session.close();
      }
    }, 300_000);

    // Task P30.SS2.SH5.T11, its try-it steps: a real core, a real watcher stopped before the agent is told.
    test("a chat message waiting when the watcher stops is in the agent's terminal once after it is back", async () => {
      const home = joinPath(PLAT, base, "home-live-chat");
      mkdirSync(home, { recursive: true });
      const repo = await makeSpacedock("chat-dock", home, []);
      const dock = readSpacedockRegistry(home)[0]?.name as string;
      const mirror = {
        mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }),
      };
      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const agent = await launchAgent(client, fakeClass, {
        name: "cmd-bob-chat",
        labels: { [LABEL_SPACEDOCK]: dock, [LABEL_AGENT]: "bob" },
        readyTimeoutMs: 40_000,
      });
      const turns = async (): Promise<number> =>
        (await client.call("terminal.get", { terminal: agent.address })).turn ??
        0;
      const said: string[] = [];
      const until = async (done: () => Promise<boolean> | boolean) => {
        const deadline = Date.now() + 60_000;
        while (!(await done()) && Date.now() < deadline) await sleep(100);
      };
      /** A watcher over the made-up home while `use` runs. */
      const watch = async (use: () => Promise<void>) => {
        const stopIt = new AbortController();
        stop = stopIt;
        const watching = runWatcher({
          fleetHome: home,
          pollMs: 100,
          connect: { env: core.env },
          supervisorMs: null,
          chatPollMs: 250,
          supervisor: { chatNudgeEveryMs: 10_000 },
          log: (l) => {
            if (l.startsWith("supervisor [chat_nudge]")) said.push(l);
          },
          signal: stopIt.signal,
        });
        try {
          await use();
        } finally {
          stopIt.abort();
          await watching;
        }
      };
      try {
        await watch(async () => {
          await sleep(1_000);
          await say(repo, ADMIRAL, "bob", "first", mirror);
          await until(async () => (await turns()) === 1 && said.length === 1);
          // Held back by the time limit, and the watcher stops before it is told.
          await say(repo, ADMIRAL, "bob", "second", mirror);
          await sleep(1_000);
        });
        expect(said).toHaveLength(1);
        expect(await turns()).toBe(1);

        await watch(async () => {
          await until(async () => (await turns()) === 2 && said.length === 2);
          await sleep(1_500);
        });
        expect(said).toHaveLength(2);
        expect(await turns()).toBe(2);

        await watch(() => sleep(12_000));
        expect(said).toHaveLength(2);
        expect(await turns()).toBe(2);
      } finally {
        session.close();
      }
    }, 300_000);

    // Task P30.SS2.SH5.T3, its try-it steps with two real cores: "mac" is reached from this one as a machine.
    test.skipIf(process.platform === "win32")(
      "an idle agent on another machine's core is left alone, and a restarted watcher starts and tells nothing again",
      async () => {
        const mac = startPrivateCore(hc as string);
        const home = joinPath(PLAT, base, "home-two-machines");
        mkdirSync(home, { recursive: true });
        const repo = await makeSpacedock("two-dock", home, [
          { id: "T11", title: "Runs on the mac", status: "doing" },
          { id: "T12", title: "Runs here", status: "doing" },
          { id: "T13", title: "Keeps stopping", status: "doing" },
        ]);
        const dock = readSpacedockRegistry(home)[0]?.name as string;
        await appendEvent(repo, {
          kind: DISPATCH_EVENT,
          data: { task: "T13", class: "claude-code", kind: "build" },
        });
        const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
        const via = joinPath(PLAT, base, "via-mac");
        writeFileSync(
          via,
          [
            "#!/bin/sh",
            "unset HC_SOCKET HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE",
            `export HC_SESSION=${quote(mac.session)} XDG_STATE_HOME=${quote(mac.stateRoot)} FLEET_HOME=${quote(home)}`,
            'exec sh -c "$1"',
            "",
          ].join("\n"),
          { mode: 0o755 },
        );
        const wakes = wakeQueuePaths(home);
        const launched: string[] = [];
        const said: string[] = [];
        /** A watcher over the made-up home, until `done` holds or the time is up; then `rest` ms more. */
        const watch = async (done: () => Promise<boolean>, rest: number) => {
          const stopIt = new AbortController();
          stop = stopIt;
          const watching = runWatcher({
            fleetHome: home,
            pollMs: 100,
            connect: { env: core.env },
            supervisorMs: 250,
            supervisorInitialDelayMs: 50,
            supervisor: { idleReadyMs: 400 },
            supervisorDeps: {
              resumeLaunch: async (_c, input) => {
                launched.push(input.task);
                return { how: "fresh", reason: null };
              },
            },
            log: (l) => {
              if (l.startsWith("supervisor [")) said.push(l);
            },
            signal: stopIt.signal,
          });
          try {
            const deadline = Date.now() + 60_000;
            while (!(await done()) && Date.now() < deadline) await sleep(100);
            await sleep(rest);
          } finally {
            stopIt.abort();
            await watching;
          }
        };
        const start = async (at: PrivateCore, task: string) => {
          const session = await at.connect(60_000);
          const client = createHcClient(session);
          await client.hello();
          const agent = await launchAgent(client, fakeClass, {
            name: `cmd-${task.toLowerCase()}-two`,
            labels: {
              [LABEL_ROLE]: "commander",
              [LABEL_SPACEDOCK]: dock,
              [LABEL_TASK]: task,
            },
            readyTimeoutMs: 40_000,
          });
          return {
            client,
            turn: async (): Promise<number> =>
              (await client.call("terminal.get", { terminal: agent.address }))
                .turn ?? 0,
            close: () => session.close(),
          };
        };
        const open: Array<{ close: () => void }> = [];
        try {
          const there = await start(mac, "T11");
          open.push(there);
          const here = await start(core, "T12");
          open.push(here);
          const add = spawnSync(
            hc as string,
            [
              "machine",
              "add",
              "--via",
              via,
              "--name",
              "mac",
              "--session",
              mac.session,
            ],
            { env: core.env as NodeJS.ProcessEnv, encoding: "utf8" },
          );
          expect({ code: add.status, err: add.stderr }).toMatchObject({
            code: 0,
          });
          // The watcher sees the mac's agent, idle, by its address.
          let seen: Terminal | undefined;
          for (let i = 0; i < 200 && seen?.status?.state !== "idle"; i++) {
            await sleep(100);
            seen = (await here.client.call("terminal.list", {})).terminals.find(
              (x) => x.labels?.[LABEL_TASK] === "T11",
            );
          }
          expect(seen?.address).toStartWith("mac/");
          expect(seen?.status?.state).toBe("idle");

          const gaveUp = () => said.some((l) => l.includes("[gave_up]"));
          await watch(async () => gaveUp() && (await here.turn()) === 1, 2_000);
          expect(gaveUp()).toBe(true);
          expect(await here.turn()).toBe(1);
          expect(await there.turn()).toBe(0);
          expect(launched).toEqual(["T13", "T13", "T13"]);
          const told = listPending(wakes).map((w) => w.id);
          expect(told).toHaveLength(1);

          // The watcher again, for many passes.
          said.length = 0;
          await watch(async () => true, 4_000);
          expect(said).toEqual([]);
          expect(launched).toHaveLength(3);
          expect(listPending(wakes).map((w) => w.id)).toEqual(told);
          expect(await here.turn()).toBe(1);
          expect(await there.turn()).toBe(0);
          expect(readSupervisorState(home).status[dock]?.T13?.gaveUp).toBe(
            true,
          );
        } finally {
          for (const o of open) o.close();
          mac.stop();
        }
      },
      300_000,
    );
  },
);
