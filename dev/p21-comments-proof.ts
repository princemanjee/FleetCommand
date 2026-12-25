// Real-machine proof of a card's comments (plan task P21.SS2.SH1.T2, ticket 15).
//
// The real Herdr window with this checkout's FleetView, on a private herdr-core, a Herdr home, a fleet home and a sample
// repository of its own in a temporary folder. A real Claude Code Commander on its cheapest model is dispatched on a
// Task. A comment holding a word the agent has never seen is typed on the Task's card (`plan-comment:<task>|<words>`
// puts it in the card's box and sends it, as the button does). The watcher delivers it; the agent answers with
// `fleetctl task note`, then reports. The answer and the report must show on the card, and the comment must carry its
// receipts. Frames: 0 the board, 1 the comment as sent, 2 the card with the agent's answer. Nothing real is read or changed.
//
// Usage (from a source checkout): bun dev/p21-comments-proof.ts <out folder> [--model M]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import type { TaskComment } from "../src/task-comments.ts";
import { runWatcher } from "../src/watcher.ts";
import {
  type GateCore,
  SAMPLE_PLAN,
  SHIP,
  startCore,
  TASK,
} from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const PLATFORM = process.platform as Platform;
const out = resolve(process.argv[2] ?? "p21-comments");
mkdirSync(out, { recursive: true });
const cls = findShipClass("claude-code");
const mi = process.argv.indexOf("--model");
const model = mi < 0 ? cls.cheapModel : process.argv[mi + 1];
const started = Date.now();
const say = (l: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${l}`);
const word = `lantern${Math.floor(1000 + Math.random() * 9000)}`;

const root = realpathSync(scratchDir("p21cm-"));
const fleetHome = join(root, "fleet-home");
const appHome = join(root, "herdr-home");
const repo = join(root, "dock");
const bin = join(root, "bin");
for (const d of [fleetHome, appHome, repo, bin]) mkdirSync(d);
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
// The agent's `fleetctl` is this checkout's, not the installed one.
if (PLATFORM === "win32")
  writeFileSync(
    join(bin, "fleetctl.cmd"),
    `@"${process.execPath}" "${cli}" %*\r\n`,
  );
else {
  writeFileSync(
    join(bin, "fleetctl"),
    `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`,
  );
  chmodSync(join(bin, "fleetctl"), 0o755);
}
process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
process.env.FLEET_HOME = fleetHome;
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

let core: GateCore | undefined;
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
let win: ProofWindow | undefined;
let watching: Promise<unknown> | undefined;
const stop = new AbortController();
let ok = false;
const must = (program: string, args: string[], cwd = repo): string => {
  const r = spawnSync(program, args, {
    cwd,
    env: core?.env ?? process.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  if (r.status !== 0)
    throw new Error(`${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
};
const fleetctl = (...a: string[]) => must(process.execPath, [cli, ...a]);
const comments = (): TaskComment[] =>
  JSON.parse(fleetctl("task", "comments", TASK, "--json"));
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  const app = findHerdrApp({ includeDefault: true });
  if (hc === undefined || !app) throw new Error("no hc or no herdr-app");
  core = startCore(hc, fleetHome);
  for (const k of [
    "HC_SOCKET",
    "HC_TERMINAL_SOCKET",
    "HC_TERMINAL_ID",
    "HC_SCOPE",
    "FLEET_COMMANDER_TASK",
    "FLEET_AGENT",
  ])
    delete process.env[k];
  for (const [k, v] of Object.entries(core.env))
    if (v !== undefined) process.env[k] = v;

  must("git", ["init", "-q", "-b", "main"]);
  must("git", ["config", "user.email", "proof@example.invalid"]);
  must("git", ["config", "user.name", "proof"]);
  must("git", ["commit", "-q", "--allow-empty", "-m", "init"]);
  fleetctl("commission", repo);
  const plan = join(root, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  fleetctl("plan", "import", plan);
  fleetctl(
    ...["task", "add", "--parent", SHIP, "--id", TASK],
    ...["--title", "Answer the owner's comments"],
    "--desc",
    "This is a proof run. Wait for a message. When a comment on the card comes, do only what it asks, with fleetctl, and change no file.",
  );
  // An old note, written before this Task: it must show as it is.
  fleetctl("task", "note", TASK, "An older note of an agent", "--by", "alice");

  session = await connectHc({ env: core.env, timeoutMs: 120_000 });
  const client = createHcClient(session);
  await client.hello();
  const d = await dispatchTask(
    client,
    {
      task: TASK,
      repo,
      kind: "scout",
      shipClass: cls,
      model,
      readyTimeoutMs: 180_000,
    },
    {},
  );
  say(`dispatched ${cls.name} (${model}) at ${d.address}`);

  const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const run = (a: string[]) =>
    spawnSync(app, a, {
      env,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
  const shot = (name: string) => {
    const f = join(out, `${name}.png`);
    const r = run(["shot", f]);
    say(`frame ${f} ${r.status === 0 ? "" : r.stderr}`);
  };
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1300] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p21c-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  // A window kept off every screen runs a page's timers only while something drives it, so it is driven while it waits.
  const drive = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(1500))
      run(["do", "fleet-view.go:project:local:dock@plan"]);
  };
  await drive(15_000);
  shot("0-board");

  // The comment goes out while no watcher runs, so frame 1 shows it accepted and not yet delivered.
  const ask = `Please answer this comment on the card with the word ${word}, then run: fleetctl report done "answered the comment"`;
  run(["do", `fleet-view.plan-comment:${TASK}|${ask}`]);
  const mine = () => comments().find((c) => c.text === ask);
  for (let i = 0; mine() === undefined; i++) {
    if (i > 40) {
      shot("0-no-comment");
      throw new Error("the window's comment never became a note");
    }
    await drive(500);
  }
  say(`the card's comment is a note: ${JSON.stringify(mine())}`);
  if (mine()?.kind !== "owner" || mine()?.receipt?.state !== "accepted")
    throw new Error("the comment is not the owner's with an accepted receipt");
  await drive(8000);
  shot("1-comment-sent");

  const off = {
    verifyMs: null,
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
    landMs: null,
  };
  watching = runWatcher({
    fleetHome,
    connect: { env: core.env },
    signal: stop.signal,
    log: (l) => say(`  watcher: ${l}`),
    ...off,
  });
  const find = () => {
    const all = comments();
    return {
      note: all.find(
        (c) =>
          c.source === "note" && c.kind === "agent" && c.text.includes(word),
      ),
      report: all.find((c) => c.source === "report" && c.state === "done"),
      receipt: all.find((c) => c.text === ask)?.receipt,
    };
  };
  const deadline = Date.now() + 4 * 60_000;
  let got = find();
  let last = "";
  while (!got.note || !got.report || got.receipt?.state !== "completed") {
    if (Date.now() > deadline) {
      shot("2-timed-out");
      throw new Error(`not all seen in time: ${JSON.stringify(got)}`);
    }
    for (const a of await listAgents(client))
      if (a.state === "blocked") {
        say("the agent is at a permission prompt; pressing enter");
        await createTerminalOps(client).keys(a.address, ["enter"]);
      }
    if (got.receipt?.state !== last) {
      last = got.receipt?.state ?? "";
      say(`the comment's receipt: ${last}`);
    }
    await sleep(1500);
    got = find();
  }
  say(`the agent's answer: ${JSON.stringify(got.note)}`);
  say(`the agent's report: ${JSON.stringify(got.report)}`);
  say(`the comment's receipts: ${JSON.stringify(got.receipt)}`);
  // Nothing is pressed: the open card reads its comments again by itself.
  await drive(9000);
  shot("2-agent-answered");
  const all = fleetctl("task", "comments", TASK);
  writeFileSync(join(out, "comments.txt"), `${all}\n`);
  console.log(all);
  ok = true;
} catch (e) {
  say(`FAILED: ${(e as Error).message}`);
} finally {
  stop.abort();
  await Promise.race([watching, sleep(5000)]).catch(() => {});
  win?.close();
  session?.close();
  core?.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
console.log(ok ? "RESULT PASS" : "RESULT FAIL");
process.exit(ok ? 0 : 1);
