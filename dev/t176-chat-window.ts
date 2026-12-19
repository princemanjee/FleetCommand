// Task P10.SS1.SH1.T176 try-it: the real Herdr window with this checkout's FleetView, opened and started again
// `--runs` times (default 6: an open and 5 restarts) on a copy of the real ledger, timing how long the chat stays empty.
// The window has a Herdr home, a private core and a fleet home of its own; the ledger is copied (read, never changed)
// into a throwaway project folder (`--dir`, on W: for the PC, as its real copies are). This checkout's fleetctl writes
// one line there, which builds the chat-only file from the whole ledger. The owner's own window, core, fleet home and
// settings are never touched. On Windows the window runs on a desktop of its own that is never shown
// (dev/hidden-desktop.ps1); on macOS it opens off every screen and is never brought to the front.
//
// Each start is read from the window's own `.gen/chat-first.log` (mods/fleet-view/chattrace.js traceFirstLines): the
// time from the chat panel's start to the first frame listing lines, and where they came from. A frame of each start
// is saved. The machine's CPU load is logged at each start.
//   bun dev/t176-chat-window.ts <out folder> --ledger <real events.jsonl> [--dir <folder for the copy>] [--runs 6]
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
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
const out = resolve(args[0] ?? "t176-shots");
const realLedger = flag("ledger");
if (!realLedger) throw new Error("--ledger <the real events.jsonl> is needed");
const runs = Number(flag("runs") ?? "6");
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ft176-"));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;
const copyRoot = mkdtempSync(
  join(resolve(flag("dir") ?? tmpdir()), "ft176-copy-"),
);

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { registerSpacedock } = await import("../src/fleet-home.ts");
const { commission } = await import("../src/commission.ts");
const { main } = await import("../src/cli.ts");

const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
};
const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const cpuLoad = () =>
  process.platform === "win32"
    ? spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average",
        ],
        { encoding: "utf8", windowsHide: true },
      ).stdout.trim()
    : `load ${spawnSync("sh", ["-c", "uptime"], { encoding: "utf8" })
        .stdout.trim()
        .replace(/^.*averages?:\s*/, "")} ·`;

// The project: a throwaway copy holding the real ledger.
const repo = join(copyRoot, "FleetCommand");
mkdirSync(repo, { recursive: true });
spawnSync("git", ["init", "-q", repo]);
await commission(repo, { allowNested: true });
const ledger = join(repo, ".fleet", "ledger", "events.jsonl");
copyFileSync(realLedger, ledger);
const chatFile = join(repo, ".fleet", "ledger", "chat.jsonl");
say(`ledger copy: ${ledger} (${statSync(ledger).size} bytes)`);
const lines: string[] = [];
const code = await main(
  [
    "say",
    "admiral",
    "T176 proof: this line was written by this checkout's fleetctl.",
    "--from",
    "first-mate",
    "--root",
    repo,
  ],
  (l) => lines.push(l),
  (l) => lines.push(l),
);
say(`$ fleetctl say ... -> ${code} ${lines.join(" ")}`);
say(
  `chat file: ${existsSync(chatFile) ? `${statSync(chatFile).size} bytes` : "MISSING"}`,
);

