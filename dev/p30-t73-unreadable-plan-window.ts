// Task P30.SS1.SH1.T73 proof: the Tasks tab and the Decisions page of a real, hidden Herdr window on a throwaway
// home, core and project with a made-up plan: first with a normal plan, then after the project's shared copy
// (`.fleet-plan/v2/plan.json`) was made unreadable and a plan write was made on top. The Tasks and the decision must
// still be there, the write must show, and the unreadable file must be byte for byte as it was left. The owner's
// window, fleet home and projects are never touched; the chat pane is closed, so no chat is in a picture.
//   bun dev/p30-t73-unreadable-plan-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commission } from "../src/commission.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-t73-shots");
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

// Under this checkout's ignored `.fleet/`, as the other proofs: no agent ever starts in it.
mkdirSync(join(repoRoot, ".fleet"), { recursive: true });
const tree = mkdtempSync(join(repoRoot, ".fleet", "t73-proof-"));
const home = join(tree, "home");
const SD = "Lighthouse";
const repo = join(tree, SD);
const SH = "P1.SS1.SH1";
const sharedFile = join(repo, ".fleet-plan", "v2", "plan.json");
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
const raw = (args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: ownEnv,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const fc = (args: string[]) => {
  const r = raw(args);
  if (r.code !== 0)
    throw new Error(`fleetctl ${args.slice(0, 2).join(" ")}: ${r.text}`);
  return r.text;
};

const lvl = (
  id: string,
  level: string,
  parent: string | null,
  title: string,
) => ({
  id,
  level,
  parent,
  title,
  status: "doing",
  desc: "",
});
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
  ...extra,
});
const TITLES = [
  "Paint the lamp room",
  "Order the new lens",
  "Mend the stair rail",
  "Chart the reef",
  "Test the fog horn",
];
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
    task(1, TITLES[0] as string, { status: "doing", priority: "high" }),
    task(2, TITLES[1] as string, { priority: "urgent" }),
    task(3, TITLES[2] as string, {
      status: "blocked",
      blocked_reason: "waits for the new rail",
    }),
    task(4, TITLES[3] as string, { priority: "low" }),
    task(5, TITLES[4] as string, { status: "backlog" }),
  ],
};

const appHome = mkdtempSync(join(tmpdir(), "fh-t73-"));
let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (n: string) => {
  const f = join(out, `${n}.png`);
  const r = run(["shot", f]);
  note(`frame: ${n}.png ${r.status === 0 ? "" : r.stderr}`);
};
const shared = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
const TASKS = `fleet-view.go:project:local:${SD}@tasks`;
const DECISIONS = "fleet-view.go:decisions";
// A window kept off every screen draws and reads only while something drives it: the page is opened again and a
// frame asked for all along.
async function show(cmd: string, ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1500)) {
    run(["do", cmd]);
    run(["shot", join(tree, "scratch.png")]);
  }
}
async function until(f: () => boolean, ms: number, what: string, cmd: string) {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`${what}: not within ${ms} ms`);
    run(["do", cmd]);
    run(["shot", join(tree, "scratch.png")]);
    await sleep(1500);
  }
  check(true, `${what} (${Date.now() - t0} ms)`);
}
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
const listHasAll = () => {
  const text = fc(["plan", "list"]);
  return TITLES.every((t) => text.includes(t));
};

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
  mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify(madeUpPlan, null, 1)}\n`,
  );
  const held = fc([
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
  const decision = /(P\S+\.D\d+)/.exec(held)?.[1] ?? "";
  note(`decision held: ${decision}`);
  check(
    existsSync(sharedFile),
    "the plan is shared (.fleet-plan/v2/plan.json)",
  );
  check(listHasAll(), "plan list names the five Tasks");

  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
    FLEETCTL_REPO_VISIBILITY: "public",
  };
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
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30-t73-${process.pid}`,
    show: showWindowFlag(),
    log: join(out, "window.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);

  note("== 1. a normal plan");
  await until(
    () => shared("mp.decisions")?.n === 1,
    300_000,
    "the window has read the project's one open decision",
    TASKS,
  );
  await show(TASKS, 12_000);
  shot("1-tasks-normal-plan");
  await show(DECISIONS, 10_000);
  shot("2-decisions-normal-plan");

  note("== 2. the shared copy made unreadable, then a plan write");
  const good = readFileSync(sharedFile, "utf8");
  const damaged = good.slice(0, Math.floor(good.length / 2));
  writeFileSync(sharedFile, damaged);
  const started = raw(["task", "start", `${SH}.T4`]);
  note(started.text);
  check(started.code === 0, "task start works on top of it");
  check(
    readFileSync(sharedFile, "utf8") === damaged,
    "the unreadable file was not written over by the plan write",
  );
  check(listHasAll(), "plan list still names the five Tasks");
  const holds = fc(["hold", "list"]);
  check(holds.includes(decision), `hold list still has ${decision}`);
  const doctor = raw(["doctor", repo]);
  const named = doctor.text
    .split("\n")
    .filter((l) => l.startsWith("plan not synced"));
  note(named.join("\n").split(tree).join("<proof folder>"));
  check(named.length === 1, "doctor names the unreadable copy");

  await show(TASKS, 150_000); // an unfocused window reads the fleet-wide list every 2 minutes
  shot("3-tasks-shared-copy-unreadable");
  await show(DECISIONS, 12_000);
  shot("4-decisions-shared-copy-unreadable");
  check(
    shared("mp.decisions")?.n === 1,
    "the window still counts the one open decision",
  );
  check(
    readFileSync(sharedFile, "utf8") === damaged,
    "after the window's reads the unreadable file is still as it was left",
  );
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
  if (process.argv.includes("--keep")) note(`kept: ${appHome} ${tree}`);
  else
    for (const d of [appHome, tree])
      rmSync(d, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 1000,
      });
}
process.exit(failed ? 1 : 0);
