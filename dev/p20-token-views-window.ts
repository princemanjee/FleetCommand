// Task P20.SS2.SH1.T2 proof: the real Herdr window with this checkout's FleetView and fleetctl on the real fleet
// (its real `usage.tokens` records), showing the Spend page's Tokens by Task with the drift flag and a done Task's plan
// detail with its tokens sourced `ledger:usage.tokens`. The window has a Herdr home and a private herdr-core of its
// own, so the owner's window and core are never touched; on Windows it runs on a desktop that is never shown.
//
// With `--gateway`, a stand-in StarFleet Command listens on 127.0.0.1:20128 (the address fleetctl uses when none is
// set) for the run. Its rows name real Tasks from today's records: one within a few percent of the records, one half
// of them, so the Spend page flags the second. Without it the page shows what a machine with StarFleet Command down
// shows. Nothing is written to the real fleet home.
//   bun dev/p20-token-views-window.ts <out folder> --plan-task <id> [--gateway] [--wait <s>]
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "p20-shots");
mkdirSync(out, { recursive: true });
const wait = Number(flag("wait") ?? "30") * 1000;
const planTask = flag("plan-task");

const { getFleetHome } = await import("../src/fleet-home.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { tokenRecordsOf } = await import("../src/usage-tokens-cli.ts");
const { tokensByTask } = await import("../src/token-views.ts");

const fleetHome = getFleetHome();
const which = (p: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [p] : ["-c", `command -v ${p}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const ps =
  process.platform === "win32" && !which("pwsh") ? "powershell" : "pwsh";

// The stand-in gateway, from today's real records.
let gateway: ReturnType<typeof createServer> | undefined;
if (args.includes("--gateway")) {
  const today = new Date().toISOString().slice(0, 10);
  const records = tokenRecordsOf(homedir()).filter(
    (r) => r.ts.slice(0, 10) === today,
  );
  const tasks = tokensByTask(records)
    .filter((t) => t.input + t.output > 1000)
    .sort((a, b) => b.total - a.total)
    .slice(0, 3);
  const rows = tasks.flatMap((t, i) => {
    // First Task: OmniRoute agrees (+3%). Second: it counted half. Third: it routed nothing (left out).
    if (i === 2) return [];
    const want = Math.round((t.input + t.output) * (i === 0 ? 1.03 : 0.5));
    return [
      {
        id: `req-${i}`,
        apiKeyName: `fleet-task-${t.task}`,
        session: t.task,
        provider: "anthropic",
        model: "claude-opus-5-5",
        promptTokens: Math.round(want * 0.8),
        completionTokens: want - Math.round(want * 0.8),
        cost: Math.round(want * 0.00002 * 100) / 100,
        timestamp: new Date().toISOString(),
      },
    ];
  });
  console.log(
    `gateway rows: ${rows.map((r) => `${r.session} ${r.promptTokens + r.completionTokens}`).join(", ")}`,
  );
  gateway = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/api/usage/history")
      res.end(JSON.stringify({ history: rows }));
    else if (u.pathname === "/api/keys") res.end(JSON.stringify({ keys: [] }));
    else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((ok, bad) => {
    gateway?.once("error", bad);
    gateway?.listen(20128, "127.0.0.1", () => ok());
  });
}

const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-p20-"));
const core = startCore(hc, fleetHome);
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
const desk = `fc-proof-p20-${process.pid}`;
let pid: number | undefined;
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
      bounds:
        process.platform === "win32"
          ? [0, 0, 1900, Number(flag("height") ?? "1300")]
          : [30000, 30000, 1900, 1300],
    }),
  );
  if (process.platform === "win32") {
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
    kid = spawn(app, [], { env, stdio: "ignore", detached: true });
    kid.unref();
  }
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  // --zoom out,out: the zoom the frames are taken at, so a long detail fits in the frame.
  for (const z of (flag("zoom") ?? "").split(",").filter(Boolean))
    run(["do", `app.zoom_${z}`]);
  run(["do", "fleet-view.go:spend"]);
  await sleep(wait);
  shot(
    args.includes("--gateway")
      ? "1-spend-with-gateway"
      : "1-spend-gateway-down",
  );
  if (planTask) {
    run(["do", `fleet-view.plan-pick:${planTask}`]);
    await sleep(wait / 2);
    shot(`2-plan-detail-${planTask}`);
  }
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  try {
    if (pid) process.kill(pid);
  } catch {}
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  if (process.platform === "win32")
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
  gateway?.close();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
