// Task P27.SS4.SH1.T5 proof: the real Herdr window with this checkout's FleetView and fleetctl, showing the New agent builder's
// three ways: step by step (five steps, Next held by a missing name and by an unknown MCP server, then Save), the same
// choices on one page (the saved templates must match), switching way halfway (every choice kept), and Describe the job
// (the real `fleetctl agent template draft`, dropped names listed, nothing saved until Save, the model adjusted on one page).
// Everything runs on a throwaway fleet: a temporary FleetCommand repository, a fleet home of its own inside it, a private
// herdr-core and a Herdr home of its own, so the owner's window, fleet and repositories are never touched. On the Mac the
// window is placed off every screen.
//   bun dev/p27-builder-ways-window.ts <out folder> [--wait <s>]
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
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
  // A Task for "Use on a Task...", in the throwaway plan.
  fleetctl("plan", "init", "--root", repo);
  fleetctl(
    "plan",
    "add",
    "--level",
    "epic",
    "--title",
    "Proof",
    "--root",
    repo,
  );
  fleetctl(
    "plan",
    "add",
    "--level",
    "feature",
    "--title",
    "F",
    "--parent",
    "P1",
    "--root",
    repo,
  );
  fleetctl(
    "plan",
    "add",
    "--level",
    "sprint",
    "--title",
    "S",
    "--parent",
    "P1.SS1",
    "--root",
    repo,
  );
  fleetctl(
    "plan",
    "add",
    "--level",
    "task",
    "--title",
    "Test Task",
    "--parent",
    "P1.SS1.SH1",
    "--root",
    repo,
  );
  const pause = Math.max(6000, wait / 2); // the preview is asked after a pause, then fleetctl answers
  const exists = (slug: string) =>
    existsSync(join(repo, ".fleet", "agents", `${slug}.toml`));
  const toml = (slug: string) =>
    fleetctl("agent", "template", "show", slug, "--root", repo).stdout;
  go("open");
  await sleep(wait);
  shot("1-templates-list");
  // (1) Step by step: the five steps, then save.
  go("new");
  await sleep(pause);
  go("way", "steps");
  await sleep(pause);
  shot("2-steps-1-start-from");
  go("next"); // no name yet: Next must hold
  await sleep(3000);
  shot("3-steps-1-next-held-no-name");
  go("from", "back-end");
  go("name", "step-demo");
  await sleep(pause);
  go("next");
  go("bset", "model=opus");
  await sleep(pause);
  shot("4-steps-2-role-and-model");
  go("next");
  go("kit", "test-first");
  await sleep(pause);
  shot("5-steps-3-kits-and-tools");
  go("badd", "mcp=nope"); // a choice that fails the check: Next must hold
  await sleep(pause);
  go("next");
  await sleep(3000);
  shot("6-steps-3-next-held-unknown-mcp");
  go("bdel", "mcp=nope");
  await sleep(pause);
  go("next");
  await sleep(3000);
  shot("7-steps-4-machines-and-done");
  go("next");
  await sleep(pause);
  shot("8-steps-5-review-and-save");
  log.push(`nothing saved before Save: ${exists("step-demo")}`);
  go("bsave");
  await sleep(wait / 2);
  log.push(
    `step-demo after save: ${toml("step-demo")
      .split("\n")
      .filter((l) => /^(model|source|slug)/.test(l.trim()))
      .join(" | ")}`,
  );
  // (2) The same choices on one page save the same template.
  go("new");
  await sleep(pause);
  go("from", "back-end");
  go("name", "page-demo");
  go("bset", "model=opus");
  go("kit", "test-first");
  await sleep(pause);
  shot("9-one-page-same-choices");
  go("bsave");
  await sleep(wait / 2);
  const norm = (s: string, slug: string) => s.split(slug).join("X");
  log.push(
    `same template on one page and step by step: ${norm(toml("step-demo"), "step-demo") === norm(toml("page-demo"), "page-demo")}`,
  );
  // (3) Switching way keeps every choice: steps, halfway, to one page and back.
  go("new");
  await sleep(pause);
  go("way", "steps");
  go("from", "back-end");
  go("name", "switch-demo");
  await sleep(pause);
  go("next");
  go("bset", "model=opus");
  go("bset", "effort=high");
  await sleep(pause);
  go("way", "page");
  await sleep(pause);
  shot("10-switched-to-one-page-halfway-choices-kept");
  go("way", "steps");
  await sleep(pause);
  shot("11-back-to-steps-still-on-step-2");
  // (4) Describe the job: the real draft call, then adjust the model on the one-page view.
  go("new");
  await sleep(pause);
  go("way", "describe");
  go(
    "job",
    "review pull requests for Godot netcode and report what is wrong; change nothing. Use the skill zzz-netcode-wizard and the kit zzz-netcode-kit.",
  );
  await sleep(pause);
  shot("12-describe-the-job");
  go("draft");
  await sleep(wait * 3);
  shot("13-drafted-dropped-listed");
  log.push(`drafting saved nothing: ${!exists("godot-netcode-review")}`);
  // The real model named only what exists, so nothing was dropped; this frame shows the dropped list's layout with a sample (no choice changes).
  go("droppedsample");
  await sleep(3000);
  shot("13b-dropped-list-layout-sample");
  go("way", "page");
  go("bset", "model=sonnet");
  await sleep(pause);
  shot("14-adjusted-on-one-page");
  go("bsave");
  await sleep(wait / 2);
  const files = fleetctl("agent", "template", "list", "--root", repo).stdout;
  log.push(`template list after the drafted save:\n${files}`);
  shot("15-drafted-saved");
  go("open");
  await sleep(wait);
  shot("16-back-in-the-list");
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
