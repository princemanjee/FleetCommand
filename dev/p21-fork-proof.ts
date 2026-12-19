// Real-machine proof of fork at a message (plan task P21.SS3.SH1.T1, ticket 16).
//
// A private herdr-core (its own session name and state folder, never the default session) and a
// throwaway fleet home, sample repository and bare origin in a temporary folder. It dispatches a
// real Claude Code Commander on its cheapest model, tells it one code word, then a second, pushes
// its branch, and runs `fleetctl fork <task> --at <the reply to the first word> --json`. The fork
// is then asked to quote the last message it was sent before the question: it must give the first
// word and not the second. The fork's terminal never sent either word, so the answer can only come
// from the conversation copied in, and it must stop at the chosen message.
// It also checks the source's Berth and session file are unchanged and the ledger records.
// Everything it started is torn down and the core stopped, pass or fail.
//
// Usage (from a source checkout): bun dev/p21-fork-proof.ts [--model M]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { forkPoints } from "../src/fork.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import { selfCommand } from "../src/self-command.ts";
import { claudeProjectFolder } from "../src/teleport-paths.ts";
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
const cls = findShipClass("claude-code");
const model = arg("model") ?? cls.cheapModel;
const started = Date.now();
const stamp = (): string => `+${Math.round((Date.now() - started) / 1000)}s`;
const say = (line: string): void => console.log(`${stamp()} ${line}`);

const n4 = (): number => Math.floor(1000 + Math.random() * 9000);
const first = `lantern${n4()}`;
const second = `harbor${n4()}`;
const TELL1 = `The first code word is ${first}. Reply with only the word noted.`;
const TELL2 = `The second code word is ${second}. Reply with only the word noted.`;
const QUESTION =
  "Quote, word for word, the last message I sent you before this one. Reply with only that quote.";

const root = realpathSync(scratchDir("p21fork-"));
const fleetHome = join(root, "fleet-home");
const repo = join(root, "dock");
const origin = join(root, "origin.git");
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

const tail = (text: string, n: number): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .slice(-n)
    .map((l) => `  | ${l}`)
    .join("\n");
const sha = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);

