// `fleetctl dev gate 1` (plan task 47): the phase 1 gate as a command. It commissions a sample
// repository, adds a task, dispatches a Commander for it into `.fleet/spacedock/`, observes
// its status, and tears it down, printing one PASS or FAIL line per step, with
// `git status --porcelain` checked empty on the Planetary Surface (the sample repository's own
// working tree) after every step and nothing left behind at the end.
//
// Everything runs on a private herdr-core that the gate starts under its own unique session
// name and state folder and stops again: the default session, the core in use, is never
// touched, and neither is the Fleet Admiral's fleet home (FLEET_HOME points at a temporary
// folder for the run). The steps call the commands the Fleet Admiral would type, as
// subprocesses of this same program, so the output is the same in PowerShell, Git Bash and zsh;
// only dispatch is called in-process, because it needs the stand-in harness below as its Ship
// Class (`--class claude-code` launches the real one instead, with its cheapest model).
//
// The output has no machine-specific text on a PASS line; a FAIL line can name a path.
// Standard library only.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findShipClass, listAgents, type ShipClass } from "../src/adapters.ts";
import { AGENT_WORDS } from "../src/agent-words.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { type HcEventItem, subscribeEvents } from "../src/herdr/events.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import { selfCommand } from "../src/self-command.ts";
import { runGate2Command } from "./dev-gate2.ts";
import { runGate3Command, runGate3ScreenCommand } from "./dev-gate3.ts";
import { runGate4Command, runRoutedStandInHarness } from "./dev-gate4.ts";
import { runGate5Command } from "./dev-gate5.ts";
import { commitGateWork, gateDone } from "./gate-work.ts";
import { runZeroTokenCommand } from "./zero-token.ts";

export const GATE_USAGE =
  "Usage: fleetctl dev gate 1 [--class <ship class>]\n       fleetctl dev gate 2 [--window <seconds>]\n       fleetctl dev gate 3 [--mod <folder>]\n       fleetctl dev gate 4\n       fleetctl dev gate 5 [--shot <folder>]";

export const TASK = "E1.F1.S1.T1";
export const SHIP = "E1.F1.S1";
const PLATFORM = process.platform as Platform;

/** The plan the gate stores: an epic, a feature and a Ship; the Task is added by the `task add` step. */
export const SAMPLE_PLAN = {
  title: "Gate sample",
  project: "gate",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    {
      id: "E1",
      level: "epic",
      parent: null,
      title: "Gate",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1",
      level: "feature",
      parent: "E1",
      title: "Gate",
      status: "backlog",
      desc: "",
    },
    {
      id: SHIP,
      level: "sprint",
      parent: "E1.F1",
      title: "Gate",
      status: "backlog",
      desc: "",
    },
    // Work already done, in a Ship of its own: a running project, which the plan gate lets go on (P30.SS1.SH1.T40).
    {
      id: "E1.F1.S0",
      level: "sprint",
      parent: "E1.F1",
      title: "Before the gate",
      status: "backlog",
      desc: "",
    },
    {
      id: "E1.F1.S0.T1",
      level: "task",
      parent: "E1.F1.S0",
      title: "Built before",
      status: "done",
      desc: "Done before the gate.",
      ref: 90,
      after: [],
      priority: "normal",
    },
  ],
};

// ---------------------------------------------------------------------------
// The stand-in harness: reports status to herdr-core the way a real one does (OSC 7501), so the
// gate needs no model. It is idle at once; each line it is sent makes it `working` for a moment
// and then `done`. Run as `fleetctl dev harness`.

export async function runStandInHarness(): Promise<number> {
  const osc = (s: string) => process.stdout.write(`\x1b]7501;${s}\x07`);
  process.stdout.write("fleetctl gate stand-in harness ready\n");
  osc("state=idle");
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    if (!chunk.trim()) return;
    if (chunk.trim() === "block") return osc("state=blocked"); // like a program waiting on a permission
    osc("state=working");
    setTimeout(() => osc("state=done"), 4000);
  });
  return new Promise<number>(() => {
    setInterval(() => {}, 1000);
  });
}

