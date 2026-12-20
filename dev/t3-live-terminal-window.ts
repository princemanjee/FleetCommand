// Task P22.SS2.SH1.T3 proof: the real Herdr window with this checkout's FleetView and fleetctl opens a live terminal
// over the bridge, found through the herdr API; with that path stopped it still opens, through the hc fallback.
// The window has a Herdr home, a herdr-core and a fleet home of its own (all temporary), so the owner's window,
// core and fleet home are never touched; on the Mac it is placed off every screen, on Windows it runs on a desktop
// that is never shown. A shell in the private core prints a line a second; the frames are:
//   1-live-via-herdr-api      the peek, fed by a bridge FleetView found through the terminal's fleet.bridge label
//   2-api-off-via-hc          the herdr API path turned off (palette term-api:off): the same terminal through hc
//   3-stale-label-via-hc      the API path on again but its label naming a dead bridge: it fails, hc connects
//   4-healed-via-herdr-api    the hc run relabelled the terminal, so the herdr API path works again
//   bun dev/t3-live-terminal-window.ts <out folder> [--wait <s>]
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
const out = resolve(args[0] ?? "t3-shots");
mkdirSync(out, { recursive: true });
// Windows starts bun (and the bridge in its terminal) more slowly: the first peek took over 8 s on the PC.
const wait =
  Number(flag("wait") ?? (process.platform === "win32" ? "20" : "8")) * 1000;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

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

const fleetHome = mkdtempSync(join(tmpdir(), "fh-t3-fleet-"));
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh-t3-"));
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const hcRun = (a: string[]) =>
  spawnSync(hc, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const fleetctl = (a: string[]) =>
  spawnSync(
    process.execPath,
    [resolve(import.meta.dir, "..", "src", "cli.ts"), ...a],
    { env, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
const labels = (addr: string) => {
  const r = hcRun(["get", addr, "--json"]);
  try {
    return JSON.parse(r.stdout).labels ?? {};
  } catch {
    return { error: r.stderr || r.stdout };
  }
};
const shot = async (name: string) => {
  // On the Mac a hidden window paints a change one frame late (T137): a throwaway frame first.
  run(["shot", join(out, `.${name}-warm.png`)]);
  await sleep(400);
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
  rmSync(join(out, `.${name}-warm.png`), { force: true });
};
const desk = `fc-proof-t3-${process.pid}`;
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
          ? [0, 0, 1600, 1000]
          : [30000, 30000, 1600, 1000],
    }),
  );

  // The live terminal: a shell in the private core that prints a line a second.
  const loop =
    process.platform === "win32"
      ? "powershell -NoProfile -Command \"$i=0; while ($true) { $i++; Write-Output ('tick ' + $i + '  ' + (Get-Date -Format HH:mm:ss)); Start-Sleep 1 }\""
      : "sh -c 'i=0; while true; do i=$((i+1)); echo \"tick $i  $(date +%H:%M:%S)\"; sleep 1; done'";
  const made = hcRun(["run", "--bg", loop]);
  const addr = JSON.parse(made.stdout).address as string;
  const task = "P22.SS2.SH1.T3";
  hcRun(["label", addr, "fleet.role=shell", `fleet.task=${task}`]);
  console.log(`live terminal ${addr}`);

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

  const peek = async (name: string) => {
    run(["do", `fleet-view.peek:${addr}`]);
    await sleep(wait);
    await shot(name);
    console.log(`${name}: labels ${JSON.stringify(labels(addr))}`);
    run(["do", "overlay.close"]);
    await sleep(1000);
  };

  console.log(`before: labels ${JSON.stringify(labels(addr))}`);
  await peek("1-live-via-herdr-api");

  run(["do", "fleet-view.term-api:off"]);
  await sleep(1000);
  await peek("2-api-off-via-hc");
  run(["do", "fleet-view.term-api:on"]);
  await sleep(1000);

  // A real failure of the default path: the bridge is stopped and the label left naming it.
  const stopped = fleetctl([
    "term",
    "serve",
    addr,
    "--look-only",
    "--stop",
    "--json",
  ]);
  console.log(`stop: ${stopped.stdout.trim()} ${stopped.stderr.trim()}`);
  hcRun([
    "label",
    addr,
    `fleet.bridge.look=${JSON.stringify({ port: 9, token: "stale", pid: 1, state: "live", lookOnly: true })}`,
  ]);
  console.log(`stale: labels ${JSON.stringify(labels(addr))}`);
  await peek("3-stale-label-via-hc");
  await peek("4-healed-via-herdr-api");

  // The Task panel's live shell (P22.SS2.SH1.T2) finds its full bridge the same two ways. The ticking terminal
  // carries fleet.role=shell and fleet.task, so the shell view finds it as the Task's shell.
  const shell = async (name: string) => {
    run(["do", `fleet-view.shell:${task}`]);
    await sleep(wait);
    await shot(name);
    console.log(`${name}: labels ${JSON.stringify(labels(addr))}`);
    run(["do", "overlay.close"]);
    await sleep(1000);
  };
  await shell("5-shell-via-herdr-api");
  run(["do", "fleet-view.term-api:off"]);
  await sleep(1000);
  await shell("6-shell-api-off-via-hc");
  run(["do", "fleet-view.term-api:on"]);
  fleetctl(["term", "serve", addr, "--stop"]);

  console.log(
    `bridge records: ${readdirSync(join(fleetHome, "term-bridges")).join(", ")}`,
  );
  // The bridge this proof left running ends with its terminal.
  fleetctl(["term", "serve", addr, "--look-only", "--stop"]);
  hcRun(["kill", addr]);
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
  rmSync(fleetHome, { recursive: true, force: true, maxRetries: 5 });
}
