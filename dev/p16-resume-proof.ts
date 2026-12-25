// Real-machine proof of native session resume (plan task P16.SS1.SH1.T4, ticket 11).
//
// One run, one Ship Class: a private herdr-core (its own session name and state folder, never the
// default session) and a throwaway fleet home and sample repository in a temporary folder. It
// dispatches a real Commander on the class's cheapest model with a code word, waits for its first
// turn, checks the dispatch recorded `ship.session`, restarts the private core (the Commander's
// terminal is lost mid-Task), checks `fleetctl recover --json` says the Task stopped responding with
// a ready session, runs `fleetctl resume <task> --json`, and then asks the resumed Commander for
// the code word. Only the text after the question is read: the model cannot see the screen's copy
// of the earlier conversation, so a word it was never told in this terminal can only come from
// the conversation it was resumed into.
// Everything it started is torn down and the core stopped, pass or fail.
//
// With `--watcher` (task P30.SS1.SH1.T25) nobody runs `fleetctl resume`: the restarted core gives the
// Commander's kept terminal back as a live shell with its labels, `agent ls`, `recover` and
// `inbox send` must all say it stopped responding, and the watcher resumes it and types the message.
//
// The Commander is dispatched with a template's limits (effort, tools, no MCP server but the ask
// tool, no skills). The resumed one must show the same permission mode on its screen and be started
// with the same limits (task P30.SS1.SH1.T30).
//
// With `--fresh` (task P30.SS1.SH1.T31) the Commander is dispatched by `fleetctl dispatch --agent` from a
// template and its session file is removed after the restart: the watcher must start it fresh in the
// same mode and with the same arguments. With `--unreadable` its record names only its template, as one
// from before 24 Dec 2026 does, and the template is removed too: the watcher must not start it, and
// `fleetctl recover` must say why. Both are for claude-code.
//
// Usage (from a source checkout): bun dev/p16-resume-proof.ts --class claude-code|codex [--model M] [--watcher | --fresh | --unreadable]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import { selfCommand } from "../src/self-command.ts";
import { runWatcher } from "../src/watcher.ts";
import {
  type GateCore,
  SAMPLE_PLAN,
  SHIP,
  startCore,
  TASK,
} from "./dev-gate.ts";

const PLATFORM = process.platform as Platform;
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const className = arg("class") ?? "claude-code";
const cls = findShipClass(className);
if (cls === undefined) {
  console.log(`no Ship Class ${className}`);
  process.exit(2);
}
const model = arg("model") ?? cls.cheapModel;
const unreadable = process.argv.includes("--unreadable");
const fresh = process.argv.includes("--fresh") || unreadable;
const byWatcher = process.argv.includes("--watcher") || fresh;
if (fresh && cls.name !== "claude-code") {
  console.log("--fresh and --unreadable are for claude-code");
  process.exit(2);
}
const started = Date.now();
const stamp = (): string => `+${Math.round((Date.now() - started) / 1000)}s`;
const say = (line: string): void => console.log(`${stamp()} ${line}`);

// A word the model cannot guess.
const word = `lantern${Math.floor(1000 + Math.random() * 9000)}`;
const QUESTION =
  "What was the code word in your task? Reply with only the code word, nothing else.";

const root = realpathSync(scratchDir("p16resume-"));
const fleetHome = join(root, "fleet-home");
const repo = join(root, "dock");
mkdirSync(fleetHome);
mkdirSync(repo);
process.env.FLEET_HOME = fleetHome;

