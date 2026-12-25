// Proof of task P30.SS1.SH1.T38 with a real watcher, a private herdr-core and a throwaway fleet home:
//
//   bun dev/p30-t38-watcher-back-proof.ts
//
// On Windows the timer is real too: a scheduled task under a name of its own, made by the same code as the installed
// one (src/watch-autostart.ts) and removed at the end. Elsewhere this program runs the timer's own command,
// `fleetctl watch --ensure`, every 30 s. The account's own timer, core, watcher and window are never touched.
//   1. The watcher is killed: back within a minute, by the timer alone.
//   2. The core and all in it are ended the way it went on 24 Dec 2026 (the whole process tree at once), then the core
//      is started again and its kept terminal comes back holding a shell: back within a minute, one watcher only.
//   3. `fleetctl watch stop`: still stopped after the timer ran again; `fleetctl watch --terminal` starts it.
// 1 and 2 wait for the timer itself; in 3 it is asked to run at once (`schtasks /run`). About a minute and a half.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { processAlive, processTreeEnd } from "../src/proc.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import {
  disableAutostart,
  enableAutostart,
  realAutostartDeps,
} from "../src/watch-autostart.ts";
import { runningWatcher, watcherPaths } from "../src/watcher.ts";
import { startCore } from "./dev-gate.ts";

const platform = process.platform as Platform;
const win = platform === "win32";
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
if (hc === undefined) throw new Error("hc must be on PATH");

const t0 = Date.now();
const say = (l: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${l}`);
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  say(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const work = mkdtempSync(join(tmpdir(), "fc-t38-proof-"));
const home = join(work, "fleet");
mkdirSync(home);
const paths = watcherPaths(home);
const runs = join(work, "timer-runs.txt");
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";
const core = startCore(hc, home);
const env = core.env as NodeJS.ProcessEnv;
const run = (program: string, args: string[]) => {
  const r = spawnSync(program, args, {
    env,
    cwd: work,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const fleetctl = (...args: string[]) => {
  const r = run(process.execPath, [cli, ...args]);
  say(`$ fleetctl ${args.join(" ")} (exit ${r.code}): ${r.text}`);
  return r;
};

// The timer starts programs with the account's environment, so its fleetctl here is a small script that points at
// the private core and the throwaway home, and notes each run.
const names = [
  "HC_SESSION",
  "FLEET_HOME",
  win ? "LOCALAPPDATA" : "XDG_STATE_HOME",
  "FLEETCTL_NO_ALERTS",
  "FLEETCTL_NO_ICON",
  "FLEETCTL_NO_ROSTER_SYNC",
];
const wrapper = join(work, win ? "fleetctl.cmd" : "fleetctl");
writeFileSync(
  wrapper,
  win
    ? [
        "@echo off",
        ...["HC_SOCKET", "HC_TERMINAL_SOCKET", "HC_TERMINAL_ID"].map(
          (n) => `set "${n}="`,
        ),
        ...names.map((n) => `set "${n}=${env[n]}"`),
        `set "PATH=${env.PATH ?? env.Path}"`,
        `echo run>>"${runs}"`,
        `"${process.execPath}" "${cli}" %*`,
        "",
      ].join("\r\n")
    : `#!/bin/sh\necho run >> '${runs}'\nexec '${process.execPath}' '${cli}' "$@"\n`,
);
chmodSync(wrapper, 0o755);
const timerRuns = () => {
  try {
    return readFileSync(runs, "utf8").trim().split("\n").length;
  } catch {
    return 0;
  }
};
const taskName = `FleetCommand watcher proof ${process.pid}`;
const real = await realAutostartDeps(wrapper);
const timer = {
  ...real,
  home: work,
  taskName,
  // Only this proof's own task: the account's Run value (`reg`) is never read, written or removed.
  run: async (argv: string[]) =>
    argv[0] === "schtasks" && argv.includes(taskName)
      ? real.run(argv)
      : { code: 1, stdout: "", stderr: "not this proof's" },
};
let ticking: ReturnType<typeof setInterval> | undefined;
const tick = () =>
  win
    ? void run("schtasks", ["/run", "/tn", taskName])
    : void spawn(wrapper, ["watch", "--ensure"], { env, stdio: "ignore" });