export function standInClass(): ShipClass {
  const [program, ...args] = [...selfCommand(), "dev", "harness"];
  return {
    name: "gate-stand-in",
    description: "the gate's stand-in harness",
    program: program as string,
    args,
    modelFlag: "--model",
    cheapModel: "none",
    trustPrompts: [],
  };
}

// ---------------------------------------------------------------------------
// A private core

export interface GateCore {
  env: Record<string, string | undefined>;
  /** Stop the core and start it again on its own state: its terminals come back finished. */
  restart(): void;
  stop(): void;
}

export function startCore(hc: string, fleetHome: string): GateCore {
  const parent = PLATFORM === "win32" ? tmpdir() : "/tmp"; // a short path: macOS sockets allow 104 bytes
  const stateRoot = mkdtempSync(join(parent, "fg-"));
  const session = `fg${process.pid.toString(36)}${Date.now().toString(36)}`;
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of [
    "HC_SOCKET",
    "HC_TERMINAL_SOCKET",
    "HC_TERMINAL_ID",
    "HC_SCOPE",
    // The gate accepts and merges as the owner, also when an agent runs it (task P30.SS1.SH1.T47).
    "FLEET_COMMANDER_TASK",
  ])
    delete env[name];
  env.HC_SESSION = session;
  // A practice run reports done too: no retro of it, which would call a real model (task P29.SS3.SH1.T2).
  env.FLEETCTL_NO_RETRO = "1";
  env.FLEET_HOME = fleetHome;
  if (PLATFORM === "win32") env.LOCALAPPDATA = stateRoot;
  else env.XDG_STATE_HOME = stateRoot;
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    spawnSync(hc, ["server", "stop"], {
      env,
      windowsHide: true,
      timeout: 30_000,
    });
    try {
      rmSync(stateRoot, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // a stopping core may hold a file a moment longer; the folder is temporary
    }
  };
  const started = spawnSync(hc, ["server", "start"], {
    env,
    windowsHide: true,
    timeout: 60_000,
    encoding: "utf8",
  });
  if (started.status !== 0) {
    stop();
    throw new Error(
      `cannot start a private core: ${(started.stderr || started.stdout || String(started.error)).trim()}`,
    );
  }
  // The state must be in the folder made here, or this is not a private core.
  if (!existsSync(join(stateRoot, "herdr-core", session))) {
    stop();
    throw new Error(
      "the private core did not keep its state in its own folder",
    );
  }
  const restart = (): void => {
    for (const verb of ["stop", "start"]) {
      const r = spawnSync(hc, ["server", verb], {
        env,
        windowsHide: true,
        timeout: 60_000,
        encoding: "utf8",
      });
      if (r.status !== 0)
        throw new Error(
          `cannot ${verb} the private core: ${(r.stderr || r.stdout || String(r.error)).trim()}`,
        );
    }
  };
  return { env, restart, stop };
}

// ---------------------------------------------------------------------------
// The gate

export interface GateOptions {
  out: (line: string) => void;
  /** A Ship Class by name to launch instead of the stand-in harness. */
  shipClass?: string;
}

interface Run {
  code: number;
  out: string;
  err: string;
}

