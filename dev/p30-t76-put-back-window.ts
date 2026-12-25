// Task P30.SS1.SH1.T76 proof: the Tasks tab of a real, hidden Herdr window on a throwaway home, core and project with a
// made-up fleet, machine name and plan. The plan is saved, changed, and then an old copy with a change of its own is
// written over its shared file, as an older FleetCommand does. The page must show what was written over (a Task and a
// title) and the change the older machine made; `plan conflicts` lists both.
// The owner's window, fleet home and projects are never touched; the chat pane is closed, so no chat is in a picture.
//   bun dev/p30-t76-put-back-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commission } from "../src/commission.ts";
import {
  defaultFleetSettings,
  readFleetSettings,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-t76-shots");
mkdirSync(out, { recursive: true });
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log(s);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

// The page shows the project's path and the machine's name: a temporary folder and a made-up name, never this Mac's.
const MACHINE = "beacon";
const tree = mkdtempSync(
  join(process.platform === "win32" ? tmpdir() : "/tmp", "harbour-"),
);
const home = join(tree, "home");
const SD = "Lighthouse";
const repo = join(tree, SD);
const SH = "P1.SS1.SH1";
const sharedFile = join(repo, ".fleet-plan", "plan.json");
mkdirSync(home);
mkdirSync(repo);

const ownEnv: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEETCTL_REPO_VISIBILITY: "public", // nothing of this project is ever committed or pushed
};
for (const name of [
  "HERDR_APP_HOME",
  "XDG_STATE_HOME",
  "FLEET_COMMANDER_TASK",
  "FLEETCTL_NO_SHARED_PLAN",
])
  delete ownEnv[name];
const fc = (args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: ownEnv,
  });
  const text = `${r.stdout}${r.stderr}`.trim();
  if (r.status !== 0)
    throw new Error(`fleetctl ${args.slice(0, 2).join(" ")}: ${text}`);
  return text;
};

const lvl = (
  id: string,
  level: string,
  parent: string | null,
  title: string,
) => ({ id, level, parent, title, status: "doing", desc: "" });
const task = (n: number, title: string, extra = {}) => ({
  id: `${SH}.T${n}`,
  level: "task",
  parent: SH,
  title,
  status: "todo",
  desc: "Try it: 1. Open it.",
  ref: n,
  after: [],
  priority: "normal",
  created: `2026-12-01T10:00:00.00${n}Z`,
  ...extra,
});
const madeUpPlan = {
  title: SD,
  project: SD,
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    lvl("P1", "epic", null, "Lighthouse"),
    lvl("P1.SS1", "feature", "P1", "The tower"),
    lvl(SH, "sprint", "P1.SS1", "First season"),
    task(1, "Paint the lamp room", { status: "doing", priority: "high" }),
    task(2, "Order the new lens", { priority: "urgent" }),
    task(3, "Mend the stair rail", { status: "doing" }),
    task(4, "Chart the reef", { priority: "low" }),
  ],
};

const appHome = mkdtempSync(join(tmpdir(), "fh-t76-"));
let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (n: string) => {
  const r = run(["shot", join(out, `${n}.png`)]);
  check(r.status === 0, `frame: ${n}.png ${r.status === 0 ? "" : r.stderr}`);
};
const shared = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
const TASKS = `fleet-view.go:project:local:${SD}@tasks`;
// A window kept off every screen draws and reads only while something drives it: the page is opened again and a
// frame asked for all along.
const drive = async () => {
  run(["do", TASKS]);
  run(["shot", join(tree, "scratch.png")]);
  await sleep(1500);
};
const stop = () => {
  try {
    if (kid !== undefined) run(["do", "app.quit"]);
    kid?.close();
  } catch (e) {
    note(`close error: ${e}`);
  }
  core?.stop();
  kid = undefined;
  core = undefined;
};
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    stop();
    process.exit(2);
  });

