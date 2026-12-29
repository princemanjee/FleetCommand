// Task P30.SS2.SH1.T13 proof: the real Herdr window with this checkout's FleetView, hidden (dev/proof-window.ts), on a
// throwaway fleet home, Herdr home and private core. Nothing of the owner's is read or written; all names are made up.
// Stand-in agents (dev/p30-t96-fake-first-mate.ts) write what they are given to a file, so the proof reads who got a line.
//
// The task's "try it" steps:
//   1. The Orchestrator writes a line; the window is closed and opened: the line is in the chat.
//   2. A line is typed into an agent's terminal (from the chat's box): it is in the chat history once, also after a restart.
//   3. Two lines are in the owner-input backup that no agent has: A marked "May have arrived" (a superseded receipt), B not
//      (the control). After the restart B is typed, A is not, and the chat says A may have arrived.
//   bun dev/p30-sh1-t13-window.ts <out folder> [fleet-view | fleet-view-lcars]
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-sh1-t13-shots");
const look = process.argv[3] ?? "fleet-view";
mkdirSync(out, { recursive: true });
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30t13-")));
const user = join(tree, "user");
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const got = join(tree, "got");
const repo = join(user, "FleetCommand");
for (const d of [user, home, appHome, got, repo])
  mkdirSync(d, { recursive: true });
process.env.HOME = user;
process.env.USERPROFILE = user;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const cli = join(top, "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
let failed = 0;
const note = (l: string) => {
  const s = l.replaceAll(tree, "<proof>");
  log.push(s);
  console.log(s);
};
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const fc = (...args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: home },
  });
  if (r.status !== 0)
    note(`fleetctl ${args.slice(0, 2).join(" ")}: ${r.stderr}`);
};
const git = (...a: string[]) => spawnSync("git", a, { cwd: repo });
git("init", "-q");
git("remote", "add", "origin", "https://example.invalid/FleetCommand.git");
git(
  "-c",
  "user.name=proof",
  "-c",
  "user.email=proof@example.invalid",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "init",
);
fc("commission", ".");
{
  const file = join(home, "settings.json");
  const had = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { schema_version: 1 };
  const failures = join(tree, "failures.md");
  writeFileSync(failures, "# Failures\n");
  writeFileSync(
    file,
    JSON.stringify({
      ...had,
      fleet_name: "proof-one",
      name: "proof-one",
      failure_log: failures,
    }),
  );
  writeFileSync(join(home, "fleet.name"), "proof-one\n");
}
/** The ledger lines `fleetctl say` writes: the Orchestrator's, the First Mate's, and the owner's. */
const say = (from: string, to: string, text: string, ago: number) =>
  JSON.stringify({
    v: 1,
    id: crypto.randomUUID(),
    ts: new Date(Date.now() - ago * 60_000).toISOString(),
    kind: "message.say",
    actor: from,
    data: { from, to, text },
  });
appendFileSync(
  join(repo, ".fleet", "ledger", "events.jsonl"),
  `${[
    say("ty", "first-mate", "Is pier one lit yet?", 9),
    say("first-mate", "ty", "Pier one is lit, Fleet Admiral.", 8),
    say(
      "orchestrator",
      "ty",
      "Orchestrator here: the harbour lamps are all lit.",
      5,
    ),
  ].join("\n")}\n`,
);