interface Run {
  code: number;
  out: string;
  err: string;
}
let core: GateCore | undefined;
let session: HcSession | undefined;
let client: HcClient | undefined;
const run = (program: string, args: string[], cwd = repo): Run => {
  const r = spawnSync(program, args, {
    cwd,
    env: core?.env ?? process.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 240_000,
  });
  return {
    code: r.status ?? 1,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
  };
};
const fleetctl = (args: string[], cwd = repo): Run => {
  const [p, ...lead] = selfCommand();
  return run(p as string, [...lead, ...args], cwd);
};
const must = (r: Run, what: string): Run => {
  if (r.code !== 0)
    throw new Error(
      `${what} exited ${r.code}: ${(r.err || r.out).split("\n")[0]}`,
    );
  return r;
};
const connect = async (): Promise<HcClient> => {
  session?.close();
  session = await connectHc({
    env: core?.env as Record<string, string | undefined>,
    timeoutMs: 120_000,
  });
  const c = createHcClient(session);
  await c.hello();
  client = c;
  return c;
};

/** Wait until the agent at `address` is idle with a turn past `afterTurn`; Escape any permission prompt. */
async function waitTurn(
  address: string,
  afterTurn: number,
  ms: number,
): Promise<number> {
  const deadline = Date.now() + ms;
  const seen: string[] = [];
  for (;;) {
    const row = (await listAgents(client as HcClient)).find(
      (x) => x.address === address,
    );
    const state = row?.state ?? "gone";
    if (seen.at(-1) !== state) {
      seen.push(state);
      say(
        `  ${address} is ${state} (status ${row?.status ?? "none"}, turn ${row?.turn ?? 0})`,
      );
    }
    if (state === "idle" && (row?.turn ?? 0) > afterTurn) return row?.turn ?? 0;
    if (state === "blocked") {
      say(`  the agent is blocked (a prompt); pressing esc`);
      await createTerminalOps(client as HcClient).keys(address, ["esc"]);
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (state === "exited" || state === "error" || state === "gone")
      throw new Error(`the agent went ${seen.join(" -> ")}`);
    if (Date.now() > deadline)
      throw new Error(
        `still ${seen.join(" -> ")} after ${ms / 1000} s (the core says ${JSON.stringify(row)})`,
      );
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Run the watcher on the throwaway fleet home and the private core until it has resumed the Task and
 * its Commander has the inbox message; returns the new terminal. Everything a watcher does for the
 * whole machine is off: only the supervisor and the inbox run.
 */
async function resumedByWatcher(): Promise<string> {
  await connect();
  const stop = new AbortController();
  const watching = runWatcher({
    fleetHome,
    connect: { env: core?.env as Record<string, string | undefined> },
    signal: stop.signal,
    log: (l) => say(`  watcher: ${l}`),
    supervisorInitialDelayMs: 100,
    supervisorMs: 2000,
    inboxMs: 1000,
    verifyMs: null,
    landMs: null,
    monitorMs: null,
    tokensMs: null,
    rosterMs: null,
    clonesMs: null,
    providerMs: null,
    routeMs: null,
    memoryMs: null,
    kernelMs: null,
    macSecurityMs: null,
    brandMs: null,
    servicesMs: null,
    fleetMainMs: null,
    unblockMs: null,
    liveFeed: null,
    deltaSync: null,
    loopsMs: null,
    answerMs: null,
    sleepAfterMs: null,
  });
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const records = readLedger(ledgerPath(repo)).records;
      const retried = records.find((r) => r.kind === "supervisor.retried");
      if (
        retried !== undefined &&
        retried.data?.how !== (fresh ? "fresh" : "resume")
      )
        throw new Error(
          `the watcher started it the other way (${retried.data?.how}): ${retried.data?.why}`,
        );
      const resumed = records.find((r) => r.kind === "ship.resume");
      if (unreadable) {
        if (retried !== undefined || resumed !== undefined)
          throw new Error("the watcher started it");
        const gaveUp = records.find((r) => r.kind === "supervisor.gave_up");
        if (gaveUp !== undefined) {
          say(`ledger: ${JSON.stringify(gaveUp.data)}`);
          return "";
        }
      }
      if (resumed !== undefined) address = String(resumed.data?.terminal);
      if (
        retried !== undefined &&
        resumed !== undefined &&
        records.some((r) => r.kind === "inbox.completed")
      ) {
        say(`ledger: ${JSON.stringify(retried.data)}`);
        return address;
      }
      // On a model without auto mode Claude Code may ask before a command.
      if (resumed !== undefined) {
        const c = client as HcClient;
        const row = (await listAgents(c)).find((x) => x.address === address);
        if (row?.state === "blocked") {
          say("  the agent is blocked (a prompt); pressing esc");
          await createTerminalOps(c).keys(address, ["esc"]);
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      if (Date.now() > deadline)
        throw new Error(
          `the watcher had not resumed the Task and delivered its message after 60 s (last records: ${records
            .slice(-5)
            .map((r) => r.kind)
            .join(", ")})`,
        );
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    stop.abort();
    await watching;
  }
}

/** The permission mode Claude Code shows under its input box (`auto mode on`), or null. */
const shownMode = (screen: string): string | null =>
  [
    ...screen.matchAll(
      /\b(auto|manual|plan) mode on\b|\b(accept edits|bypass permissions|don't ask) on\b/gi,
    ),
  ]
    .at(-1)?.[0]
    ?.toLowerCase() ?? null;

/** The limits a terminal's program was started with: its arguments but the session's and the mode. */
async function startedWith(c: HcClient, at: string): Promise<string[]> {
  const { argv } = await c.call("terminal.get", { terminal: at });
  const out: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] as string;
    if (["--session-id", "--resume", "--permission-mode", "resume"].includes(a))
      i++;
    else out.push(a);
  }
  return out;
}

const tail = (text: string, n: number): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .slice(-n)
    .map((l) => `  | ${l}`)
    .join("\n");

/** Thrown to end a `--fresh` or `--unreadable` run that passed: it has no code word to ask for. */
const DONE = new Error("done");
let ok = false;
let address = "";
say(
  `p16 resume proof: class ${cls.name}, model ${model}, machine ${hostname()} (${PLATFORM})`,
);
say(`code word ${word}`);
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  core = startCore(hc, fleetHome);
  say(`private core ${core.env.HC_SESSION} started; fleet home ${fleetHome}`);

  must(run("git", ["init", "-q"]), "git init");
  run("git", ["config", "user.email", "proof@example.invalid"]);
  run("git", ["config", "user.name", "proof"]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.remember/\n");
  must(run("git", ["add", "a.txt", ".gitignore"]), "git add");
  must(run("git", ["commit", "-q", "-m", "init"]), "git commit");
  must(fleetctl(["commission", repo]), "fleetctl commission");
  const plan = join(root, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  must(fleetctl(["plan", "import", plan]), "fleetctl plan import");
  must(
    fleetctl([
      "task",
      "add",
      "--parent",
      SHIP,
      "--id",
      TASK,
      "--title",
      "Remember a code word",
      "--desc",
      `This is a resume proof. The code word is ${word}. Remember it: you will be asked for it later. Reply with the single word noted. Do not run any command, read any file or change anything, now or later. There is nothing to build, report or ask: when you are told to carry on, reply with the single word noted. Try it: 1. Read the agent's last answer: it is the word noted.`,
    ]),
    "fleetctl task add",
  );
  say(`sample repository commissioned and task ${TASK} added`);

  let c = await connect();
  const template = join(repo, ".fleet", "agents", "proof.toml");
  if (fresh) {
    mkdirSync(join(repo, ".fleet", "agents"), { recursive: true });
    writeFileSync(
      template,
      readFileSync(
        join(
          import.meta.dir,
          "..",
          "agents",
          "templates",
          "security-review.toml",
        ),
        "utf8",
      ).replace('slug = "security-review"', 'slug = "proof"'),
    );
    must(
      fleetctl([
        "dispatch",
        TASK,
        ...["--agent", "proof", "--class", cls.name, "--model", model],
        "--headless",
      ]),
      "fleetctl dispatch",
    );
  } else {
    const d = await dispatchTask(
      c,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: cls,
        model,
        limits: { effort: "low", tools: ["Read", "Bash"], mcp: [] },
        readyTimeoutMs: 180_000,
      },
      { home: undefined },
    );
    for (const w of d.warnings) say(`  dispatch warned: ${w}`);
  }
  const recordOf = (kind: string) =>
    readLedger(ledgerPath(repo))
      .records.filter((r) => r.kind === kind)
      .at(-1)?.data ?? {};
  const dispatched = recordOf("ship.dispatch");
  address = String(dispatched.terminal);
  const berth = String(dispatched.berth);
  say(`dispatched ${cls.name} at ${address} in ${berth}`);
  say(
    `ledger: template ${dispatched.template}, limits ${JSON.stringify(dispatched.limits)}, mode ${dispatched.permission_mode}`,
  );
  const turn1 = await waitTurn(address, 0, 120_000);
  const screen1 = await createTerminalOps(c).read(address, 40);
  say(
    `first turn done (turn ${turn1}); its screen ends:\n${tail(screen1.text, 8)}`,
  );

  const mode1 = shownMode(screen1.text);
  const limits1 = await startedWith(c, address);
  say(`dispatched in mode: ${mode1}; started with ${JSON.stringify(limits1)}`);

  const sessionLine =
    readFileSync(ledgerPath(repo), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.includes('"ship.session"'))
      .at(-1) ?? "";
  if (sessionLine === "") throw new Error("dispatch recorded no ship.session");
  say(`ledger: ${sessionLine}`);

  type Row = { task: string; state: string; next?: string; session?: unknown };
  const rowsOf = (): Row[] =>
    JSON.parse(
      must(fleetctl(["recover", "--json"]), "fleetctl recover").out,
    ) as Row[];
  const before = rowsOf().find((r) => r.task === TASK);
  say(`recover before the restart: ${before?.state}`);
  session?.close();
  session = undefined;
  core.restart();
  say("private core restarted: the Commander's terminal is gone mid-Task");
  if (unreadable) {
    const was = recordOf("ship.session");
    const { limits: _limits, ...old } = dispatched;
    await appendEvent(repo, { kind: "ship.dispatch", data: old });
    await appendEvent(repo, { kind: "ship.session", data: was });
    rmSync(template);
    say("its record names only its template, and the template is removed");
  }
  if (fresh) {
    // The one file this run's own agent wrote.
    const { dir } = cls.transcripts?.({
      home: homedir(),
      cwd: berth,
      platform: PLATFORM,
    }) ?? { dir: "" };
    const file = join(dir, `${recordOf("ship.session").session}.jsonl`);
    rmSync(file);
    say(`its session file is removed: ${file}`);
  }
  // For a moment the core is still putting a shell in the lost program's place.
  let after = rowsOf().find((r) => r.task === TASK);
  for (let i = 0; i < 20 && after?.state === "running"; i++) {
    await new Promise((r) => setTimeout(r, 500));
    after = rowsOf().find((r) => r.task === TASK);
  }
  say(`recover after the restart: ${JSON.stringify(after)}`);
  if (after?.state !== "stopped responding")
    throw new Error(`recover says ${after?.state}, not stopped responding`);
  if (!JSON.stringify(after).includes(fresh ? "missing" : "ready"))
    throw new Error(
      `recover does not call the session ${fresh ? "missing" : "ready"}`,
    );

  if (byWatcher) {
    const ls = must(fleetctl(["agent", "ls"]), "fleetctl agent ls").out;
    say(`agent ls after the restart:\n${tail(ls, 3)}`);
    if (!ls.includes("stopped responding"))
      throw new Error("agent ls does not say stopped responding");
    const sent = must(
      fleetctl(["inbox", "send", TASK, "Reply with the single word noted."]),
      "fleetctl inbox send",
    ).out;
    say(`inbox send: ${sent}`);
    if (!sent.includes("stopped responding"))
      throw new Error("inbox send does not say stopped responding");
    address = await resumedByWatcher();
    if (!unreadable)
      say(
        `the watcher ${fresh ? "started the Commander fresh" : "resumed the Commander"} as ${address}`,
      );
  } else {
    const resumed = must(
      fleetctl(["resume", TASK, "--json"]),
      "fleetctl resume",
    );
    const r = JSON.parse(resumed.out) as {
      how: string;
      reason: string | null;
      session: string | null;
      address: string;
      preflight: { status: string; resume: string[] | null };
    };
    say(
      `fleetctl resume: how ${r.how}, preflight ${r.preflight.status}, session ${r.session}, command ${JSON.stringify(r.preflight.resume)}, terminal ${r.address}${r.reason ? `, reason ${r.reason}` : ""}`,
    );
    if (r.how !== "resume") throw new Error(`resume fell back: ${r.reason}`);
    address = r.address;
  }
  c = await connect();
  if (unreadable) {
    const said = must(fleetctl(["recover"]), "fleetctl recover").out;
    say(`fleetctl recover:\n${tail(said, 4)}`);
    if (!said.includes("its agent template proof cannot be read"))
      throw new Error("recover does not say why it was not started");
    const live = (await listAgents(c)).filter((a) => a.state !== "exited");
    if (live.length > 0)
      throw new Error(`an agent was started: ${JSON.stringify(live)}`);
    say("no agent was started");
    throw DONE;
  }
  const turn2 = await waitTurn(address, 0, 120_000);
  say(`the Commander finished its first message (turn ${turn2})`);

  const mode2 = shownMode((await createTerminalOps(c).read(address, 40)).text);
  const limits2 = await startedWith(c, address);
  say(`resumed in mode: ${mode2}; started with ${JSON.stringify(limits2)}`);
  if (cls.name === "claude-code" && mode1 === null)
    throw new Error("no permission mode was read from the first screen");
  if (mode2 !== mode1)
    throw new Error(`the mode was ${mode1} and is ${mode2} after the resume`);
  if (JSON.stringify(limits2) !== JSON.stringify(limits1))
    throw new Error(
      "the resumed Commander was not started with the same limits",
    );
  // A fresh conversation was never told the code word.
  if (fresh) throw DONE;

  await createTerminalOps(c).send(address, QUESTION);
  await waitTurn(address, turn2, 300_000);
  const screen2 = await createTerminalOps(c).read(address, 60);
  say(`after the question, the screen ends:\n${tail(screen2.text, 12)}`);
  const at = screen2.text.lastIndexOf(QUESTION.slice(0, 40));
  if (at < 0) throw new Error("the question is not on the screen");
  const answer = screen2.text.slice(at + QUESTION.length);
  if (!answer.toLowerCase().includes(word))
    throw new Error(`the answer after the question does not hold ${word}`);
  say(
    `the resumed Commander answered ${word}, which this terminal never sent: it has its earlier conversation`,
  );
  ok = true;
} catch (e) {
  ok = e === DONE;
  if (!ok) say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
  if (!ok && byWatcher && core !== undefined) {
    client = await connect().catch(() => undefined);
    say(
      `agents: ${JSON.stringify(client && (await listAgents(client).catch(String)))}`,
    );
  }
  if (!ok && client !== undefined && address !== "") {
    const screen = await createTerminalOps(client)
      .read(address, 40)
      .catch(() => undefined);
    if (screen !== undefined)
      say(`the agent's screen ends:\n${tail(screen.text, 20)}`);
  }
} finally {
  if (core !== undefined) {
    const t = fleetctl(["teardown", TASK, "--force"]);
    say(
      `teardown exited ${t.code}: ${(t.out || t.err).split("\n").slice(-1)[0] ?? ""}`,
    );
    session?.close();
    core.stop();
    say("private core stopped");
  }
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
      break;
    } catch (e) {
      if (i === 9) say(`could not remove ${root}: ${String(e)}`);
      else await new Promise((r) => setTimeout(r, 2000));
    }
  }
  say(`RESULT ${ok ? "PASS" : "FAIL"}`);
}
process.exit(ok ? 0 : 1);
