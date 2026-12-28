// Task P10.SS1.SH1.T239: an agent still stuck after the First Mate was woken has its work saved, its
// stuck command ended and is restarted once; stuck again, it becomes one item on the Decisions page.
// The live tests run a real watcher and stand-in agents with real commands in a private core and a
// throwaway fleet home (skipped without `hc`, and on Windows, where the stand-in's `sh` is missing).
// The same command everywhere: bun test --timeout 120000 test/stuck.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
// @ts-expect-error a page module without types
import { waitsOnMe } from "../mods/fleet-view/decisionspec.js";
import { launchAgent, type ShipClass } from "../src/adapters.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import {
  commanderLabels,
  DISPATCH_EVENT,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "../src/dispatch.ts";
import {
  readSpacedockRegistry,
  spacedockMirrorDir,
} from "../src/fleet-home.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { answerHold, openHolds, passUp } from "../src/hold.ts";
import { LAND_QUEUE_FILE, landDir } from "../src/land.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import {
  addItem,
  type Plan,
  type PlanItem,
  readPlan,
  updatePlan,
} from "../src/plan-store.ts";
import { processAlive, processTreeEnd } from "../src/proc.ts";
import { questionPass } from "../src/question-wakes.ts";
import { REPORT_KIND } from "../src/report.ts";
import { readShipsLog } from "../src/ships-log.ts";
import {
  commandText,
  endStuck,
  isSecretFile,
  type LookInput,
  lookAtStuck,
  type Proc,
  type StuckLook,
  savedWords,
  saveWork,
  screenProgress,
  stuckLimits,
} from "../src/stuck.ts";
import {
  createSupervisorRuntime,
  readSupervisorState,
  runSupervisorPass,
  STUCK_END_MS,
  STUCK_MS,
  STUCK_TELL_MS,
  SUPERVISOR_STUCK_KIND,
  type SupervisorPassOptions,
} from "../src/supervisor.ts";
import { takeTestLock } from "../src/test-lock.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, startPrivateCore } from "./private-core.ts";
import { noteProcess, stillRuns } from "./same-process.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-stuck-")));
const savedHome = process.env.FLEET_HOME;
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) if (c.pid !== undefined) processTreeEnd(c.pid);
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});
const posix = process.platform !== "win32";
const T = "P1.SS1.SH1.T1";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A project with one Task in progress, dispatched to an isolated copy, in a throwaway fleet home. */
async function setup(dispatch: Record<string, unknown> = {}) {
  n++;
  const home = join(base, `home${n}`);
  const repo = join(base, `dock${n}`);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "stuck@example.invalid");
  git(repo, "config", "user.name", "stuck");
  // As Git for Windows is set up: files are checked out with CRLF there.
  git(repo, "config", "core.autocrlf", "true");
  writeFileSync(join(repo, "README.md"), "ok\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  process.env.FLEET_HOME = home;
  commission(repo, { fleetHome: home });
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    }),
  );
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
  await addItem(repo, {
    level: "feature",
    id: "P1.SS1",
    parent: "P1",
    title: "Station",
  });
  await addItem(repo, {
    level: "sprint",
    id: "P1.SS1.SH1",
    parent: "P1.SS1",
    title: "Ship",
  });
  await addItem(repo, {
    level: "task",
    id: T,
    parent: "P1.SS1.SH1",
    title: "Build the thing",
    status: "doing",
  });
  const berth = getBerth(repo, T).berth.path;
  const dock = readSpacedockRegistry(home)[0]?.name as string;
  const mirror = { mirrorDir: spacedockMirrorDir(repo, { fleetHome: home }) };
  await appendEvent(
    repo,
    {
      kind: DISPATCH_EVENT,
      data: {
        task: T,
        spacedock: dock,
        class: "claude-code",
        kind: "build",
        berth,
        ...dispatch,
      },
    },
    mirror,
  );
  return { home, repo, berth, dock, mirror };
}

const stages = (repo: string): string[] =>
  readLedger(ledgerPath(repo))
    .records.filter((r) => r.kind === SUPERVISOR_STUCK_KIND)
    .map((r) => String(r.data?.stage));
const holds = (repo: string): PlanItem[] =>
  (readPlan(repo)?.items ?? []).filter((i) => i.hold !== undefined);

/** A process tree `sh -> sleep`, as an agent program's command is, and an agent that owns it. */
function agentWith(script: string, cwd = base): ChildProcess {
  const c = spawn("sh", ["-c", `sh -c '${script}' & wait`], {
    cwd,
    stdio: "ignore",
  });
  children.push(c);
  return c;
}

describe("the limits are settings", () => {
  test("unset: 20, 15 and 5 minutes; set: their minutes; a value that is no number is the default", () => {
    const home = join(base, "settings");
    mkdirSync(home, { recursive: true });
    expect([STUCK_MS, STUCK_TELL_MS, STUCK_END_MS]).toEqual([
      20 * 60_000,
      15 * 60_000,
      5 * 60_000,
    ]);
    expect(stuckLimits(home)).toEqual({});
    const set = (v: object) =>
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ fleet_name: "f", ...v }),
      );
    set({
      stuck_ask_minutes: 40,
      stuck_raise_minutes: 0.5,
      stuck_end_minutes: 0,
    });
    expect(stuckLimits(home)).toEqual({
      stuckMs: 40 * 60_000,
      stuckTellMs: 30_000,
      stuckEndMs: 0,
    });
    set({ stuck_ask_minutes: 0, stuck_raise_minutes: "x" });
    expect(stuckLimits(home)).toEqual({});
  });
});

describe("what counts as progress on the screen", () => {
  test("a clock, a spinner and a timer do not; a counter in the output does", () => {
    const at = (s: string, rest = "") =>
      screenProgress(
        `⏺ Running tail -f x · ${s}\n  ⎿  $ tail -f x (${s})\n✽ Generating… (${s} · ↓ 223 tokens)\n09:1${s.length}${rest}`,
      );
    expect(at("17s")).toBe(at("1m 2s"));
    expect(at("17s")).toBe(at("4m"));
    expect(screenProgress("test 1 ok")).not.toBe(screenProgress("test 2 ok"));
    expect(at("17s", "\nnew line")).not.toBe(at("17s"));
  });
});

