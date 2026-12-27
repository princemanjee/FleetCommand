// Task P27.SS4.SH1.T3 proof: the real Herdr window with this checkout's FleetView and fleetctl, showing Agents > Templates > New agent:
// the builder blank, a template being made (back-end, the Test-first kit, Opus) with its preview and checks, an unknown MCP
// server that blocks the save, the save for "this project", and "Use on a Task...". Everything runs on a throwaway fleet: a
// temporary FleetCommand repository, a fleet home of its own inside it, a private herdr-core and a Herdr home of its own, so
// the owner's window, fleet and repositories are never touched. On the Mac the window is placed off every screen.
//   bun dev/p27-builder-window.ts <out folder> [--wait <s>] [--look classic|lcars] [--ranks]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
// One look a run; each picture is named after it. The folder holds pictures only: the checks are printed.
const look = args[args.indexOf("--look") + 1] === "lcars" ? "lcars" : "classic";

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
  const f = join(out, `${look}-${name}.png`);
  // A hidden window draws only for a frame: the first one lets a changed page lay itself out, the second is kept.
  run(["shot", join(tree, "draw.png")]);
  Bun.sleepSync(1500);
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
    JSON.stringify({
      "frame.welcomed": "finished",
      // The LCARS frame is narrower: with the chat folded to its rail the two cards stand side by side there too, with Save in view.
      ...(look === "lcars"
        ? { "mp.modeLayout": { agents: { right: "rail" } } }
        : {}),
    }),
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
  run([
    "do",
    "layout.switch",
    "--name",
    look === "lcars" ? "fleet-view-lcars" : "fleet-view",
  ]);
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
  const task = "P1.SS1.SH1.T1";
  go("open");
  await sleep(wait);
  // `--ranks` takes only the frames of task P28.SS2.SH1.T2 (8 to 13), which is most of a minute shorter.
  if (!args.includes("--ranks")) await allFrames(task);
  // Every rank with the guard's rule, Save greyed out with the reason beside it, long text wrapped.
  const file = join(repo, ".fleet", "agents", "my-commodore.toml");
  const pause = () => sleep(Math.max(6000, wait / 2));
  // The check is asked on a draw, so one is made before the wait for its answer.
  const checked = async (name: string) => {
    await sleep(2000);
    run(["shot", join(tree, "draw.png")]);
    await pause();
    shot(name);
  };
  const long =
    "Commodore for {task}: plans every Ship of its Space Station, hands each one to its Captain with plain Try it steps, reads what the Captains report, and sends one line of status up; it edits no code and asks its Admiral when two Ships need the same file.";
  go("new");
  go("name", "my-commodore");
  go("from", "commodore");
  go("bset", `role=${long}`);
  go("bset", `done=${long}`);
  await checked("9-commodore-from-its-own-template-long-role");
  go("way", "steps");
  go("step", "4");
  await checked("10-long-done-means");
  go("way", "page");
  go("bsave");
  for (let i = 0; !existsSync(file) && i < 60; i++) await sleep(500);
  await sleep(2000);
  shot("11-commodore-saved");
  log.push(`my-commodore after save: ${show("my-commodore").source}`);
  go("open");
  go("pick", "my-commodore");
  await pause();
  shot("12-long-text-on-the-templates-page");
  go("new");
  go("name", "off-demo");
  go("from", "back-end");
  go("bset", "rank=commodore");
  go("bset", "done=The Try it steps pass."); // short, so the reason beside Save is above the LCARS frame's edge
  await checked("8-commodore-on-a-building-template-save-is-off");
  // The last step has little on the left, so Save is in view in a narrow layout too.
  go("way", "steps");
  go("step", "5");
  await sleep(2000);
  shot("8b-save-is-off-on-the-last-step");
  go("way", "page");
  // Every rank, each on a template that fits it, with its rule.
  go("bset", "done=");
  for (const [rank, from] of [
    ["orchestrator", "orchestrator"],
    ["machine", "machine"],
    ["admiral", "admiral"],
    ["commodore", "commodore"],
    ["captain", "captain"],
    ["commander", "builder"],
    ["lieutenant", "code-search"],
  ] as const) {
    go("from", from);
    go("bset", `rank=${rank}`);
    await checked(`13-rank-${rank}`);
  }
  go("from", "back-end");
  go("bset", "rank=commodore");
  await sleep(2000);
  go("bsave");
  await sleep(3000);
  log.push(
    `save while off wrote a file: ${existsSync(join(repo, ".fleet", "agents", "off-demo.toml"))}`,
  );
  console.log(log.join("\n"));
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}

async function allFrames(task: string): Promise<void> {
  shot("1-templates-list-with-new-agent-button");
  go("new");
  await sleep(Math.max(6000, wait / 2));
  shot("2-builder-blank");
  go("from", "back-end");
  go("kit", "test-first");
  go("bset", "model=opus");
  go("name", "front-demo");
  await sleep(Math.max(6000, wait / 2)); // the preview is asked after a pause, then fleetctl answers
  shot("3-back-end-test-first-opus-preview-and-checks");
  go("badd", "mcp=nope");
  await sleep(Math.max(6000, wait / 2));
  shot("4-unknown-mcp-server-blocks-the-save");
  go("bsave");
  await sleep(3000);
  log.push(
    `blocked save wrote a file: ${existsSync(join(repo, ".fleet", "agents", "front-demo.toml"))}`,
  );
  go("bdel", "mcp=nope");
  await sleep(Math.max(6000, wait / 2));
  go("bsave");
  await sleep(wait / 2);
  const saved = show("front-demo");
  log.push(
    `front-demo after save: source=${saved.source} model=${saved.fields.model}`,
  );
  shot("5-saved-for-this-project");
  go("use", task);
  await sleep(wait / 2);
  const planShow = fleetctl("plan", "show", task, "--root", repo);
  log.push(
    `plan show ${task}: ${planShow.stdout
      .split("\n")
      .filter((l) => /agent/i.test(l))
      .join(" | ")}`,
  );
  shot("6-used-on-a-task");
  go("open");
  await sleep(wait);
  shot("7-back-in-the-list");
}
