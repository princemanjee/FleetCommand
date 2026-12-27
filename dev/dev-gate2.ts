// `fleetctl dev gate 2` (plan task 60): the phase 2 gate as a command. In a private herdr-core
// the gate runs what the First Mate and its crew do on a big Ship: the First Mate launches a
// Ship with three Tasks (so it has a Captain), the Captain starts, two Commanders are
// dispatched, one of them sends a Fighter flown by a Lieutenant at a Target, and the Ship's
// status report is read back from the ledger. Then the two timing checks: the First Mate spends
// no turn while the crew only reports routine progress (the zero-token window), and a Commander
// that reports `blocked` makes the watcher wake the First Mate within ten seconds.
//
// Everything runs on a private core the gate starts and stops (the default session, the core in
// use, is never touched) with FLEET_HOME at a temporary folder, a scratch repository and the
// stand-in harness of gate 1 as the First Mate, Captain, Commanders and Lieutenant, so a run
// costs no model tokens. One PASS or FAIL line is printed per step. The ten-minute window with
// the real First Mate is `fleetctl dev zero-token`; this gate's window is short (`--window`).
// The steps call the commands as subprocesses of this same program, so the output is the same in
// PowerShell, Git Bash and zsh; only the launches that need the stand-in class are in-process.
// Standard library only.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { closeAgent, launchAgent } from "../src/adapters.ts";
import { readBridgeLog } from "../src/bridge-log.ts";
import { ROLE_CAPTAIN, startCaptain } from "../src/captain.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { launchFighter } from "../src/fighter.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import { selfCommand } from "../src/self-command.ts";
import { shipStatusRecords } from "../src/ship-report.ts";
import { FIRST_MATE_ROLE, ROLE_LABEL } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import {
  firstLine,
  type GateCore,
  standInClass,
  startCore,
} from "./dev-gate.ts";
import { commitGateWork, gateDone } from "./gate-work.ts";

export const GATE2_USAGE = "Usage: fleetctl dev gate 2 [--window <seconds>]";

/** The zero-turn window of the gate, in seconds; the acceptance run uses `dev zero-token`. */
export const DEFAULT_GATE2_WINDOW = 12;
/** How long a blocked Commander may take to wake the First Mate. */
export const WAKE_LIMIT_MS = 10_000;
/** How long the gate waits for a launched agent to become idle, before slack. */
export const GATE_READY_TIMEOUT_MS = 40_000;
/** How long the gate waits for a Fighter to be accepted, before slack. */
export const GATE_FIGHTER_ACCEPT_MS = 40_000;

/**
 * The factor the time limits of the gates are stretched by: 1 for the acceptance run, more
 * when `FLEET_GATE_SLACK` says the machine is shared (the tests set it, so a busy machine
 * cannot fail a gate for being slow; a wake that never comes still fails). It stretches the
 * wake limit, the launch waits and the Fighter's accept wait; the zero-turn window is a
 * measurement of the product and is not stretched.
 */
export function gateSlack(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.FLEET_GATE_SLACK);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

const SHIP = "E1.F1.S1";
const T1 = "E1.F1.S1.T1";
const T2 = "E1.F1.S1.T2";
const T3 = "E1.F1.S1.T3";
const TARGET = "E1.F1.S1.T1.I1";
const PLATFORM = process.platform as Platform;

/** The plan the gate stores: a Planet, a Space Station, a Ship of three Tasks and one Target. */
const SAMPLE_PLAN = {
  title: "Gate 2 sample",
  project: "gate",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    ["E1", "epic", null, "Gate"],
    ["E1.F1", "feature", "E1", "Gate"],
    [SHIP, "sprint", "E1.F1", "Gate"],
    [T1, "task", SHIP, "First"],
    [T2, "task", SHIP, "Second"],
    [T3, "task", SHIP, "Third"],
    [TARGET, "item", T1, "Say ready"],
    // Work already done, in a Ship of its own: a running project, which the plan gate lets go on (P30.SS1.SH1.T40).
    ["E1.F1.S0", "sprint", "E1.F1", "Before the gate"],
    ["E1.F1.S0.T1", "task", "E1.F1.S0", "Built before"],
  ].map(([id, level, parent, title], n) => ({
    id,
    level,
    parent,
    title,
    status: id === "E1.F1.S0.T1" ? "done" : "backlog",
    desc:
      level === "item"
        ? "Reply with the single word ready.\nFiles: a.txt"
        : "This is a gate run. Do not change anything.",
    ...(level === "task" ? { ref: n - 2, after: [], priority: "normal" } : {}),
  })),
};

