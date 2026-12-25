// Real proof of a card comment to an agent on another machine, and to one that has ended (plan task P21.SS2.SH1.T2).
//
// Two private herdr-cores, each with a fleet home and a repository named `dock` of its own, all in a temporary folder.
// The first is linked to the second as the machine `far` (`hc machine add --via`). A real Claude Code Commander on its
// cheapest model is dispatched on `far`; the comment is written here. This machine's watcher must type it to that agent,
// which answers on its card. Then its terminal is ended: a second comment must be saved and not sent, with the reason.
//
// Usage (from a source checkout, macOS or Linux): bun dev/p21-linked-proof.ts
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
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

const started = Date.now();
const say = (l: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${l}`);
const word = `lantern${Math.floor(1000 + Math.random() * 9000)}`;
const cls = findShipClass("claude-code");
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
});
const root = realpathSync(scratchDir("p21ln-"));
// Every agent's `fleetctl` is this checkout's, not the installed one.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(
  join(bin, "fleetctl"),
  `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`,
);
chmodSync(join(bin, "fleetctl"), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
for (const k of [
  "HC_SOCKET",
  "HC_TERMINAL_SOCKET",
  "HC_TERMINAL_ID",
  "HC_SCOPE",
  "FLEET_COMMANDER_TASK",
  "FLEET_AGENT",
])
  delete process.env[k];

interface Machine {
  core: GateCore;
  repo: string;
  run(program: string, ...args: string[]): string;
  fleetctl(...args: string[]): string;
}
const machines: Machine[] = [];
function machine(name: string): Machine {
  if (hc === undefined) throw new Error("no hc");
  const home = join(root, name, "home");
  const repo = join(root, name, "dock");
  for (const d of [home, repo]) mkdirSync(d, { recursive: true });
  const core = startCore(hc, home);
  const run = (program: string, ...args: string[]): string => {
    const r = spawnSync(program, args, {
      cwd: repo,
      env: core.env,
      encoding: "utf8",
      timeout: 120_000,
    });
    if (r.status !== 0)
      throw new Error(`${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  };
  const m: Machine = {
    core,
    repo,
    run,
    fleetctl: (...a) => run(process.execPath, cli, ...a),
  };
  machines.push(m);
  run("git", "init", "-q", "-b", "main");
  run("git", "config", "user.email", "proof@example.invalid");
  run("git", "config", "user.name", "proof");
  run("git", "commit", "-q", "--allow-empty", "-m", "init");
  m.fleetctl("commission", repo);
  const plan = join(root, name, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  m.fleetctl("plan", "import", plan);
  m.fleetctl(
    ...["task", "add", "--parent", SHIP, "--id", TASK],
    ...["--title", "Answer the owner's comments", "--desc"],
    "This is a proof run. Wait for a message. When a comment on the card comes, do only what it asks, with fleetctl, and change no file.",
  );
  return m;
}
const use = (m: Machine) => {
  for (const [k, v] of Object.entries(m.core.env))
    if (v !== undefined) process.env[k] = v;
};
const comments = (m: Machine): TaskComment[] =>
  JSON.parse(m.fleetctl("task", "comments", TASK, "--json"));

const stop = new AbortController();
let watching: Promise<unknown> | undefined;
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
let ok = false;
try {
  const near = machine("near");
  const far = machine("far");
  const e = far.core.env;
  near.run(
    hc as string,
    ...["machine", "add", "--name", "far", "--session", String(e.HC_SESSION)],
    ...["--via", `env XDG_STATE_HOME='${e.XDG_STATE_HOME}' sh -c`, "--json"],
  );
  say("two private cores run; the first is linked to the second as `far`");

  use(far);
  session = await connectHc({ env: far.core.env, timeoutMs: 120_000 });
  const client = createHcClient(session);
  await client.hello();
  const d = await dispatchTask(
    client,
    {
      task: TASK,
      repo: far.repo,
      kind: "scout",
      shipClass: cls,
      model: cls.cheapModel,
      readyTimeoutMs: 180_000,
    },
    {},
  );
  say(`dispatched on far at ${d.address}`);
  for (let i = 0; ; i++) {
    const row = (await listAgents(client)).find((x) => x.address === d.address);
    if (row?.state === "blocked")
      await createTerminalOps(client).keys(d.address, ["enter"]);
    if (row?.state !== "working" && (row?.turn ?? 0) > 0) break;
    if (i > 160) throw new Error("the agent never finished its first turn");
    await sleep(500);
  }

  use(near);
  // The shared plan names the machine the work runs on, as a dispatch there writes it.
  near.fleetctl("plan", "set", TASK, "--machine", "far");
  const ask = `Please answer this comment on the card with the word ${word}`;
  say(
    `here: ${near.fleetctl("task", "note", TASK, ask, "--by", "admiral").replace(/\n/g, " | ")}`,
  );
  watching = runWatcher({
    fleetHome: near.core.env.FLEET_HOME as string,
    connect: { env: near.core.env },
    signal: stop.signal,
    log: (l) => say(`  watcher here: ${l}`),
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
  });
  const answer = () =>
    comments(far).find((c) => c.kind === "agent" && c.text.includes(word));
  const receipt = () => comments(near).find((c) => c.text === ask)?.receipt;
  for (
    const end = Date.now() + 120_000;
    !answer() || receipt()?.state !== "completed";
    await sleep(1500)
  ) {
    if (Date.now() > end)
      throw new Error(`not in time: ${JSON.stringify([answer(), receipt()])}`);
    for (const a of await listAgents(client))
      if (a.state === "blocked")
        await createTerminalOps(client).keys(a.address, ["enter"]);
  }
  say(`the agent's answer, on far: ${JSON.stringify(answer())}`);
  say(`the receipts, here: ${JSON.stringify(receipt())}`);

  far.run(hc as string, "kill", d.address);
  await sleep(2000);
  const late = near.fleetctl("task", "note", TASK, "One more", "--by", "ty");
  say(`its terminal ended; here: ${late.replace(/\n/g, " | ")}`);
  const kept = comments(near).find((c) => c.text === "One more");
  say(`on the card: ${JSON.stringify(kept)}`);
  if (!late.includes("not sent: its agent was started on far"))
    throw new Error("the ended agent was not said");
  if (kept?.notSent === undefined || kept.receipt !== undefined)
    throw new Error("the card does not say it was not sent");
  ok = true;
} catch (e) {
  say(`FAILED: ${(e as Error).message}`);
} finally {
  stop.abort();
  await Promise.race([watching, sleep(5000)]).catch(() => {});
  session?.close();
  for (const m of machines) m.core.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
console.log(ok ? "RESULT PASS" : "RESULT FAIL");
process.exit(ok ? 0 : 1);