const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh176-"));
const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env);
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
  say(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const firstLog = join(appHome, "mods", "fleet-view", ".gen", "chat-first.log");
const firstLines = () => {
  try {
    return readFileSync(firstLog, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
const shell =
  process.platform === "win32" &&
  spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0
    ? "pwsh"
    : "powershell";
const results: string[] = [];
let kid: ReturnType<typeof spawn> | undefined;
let pid: number | undefined;
let desk = "";
const stopWindow = async () => {
  run(["do", "app.quit"]);
  await sleep(1500);
  try {
    if (pid) process.kill(pid);
  } catch {}
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  if (process.platform === "win32" && desk)
    spawnSync(
      shell,
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "stop",
        desk,
      ],
      { windowsHide: true },
    );
  pid = undefined;
  kid = undefined;
  // The next start only once this window is gone: a window started while the last one was still closing never
  // answered (the PC, 19 Dec: starts 2 and 4 of 6).
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(3000);
};
try {
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: repo },
  } as Parameters<typeof registerSpacedock>[0]);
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
  const bounds =
    process.platform === "win32"
      ? [0, 0, 2000, 1300]
      : [-4000, -3000, 2000, 1300];
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds }),
  );
  const retried = new Set<number>();
  for (let n = 1; n <= runs; n++) {
    // The window opens on the project, as the owner's does after a restart.
    // The first start opens on the project in FleetView's layout; later starts keep what the window saved (its shared
    // store, as the owner's window keeps it across restarts).
    if (n === 1)
      writeFileSync(
        join(appHome, "shared.json"),
        JSON.stringify({
          "frame.welcomed": "finished",
          "mp.project": "FleetCommand",
          layout: "fleet-view",
        }),
      );
    const before = firstLines().length;
    const load = cpuLoad();
    const t0 = Date.now();
    desk = `fc-proof-t176-${process.pid}-${n}`;
    if (process.platform === "win32") {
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
    } else if (process.platform === "darwin") {
      const bundle = realpathSync(app).replace(/\/Contents\/MacOS\/[^/]+$/, "");
      const keep = Object.entries(env).filter(
        ([k, v]) =>
          typeof v === "string" &&
          /^(HERDR_|HC_|FLEET_HOME$|XDG_STATE_HOME$|PATH$|HOME$)/.test(k),
      );
      spawnSync(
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
    } else {
      kid = spawn(app, [], { env, stdio: "ignore", detached: true });
      kid.unref();
    }
    let answering = false;
    for (let i = 0; i < 240 && !answering; i++) {
      answering = run(["status"]).status === 0;
      if (!answering) await sleep(250);
    }
    const ready = Date.now();
    if (!answering) {
      // Herdr itself did not start (no window answered; the chat never ran). Logged, and that start is made once more.
      const r = `start ${n}: CPU ${load}% · the window did not open within 60 s${retried.has(n) ? "" : " (started again)"}`;
      results.push(r);
      say(r);
      await stopWindow();
      if (!retried.has(n)) {
        retried.add(n);
        n--;
      }
      continue;
    }
    let got: string | undefined;
    for (let i = 0; i < 120 && !got; i++) {
      got = firstLines().slice(before)[0];
      // The layout is restored from shared.json; a window that started elsewhere is switched (every 5 s).
      if (!got && i % 20 === 0) {
        const sw = run(["do", "layout.switch", "--name", "fleet-view"]);
        if (i === 0 || sw.status !== 0)
          say(
            `   layout.switch -> ${sw.status} ${String(sw.stdout ?? "").trim()} ${String(sw.stderr ?? "").trim()}`.slice(
              0,
              400,
            ),
          );
      }
      if (!got) await sleep(250);
    }
    const seen = Date.now();
    shot(`run-${n}`);
    const ms = got ? Number(/\+(\d+) ms/.exec(got)?.[1]) : Number.NaN;
    const r = `start ${n}: CPU ${load}${process.platform === "win32" ? "%" : ""} · window answering after ${ready - t0} ms · ${got ? `chat lines ${ms} ms after the chat started (${got.replace(/^.* from /, "from ")}) · seen by this script ${seen - t0} ms after launch` : "NO LINES within 30 s"}`;
    results.push(r);
    say(r);
    say(`   ${got ?? ""}`);
    await stopWindow();
  }
  say("\nResults:");
  for (const r of results) say(r);
} finally {
  await stopWindow();
  core.stop();
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  for (const f of ["logs", "log", "herdr-app.log"]) {
    try {
      cpSync(join(appHome, f), join(out, `app-${f}`), { recursive: true });
    } catch {}
  }
  try {
    cpSync(firstLog, join(out, "chat-first.log"));
  } catch {}
  if (args.includes("--keep")) say(`kept the window's app home: ${appHome}`);
  else rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  rmSync(copyRoot, { recursive: true, force: true, maxRetries: 5 });
}
