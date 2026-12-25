// Real-machine proof of task P30.SS1.SH1.T83: an order reaches a busy agent at its next step, and done is refused
// while an order is unread.
//
// A private herdr-core, a throwaway fleet home and a sample repository hold one real Claude Code agent (the cheapest
// model, no window) with a job of several steps. While a step runs, three messages are sent with `inbox send --now`:
// all three must be in its conversation after that step, in order, once each. A fourth is sent while the command that
// ends in `fleetctl report done` already runs: that report must be refused with the message in it, and a later one
// must go through. The agent's own transcript is read to say what it was shown, and when.
// Everything it started is torn down and the core stopped, pass or fail.
//
// Usage (from a source checkout): bun dev/p30-t83-next-step-proof.ts
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS. About a minute.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { selfCommand } from "../src/self-command.ts";
import {
  type GateCore,
  SAMPLE_PLAN,
  SHIP,
  startCore,
  TASK,
} from "./dev-gate.ts";

const PLATFORM = process.platform as Platform;
const cls = findShipClass("claude-code") as ShipClass;
const started = Date.now();
const say = (l: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${l}`);

const root = realpathSync(scratchDir("t83proof-"));
const fleetHome = join(root, "fleet-home");
const repo = join(root, "dock");
const bin = join(root, "bin");
for (const d of [fleetHome, repo, bin]) mkdirSync(d);
process.env.FLEET_HOME = fleetHome;
process.env.FLEETCTL_NO_ICON = "1";

// The agent reports with this checkout's fleetctl, by its full path: a login shell may put the installed one first on PATH.
const self = selfCommand();
const FLEETCTL = `"${join(bin, "fleetctl").replace(/\\/g, "/")}"`;
const quoted = self.map((w) => `"${w.replace(/\\/g, "/")}"`).join(" ");
writeFileSync(join(bin, "fleetctl"), `#!/bin/sh\nexec ${quoted} "$@"\n`);
chmodSync(join(bin, "fleetctl"), 0o755);

const STEPS = 4;
const REPORT = `node step.js last && ${FLEETCTL} report done "the job is finished"`;
const BRIEF = [
  `This is a small job of ${STEPS} steps. Run each of these as its own Bash call, one after the other, never in the background and never two at once:`,
  ...Array.from({ length: STEPS }, (_, i) => `node step.js ${i + 1}`),
  "Then commit what you made with git add -A and git commit -m work, in one Bash call.",
  `Then run this as one Bash call: ${REPORT}`,
  `You may be sent orders while you work. Carry out each one with your next Bash call, in the order they came, then go on. If the report is refused, do what it says, commit, and report done again with ${FLEETCTL} report done "the job is finished". Do nothing else.`,
].join("\n");
const ORDERS = ["alpha", "bravo", "charlie"].map(
  (w) => `Append a line with the single word ${w} to orders.txt.`,
);
const LAST = "Append a line with the single word delta to orders.txt.";

let core: GateCore | undefined;
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
let ok = false;
const run = (program: string, args: string[], cwd = repo) => {
  const r = spawnSync(program, args, {
    cwd,
    env: core?.env ?? process.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status !== 0)
    throw new Error(`${program} ${args.slice(0, 4).join(" ")}: ${said}`);
  return said;
};
const fleetctl = (...args: string[]) =>
  run(self[0] as string, [...self.slice(1), ...args]);

try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  core = startCore(hc, fleetHome);
  say(`private core ${core.env.HC_SESSION}; everything is in ${root}`);

  run("git", ["init", "-q", "-b", "main"]);
  run("git", ["config", "user.email", "proof@example.invalid"]);
  run("git", ["config", "user.name", "proof"]);
  writeFileSync(
    join(repo, "step.js"),
    'require("node:fs").appendFileSync("steps.txt", `${process.argv[2]}\\n`);\nsetTimeout(() => console.log("step done"), 6000);\n',
  );
  run("git", ["add", "."]);
  run("git", ["commit", "-q", "-m", "init"]);
  fleetctl("commission", repo);
  const plan = join(root, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  fleetctl("plan", "import", plan);
  fleetctl(
    ...["task", "add", "--parent", SHIP, "--id", TASK],
    ...["--title", "A long job", "--desc", "Try it: 1. Read orders.txt."],
  );

  session = await connectHc({ env: core.env, timeoutMs: 120_000 });
  const client = createHcClient(session);
  await client.hello();
  const d = await dispatchTask(
    client,
    {
      task: TASK,
      repo,
      kind: "build",
      shipClass: cls,
      model: cls.cheapModel,
      brief: BRIEF,
      readyTimeoutMs: 120_000,
    },
    {},
  );
  for (const w of d.warnings) say(`  dispatch warned: ${w}`);
  const records = () => readLedger(ledgerPath(repo)).records;
  const berth = String(
    records().find((r) => r.kind === "ship.dispatch")?.data?.berth,
  );
  say(`agent at ${d.address} in ${berth}`);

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
      await new Promise((r) => setTimeout(r, 200));
    }
    say(what);
  };
  const steps = () => {
    const f = join(berth, "steps.txt");
    return existsSync(f) ? readFileSync(f, "utf8").trim().split(/\s+/) : [];
  };
  const reports = () =>
    records()
      .filter((r) => r.kind === "ship.report")
      .map((r) => r.data?.state);

  await until("it is in step 1", 90_000, () => steps().includes("1"));
  for (const o of ORDERS)
    say(`  ${fleetctl("inbox", "send", TASK, o, "--now")}`);
  if (steps().includes("2"))
    throw new Error("the three were not all sent within step 1; run it again");
  say(`inbox list:\n${fleetctl("inbox", "list", TASK)}`);
  await until("all three were handed over", 30_000, () =>
    inboxView(repo, TASK).every((m) => m.deliveredAt !== null),
  );
  const during = steps().at(-1);
  if (during !== "1") throw new Error(`they came only in step ${during}`);

  await until("the command that reports done runs", 180_000, () =>
    steps().includes("last"),
  );
  say(`  ${fleetctl("inbox", "send", TASK, LAST, "--now")}`);
  if (reports().includes("done")) throw new Error("it had reported already");
  await until("it reported done", 120_000, () => reports().includes("done"));
  say(`inbox list:\n${fleetctl("inbox", "list", TASK, "--all")}`);

  // What the agent was shown, from its own transcript.
  const { dir } = cls.transcripts?.({
    home: homedir(),
    cwd: berth,
    platform: PLATFORM,
  }) ?? { dir: "" };
  const id = records().find((r) => r.kind === "ship.session")?.data?.session;
  const lines = readFileSync(join(dir, `${id}.jsonl`), "utf8").split("\n");
  // The context entry is what the model reads; `systemMessage` is the same text for the screen.
  const shown = (order: string, marks: RegExp) =>
    lines.flatMap((l, i) =>
      l.includes(`the supervisor: ${order}`) && marks.test(l) ? [i] : [],
    );
  const at = ORDERS.map((o) => shown(o, /hook_additional_context/));
  say(`transcript lines that hold the three: ${JSON.stringify(at)}`);
  if (at.some((x) => x.length !== 1) || new Set(at.flat()).size !== 1)
    throw new Error("the three were not shown once each, in one step");
  const line = lines[at[0]?.[0] as number] as string;
  const places = ORDERS.map((o) => line.indexOf(o));
  if (places.some((p, i) => i > 0 && p < (places[i - 1] as number)))
    throw new Error("they were not shown in order");
  const refused = shown(LAST, /done is refused/);
  if (refused.length === 0)
    throw new Error("the refused report did not show the fourth message");
  if (shown(LAST, /hook_additional_context/).length > 0)
    throw new Error("the fourth message was given twice");
  say("the first done was refused and showed the fourth message");
  const orders = readFileSync(join(berth, "orders.txt"), "utf8")
    .trim()
    .split(/\s+/);
  say(`orders.txt: ${orders.join(" ")}`);
  if (orders.join(" ") !== "alpha bravo charlie delta")
    throw new Error("the orders were not carried out in order, once each");
  ok = true;
} catch (e) {
  say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (core !== undefined) {
    try {
      fleetctl("teardown", TASK, "--force");
    } catch (e) {
      say(`teardown: ${(e as Error).message.split("\n")[0]}`);
    }
    session?.close();
    core.stop();
    await new Promise((r) => setTimeout(r, 2000)); // Windows lets go of a closed program's folder a moment later
    say("private core stopped");
  }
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
