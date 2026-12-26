// Task P30.SS1.SH1.T66 proof: the real FleetView window, hidden, says on its status bar when alerts for the First Mate
// have waited on this machine for more than 10 minutes. It has a Herdr home, a fleet home with a made-up project and a
// herdr-core of its own; the owner's window, core and fleet are never touched.
//   bun dev/p30-t66-late-wake-window.ts <out folder>
//   1. Nothing waits: the bar says nothing of alerts.
//   2. Three alerts of the made-up project, the oldest from 25 minutes ago: the bar says so.
//   3. They are told: the bar says nothing again.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { planPath } from "../src/plan-store.ts";
import { noteWakes, wakesWaiting, whyWaiting } from "../src/wake-late.ts";
import { enqueueWake, wakeQueuePaths } from "../src/wake-queue.ts";
import { markBeat } from "../src/watch-outage.ts";
import { watcherPaths } from "../src/watcher.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t66-shots");
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined || app === undefined)
  throw new Error("hc and herdr-app must be on this machine");
const src = resolve(import.meta.dir, "..", "src");
const tree = mkdtempSync(join(tmpdir(), "fc-t66w-"));
const home = join(tree, "fleet");
const appHome = join(tree, "herdr");
const sharedFile = join(appHome, "shared.json");
const project = join(tree, "harbour");
mkdirSync(home);
mkdirSync(project);
process.env.FLEET_HOME = home;
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(log.at(-1));
};
let failed = 0;
const core = startCore(hc, home);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const call = (program: string, args: string[]) => {
  const r = spawnSync(program, args, {
    env,
    cwd: tree,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
/** What the window holds for the bar: the text, null when it says nothing, undefined before its first look. */
const said = (): string | null | undefined => {
  try {
    const v = JSON.parse(readFileSync(sharedFile, "utf8"))["mp.wakes"];
    return v === undefined ? undefined : (v?.text ?? null);
  } catch {
    return undefined;
  }
};

const paths = watcherPaths(home);
const wakes = wakeQueuePaths(home);
/** What the running watcher writes: its time, and how many alerts wait. */
const tell = () => {
  markBeat(paths.dir, Date.now());
  noteWakes(home, wakesWaiting(home, whyWaiting({ held: "hook" })));
};
async function says(want: string | null, shot: string) {
  const from = Date.now();
  tell();
  while ((said() ?? null) !== want && Date.now() - from < 30_000) {
    await sleep(500);
    tell();
  }
  const got = said() ?? null;
  const ok = got === want;
  note(`${ok ? "PASS" : "FAIL"} the bar says: ${got ?? "nothing of alerts"}`);
  if (!ok) throw new Error("stopped at the first step that failed");
  await sleep(2000);
  call(app as string, ["shot", join(out, `${shot}.png`)]);
}

let win: ProofWindow | undefined;
try {
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.name", "t"],
    ["config", "user.email", "t@example.invalid"],
    ["commit", "-q", "--allow-empty", "-m", "init"],
  ])
    if (spawnSync("git", ["-C", project, ...args]).status !== 0)
      throw new Error(`git ${args[0]} failed`);
  commission(project, { fleetHome: home });
  const item = (id: string, level: string, title: string, status: string) => ({
    id,
    level,
    parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
    title,
    status,
    desc: "",
  });
  const task = (n: number, title: string, status: string) => ({
    ...item(`P1.SS1.SH1.T${n}`, "task", title, status),
    ref: n,
    after: [],
    priority: "normal",
  });
  writeFileSync(
    planPath(project),
    `${JSON.stringify(
      {
        title: "Harbour",
        project: "harbour",
        items: [
          item("P1", "epic", "Open the harbour", "doing"),
          item("P1.SS1", "feature", "The quay", "doing"),
          item("P1.SS1.SH1", "sprint", "First ships", "doing"),
          task(1, "Paint the lighthouse", "doing"),
          task(2, "Count the buoys", "doing"),
          task(3, "Write the tide table", "backlog"),
        ],
      },
      null,
      1,
    )}\n`,
  );
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: src,
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: "fleet-view",
      "mp.project": "local:harbour",
      "mp.view": { kind: "dashboard" },
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  // No "Updated to" notice over the bar: Herdr shows it in a home that has not run this version.
  const version = /\d+\.\d+\.\d+/.exec(call(app, ["--version"]).text)?.[0];
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  mkdirSync(paths.dir, { recursive: true });
  tell();
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t66-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; call(app, ["status"]).code !== 0; i++) {
    if (i > 60) throw new Error("no window");
    await sleep(500);
  }
  call(app, ["do", "layout.switch", "--name", "fleet-view"]);
  // The bar is what is proved. The page above it may still show its loading outline: a new home's first reads can take
  // minutes on a busy machine.
  await sleep(14_000);
  await says(null, "1-dashboard-none-late");

  for (const [i, min] of [25, 12, 3].entries()) {
    const id = `made-up-${i}`;
    enqueueWake(wakes, {
      id,
      ts: new Date().toISOString(),
      spacedock: "harbour",
      actor: `cmd-P1.SS1.SH1.T${i + 1}`,
      state: "done",
      line: "a made-up report",
      reason: "report",
    });
    // As if it came in that long ago.
    const file = join(wakes.pending, `${id}.json`);
    const e = JSON.parse(readFileSync(file, "utf8"));
    e.received = new Date(Date.now() - min * 60_000).toISOString();
    writeFileSync(file, JSON.stringify(e));
  }
  await says("3 alerts waiting for 25 min", "2-dashboard-late");

  for (const f of readdirSync(wakes.pending)) rmSync(join(wakes.pending, f));
  await says(null, "3-dashboard-told");
  const errors = call(app, ["status"]).text.match(/"errors": \[[^\]]*\]/)?.[0];
  if (errors !== '"errors": []') failed++;
  note(`the window reports ${errors}`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  win?.close();
  await sleep(1000);
  core.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
note(failed === 0 ? "all passed" : `${failed} failed`);
writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
process.exit(failed === 0 ? 0 : 1);
