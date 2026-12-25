// Real-machine proof of the landing of an idle catch-up worker (plan task P30.SS1.SH1.T46).
//
// A private herdr-core and a throwaway fleet home with two throwaway repositories, each with an
// accepted Task that conflicts with main and a bare origin beside it. Both landings send a real
// Claude Code worker on the cheapest model, at the same time, with a brief that makes it misbehave:
//   finished   merges main, commits, pushes, and stops without a report. It must land within two
//              minutes of standing idle, with the watcher's own pace and no message.
//   conflict   starts the merge and stops with the conflict left. It must get exactly one message
//              naming the file, and `fleetctl land status` must say so.
// Everything it started is torn down and the core stopped, pass or fail.
//
// Usage (from a source checkout): bun dev/p30-t46-idle-worker-proof.ts [--model M]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closeAgent, findShipClass, listAgents } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
import {
  enqueueLanding,
  LAND_LANDED_EVENT,
  readLandQueue,
  runLandQueue,
} from "../src/land.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import { scratchDir } from "../src/scratch.ts";
import { selfCommand } from "../src/self-command.ts";
import { runWatcher } from "../src/watcher.ts";
import { type GateCore, startCore } from "./dev-gate.ts";

const PLATFORM = process.platform as Platform;
const LIMIT_MS = 120_000;
const cls = findShipClass("claude-code");
const at = process.argv.indexOf("--model");
const model = at < 0 ? cls.cheapModel : process.argv[at + 1];
const started = Date.now();
const say = (line: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${line}`);

const root = realpathSync(scratchDir("p30t46-"));
const fleetHome = join(root, "fleet-home");
mkdirSync(fleetHome);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A commissioned repository whose accepted Task `task` conflicts with main in shared.txt. */
async function dock(name: string, task: string): Promise<string> {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "proof@example.invalid");
  git(dir, "config", "user.name", "proof");
  const commit = (text: string) => {
    writeFileSync(join(dir, "shared.txt"), text);
    git(dir, "add", "-f", "shared.txt");
    git(dir, "commit", "-q", "-m", text.trim());
  };
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n.remember/\n");
  git(dir, "add", ".gitignore");
  commit("base\n");
  git(root, "init", "-q", "--bare", "-b", "main", `${dir}-origin.git`);
  git(dir, "remote", "add", "origin", `${dir}-origin.git`);
  git(dir, "push", "-q", "origin", "main");
  commission(dir, { fleetHome });
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    `schema_version = 1\n\n[merge]\npolicy = "merge-commit"\n\n[land]\nauto = true\n`,
  );
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "P" });
  await addItem(dir, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(dir, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(dir, {
    level: "task",
    id: task,
    parent: "S1",
    title: "Change shared.txt",
    description: "Try it: 1. Read shared.txt.",
  } as Parameters<typeof addItem>[1]);
  git(dir, "checkout", "-q", "-b", `fleet/cmd/${task}`);
  commit("branch side\n");
  git(dir, "checkout", "-q", "main");
  await acceptItem(dir, task, "good work");
  commit("main side\n");
  return dir;
}

const BRIEFS = {
  finished:
    "Run `git merge main`. In shared.txt keep both sides' lines and remove the conflict markers, then `git add shared.txt`, `git commit --no-edit` and `git push origin HEAD`. Then stop and say finished. Do not run fleetctl.",
  conflict:
    "Run `git merge main` once. It ends in a conflict in shared.txt: leave it exactly as it is, change nothing, commit nothing, and stop. Say stopped. Do not run fleetctl.",
};
type Case = keyof typeof BRIEFS;

let core: GateCore | undefined;
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
const stop = new AbortController();
let watching: Promise<unknown> | undefined;
let ok = false;
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  core = startCore(hc, fleetHome);
  // The landing's own steps connect by this process's environment: the private core, never the real one.
  for (const k of ["HC_SOCKET", "HC_TERMINAL_SOCKET", "HC_TERMINAL_ID"])
    delete process.env[k];
  delete process.env.HC_SCOPE;
  for (const [k, v] of Object.entries(core.env))
    if (v !== undefined) process.env[k] = v;
  process.env.FLEETCTL_NO_ICON = "1";
  process.env.FLEETCTL_NO_ROSTER_SYNC = "1";
  delete process.env.FLEETCTL_NO_AUTOLAND;
  say(`private core ${core.env.HC_SESSION}; everything is in ${root}`);

  session = await connectHc({ env: core.env, timeoutMs: 120_000 });
  const client = createHcClient(session);
  await client.hello();

  const cases: { name: Case; task: string; dir: string }[] = [
    { name: "finished", task: "T1", dir: await dock("finished", "T1") },
    { name: "conflict", task: "T2", dir: await dock("conflict", "T2") },
  ];
  await Promise.all(
    cases.map(async (c) => {
      await enqueueLanding(c.dir, c.task);
      const r = await runLandQueue(c.dir, {
        dispatchCatchup: async (repo, task) => {
          const d = await dispatchTask(
            client,
            {
              task,
              repo,
              kind: "build",
              shipClass: cls,
              model,
              brief: BRIEFS[c.name],
              readyTimeoutMs: 120_000,
            },
            {},
          );
          return `worker ${d.address}`;
        },
      });
      if (r.catchingUp.length !== 1)
        throw new Error(`${c.name}: no worker was sent: ${JSON.stringify(r)}`);
      say(`${c.name}: worker sent (${r.catchingUp[0]?.reason})`);
    }),
  );

  watching = runWatcher({
    fleetHome,
    connect: { env: core.env },
    signal: stop.signal,
    log: (l) => say(`  watcher: ${l}`),
    // landMs is the watcher's own, and so is the inbox: they are what is proved.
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
  });

  const count = (dir: string, kind: string) =>
    readLedger(ledgerPath(dir)).records.filter((r) => r.kind === kind).length;
  const landStatusOf = (dir: string): string => {
    const [p, ...lead] = selfCommand();
    const r = spawnSync(
      p as string,
      [...lead, "land", "status", "--root", dir],
      { env: process.env, encoding: "utf8", timeout: 60_000 },
    );
    return `${r.stdout}${r.stderr}`.trim();
  };
  const [finished, conflict] = cases as [(typeof cases)[0], (typeof cases)[0]];
  let idleAt: number | undefined;
  let landedAfter: number | undefined;
  let said = "";
  const deadline = Date.now() + 5 * 60_000;
  while (landedAfter === undefined || said === "") {
    if (Date.now() > deadline)
      throw new Error(
        `not both seen in time: landed ${landedAfter !== undefined}, told ${said !== ""}; ${JSON.stringify(cases.map((c) => readLandQueue(c.dir)))}`,
      );
    for (const a of await listAgents(client))
      if (a.state === "blocked")
        await createTerminalOps(client).keys(a.address, ["enter"]);
    const merged =
      spawnSync(
        "git",
        ["merge-base", "--is-ancestor", "main", `fleet/cmd/${finished.task}`],
        { cwd: finished.dir },
      ).status === 0;
    const row = (await listAgents(client)).find((a) =>
      JSON.stringify(a).includes(`cmd-${finished.task}`),
    );
    if (idleAt === undefined && merged && row?.state === "idle") {
      idleAt = Date.now();
      say("finished: its worker merged main and stands idle, with no report");
    }
    if (landedAfter === undefined && count(finished.dir, LAND_LANDED_EVENT)) {
      landedAfter = Date.now() - (idleAt ?? started);
      say(`finished: landed ${Math.round(landedAfter / 1000)}s after that`);
    }
    if (said === "" && count(conflict.dir, "land.told") > 0) {
      said = landStatusOf(conflict.dir);
      say(`conflict: land status says:\n${said}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (landedAfter > LIMIT_MS)
    throw new Error(`landed after ${landedAfter} ms, over ${LIMIT_MS}`);
  if (count(finished.dir, "ship.report") > 0)
    throw new Error("the finished worker did report; this proves nothing");
  if (count(finished.dir, "inbox.accepted") > 0)
    throw new Error("the finished worker was sent a message");
  const text = git(finished.dir, "show", "main:shared.txt");
  if (!text.includes("branch side") || !text.includes("main side"))
    throw new Error(`main does not hold both sides: ${text}`);
  // The message is typed at its prompt, and never a second one, over the next look.
  const until = Date.now() + 65_000;
  while (Date.now() < until && !count(conflict.dir, LAND_LANDED_EVENT))
    await new Promise((r) => setTimeout(r, 500));
  const messages = readLedger(ledgerPath(conflict.dir)).records.filter(
    (r) => r.kind === "inbox.accepted",
  );
  say(`conflict: its message: ${messages[0]?.data?.text}`);
  if (messages.length !== 1)
    throw new Error(`${messages.length} messages sent, not one`);
  if (count(conflict.dir, "inbox.delivered") !== 1)
    throw new Error("the message was not typed to the worker");
  if (!said.includes("still in conflict: shared.txt"))
    throw new Error("land status does not name what is missing");
  say(
    `conflict: afterwards ${landStatusOf(conflict.dir).replace(/\s+/g, " ")}`,
  );
  ok = true;
} catch (e) {
  say(`failed: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  stop.abort();
  await watching?.catch(() => {});
  if (session !== undefined) {
    const client = createHcClient(session);
    for (const a of await listAgents(client).catch(() => []))
      await closeAgent(client, a.address).catch(() => {});
    session.close();
  }
  core?.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
console.log(ok ? "RESULT PASS" : "RESULT FAIL");
process.exit(ok ? 0 : 1);
