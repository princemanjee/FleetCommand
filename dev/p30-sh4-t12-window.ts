// Task P30.SS2.SH4.T12 proof: the real Herdr window with this checkout's FleetView, hidden (dev/proof-window.ts), on a throwaway
// fleet with private cores, a Herdr home and a fleet home of its own. Nothing of the owner's is read or written; all names are
// made up. The stand-in agents (dev/p30-t96-fake-first-mate.ts) each write what they are given to a file of their own, so the
// proof reads who got a line and who did not. One of them runs in a second core, which the first one reaches as another machine.
//
// The task's "try it" steps:
//   1. An agent's terminal is opened: a line sent from the chat's box arrives there and nowhere else; so on the other machine;
//      back on a page the box writes to the First Mate again.
//   2. The First Mate's Plan has no error; FleetCommand's plan opens.
//   3. The plan's board, with a card that waits for three Tasks.
//   bun dev/p30-sh4-t12-window.ts <out folder> [fleet-view | fleet-view-lcars]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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

const out = resolve(process.argv[2] ?? "p30-sh4-t12-shots");
const look = process.argv[3] ?? "fleet-view";
mkdirSync(out, { recursive: true });
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30t12-")));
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
const HERE = "proof-one";
const AWAY = "proof-two";

const { startCore } = await import("./dev-gate.ts");
const { charterFile, loadCharter } = await import("../src/charter.ts");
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
const git = (...a: string[]) => spawnSync("git", a, { cwd: repo });
const fc = (...args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: home },
  });
  if (r.status !== 0)
    note(`fleetctl ${args.slice(0, 2).join(" ")}: ${r.stderr}`);
};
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
      fleet_name: HERE,
      name: HERE,
      failure_log: failures,
    }),
  );
  writeFileSync(join(home, "fleet.name"), `${HERE}\n`);
}
const add = (level: string, title: string, parent?: string, after?: string) =>
  fc(
    "plan",
    "add",
    "--level",
    level,
    "--title",
    title,
    ...(parent ? ["--parent", parent] : []),
    ...(after ? ["--after", after] : []),
  );
fc("plan", "init");
add("epic", "Harbour lights");
add("feature", "Signals", "P1");
add("sprint", "First pier", "P1.SS1");
const SHIP = "P1.SS1.SH1";
for (const t of ["Draw the pier", "Wire the lamps", "Paint the buoys"])
  add("task", t, SHIP);
add(
  "task",
  "Light the whole harbour once the pier, the lamps and the buoys are ready",
  SHIP,
  `${SHIP}.T1,${SHIP}.T2,${SHIP}.T3`,
);

// The limits its Machine settings page shows; start = false: nothing in here may start an agent.
{
  const file = charterFile(repo);
  const had = existsSync(file)
    ? readFileSync(file, "utf8")
    : "schema_version = 1\n";
  const machine = (n: string) =>
    `\n[[director.machines]]\nname = "${n}"\nmin_cloud = 1\nmax_cloud = 5\n`;
  writeFileSync(
    file,
    `${had}\n[director]\nstart = false\nclasses = ["claude-code"]\n\n[director.caps]\nclaude-code = 10\n${machine(HERE)}${machine(AWAY)}`,
  );
  if (loadCharter(repo).charter.director === undefined)
    throw new Error("the made-up charter has no limits");
}

