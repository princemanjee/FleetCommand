// Real-machine proof of task P30.SS1.SH1.T85: a message to an agent on another machine lands in that machine's inbox.
//
// Two private herdr-cores, each with a throwaway fleet home and its own checkout of one sample project, stand for two
// machines; the first reaches the second as `far`, through a link this script can cut. One real Claude Code agent (the
// cheapest model, no window) works on `far` through a job of several steps. From the first machine three messages are
// sent with `inbox send --now`: all three must be in the inbox on `far`, and in the agent's conversation in order, once
// each, given by its hook. Their receipts and acknowledgements must come back to the sender's list. Then the link is
// cut: a send must say NOT SENT, and the message must arrive once the link is back.
// Everything it started is torn down and both cores are stopped, pass or fail.
//
// Usage (from a source checkout): bun dev/p30-t85-other-machine-proof.ts
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS. A minute or two.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { findShipClass, listAgents, type ShipClass } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { inboxView } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import { runWatcher } from "../src/watcher.ts";
import {
  type GateCore,
  SAMPLE_PLAN,
  SHIP,
  startCore,
  TASK,
} from "./dev-gate.ts";

const PLATFORM = process.platform as Platform;
const WINDOWS = PLATFORM === "win32";
const cls = findShipClass("claude-code") as ShipClass;
const started = Date.now();
const say = (l: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${l}`);
const slashes = (p: string) => p.replace(/\\/g, "/");

const root = realpathSync(scratchDir("t85proof-"));
const cut = join(root, "cut");
const program = join(root, WINDOWS ? "fleetctl.exe" : "fleetctl");
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_REMOTE_PROGRAM = program;

interface Machine {
  home: string;
  repo: string;
  core: GateCore;
  fleetctl(...args: string[]): string;
}
const cores: GateCore[] = [];

function run(
  argv: string[],
  cwd: string,
  env: Record<string, string | undefined>,
): string {
  const r = spawnSync(argv[0] as string, argv.slice(1), {
    cwd,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status !== 0)
    throw new Error(`${argv.slice(0, 5).join(" ")}: ${said || r.error}`);
  return said;
}

const STEPS = 6;
function machine(name: string, hc: string): Machine {
  const home = join(root, name, "home");
  const repo = join(root, name, "dock");
  for (const d of [home, repo]) mkdirSync(d, { recursive: true });
  const core = startCore(hc, home);
  cores.push(core);
  const git = (...a: string[]) => run(["git", ...a], repo, core.env);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "proof@example.invalid");
  git("config", "user.name", "proof");
  writeFileSync(
    join(repo, "step.js"),
    'require("node:fs").appendFileSync("steps.txt", `${process.argv[2]}\\n`);\nsetTimeout(() => console.log("step done"), 5000);\n',
  );
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const fleetctl = (...a: string[]) => run([program, ...a], repo, core.env);
  fleetctl("commission", repo);
  const plan = join(root, name, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  fleetctl("plan", "import", plan);
  fleetctl(
    ...["task", "add", "--parent", SHIP, "--id", TASK],
    ...["--title", "A long job", "--desc", "Try it: 1. Read orders.txt."],
  );
  return { home, repo, core, fleetctl };
}

const BRIEF = [
  `This is a small job of ${STEPS} steps. Run each of these as its own Bash call, one after the other, never in the background and never two at once:`,
  ...Array.from({ length: STEPS }, (_, i) => `node step.js ${i + 1}`),
  "You may be sent orders while you work. Carry out each one with your next Bash call, in the order they came, and run the inbox ack command it names, then go on. After the last step say finished and stop. Do nothing else.",
].join("\n");
const ORDERS = ["alpha", "bravo", "charlie"].map(
  (w) => `Append a line with the single word ${w} to orders.txt.`,
);

const stop = new AbortController();
let watching: Promise<unknown> | undefined;
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
let far: Machine | undefined;
let ok = false;

try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  run(
    [
      process.execPath,
      "build",
      "--compile",
      "src/cli.ts",
      "--outfile",
      program,
    ],
    join(import.meta.dir, ".."),
    process.env,
  );
  const near = machine("near", hc);
  far = machine("far", hc);
  const there = far;
  say(`two private cores; everything is in ${root}`);

  // The link: a shell line run with the other core's state, ended as soon as the file `cut` is there.
  const state = WINDOWS ? "LOCALAPPDATA" : "XDG_STATE_HOME";
  const via = join(root, "via.sh");
  writeFileSync(
    via,
    [
      "#!/bin/sh",
      `[ -f '${slashes(cut)}' ] && exit 255`,
      "unset HC_SOCKET HC_TERMINAL_SOCKET",
      `export ${state}='${there.core.env[state]}' HC_SESSION='${there.core.env.HC_SESSION}'`,
      'sh -c "$1" <&0 &',
      "child=$!",
      "while kill -0 $child 2>/dev/null; do",
      `  if [ -f '${slashes(cut)}' ]; then kill $child; exit 255; fi`,
      "  sleep 0.3",
      "done",
      "wait $child",
      "",
    ].join("\n"),
  );
  const sh = WINDOWS
    ? `"${join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "sh.exe")}" "${slashes(via)}"`
    : `sh '${via}'`;
  run(
    [
      ...[hc, "machine", "add", "--name", "far", "--via", sh],
      ...["--session", String(there.core.env.HC_SESSION), "--json"],
    ],
    near.repo,
    near.core.env,
  );
  const link = (): string =>
    JSON.parse(run([hc, "machine", "ls", "--json"], near.repo, near.core.env))
      .machines[0]?.state;
  say(`the first machine reaches the second as far: ${link()}`);

  // The agent, started on the second machine as a dispatch there does.
  process.env.FLEET_HOME = there.home;
  session = await connectHc({ env: there.core.env, timeoutMs: 120_000 });
  const client = createHcClient(session);
  await client.hello();
  const d = await dispatchTask(
    client,
    {
      task: TASK,
      repo: there.repo,
      kind: "build",
      shipClass: cls,
      model: cls.cheapModel,
      brief: BRIEF,
      readyTimeoutMs: 120_000,
    },
    {},
  );
  const records = () => readLedger(ledgerPath(there.repo)).records;
  const berth = String(
    records().find((r) => r.kind === "ship.dispatch")?.data?.berth,
  );
  // The one plan names the machine the work runs on.
  process.env.FLEET_HOME = near.home;
  near.fleetctl("plan", "set", TASK, "--machine", "far", "--status", "doing");
  watching = runWatcher({
    fleetHome: near.home,
    connect: { env: near.core.env },
    signal: stop.signal,
    log: (l) => l.includes(TASK) && say(`  watcher: ${l}`),
  });

  const ops = createTerminalOps(client);
  const until = async (what: string, ms: number, test: () => boolean) => {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) {
        const screen = await ops.read(d.address, 40).catch(() => undefined);
        throw new Error(`not in time: ${what}\n${screen?.text ?? ""}`);
      }
      const row = (await listAgents(client)).find(
        (a) => a.address === d.address,
      );
      if (row?.state === "blocked") await ops.keys(d.address, ["enter"]);
      await new Promise((r) => setTimeout(r, 300));
    }
    say(what);
  };
  const steps = () => {
    const f = join(berth, "steps.txt");
    return existsSync(f) ? readFileSync(f, "utf8").trim().split(/\s+/) : [];
  };

  await until("the agent on far is in step 1", 90_000, () =>
    steps().includes("1"),
  );
  for (const o of ORDERS)
    say(`  ${near.fleetctl("inbox", "send", TASK, o, "--now")}`);
  const list = there.fleetctl("inbox", "list", TASK, "--all");
  say(`inbox list on far:\n${list}`);
  if (ORDERS.some((o) => !list.includes(o)))
    throw new Error("the inbox on far does not hold all three");
  await until("all three were given there", 60_000, () =>
    inboxView(there.repo, TASK).every((m) => m.deliveredAt !== null),
  );
  await until("their acknowledgements are in the sender's list", 90_000, () =>
    inboxView(near.repo, TASK).every((m) => m.handled),
  );
  say(
    `inbox list of the sender:\n${near.fleetctl("inbox", "list", TASK, "--all")}`,
  );
  const given = records().filter((r) => r.kind === "inbox.delivered");
  if (given.some((r) => r.data?.by !== "hook") || given.length !== 3)
    throw new Error("the three were not each given once by the hook");
  // What the agent was shown, from its own transcript.
  const { dir } = cls.transcripts?.({
    home: homedir(),
    cwd: berth,
    platform: PLATFORM,
  }) ?? { dir: "" };
  const id = records().find((r) => r.kind === "ship.session")?.data?.session;
  const shown = readFileSync(join(dir, `${id}.jsonl`), "utf8")
    .split("\n")
    .filter((l) => l.includes("hook_additional_context"));
  // One entry may hold the text twice (what the hook printed, and what the model reads), so entries are counted.
  const at = ORDERS.map((o) => shown.filter((l) => l.includes(o)).length);
  const all = shown.join("\n");
  const places = ORDERS.map((o) => all.indexOf(o));
  if (
    at.some((x) => x !== 1) ||
    places.some((p, i) => i > 0 && p < (places[i - 1] as number))
  )
    throw new Error(`shown ${at.join(", ")} times, at ${places.join(", ")}`);
  const orders = readFileSync(join(berth, "orders.txt"), "utf8")
    .trim()
    .split(/\s+/)
    .join(" ");
  if (orders !== "alpha bravo charlie") throw new Error(`orders: ${orders}`);
  say(`shown once each, in order; orders.txt: ${orders}`);

  writeFileSync(cut, "");
  await until("the link is cut", 60_000, () => link() !== "connected");
  const LAST = "Append a line with the single word delta to orders.txt.";
  const said = near.fleetctl("inbox", "send", TASK, LAST);
  say(`  ${said}`);
  if (!said.startsWith("NOT SENT")) throw new Error("it did not say NOT SENT");
  say(`  ${near.fleetctl("inbox", "list", TASK)}`);
  const has = () =>
    inboxView(there.repo, TASK).filter((m) => m.line === LAST).length;
  if (has() !== 0) throw new Error("it is on far with the link cut");
  rmSync(cut);
  await until("the link is back and the message is on far", 90_000, () => {
    return has() === 1;
  });
  await until("the sender's list has it on far", 30_000, () =>
    near.fleetctl("inbox", "list", TASK, "--all").includes("as 0004"),
  );
  say(`  ${near.fleetctl("inbox", "list", TASK, "--all").split("\n").at(-1)}`);
  ok = true;
} catch (e) {
  say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  stop.abort();
  await watching;
  if (far !== undefined) {
    try {
      far.fleetctl("teardown", TASK, "--force");
    } catch (e) {
      say(`teardown: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  session?.close();
  for (const c of cores.reverse()) c.stop();
  await new Promise((r) => setTimeout(r, 2000)); // Windows lets go of a closed program's folder a moment later
  say("private cores stopped");
  try {
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 250,
    });
  } catch {
    say(`left behind: ${root}`);
  }
}
console.log(ok ? "RESULT PASS" : "RESULT FAIL");
process.exit(ok ? 0 : 1);