const core = startCore(hc, home);
const env: Record<string, string | undefined> = {
  ...core.env,
  HOME: user,
  USERPROFILE: user,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const doIt = (...a: string[]) => {
  const r = run(["do", ...a]);
  if (r.status !== 0) note(`do ${a.join(" ")}: ${r.stderr}${r.stdout}`);
};
const shot = (n: string) => {
  const r = run(["shot", join(out, `${n}-${look}.png`)]);
  note(`picture ${n}-${look}.png ${r.status === 0 ? "" : r.stderr}`);
};
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(600))
    run(["shot", join(tree, "frame.png")]);
}
async function until(f: () => boolean, what: string) {
  for (const end = Date.now() + 45_000; !f(); await frames(300))
    if (Date.now() > end) return check(false, `${what} is on show`);
}
const AGENT = "cmd-p1.ss1.sh1.t1";
const heard = (words: string) => {
  const f = join(got, AGENT);
  return (existsSync(f) ? readFileSync(f, "utf8").split("\n") : []).filter(
    (l) => l.includes(words),
  ).length;
};
function agent(name: string, labels: Record<string, string>) {
  const cwd = join(user, labels["herdr.space"] ?? "x");
  mkdirSync(cwd, { recursive: true });
  const r = spawnSync(
    hc,
    [
      "run",
      "--cwd",
      cwd,
      "--bg",
      "--json",
      "--no-parent",
      "--name",
      name,
      ...Object.entries({ "fleet.class": "claude-code", ...labels }).flatMap(
        ([k, v]) => ["--label", `${k}=${v}`],
      ),
      "--",
      process.execPath,
      join(import.meta.dir, "p30-t96-fake-first-mate.ts"),
      join(got, name),
      join(tree, "end"),
    ],
    { env: core.env, encoding: "utf8", timeout: 60_000 },
  );
  if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}`);
  return String(JSON.parse(r.stdout).address);
}
/** The window's backup of the owner's inputs: its part files, as lines. */
const backupDir = join(appHome, "mods", "fleet-view", ".gen", "owner-inputs");
const backupLines = () =>
  existsSync(backupDir)
    ? readdirSync(backupDir)
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) =>
          readFileSync(join(backupDir, f), "utf8")
            .split("\n")
            .filter((l) => l.trim())
            .map((l) => JSON.parse(l)),
        )
    : [];

let win: ProofWindow | undefined;
async function launch(n: number) {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30t13-${process.pid}-${n}`,
    log: join(tree, "window.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(500);
  }
  doIt("layout.switch", "--name", look);
  await frames(3000);
}
async function stop() {
  win?.close();
  for (let i = 0; i < 40 && run(["status"]).status === 0; i++) await sleep(250);
}
try {
  const labelled = (space: string, tab: string, more = {}) => ({
    "herdr.space": space,
    "herdr.tab": tab,
    ...more,
  });
  agent(
    "first-mate",
    labelled("fleet-hq", "first-mate", { "fleet.role": "first-mate" }),
  );
  const mine = agent(
    AGENT,
    labelled("FleetCommand", "FleetCommand:P1.SS1.SH1.T1", {
      "fleet.role": "commander",
      "fleet.task": "P1.SS1.SH1.T1",
      "fleet.spacedock": "FleetCommand",
    }),
  );
  const said: string[] = [];
  if (
    runInstallCommand(["ui"], {
      out: (l) => said.push(l),
      err: (l) => said.push(l),
      herdrHome: appHome,
      env,
      srcDir: join(top, "src"),
      execPath: process.execPath,
      ask: () => false,
    }) !== 0
  )
    throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      layout: look,
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1200] }),
  );
  // Opened twice: Herdr shows its "Updated to" notice for a new home's whole first launch, over the corner of every picture.
  await launch(0);
  await stop();
  await launch(1);
  doIt("fleet-view.first-mate");
  await until(() => sharedOf("mp.fmTalk")?.address != null, "the conversation");
  await frames(4000);
  shot("1a-orchestrator-line-before-restart");

  note("---- 2. a line typed into an agent's terminal");
  doIt("fleet-view.first-mate-terminal");
  await until(() => sharedOf("mp.center") === "mp-terms", "a terminal");
  doIt("agent.focus", "--terminal", mine);
  await frames(3000);
  doIt("fleet-view.chat-send:type-one for the pier");
  for (let i = 0; i < 40 && heard("type-one") === 0; i++) await frames(600);
  await frames(2000);
  check(
    heard("type-one") === 1,
    `the agent got "type-one" ${heard("type-one")} time(s)`,
  );
  shot("2a-typed-line-in-history");
  const first = backupLines().find((x) => x.text === "type-one for the pier");
  check(Boolean(first), "the typed line is in the owner-input backup");
  await stop();

  note(
    "---- 3. two lines the agent has not got, A marked May have arrived and B not; the window is started again",
  );
  const day = readdirSync(backupDir).find((f) =>
    f.endsWith(".jsonl"),
  ) as string;
  // `act`: how a terminal line is sent again, as a line typed on an agent's page carries it (chat.js, the page's own box).
  const seed = (id: string, text: string) => ({
    ...first,
    id,
    text,
    at: new Date().toISOString(),
    act: { type: "terminal" },
  });
  const A = seed("oi-20261228T120000001-aaaaaa", "seed-A may have arrived");
  const B = seed("oi-20261228T120000002-bbbbbb", "seed-B control");
  appendFileSync(
    join(backupDir, day),
    `${[JSON.stringify(A), JSON.stringify(B), JSON.stringify({ v: 1, receipt: A.id, step: "superseded", err: "the window changed while it was typed. Look in its terminal; it is not typed again.", at: new Date().toISOString() })].join("\n")}\n`,
  );
  await launch(2);
  doIt("fleet-view.first-mate");
  await until(() => sharedOf("mp.fmTalk")?.address != null, "the conversation");
  doIt("fleet-view.first-mate-terminal");
  await until(() => sharedOf("mp.center") === "mp-terms", "a terminal");
  doIt("agent.focus", "--terminal", mine);
  for (let i = 0; i < 60 && heard("seed-B") === 0; i++) await frames(600);
  await frames(4000);
  check(
    heard("seed-B") === 1,
    `the control line B was typed ${heard("seed-B")} time(s)`,
  );
  check(
    heard("seed-A") === 0,
    `the marked line A was typed ${heard("seed-A")} time(s) after the restart`,
  );
  check(
    heard("type-one") === 1,
    `"type-one" was typed ${heard("type-one")} time(s) in all`,
  );
  shot("3a-after-restart");
  doIt("fleet-view.first-mate");
  await frames(4000);
  shot("3b-chat-after-restart");
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
  );
} finally {
  win?.close();
  core.stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
