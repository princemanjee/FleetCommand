// The small gaps left after the review of unread orders (task P30.SS1.SH1.T84): a message counts as read only once its
// text is out; a ledger that cannot be written holds an agent's turn open once and not for ever; the agent is still
// found after its session id changed; and dispatch, resume and the watcher do call what gives the messages.
// The same command on macOS and Windows: bun test test/p30-t84-unread-gaps.test.ts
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
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { buildArgv, findShipClass } from "../src/adapters.ts";
import { COMMANDER_ENV } from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { PROTOCOL_GENERATION } from "../src/herdr/types.ts";
import {
  claimMessage,
  giveUnread,
  inboxView,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import { inboxHookInstalled, runInboxHook } from "../src/inbox-hook.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { SESSION_EVENT } from "../src/native-session.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { resumeTask } from "../src/resume.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher, type WatchOptions } from "../src/watcher.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t84-")));
const home = join(base, "fleet-home");
const homeBefore = process.env.FLEET_HOME;
beforeAll(() => {
  process.env.FLEET_HOME = home;
});
afterAll(() => {
  if (homeBefore === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = homeBefore;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const mine = { [COMMANDER_ENV]: TASK };
let n = 0;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A commissioned repo with the Task's isolated copy. */
function withBerth(): { repo: string; berth: string } {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commission(repo, { fleetHome: home });
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  const berth = join(repo, ".fleet", "spacedock", `cmd-${TASK}`);
  git(repo, "worktree", "add", "-q", "-b", `fleet/cmd/${TASK}`, berth);
  writeFileSync(join(berth, "work.txt"), "built\n"); // a build Task with no change cannot report done
  git(berth, "add", "work.txt");
  git(berth, "commit", "-q", "-m", "work");
  return { repo, berth };
}

const deliveries = (repo: string) =>
  readLedger(ledgerPath(repo)).records.filter(
    (r) => r.kind === "inbox.delivered",
  );

const event = (name: string, more: Record<string, unknown> = {}) =>
  JSON.stringify({ hook_event_name: name, session_id: "s1", ...more });

const hook = (
  repo: string,
  stdin: string,
  o: Parameters<typeof runInboxHook>[2] = {},
) =>
  runInboxHook(
    stdin,
    { repo, task: TASK, harness: "claude-code" },
    { env: { ...mine, FLEET_HOME: home }, ...o },
  );

const listed = async (repo: string): Promise<string> => {
  const out: string[] = [];
  await runInboxCommand(["list", TASK, "--root", repo], {
    out: (l) => out.push(l),
    err: () => {},
    core: async () => {
      throw new Error("no core here");
    },
  });
  return out.join("\n");
};

/** Makes the ledger refuse every write, though it can be read, until the answer is called. */
function breakLedger(repo: string): () => void {
  chmodSync(ledgerPath(repo), 0o444);
  return () => chmodSync(ledgerPath(repo), 0o644);
}

const wakesFor = (repo: string) =>
  listPending(wakeQueuePaths(home)).filter(
    (w) => w.spacedock === basename(repo),
  );

describe("a message counts as read only once its text is out", () => {
  test("nothing is recorded while the hook prints, and it is recorded after", async () => {
    const { repo } = withBerth();
    await sendInbox(repo, TASK, "steer");
    let printed = "";
    await hook(repo, event("PostToolUse"), {
      print: (t) => {
        expect(deliveries(repo)).toEqual([]);
        printed = t;
      },
    });
    expect(printed).toContain("steer");
    expect(deliveries(repo)).toHaveLength(1);
    expect(await listed(repo)).toContain("read just now");
  });

  test("text that could not be printed is unread, and given at the very next step", async () => {
    const { repo } = withBerth();
    await sendInbox(repo, TASK, "steer");
    for (const e of ["PostToolUse", "Stop"]) {
      await hook(repo, event(e), {
        print: () => {
          throw new Error("EPIPE");
        },
      });
      expect(deliveries(repo)).toEqual([]);
      expect(await listed(repo)).toContain("not read yet");
    }
    expect(await hook(repo, event("PostToolUse"))).toContain("steer");
    expect(await hook(repo, event("PostToolUse"))).toBe("");
  });

  test("a hook stopped between the claim and the print leaves it in doubt: not read, and shown again", async () => {
    const { repo, berth } = withBerth();
    const r = await sendInbox(repo, TASK, "steer");
    claimMessage(repo, TASK, r.num, r.request);
    await expect(
      report(
        { state: "done", line: "x" },
        {
          ...{ cwd: berth, push: false, transcripts: null, heredocScan: null },
          ...{ pane: null, mirrorDir: null },
        },
      ),
    ).rejects.toThrow("steer");

    const two = await sendInbox(repo, TASK, "again");
    claimMessage(repo, TASK, two.num, two.request);
    expect(inboxView(repo, TASK)[1]?.deliveredAt).toBeNull();
    const out = JSON.parse(await hook(repo, event("Stop")));
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("again");
    expect(out.reason).toContain("may have reached you before");
    expect(await hook(repo, event("Stop"))).toBe("");
  });

  test("the program itself: a closed output leaves the message unread, an open one records it", async () => {
    const { repo, berth } = withBerth();
    await sendInbox(repo, TASK, "steer");
    const run = (stdout: "pipe" | number) =>
      spawnSync(
        process.execPath,
        [CLI, "inbox", "hook", "--repo", repo, "--task", TASK],
        {
          cwd: berth,
          input: event("PostToolUse"),
          encoding: "utf8",
          env: { ...process.env, ...mine },
          stdio: ["pipe", stdout, "pipe"],
          windowsHide: true,
        },
      );
    // An output opened for reading only refuses every write, as a closed one does.
    const shut = openSync(join(berth, "work.txt"), "r");
    run(shut);
    closeSync(shut);
    expect(deliveries(repo)).toEqual([]);
    expect(run("pipe").stdout).toContain("steer");
    expect(deliveries(repo)).toHaveLength(1);
  });
});

describe("a ledger that cannot be written", () => {
  test("given at the end of a turn: held open once, then it ends and the First Mate is woken once", async () => {
    const { repo } = withBerth();
    await sendInbox(repo, TASK, "steer");
    const mend = breakLedger(repo);
    const first = JSON.parse(await hook(repo, event("Stop")));
    expect(first.decision).toBe("block");
    expect(first.reason).toContain("steer");
    expect(wakesFor(repo)).toEqual([]);
    for (let i = 0; i < 3; i++)
      expect(await hook(repo, event("Stop"))).toBe("");
    const woken = wakesFor(repo);
    expect(woken).toHaveLength(1);
    expect(woken[0]).toMatchObject({ actor: TASK, state: "unread" });
    expect(woken[0]?.line).toContain("0001");
    // a cleared queue does not tell it again
    rmSync(wakeQueuePaths(home).dir, { recursive: true, force: true });
    expect(await hook(repo, event("Stop"))).toBe("");
    expect(wakesFor(repo)).toEqual([]);
    mend();
    expect(await listed(repo)).not.toContain("read just now");
  });

  test("given at a step: shown once more at the end of the turn, then it ends", async () => {
    const { repo } = withBerth();
    await sendInbox(repo, TASK, "steer");
    const mend = breakLedger(repo);
    expect(await hook(repo, event("PostToolUse"))).toContain("steer");
    expect(await hook(repo, event("PostToolUse"))).toBe("");
    expect(await hook(repo, event("Stop"))).toContain("steer");
    expect(await hook(repo, event("Stop"))).toBe("");
    expect(wakesFor(repo)).toHaveLength(1);
    mend();
  });

  test("a second message still holds the turn once of its own, without the first", async () => {
    const { repo } = withBerth();
    await sendInbox(repo, TASK, "one");
    let mend = breakLedger(repo);
    await hook(repo, event("Stop"));
    mend();
    await sendInbox(repo, TASK, "two");
    mend = breakLedger(repo);
    const out = await hook(repo, event("Stop"));
    expect(out).toContain("two");
    expect(out).not.toContain("supervisor: one");
    expect(await hook(repo, event("Stop"))).toBe("");
    mend();
  });

  test("a message that is in another machine's inbox too holds the turn once as well", async () => {
    const { repo } = withBerth();
    const r = await sendInbox(repo, TASK, "steer");
    await appendEvent(repo, {
      kind: "inbox.carried",
      data: { task: TASK, request: r.request, machine: "rog", there: 4 },
    });
    const mend = breakLedger(repo);
    expect(await hook(repo, event("PostToolUse"))).toBe("");
    expect(await hook(repo, event("Stop"))).toContain("steer");
    expect(await hook(repo, event("Stop"))).toBe("");
    expect(wakesFor(repo)).toHaveLength(1);
    mend();
  });

  test("once it can be written again, done still shows what was never proved read", async () => {
    const { repo } = withBerth();
    await sendInbox(repo, TASK, "steer");
    const mend = breakLedger(repo);
    await hook(repo, event("Stop"));
    await hook(repo, event("Stop"));
    mend();
    const again = await giveUnread(repo, TASK, "report", { doubtful: true });
    expect(again.nums).toEqual([1]);
    expect(await hook(repo, event("Stop"))).toBe("");
  });
});

describe("a session id that is not the recorded one", () => {
  const recorded = async () => {
    const b = withBerth();
    await appendEvent(b.repo, {
      kind: SESSION_EVENT,
      data: { task: TASK, class: "claude-code", session: "s1" },
    });
    await sendInbox(b.repo, TASK, "steer");
    return b;
  };
  const step = (more: Record<string, unknown>) =>
    event("PostToolUse", { session_id: "s2", ...more });

  /** The two sessions' files, the recorded one's with `lines`, last written `later` ms after the new one began. */
  const files = (lines: unknown[], later: number): string => {
    const dir = join(base, `sessions${n++}`);
    mkdirSync(dir);
    const own = join(dir, "s2.jsonl");
    writeFileSync(own, "{}\n");
    const old = join(dir, "s1.jsonl");
    writeFileSync(old, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    const at = new Date(Date.now() + later);
    utimesSync(old, at, at);
    return own;
  };
  const uses = {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "c1", name: "Bash" }] },
  };
  const answers = {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "c1" }] },
  };

  test("in the Task's isolated copy, or a folder in it, it is the agent", async () => {
    for (const sub of [".", "src"]) {
      const { repo, berth } = await recorded();
      mkdirSync(join(berth, "src"));
      expect(await hook(repo, step({ cwd: join(berth, sub) }))).toContain(
        "steer",
      );
    }
  });

  test("the folder the program was started in counts, wherever its shell went", async () => {
    const { repo, berth } = await recorded();
    const env = { ...mine, FLEET_HOME: home, CLAUDE_PROJECT_DIR: berth };
    expect(await hook(repo, step({ cwd: base }), { env })).toContain("steer");
  });

  test("anywhere else, or with no folder said, it is not", async () => {
    const { repo, berth } = await recorded();
    for (const cwd of [undefined, repo, `${berth}x`, join(base, "gone")])
      expect(await hook(repo, step({ cwd }))).toBe("");
    expect(inboxView(repo, TASK)[0]?.deliveredAt).toBeNull();
  });

  test("after /clear, with the recorded session at rest, it is the agent", async () => {
    const { repo, berth } = await recorded();
    const transcript_path = files([uses, answers], -60_000);
    expect(await hook(repo, step({ cwd: berth, transcript_path }))).toContain(
      "steer",
    );
  });

  test("a call left open by a stop long ago does not count once the owner wrote since", async () => {
    const { repo, berth } = await recorded();
    const said = { type: "user", message: { content: "go on" } };
    const transcript_path = files([uses, said], -60_000);
    expect(await hook(repo, step({ cwd: berth, transcript_path }))).toContain(
      "steer",
    );
  });

  test("a session the agent itself started from a command never takes them", async () => {
    const { repo, berth } = await recorded();
    // The agent waits for the command, or left it in the background and works on.
    for (const transcript_path of [
      files([uses], -1_000),
      files([uses, answers], 60_000),
    ])
      for (const e of ["PostToolUse", "Stop"])
        expect(
          await hook(
            repo,
            event(e, { session_id: "s2", cwd: berth, transcript_path }),
          ),
        ).toBe("");
    expect(await hook(repo, event("PostToolUse"))).toContain("steer");
  });
});