describe.skipIf(!posix)("looking at a stuck agent's processes", () => {
  const empty = join(base, "empty");
  mkdirSync(empty, { recursive: true });
  /** Two looks a moment apart, as two passes: what the second one says. */
  const twice = async (c: ChildProcess) => {
    const first = look(c);
    await sleep(700);
    return look(c, { before: first.cpu });
  };
  const look = (c: ChildProcess, over: Partial<LookInput> = {}) =>
    lookAtStuck({
      pid: c.pid as number,
      screen: "",
      berth: empty,
      since: 0,
      now: Date.now(),
      ...over,
    }) as StuckLook;
  /** Until the agent runs these command lines: how long a program takes to start is the machine's doing, not the look's. */
  const running = async (c: ChildProcess, ...lines: string[]) => {
    const all = () =>
      ((look(c) as StuckLook | undefined)?.all ?? []).map((p) => p.command);
    while (!lines.every((l) => all().includes(l))) await sleep(50);
  };

  test("finds the command under the agent and ends it with everything it started, and nothing else", async () => {
    const other = agentWith("sleep 300");
    const c = agentWith("sleep 301 & sleep 302; true");
    await running(other, "sleep 300");
    await running(c, "sleep 301", "sleep 302");
    const l = look(c);
    expect(l.commands).toHaveLength(1);
    expect(l.commands[0]?.command).toContain("sleep 301");
    const pids = l.all.map((p: Proc) => p.pid);
    expect(pids.length).toBeGreaterThanOrEqual(3);
    const noted = pids.map(noteProcess);
    await endStuck(l);
    for (let i = 0; i < 200 && noted.some(stillRuns); i++) await sleep(50);
    expect(noted.filter(stillRuns)).toEqual([]);
    expect(processAlive(other.pid as number)).toBe(true);
  });

  test("a process that has another start time than the one seen is never ended", async () => {
    const c = agentWith("sleep 303");
    await running(c, "sleep 303");
    const l = look(c);
    await endStuck({
      ...l,
      commands: [],
      all: l.all.map((p) => ({ ...p, started: p.started - 60_000 })),
    });
    expect(processAlive(c.pid as number)).toBe(true);
  });

  test("output that goes to a file is seen by the file's time", async () => {
    const out = join(base, "out.log");
    const c = agentWith(`echo hi; exec sleep 304 > ${out}`);
    await running(c, "sleep 304");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(out, old, old);
    const was = look(c).outputAt as number;
    expect(Math.abs(was - old.getTime())).toBeLessThan(2000);
    appendFileSync(out, "more\n");
    expect(look(c).outputAt as number).toBeGreaterThan(Date.now() - 10_000);
  });

  test("CPU use alone is no output, but it is told apart from a hang", async () => {
    const busy = agentWith("while :; do :; done");
    const hung = agentWith("sleep 306");
    await running(busy, "sh -c while :; do :; done");
    await running(hung, "sleep 306");
    const [b, h] = await Promise.all([twice(busy), twice(hung)]);
    processTreeEnd(busy.pid as number);
    expect([b.outputAt, b.busy, b.unseen]).toEqual([null, true, undefined]);
    expect([h.outputAt, h.busy, h.unseen]).toEqual([null, false, undefined]);
  });

  test("output into a pipe is progress while its processes work, and not when they hang", async () => {
    const works = agentWith("while :; do echo x; done | cat");
    const hangs = agentWith("sleep 307 | cat");
    await running(works, "cat");
    await running(hangs, "sleep 307", "cat");
    const [w, h] = await Promise.all([twice(works), twice(hangs)]);
    processTreeEnd(works.pid as number);
    expect(w.outputAt as number).toBeGreaterThan(Date.now() - 10_000);
    expect(h.outputAt).toBeNull();
  });

  test("a suite waiting for the machine's test lock is not stuck; one that runs something is judged by that", async () => {
    const dir = join(base, "suite");
    mkdirSync(dir, { recursive: true });
    const script = join(dir, "test-all.ts");
    writeFileSync(
      script,
      `if (process.argv[2]) Bun.spawn(["sleep", "308"]); setInterval(() => {}, 1000);`,
    );
    const waiter = agentWith(`${process.execPath} ${script}; true`);
    const runs = agentWith(`${process.execPath} ${script} go; true`);
    await running(waiter, `${process.execPath} ${script}`);
    await running(runs, "sleep 308");
    const now = Date.now();
    expect(look(waiter, { now }).outputAt).toBe(now);
    expect(look(runs, { now }).outputAt).toBeNull();
  });

  test("a process that says it waits for the test lock is not stuck, on any system", async () => {
    const dir = join(base, "waits");
    // The lock is outside the agent's copy, as the machine's lock is: a waiting run keeps its
    // ticket in the queue beside the lock fresh (task P30.SS1.SH1.T71), and a file written inside
    // the copy would be taken for the agent's own output.
    const berth = join(dir, "copy");
    mkdirSync(berth, { recursive: true });
    const lock = join(dir, "suite.lock");
    // Held for a living process that is no parent of the waiter: a process started by the suite
    // that holds a place never waits on it (task P10.SS1.SH1.T238), so a place held by this test
    // itself would let the waiter straight through. The waiter has a name nothing knows.
    const holder = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    );
    children.push(holder);
    const release = await takeTestLock({ path: lock, pid: holder.pid });
    const script = join(dir, "other-runner.ts");
    // One run at once for the waiter, so every place is taken and it waits, however much room the
    // machine has for a second run (task P30.SS1.SH1.T71).
    writeFileSync(
      script,
      `import { takeTestLock } from ${JSON.stringify(join(import.meta.dir, "..", "src", "test-lock.ts"))};
await takeTestLock({ path: ${JSON.stringify(lock)}, pollMs: 50, most: 1 });
setInterval(() => {}, 1000);`,
    );
    const agent = spawn(
      process.execPath,
      [
        "-e",
        `require("node:child_process").spawn(process.execPath, [${JSON.stringify(script)}], { stdio: "ignore", windowsHide: true }); setInterval(() => {}, 1000)`,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    children.push(agent);
    const was = process.env.FLEET_TEST_LOCK;
    process.env.FLEET_TEST_LOCK = lock;
    const see = () => {
      const now = Date.now();
      return (
        lookAtStuck({
          pid: agent.pid as number,
          screen: "",
          berth,
          since: now,
          now,
        })?.outputAt === now
      );
    };
    const until = async (want: boolean) => {
      for (let i = 0; i < 100 && see() !== want; i++) await sleep(100);
      return see();
    };
    try {
      expect(await until(true)).toBe(true);
      // The waiting is seen by its note, which the run wrote itself.
      expect(readdirSync(dir).filter((f) => f.includes(".wait-"))).toHaveLength(
        1,
      );
      release();
      // It holds the lock now, so it is judged by what it does.
      expect(await until(false)).toBe(false);
      expect(readdirSync(dir).filter((f) => f.includes(".wait-"))).toEqual([]);
    } finally {
      if (was === undefined) delete process.env.FLEET_TEST_LOCK;
      else process.env.FLEET_TEST_LOCK = was;
    }
  });

  test("a command that waits for ssh or a container is told apart from a hang", async () => {
    const bin = join(base, "remote");
    mkdirSync(bin, { recursive: true });
    for (const name of ["ssh", "docker"]) {
      const at = join(bin, name);
      symlinkSync("/bin/sleep", at);
      const c = agentWith(`${at} 311; true`);
      await running(c, `${at} 311`);
      expect(look(c).remote).toBe(name);
    }
    const plain = agentWith("sleep 312");
    await running(plain, "sleep 312");
    expect(look(plain).remote).toBeUndefined();
  });

  test("a file written in an ignored folder of the isolated copy is output", async () => {
    const berth = join(base, "built");
    mkdirSync(join(berth, "dist"), { recursive: true });
    mkdirSync(join(berth, ".git"), { recursive: true });
    writeFileSync(join(berth, ".gitignore"), "dist\n");
    writeFileSync(join(berth, "dist", "a.js"), "x");
    writeFileSync(join(berth, ".git", "index"), "x");
    const c = agentWith("sleep 309");
    await running(c, "sleep 309");
    const past = Date.now() - 60_000;
    expect(look(c, { berth, since: past }).outputAt).not.toBeNull();
    rmSync(join(berth, "dist"), { recursive: true });
    rmSync(join(berth, ".gitignore"));
    expect(look(c, { berth, since: past }).outputAt).toBeNull();
  });

  test.skipIf(process.platform !== "darwin")(
    "an lsof that fails or lists nothing means not known, never no output",
    async () => {
      const c = agentWith("sleep 310");
      await running(c, "sleep 310");
      expect(look(c).unseen).toBeUndefined();
      const path = process.env.PATH;
      const bin = join(base, "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      try {
        process.env.PATH = `${bin}:${path}`;
        expect(look(c).unseen).toContain("could not be read");
      } finally {
        process.env.PATH = path;
      }
    },
  );

  test("a command's own limit is read from the agent's record of the call and from its screen", async () => {
    const c = agentWith("sleep 305");
    await running(c, "sleep 305");
    const now = Date.now();
    expect(look(c, { now }).limitUntil).toBeNull();
    const file = join(base, "session.jsonl");
    const call = (id: string, timeout: number) =>
      JSON.stringify({
        timestamp: new Date(now).toISOString(),
        message: {
          content: [{ type: "tool_use", id, input: { command: "x", timeout } }],
        },
      });
    writeFileSync(file, `${call("a", 9_000_000)}\n${call("b", 7_200_000)}\n`);
    appendFileSync(
      file,
      `${JSON.stringify({ message: { content: [{ type: "tool_result", tool_use_id: "a" }] } })}\n`,
    );
    expect(look(c, { now, transcript: file }).limitUntil).toBe(now + 7_200_000);
    const screen = "Running… (5m · timeout 1h)";
    expect(look(c, { now, screen }).limitUntil).toBe(now + 55 * 60_000);
  });
});

/** Nothing on the owner's Decisions page: every open question is held by the First Mate. */
const withMate = (repo: string): boolean =>
  holds(repo).length > 0 &&
  holds(repo).every((i) => i.hold?.with === "orchestrator");

describe("what is written down", () => {
  test("a command line loses the secrets given on it, and only those", () => {
    const said = (command: string) => commandText({ ...HUNG, command });
    for (const c of [
      "curl -H 'Authorization: Bearer hunter2hunter2' https://x.example",
      "curl -u me:hunter2 https://x.example",
      "git clone https://me:hunter2@x.example/r.git",
      "GITHUB_TOKEN=hunter2 bun test",
      "deploy --password hunter2 --api-key=hunter2",
      "MY_SECRET='hunter2 hunter2' run",
      "sshpass -p hunter2 ssh box",
      "mysql -u root -phunter2 shop",
      "sh -c 'mysqldump -uroot -p\"hunter2 hunter2\" shop'",
      "docker login -u me -p hunter2 r.example",
      "docker login -phunter2 r.example",
      "podman login \\\n  -p 'hunter2' r.example",
      "deploy --key=hunter2",
      "deploy --private-key 'hunter2 hunter2'",
      "STRIPE_KEY=hunter2 bun test",
    ]) {
      expect(said(c)).not.toContain("hunter2");
      expect(said(c)).toContain("[secret removed]");
    }
    for (const c of [
      "bun test token parser",
      "grep -u secret notes.txt",
      "bun test key parser",
      "mkdir -p src/new",
      "mysql -P 3306 -p shop",
      "docker run -p 80:80 web",
      "tool --keyboard=us",
    ])
      expect(said(c)).toBe(c);
  });

  test("the names of files that keep secrets", () => {
    for (const f of [
      ".env",
      "a/.env.local",
      "prod.env",
      "credentials.json",
      "aws-credentials",
      "k/server.pem",
      "id_ed25519",
      ".ssh/config",
      "client_secret_1.json",
    ])
      expect([f, isSecretFile(f)]).toEqual([f, true]);
    for (const f of [".env.example", "src/secrets.ts", "keys.ts", "README.md"])
      expect([f, isSecretFile(f)]).toEqual([f, false]);
  });
});

// The rule itself, with a scripted core and clock.
function terminal(dock: string, over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: ["claude"],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {
      [LABEL_ROLE]: "commander",
      [LABEL_SPACEDOCK]: dock,
      [LABEL_TASK]: T,
    },
    pid: 4242,
    rows: 24,
    screen: "exact",
    state: "live",
    status: { state: "working" },
    ...over,
  } as unknown as Terminal;
}

