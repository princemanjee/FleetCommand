// Task P16.SS3.SH1.T1: `fleetctl teleport <task> --to <sector>`. Two Sectors are simulated in
// temporary folders: a source repo and a target clone of the same bare origin, each with its own
// home, ledger and fake herdr-core. The target's half runs the real `checkTarget` and
// `arriveTask` (with the real resume and a fake program), so the test sees the Berth made from
// the pushed branch and the program started into the copied session.
// Cross-OS path rewriting is in test/teleport-paths.test.ts.
// The same command on macOS and Windows: bun test test/teleport.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildArgv,
  type LaunchOptions,
  SHIP_CLASSES,
} from "../src/adapters.ts";
import { getBerth, listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { type ResumeDeps, resumeTask } from "../src/resume.ts";
import {
  arriveTask,
  checkTarget,
  type TargetDeps,
  type TargetLink,
  TELEPORT_EVENT,
  TeleportError,
  teleportTask,
} from "../src/teleport.ts";
import { runTeleportCommand, sectorLink } from "../src/teleport-cli.ts";
import { claudeProjectFolder } from "../src/teleport-paths.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-teleport-")));
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const ID = "11111111-2222-3333-4444-555555555555";
const SPACEDOCK = "dock";
const SOURCE = "mac";
const TARGET = "pc";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function setUser(repo: string): void {
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "core.hooksPath", "no-hooks");
  // The same bytes on every machine, whatever the global autocrlf.
  git(repo, "config", "core.autocrlf", "false");
}