interface Run {
  code: number;
  out: string;
  err: string;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export interface Gate2Options {
  out: (line: string) => void;
  /** The zero-turn window in seconds. */
  windowSeconds?: number;
}

/** Run `fleetctl dev gate 2` and return the exit code: 0 only when every step passed. */
export async function runGate2(o: Gate2Options): Promise<number> {
  const windowMs = (o.windowSeconds ?? DEFAULT_GATE2_WINDOW) * 1000;
  const root = realpathSync(scratchDir("fleetgate2-"));
  const fleetHome = join(root, "fleet-home");
  const repo = join(root, "dock");
  mkdirSync(fleetHome);
  mkdirSync(repo);
  const savedHome = process.env.FLEET_HOME;
  process.env.FLEET_HOME = fleetHome;

  let core: GateCore | undefined;
  let session: HcSession | undefined;
  let client: HcClient | undefined;
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });

  const git = (cwd: string, ...args: string[]): Run => {
    const r = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
  const fleetctl = (args: string[], cwd = repo): Run => {
    const [program, ...lead] = selfCommand();
    const r = spawnSync(program as string, [...lead, ...args], {
      cwd,
      env: core?.env ?? process.env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 180_000,
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
  const must = (r: Run, what: string): Run => {
    if (r.code !== 0)
      throw new Error(`${what} exited ${r.code}: ${firstLine(r.err || r.out)}`);
    return r;
  };
  const json = (r: Run, what: string): unknown => {
    try {
      return JSON.parse(r.out);
    } catch {
      throw new Error(
        `${what} did not print JSON: ${firstLine(r.out || r.err)}`,
      );
    }
  };
  const cli = (): HcClient => {
    if (client === undefined) throw new Error("no connection to the core");
    return client;
  };
  const surface = (): string => {
    const r = git(repo, "status", "--porcelain");
    return r.code === 0 ? r.out : `git status failed: ${r.err}`;
  };

  let passed = 0;
  let total = 0;
  let broken: string | undefined;
  const step = async (
    name: string,
    detail: string,
    fn: () => void | Promise<void>,
    opts: { surface?: boolean } = {},
  ): Promise<void> => {
    total++;
    let line: string;
    if (broken !== undefined) {
      line = `FAIL ${name}: not run, ${broken} failed`;
    } else {
      try {
        await fn();
        const dirty = opts.surface === false ? "" : surface();
        if (dirty !== "")
          throw new Error(
            `the Planetary Surface is no longer clean: ${firstLine(dirty)}`,
          );
        passed++;
        line = `PASS ${name}: ${detail}`;
      } catch (e) {
        line = `FAIL ${name}: ${firstLine(e instanceof Error ? e.message : String(e))}`;
        broken ??= name;
      }
    }
    o.out(line);
  };

  const stopWatcher = new AbortController();
  let watching: Promise<unknown> | undefined;
  let mate = "";
  const commanders = new Map<string, { address: string; berth: string }>();
  let captainUp = false;
  let captainStopped = false;
  const turnOf = async (address: string): Promise<number> =>
    (await cli().call("terminal.get", { terminal: address })).turn ?? 0;
  const labelsOf = async (address: string): Promise<Record<string, string>> =>
    (await cli().call("terminal.get", { terminal: address })).labels ?? {};

  o.out("fleetctl dev gate 2");
  try {
    await step(
      "core",
      "a private herdr-core is running, the default session untouched",
      () => {
        if (hc === undefined) throw new Error("no `hc` program on PATH");
        core = startCore(hc, fleetHome);
      },
      { surface: false },
    );

    await step(
      "plan",
      "a sample spacedock is commissioned and holds a Ship of three Tasks with one Target",
      () => {
        must(git(repo, "init", "-q"), "git init");
        git(repo, "config", "user.email", "gate@example.invalid");
        git(repo, "config", "user.name", "gate");
        writeFileSync(join(repo, "a.txt"), "a\n");
        writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
        must(git(repo, "add", "a.txt", ".gitignore"), "git add");
        must(git(repo, "commit", "-q", "-m", "init"), "git commit");
        must(fleetctl(["commission", repo]), "fleetctl commission");
        const file = join(root, "plan.json");
        writeFileSync(file, JSON.stringify(SAMPLE_PLAN));
        must(fleetctl(["plan", "import", file]), "fleetctl plan import");
        must(fleetctl(["task", "show", T3]), "fleetctl task show");
      },
    );

    await step(
      "first-mate",
      "a First Mate terminal and the watcher are running",
      async () => {
        session = await connectHc({
          env: core?.env as Record<string, string | undefined>,
          timeoutMs: 60_000,
        });
        client = createHcClient(session);
        await client.hello();
        const r = await launchAgent(client, standInClass(), {
          name: "mate",
          labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
          readyTimeoutMs: GATE_READY_TIMEOUT_MS * gateSlack(),
        });
        mate = r.address;
        watching = runWatcher({
          fleetHome,
          pollMs: 100,
          wakeIdleMs: 0,
          connect: { env: core?.env },
          signal: stopWatcher.signal,
        }).catch(() => undefined);
      },
      { surface: false },
    );

    await step(
      "ship",
      "the First Mate launches the big Ship and its bridge log names a Captain",
      () => {
        must(fleetctl(["ship", "launch", SHIP]), "fleetctl ship launch");
        const ships = json(
          must(fleetctl(["ship", "ls", "--json"]), "fleetctl ship ls"),
          "ship ls",
        ) as { sprint: string; commanding_officer: { rank: string } }[];
        const one = ships.find((s) => s.sprint === SHIP);
        if (one?.commanding_officer.rank !== "captain")
          throw new Error(
            `the Ship is commanded by ${one?.commanding_officer.rank ?? "nobody"}, not a Captain`,
          );
      },
    );

    await step(
      "captain",
      "the Captain starts: one terminal with the captain labels",
      async () => {
        await startCaptain(
          cli(),
          {
            sprint: SHIP,
            repo,
            shipClass: standInClass(),
            readyTimeoutMs: GATE_READY_TIMEOUT_MS * gateSlack(),
          },
          { home: undefined },
        );
        captainUp = true;
        const live = await cli().call("terminal.list", {
          labels: { "fleet.ship": SHIP, "fleet.role": ROLE_CAPTAIN },
        });
        if (live.terminals.length !== 1)
          throw new Error(`${live.terminals.length} Captain terminals`);
        const log = readBridgeLog(repo, SHIP);
        if (log?.captain === undefined)
          throw new Error("the bridge log has no [captain]");
      },
    );

    await step(
      "commanders",
      "the Captain's two Commanders are dispatched into berths under .fleet/spacedock/",
      async () => {
        for (const task of [T1, T2]) {
          const r = await dispatchTask(
            cli(),
            {
              task,
              repo,
              kind: "build",
              shipClass: standInClass(),
              readyTimeoutMs: GATE_READY_TIMEOUT_MS * gateSlack(),
            },
            { home: undefined },
          );
          commanders.set(task, { address: r.address, berth: r.berth.path });
          if (!existsSync(r.berth.path))
            throw new Error(`the berth of ${task} does not exist`);
          const labels = await labelsOf(r.address);
          if (labels["fleet.ship"] !== SHIP || labels["fleet.task"] !== task)
            throw new Error(
              `the labels of ${task} do not place it in the Ship`,
            );
        }
      },
    );

    await step(
      "fighter",
      "a Commander sends a Fighter at a Target: a child of the Commander, flown by a Lieutenant, accepted when done",
      async () => {
        const parent = commanders.get(T1)?.address as string;
        const f = await launchFighter(
          cli(),
          {
            target: TARGET,
            repo,
            parent,
            shipClass: standInClass(),
            readyTimeoutMs: GATE_READY_TIMEOUT_MS * gateSlack(),
          },
          { home: undefined },
        );
        const got = await cli().call("terminal.get", { terminal: f.address });
        const labels = got.labels ?? {};
        if (
          labels["fleet.target"] !== TARGET ||
          labels["fleet.rank"] !== "lieutenant" ||
          labels["fleet.role"] !== "fighter"
        )
          throw new Error("the Fighter's labels are wrong");
        if (got.parent !== parent)
          throw new Error("the Fighter is not a child of the Commander");
        // The stand-in Lieutenant is done a few seconds after its brief; then the Commander accepts.
        const deadline = Date.now() + GATE_FIGHTER_ACCEPT_MS * gateSlack();
        let last = "";
        for (;;) {
          const r = fleetctl(["fighter", "accept", "--target", TARGET]);
          if (r.code === 0) break;
          last = firstLine(r.err || r.out);
          if (Date.now() > deadline)
            throw new Error(`the Fighter was not accepted: ${last}`);
          await sleep(500);
        }
      },
    );

    await step(
      "ship-status",
      "the Captain's Ship status report is read back from the ledger",
      () => {
        must(
          fleetctl([
            "ship",
            "report",
            "working",
            "both Commanders are working",
            "--ship",
            SHIP,
          ]),
          "fleetctl ship report",
        );
        const records = shipStatusRecords(repo, SHIP);
        const last = records.at(-1);
        if (
          last === undefined ||
          last.data?.officer !== "captain" ||
          last.data?.state !== "working" ||
          last.data?.line !== "both Commanders are working"
        )
          throw new Error("the Ship's status report is not in the ledger");
      },
    );

    await step(
      "zero-turn",
      `the First Mate spends no turn in a ${windowMs / 1000} s window of routine reports`,
      async () => {
        const before = await turnOf(mate);
        const quiet = (n: number) => {
          for (const [task, c] of commanders)
            must(
              fleetctl(["report", "working", `routine step ${n}`], c.berth),
              `report from ${task}`,
            );
          must(
            fleetctl([
              "ship",
              "report",
              "working",
              `routine ${n}`,
              "--ship",
              SHIP,
            ]),
            "fleetctl ship report",
          );
        };
        quiet(1);
        await sleep(windowMs / 2);
        quiet(2);
        await sleep(windowMs / 2);
        const after = await turnOf(mate);
        if (after !== before)
          throw new Error(`the First Mate had ${after - before} new turn(s)`);
        const queued = json(
          must(fleetctl(["wake", "ls", "--json"]), "fleetctl wake ls"),
          "wake ls",
        );
        if (Array.isArray(queued) && queued.length > 0)
          throw new Error(`${queued.length} wake(s) are queued`);
      },
    );

    await step(
      "wake",
      `a blocked Commander wakes the First Mate within ${WAKE_LIMIT_MS / 1000} s`,
      async () => {
        const before = await turnOf(mate);
        const c = commanders.get(T1) as { berth: string };
        const t0 = Date.now();
        must(
          fleetctl(
            ["report", "blocked", "needs a credential", "--key", "gate-block"],
            c.berth,
          ),
          "fleetctl report",
        );
        const limit = WAKE_LIMIT_MS * gateSlack();
        while (Date.now() - t0 < limit) {
          if ((await turnOf(mate)) > before) return;
          await sleep(100);
        }
        throw new Error(`no wake reached the First Mate in ${limit} ms`);
      },
      { surface: false },
    );

    await step(
      "teardown",
      "the Captain stops and the Commanders are torn down with nothing left behind",
      async () => {
        must(fleetctl(["captain", "stop", SHIP]), "fleetctl captain stop");
        captainStopped = true;
        const c1 = commanders.get(T1) as { berth: string };
        must(
          fleetctl(
            ["report", "resolved", "credential given", "--key", "gate-block"],
            c1.berth,
          ),
          "fleetctl report resolved",
        );
        for (const [task, c] of commanders) {
          commitGateWork(c.berth, task);
          for (const args of gateDone(task, "gate run finished"))
            must(fleetctl(args, c.berth), `${args[0]} from ${task}`);
          must(fleetctl(["teardown", task]), `fleetctl teardown ${task}`);
        }
        commanders.clear();
        const rows = json(
          must(fleetctl(["agent", "ls", "--all", "--json"]), "agent ls"),
          "agent ls",
        ) as { address: string }[];
        const left = rows.filter((x) => x.address !== mate);
        if (left.length > 0)
          throw new Error(`${left.length} terminal(s) are left`);
        const wt = must(git(repo, "worktree", "list"), "git worktree list")
          .out.split(/\r?\n/)
          .filter(Boolean);
        if (wt.length !== 1)
          throw new Error(`git worktree list shows ${wt.length} worktrees`);
      },
    );
  } finally {
    // Whatever happened, leave nothing behind: end what is still open, stop the core, remove the folders.
    stopWatcher.abort();
    await watching;
    if (core !== undefined) {
      try {
        if (captainUp && !captainStopped) fleetctl(["captain", "stop", SHIP]);
        for (const task of commanders.keys())
          fleetctl(["teardown", task, "--force"]);
        if (client !== undefined && mate !== "")
          await closeAgent(client, mate).catch(() => undefined);
      } catch {
        // the private core is stopped next, which ends every terminal either way
      }
    }
    session?.close();
    core?.stop();
    if (savedHome === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = savedHome;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // the temporary folder is left for the system's cleanup
    }
  }
  o.out(
    passed === total
      ? `gate 2: PASS (${passed} of ${total} steps)`
      : `gate 2: FAIL (${passed} of ${total} steps passed)`,
  );
  return passed === total ? 0 : 1;
}

/** `fleetctl dev gate 2 [--window <seconds>]`. */
export async function runGate2Command(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  let windowSeconds: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const eq = a.indexOf("=");
    const flag = eq === -1 ? a : a.slice(0, eq);
    if (flag !== "--window") {
      o.err(GATE2_USAGE);
      return 1;
    }
    const v = Number(eq === -1 ? args[++i] : a.slice(eq + 1));
    if (!Number.isFinite(v) || v < 2) {
      o.err(GATE2_USAGE);
      return 1;
    }
    windowSeconds = v;
  }
  try {
    return await runGate2({ out: o.out, windowSeconds });
  } catch (e) {
    o.err(`fleetctl dev gate: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
