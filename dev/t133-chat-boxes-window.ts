// Task P10.SS1.SH1.T133 proof (from the T91 proof window): the real Herdr window with this checkout's FleetView shows
// the main chat with the First Mate's lines only, an agent's own box opened from its side-strip icon, and the strip
// still there with the chat at full width. The window has a Herdr home, a private core and a fleet home of its own
// that lists this machine's real FleetCommand copy (read, never changed by the window); `--other` also links another
// machine (herdr-core's machine.add). The owner's own window, core, fleet home and settings are never touched. On
// Windows the window runs on a desktop of its own that is never shown (dev/hidden-desktop.ps1); on macOS it opens at a
// position off every screen and is never brought to the front. Nothing uses the mouse or keys: the window is driven
// with `herdr-app do fleet-view.<command>` and each frame is saved with `herdr-app shot`.
//   bun dev/t133-chat-boxes-window.ts <out folder> --project <path of this machine's FleetCommand> --agent <name>
//       [--other <user@host> --other-name <sector name>] [--home <plan home as named here, or "here">]
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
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
const out = resolve(args[0] ?? "t91-shots");
const project = flag("project");
const other = flag("other");
const otherName = flag("other-name");
const agent = flag("agent");
if (!project || !agent) throw new Error("--project and --agent are needed");
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ft133-"));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { registerSpacedock, thisSector } = await import("../src/fleet-home.ts");
const { setPlanHome } = await import("../src/plan-home.ts");
const { main } = await import("../src/cli.ts");
const { withClient } = await import("../src/sector.ts");

const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh91-"));
const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env); // fleetctl in this program talks to the private core
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
};
const cli = async (a: string[]) => {
  const lines: string[] = [];
  const code = await main(
    a,
    (l) => lines.push(l),
    (l) => lines.push(l),
  );
  say(`$ fleetctl ${a.join(" ")}  -> ${code}\n${lines.join("\n")}`);
  return { code, text: lines.join("\n") };
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
// A window that is hidden or off every screen (the Mac's) is painted only when something asks: a layout change the last
// command made shows in the frame after the next one (task P10.SS1.SH1.T137, measured on the Mac on 18 Dec 2026: the
// palette's full width showed in the frame after the next shot, the PC's hidden desktop at once). A first frame is taken
// and thrown away so the one kept is the settled window.
const shot = (name: string) => {
  run(["shot", join(out, ".settle.png")]);
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  say(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const desk = `fc-proof-t133-${process.pid}`;
let pid: number | undefined;
let kid: ReturnType<typeof spawn> | undefined;
try {
  // This machine's real copy, listed in the window's own fleet home only (registerSpacedock writes no repo file).
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: resolve(project) },
  } as Parameters<typeof registerSpacedock>[0]);
  // Join only: herdr-core's machine.add on the private core. Not `fleetctl sector add`, which also runs the installer
  // on the other machine (on 16 Dec that rebuilt the Mac's fleetctl from its own checkout).
  if (other && otherName) {
    const joined = await withClient(
      { out: say, err: say },
      false,
      async (client) => {
        await client.call("machine.add", { name: otherName, target: other });
        return 0;
      },
      "machine.add",
    );
    if (joined !== 0) throw new Error("cannot link the other machine");
    await sleep(8000); // the link connects
  }
  // The plan home, as the owner's fleet has it: "here" names this machine (the PC is the home).
  const home = flag("home");
  if (home === "here") setPlanHome(thisSector());
  else if (home) setPlanHome(home);
  await cli(["sector", "ls"]);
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
  // Off every screen on macOS (the Mac's one display is 1920x1080), a desktop of its own on Windows.
  const bounds =
    process.platform === "win32"
      ? [0, 0, 2000, 1300]
      : [-4000, -3000, 2000, 1300];
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds }),
  );
  if (process.platform === "win32") {
    // PowerShell 7 where it is installed, else the Windows PowerShell every Windows has (the ROG has no pwsh).
    const shell =
      spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0
        ? "pwsh"
        : "powershell";
    const r = spawnSync(
      shell,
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
    if (r.status !== 0)
      throw new Error(`hidden desktop: ${r.error?.message ?? r.stderr}`);
    pid = Number(r.stdout.trim());
    say(`window pid ${pid} on the hidden desktop ${desk}`);
  } else if (process.platform === "darwin") {
    // A new instance (-n), never brought to the front (-g), launched hidden (-j), with the window's own
    // environment (LaunchServices does not pass this program's): nothing appears on the owner's screen.
    const bundle = realpathSync(app).replace(/\/Contents\/MacOS\/[^/]+$/, "");
    const keep = Object.entries(env).filter(
      ([k, v]) =>
        typeof v === "string" &&
        /^(HERDR_|HC_|FLEET_HOME$|XDG_STATE_HOME$|PATH$|HOME$)/.test(k),
    );
    const r = spawnSync(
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
    if (r.status !== 0) throw new Error(`open: ${r.stderr}`);
    say(`window opened hidden from ${bundle}`);
  } else {
    kid = spawn(app, [], { env, stdio: "ignore", detached: true });
    kid.unref();
  }
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(6000);
  run(["do", "fleet-view.go:project:FleetCommand@overview"]);
  // The first fleet-wide read with every snapshot, through the other machine's core, takes a while in a new window.
  await sleep(Number(flag("wait") ?? "60") * 1000);
  shot("1-main-chat-open");
  // Task P10.SS1.SH1.T137: full width from the command palette, before any agent box is picked, draws at once.
  run(["do", "fleet-view.chat-full"]);
  await sleep(3000);
  shot("1b-main-chat-full-from-palette");
  run(["do", "fleet-view.chat-full"]);
  await sleep(3000);
  shot("1c-main-chat-restored");
  run(["do", `fleet-view.chat-pick:${agent}`]);
  await sleep(4000);
  shot("2-agent-box-open");
  run(["do", "fleet-view.chat-full"]);
  await sleep(4000);
  shot("3-agent-box-full-width");
  run(["do", "fleet-view.chat-pick:all"]);
  await sleep(4000);
  shot("4-main-chat-full-width");
  rmSync(join(out, ".settle.png"), { force: true });
  say(`\nwindow status: ${run(["status"]).stdout.slice(0, 1500)}`);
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
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  // Herdr's own logs from the window, kept with the frames.
  for (const f of ["logs", "log", "herdr-app.log"]) {
    try {
      cpSync(join(appHome, f), join(out, `app-${f}`), { recursive: true });
    } catch {}
  }
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