/** Every process of this checkout that runs `watch` on the throwaway home: one watcher only. */
const watchers = (): number => {
  const list = win
    ? run("powershell", [
        "-NoProfile",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "name='bun.exe'").CommandLine`,
      ]).text
    : run("ps", ["-axww", "-o", "command="]).text;
  const file = cli.replace(/\\/g, "/");
  return list
    .split("\n")
    .map((l) => l.trim().replace(/["\\]/g, (c) => (c === '"' ? "" : "/")))
    .filter((l) => l.includes(file) && l.endsWith(" watch")).length;
};
async function back(what: string, not: number, ms = 60_000): Promise<number> {
  const from = Date.now();
  for (;;) {
    const h = runningWatcher(paths);
    if (h !== undefined && h.pid !== not) {
      check(
        true,
        `${what}: pid ${h.pid} after ${(Date.now() - from) / 1000} s`,
      );
      return h.pid;
    }
    if (Date.now() - from > ms) {
      check(false, `${what}: not within ${ms / 1000} s`);
      throw new Error("stopped at the first step that failed");
    }
    await sleep(250);
  }
}
const corePid = (): { core: number; holder: number } => {
  const s = JSON.parse(run(hc, ["server", "status", "--json"]).text);
  return { core: Number(s.pid), holder: Number(s.holder?.pid) };
};
const told = () =>
  listPending(wakeQueuePaths(home)).filter((w) => w.reason === "watcher-back");

let pid = 0;
try {
  fleetctl("watch", "--terminal");
  pid = await back("the watcher runs", 0);
  if (win) {
    const r = await enableAutostart(timer);
    check(r.ok && r.line.includes("scheduled task"), r.line);
  } else ticking = setInterval(tick, 30_000);

  say("---- 1. the watcher is killed");
  processTreeEnd(pid);
  pid = await back("back by the timer alone", pid);
  await sleep(1000);
  check(watchers() === 1, `watchers running: ${watchers()}`);
  check(told().length === 1, `the First Mate is told: ${told()[0]?.line}`);

  say("---- 2. the core and all in it are ended at once, then the core starts");
  const was = corePid();
  if (!(was.core > 0 && was.holder > 0)) throw new Error("no private core pid");
  processTreeEnd(was.core);
  if (processAlive(was.holder)) processTreeEnd(was.holder);
  if (processAlive(pid)) processTreeEnd(pid);
  check(!processAlive(pid), "the watcher went with the core");
  const up = run(hc, ["server", "start"]);
  check(up.code === 0, "the core is started again");
  const kept = JSON.parse(run(hc, ["ls", "--json"]).text).terminals as {
    name?: string;
    foreground?: { argv?: string[] };
  }[];
  say(
    `kept terminals: ${kept.map((t) => `${t.name} running ${t.foreground?.argv?.join(" ")}`).join("; ")}`,
  );
  pid = await back("back after the core's restart, by the timer alone", pid);
  await sleep(1000);
  check(watchers() === 1, `watchers running: ${watchers()}`);

  say("---- 3. stopped by hand");
  fleetctl("watch", "stop");
  const before = timerRuns();
  tick();
  for (let i = 0; timerRuns() === before && i < 260; i++) await sleep(250);
  check(timerRuns() > before, "the timer ran again after the stop");
  await sleep(8000);
  check(runningWatcher(paths) === undefined, "still stopped");
  check(watchers() === 0, `watchers running: ${watchers()}`);
  fleetctl("watch", "status");
  fleetctl("watch", "--terminal");
  pid = await back("started by hand", 0);
} catch (e) {
  failed++;
  say(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  clearInterval(ticking);
  if (win) {
    run("schtasks", ["/end", "/tn", taskName]);
    await disableAutostart(timer);
    const left = await timer.run(["schtasks", "/query", "/tn", taskName]);
    check(left.code !== 0, "the proof's scheduled task is removed");
  }
  fleetctl("watch", "stop");
  core.stop();
  await sleep(500);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
say(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
