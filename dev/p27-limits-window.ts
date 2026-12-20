// Task P27.SS2.SH1.T4 proof: the real Herdr window with this checkout's FleetView and fleetctl, showing a machine's Settings tab
// ("Agents on this machine") and Agents > Limits: a machine limit saved, a cap the charter check refuses, and a timed override
// added and listed with its end. Each step prints what `fleetctl director show --json` says straight after.
// Everything runs on a throwaway fleet: a temporary FleetCommand repository, a fleet home of its own inside it, a private
// herdr-core and a Herdr home of its own, so the owner's window, fleet and repositories are never touched. On the Mac the
// window is placed off every screen; frames come from `herdr-app shot`.
//   bun dev/p27-limits-window.ts <out folder> [--wait <s>]
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "p27-shots");
mkdirSync(out, { recursive: true });
const wi = args.indexOf("--wait");
const wait = Number(wi >= 0 ? args[wi + 1] : "12") * 1000;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const win = process.platform === "win32";
const which = (p: string) =>
  spawnSync(win ? "where" : "sh", win ? [p] : ["-c", `command -v ${p}`], {
    encoding: "utf8",
  })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const ps = win && !which("pwsh") ? "powershell" : "pwsh";
const desk = `fc-proof-p27-${process.pid}`;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-p27-"));
const tree = mkdtempSync(join(tmpdir(), "fc-p27-"));
const repo = join(tree, "FleetCommand");
const home = join(repo, ".fleet", "home");
mkdirSync(home, { recursive: true });
const git = (...a: string[]) =>
  spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
    cwd: repo,
    encoding: "utf8",
  });
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "init");
const fleetctl = (...a: string[]) =>
  spawnSync(
    process.execPath,
    [resolve(import.meta.dir, "..", "src", "cli.ts"), ...a],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
    },
  );
const commission = fleetctl("commission", repo);
if (commission.status !== 0)
  throw new Error(`commission: ${commission.stderr}`);

const core = startCore(hc, home);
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
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const go = (cmd: string) => run(["do", `fleet-view.${cmd}`]);
// This computer's Sector name is the machine whose own Settings tab is shown.
const here = (fleetctl("sector", "here").stdout.split(/\s+/)[0] ?? "").trim();
writeFileSync(
  join(repo, ".fleet", "ops.toml"),
  `schema_version = 1

[director]
start = true
classes = ["claude-code", "antigravity"]

[director.caps]
claude-code = 15
antigravity = 5

[director.model_caps]
"claude-code.opus" = 5
"claude-code.sonnet" = 7
"claude-code.haiku" = 9

[[director.machines]]
name = "${here}"
min_cloud = 5
min_local = 3
min_free_gb = 16

[[director.machines]]
name = "rog"
max_cloud = 3
max_local = 1
local_allowed = false

[[director.machines]]
name = "pc"
max_cloud = 5
max_local = 1
`,
);
const show = () =>
  JSON.parse(
    fleetctl(
      "director",
      "show",
      "--json",
      "--file",
      join(repo, ".fleet", "ops.toml"),
    ).stdout,
  ) as {
    machines: { name: string; max_cloud?: number; min_cloud: number }[];
    model_caps: Record<string, number>;
    overrides: { target: string; value: number | "none"; until: string }[];
  };
const log: string[] = [];
let pw: ProofWindow | undefined;
try {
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
    JSON.stringify({
      state: "windowed",
      bounds: win ? [0, 0, 1900, 1300] : [30000, 30000, 1900, 1300],
    }),
  );
  // Hidden, never on the owner's desktop (dev/proof-window.ts, task P10.SS1.SH1.T171).
  pw = openProofWindow({
    app,
    env,
    appHome,
    name: desk,
    show: showWindowFlag(),
  });
  console.log(`window opened ${pw.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) {
      const s = run(["status"]);
      throw new Error(`no window: ${s.stderr || s.stdout || s.error}`);
    }
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  const mc = (n: string) => show().machines.find((m) => m.name === n);
  log.push(
    `before: ${here} min_cloud=${mc(here)?.min_cloud}, rog max_cloud=${mc("rog")?.max_cloud}`,
  );
  // Place 1: this machine's own Settings tab.
  go(`machine-limits:${here}`);
  await sleep(wait);
  shot("1-machine-settings-agents-on-this-machine");
  go(`machine-limits:${here}|minCloud=4,minFreeGb=12`);
  await sleep(wait / 2);
  log.push(
    `after the page saved ${here} (min_cloud 4, free 12): min_cloud=${mc(here)?.min_cloud}`,
  );
  shot("2-machine-saved");
  // A value the charter check refuses (a minimum above its maximum is not checked, so name a machine that fails: none here).
  // Place 2: Agents > Limits.
  go("limits:open");
  await sleep(wait / 2);
  shot("3-agents-limits");
  go("limits:cap|claude-code.opus=20");
  await sleep(wait / 2);
  log.push(
    `after Opus 20 above the Claude Code cap: opus cap=${show().model_caps["claude-code.opus"]} (the refusal is on the page)`,
  );
  shot("4-refused-opus-above-the-class-cap");
  go("limits:cap|claude-code.opus=4");
  await sleep(wait / 3);
  log.push(`after Opus 4: opus cap=${show().model_caps["claude-code.opus"]}`);
  go("limits:override|claude-code|none|5|testing a long run");
  await sleep(wait / 2);
  const ov = show().overrides[0];
  log.push(
    `after the override: ${ov?.target} = ${ov?.value} until ${ov?.until}`,
  );
  shot("5-override-listed-with-its-end");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  console.log(log.join("\n"));
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