/** Run `fleetctl gate 1` and return the exit code: 0 only when every step passed. */
export async function runGate(o: GateOptions): Promise<number> {
  const real =
    o.shipClass !== undefined ? findShipClass(o.shipClass) : undefined;
  const root = realpathSync(scratchDir("fleetgate-"));
  const fleetHome = join(root, "fleet-home");
  const repo = join(root, "dock");
  mkdirSync(fleetHome);
  mkdirSync(repo);
  const savedHome = process.env.FLEET_HOME;
  process.env.FLEET_HOME = fleetHome;

  let core: GateCore | undefined;
  let session: HcSession | undefined;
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
  const hcRun = (args: string[]): Run => {
    const r = spawnSync(hc as string, args, {
      env: core?.env ?? process.env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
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

  /** Anything `git status --porcelain` shows on the Planetary Surface. */
  const surface = (): string => {
    const r = git(repo, "status", "--porcelain");
    return r.code === 0 ? r.out : `git status failed: ${r.err}`;
  };

  let passed = 0;
  let total = 0;
  let broken: string | undefined; // the first step that failed: later ones cannot run
  let berthPath = "";
  let dispatchedAddress = "";
  let gateClient: HcClient | undefined;
  let tornDown = false;
  const step = async (
    name: string,
    detail: string,
    fn: () => void | Promise<void>,
    opts: { needs?: boolean; surface?: boolean; blocks?: boolean } = {},
  ): Promise<void> => {
    total++;
    let line: string;
    if (opts.needs !== false && broken !== undefined) {
      line = `FAIL ${name}: not run, ${broken} failed`;
    } else {
      try {
        await fn();
        const dirty = opts.surface === false ? "" : surface();
        if (dirty !== "")
          throw new Error(
            `the Planetary Surface is no longer clean: ${firstLine(dirty)}${dirty.includes("\n") ? " ..." : ""}`,
          );
        passed++;
        line = `PASS ${name}: ${detail}`;
      } catch (e) {
        line = `FAIL ${name}: ${firstLine(e instanceof Error ? e.message : String(e))}`;
        if (opts.blocks !== false) broken ??= name;
      }
    }
    o.out(line);
  };

  o.out("fleetctl dev gate 1");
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
      "commission",
      "a sample repository is commissioned, .fleet/ and its charter exist",
      () => {
        must(git(repo, "init", "-q"), "git init");
        git(repo, "config", "user.email", "gate@example.invalid");
        git(repo, "config", "user.name", "gate");
        writeFileSync(join(repo, "a.txt"), "a\n");
        writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
        must(git(repo, "add", "a.txt", ".gitignore"), "git add");
        must(git(repo, "commit", "-q", "-m", "init"), "git commit");
        must(fleetctl(["commission", repo]), "fleetctl commission");
        if (!existsSync(join(repo, ".fleet", "ops.toml")))
          throw new Error(".fleet/ops.toml was not made");
      },
    );

    await step(
      "charter",
      "fleetctl charter check accepts the new charter",
      () => {
        must(fleetctl(["charter", "check", repo]), "fleetctl charter check");
      },
    );

    await step("doctor", "fleetctl doctor finds nothing wrong", () => {
      must(fleetctl(["doctor", repo]), "fleetctl doctor");
    });

    await step(
      "task",
      "a plan is stored and a task is added to its Ship",
      () => {
        const file = join(root, "plan.json");
        writeFileSync(file, JSON.stringify(SAMPLE_PLAN));
        must(fleetctl(["plan", "import", file]), "fleetctl plan import");
        must(
          fleetctl([
            "task",
            "add",
            "--parent",
            SHIP,
            "--id",
            TASK,
            "--title",
            "Say ready",
            "--desc",
            "This is a gate run. Reply with the single word ready. Do not run any command, read any file or change anything.",
          ]),
          "fleetctl task add",
        );
        const shown = must(
          fleetctl(["task", "show", TASK]),
          "fleetctl task show",
        );
        if (!shown.out.includes(TASK))
          throw new Error("the task is not in the plan");
      },
    );

    await step(
      "sector",
      "fleetctl sector ls --json machines match hc machine ls --json",
      () => {
        const ours = json(
          must(fleetctl(["sector", "ls", "--json"]), "fleetctl sector ls"),
          "sector ls",
        );
        const theirs = json(
          must(hcRun(["machine", "ls", "--json"]), "hc machine ls"),
          "hc machine ls",
        );
        // `sector ls --json` adds the fleet's members (task P2.SS1.SH1.T65); its machines are the core's.
        const a = JSON.stringify((ours as { machines?: unknown }).machines);
        const b = JSON.stringify((theirs as { machines?: unknown }).machines);
        if (a !== b)
          throw new Error(
            `they differ: ${a.slice(0, 80)} against ${b.slice(0, 80)}`,
          );
      },
    );

    // Task 31: the event stream delivers a label change and a 7501 status report, in order.
    // The label and the report are made by another process (the hc program).
    await step(
      "events",
      "a label change and a status report arrive in order on the event stream",
      async () => {
        const env = core?.env as Record<string, string | undefined>;
        const control = await connectHc({ env, timeoutMs: 60_000 });
        const stop = new AbortController();
        let address = "";
        try {
          const client = createHcClient(control);
          await client.hello();
          const ops = createTerminalOps(client);
          const [program, ...args] = [...selfCommand(), "dev", "harness"];
          const run = await ops.run([program as string, ...args], {
            name: "gate-events",
            no_parent: true,
            no_notify: true,
          });
          address = run.address;
          const gen = subscribeEvents({
            connect: () => connectHc({ env, timeoutMs: 60_000 }),
            filter: { terminal: address },
            signal: stop.signal,
          });
          const got: HcEventItem[] = [];
          const deadline = Date.now() + 60_000;
          let acted = false;
          let idle = false;
          for await (const item of gen) {
            got.push(item);
            if (item.type === "snapshot")
              idle = item.terminals.some((t) => t.status?.state === "idle");
            if (item.type === "change" && item.event === "status")
              idle ||= JSON.stringify(item.data).includes('"idle"');
            if (idle && !acted) {
              acted = true;
              must(hcRun(["label", address, "gate=events"]), "hc label");
              must(hcRun(["send", address, "block"]), "hc send");
            }
            if (
              item.type === "change" &&
              item.event === "status" &&
              JSON.stringify(item.data).includes('"blocked"')
            )
              break;
            if (Date.now() > deadline)
              throw new Error("no blocked status arrived within 60 s");
          }
          const changes = got.filter((x) => x.type === "change");
          const at = (event: string, word: string) =>
            changes.findIndex(
              (x) =>
                x.type === "change" &&
                x.event === event &&
                JSON.stringify(x.data).includes(word),
            );
          const label = at("labels", '"gate":"events"');
          const blocked = at("status", '"blocked"');
          if (label < 0) throw new Error("the label change never arrived");
          if (blocked < label)
            throw new Error(
              "the blocked status did not arrive after the label",
            );
        } finally {
          stop.abort();
          if (address !== "") {
            const closer = createTerminalOps(createHcClient(control));
            await closer.kill(address).catch(() => undefined);
            await closer.remove(address).catch(() => undefined);
          }
          control.close();
        }
      },
      { surface: false },
    );

    await step(
      "dispatch",
      "a Commander is dispatched into .fleet/spacedock/ with no sprint warning, its berth exists and the plan shows the task working",
      async () => {
        session = await connectHc({
          env: core?.env as Record<string, string | undefined>,
          timeoutMs: 60_000,
        });
        const client = createHcClient(session);
        gateClient = client;
        await client.hello();
        const cls = real ?? standInClass();
        const r = await dispatchTask(
          client,
          {
            task: TASK,
            repo,
            kind: "build",
            shipClass: cls,
            ...(real === undefined
              ? {}
              : { model: real.cheapModel, readyTimeoutMs: 120_000 }),
          },
          { home: undefined },
        );
        berthPath = r.berth.path;
        dispatchedAddress = r.address;
        const wanted = ["", ".fleet", "spacedock", `cmd-${TASK}`].join("/");
        if (!berthPath.replaceAll("\\", "/").endsWith(wanted))
          throw new Error(
            `the berth is not under .fleet/spacedock/: ${berthPath}`,
          );
        if (!existsSync(berthPath))
          throw new Error("the berth folder does not exist");
        if (r.warnings.some((w) => w.includes("not launched")))
          throw new Error(`dispatch warned: ${r.warnings.join("; ")}`);
        const shown = must(
          fleetctl(["task", "show", TASK]),
          "fleetctl task show",
        );
        if (!shown.out.split(/\r?\n/).includes("status: doing"))
          throw new Error("task show does not show the task as working");
      },
    );

    await step(
      "agents",
      "fleetctl agent ls --json lists it, and hc get shows the labels that place it in the window",
      () => {
        const rows = json(
          must(fleetctl(["agent", "ls", "--json"]), "fleetctl agent ls"),
          "agent ls",
        ) as {
          address: string;
          class: string;
        }[];
        const row = rows.find((x) => x.address === dispatchedAddress);
        if (row === undefined)
          throw new Error("agent ls does not list the Commander");
        const got = json(
          must(hcRun(["get", dispatchedAddress, "--json"]), "hc get"),
          "hc get",
        ) as {
          labels: Record<string, string>;
        };
        const want: Record<string, string> = {
          "fleet.task": TASK,
          "fleet.ship": SHIP,
          "fleet.role": "commander",
          "fleet.space": "dock",
          // The tab carries its repo (task P2.SS1.SH1.T74); headless, so fleet.* and not the window's herdr.* (task P10.SS1.SH1.T171).
          "fleet.tab": `dock:${TASK}`,
        };
        for (const [k, v] of Object.entries(want))
          if (got.labels[k] !== v)
            throw new Error(
              `label ${k} is ${JSON.stringify(got.labels[k])}, wanted ${v}`,
            );
        if (got.labels["herdr.space"] !== undefined)
          throw new Error(
            "the agent carries herdr.space, so the Herdr window would open a tab for it",
          );
      },
    );

    await step(
      "status",
      "the Commander is seen working, then idle",
      async () => {
        // Watched in-process, the way `agent ls` reads it, every 200 ms: a harness can be
        // working for only a moment. A turn counted by the core also shows it worked.
        const seen: string[] = [];
        const deadline = Date.now() + (real === undefined ? 60_000 : 240_000);
        for (;;) {
          const row = (await listAgents(gateClient as HcClient)).find(
            (x) => x.address === dispatchedAddress,
          );
          const state = row?.state ?? "gone";
          if (seen.at(-1) !== state) seen.push(state);
          if (
            state === "idle" &&
            (seen.includes("working") || (row?.turn ?? 0) >= 1)
          )
            break;
          if (state === "exited" || state === "error" || state === "gone")
            throw new Error(`the Commander went ${seen.join(" -> ")}`);
          if (Date.now() > deadline)
            throw new Error(`still ${seen.join(" -> ")} after the wait`);
          await new Promise((r) => setTimeout(r, 200));
        }
        // and as the command prints it
        const rows = json(
          must(fleetctl(["agent", "ls", "--json"]), "fleetctl agent ls"),
          "agent ls",
        ) as { address: string; state: string }[];
        if (rows.find((x) => x.address === dispatchedAddress)?.state !== "idle")
          throw new Error("agent ls does not show the Commander idle");
      },
    );

    await step(
      "inbox",
      "a steering message reaches the Commander and is listed after send, gone after ack, and a second ack changes nothing",
      async () => {
        const turnOf = async (): Promise<number> =>
          (await listAgents(gateClient as HcClient)).find(
            (x) => x.address === dispatchedAddress,
          )?.turn ?? 0;
        const before = await turnOf();
        const sent = must(
          fleetctl(["inbox", "send", TASK, "keep going"]),
          "fleetctl inbox send",
        );
        // The running Commander is told, not only the file written: the message starts a
        // new turn of the Commander's program.
        if (!sent.out.includes("told the agent"))
          throw new Error(`the Commander was not told: ${sent.out.trim()}`);
        const deadline = Date.now() + (real === undefined ? 30_000 : 240_000);
        while ((await turnOf()) <= before) {
          if (Date.now() > deadline)
            throw new Error("the Commander did not take the message");
          await new Promise((r) => setTimeout(r, 200));
        }
        const listed = must(
          fleetctl(["inbox", "list", TASK]),
          "fleetctl inbox list",
        );
        if (!listed.out.includes("keep going"))
          throw new Error("the sent message is not listed");
        must(fleetctl(["inbox", "ack", TASK, "1"]), "fleetctl inbox ack");
        const after = must(
          fleetctl(["inbox", "list", TASK]),
          "fleetctl inbox list",
        );
        if (after.out.includes("keep going"))
          throw new Error("the message is still listed after ack");
        must(
          fleetctl(["inbox", "ack", TASK, "1"]),
          "the second fleetctl inbox ack",
        );
      },
    );

    await step(
      "report",
      "the Commander reports done from its berth and the ledger takes it",
      () => {
        commitGateWork(berthPath, TASK);
        // The stand-in harness writes nothing, so the gate makes the Commander's commits,
        // before the proof: a proof is of the commit that is accepted (task P29.SS2.SH1.T1). The last one is on no
        // other branch (commitGateWork keeps its own on one), so recover has a commit to advise about.
        writeFileSync(join(berthPath, "gate-work.txt"), "gate\n");
        must(git(berthPath, "add", "gate-work.txt"), "git add");
        must(
          git(
            berthPath,
            "-c",
            "user.name=fleetctl gate",
            "-c",
            "user.email=gate@localhost",
            "commit",
            "-q",
            "-m",
            "gate work",
          ),
          "git commit",
        );
        for (const args of gateDone(TASK, "gate run finished"))
          must(fleetctl(args, berthPath), `fleetctl ${args[0]}`);
      },
    );

    await step(
      "ready",
      "after the finished report, fleetctl task list shows the task ready for the owner, not done, and fleetctl agent ls its Commander finished",
      () => {
        const row = must(fleetctl(["task", "list"]), "fleetctl task list")
          .out.split(/\r?\n/)
          .find((l) => l.startsWith(`${TASK} `));
        if (row === undefined || !/\sready for you\s/.test(row))
          throw new Error(
            `task list does not show the task ready for you: ${row ?? "no row"}`,
          );
        const listed = must(
          fleetctl(["task", "list", "--json"]),
          "fleetctl task list",
        );
        const status = (
          json(listed, "task list") as { id: string; status: string }[]
        ).find((x) => x.id === TASK)?.status;
        if (status !== "review")
          throw new Error(`the plan has the task ${status}, not review`);
        const line = must(fleetctl(["agent", "ls"]), "fleetctl agent ls")
          .out.split(/\r?\n/)
          .find((l) => l.startsWith(`${dispatchedAddress} `));
        // The table is for people: its word comes from the one table of words (src/agent-words.ts).
        if (line === undefined || !line.includes(`  ${AGENT_WORDS.finished}  `))
          throw new Error(
            `agent ls does not show the Commander ${AGENT_WORDS.finished}: ${line ?? "no row"}`,
          );
        const rows = json(
          must(fleetctl(["agent", "ls", "--json"]), "fleetctl agent ls"),
          "agent ls",
        ) as { address: string; task_status?: string }[];
        const got = rows.find(
          (x) => x.address === dispatchedAddress,
        )?.task_status;
        if (got !== "review")
          throw new Error(`agent ls --json has the task ${got}, not review`);
      },
    );

    await step(
      "restart",
      "after a restart of the private herdr-core, fleetctl recover names the task as stopped responding and advises reviewing, accepting and merging its commit before cleanup",
      () => {
        type Row = {
          task: string;
          state: string;
          next: string;
          commands: string[][];
        };
        const rows = (): Row[] =>
          json(
            must(fleetctl(["recover", "--json"]), "fleetctl recover"),
            "recover",
          ) as Row[];
        const before = rows().find((r) => r.task === TASK);
        if (before?.state !== "running")
          throw new Error(
            `before the restart recover says ${before?.state ?? "nothing"}, not running`,
          );
        // A headless agent is kept by the core, so a restart brings it back (task P10.SS1.SH1.T171): turn that off
        // here, so the restart loses it the way a crash past keep's reach would, and recover has a lost Task to name.
        must(hcRun(["keep", dispatchedAddress, "--off"]), "hc keep --off");
        session?.close();
        session = undefined;
        (core as GateCore).restart();
        const after = rows();
        const row = after.find((r) => r.task === TASK);
        if (after.length !== 1 || row?.state !== "stopped responding")
          throw new Error(
            `after the restart recover says ${JSON.stringify(after.map((r) => [r.task, r.state]))}`,
          );
        if (!row.next.includes(`fleetctl `))
          throw new Error(`no next command: ${row.next}`);
        // Ticket 27: its commit is not on the default branch yet, so the advice is to review,
        // accept and merge it, and only then to clean up. The next steps follow it.
        const advised = JSON.stringify(row.commands);
        const want = JSON.stringify([
          ["git", "log", "--oneline", `main..fleet/cmd/${TASK}`],
          ["fleetctl", "task", "accept", TASK, "<your words>"],
          ["fleetctl", "ship", "merge", TASK],
          ["fleetctl", "teardown", TASK],
        ]);
        const branch = must(
          git(repo, "rev-parse", "--abbrev-ref", "HEAD"),
          "git rev-parse",
        ).out;
        if (advised !== want.replace('"main..', `"${branch}..`))
          throw new Error(`recover advises ${advised}`);
        must(
          git(repo, "log", "--oneline", `${branch}..fleet/cmd/${TASK}`),
          "the advised git log",
        );
        const table = must(fleetctl(["recover"]), "fleetctl recover").out;
        if (!table.includes("stopped responding") || !table.includes(row.next))
          throw new Error(
            `the table does not show the state and the next command: ${firstLine(table)}`,
          );
      },
    );

    await step(
      "accept",
      "the owner's acceptance is refused from the berth and recorded from the repository, in the owner's words",
      () => {
        const fromBerth = fleetctl(
          ["task", "accept", TASK, "gate accepts"],
          berthPath,
        );
        if (fromBerth.code === 0)
          throw new Error("task accept ran from the Commander's berth");
        must(
          fleetctl(["task", "accept", TASK, "gate accepts"]),
          "fleetctl task accept",
        );
        const shown = must(
          fleetctl(["task", "show", TASK]),
          "fleetctl task show",
        );
        if (!shown.out.includes('"gate accepts"'))
          throw new Error("task show does not show the acceptance");
      },
    );

    await step(
      "merge",
      "the Commander's commit is merged into the default branch with no Ship launched, and a second merge changes nothing",
      () => {
        // The Commander's commit was made in the restart step.
        const head = must(git(berthPath, "rev-parse", "HEAD"), "git rev-parse");
        const merged = must(
          fleetctl(["ship", "merge", TASK]),
          "fleetctl ship merge",
        );
        if (!merged.out.startsWith(`merged ${TASK} into `))
          throw new Error(`unexpected output: ${firstLine(merged.out)}`);
        const branch = must(
          git(repo, "rev-parse", "--abbrev-ref", "HEAD"),
          "git rev-parse",
        ).out;
        if (
          must(git(repo, "rev-parse", branch), "git rev-parse").out !== head.out
        )
          throw new Error(`${branch} did not move to the Commander's commit`);
        const again = must(
          fleetctl(["ship", "merge", TASK]),
          "the second fleetctl ship merge",
        );
        if (!again.out.includes("already part of"))
          throw new Error(
            `the second merge did something: ${firstLine(again.out)}`,
          );
      },
    );

    await step(
      "teardown",
      "fleetctl teardown closes the terminal and removes the berth, and a second run does nothing",
      () => {
        const first = must(fleetctl(["teardown", TASK]), "fleetctl teardown");
        tornDown = true;
        if (!first.out.startsWith(`tore down ${TASK}`))
          throw new Error(`unexpected output: ${firstLine(first.out)}`);
        const again = must(
          fleetctl(["teardown", TASK]),
          "the second fleetctl teardown",
        );
        if (!again.out.startsWith("nothing to tear down"))
          throw new Error(
            `the second run did something: ${firstLine(again.out)}`,
          );
      },
    );

    await step(
      "clean",
      "no terminal and no berth is left, and git worktree list shows only the repository",
      () => {
        const terms = json(
          must(
            fleetctl(["agent", "ls", "--all", "--json"]),
            "fleetctl agent ls",
          ),
          "agent ls",
        ) as unknown[];
        if (terms.length > 0)
          throw new Error(`${terms.length} terminal(s) are left`);
        const ls = must(hcRun(["ls", "--all"]), "hc ls");
        if (ls.out.toLowerCase().includes(TASK.toLowerCase()))
          throw new Error("hc ls still shows the task");
        const berths = json(
          must(fleetctl(["berth", "ls", "--json"]), "fleetctl berth ls"),
          "berth ls",
        ) as unknown[];
        if (berths.length > 0)
          throw new Error(`${berths.length} berth(s) are left`);
        const wt = must(git(repo, "worktree", "list"), "git worktree list")
          .out.split(/\r?\n/)
          .filter(Boolean);
        if (wt.length !== 1)
          throw new Error(`git worktree list shows ${wt.length} worktrees`);
        if (existsSync(berthPath))
          throw new Error("the berth folder is still there");
      },
    );
  } finally {
    // Whatever happened, leave nothing behind: close what is still open, stop the core, remove the folders.
    if (dispatchedAddress !== "" && !tornDown && core !== undefined) {
      try {
        fleetctl(["teardown", TASK, "--force"]);
      } catch {
        // the private core is stopped next, which ends the Commander either way
      }
    }
    session?.close();
    core?.stop();
    process.env.FLEET_HOME = savedHome;
    if (savedHome === undefined) delete process.env.FLEET_HOME;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // the temporary folder is left for the system's cleanup
    }
  }
  o.out(
    passed === total
      ? `gate 1: PASS (${passed} of ${total} steps)`
      : `gate 1: FAIL (${passed} of ${total} steps passed)`,
  );
  return passed === total ? 0 : 1;
}