let ok = false;
let address = "";
let forkTaskId = "";
const claudeFolders: string[] = [];
say(
  `p21 fork proof: class ${cls.name}, model ${model}, machine ${hostname()} (${PLATFORM})`,
);
say(`code words ${first} (kept) and ${second} (after the fork point)`);
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  core = startCore(hc, fleetHome);
  say(`private core ${core.env.HC_SESSION} started; fleet home ${fleetHome}`);

  must(run("git", ["init", "-q", "--bare", origin], root), "git init origin");
  must(run("git", ["init", "-q"]), "git init");
  run("git", ["config", "user.email", "proof@example.invalid"]);
  run("git", ["config", "user.name", "proof"]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.remember/\n");
  must(run("git", ["add", "a.txt", ".gitignore"]), "git add");
  must(run("git", ["commit", "-q", "-m", "init"]), "git commit");
  must(run("git", ["remote", "add", "origin", origin]), "git remote add");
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
      "Remember code words",
      "--desc",
      "This is a fork proof. You will be told code words; remember each. Reply with the single word noted. Do not run any command, read any file or change anything, now or later.",
    ]),
    "fleetctl task add",
  );
  say(`sample repository commissioned and task ${TASK} added`);

  const c = await connect();
  const d = await dispatchTask(
    c,
    {
      task: TASK,
      repo,
      kind: "build",
      shipClass: cls,
      model,
      readyTimeoutMs: 180_000,
    },
    { home: undefined },
  );
  address = d.address;
  const srcBerth = d.berth.path;
  claudeFolders.push(claudeProjectFolder(srcBerth));
  say(`dispatched ${cls.name} at ${address} in ${srcBerth}`);
  let turn = await waitTurn(address, 0, 120_000);
  await createTerminalOps(c).send(address, TELL1);
  turn = await waitTurn(address, turn, 120_000);
  await createTerminalOps(c).send(address, TELL2);
  turn = await waitTurn(address, turn, 120_000);
  say(`told both code words (turn ${turn})`);

  // The source's work, pushed: one commit on its branch.
  writeFileSync(join(srcBerth, "work.txt"), "source work\n");
  must(run("git", ["add", "work.txt"], srcBerth), "git add work");
  must(
    run("git", ["commit", "-q", "-m", "source work"], srcBerth),
    "git commit work",
  );
  must(
    run("git", ["push", "-q", "origin", `HEAD:fleet/cmd/${TASK}`], srcBerth),
    "git push",
  );
  run("git", ["fetch", "-q", "origin"], srcBerth);
  const srcHead = must(
    run("git", ["rev-parse", "HEAD"], srcBerth),
    "rev-parse",
  ).out;
  say(`source pushed at ${srcHead.slice(0, 12)}`);

  const records = readLedger(ledgerPath(repo)).records;
  const srcSession = String(
    records.filter((r) => r.kind === "ship.session").at(-1)?.data?.session,
  );
  const srcFile = join(
    homedir(),
    ".claude",
    "projects",
    claudeProjectFolder(srcBerth),
    `${srcSession}.jsonl`,
  );
  const points = forkPoints(readFileSync(srcFile, "utf8"));
  const told = points.findIndex(
    (p) => p.role === "user" && p.text.includes(first),
  );
  const reply = points.slice(told + 1).find((p) => p.role === "assistant");
  if (told < 0 || reply === undefined)
    throw new Error("no reply to the first code word in the session file");
  say(`fork point: reply ${reply.uuid} "${reply.text}" to "${TELL1}"`);
  const srcSha = sha(srcFile);

  const forked = must(
    fleetctl(["fork", TASK, "--at", reply.uuid, "--json"]),
    "fleetctl fork",
  );
  const f = JSON.parse(forked.out) as {
    to: string;
    at: string;
    commit: string;
    dispatched: { address: string; berth: { path: string } };
  };
  forkTaskId = f.to;
  const forkAddress = f.dispatched.address;
  claudeFolders.push(claudeProjectFolder(f.dispatched.berth.path));
  say(
    `fleetctl fork: new task ${f.to} at ${forkAddress} in ${f.dispatched.berth.path}, at ${f.at}, commit ${f.commit.slice(0, 12)}`,
  );
  if (f.commit !== srcHead)
    throw new Error(`the fork's Berth started at ${f.commit}, not ${srcHead}`);
  const forkHead = must(
    run("git", ["rev-parse", "HEAD"], f.dispatched.berth.path),
    "rev-parse fork",
  ).out;
  if (forkHead !== srcHead)
    throw new Error(`the fork's Berth is at ${forkHead}, not ${srcHead}`);

  await connect();
  await createTerminalOps(client as HcClient).send(forkAddress, QUESTION);
  await waitTurn(forkAddress, 0, 300_000);
  const screen = await createTerminalOps(client as HcClient).read(
    forkAddress,
    60,
  );
  say(`after the question, the fork's screen ends:\n${tail(screen.text, 12)}`);
  const at = screen.text.lastIndexOf(QUESTION.slice(0, 40));
  if (at < 0) throw new Error("the question is not on the screen");
  const answer = screen.text.slice(at + QUESTION.length).toLowerCase();
  if (!answer.includes(first))
    throw new Error(`the fork's answer does not hold ${first}`);
  if (answer.includes(second))
    throw new Error(
      `the fork knows ${second}, which came after the fork point`,
    );
  say(
    `the fork quoted the chosen message (${first}) and knows nothing of ${second}`,
  );

  // The source is unchanged: its Berth's commit, its files, its session file.
  if (
    must(run("git", ["rev-parse", "HEAD"], srcBerth), "rev-parse").out !==
    srcHead
  )
    throw new Error("the source Berth's commit changed");
  if (
    must(run("git", ["status", "--porcelain"], srcBerth), "status").out !== ""
  )
    throw new Error("the source Berth has changes");
  if (sha(srcFile) !== srcSha)
    throw new Error("the source's session file changed");
  say("the source Task's Berth and session file are unchanged");

  const after = readLedger(ledgerPath(repo)).records;
  const fork = after.find((r) => r.kind === "ship.fork");
  const sess = after.find(
    (r) => r.kind === "ship.session" && r.data?.task === f.to,
  );
  say(`ledger: ${JSON.stringify(fork?.data)}`);
  say(`ledger: ${JSON.stringify(sess?.data)}`);
  if (fork?.data?.from !== TASK || fork.data.to !== f.to)
    throw new Error("no ship.fork record");
  if (sess?.data?.forkOf !== srcSession)
    throw new Error("the fork's ship.session does not name its source");
  ok = true;
} catch (e) {
  say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
  if (client !== undefined && address !== "") {
    const screen = await createTerminalOps(client)
      .read(address, 40)
      .catch(() => undefined);
    if (screen !== undefined)
      say(`the source agent's screen ends:\n${tail(screen.text, 20)}`);
  }
} finally {
  if (core !== undefined) {
    for (const t of [forkTaskId, TASK].filter((x) => x !== "")) {
      const r = fleetctl(["teardown", t, "--force"]);
      say(
        `teardown ${t} exited ${r.code}: ${(r.out || r.err).split("\n").slice(-1)[0] ?? ""}`,
      );
    }
    session?.close();
    core.stop();
    say("private core stopped");
  }
  for (const folder of claudeFolders)
    rmSync(join(homedir(), ".claude", "projects", folder), {
      recursive: true,
      force: true,
    });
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
