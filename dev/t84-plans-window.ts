// Task P10.SS1.SH1.T84 proof: the real Herdr window with this checkout's FleetView, on a Herdr home, a private core and a
// fleet home of its own, showing a copy of the live FleetCommand plan whose history was mined from the ledgers and the
// agents' chat transcripts. The live plan is only read. On Windows the window runs on a desktop of its own that is
// never shown (dev/hidden-desktop.ps1): nothing appears, takes focus or moves on the owner's desktop, and no mouse or
// key is used. The window is driven with `herdr-app do fleet-view.plan-open:<id>` / `plan-pick:<id>` and each frame
// is saved with `herdr-app shot`.
//   bun dev/t84-plans-window.ts <out folder> --plan <plan.json> --ledger <events.jsonl>
//       [--mine-ledger <file@machine,...>] [--transcripts <dir@machine,...>] [--shots <id:open|pick,...>]
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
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
const out = resolve(args[0] ?? "t84-shots");
const planFile = flag("plan");
const ledgerFile = flag("ledger");
if (!planFile || !ledgerFile) throw new Error("--plan and --ledger are needed");
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ft84-"));
const fleetHome = join(root, "fh");
const proj = join(root, "FleetCommand");
process.env.FLEET_HOME = fleetHome;
mkdirSync(fleetHome, { recursive: true });
mkdirSync(proj, { recursive: true });

const { commission } = await import("../src/commission.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { planPath } = await import("../src/plan-store.ts");
const { main } = await import("../src/cli.ts");

spawnSync("git", ["init", "-q", proj]);
spawnSync("git", ["-C", proj, "commit", "-q", "--allow-empty", "-m", "start"]);
commission(proj);
mkdirSync(join(proj, ".fleet", "ledger"), { recursive: true });
copyFileSync(planFile, planPath(proj));
copyFileSync(ledgerFile, join(proj, ".fleet", "ledger", "events.jsonl"));

// Mine the copy: this machine's ledger, the other machines' ledgers, and every transcript root given.
const mineArgs = ["plan", "mine", "--root", proj, "--json"];
if (flag("mine-ledger"))
  mineArgs.push("--ledger", flag("mine-ledger") as string);
if (flag("transcripts"))
  mineArgs.push("--transcripts", flag("transcripts") as string);
const lines: string[] = [];
const code = await main(
  mineArgs,
  (l) => lines.push(l),
  (l) => lines.push(l),
);
if (code !== 0) throw new Error(`plan mine: ${lines.join("\n")}`);
const mined = JSON.parse(lines.join("\n"));
writeFileSync(join(out, "mine-result.json"), JSON.stringify(mined, null, 1));
console.log(
  `mined: ${Object.keys(mined.filled).length} tasks filled; no transcript for ${mined.noTranscript.length}`,
);
if (args.includes("--mine-only")) process.exit(0);

const hc = spawnSync(
  process.platform === "win32" ? "where" : "sh",
  process.platform === "win32" ? ["hc"] : ["-c", "command -v hc"],
  { encoding: "utf8" },
)
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh84-"));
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
const desk = `fc-proof-t84-${process.pid}`;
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
  // A tall window (the owner's own is maximised on a large screen), so the whole detail card fits in a frame.
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1400] }),
  );
  if (process.platform === "win32") {
    const r = spawnSync(
      "pwsh",
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "start",
        desk,
        app,
      ],
      {
        env,
        encoding: "utf8",
        windowsHide: true,
      },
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
  run(["do", "fleet-view.go:artifacts"]);
  await sleep(8000);
  shot("0-plans-page");
  const shots = (flag("shots") ?? "").split(",").filter(Boolean);
  for (const [n, s] of shots.entries()) {
    const [id, how] = s.split(":") as [string, string];
    run(["do", `fleet-view.plan-${how === "pick" ? "pick" : "open"}:${id}`]);
    await sleep(4000);
    shot(`${n + 1}-${how}-${id}`);
  }
  console.log(`\nwindow status: ${run(["status"]).stdout.slice(0, 1500)}`);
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
      "pwsh",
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
  console.log(`scratch kept: ${root}`);
}