try {
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  spawnSync(
    "git",
    [
      "-c",
      "user.name=proof",
      "-c",
      "user.email=proof@example.invalid",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init",
    ],
    { cwd: repo },
  );
  commission(repo, { fleetHome: home, allowNested: true });
  writeFleetSettings(home, {
    ...(readFleetSettings(home) ?? defaultFleetSettings()),
    fleet_name: "harbour",
    name: MACHINE,
  });
  writeFileSync(join(home, "fleet.name"), `${MACHINE}\n`);
  mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify(madeUpPlan, null, 1)}\n`,
  );
  fc(["task", "set", `${SH}.T4`, "--desc", "Try it: 1. Look at the chart."]);
  const old = JSON.parse(readFileSync(sharedFile, "utf8"));

  note("== this machine changes a title and adds a Task");
  fc(["task", "set", `${SH}.T2`, "--title", "Order the lens (put back)"]);
  fc([
    "task",
    "add",
    "Test the fog horn (put back)",
    "--parent",
    SH,
    "--desc",
    "Try it: 1. Sound it.",
  ]);

  note("== an older FleetCommand writes its old copy over it, with a block");
  const rail = old.items.find((i: { id: string }) => i.id === `${SH}.T3`);
  rail.status = "blocked";
  rail.blocked_reason = "waits for the new rail (older machine)";
  writeFileSync(sharedFile, `${JSON.stringify(old, null, 1)}\n`);
  const text = fc(["plan", "list"]);
  check(text.includes("Order the lens (put back)"), "the title is back");
  check(text.includes("Test the fog horn (put back)"), "the Task is back");
  const listed = fc(["plan", "conflicts"]);
  note(listed.split(hostname()).join(MACHINE));
  check(listed.includes("put back"), "plan conflicts lists what was put back");
  check(
    listed.includes("by an older FleetCommand"),
    "plan conflicts lists the older machine's block",
  );
  // One open decision: the window counts it once it has read the project.
  fc([
    "hold",
    `${SH}.T2`,
    "--prompt",
    "Which lens for the lamp?",
    "--option",
    "The glass one",
    "--reason",
    "It throws the light further.",
    "--option",
    "The plastic one",
    "--reason",
    "It costs less.",
    "--recommend",
    "1",
    "--no-suggest",
    "--no-auto",
  ]);

  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
    FLEETCTL_REPO_VISIBILITY: "public",
  };
  // The private core calls itself by this computer's host name: renamed in its own core.json.
  const state =
    process.platform === "win32" ? "LOCALAPPDATA" : "XDG_STATE_HOME";
  const coreJson = join(
    env[state] as string,
    "herdr-core",
    env.HC_SESSION as string,
    "core.json",
  );
  const server = (...a: string[]) =>
    spawnSync(hc, ["server", ...a], { env, encoding: "utf8", timeout: 60_000 });
  server("stop");
  const cj = JSON.parse(readFileSync(coreJson, "utf8"));
  writeFileSync(coreJson, JSON.stringify({ ...cj, name: MACHINE }, null, 2));
  server("start");
  const named = JSON.parse(server("status", "--json").stdout).core?.name;
  if (named !== MACHINE) throw new Error(`the core is named ${named}`);
  const lines: string[] = [];
  const installed = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repoRoot, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (installed !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": `local:${SD}`,
      "mp.chatHidden": true,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  // No "Updated to" notice over the frame.
  const version = /\d+\.\d+\.\d+/.exec(run(["--version"]).stdout)?.[0] ?? "";
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30-t76-${process.pid}`,
    show: showWindowFlag(),
    log: join(out, "window.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  const t0 = Date.now();
  while (shared("mp.decisions")?.n !== 1) {
    if (Date.now() - t0 > 300_000)
      throw new Error("the window did not read the project within 300 s");
    await drive();
  }
  check(true, `the window has read the project (${Date.now() - t0} ms)`);
  for (const end = Date.now() + 60_000; Date.now() < end; ) await drive();
  shot("1-tasks-put-back");
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(
    join(out, "checks.txt"),
    `${log.join("\n").split(tree).join("<proof folder>")}\n`,
  );
  for (const d of [appHome, tree])
    rmSync(d, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 1000,
    });
}
process.exit(failed ? 1 : 0);
