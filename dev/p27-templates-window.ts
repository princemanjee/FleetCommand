// Task P27.SS3.SH1.T3 proof: the real Herdr window with this checkout's FleetView and fleetctl, showing Agents > Templates:
// the list, one template open, a save for "this project", a save the check refuses, and a save for "every project".
// Everything runs on a throwaway fleet: a temporary FleetCommand repository, a fleet home of its own inside it, a private
// herdr-core and a Herdr home of its own, so the owner's window, fleet and repositories are never touched. On the Mac the
// window is placed off every screen; frames come from `herdr-app shot`.
//   bun dev/p27-templates-window.ts <out folder> [--wait <s>]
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
let pid: number | undefined;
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
const go = (op: string, arg = "") =>
  run(["do", `fleet-view.templates:FleetCommand|${op}${arg ? `|${arg}` : ""}`]);
const show = (slug: string) =>
  JSON.parse(
    fleetctl("agent", "template", "show", slug, "--json", "--root", repo)
      .stdout,
  ) as { source: string; fields: { effort: string; model: string } };
const log: string[] = [];
let kid: ReturnType<typeof spawn> | undefined;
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
  const wlog = openSync(join(out, "window.log"), "w");
  if (win) {
    // A desktop of its own that is never shown: the window opens, draws and is captured without appearing.
    const r = spawnSync(
      ps,
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "start",
        desk,
        app,
      ],
      { env, encoding: "utf8", windowsHide: true },
    );
    if (r.status !== 0) throw new Error(`hidden desktop: ${r.stderr}`);
    pid = Number(r.stdout.trim());
    console.log(`window pid ${pid} on the hidden desktop ${desk}`);
  } else {
    kid = spawn(app, [], {
      env,
      stdio: ["ignore", wlog, wlog],
      detached: true,
    });
    kid.unref();
  }
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) {
      const s = run(["status"]);
      throw new Error(`no window: ${s.stderr || s.stdout || s.error}`);
    }
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  const before = show("builder");
  log.push(
    `builder before: source=${before.source} effort=${before.fields.effort}`,
  );
  go("open");
  await sleep(wait);
  go("pick", "builder");
  await sleep(Math.max(4000, wait / 3)); // a Windows window reads it slower
  shot("1-list-and-one-open"); // the list for the project, builder open
  go("set", "effort=high");
  await sleep(3000);
  shot("2-effort-high-unsaved");
  go("save");
  await sleep(wait / 2);
  const after = show("builder");
  log.push(
    `builder after "this project" save: source=${after.source} effort=${after.fields.effort}`,
  );
  shot("3-saved-for-this-project");
  go("set", "model=gpt-5.5");
  await sleep(3000);
  go("save");
  await sleep(wait / 2);
  const refused = show("builder");
  log.push(`builder after the refused save: model=${refused.fields.model}`);
  shot("4-refused-model-not-in-class");
  go("pick", "back-end");
  await sleep(3000);
  go("set", "effort=low");
  go("set", "scope=fleet");
  await sleep(3000);
  go("save");
  await sleep(wait / 2);
  shot("5-saved-for-every-project");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  console.log(log.join("\n"));
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  try {
    if (pid) process.kill(pid);
  } catch {}
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  if (win)
    spawnSync(
      ps,
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "stop",
        desk,
      ],
      { windowsHide: true },
    );
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
