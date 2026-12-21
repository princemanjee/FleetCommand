// Task P10.SS1.SH1.T230 proof: the real Herdr window with this checkout's FleetView opens Spacedocks > <project> > Plan
// for the live projects, as the owner opens it, against the real fleet: the real fleet home's registry and plan home
// (read only, as dev/t183-projects-window.ts reads them), the real machines added to a private herdr-core (the owner's
// own core, window and settings are never touched). The window sits off every screen (dev/proof-window.ts); nothing
// takes focus. Each step is driven with `herdr-app do fleet-view.<palette command>` and a frame is saved with
// `herdr-app shot`:
//   go:project:<name>@plan            the project's Plan tab (frames at 3 s and 10 s)
//   project-plan-pick:<name>|<id>     a row clicked on that tab (a Task: its detail; a parent: its branch and board)
//   bun dev/t230-plan-window.ts <out folder> --projects <name>,<name> [--picks <name>|<id>,...]
//       [--src <src folder>] [--fleet-home <the real fleet home>] [--keep] [--show-window]
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "t230-shots");
const projects = (flag("projects") ?? "FleetCommand")
  .split(",")
  .filter(Boolean);
mkdirSync(out, { recursive: true });
const realHome =
  flag("fleet-home") ??
  (process.platform === "win32"
    ? join(
        process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
        "FleetCommand",
      )
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "FleetCommand")
      : join(homedir(), ".local", "share", "fleetcommand"));
const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    {
      encoding: "utf8",
    },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const machines = ((): { name: string; target: string; state: string }[] => {
  try {
    return (
      JSON.parse(
        spawnSync(hc, ["machine", "ls", "--json"], {
          encoding: "utf8",
          timeout: 60_000,
        }).stdout,
      ).machines ?? []
    );
  } catch {
    return [];
  }
})();
const settings = JSON.parse(
  readFileSync(join(realHome, "settings.json"), "utf8"),
);
console.log(
  `fleet home: ${realHome} · plan home: ${settings.plan_home_sector ?? "none"}`,
);
// The window writes its fleet home (live/last.json, saved pages): it gets a copy of the real one, never the real one.
// The big folders no page reads are left out.
const SKIP = new Set([
  "docker-restore",
  "insignia",
  "services",
  "watcher",
  "screen-check",
  "mirror",
]);
const fleetHome = mkdtempSync(join(tmpdir(), "fc230-home-"));
for (const n of readdirSync(realHome))
  if (!SKIP.has(n))
    cpSync(join(realHome, n), join(fleetHome, n), { recursive: true });
// --no-live: the window joins no live store (as the PC and the ROG run): its pages read through fleetctl.
if (args.includes("--no-live"))
  rmSync(join(fleetHome, "live-store", "join.json"), { force: true });
console.log(`fleet home copy: ${fleetHome}`);

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh230-"));
const core = startCore(hc, fleetHome);
for (const m of machines) {
  const r = spawnSync(
    hc,
    ["machine", "add", m.target.replace(/^ssh:\/\//, ""), "--name", m.name],
    {
      env: core.env,
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  console.log(`  hc machine add ${m.name} -> ${r.status}`);
}
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
// --app-log <file>: the window's own log (HERDR_APP_LOG), for a frame that shows a problem the page does not explain.
if (flag("app-log")) env.HERDR_APP_LOG = resolve(flag("app-log") as string);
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
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
let win: ProofWindow | undefined;
try {
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(flag("src") ?? resolve(import.meta.dir, "..", "src")),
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
    name: `fc-proof-t230-${process.pid}`,
    show: showWindowFlag(),
  });
  console.log(`window ${win.how}${win.pid ? ` pid ${win.pid}` : ""}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(Number(flag("settle") ?? "15000"));
  shot("0-start");
  // --pages <kind>,<kind>: other views shot first (projects-page: the Spacedocks page the owner opens the project from).
  for (const kind of (flag("pages") ?? "").split(",").filter(Boolean)) {
    run(["do", `fleet-view.go:${kind}`]);
    await sleep(4000);
    shot(`page-${kind}`);
  }
  // --cmds <command>,<command>: FleetView commands run in turn, a shot 6 s after each (plan-pick:<id> opens Artifacts at
  // the plan that holds that item, as a click on its row does).
  let ci = 0;
  for (const c of (flag("cmds") ?? "").split(",").filter(Boolean)) {
    run(["do", `fleet-view.${c}`]);
    await sleep(6000);
    shot(`cmd-${++ci}-${c.replace(/[^A-Za-z0-9.-]/g, "_")}`);
  }
  const picks = (flag("picks") ?? "").split(",").filter(Boolean);
  for (const name of projects) {
    run(["do", `fleet-view.go:project:${name}@plan`]);
    await sleep(3000);
    shot(`${name}-1-plan-3s`);
    await sleep(7000);
    shot(`${name}-2-plan-10s`);
    for (const [n, pk] of picks
      .filter((p) => p.startsWith(`${name}|`))
      .entries()) {
      run(["do", `fleet-view.project-plan-pick:${pk}`]);
      await sleep(2500);
      shot(`${name}-${n + 3}-pick-${pk.split("|")[1]}`);
    }
  }
  console.log(`\nwindow status: ${run(["status"]).stdout.slice(0, 800)}`);
} finally {
  win?.close();
  core.stop();
  if (args.includes("--keep")) console.log(`kept: ${appHome} ${fleetHome}`);
  else
    for (const d of [appHome, fleetHome])
      rmSync(d, { recursive: true, force: true, maxRetries: 5 });
}