/** A fake herdr-core: terminals, interrupts, messages typed, kills. */
function core(initial: Terminal[] = []) {
  let terminals = [...initial];
  const interrupts: string[] = [];
  const sent: { terminal: string; text: string }[] = [];
  // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
  const call = async (method: string, params: any): Promise<any> => {
    switch (method) {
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
        return terminals.find((t) => t.address === params.terminal);
      case "terminal.interrupt": {
        interrupts.push(params.terminal);
        const t = terminals.find((x) => x.address === params.terminal);
        if (t !== undefined)
          (t as { status?: { state: string } }).status = { state: "idle" };
        return { outcome: "stopped" };
      }
      case "terminal.send":
        sent.push({ terminal: params.terminal, text: params.text });
        return {};
      case "terminal.kill": {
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
  return {
    client: { call } as never,
    add: (t: Terminal) => terminals.push(t),
    left: () => terminals,
    interrupts,
    sent,
  };
}

function liveCommander(berth: string): Terminal {
  return {
    address: "t1",
    argv: ["claude"],
    cols: 200,
    created_ms: 0,
    cwd: berth,
    name: "cmd-t1",
    labels: { "fleet.task": TASK, "fleet.spacedock": SPACEDOCK },
    rows: 120,
    screen: "exact",
    state: "live",
    status: { state: "working" },
  } as unknown as Terminal;
}

/** The fake program on the target: records the argument list launchAgent would start. */
function fakeLaunch(c: ReturnType<typeof core>) {
  const runs: { argv: string[]; opts: LaunchOptions }[] = [];
  const launch: ResumeDeps["launch"] = async (_client, cls, opts) => {
    const argv = buildArgv(cls, opts);
    runs.push({ argv, opts });
    const address = `p${runs.length}`;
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
    } as unknown as Terminal;
    c.add(t);
    return { address, class: cls.name, terminal: t, answered: [] };
  };
  return { runs, launch };
}

let n = 0;
interface World {
  sourceRepo: string;
  sourceHome: string;
  sourceBerth: string;
  sourceLedger: { home: string; mirrorDir: null };
  targetRepo: string;
  targetHome: string;
  targetLedger: { home: string; mirrorDir: null };
  origin: string;
  sessionFile: string;
  src: ReturnType<typeof core>;
  dst: ReturnType<typeof core>;
  launches: ReturnType<typeof fakeLaunch>;
  targetDeps: TargetDeps;
  link: TargetLink & { calls: string[] };
}

/** Two Sectors: a dispatched Task with a recorded session on the source, a clean clone on the target. */
async function world(
  o: {
    cls?: string;
    targetDeps?: Partial<TargetDeps>;
    sessionAfter?: boolean;
  } = {},
): Promise<World> {
  const root = join(base, `w${n++}`);
  const origin = join(root, "origin.git");
  mkdirSync(origin, { recursive: true });
  git(origin, "init", "-q", "--bare", "-b", "main");
  const sourceRepo = join(root, "source", SPACEDOCK);
  mkdirSync(sourceRepo, { recursive: true });
  git(sourceRepo, "init", "-q", "-b", "main");
  setUser(sourceRepo);
  writeFileSync(join(sourceRepo, "a.txt"), "a\n");
  writeFileSync(join(sourceRepo, ".gitignore"), ".fleet/\n");
  git(sourceRepo, "add", ".");
  git(sourceRepo, "commit", "-q", "-m", "init");
  git(sourceRepo, "remote", "add", "origin", origin);
  git(sourceRepo, "push", "-q", "origin", "main");
  commission(sourceRepo);
  const targetRepo = join(root, "target", SPACEDOCK);
  mkdirSync(dirname(targetRepo), { recursive: true });
  git(
    dirname(targetRepo),
    "clone",
    "-q",
    "-c",
    "core.autocrlf=false",
    origin,
    SPACEDOCK,
  );
  setUser(targetRepo);
  commission(targetRepo);

  const sourceHome = join(root, "source-home");
  const targetHome = join(root, "target-home");
  mkdirSync(sourceHome, { recursive: true });
  mkdirSync(targetHome, { recursive: true });
  const sourceLedger = { home: sourceHome, mirrorDir: null };
  const targetLedger = { home: targetHome, mirrorDir: null };

  const { berth } = getBerth(sourceRepo, TASK);
  setUser(berth.path);
  writeFileSync(join(berth.path, "work.txt"), "committed work\n");
  git(berth.path, "add", "work.txt");
  git(berth.path, "commit", "-q", "-m", "work");
  // Not committed: teleport must commit it before it pushes.
  writeFileSync(join(berth.path, "draft.txt"), "uncommitted work\n");
  const cls = o.cls ?? "claude-code";
  // A real dispatch writes its `ship.session` just before its `ship.dispatch` (seen on the real
  // machines, task P16.SS3.SH1.T2); a resume writes a new one after it (`sessionAfter`).
  const session = () =>
    appendEvent(
      sourceRepo,
      {
        kind: "ship.session",
        data: {
          task: TASK,
          class: cls,
          session: ID,
          berth: berth.path,
          sector: SOURCE,
          model: "haiku",
        },
      },
      sourceLedger,
    );
  if (o.sessionAfter !== true) await session();
  await appendEvent(
    sourceRepo,
    {
      kind: DISPATCH_EVENT,
      data: {
        task: TASK,
        spacedock: SPACEDOCK,
        class: cls,
        kind: "build",
        terminal: "t1",
        name: "cmd-t1",
        berth: berth.path,
        branch: `fleet/cmd/${TASK}`,
        space: SPACEDOCK,
        tab: "dock-T1",
        model: "haiku",
        machine: SOURCE,
      },
    },
    sourceLedger,
  );
  if (o.sessionAfter === true) await session();
  const dir = join(
    sourceHome,
    ".claude",
    "projects",
    claudeProjectFolder(berth.path),
  );
  mkdirSync(dir, { recursive: true });
  const sessionFile = join(dir, `${ID}.jsonl`);
  writeFileSync(
    sessionFile,
    `${JSON.stringify({ type: "user", cwd: berth.path, message: { content: "remember the word teal" } })}\n${JSON.stringify({ type: "assistant", cwd: berth.path, message: { id: "m1", content: [{ type: "tool_use", input: { file_path: join(berth.path, "work.txt") } }] } })}\n`,
  );

  const src = core([liveCommander(berth.path)]);
  const dst = core();
  const launches = fakeLaunch(dst);
  const targetDeps: TargetDeps = {
    home: targetHome,
    machine: TARGET,
    ledger: targetLedger,
    probe: () => "2.1.0 (Claude Code)",
    spacedocks: () => [{ name: SPACEDOCK, path: targetRepo, exists: true }],
    disk: { read: () => null },
    ...o.targetDeps,
  };
  const calls: string[] = [];
  const link: World["link"] = {
    calls,
    check: async (i) => {
      calls.push("check");
      return checkTarget(i, targetDeps);
    },
    putFile: async (local, remote) => {
      calls.push("putFile");
      mkdirSync(dirname(remote), { recursive: true });
      copyFileSync(local, remote);
    },
    arrive: async (i) => {
      calls.push("arrive");
      return arriveTask(dst.client, i, {
        ...targetDeps,
        resumeDeps: {
          home: targetHome,
          ledger: targetLedger,
          machine: TARGET,
          launch: launches.launch,
          preflight: { machine: TARGET },
        },
      });
    },
  };
  return {
    sourceRepo,
    sourceHome,
    sourceBerth: berth.path,
    sourceLedger,
    targetRepo,
    targetHome,
    targetLedger,
    origin,
    sessionFile,
    src,
    dst,
    launches,
    targetDeps,
    link,
  };
}

function teleport(w: World, extra: Record<string, unknown> = {}) {
  return teleportTask(
    w.src.client,
    { task: TASK, repo: w.sourceRepo, to: TARGET },
    {
      home: w.sourceHome,
      machine: SOURCE,
      ledger: w.sourceLedger,
      preflight: { machine: SOURCE },
      link: w.link,
      sleep: async () => {},
      makeId: () => "tp-1",
      ...extra,
    },
  );
}

const recordsOf = (repo: string, home: string) =>
  readLedger(ledgerPath(repo, { home })).records;
const teleports = (repo: string, home: string) =>
  recordsOf(repo, home)
    .filter((r) => r.kind === TELEPORT_EVENT)
    .map((r) => r.data?.stage);

describe("fleetctl teleport", () => {
  test("moves the Task: branch pushed, session copied with its paths rewritten, resumed on the target, source torn down", async () => {
    const w = await world();
    const r = await teleport(w);
    expect(r.outcome).toBe("moved");
    expect(r.stages).toEqual([
      "checked",
      "frozen",
      "copied",
      "arrived",
      "done",
    ]);
    expect(r.how).toBe("resume");

    // Freeze: interrupted, the uncommitted draft committed, the branch on origin.
    expect(w.src.interrupts).toEqual(["t1"]);
    const files = git(w.origin, "ls-tree", "--name-only", `fleet/cmd/${TASK}`);
    expect(files.split("\n")).toEqual(
      expect.arrayContaining(["work.txt", "draft.txt"]),
    );

    // The target's Berth holds that branch.
    const targetBerth = r.berth as string;
    expect(readFileSync(join(targetBerth, "draft.txt"), "utf8")).toBe(
      "uncommitted work\n",
    );

    // The session went to the target's Claude project folder for the target Berth, its paths moved.
    const copied = join(
      w.targetHome,
      ".claude",
      "projects",
      claudeProjectFolder(targetBerth),
      `${ID}.jsonl`,
    );
    const lines = readFileSync(copied, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines[0].cwd).toBe(targetBerth);
    expect(lines[0].message.content).toBe("remember the word teal");
    expect(lines[1].message.content[0].input.file_path).toBe(
      join(targetBerth, "work.txt"),
    );

    // Resumed on the target into that session, in the target Berth, with the dispatch's labels.
    expect(w.launches.runs).toHaveLength(1);
    const run = w.launches.runs[0] as (typeof w.launches.runs)[number];
    // The owner's global instructions are off on a resume too (task P29.SS5.SH1.T1).
    expect(run.argv).toEqual([
      "claude",
      "--resume",
      ID,
      "--model",
      "haiku",
      "--setting-sources",
      "project,local",
      "--settings",
      expect.any(String),
    ]);
    expect(run.opts.cwd).toBe(targetBerth);
    expect(run.opts.labels).toMatchObject({
      "fleet.task": TASK,
      "fleet.spacedock": SPACEDOCK,
    });

    // The source: terminal gone, Berth returned, the branch kept.
    expect(w.src.left()).toEqual([]);
    const sb = listBerths(w.sourceRepo).find((b) => b.task === TASK);
    expect(sb?.state).toBe("free");
    expect(
      git(w.sourceRepo, "branch", "--list", `fleet/cmd/${TASK}`),
    ).toContain(`fleet/cmd/${TASK}`);

    // Both ledgers.
    expect(teleports(w.sourceRepo, w.sourceHome)).toEqual([
      "checked",
      "frozen",
      "copied",
      "arrived",
      "done",
    ]);
    const kinds = recordsOf(w.targetRepo, w.targetHome).map((x) => x.kind);
    expect(kinds).toEqual([
      DISPATCH_EVENT,
      "ship.session",
      "ship.resume",
      TELEPORT_EVENT,
    ]);
  });

  test("a session recorded after the dispatch (a resumed Task) moves too", async () => {
    const w = await world({ sessionAfter: true });
    const r = await teleport(w);
    expect(r.outcome).toBe("moved");
    expect(r.how).toBe("resume");
  });

  test("a repeated teleport changes nothing", async () => {
    const w = await world();
    await teleport(w);
    const sourceBefore = recordsOf(w.sourceRepo, w.sourceHome).length;
    const targetBefore = recordsOf(w.targetRepo, w.targetHome).length;
    const callsBefore = w.link.calls.length;
    const again = await teleport(w, { makeId: () => "tp-2" });
    expect(again.outcome).toBe("already");
    expect(again.to).toBe(TARGET);
    expect(again.warnings[0]).toContain("already teleported to pc");
    expect(again.stages).toEqual([]);
    expect(recordsOf(w.sourceRepo, w.sourceHome)).toHaveLength(sourceBefore);
    expect(recordsOf(w.targetRepo, w.targetHome)).toHaveLength(targetBefore);
    expect(w.link.calls.length).toBe(callsBefore);
    expect(w.launches.runs).toHaveLength(1);
  });

  test("the target's arrive takes an id once: a second arrival with it starts nothing", async () => {
    const w = await world();
    await teleport(w);
    const before = recordsOf(w.targetRepo, w.targetHome).length;
    const again = await w.link.arrive({
      task: TASK,
      spacedock: SPACEDOCK,
      id: "tp-1",
      from: SOURCE,
      dispatch: {},
      session: { class: "claude-code", session: ID },
    });
    expect(again.already).toBe(true);
    expect(again.terminal).toBe("p1");
    expect(w.launches.runs).toHaveLength(1);
    expect(recordsOf(w.targetRepo, w.targetHome)).toHaveLength(before);
  });

  test("a target without the Ship Class is refused before anything moves", async () => {
    const w = await world({ targetDeps: { probe: () => null } });
    const head = git(w.sourceBerth, "rev-parse", "HEAD");
    let caught: unknown;
    try {
      await teleport(w);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(TeleportError);
    const e = caught as TeleportError;
    expect(e.stage).toBe("refused");
    expect(e.message).toContain("pc lacks the Ship Class claude-code");
    // Nothing moved: not interrupted, nothing committed or pushed, nothing copied or started.
    expect(w.src.interrupts).toEqual([]);
    expect(git(w.sourceBerth, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(w.sourceBerth, "draft.txt"))).toBe(true);
    expect(git(w.origin, "branch", "--list", `fleet/cmd/${TASK}`)).toBe("");
    expect(w.link.calls).toEqual(["check"]);
    expect(existsSync(join(w.targetHome, ".claude"))).toBe(false);
    expect(w.src.left().map((t) => t.state)).toEqual(["live"]);
    expect(teleports(w.sourceRepo, w.sourceHome)).toEqual(["refused"]);
  });

  test("a target whose disk is below the floor is refused before anything moves", async () => {
    const w = await world({
      targetDeps: {
        disk: {
          minFreeGb: 20,
          read: (p) => ({
            path: p,
            volume: "W:",
            freeBytes: 1024 ** 3,
            totalBytes: 100 * 1024 ** 3,
            freeGb: 1,
            totalGb: 100,
          }),
        },
      },
    });
    await expect(teleport(w)).rejects.toThrow(/below|floor|free/);
    expect(w.src.interrupts).toEqual([]);
  });

  test("a Ship Class whose session is not one file (opencode) is refused before the target is asked", async () => {
    const w = await world({ cls: "opencode" });
    await expect(teleport(w)).rejects.toThrow(/not one file/);
    expect(w.link.calls).toEqual([]);
    expect(w.src.interrupts).toEqual([]);
  });

  for (const [cls, server] of [
    ["openclaw", "the OpenClaw gateway"],
    ["agent-zero", "the Agent Zero server"],
  ] as const)
    test(`an ACP program that keeps sessions on a server (${cls}) is refused before anything moves, with the reason`, async () => {
      const w = await world({ cls });
      await expect(teleport(w)).rejects.toThrow(
        `T1 was not teleported: ${cls} keeps its sessions on ${server}, a server that does not move with the Berth`,
      );
      expect(w.link.calls).toEqual([]);
      expect(w.src.interrupts).toEqual([]);
      expect(w.src.left().map((t) => t.state)).toEqual(["live"]);
      const refused = recordsOf(w.sourceRepo, w.sourceHome).filter(
        (r) => r.kind === TELEPORT_EVENT,
      );
      expect(refused.map((r) => r.data?.stage)).toEqual(["refused"]);
      expect(String(refused[0]?.data?.reason)).toContain(server);
    });

  test("an ACP program whose session store is not known yet (hermes) is refused before anything moves", async () => {
    const w = await world({ cls: "hermes" });
    await expect(teleport(w)).rejects.toThrow(
      "where hermes keeps its sessions is not known yet",
    );
    expect(w.link.calls).toEqual([]);
    expect(w.src.interrupts).toEqual([]);
  });

  test("an ACP program that keeps each session in a file (acp-fake) moves: its session file copied, resumed with session/load on the target", async () => {
    const saved = process.env.FAKE_ACP_STORE;
    delete process.env.FAKE_ACP_STORE;
    try {
      const w = await world({ cls: "acp-fake" });
      const store = join(w.sourceHome, ".fleet-fake-acp", "sessions");
      mkdirSync(store, { recursive: true });
      writeFileSync(
        join(store, `${ID}.jsonl`),
        `${JSON.stringify({ type: "session", id: ID, cwd: w.sourceBerth })}\n${JSON.stringify({ type: "user", text: "remember the word teal" })}\n${JSON.stringify({ type: "assistant", text: "fake answer: remember the word teal" })}\n`,
      );
      const r = await teleport(w);
      expect(r.outcome).toBe("moved");
      expect(r.how).toBe("resume");
      const targetBerth = r.berth as string;
      const copied = readFileSync(
        join(w.targetHome, ".fleet-fake-acp", "sessions", `${ID}.jsonl`),
        "utf8",
      )
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      expect(copied[0].cwd).toBe(targetBerth);
      expect(copied[1].text).toBe("remember the word teal");
      expect(w.launches.runs).toHaveLength(1);
      expect(w.launches.runs[0]?.opts.extraArgs).toEqual(
        expect.arrayContaining(["--session", ID]),
      );
    } finally {
      if (saved !== undefined) process.env.FAKE_ACP_STORE = saved;
    }
  });

  test("an arrival that fails is recorded, the source stays stopped (never two Sectors), and the next run finishes under the same id", async () => {
    const w = await world();
    const real = w.link.arrive;
    let fails = 1;
    w.link.arrive = async (i) => {
      if (fails-- > 0) throw new Error("pc is unreachable");
      return real(i);
    };
    await expect(teleport(w)).rejects.toThrow(
      /pc is unreachable.*stays stopped.*run fleetctl teleport T1 --to pc again/,
    );
    expect(teleports(w.sourceRepo, w.sourceHome)).toEqual([
      "checked",
      "frozen",
      "copied",
      "failed",
    ]);
    // Not told to carry on: the target might have started it. Not torn down either.
    expect(w.src.sent).toEqual([]);
    expect(w.src.left().map((t) => t.state)).toEqual(["live"]);
    expect(w.launches.runs).toHaveLength(0);

    const r = await teleport(w, { makeId: () => "tp-other" });
    expect(r.outcome).toBe("moved");
    expect(r.id).toBe("tp-1");
    expect(w.launches.runs).toHaveLength(1);
    expect(w.src.left()).toEqual([]);
  });

  test("an arrival whose answer was lost after the target took it: the next run starts nothing new and tears the source down", async () => {
    const w = await world();
    const real = w.link.arrive;
    let lose = 1;
    w.link.arrive = async (i) => {
      const r = await real(i);
      if (lose-- > 0) throw new Error("connection lost");
      return r;
    };
    await expect(teleport(w)).rejects.toThrow(/connection lost/);
    expect(w.launches.runs).toHaveLength(1);
    expect(w.src.sent).toEqual([]);
    expect(w.src.left().map((t) => t.state)).toEqual(["live"]);

    const interruptsBefore = w.src.interrupts.length;
    const r = await teleport(w);
    expect(r.outcome).toBe("moved");
    expect(r.id).toBe("tp-1");
    // The target said it had arrived: no freeze, no copy, no second start.
    expect(w.src.interrupts).toHaveLength(interruptsBefore);
    expect(w.launches.runs).toHaveLength(1);
    expect(w.src.left()).toEqual([]);
    expect(teleports(w.sourceRepo, w.sourceHome).slice(-2)).toEqual([
      "arrived",
      "done",
    ]);
  });

  test("resume on the source refuses a Task that was teleported away", async () => {
    const w = await world();
    await teleport(w);
    await expect(
      resumeTask(
        w.src.client,
        { task: TASK, repo: w.sourceRepo },
        { home: w.sourceHome, ledger: w.sourceLedger, machine: SOURCE },
      ),
    ).rejects.toThrow(/teleported to pc: resume it there/);
  });

  test("teleport to the Sector it already runs on is refused", async () => {
    const w = await world();
    await expect(
      teleportTask(
        w.src.client,
        { task: TASK, repo: w.sourceRepo, to: SOURCE },
        { home: w.sourceHome, machine: SOURCE, link: w.link },
      ),
    ).rejects.toThrow(/already runs on mac/);
  });
});

describe("fleetctl teleport (command line)", () => {
  test("teleport check prints the target's answer as one JSON line", async () => {
    const w = await world();
    const out: string[] = [];
    const code = await runTeleportCommand(
      [
        "check",
        "--task",
        TASK,
        "--spacedock",
        SPACEDOCK,
        "--class",
        "claude-code",
        "--id",
        "x",
      ],
      {
        out: (l) => out.push(l),
        err: () => {},
        target: w.targetDeps,
      },
    );
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0] as string)).toMatchObject({
      ok: true,
      sector: TARGET,
    });
  });

  test("without --to, or with an unknown option, it prints the usage", async () => {
    for (const args of [[TASK], [TASK, "--to"], [TASK, "--bogus", "x"]]) {
      const err: string[] = [];
      const code = await runTeleportCommand(args, {
        out: () => {},
        err: (l) => err.push(l),
      });
      expect(code).toBe(1);
      expect(err.join("\n")).toContain("Usage: fleetctl teleport");
    }
  });

  test("the sector link runs the target's fleetctl through machine exec and reads its JSON", async () => {
    const seen: { argv: string[]; on: string; input?: string }[] = [];
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: async (_m: string, p: any) => {
        seen.push({
          argv: p.argv,
          on: p.on,
          ...(p.input === undefined
            ? {}
            : { input: Buffer.from(p.input, "base64").toString("utf8") }),
        });
        const reply =
          p.argv[2] === "check"
            ? { ok: false, problems: ["pc lacks the Ship Class claude-code"] }
            : null;
        return reply === null
          ? {
              code: 1,
              ms: 1,
              stdout: "",
              stderr: Buffer.from(
                JSON.stringify({
                  error: { kind: "fetch", message: "no branch" },
                }),
              ).toString("base64"),
              timed_out: false,
              truncated: false,
            }
          : {
              code: 0,
              ms: 1,
              stdout: Buffer.from(`noise\n${JSON.stringify(reply)}\n`).toString(
                "base64",
              ),
              stderr: "",
              timed_out: false,
              truncated: false,
            };
      },
    } as never;
    const link = sectorLink(client, TARGET);
    const c = await link.check({
      task: TASK,
      spacedock: SPACEDOCK,
      class: "claude-code",
      id: "x",
      model: "haiku",
    });
    expect(c.ok).toBe(false);
    expect(seen[0]).toEqual({
      argv: [
        "fleetctl",
        "teleport",
        "check",
        "--task",
        TASK,
        "--spacedock",
        SPACEDOCK,
        "--class",
        "claude-code",
        "--id",
        "x",
        "--model",
        "haiku",
      ],
      on: TARGET,
    });
    await expect(
      link.arrive({
        task: TASK,
        spacedock: SPACEDOCK,
        id: "x",
        from: SOURCE,
        dispatch: {},
        session: { class: "claude-code", session: ID },
      }),
    ).rejects.toThrow("pc: no branch");
    expect(seen[1]?.argv).toEqual(["fleetctl", "teleport", "arrive"]);
    expect(JSON.parse(seen[1]?.input as string).id).toBe("x");
  });
});