const core = startCore(hc, home);
const away = startCore(hc, join(tree, "home-two"));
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
/** Starts a stand-in agent; what it is given goes to `<got>/<name>`. */
function agent(
  at: Record<string, string | undefined>,
  name: string,
  labels: Record<string, string>,
) {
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
    { env: at, encoding: "utf8", timeout: 60_000 },
  );
  if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}`);
  return String(JSON.parse(r.stdout).address);
}
const AGENTS = [
  "first-mate",
  "orchestrator",
  "cmd-p1.ss1.sh1.t1",
  "cmd-p1.ss1.sh1.t2",
];
/** Who has these words: each agent's name, as often as it got them. */
const holders = (words: string) =>
  AGENTS.flatMap((n) => {
    const f = join(got, n);
    const lines = existsSync(f) ? readFileSync(f, "utf8").split("\n") : [];
    return lines.filter((l) => l.includes(words)).map(() => n);
  });
async function arrives(words: string, who: string) {
  for (let i = 0; i < 60 && holders(words).length === 0; i++) {
    run(["shot", join(tree, "frame.png")]);
    await sleep(500);
  }
  await sleep(1500); // time for a second one to get it too
  check(
    holders(words).join() === who,
    `"${words}" reached ${holders(words).join(", ") || "nobody"} (wanted: ${who} alone)`,
  );
}
/** Waits with a frame asked for now and then: a hidden window draws only when asked. */
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(600))
    run(["shot", join(tree, "frame.png")]);
}
/** Goes on as soon as `f` holds; one that never does is a failure. */
async function until(f: () => boolean, what: string) {
  for (const end = Date.now() + 45_000; !f(); await frames(300))
    if (Date.now() > end) return check(false, `${what} is on show`);
}

let pressed = 0;
/** Presses a control by name, waiting for it to be drawn. */
async function press(part: string, name: string) {
  const file = join(appHome, "mods/fleet-view/.gen/window-press.json");
  let said = "no answer";
  for (const end = Date.now() + 60_000; Date.now() < end; ) {
    const tag = `t12-${++pressed}`;
    doIt(`fleet-view.words:press:${JSON.stringify({ part, name, tag })}`);
    await frames(1200);
    try {
      const a = JSON.parse(readFileSync(file, "utf8"));
      if (a.tag === tag && a.error === undefined)
        return check(true, `${name} was pressed`);
      said = a.error ?? said;
    } catch {}
  }
  shot(`failed-${name}`);
  check(false, `${name} was pressed (${said})`);
}

let win: ProofWindow | undefined;
try {
  const labelled = (space: string, tab: string, more = {}) => ({
    "herdr.space": space,
    "herdr.tab": tab,
    ...more,
  });
  agent(
    core.env,
    "first-mate",
    labelled("fleet-hq", "first-mate", { "fleet.role": "first-mate" }),
  );
  const orchestrator = agent(
    core.env,
    "orchestrator",
    labelled("fleet-hq", "orchestrator", { "fleet.role": "orchestrator" }),
  );
  const commander = (n: number) =>
    labelled("FleetCommand", `FleetCommand:${SHIP}.T${n}`, {
      "fleet.role": "commander",
      "fleet.task": `${SHIP}.T${n}`,
      "fleet.spacedock": "FleetCommand",
    });
  const mine = agent(core.env, "cmd-p1.ss1.sh1.t1", commander(1));
  const theirs = `${AWAY}/${agent(away.env, "cmd-p1.ss1.sh1.t2", commander(2))}`;
  const keep = ["HOME", "XDG_STATE_HOME", "HC_SESSION", "PATH"]
    .map((k) => `${k}='${away.env[k]}'`)
    .join(" ");
  const m = spawnSync(
    hc,
    [
      "machine",
      "add",
      "--via",
      `env ${keep} sh -c`,
      "--name",
      AWAY,
      "--session",
      away.env.HC_SESSION as string,
      "--json",
    ],
    { env: core.env, encoding: "utf8", timeout: 60_000 },
  );
  if (m.status !== 0) throw new Error(`second machine: ${m.stderr}`);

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
      // Lets this window's controls be pressed by name (mods/fleet-view/press.js), as the window check does.
      "mp.windowCheck": true,
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1200] }),
  );
  // Opened twice: Herdr shows its "Updated to" notice for a new home's whole first launch, over the corner of every picture.
  for (const launch of [1, 2]) {
    win = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-proof-p30t12-${process.pid}-${launch}`,
      log: join(tree, "window.log"),
    });
    for (let i = 0; run(["status"]).status !== 0; i++) {
      if (i > 240) throw new Error("no window");
      await sleep(500);
    }
    doIt("layout.switch", "--name", look);
    await frames(3000);
    if (launch === 2) break;
    win.close();
    for (let i = 0; i < 40 && run(["status"]).status === 0; i++)
      await sleep(250);
    // The second window opens on the First Mate's own Plan page, as one kept from before this task would.
    const file = join(appHome, "shared.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        "mp.project": "herdr-fleet-hq",
        "mp.view": { kind: "project", slug: "herdr-fleet-hq", tab: "plan" },
      }),
    );
  }
  await press("view", "mp-plan-none-act");
  check(
    /FleetCommand/.test(sharedOf("mp.view")?.slug),
    `"Open FleetCommand's plan" opens it (${sharedOf("mp.view")?.slug})`,
  );
  doIt("fleet-view.first-mate");
  await until(() => sharedOf("mp.fmTalk")?.address != null, "the conversation");

  const open = async (address: string) => {
    // The terminals come on show through the First Mate's, as the header's button brings them; then this one's tab.
    if (sharedOf("mp.center") !== "mp-terms")
      doIt("fleet-view.first-mate-terminal");
    await until(() => sharedOf("mp.center") === "mp-terms", "a terminal");
    doIt("agent.focus", "--terminal", address);
    await frames(3000);
  };
  note("---- 1. an agent's terminal on this machine");
  await open(mine);
  // Another one is picked, then the agent again: what is sent below goes to the agent.
  await press("chat", "mp-chat-to-first-mate");
  await press("chat", "mp-chat-to-terminal");
  doIt("fleet-view.chat-type:yes, light pier one");
  await frames(3000);
  shot("1-named-before-it-is-sent");
  check(holders("light pier one").length === 0, "nothing goes before the send");
  doIt("fleet-view.chat-send:yes, light pier one");
  await arrives("yes, light pier one", "cmd-p1.ss1.sh1.t1");
  shot("2-sent-to-the-agent");

  note("---- 1. an agent's terminal on another machine");
  await open(theirs);
  doIt("fleet-view.chat-send:yes, light pier two");
  await arrives("yes, light pier two", "cmd-p1.ss1.sh1.t2");
  shot("3-agent-on-another-machine");

  note("---- 1. the Orchestrator's own terminal, then a page");
  await open(orchestrator);
  doIt("fleet-view.chat-send:words for the made-up Orchestrator");
  await arrives("words for the made-up Orchestrator", "orchestrator");
  doIt("fleet-view.templates");
  await frames(5000);
  doIt("fleet-view.chat-send:words for the made-up First Mate");
  await arrives("words for the made-up First Mate", "first-mate");
  shot("4-back-on-a-page");

  note("---- 2. the First Mate's plan");
  doIt("fleet-view.go:project:herdr-fleet-hq@plan");
  await frames(6000);
  const at = sharedOf("mp.view");
  check(
    /FleetCommand/.test(at?.slug) && at?.tab === "plan",
    `the First Mate's Plan shows FleetCommand's (${at?.slug}, ${at?.tab})`,
  );
  // The same page is try-it step 3: the board under the plan, with the card that waits for three Tasks.
  shot("5-first-mate-plan-and-board");
  note("---- Machine settings (Earlier and Later: pressed in the test file)");
  doIt(`fleet-view.machine-limits:${HERE}`);
  await frames(7000);
  shot("6-machine-settings");
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
  );
} finally {
  win?.close();
  core.stop();
  away.stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
