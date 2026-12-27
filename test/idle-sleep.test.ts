// Task P16.SS2.SH1.T1: the watcher closes a Commander's terminal after `sleep_after_minutes` idle with nothing queued
// and a ready native session, appending ship.sleep; an inbox message resumes it first (ship.wake) and is then typed.
// `fleetctl agent ls` and `fleetctl recover` show it asleep; a session that is not ready is never put to sleep.
// The core is a stand-in, the program a fake that records the arguments launchAgent would start.
// The same command on macOS and Windows: bun test test/idle-sleep.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { buildArgv, type LaunchOptions } from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { registerSpacedock, thisSector } from "../src/fleet-home.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import {
  asleepOf,
  SLEEP_EVENT,
  type SleepSpacedock,
  sleepAfterMs,
  sleepPass,
  WAKE_EVENT,
  wakeTask,
} from "../src/idle-sleep.ts";
import {
  inboxPass,
  inboxView,
  newInboxTracker,
  sendInbox,
} from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { type ResumeDeps, resumeTask } from "../src/resume.ts";
import { screenShowsBackgroundWork } from "../src/prompt-idle.ts";
import { runTeardownCommand } from "../src/teardown-cli.ts";
import { takeTestLock, taskTestRun } from "../src/test-lock.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-sleep-")));
const savedHome = process.env.FLEET_HOME;
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const ID = "11111111-2222-3333-4444-555555555555";
const LEDGER = { home: base, mirrorDir: null };
const SPACEDOCK = "dock";
const MIN = 60_000;
const NOW = 10_000_000;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repo with one task dispatched (claude-code on haiku) into its isolated copy. */
async function dispatchedRepo(): Promise<{ repo: string; berth: string }> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: TASK, parent: "S1", title: "T" });
  const { berth } = getBerth(repo, TASK, { ship: "S1" });
  await appendEvent(
    repo,
    {
      kind: DISPATCH_EVENT,
      data: {
        task: TASK,
        ship: "S1",
        spacedock: SPACEDOCK,
        class: "claude-code",
        kind: "build",
        terminal: "t1",
        name: "cmd-t1",
        berth: berth.path,
        space: SPACEDOCK,
        tab: "dock-T1",
        model: "haiku",
      },
    },
    LEDGER,
  );
  await report({ state: "working", line: "midway" }, { cwd: berth.path });
  return { repo, berth: berth.path };
}

