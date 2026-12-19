// Real-core proof of the watcher's autocommit (plan task P22.SS3.SH1.T1, ticket 26).
//
// A private herdr-core, a throwaway fleet home, a throwaway sample repository with a throwaway bare
// origin, all in one temporary folder. A real Commander is dispatched (the class's cheapest model),
// the Berth gets an uncommitted file, and the real watcher (`runWatcher`) runs with the fleet
// setting `autocommit_after_minutes` = 0.25 (15 s). It shows:
//   A. while the Commander is working (a 60 s shell command) nothing is committed;
//   B. once it is idle past the setting, one `WIP: <task> autocommit` commit lands on the Task
//      branch, origin has the same tip, and the ledger holds berth.autocommit and berth.push;
//   C. with the Berth switched to main and a new uncommitted file, the idle Commander's file is
//      never committed (the old nudge goes out instead).
// Everything it started is torn down and the core stopped, pass or fail.
//
// Usage (from a source checkout): bun dev/p22-autocommit-proof.ts [--class claude-code] [--model M]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath } from "../src/ledger.ts";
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
const cls = findShipClass(arg("class") ?? "claude-code");
if (cls === undefined) {
  console.log("no such Ship Class");
  process.exit(2);
}
const model = arg("model") ?? cls.cheapModel;
const started = Date.now();
const say = (line: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${line}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const root = realpathSync(scratchDir("p22autocommit-"));
const fleetHome = join(root, "fleet-home");
const repo = join(root, "dock");
const bare = join(root, "origin.git");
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
const git = (cwd: string, ...args: string[]): string => {
  const r = run("git", args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err}`);
  return r.out;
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
const check = (cond: boolean, what: string): void => {
  if (!cond) throw new Error(`CHECK FAILED: ${what}`);
  say(`  ok: ${what}`);
};
const stateOf = async (address: string) =>
  (await listAgents(client as HcClient)).find((x) => x.address === address);

let ok = false;
let address = "";
let berth = "";
const stop = new AbortController();
let watching: Promise<unknown> | undefined;
const watcherLog: string[] = [];
say(`p22 autocommit proof: ${cls.name}, model ${model}, ${hostname()}`);
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  core = startCore(hc, fleetHome);
  say(`private core ${core.env.HC_SESSION}; fleet home ${fleetHome}`);

  must(run("git", ["init", "-q", "-b", "main"]), "git init");
  git(repo, "config", "user.email", "proof@example.invalid");
  git(repo, "config", "user.name", "proof");
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.remember/\n");
  git(repo, "add", "a.txt", ".gitignore");
  git(repo, "commit", "-q", "-m", "init");
  must(run("git", ["init", "-q", "--bare", bare], root), "git init --bare");
  git(repo, "remote", "add", "origin", bare);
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
      "Autocommit proof",
      "--desc",
      "This is a proof. Reply with the single word noted. Do not run any command, read any file or change anything.",
    ]),
    "fleetctl task add",
  );
  // The setting under test: 0.25 minutes = 15 s.
  const settingsFile = join(fleetHome, "settings.json");
  const settings = existsSync(settingsFile)
    ? (JSON.parse(readFileSync(settingsFile, "utf8")) as object)
    : { schema_version: 1 };
  writeFileSync(
    settingsFile,
    JSON.stringify({ ...settings, autocommit_after_minutes: 0.25 }),
  );
  say(`settings.json: autocommit_after_minutes = 0.25 (15 s)`);

  session = await connectHc({
    env: core.env as Record<string, string | undefined>,
    timeoutMs: 120_000,
  });
  client = createHcClient(session);
  await client.hello();
  const d = await dispatchTask(
    client,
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
  berth = d.berth.path;
  say(`dispatched ${cls.name} at ${address} in ${berth}`);
  const branch = `fleet/cmd/${TASK}`;
  const waitIdle = async (afterTurn: number, ms: number): Promise<number> => {
    const end = Date.now() + ms;
    for (;;) {
      const row = await stateOf(address);
      if (row?.state === "idle" && (row.turn ?? 0) > afterTurn)
        return row.turn ?? 0;
      if (row?.state === "blocked")
        await createTerminalOps(client as HcClient).keys(address, ["esc"]);
      if (Date.now() > end)
        throw new Error(
          `not idle after ${ms / 1000} s: ${JSON.stringify(row)}`,
        );
      await sleep(500);
    }
  };
  const turn1 = await waitIdle(0, 150_000);
  say(`first turn done (turn ${turn1})`);

  // The Commander never touches the file: the proof leaves it, the way an agent's leftover work sits.
  const headBefore = git(berth, "rev-parse", "HEAD");
  writeFileSync(join(berth, "leftover.txt"), "uncommitted work\n");
  say(
    `left leftover.txt uncommitted in the Berth; HEAD ${headBefore.slice(0, 10)}`,
  );

  // Start the real watcher.
  watching = runWatcher({
    connect: { env: core.env as Record<string, string | undefined> },
    fleetHome,
    pollMs: 500,
    berthPushMs: 3000,
    verifyMs: null,
    monitorMs: null,
    clonesMs: null,
    providerMs: null,
    routeMs: null,
    memoryMs: null,
    kernelMs: null,
    budgetCheckMs: null,
    quotaCheckMs: null,
    supervisorMs: null,
    nudgePollMs: null,
    chatPollMs: null,
    sleepAfterMs: null,
    staleScanMs: 3_600_000,
    log: (l) => {
      watcherLog.push(l);
      say(`  watcher: ${l}`);
    },
    signal: stop.signal,
  } as Parameters<typeof runWatcher>[0]);

  // A. A working Commander is not committed. A 60 s shell command keeps it working.
  await createTerminalOps(client).send(
    address,
    "Run the shell command `sleep 60` and then reply with the single word finished.",
  );
  for (let i = 0; i < 20 && (await stateOf(address))?.state !== "working"; i++)
    await sleep(500);
  check(
    (await stateOf(address))?.state === "working",
    "the Commander is working",
  );
  const workStart = Date.now();
  let samples = 0;
  while (Date.now() - workStart < 40_000) {
    const row = await stateOf(address);
    if (row?.state !== "working") break;
    samples++;
    check(
      git(berth, "rev-parse", "HEAD") === headBefore,
      `working ${Math.round((Date.now() - workStart) / 1000)} s: still no commit (setting is 15 s)`,
    );
    await sleep(10_000);
  }
  check(
    samples >= 3,
    `checked ${samples} times while it worked, more than 15 s past the setting`,
  );
  check(
    git(berth, "status", "--porcelain").includes("leftover.txt"),
    "leftover.txt still uncommitted after 40 s of work",
  );

  // B. Idle past the setting: one WIP commit and a push.
  await waitIdle(turn1, 150_000);
  say("the Commander is idle again; waiting for the autocommit");
  let sha = "";
  for (let i = 0; i < 90 && sha === ""; i++) {
    await sleep(1000);
    const subject = git(berth, "log", "-1", "--format=%s");
    if (subject === `WIP: ${TASK} autocommit`)
      sha = git(berth, "rev-parse", "HEAD");
  }
  if (sha === "") throw new Error("no autocommit within 90 s of idling");
  say(
    `git log on ${branch}:\n${git(berth, "log", "--stat", "-2", "--format=  %h %s")}`,
  );
  check(
    git(berth, "rev-list", "--count", `${headBefore}..HEAD`) === "1",
    "exactly one new commit",
  );
  check(git(berth, "status", "--porcelain") === "", "the Berth is clean");
  check(
    git(berth, "show", "--name-only", "--format=", "HEAD") === "leftover.txt",
    "the commit holds leftover.txt",
  );
  let originSha = "";
  for (let i = 0; i < 20 && originSha !== sha; i++) {
    originSha = git(
      bare,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    );
    if (originSha !== sha) await sleep(1000);
  }
  say(`origin (${bare}) ${branch} = ${originSha.slice(0, 10)}`);
  check(originSha === sha, "the throwaway origin has the autocommit's tip");
  const lines = readFileSync(ledgerPath(repo), "utf8").split(/\r?\n/);
  const auto = lines.find((l) => l.includes('"berth.autocommit"'));
  const push = lines.filter((l) => l.includes('"berth.push"')).at(-1);
  say(`ledger: ${auto}`);
  say(`ledger: ${push}`);
  check(auto?.includes(sha) === true, "berth.autocommit records the sha");
  check(push?.includes(sha) === true, "berth.push records the pushed sha");
  await sleep(20_000);
  check(
    git(berth, "rev-list", "--count", `${sha}..HEAD`) === "0",
    "20 s later still one commit: no second autocommit",
  );

  // C. A Berth on main is never committed.
  git(repo, "checkout", "-q", "-b", "parked");
  git(berth, "checkout", "-q", "main");
  const mainTip = git(berth, "rev-parse", "HEAD");
  writeFileSync(join(berth, "on-main.txt"), "must never be committed\n");
  say(
    `Berth switched to main (tip ${mainTip.slice(0, 10)}) with on-main.txt uncommitted`,
  );
  await sleep(45_000);
  check(
    git(berth, "rev-parse", "HEAD") === mainTip,
    "main did not move in 45 s",
  );
  check(
    git(berth, "status", "--porcelain").includes("on-main.txt"),
    "on-main.txt is still uncommitted",
  );
  check(
    watcherLog.some((l) => l.includes("on main, never committed")),
    "the watcher refused it: 'on main, never committed'",
  );
  const nudge = listInbox(repo, TASK).at(-1)?.line ?? "";
  say(`inbox (the old nudge): ${nudge}`);
  check(
    nudge.includes("uncommitted changes"),
    "the old nudge was sent instead",
  );
  ok = true;
} catch (e) {
  say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  stop.abort();
  await watching?.catch(() => undefined);
  if (core !== undefined) {
    try {
      if (berth !== "")
        run("git", ["checkout", "-q", "-f", "fleet/cmd/" + TASK], berth);
    } catch {
      // teardown --force follows
    }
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
      else await sleep(2000);
    }
  }
  say(`RESULT ${ok ? "PASS" : "FAIL"}`);
}
process.exit(ok ? 0 : 1);
