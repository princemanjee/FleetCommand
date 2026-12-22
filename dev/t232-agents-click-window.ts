// Task P10.SS1.SH1.T232 proof: the real Herdr window with this checkout's FleetView. Click Agents in the sidebar and the
// list of agents shows, no dialog; the explorer's "New loose agent" button still opens the New Loose Agent dialog.
// The window is hidden (dev/proof-window.ts), a private herdr-core and a Herdr home of its own are used.
//   bun dev/t232-agents-click-window.ts <out folder> [--empty] [--wait <s>] [--show-window]
// By default it reads the real fleet home (FLEET_HOME, read only: nothing is written to it). With --empty it runs on a
// throwaway fleet with no agent at all, the case where the Agents click used to open the dialog.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "t232-shots");
mkdirSync(out, { recursive: true });
const empty = args.includes("--empty");
const wi = args.indexOf("--wait");
const wait = Number(wi >= 0 ? args[wi + 1] : "10") * 1000;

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
const desk = `fc-proof-t232-${process.pid}`;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-t232-"));
let tree: string | undefined;
let home = process.env.FLEET_HOME as string;
if (empty) {
  tree = mkdtempSync(join(tmpdir(), "fc-t232-"));
  const repo = join(tree, "FleetCommand");
  home = join(repo, ".fleet", "home");
  mkdirSync(home, { recursive: true });
  const git = (...a: string[]) =>
    spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
      cwd: repo,
      encoding: "utf8",
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "init");
  const c = spawnSync(
    process.execPath,
    [resolve(import.meta.dir, "..", "src", "cli.ts"), "commission", repo],
    { cwd: repo, encoding: "utf8", env: { ...process.env, FLEET_HOME: home } },
  );
  if (c.status !== 0) throw new Error(`commission: ${c.stderr}`);
}
if (!home) throw new Error("no fleet home: FLEET_HOME is not set");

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
      bounds:
        win || showWindowFlag()
          ? [0, 0, 1900, 1300]
          : [30000, 30000, 1900, 1300],
    }),
  );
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
  await sleep(wait);
  go("go:machines");
  await sleep(3000);
  shot("1-machines-page-before");
  go("click-agents");
  await sleep(wait);
  shot("2-after-clicking-agents");
  go("click-new-loose-agent");
  await sleep(4000);
  shot("3-new-loose-agent-from-its-own-button");
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  if (tree) rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