// ---- The wiring -------------------------------------------------------------------------------

/** A core with one agent, for a dispatch and a resume. */
function fakeCore() {
  let t: Terminal | undefined;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      if (method === "terminal.list")
        return { terminals: t === undefined ? [] : [t], machines: [] };
      if (method === "terminal.run") {
        t = {
          ...{ address: "t1", argv: params.argv, cwd: params.cwd },
          ...{ labels: params.labels, name: params.name, created_ms: 0 },
          ...{ state: "live", status: { state: "idle" } },
        } as unknown as Terminal;
        return t;
      }
      if (method === "terminal.get") return t;
      if (method === "terminal.read") return { text: "❯\n" };
      if (method === "terminal.send") return { started: true, turn: 0 };
      if (method === "terminal.rm") t = undefined;
      return {};
    }) as never,
  };
  return {
    client,
    lose: () => {
      t = undefined;
    },
  };
}

async function planned(): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
  git(repo, "add", ".gitignore");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo, { fleetHome: home });
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T90", parent: "S1", title: "B" });
  await acceptItem(repo, "T90", "it works"); // a running project, which the plan gate lets go on
  await addItem(repo, { level: "task", id: TASK, parent: "S1", title: "T" });
  return repo;
}

describe("the wiring", () => {
  test("dispatch writes the hook into the isolated copy, and resume writes it again when it is gone", async () => {
    const repo = await planned();
    const core = fakeCore();
    const ledger = { home: base, mirrorDir: null };
    const d = await dispatchTask(
      core.client,
      {
        ...{ task: TASK, repo, kind: "build", model: "haiku" },
        shipClass: findShipClass("claude-code"),
      },
      { home: base, ledger, sleep: async () => {} },
    );
    expect(inboxHookInstalled(d.berth.path)).toBe(true);
    const settings = join(d.berth.path, ".claude", "settings.local.json");
    const command = () =>
      JSON.parse(readFileSync(settings, "utf8"))
        .hooks.Stop.flatMap((g: { hooks: { command: string }[] }) =>
          g.hooks.map((h) => h.command),
        )
        .filter((c: string) => c.includes("inbox hook"));
    expect(command()).toHaveLength(1);
    expect(command()[0]).toContain(`--task ${TASK}`);

    core.lose();
    rmSync(settings);
    expect(inboxHookInstalled(d.berth.path)).toBe(false);
    await resumeTask(
      core.client,
      { task: TASK, repo },
      {
        ...{ home: base, ledger },
        launch: async (_c, cls, o) => {
          // It is there before the program starts, which reads its settings once.
          expect(inboxHookInstalled(d.berth.path)).toBe(true);
          buildArgv(cls, o);
          return {
            ...{ address: "t2", class: cls.name, answered: [] },
            terminal: {} as Terminal,
          };
        },
      },
    );
    expect(command()).toHaveLength(1);
  });

  test("the watcher wakes the First Mate for a message a working agent has not read for 10 minutes", async () => {
    const { repo } = withBerth();
    const fleetHome = join(base, `watch-home${n++}`);
    registerSpacedock({ fleetHome, spacedock: { name: "dock", path: repo } });
    const sent = await sendInbox(repo, TASK, "steer");
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    writeFileSync(
      sent.file,
      readFileSync(sent.file, "utf8").replace(/^sent: .*$/m, `sent: ${old}`),
    );
    // A core that answers over its socket: one agent, mid-turn.
    const agent = {
      ...{ address: "t9", state: "running", status: { state: "working" } },
      ...{ created_ms: 0, labels: { "fleet.role": "commander" } },
    };
    const server = net.createServer((s) => {
      s.on("error", () => {});
      let had = "";
      s.on("data", (d) => {
        had += d;
        const lines = had.split("\n");
        had = lines.pop() as string;
        for (const l of lines) {
          const { id, method } = JSON.parse(l);
          const result =
            method === "terminal.list"
              ? { terminals: [agent] }
              : method === "terminal.read"
                ? { text: "✻ Doing… (1m 28s · esc to interrupt)\n❯ \n" }
                : { generation: PROTOCOL_GENERATION };
          s.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
        }
      });
    });
    const at =
      process.platform === "win32"
        ? `\\\\.\\pipe\\fc-t84-${process.pid}`
        : join("/tmp", `fc-t84-${process.pid}.sock`);
    await new Promise<void>((ready) => server.listen(at, ready));
    const stop = new AbortController();
    const off: Partial<WatchOptions> = {
      ...{ verifyMs: null, landMs: null, monitorMs: null, clonesMs: null },
      ...{ rosterMs: null, presenceMs: null, berthPushMs: null },
      ...{ providerMs: null, routeMs: null, memoryMs: null, kernelMs: null },
      ...{ macSecurityMs: null, brandMs: null, servicesMs: null },
      ...{ budgetCheckMs: null, quotaCheckMs: null, supervisorMs: null },
      ...{ nudgePollMs: null, chatPollMs: null, unblockMs: null },
      ...{ homePullMs: null, answerMs: null, sweepMs: null, loopsMs: null },
      ...{ directorMs: null, fleetMainMs: null, sleepAfterMs: null },
      ...{ liveFeed: null, deltaSync: null, staleScanMs: 3_600_000 },
    };
    const said: string[] = [];
    const watching = runWatcher({
      ...off,
      ...{ fleetHome, pollMs: 20, inboxMs: 50, signal: stop.signal },
      connect: { env: { HC_SOCKET: at } },
      log: (l) => said.push(l),
    });
    try {
      const end = Date.now() + 10_000;
      const wakes = () => listPending(wakeQueuePaths(fleetHome));
      while (wakes().length === 0 && Date.now() < end) await Bun.sleep(50);
      if (wakes().length === 0) throw new Error([...new Set(said)].join("\n"));
      expect(wakes()).toHaveLength(1);
      expect(wakes()[0]).toMatchObject({
        actor: TASK,
        reason: "unread-message",
      });
      expect(wakes()[0]?.line).toContain("0001");
    } finally {
      stop.abort();
      await watching;
      server.close();
    }
  });

  test("only the end of a turn shows a message in doubt again, never a step", async () => {
    const { repo } = withBerth();
    const r = await sendInbox(repo, TASK, "lost?");
    claimMessage(repo, TASK, r.num, r.request);
    await sendInbox(repo, TASK, "new");
    const step = await hook(repo, event("PostToolUse"));
    expect(step).toContain("new");
    expect(step).not.toContain("lost?");
    expect(await hook(repo, event("Stop"))).toContain("lost?");
  });

  test("18,000 characters of orders are split over steps, each whole", async () => {
    const { repo } = withBerth();
    const lines = Array.from({ length: 38 }, (_, i) =>
      `order ${i} `.padEnd(480, "x"),
    );
    for (const l of lines) await sendInbox(repo, TASK, l);
    const got: string[] = [];
    for (let o = "x"; o !== ""; ) {
      o = await hook(repo, event("PostToolUse"));
      if (o === "") break;
      const a = JSON.parse(o);
      // Claude Code cuts each of the two at 10,000, seen with a real agent on 26 Dec 2026.
      expect(a.systemMessage.length).toBeLessThan(10_000);
      expect(a.hookSpecificOutput.additionalContext.length).toBeLessThan(
        10_000,
      );
      got.push(a.hookSpecificOutput.additionalContext);
    }
    expect(got.length).toBeGreaterThan(1);
    expect(lines.filter((l) => !got.join("\n").includes(l))).toEqual([]);
  });
});