const HUNG: Proc = {
  pid: 5001,
  ppid: 4242,
  started: 0,
  command: "sh -c 'bun test'",
};

async function rig(
  o: {
    look?: (i: LookInput) => StuckLook | undefined;
    dispatch?: Record<string, unknown>;
    term?: Partial<Terminal>;
    left?: number;
    screen?: () => string;
  } = {},
) {
  const s = await setup(o.dispatch);
  if (o.term?.labels !== undefined)
    o.term.labels = { ...o.term.labels, [LABEL_SPACEDOCK]: s.dock };
  const terms = [terminal(s.dock, o.term)];
  const log: string[] = [];
  const started: Array<{ message: string; handoff: string }> = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
    call: (async (method: string, p: any) => {
      if (method === "terminal.list") return { terminals: [...terms] };
      if (method === "terminal.read")
        return { text: o.screen?.() ?? "Running the tests" };
      if (method === "terminal.send") log.push("asked");
      if (method === "terminal.kill") {
        log.push(`closed ${p.terminal}`);
        terms.length = 0;
        return { state: "finished" };
      }
      return {};
    }) as never,
  };
  let rt = createSupervisorRuntime(0);
  /** The watcher is started again: only what is on disk is left. */
  const boot = () => {
    rt = createSupervisorRuntime(0);
  };
  const wakes = wakeQueuePaths(s.home);
  const pass = (now: number, more: Partial<SupervisorPassOptions> = {}) =>
    runSupervisorPass(client, rt, {
      fleetHome: s.home,
      wakes,
      now,
      stuckDeps: {
        look:
          o.look ??
          (() => ({
            commands: [HUNG],
            all: [HUNG],
            outputAt: null,
            limitUntil: null,
          })),
        end: () => log.push("ended"),
      },
      ...(o.left === undefined
        ? {}
        : { getProviderLeftPct: () => o.left as number }),
      resumeLaunch: async (_c, input) => {
        started.push({
          message: input.message?.(T, []) ?? "",
          handoff: String(input.handoff),
        });
        terms.push(terminal(s.dock, o.term));
        log.push("restarted");
        return { how: "resume", reason: null };
      },
      ...more,
    });
  /** From quiet to past the last limit, one pass at each. Returns the time it ended at. */
  const stuckFrom = async (t0: number): Promise<number> => {
    let now = t0;
    await pass(now);
    for (const step of [STUCK_MS, STUCK_TELL_MS, STUCK_END_MS]) {
      now += step;
      await pass(now);
    }
    return now;
  };
  return { ...s, pass, stuckFrom, boot, log, started, wakes };
}