describe("checkTarget", () => {
  test("a spacedock not registered on the target is refused", async () => {
    const w = await world({ targetDeps: { spacedocks: () => [] } });
    const c = checkTarget(
      { task: TASK, spacedock: SPACEDOCK, class: "claude-code", id: "x" },
      w.targetDeps,
    );
    expect(c.ok).toBe(false);
    expect(c.problems.join(" ")).toContain("not registered on pc");
  });

  test("an in-use Berth for the Task on the target is refused", async () => {
    const w = await world();
    getBerth(w.targetRepo, TASK, { home: w.targetHome });
    const c = checkTarget(
      { task: TASK, spacedock: SPACEDOCK, class: "claude-code", id: "x" },
      w.targetDeps,
    );
    expect(c.ok).toBe(false);
    expect(c.problems.join(" ")).toContain("already has an in-use Berth");
  });

  test("a local model route is refused", async () => {
    const w = await world();
    const c = checkTarget(
      {
        task: TASK,
        spacedock: SPACEDOCK,
        class: "claude-code",
        id: "x",
        model: "omniroute/qwen3-coder",
      },
      w.targetDeps,
    );
    expect(c.problems.join(" ")).toContain("local model route");
  });

  test("a ready target names the Berth the Task will have", async () => {
    const w = await world();
    const c = checkTarget(
      { task: TASK, spacedock: SPACEDOCK, class: "claude-code", id: "x" },
      w.targetDeps,
    );
    expect(c).toMatchObject({ ok: true, problems: [], sector: TARGET });
    expect(c.berth?.endsWith(`cmd-${TASK}`)).toBe(true);
    expect(SHIP_CLASSES.some((s) => s.name === "claude-code")).toBe(true);
  });
});
