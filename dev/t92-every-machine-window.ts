// Task P10.SS1.SH1.T92 proof: the real Herdr window with this checkout's FleetView and fleetctl, reading the real fleet,
// on this machine, without touching the owner's window or core. The window has a Herdr home of its own and a private
// herdr-core that is given the same machines as the live core (`hc machine add`, read from `fleetctl sector ls --json`;
// containers on this machine's loopback too), so it lists every machine's spacedocks as the live window does. The real
// fleet home is read, never changed. On Windows the window runs on a desktop that is never shown
// (dev/hidden-desktop.ps1); on the Mac it opens behind the owner's windows and is captured with `herdr-app shot`. The
// window is driven with `herdr-app do` and each frame is saved.
//   bun dev/t92-every-machine-window.ts <out folder> [--shots <cmd|cmd|...>] [--wait <s>]
//     a shot is a `herdr-app do fleet-view.<cmd>` command (go:artifacts, go:tasks, go:decisions, plan-pick:<id>, ...)
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "t92-shots");
mkdirSync(out, { recursive: true });
const wait = Number(flag("wait") ?? "60") * 1000;

const { getFleetHome } = await import("../src/fleet-home.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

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
// Windows PowerShell where PowerShell 7 is not installed (the ROG).
const ps =
  process.platform === "win32" && !which("pwsh") ? "powershell" : "pwsh";
// The machines the live core holds, as `fleetctl sector ls --json` lists them (read before the private core starts).
const ls = spawnSync(
  process.execPath,
  [resolve(import.meta.dir, "..", "src", "cli.ts"), "sector", "ls", "--json"],
  { encoding: "utf8" },
);
const machines = (
  (JSON.parse(ls.stdout || "{}").machines ?? []) as {
    name: string;
    target?: string;
    state?: string;
  }[]
).filter((m) => m.state === "connected" && m.target);
console.log(`machines: ${machines.map((m) => m.name).join(", ")}`);

const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh92-"));
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
for (const m of machines) {
  const r = spawnSync(
    hc,
    ["machine", "add", m.target as string, "--name", m.name, "--json"],
    { env, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  console.log(
    `machine add ${m.name}: ${r.status === 0 ? "ok" : (r.stderr || r.stdout).trim()}`,
  );
}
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
const desk = `fc-proof-t92-${process.pid}`;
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
    // On the Mac the window is placed far off every screen, so nothing shows on the owner's desktop; `shot` draws the
    // window's own frame wherever it is.
    JSON.stringify({
      state: "windowed",
      bounds:
        process.platform === "win32"
          ? [0, 0, 1900, 1300]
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
  run(["do", "fleet-view.go:artifacts"]);
  // The first read of every machine's spacedocks and snapshots takes a while over ssh.
  await sleep(wait);
  shot("0-plans-page");
  const shots = (flag("shots") ?? "").split("|").filter(Boolean);
  for (const [n, s] of shots.entries()) {
    run(["do", `fleet-view.${s}`]);
    await sleep(s.startsWith("go:") ? 15000 : 5000);
    shot(`${n + 1}-${s.replace(/[^A-Za-z0-9.@-]+/g, "_")}`);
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
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