/** Records the native session; `turn` false leaves its transcript with no assistant turn (empty). */
async function withSession(
  repo: string,
  berth: string,
  turn = true,
): Promise<void> {
  await appendEvent(
    repo,
    {
      kind: "ship.session",
      data: {
        task: TASK,
        class: "claude-code",
        session: ID,
        berth,
        sector: thisSector(),
        model: "haiku",
      },
    },
    LEDGER,
  );
  const dir = join(
    base,
    ".claude",
    "projects",
    berth.replace(/[^A-Za-z0-9]/g, "-"),
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${ID}.jsonl`),
    turn
      ? `${JSON.stringify({ type: "user" })}\n${JSON.stringify({ type: "assistant" })}\n`
      : `${JSON.stringify({ type: "user" })}\n`,
  );
}

/** A stand-in core holding the Commander's live terminal in `state`, its word unchanged since `since`. */
function core(berth: string, state: string, since: number) {
  let terminals: Terminal[] = [
    {
      address: "t1",
      argv: ["claude"],
      cols: 200,
      created_ms: 0,
      cwd: berth,
      name: "cmd-t1",
      labels: {
        "fleet.task": TASK,
        "fleet.spacedock": SPACEDOCK,
        "fleet.role": "commander",
        "fleet.class": "claude-code",
      },
      rows: 120,
      screen: "exact",
      state: "live",
      status: { state },
      status_ms: since,
    } as Terminal,
  ];
  const killed: string[] = [];
  // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
  const call = async (method: string, params: any): Promise<unknown> => {
    switch (method) {
      case "hello":
        return { generation: 1, core: {}, features: [], methods: [] };
      case "terminal.list":
        return {
          terminals: terminals.filter(
            (t) =>
              (params?.all === true || t.state === "live") &&
              Object.entries(params?.labels ?? {}).every(
                ([k, v]) => t.labels[k] === v,
              ),
          ),
          hidden_finished: 0,
          machines: [],
        };
      case "terminal.get":
        return terminals.find((x) => x.address === params.terminal);
      case "terminal.kill": {
        killed.push(params.terminal);
        const t = terminals.find((x) => x.address === params.terminal);
        if (t !== undefined) t.state = "finished";
        return t;
      }
      case "terminal.rm":
        terminals = terminals.filter((x) => x.address !== params.terminal);
        return { removed: params.terminal };
      default:
        return {};
    }
  };
  const session = { request: call, close: () => {} } as unknown as HcSession;
  return {
    client: { call } as never,
    session,
    add: (t: Terminal) => terminals.push(t),
    live: () => terminals.filter((t) => t.state === "live"),
    killed,
  };
}

/** The fake program: records the argument list launchAgent would start; the new terminal is idle. */
function fakeLaunch(c: ReturnType<typeof core>) {
  const runs: { argv: string[]; opts: LaunchOptions }[] = [];
  const launch: ResumeDeps["launch"] = async (_client, cls, opts) => {
    const argv = buildArgv(cls, opts);
    runs.push({ argv, opts });
    const address = `t${runs.length + 1}`;
    const t = {
      address,
      argv,
      cols: 200,
      created_ms: 0,
      cwd: opts.cwd ?? "",
      name: opts.name ?? null,
      labels: opts.labels ?? {},
      rows: 120,
      screen: "exact",
      state: "live",
      status: { state: "idle" },
      status_ms: NOW,
    } as unknown as Terminal;
    c.add(t);
    return { address, class: cls.name, terminal: t, answered: [] };
  };
  return { runs, launch };
}

const ledgerOf = (repo: string) => readLedger(ledgerPath(repo)).records;
const dockOf = (repo: string): SleepSpacedock => ({
  root: repo,
  name: SPACEDOCK,
  records: ledgerOf(repo),
});
/** What the agent left running: none, unless a test says otherwise (`null`: its programs cannot be read). */
type Jobs = Array<{ pid: number; started: string; name?: string }> | null;
const pass = (
  c: ReturnType<typeof core>,
  repo: string,
  afterMs = 30 * MIN,
  jobs: Jobs = [],
  log: string[] = [],
) =>
  sleepPass(c.client, [dockOf(repo)], {
    afterMs,
    now: () => NOW,
    home: base,
    ledger: LEDGER,
    jobs: async () => jobs ?? undefined,
    log: (line) => log.push(line),
  });

describe("idle sleep", () => {
  test("an idle Commander is put to sleep after the setting: its terminal is closed and ship.sleep recorded", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const c = core(berth, "idle", NOW - 31 * MIN);
    const slept = await pass(c, repo);
    expect(slept).toHaveLength(1);
    expect(slept[0]).toMatchObject({ task: TASK, address: "t1", session: ID });
    // the program was ended (its memory given back) and its terminal removed
    expect(c.killed).toEqual(["t1"]);
    expect(c.live()).toEqual([]);
    const rec = ledgerOf(repo).find((r) => r.kind === SLEEP_EVENT);
    expect(rec?.data).toMatchObject({
      task: TASK,
      terminal: "t1",
      name: "cmd-t1",
      class: "claude-code",
      session: ID,
    });
    expect(asleepOf(ledgerOf(repo), TASK)).toMatchObject({
      task: TASK,
      session: ID,
    });
    // the Berth is kept
    expect(spawnSync("git", ["-C", berth, "status"]).status).toBe(0);
  });

  test("a Commander idle for less than the setting, or working, is left alone", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const short = core(berth, "idle", NOW - 29 * MIN);
    expect(await pass(short, repo)).toEqual([]);
    expect(short.killed).toEqual([]);
    const working = core(berth, "working", NOW - 90 * MIN);
    expect(await pass(working, repo)).toEqual([]);
    expect(working.killed).toEqual([]);
    // a short setting applies as given (the Mac proof uses one)
    const quick = core(berth, "idle", NOW - 2 * MIN);
    expect(await pass(quick, repo, MIN)).toHaveLength(1);
  });

  test("an idle Commander that left a dev server or a job running is not put to sleep (ticket W5)", async () => {
    // Closing it would end the job with it: everything an agent started ends with its terminal.
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const busy = core(berth, "idle", NOW - 90 * MIN);
    const log: string[] = [];
    const server = [{ pid: 4242, started: "x", name: "bun" }];
    expect(await pass(busy, repo, 30 * MIN, server, log)).toEqual([]);
    expect(busy.killed).toEqual([]);
    expect(log.join("\n")).toContain(
      "not put to sleep, t1 still runs bun (4242)",
    );
    // Neither is one whose programs cannot be read: what it left is then not known.
    const unread = core(berth, "idle", NOW - 90 * MIN);
    expect(await pass(unread, repo, 30 * MIN, null, log)).toEqual([]);
    expect(unread.killed).toEqual([]);
    expect(log.at(-1)).toContain("could not be read");
    expect(ledgerOf(repo).some((r) => r.kind === SLEEP_EVENT)).toBe(false);
    // With nothing left running it sleeps as before.
    expect(await pass(busy, repo)).toHaveLength(1);
  });

  // Task P30.SS1.SH1.T71. Seen on the Mac on 25 Dec: seven agents waited for the machine's test lock
  // with nothing on their screens, were closed as idle after 30 minutes, and lost their place.
  test("a Commander whose test run waits in the machine's queue, or is going, is not idle", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const lock = join(base, `suite${Date.now()}.lock`);
    const sleepWith = (c: ReturnType<typeof core>) =>
      sleepPass(c.client, [dockOf(repo)], {
        afterMs: 30 * MIN,
        now: () => NOW,
        home: base,
        ledger: LEDGER,
        // It left no program running (ticket W5); the default would read the real machine.
        jobs: async () => [],
        testRun: (root, task) =>
          taskTestRun(lock, root, task, { alive: () => true }),
      });
    // Another suite holds the one run place; this Task's run waits behind it, from its berth.
    const other = await takeTestLock({
      path: lock,
      pid: 501,
      cwd: "/another/suite",
      most: 1,
      alive: () => true,
      env: {},
    });
    const mine = takeTestLock({
      path: lock,
      pid: 502,
      cwd: berth,
      most: 1,
      alive: () => true,
      pollMs: 5,
      env: {},
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(taskTestRun(lock, repo, TASK, { alive: () => true })).toBe(
      "its test run waits in the machine's queue, place 1 of 1",
    );
    const waiting = core(berth, "idle", NOW - 90 * MIN);
    expect(await sleepWith(waiting)).toEqual([]);
    expect(waiting.killed).toEqual([]);
    // Its turn comes: the run goes, and the agent is still left alone.
    other();
    const release = await mine;
    expect(taskTestRun(lock, repo, TASK, { alive: () => true })).toBe(
      "its test run is going",
    );
    const running = core(berth, "idle", NOW - 90 * MIN);
    expect(await sleepWith(running)).toEqual([]);
    expect(running.killed).toEqual([]);
    // Another Task's run, or the same Task's in another repository, does not keep this one awake.
    expect(
      taskTestRun(lock, repo, "T2", { alive: () => true }),
    ).toBeUndefined();
    expect(
      taskTestRun(lock, join(base, "elsewhere"), TASK, { alive: () => true }),
    ).toBeUndefined();
    // The run ended: now it is idle, and sleeps.
    release();
    expect(
      taskTestRun(lock, repo, TASK, { alive: () => true }),
    ).toBeUndefined();
    const done = core(berth, "idle", NOW - 90 * MIN);
    expect(await sleepWith(done)).toHaveLength(1);
  });

  test("a Commander with a run left in the background is not idle; one whose screen cannot be read is left awake", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const lines: string[] = [];
    const sleepWith = (
      c: ReturnType<typeof core>,
      readScreen: (address: string) => Promise<string>,
    ) =>
      sleepPass(c.client, [dockOf(repo)], {
        afterMs: 30 * MIN,
        now: () => NOW,
        home: base,
        ledger: LEDGER,
        // It left no program running (ticket W5); the default would read the real machine.
        jobs: async () => [],
        testRun: () => undefined,
        readScreen,
        log: (l) => lines.push(l),
      });
    const shell = core(berth, "idle", NOW - 90 * MIN);
    expect(
      await sleepWith(
        shell,
        async () =>
          "● Started the check in the background.\n\n❯ \n  ⏵⏵ auto mode on · 1 shell\n",
      ),
    ).toEqual([]);
    expect(shell.killed).toEqual([]);
    expect(lines.at(-1)).toContain("it has work running in the background");
    const unread = core(berth, "idle", NOW - 90 * MIN);
    expect(
      await sleepWith(unread, async () => {
        throw new Error("no such terminal");
      }),
    ).toEqual([]);
    expect(unread.killed).toEqual([]);
    expect(lines.at(-1)).toContain("its screen could not be read");
    expect(screenShowsBackgroundWork("2 shells still running\n❯ \n")).toBe(
      true,
    );
    expect(screenShowsBackgroundWork("● Done.\n\n❯ \n")).toBe(false);
    const plain = core(berth, "idle", NOW - 90 * MIN);
    expect(
      await sleepWith(plain, async () => "● Done.\n\n❯ \n  ⏵⏵ auto mode on\n"),
    ).toHaveLength(1);
  });

  test("a Commander whose session is not ready is never put to sleep", async () => {
    // empty: the transcript holds no turn
    const empty = await dispatchedRepo();
    await withSession(empty.repo, empty.berth, false);
    const c1 = core(empty.berth, "idle", NOW - 600 * MIN);
    expect(await pass(c1, empty.repo)).toEqual([]);
    expect(c1.killed).toEqual([]);
    // unavailable: no session was ever recorded
    const none = await dispatchedRepo();
    const c2 = core(none.berth, "idle", NOW - 600 * MIN);
    expect(await pass(c2, none.repo)).toEqual([]);
    expect(c2.killed).toEqual([]);
    expect(ledgerOf(empty.repo).some((r) => r.kind === SLEEP_EVENT)).toBe(
      false,
    );
    expect(ledgerOf(none.repo).some((r) => r.kind === SLEEP_EVENT)).toBe(false);
  });

  test("a Commander with a message still queued is not put to sleep", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    await sendInbox(repo, TASK, "one more thing");
    const c = core(berth, "idle", NOW - 60 * MIN);
    expect(await pass(c, repo)).toEqual([]);
    expect(c.killed).toEqual([]);
  });

  test("a message to an asleep Commander resumes it into its own conversation, then the message is typed", async () => {
    const { repo, berth } = await dispatchedRepo();
    await withSession(repo, berth);
    const c = core(berth, "idle", NOW - 31 * MIN);
    expect(await pass(c, repo)).toHaveLength(1);

    const sent = await sendInbox(repo, TASK, "rebase on main and rerun");
    const f = fakeLaunch(c);
    const w = await wakeTask(c.client, repo, TASK, [sent.num], {
      ledger: LEDGER,
      resume: (cl, input) =>
        resumeTask(cl, input, { home: base, ledger: LEDGER, launch: f.launch }),
    });
    expect(w).toMatchObject({ task: TASK, how: "resume", address: "t2" });
    expect(f.runs).toHaveLength(1);
    const run = f.runs[0] as (typeof f.runs)[number];
    expect(run.argv.slice(0, 3)).toEqual(["claude", "--resume", ID]);
    expect(run.opts.message).toContain("You were asleep");
    expect(run.opts.message).toContain("0001");
    // nothing was typed by the wake itself
    expect(inboxView(repo, TASK)[0]?.state).toBe("accepted");
    const wake = ledgerOf(repo).find((r) => r.kind === WAKE_EVENT);
    expect(wake?.data).toMatchObject({
      task: TASK,
      how: "resume",
      terminal: "t2",
      messages: [sent.num],
      session: ID,
    });
    expect(asleepOf(ledgerOf(repo), TASK)).toBeNull();

    // the inbox pass then types the message into the woken, idle Commander
    const typed: string[] = [];
    const woken = c.live()[0] as Terminal;
    const r = await inboxPass(
      repo,
      TASK,
      woken,
      async (_a, text) => {
        typed.push(text);
      },
      newInboxTracker(),
    );
    expect(r.delivered).toEqual([sent.num]);
    expect(typed[0]).toContain("rebase on main and rerun");
    expect(inboxView(repo, TASK)[0]?.state).toBe("delivered");
  });

  test("agent ls and recover show an asleep Commander as asleep", async () => {
    const { repo, berth } = await dispatchedRepo();
    registerSpacedock({ fleetHome, spacedock: { name: "sleepy", path: repo } });
    await withSession(repo, berth);
    const c = core(berth, "idle", NOW - 31 * MIN);
    expect(await pass(c, repo)).toHaveLength(1);

    const out: string[] = [];
    const err: string[] = [];
    expect(
      await runAgentCommand(["ls"], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        connect: async () => c.session,
      }),
    ).toBe(0);
    expect(err).toEqual([]);
    const row = out.find((l) => l.includes("cmd-t1"));
    expect(row).toBeDefined();
    expect(row).toMatch(/\basleep\b/);

    const json: string[] = [];
    await runAgentCommand(["ls", "--json"], {
      out: (l) => json.push(l),
      err: () => {},
      connect: async () => c.session,
    });
    const rows = JSON.parse(json.join("\n")) as {
      task?: string;
      state: string;
    }[];
    expect(rows.find((x) => x.task === TASK)?.state).toBe("asleep");

    const asleep: string[] = [];
    expect(
      await runAgentCommand(["asleep"], {
        out: (l) => asleep.push(l),
        err: () => {},
      }),
    ).toBe(0);
    expect(asleep.some((l) => l.includes(TASK) && l.includes("asleep"))).toBe(
      true,
    );

    const rec: string[] = [];
    await runTeardownCommand("recover", ["--repo", repo], {
      out: (l) => rec.push(l),
      err: () => {},
      home: base,
      connect: async () => c.session,
    });
    expect(rec.join("\n")).toContain("asleep");
  });

  test("sleep_after_minutes sets the idle time; 0 turns sleep off; unset is 30 minutes", () => {
    const home = join(base, "settings-home");
    mkdirSync(home, { recursive: true });
    expect(sleepAfterMs(home)).toBe(30 * MIN);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ sleep_after_minutes: 5 }),
    );
    expect(sleepAfterMs(home)).toBe(5 * MIN);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ sleep_after_minutes: 0 }),
    );
    expect(sleepAfterMs(home)).toBeNull();
  });
});