export function firstLine(s: string): string {
  return (s.split(/\r?\n/)[0] ?? "").trim();
}

/** `fleetctl dev ...`: the gate and the stand-in harness it launches. */
export async function runDevCommand(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  if (args[0] === "harness" && args.length === 1) return runStandInHarness();
  if (args[0] === "harness" && args[1] === "--routed" && args.length === 2)
    return runRoutedStandInHarness();
  if (args[0] === "gate3-screen")
    return runGate3ScreenCommand(args.slice(1), o);
  if (args[0] === "zero-token") return runZeroTokenCommand(args.slice(1), o);
  if (args[0] === "gate" && args[1] === "2")
    return runGate2Command(args.slice(2), o);
  if (args[0] === "gate" && args[1] === "3")
    return runGate3Command(args.slice(2), o);
  if (args[0] === "gate" && args[1] === "4")
    return runGate4Command(args.slice(2), o);
  if (args[0] === "gate" && args[1] === "5")
    return runGate5Command(args.slice(2), o);
  if (args[0] === "gate" && args[1] === "1") {
    const rest = args.slice(2);
    let shipClass: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--class") shipClass = rest[++i];
      else if (a.startsWith("--class=")) shipClass = a.slice(8);
      else {
        o.err(GATE_USAGE);
        return 1;
      }
    }
    if (rest.includes("--class") && shipClass === undefined) {
      o.err(GATE_USAGE);
      return 1;
    }
    try {
      return await runGate({ out: o.out, shipClass });
    } catch (e) {
      o.err(`fleetctl dev gate: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
  o.err(GATE_USAGE);
  return 1;
}