describe("the rule", () => {
  test("asked, raised, saved, ended and restarted once with a note; then one Decisions item and no more restarts", async () => {
    const r = await rig();
    writeFileSync(join(r.berth, "half.ts"), "half done\n");
    await r.pass(0);
    await r.pass(STUCK_MS);
    await r.pass(STUCK_MS + STUCK_TELL_MS);
    expect(listPending(r.wakes)).toHaveLength(1);
    await r.pass(STUCK_MS + STUCK_TELL_MS + STUCK_END_MS - 1);
    expect(r.log).toEqual(["asked"]);
    const now = STUCK_MS + STUCK_TELL_MS + STUCK_END_MS;
    await r.pass(now);
    expect(r.log).toEqual(["asked", "ended", "closed t1", "restarted"]);
    expect(stages(r.repo)).toEqual([
      "asked",
      "escalated",
      "saved",
      "ended",
      "restarted",
    ]);
    // The work is on the Task's branch, and the note says what happened.
    expect(git(r.repo, "show", `fleet/cmd/${T}:half.ts`)).toBe("half done");
    expect(git(r.berth, "status", "--porcelain")).toBe("");
    for (const text of [r.started[0]?.message, r.started[0]?.handoff]) {
      expect(text).toContain("bun test");
      expect(text).toContain("40 min");
    }
    expect(holds(r.repo)).toEqual([]);

    // Stuck again.
    writeFileSync(join(r.berth, "more.ts"), "more\n");
    const again = await r.stuckFrom(now + 1000);
    expect(r.log.filter((x) => x === "restarted")).toHaveLength(1);
    expect(r.log.filter((x) => x === "ended")).toHaveLength(1);
    const [item] = holds(r.repo);
    expect(holds(r.repo)).toHaveLength(1);
    expect(item?.hold?.origin).toBe(T);
    expect(item?.hold?.state).toBe("open");
    expect(withMate(r.repo)).toBe(true);
    expect(item?.hold?.options.length).toBeGreaterThanOrEqual(2);
    const opts = item?.hold?.options as Array<{ recommended: boolean }>;
    expect(opts.filter((x) => x.recommended)).toHaveLength(1);
    expect(item?.hold?.reasons).toContain("bun test");
    expect(item?.hold?.reasons).toContain("40 min");
    expect(git(r.repo, "show", `fleet/cmd/${T}:more.ts`)).toBe("more");

    // While it waits for the answer nothing more is asked, ended or restarted, even if the agent goes.
    const before = r.log.length;
    await r.stuckFrom(again + 1000);
    expect(r.log.length).toBe(before);
    // Answered, and stuck a third time: still one item, never a second.
    await answerHold(r.repo, {
      id: item?.id as string,
      option: (item?.hold?.options as Array<{ text: string }>)[2]
        ?.text as string,
      words: "leave it",
    });
    await r.stuckFrom(again + 100 * STUCK_MS);
    expect(holds(r.repo)).toHaveLength(1);
    expect(r.log.filter((x) => x === "ended")).toHaveLength(1);
  });

  // Task P30.SS2.SH5.T3: the spell is on disk.
  test("a watcher restarted during the wait asks and tells nobody twice, and looks for the whole wait itself before it ends anything", async () => {
    const r = await rig();
    writeFileSync(join(r.berth, "half.ts"), "half done\n");
    const told = STUCK_MS + STUCK_TELL_MS;
    await r.pass(0);
    for (const now of [1_000, STUCK_MS, told]) {
      r.boot();
      await r.pass(now);
    }
    expect(listPending(r.wakes)).toHaveLength(1);
    // The watcher was away for hours: this is its first look.
    const back = told + 20 * STUCK_END_MS;
    r.boot();
    await r.pass(back);
    await r.pass(back + STUCK_END_MS - 1);
    expect(r.log).toEqual(["asked"]);
    expect(listPending(r.wakes)).toHaveLength(1);
    await r.pass(back + STUCK_END_MS);
    expect(r.log).toEqual(["asked", "ended", "closed t1", "restarted"]);
    // Its one restart is used up for the next watcher too.
    r.boot();
    await r.stuckFrom(back + 2 * STUCK_END_MS);
    expect(r.log.filter((x) => x === "restarted")).toHaveLength(1);
    expect(holds(r.repo)).toHaveLength(1);
  });

  test("an agent that ends while its Decisions item is open is not restarted", async () => {
    const r = await rig();
    const t = await r.stuckFrom(await r.stuckFrom(0));
    expect(holds(r.repo)).toHaveLength(1);
    const gone = {
      call: async (m: string) =>
        m === "terminal.list" ? { terminals: [] } : {},
    } as never;
    let launched = 0;
    await runSupervisorPass(gone, createSupervisorRuntime(0), {
      fleetHome: r.home,
      now: t + 1000,
      resumeLaunch: async () => {
        launched++;
        return { how: "fresh", reason: null };
      },
    });
    expect(launched).toBe(0);
  });

  test("the question itself showing on the screen is not progress", async () => {
    let screen = "Running the tests";
    const r = await rig({ screen: () => screen });
    await r.pass(0);
    await r.pass(STUCK_MS);
    screen += "\n> Supervisor: no visible progress\nfor 20 min.";
    await r.pass(STUCK_MS + 30_000);
    await r.pass(STUCK_MS + STUCK_TELL_MS);
    expect(stages(r.repo)).toEqual(["asked", "escalated"]);
  });

  test("a counter on the screen, or a file still written, is progress: never asked or ended", async () => {
    let i = 0;
    const counting = await rig({ screen: () => `test ${++i} ok` });
    await counting.stuckFrom(0);
    expect(counting.log).toEqual([]);

    let now = 0;
    const writing = await rig({
      look: () => ({
        commands: [HUNG],
        all: [HUNG],
        outputAt: now - 1000,
        limitUntil: null,
      }),
    });
    for (; now <= 4 * STUCK_MS; now += 5 * 60_000) await writing.pass(now);
    expect(writing.log).toEqual([]);
    expect(stages(writing.repo)).toEqual([]);
  });

  test("tokens still arriving are progress: the agent is not ended", async () => {
    let tokens = 0;
    const r = await rig({
      screen: () => `Working\n✽ Generating… (9m · ↓ ${++tokens} tokens)`,
    });
    await r.stuckFrom(0);
    expect(r.log).toEqual(["asked"]);
  });

  test("a command inside its own longer limit is left alone until that limit has passed", async () => {
    const until = 3 * STUCK_MS;
    const r = await rig({
      look: () => ({
        commands: [HUNG],
        all: [HUNG],
        outputAt: null,
        limitUntil: until,
      }),
    });
    const t = await r.stuckFrom(0);
    await r.pass(t + 60_000);
    expect(r.log).toEqual(["asked"]);
    expect(stages(r.repo)).toEqual(["asked", "escalated", "left_running"]);
    await r.pass(until + 1);
    expect(r.log).toContain("restarted");
  });

  test("only a task's own agent on this machine is touched", async () => {
    for (const term of [
      { labels: { "fleet.role": "first-mate", "fleet.task": T } },
      { labels: { "fleet.role": "shell", "fleet.task": T } },
      { address: "rog/t1" },
    ]) {
      const s = await rig({ term: term as never });
      await s.stuckFrom(0);
      expect(s.log).not.toContain("ended");
      expect(s.log).not.toContain("closed t1");
      expect(stages(s.repo)).not.toContain("saved");
      expect(holds(s.repo)).toEqual([]);
    }
  });

  test("an agent that said it waits is left alone, and stuck_end_minutes 0 turns the ending off", async () => {
    const w = await rig();
    await appendEvent(
      w.repo,
      {
        kind: REPORT_KIND,
        actor: `cmd-${T}`,
        data: { state: "paused", line: "waiting", key: "k", task: T },
      },
      w.mirror,
    );
    await w.stuckFrom(0);
    expect(w.log).not.toContain("ended");
    const off = await rig();
    writeFileSync(
      join(off.home, "settings.json"),
      JSON.stringify({ fleet_name: "f", stuck_end_minutes: 0 }),
    );
    await off.stuckFrom(0);
    expect(off.log).toEqual(["asked"]);
  });

  const saves = (home: string): string[] => {
    const root = join(home, "stuck-work");
    return existsSync(root)
      ? (readdirSync(root, { recursive: true }) as string[])
          .map((f) => f.split(sep).slice(3).join("/"))
          .filter((f) => f !== "")
      : [];
  };

  for (const visibility of ["public", "unknown"])
    test(`a repository that is ${visibility}: nothing is committed, an untracked .env and the changes go to the fleet home`, async () => {
      const r = await rig();
      writeFileSync(join(r.berth, "README.md"), "changed\n");
      writeFileSync(join(r.berth, "pic.bin"), Buffer.from([0, 1, 2, 255]));
      writeFileSync(join(r.berth, "added.txt"), "added\n");
      git(r.berth, "add", "pic.bin", "added.txt");
      writeFileSync(join(r.berth, ".env"), "KEY=x\n");
      writeFileSync(join(r.berth, "new file.ts"), "new\n");
      const head = git(r.berth, "rev-parse", "HEAD");
      const status = git(r.berth, "status", "--porcelain");
      const was = process.env.FLEETCTL_REPO_VISIBILITY;
      process.env.FLEETCTL_REPO_VISIBILITY = visibility;
      try {
        await r.stuckFrom(0);
      } finally {
        process.env.FLEETCTL_REPO_VISIBILITY = was;
      }
      expect(git(r.repo, "rev-parse", `fleet/cmd/${T}`)).toBe(head);
      expect(git(r.berth, "status", "--porcelain")).toBe(status);
      expect(saves(r.home)).toContain("untracked/new file.ts");
      expect(saves(r.home)).not.toContain("untracked/.env");
      expect(r.started[0]?.message).toContain(
        "Not in that copy: pic.bin (it cannot be read as text), .env (it may hold a secret)",
      );
      expect(existsSync(join(r.berth, ".env"))).toBe(true);
      const folder = /a copy of it is in (.*?)\. Not in/.exec(
        r.started[0]?.message ?? "",
      )?.[1] as string;
      // The patch gives the changes back, but for what is no text (task P30.SS1.SH1.T82).
      const fresh = join(base, `fresh-${visibility}`);
      git(r.repo, "worktree", "add", "-q", "--detach", fresh, head);
      git(fresh, "apply", join(folder, "changes.patch"));
      const back = readFileSync(join(fresh, "README.md"), "utf8");
      expect(back.replaceAll("\r\n", "\n")).toBe("changed\n");
      expect(existsSync(join(fresh, "added.txt"))).toBe(true);
      expect(existsSync(join(fresh, "pic.bin"))).toBe(false);
      if (posix) expect(statSync(folder).mode & 0o077).toBe(0);
      expect(r.log).toEqual(["asked", "ended", "closed t1", "restarted"]);
    });

  test("a public repository whose copy cannot be written: the agent is not ended, the First Mate is asked", async () => {
    const r = await rig();
    writeFileSync(join(r.berth, ".env"), "KEY=x\n");
    writeFileSync(join(r.home, "stuck-work"), "a file in the way");
    const was = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    try {
      await r.stuckFrom(0);
    } finally {
      process.env.FLEETCTL_REPO_VISIBILITY = was;
    }
    expect(r.log).toEqual(["asked"]);
    expect(holds(r.repo)[0]?.hold?.reasons).toContain("could not be saved");
    expect(existsSync(join(r.berth, ".env"))).toBe(true);
  });

  test.skipIf(!posix)(
    "a commit hook that refuses half-done work: it goes to the fleet home and the restart still happens",
    async () => {
      const r = await rig();
      writeFileSync(join(r.berth, "half.ts"), "half\n");
      const hooks = join(r.home, "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
        mode: 0o755,
      });
      git(r.repo, "config", "core.hooksPath", hooks);
      git(r.berth, "config", "core.hooksPath", hooks);
      await r.stuckFrom(0);
      expect(saves(r.home)).toContain("untracked/half.ts");
      expect(existsSync(join(r.berth, "half.ts"))).toBe(true);
      expect(r.log).toContain("restarted");
    },
  );

  test("the copy leaves out ignored files, secrets, other repositories and big files, lists them, and never holds up its caller", async () => {
    const s = await setup();
    const put = (f: string, text: string | Buffer) => {
      mkdirSync(join(s.berth, f, ".."), { recursive: true });
      writeFileSync(join(s.berth, f), text);
    };
    put(".gitignore", "dist\n");
    put("dist/a.js", "x");
    put("credentials.json", "{}");
    put("notes.txt", `key ${"AKIA"}${"ABCDEFGHIJKLMNOP"}\n`);
    put("ok.ts", "ok\n");
    put("big.bin", Buffer.alloc(11 * 1024 * 1024));
    put("staged.bin", Buffer.alloc(11 * 1024 * 1024));
    put("staged.pem", "x\n");
    git(s.berth, "add", "-f", "staged.bin", "staged.pem");
    put("inner/a.ts", "x\n");
    git(join(s.berth, "inner"), "init", "-q");
    const dir = join(s.home, "stuck-work", "one");
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const saved = await saveWork({
      berth: s.berth,
      task: T,
      dir,
      visibility: () => "public",
    });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(2);
    if (saved.how !== "folder") throw new Error(JSON.stringify(saved));
    expect(saved.leftOut.map((x) => x.split(" (")[0]).sort()).toEqual([
      "big.bin",
      "credentials.json",
      "inner/",
      "notes.txt",
      "staged.bin",
      "staged.pem",
    ]);
    expect(readdirSync(join(dir, "untracked")).sort()).toEqual([
      ".gitignore",
      "ok.ts",
    ]);
    expect(readFileSync(join(dir, "changes.patch"), "utf8")).toBe("");
    expect(readFileSync(join(dir, "left-out.txt"), "utf8")).toContain(
      "big.bin (it is 11 MB)",
    );
    expect(savedWords(saved)).toContain("and 3 more");
    expect(existsSync(join(s.berth, "big.bin"))).toBe(true);
  });

  test("the copy holds 100 MB in all: what comes after that is left out and named", async () => {
    const s = await setup();
    const ten = Buffer.alloc(10 * 1024 * 1024, "a line of text\n");
    for (let i = 0; i < 10; i++) writeFileSync(join(s.berth, `f${i}.bin`), ten);
    writeFileSync(join(s.berth, "z.txt"), "one more\n");
    const dir = join(s.home, "stuck-work", "full");
    const saved = await saveWork({
      berth: s.berth,
      task: T,
      dir,
      visibility: () => "public",
    });
    if (saved.how !== "folder") throw new Error(JSON.stringify(saved));
    expect(saved.leftOut).toEqual(["z.txt (the copy is full)"]);
    expect(readdirSync(join(dir, "untracked"))).toHaveLength(10);
  });

  test("a big tracked file that was deleted stays out of the patch and is named; a small one is in it", async () => {
    const s = await setup();
    const big = Buffer.alloc(11 * 1024 * 1024, "a line of text\n");
    for (const f of ["gone.bin", "now-a-folder"])
      writeFileSync(join(s.berth, f), big);
    writeFileSync(join(s.berth, "small.txt"), "small\n");
    git(s.berth, "add", ".");
    git(s.berth, "commit", "-q", "-m", "files");
    for (const f of ["gone.bin", "now-a-folder", "small.txt"])
      rmSync(join(s.berth, f));
    mkdirSync(join(s.berth, "now-a-folder"));
    writeFileSync(join(s.berth, "now-a-folder", "a.txt"), "a\n");
    const dir = join(s.home, "stuck-work", "gone");
    const saved = await saveWork({
      berth: s.berth,
      task: T,
      dir,
      visibility: () => "public",
    });
    if (saved.how !== "folder") throw new Error(JSON.stringify(saved));
    expect(saved.leftOut).toEqual([
      "gone.bin (it was deleted, and was 11 MB)",
      "now-a-folder (it was deleted, and was 11 MB)",
    ]);
    const patch = readFileSync(join(dir, "changes.patch"), "utf8");
    expect(patch).not.toContain("gone.bin");
    expect(patch).not.toContain("now-a-folder");
    expect(patch).toContain("small.txt");
    expect(readdirSync(join(dir, "untracked", "now-a-folder"))).toEqual([
      "a.txt",
    ]);
  });

  test("work saved once is not saved again while the agent stays stuck", async () => {
    let repo = "";
    let hidden = 0;
    const seen = {
      commands: [HUNG],
      all: [HUNG],
      outputAt: null,
      limitUntil: null,
    };
    const r = await rig({
      look: () =>
        // Only the look right after the save fails, so the next pass comes to the save again.
        repo !== "" && stages(repo).includes("saved") && hidden++ === 0
          ? { ...seen, unseen: "lsof failed" }
          : seen,
    });
    repo = r.repo;
    writeFileSync(join(r.berth, "half.ts"), "half\n");
    const was = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    try {
      const t = await r.stuckFrom(0);
      expect(r.log).toEqual(["asked"]);
      await r.pass(t + 30_000);
    } finally {
      process.env.FLEETCTL_REPO_VISIBILITY = was;
    }
    expect(r.log).toEqual(["asked", "ended", "closed t1", "restarted"]);
    expect(stages(r.repo).filter((x) => x === "saved")).toHaveLength(1);
    expect(readdirSync(join(r.home, "stuck-work", r.dock, T))).toHaveLength(1);
  });

  test("the Decisions item says where every saved copy is and proposes a keep time; nothing is deleted", async () => {
    const r = await rig();
    writeFileSync(join(r.berth, "half.ts"), "half\n");
    const was = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    try {
      await r.stuckFrom(await r.stuckFrom(0));
    } finally {
      process.env.FLEETCTL_REPO_VISIBILITY = was;
    }
    const copies = join(r.home, "stuck-work", r.dock, T);
    const reasons = holds(r.repo)[0]?.hold?.reasons;
    expect(reasons).toContain(`2 saved copies of its work are in ${copies}`);
    expect(reasons).toContain("Nothing deletes them");
    expect(reasons).toContain("30 days after the Task is accepted");
    expect(readdirSync(copies)).toHaveLength(2);

    // No copy was made: nothing is said of any.
    const none = await rig();
    await none.stuckFrom(await none.stuckFrom(0));
    expect(holds(none.repo)[0]?.hold?.reasons).not.toContain("saved cop");
  });

  test.skipIf(!posix)(
    "what the commit hook writes is not the agent's output: it is ended all the same, with one save",
    async () => {
      // The clock ends near the real one, so the hook's file is newer than the pass that saves.
      const t0 = Date.now() - (STUCK_MS + STUCK_TELL_MS + STUCK_END_MS) - 5000;
      let berth = "";
      const r = await rig({
        look: (i) => {
          const f = join(berth, "hook.log");
          const at = existsSync(f) ? statSync(f).mtimeMs : 0;
          return {
            commands: [HUNG],
            all: [HUNG],
            outputAt: at > i.since ? at : null,
            limitUntil: null,
          };
        },
      });
      berth = r.berth;
      writeFileSync(join(r.berth, "half.ts"), "half\n");
      const hooks = join(r.home, "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(
        join(hooks, "pre-commit"),
        "#!/bin/sh\necho ran > hook.log\n",
        { mode: 0o755 },
      );
      git(r.berth, "config", "core.hooksPath", hooks);
      await r.stuckFrom(t0);
      expect(existsSync(join(r.berth, "hook.log"))).toBe(true);
      expect(r.log).toEqual(["asked", "ended", "closed t1", "restarted"]);
      expect(stages(r.repo).filter((x) => x === "saved")).toHaveLength(1);
    },
  );

  test("after the save it is looked at once more: an agent that works again, or cannot be seen, is not ended, and is saved once", async () => {
    const still = {
      commands: [HUNG],
      all: [HUNG],
      outputAt: null,
      limitUntil: null,
    };
    for (const then of [
      (i: LookInput) => ({ ...still, outputAt: i.now + 1 }),
      () => ({ ...still, unseen: "lsof failed" }),
      () => ({ ...still, remote: "ssh" }),
      (i: LookInput) => ({ ...still, limitUntil: i.now + 60_000 }),
      () => undefined,
    ]) {
      let repo = "";
      const r = await rig({
        look: (i) =>
          repo !== "" && stages(repo).includes("saved") ? then(i) : still,
      });
      repo = r.repo;
      writeFileSync(join(r.berth, "half.ts"), "half\n");
      const t = await r.stuckFrom(0);
      await r.pass(t + 30_000);
      expect(r.log).toEqual(["asked"]);
      expect(stages(r.repo).filter((x) => x === "saved")).toHaveLength(1);
    }
    // The screen moved while its work was saved.
    let repo = "";
    const r = await rig({
      screen: () =>
        repo !== "" && stages(repo).includes("saved")
          ? "test 2 ok"
          : "test 1 ok",
    });
    repo = r.repo;
    await r.stuckFrom(0);
    expect(r.log).toEqual(["asked"]);
  });

  test("a Task that is accepted, or waits to land, is never ended or asked about", async () => {
    const accepted = await rig();
    const file = join(accepted.repo, ".fleet", "ledger", "plan.json");
    const plan = JSON.parse(readFileSync(file, "utf8"));
    const item = plan.items.find((i: PlanItem) => i.id === T);
    item.accepted = { words: "good", at: new Date().toISOString() };
    writeFileSync(file, JSON.stringify(plan));
    expect(
      readPlan(accepted.repo)?.items.find((i) => i.id === T)?.accepted,
    ).toBeDefined();

    const landing = await rig();
    mkdirSync(landDir(landing.repo), { recursive: true });
    const at = new Date().toISOString();
    writeFileSync(
      join(landDir(landing.repo), LAND_QUEUE_FILE),
      JSON.stringify({
        schema_version: 1,
        entries: [
          {
            task: T,
            accepted_at: at,
            state: "queued",
            steps: [],
            catchups: 0,
            warnings: [],
            updated_at: at,
          },
        ],
      }),
    );
    for (const r of [accepted, landing]) {
      await r.stuckFrom(0);
      expect(stages(r.repo)).toEqual(["asked", "escalated"]);
      expect(r.log).toEqual(["asked"]);
      expect(holds(r.repo).filter((h) => h.id !== T)).toEqual([]);
    }
  });

  test("a new dispatch of the Task has its own one restart and its own one Decisions item; never two open", async () => {
    const r = await rig();
    const again = () =>
      appendEvent(
        r.repo,
        {
          kind: DISPATCH_EVENT,
          data: {
            task: T,
            spacedock: r.dock,
            class: "claude-code",
            kind: "build",
            berth: r.berth,
          },
        },
        r.mirror,
      );
    const count = (x: string) => r.log.filter((l) => l === x).length;
    let t = await r.stuckFrom(await r.stuckFrom(0));
    expect([count("restarted"), holds(r.repo).length]).toEqual([1, 1]);

    // Dispatched again with the item still open: watched afresh, and no second item beside it.
    await again();
    t = await r.stuckFrom(t + STUCK_MS);
    expect(count("restarted")).toBe(2);
    t = await r.stuckFrom(t + 1000);
    expect([count("restarted"), holds(r.repo).length]).toEqual([2, 1]);

    const open = holds(r.repo)[0]?.hold;
    await answerHold(r.repo, {
      id: holds(r.repo)[0]?.id as string,
      option: (open?.options as Array<{ text: string }>)[0]?.text as string,
      words: "again",
    });
    await again();
    t = await r.stuckFrom(t + STUCK_MS);
    expect(count("restarted")).toBe(3);
    t = await r.stuckFrom(t + 1000);
    await r.stuckFrom(t + 1000);
    expect([count("restarted"), holds(r.repo).length]).toEqual([3, 2]);
  });

  test("a quiet wait on remote or container work: the First Mate is told once, nothing is ended or asked", async () => {
    for (const early of [true, false]) {
      let remote = early;
      const r = await rig({
        look: () => ({
          commands: [HUNG],
          all: [HUNG],
          outputAt: null,
          limitUntil: null,
          ...(remote ? { remote: "ssh" } : {}),
        }),
      });
      await r.pass(0);
      await r.pass(STUCK_MS);
      await r.pass(STUCK_MS + STUCK_TELL_MS);
      remote = true;
      const end = STUCK_MS + STUCK_TELL_MS + STUCK_END_MS;
      for (const at of [end, end + 30_000, end + STUCK_MS]) await r.pass(at);
      expect(r.log).toEqual(["asked"]);
      expect(stages(r.repo)).toEqual(["asked", "escalated", "left_running"]);
      expect(holds(r.repo)).toEqual([]);
      const told = listPending(r.wakes).filter((w) =>
        JSON.stringify(w).includes("remote or container work (ssh)"),
      );
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told)).toContain(
        "a hang there looks the same as a slow step, so it is never ended",
      );
    }
  });

  test("no secret of a command line reaches the ledger, the note or the Decisions item", async () => {
    const command = "sh -c 'GITHUB_TOKEN=hunter2hunter2 bun test'";
    const r = await rig({
      look: () => ({
        commands: [{ ...HUNG, command }],
        all: [HUNG],
        outputAt: null,
        limitUntil: null,
      }),
    });
    await r.stuckFrom(await r.stuckFrom(0));
    const all = JSON.stringify([
      readLedger(ledgerPath(r.repo)).records,
      r.started,
      holds(r.repo),
    ]);
    expect(all).toContain("[secret removed]");
    expect(all).not.toContain("hunter2");
  });

  test("no secret on the screen reaches the saved screen text, the ledger or what the restarted agent is told", async () => {
    const forms = [
      "mysql -u root -phunter2 shop",
      "docker login -u me -p hunter2 r.example",
      "deploy --key=hunter2",
    ];
    const r = await rig({
      screen: () => `${forms.join("\n")}\nRunning the tests`,
      look: () => ({
        commands: forms.map((command) => ({ ...HUNG, command })),
        all: [HUNG],
        outputAt: null,
        limitUntil: null,
      }),
    });
    await r.stuckFrom(await r.stuckFrom(0));
    expect(r.started[0]?.handoff).toContain("Running the tests");
    // Everything under the throwaway fleet home and the project's ledger, and what the agent was told.
    const files = [r.home, join(r.repo, ".fleet", "ledger")].flatMap((d) =>
      (readdirSync(d, { recursive: true }) as string[])
        .map((f) => join(d, f))
        .filter((f) => statSync(f).isFile()),
    );
    expect(
      files.some((f) => readFileSync(f, "utf8").includes("Running the tests")),
    ).toBe(true);
    expect(
      files.filter((f) => readFileSync(f, "utf8").includes("hunter2")),
    ).toEqual([]);
    expect(JSON.stringify(r.started)).not.toContain("hunter2");
  });

  // Task P30.SS1.SH1.T82, the Task's two "try it" steps.
  test("every form on the screen at once: none in the saved files, the wake or the item, which the First Mate has and the owner has not", async () => {
    const pw = `${"hunt"}${"er2"}`;
    const jwt = [
      '{"alg":"HS256"}',
      '{"sub":"made-up","n":12345}',
      "made up signature 42",
    ]
      .map((x) => Buffer.from(x).toString("base64url"))
      .join(".");
    const blob = Buffer.from("made up bytes 0123456789 of no key").toString(
      "base64",
    );
    const forms = [
      `curl -H 'Cookie: sid=${pw}' https://x.example`,
      `echo ${jwt}`,
      `curl -d '{"password": "${pw}"}' https://x.example`,
      `deploy --pass ${pw}`,
      `gpg --passphrase ${pw} -d a.gpg`,
      `curl --user a:${pw} https://x.example`,
      `redis-cli -a ${pw} ping`,
      `mongosh -u root -p ${pw}`,
      `7z x -p${pw} a.7z`,
      `curl https://x.example/?access_token=${pw}`,
      `DB_PW=${pw} bun test`,
      `client_secret: ${pw}`,
      `echo ${blob}`,
    ];
    // As a terminal of 80 columns shows it: broken wherever the line is full.
    const long = `deploy --to production --in some-region --at once --password Zk${pw}${pw}${pw}${pw}`;
    const screen = [...forms, long, "Running the tests"]
      .flatMap((l) => l.match(/.{1,80}/g) ?? [])
      .join("\n");
    expect(screen).toMatch(/Zkhunter.*\n.*ter2/);
    const gone = [pw, "Zkhun", "ter2", blob.slice(0, 16), ...jwt.split(".")];
    const r = await rig({
      screen: () => screen,
      look: () => ({
        commands: forms.map((command) => ({ ...HUNG, command })),
        all: [HUNG],
        outputAt: null,
        limitUntil: null,
      }),
    });
    for (const [i, f] of forms.entries())
      writeFileSync(join(r.berth, `note${i}.txt`), `${f}\n`);
    writeFileSync(join(r.berth, "half.txt"), "half done\n");
    const was = process.env.FLEETCTL_REPO_VISIBILITY;
    process.env.FLEETCTL_REPO_VISIBILITY = "public";
    let now: number;
    try {
      now = await r.stuckFrom(await r.stuckFrom(0));
    } finally {
      process.env.FLEETCTL_REPO_VISIBILITY = was;
    }
    const pass = (at: number) =>
      questionPass({
        fleetHome: r.home,
        spacedocks: [{ name: r.dock, path: r.repo }],
        terminals: [],
        machines: [],
        now: () => at,
      });
    const { woken } = await pass(now);
    const [item] = holds(r.repo);
    const id = item?.id as string;

    // 1. No secret anywhere.
    expect(woken).toEqual([`${id}: the Orchestrator (First Mate)`]);
    const files = [r.home, join(r.repo, ".fleet", "ledger")].flatMap((d) =>
      (readdirSync(d, { recursive: true }) as string[])
        .map((f) => join(d, f))
        .filter((f) => statSync(f).isFile()),
    );
    expect(files.some((f) => f.endsWith("half.txt"))).toBe(true);
    const all = [
      ...files.map((f) => [f, readFileSync(f, "utf8")]),
      ["the wake", JSON.stringify(listPending(r.wakes))],
      ["the item", JSON.stringify(item)],
      ["the note", JSON.stringify(r.started)],
    ] as Array<[string, string]>;
    for (const g of gone)
      expect([
        g,
        all.filter(([, t]) => t.includes(g)).map((x) => x[0]),
      ]).toEqual([g, []]);
    expect(r.started[0]?.handoff).toContain("Running the tests");

    // 2. The First Mate has it; the owner's page shows nothing until it is passed up.
    const mine = () =>
      openHolds(r.repo).filter((h) =>
        waitsOnMe({ ...h, heldSince: h.since }, now),
      );
    expect(listPending(r.wakes).at(-1)?.line).toContain(
      `a question waits for you: ${id}`,
    );
    expect(openHolds(r.repo)).toHaveLength(1);
    expect(mine()).toEqual([]);
    await passUp(r.repo, id, { why: "the owner's call", by: "orchestrator" });
    expect(mine().map((h) => h.id)).toEqual([id]);
    // Still the one item, and the Task still waits for it.
    await r.stuckFrom(now + 1000);
    expect(holds(r.repo)).toHaveLength(1);
  });

  test("a title that speaks of money or deleting does not take the question from the First Mate", async () => {
    const r = await rig({ dispatch: { route: "local" } });
    await updatePlan(r.repo, {}, (plan) => ({
      plan: {
        ...(plan as Plan),
        items: (plan as Plan).items.map((i) =>
          i.id === T ? { ...i, title: "Delete the old records for $5" } : i,
        ),
      },
      result: undefined,
    }));
    await r.stuckFrom(0);
    const hold = holds(r.repo)[0]?.hold;
    expect([hold?.with, hold?.category]).toEqual(["orchestrator", "routine"]);
    await answerHold(r.repo, {
      id: holds(r.repo)[0]?.id as string,
      option: "1",
      words: "again",
      by: "first-mate",
    });
    expect(holds(r.repo)[0]?.hold?.state).toBe("answered");
  });

  test("during an unfinished merge nothing is saved or ended", async () => {
    const r = await rig();
    writeFileSync(join(r.repo, "README.md"), "theirs\n");
    git(r.repo, "commit", "-qam", "theirs");
    writeFileSync(join(r.berth, "README.md"), "ours\n");
    git(r.berth, "commit", "-qam", "ours");
    const head = git(r.berth, "rev-parse", "HEAD");
    expect(() => git(r.berth, "merge", "-q", "main")).toThrow();
    await r.stuckFrom(0);
    expect(r.log).toEqual(["asked"]);
    expect(saves(r.home)).toEqual([]);
    expect(git(r.berth, "rev-parse", "HEAD")).toBe(head);
    expect(git(r.berth, "rev-parse", "MERGE_HEAD")).toBe(
      git(r.repo, "rev-parse", "main"),
    );
    expect(holds(r.repo)[0]?.hold?.reasons).toContain("merge is not finished");
  });

  test("an agent that would not be restarted is never ended: the First Mate is asked at once", async () => {
    const local = await rig({ dispatch: { route: "local" } });
    await local.stuckFrom(0);
    expect(local.log).toEqual(["asked"]);
    expect(holds(local.repo)).toHaveLength(1);

    const done = await rig();
    await appendEvent(
      done.repo,
      {
        kind: REPORT_KIND,
        actor: `cmd-${T}`,
        data: { state: "done", line: "built", task: T },
      },
      done.mirror,
    );
    await appendEvent(
      done.repo,
      {
        kind: DISPATCH_EVENT,
        data: {
          task: T,
          spacedock: done.dock,
          class: "claude-code",
          kind: "build",
          berth: done.berth,
        },
      },
      done.mirror,
    );
    await done.stuckFrom(0);
    expect(done.log).toEqual(["asked"]);
    expect(holds(done.repo)[0]?.hold?.reasons).toContain(
      "reported done before",
    );
  });

  test("what cannot be seen is left alone, its files too, and the First Mate is asked", async () => {
    const none = { commands: [HUNG], all: [HUNG], outputAt: null };
    for (const o of [
      { dispatch: { class: "codex" } },
      { dispatch: { class: "antigravity" } },
      { look: () => ({ ...none, limitUntil: null, unseen: "lsof failed" }) },
      { look: () => undefined },
    ]) {
      const r = await rig(o);
      writeFileSync(join(r.berth, "half.ts"), "half\n");
      await r.stuckFrom(0);
      expect(r.log).toEqual(["asked"]);
      expect(stages(r.repo)).toEqual(["asked", "escalated", "decision"]);
      expect(git(r.berth, "status", "--porcelain")).toBe("?? half.ts");
      expect(holds(r.repo)).toHaveLength(1);
    }
  });

  test("one failed look among good ones asks nobody: the next pass looks again", async () => {
    let fail = false;
    const r = await rig({
      look: () => ({
        commands: [HUNG],
        all: [HUNG],
        outputAt: null,
        limitUntil: null,
        ...(fail ? { unseen: "lsof failed" } : {}),
      }),
    });
    await r.pass(0);
    await r.pass(STUCK_MS);
    await r.pass(STUCK_MS + STUCK_TELL_MS);
    const end = STUCK_MS + STUCK_TELL_MS + STUCK_END_MS;
    await r.pass(end - 30_000);
    fail = true;
    await r.pass(end);
    expect(holds(r.repo)).toEqual([]);
    fail = false;
    await r.pass(end + 30_000);
    expect(r.log).toContain("restarted");
  });

  test("an agent that only uses the processor is not ended: the First Mate is asked, and advised to leave it", async () => {
    const r = await rig({
      look: () => ({
        commands: [HUNG],
        all: [HUNG],
        outputAt: null,
        limitUntil: null,
        busy: true,
      }),
    });
    await r.stuckFrom(0);
    expect(r.log).toEqual(["asked"]);
    expect(holds(r.repo)[0]?.hold?.reasons).toContain(
      "Recommended: Leave it running",
    );
  });

  test("while the provider's limit is nearly used the agent is not ended: it could not be restarted", async () => {
    const r = await rig({ left: 5 });
    await r.stuckFrom(0);
    expect(r.log).toEqual(["asked"]);
    expect(holds(r.repo)).toEqual([]);
  });

  test("a restart that fails is tried again with the same note", async () => {
    const r = await rig();
    await r.pass(0);
    await r.pass(STUCK_MS);
    await r.pass(STUCK_MS + STUCK_TELL_MS);
    const t = STUCK_MS + STUCK_TELL_MS + STUCK_END_MS;
    await r.pass(t, {
      resumeLaunch: async () => {
        throw new Error("no core");
      },
    });
    expect(stages(r.repo).at(-1)).toBe("ended");
    await r.pass(t + 30_000);
    expect(r.started[0]?.message).toContain("bun test");
    expect(stages(r.repo).at(-1)).toBe("restarted");
  });

  test("the Ship's Log says each step in words", async () => {
    const r = await rig();
    await r.stuckFrom(await r.stuckFrom(0));
    const lines = readShipsLog(r.repo)
      .entries.filter((x) => x.action === "stuck")
      .map((x) => x.why ?? "");
    expect(lines.filter((l) => l.startsWith("asked if stuck"))).toHaveLength(2);
    expect(lines.join("\n")).toContain("ended");
    expect(lines.join("\n")).toContain("asked the First Mate what to do");
    expect(lines.join("\n")).not.toContain("Decisions page");
  });
});

