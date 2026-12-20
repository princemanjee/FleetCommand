// Task P20.SS3.SH1.T2 proof: the real Herdr window with this checkout's FleetView shows what a Commander reported.
// A test Berth is dispatched (the gate's stand-in harness) on a sample repository in a private core and fleet home,
// then `fleetctl report blocked "<line>"` runs from its berth. The window (a Herdr home of its own, the private core)
// opens the spacedock's Agents tab and the Dashboard and saves a frame of each. The owner's window, core and fleet
// home are never touched; on macOS the window opens off every screen and is never brought to the front.
//   bun dev/p20-report-view-window.ts <out folder> [--wait <s>]
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "p20-report-shots");
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "p20r-")));
const fleetHome = join(root, "fh");
const repo = join(root, "ReportDemo");
mkdirSync(fleetHome);
mkdirSync(repo);
process.env.FLEET_HOME = fleetHome;

const { startCore, standInClass, SAMPLE_PLAN, SHIP, TASK } = await import(
  "./dev-gate.ts"
);
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { dispatchTask } = await import("../src/dispatch.ts");
const { createHcClient } = await import("../src/herdr/client.ts");
const { connectHc } = await import("../src/herdr/transport.ts");
const { selfCommand } = await import("../src/self-command.ts");

const which = (n: string) =>
  spawnSync("sh", ["-c", `command -v ${n}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh20r-"));
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
};
const sh = (cmd: string, a: string[], cwd: string, e = core.env) => {
  const r = spawnSync(cmd, a, {
    cwd,
    env: e,
    encoding: "utf8",
    timeout: 120_000,
  });
  say(`$ ${cmd} ${a.join(" ")} -> ${r.status}\n${r.stdout}${r.stderr}`);
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(" ")} failed`);
  return r.stdout;
};
const [fc, ...fcLead] = selfCommand();
const fleetctl = (a: string[], cwd = repo) =>
  sh(fc as string, [...fcLead, ...a], cwd);
const win = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = win(["shot", f]);
  say(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
try {
  sh("git", ["init", "-q"], repo);
  sh("git", ["config", "user.email", "p20@example.invalid"], repo);
  sh("git", ["config", "user.name", "p20"], repo);
  writeFileSync(join(repo, "a.txt"), "a\n");
  sh("git", ["add", "a.txt"], repo);
  sh("git", ["commit", "-q", "-m", "init"], repo);
  fleetctl(["commission", repo]);
  const planFile = join(root, "plan.json");
  writeFileSync(planFile, JSON.stringify(SAMPLE_PLAN));
  fleetctl(["plan", "import", planFile]);
  fleetctl([
    "task",
    "add",
    "--parent",
    SHIP,
    "--id",
    TASK,
    "--title",
    "Say ready",
    "--desc",
    "A proof run.",
  ]);
  session = await connectHc({ env: core.env, timeoutMs: 60_000 });
  const client = createHcClient(session);
  await client.hello();
  const r = await dispatchTask(
    client,
    { task: TASK, repo, kind: "build", shipClass: standInClass() },
    { home: undefined },
  );
  say(`dispatched ${r.address} in ${r.berth.path}`);
  // The test Berth reports blocked.
  fleetctl(
    ["report", "blocked", "waiting on the schema decision", "--key", "schema"],
    r.berth.path,
  );
  say(sh(fc as string, [...fcLead, "agent", "ls"], repo));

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
    JSON.stringify({ state: "windowed", bounds: [-4000, -3000, 2000, 1300] }),
  );
  const bundle = realpathSync(app).replace(/\/Contents\/MacOS\/[^/]+$/, "");
  const keep = Object.entries(env).filter(
    ([k, v]) =>
      typeof v === "string" &&
      /^(HERDR_|HC_|FLEET_HOME$|XDG_STATE_HOME$|PATH$|HOME$)/.test(k),
  );
  const o = spawnSync(
    "open",
    [
      "-n",
      "-g",
      "-j",
      "-a",
      bundle,
      ...keep.flatMap(([k, v]) => ["--env", `${k}=${v}`]),
    ],
    { encoding: "utf8" },
  );
  if (o.status !== 0) throw new Error(`open: ${o.stderr}`);
  for (let i = 0; win(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  win(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(6000);
  win(["do", "fleet-view.go:project:ReportDemo@agents"]);
  await sleep(Number(flag("wait") ?? "40") * 1000);
  shot("1-agents-view-reported-blocked");
  win(["do", "fleet-view.go:dashboard"]);
  await sleep(Number(flag("dash-wait") ?? "25") * 1000);
  await sleep(10000);
  shot("2-dashboard-reported-blocked");
  say(`window status: ${win(["status"]).stdout.slice(0, 800)}`);
} finally {
  win(["do", "app.quit"]);
  await sleep(1500);
  session?.close();
  core.stop();
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