const hc = findHc();
describe.skipIf(hc === undefined || !posix)(
  "a real watcher and real commands in a private core",
  () => {
    const agentClass = (command: string): ShipClass => ({
      name: "stand-in",
      description: "test agent",
      program: process.execPath,
      args: [join(import.meta.dir, "fixtures", "stuck-agent.mjs"), command],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    });

    /** Run a watcher with limits of about 2 s over one agent running `command`, until `until`. */
    async function run(
      command: string,
      until: (repo: string, t0: number) => boolean,
    ) {
      const core = startPrivateCore(hc as string);
      try {
        const s = await setup();
        writeFileSync(join(s.berth, "half.ts"), "half done\n");
        writeFileSync(
          join(s.home, "settings.json"),
          JSON.stringify({
            fleet_name: "try",
            stuck_ask_minutes: 0.04,
            stuck_raise_minutes: 0.03,
            stuck_end_minutes: 0.03,
          }),
        );
        const session = await core.connect(60_000);
        const client = createHcClient(session);
        await client.hello();
        const notes: string[] = [];
        const start = async (message?: string) => {
          if (message !== undefined) notes.push(message);
          await launchAgent(client, agentClass(command), {
            cwd: s.berth,
            name: "cmd-t1",
            labels: commanderLabels({
              task: T,
              ship: null,
              spacedock: s.dock,
              kind: "build",
              space: s.dock,
              tab: T,
            }),
            message: "go",
            readyTimeoutMs: 40_000,
          });
        };
        await start();
        const stop = new AbortController();
        const t0 = Date.now();
        const watching = runWatcher({
          fleetHome: s.home,
          pollMs: 100,
          connect: { env: core.env },
          supervisorMs: 300,
          supervisorInitialDelayMs: 50,
          berthPushMs: null,
          supervisorDeps: {
            resumeLaunch: async (_c, input) => {
              await start(input.message?.(T, []) ?? "");
              return { how: "resume", reason: null };
            },
          },
          signal: stop.signal,
        });
        try {
          while (!until(s.repo, t0) && Date.now() - t0 < 60_000)
            await sleep(100);
        } finally {
          stop.abort();
          await watching;
          session.close();
        }
        const state = readSupervisorState(s.home).status[s.dock]?.[T]?.status;
        return { ...s, notes, state };
      } finally {
        core.stop();
      }
    }

    const alive = (mark: string) =>
      (spawnSync("ps", ["-axo", "command="], { encoding: "utf8" }).stdout ?? "")
        .split("\n")
        .filter((l) => l.startsWith("sleep") && l.includes(mark));

    test("a hung command: asked, raised, saved, ended and restarted once with nobody acting; stuck again: one Decisions item", async () => {
      const mark = `9${process.pid}`;
      let decidedAt = 0;
      let running = 0;
      const r = await run(`sleep ${mark}`, (repo) => {
        running = Math.max(running, alive(mark).length);
        if (decidedAt === 0 && stages(repo).includes("decision"))
          decidedAt = Date.now();
        // 6 s more: longer than all three limits together, so a second round would show.
        return decidedAt > 0 && Date.now() - decidedAt > 6000;
      });
      expect(stages(r.repo)).toEqual([
        "asked",
        "escalated",
        "saved",
        "ended",
        "restarted",
        "asked",
        "escalated",
        "saved",
        "decision",
      ]);
      expect(running).toBe(1);
      expect(alive(mark)).toEqual([]);
      expect(r.notes).toHaveLength(1);
      expect(r.notes[0]).toContain(`sleep ${mark}`);
      expect(holds(r.repo)).toHaveLength(1);
      expect(git(r.repo, "show", `fleet/cmd/${T}:half.ts`)).toBe("half done");
    }, 120_000);

    test("a long run that keeps printing is left alone", async () => {
      const r = await run(
        "i=0; while :; do i=$((i+1)); echo test $i ok; sleep 0.3; done",
        (_repo, t0) => Date.now() - t0 > 12_000,
      );
      expect(stages(r.repo)).toEqual([]);
      expect(r.notes).toEqual([]);
      expect(holds(r.repo)).toEqual([]);
      expect(readFileSync(join(r.berth, "half.ts"), "utf8")).toBe(
        "half done\n",
      );
    }, 120_000);
  },
);
