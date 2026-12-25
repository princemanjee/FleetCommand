// Proof of task P30.SS1.SH1.T58 with a real watcher, a private herdr-core and a throwaway fleet home:
//
//   bun dev/p30-t58-restart-proof.ts [another fleetctl program, to compare]
//
//   1. The restart an upgrade does for a watcher on an older build (`fleetctl watch restart`), four times, while
//      `fleetctl watch --ensure` starts every second: one end on record for each, by fleetctl, and no alert.
//      Before the third, one more start line is typed into the watcher's terminal, where it waits for the watcher's
//      end, as it did on the PC on 25 Dec 2026.
//   2. The watcher is killed: no start line left in its terminal starts one, `watch --ensure` does, and the First Mate
//      is told once.
//   3. `fleetctl watch stop`: it stays stopped, and starting it again raises no alert.
// The installed fleetctl, the account's core, watcher, timer and window are never touched. About a minute.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { processAlive, processTreeEnd } from "../src/proc.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { shellWatchLine, watcherTerminalName } from "../src/watch-cli.ts";
import { readEnds } from "../src/watch-outage.ts";
import { runningWatcher, watcherPaths } from "../src/watcher.ts";
import { startCore } from "./dev-gate.ts";

const repo = resolve(import.meta.dir, "..");
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
if (hc === undefined) throw new Error("hc must be on PATH");

const t0 = Date.now();
const say = (l: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`);
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  say(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const work = mkdtempSync(join(tmpdir(), "fc-t58-proof-"));
const home = join(work, "fleet");
mkdirSync(home);
const paths = watcherPaths(home);
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";
// A compiled program, as installed: it starts in under half a second, so a line left in the terminal wins the race that
// `bun src/cli.ts` loses.
const program = process.argv[2] ?? join(work, "fleetctl.exe");
if (process.argv[2] === undefined) {
  const built = spawnSync(
    process.execPath,
    ["build", "--compile", join(repo, "src", "cli.ts"), "--outfile", program],
    { cwd: work, encoding: "utf8", windowsHide: true, timeout: 120_000 },
  );
  if (built.status !== 0) throw new Error(`no program: ${built.stderr}`);
}
const core = startCore(hc, home);
const env = core.env as NodeJS.ProcessEnv;
const run = (...args: string[]) => {
  const r = spawnSync(program, args, {
    env,
    cwd: work,
    encoding: "utf8",
    timeout: 90_000,
    windowsHide: true,
  });
  return `(exit ${r.status}) ${r.stdout}${r.stderr}`.trim();
};
const fleetctl = (...args: string[]) =>
  say(`$ fleetctl ${args.join(" ")} ${run(...args)}`);
/** What `fleetctl upgrade` runs once the new program is in place. */
const upgradeStep = () => run("watch", "restart");
const told = () =>
  listPending(wakeQueuePaths(home)).filter((w) => w.reason === "watcher-back");
/** The private core's own watcher terminal. */
const terminal = (): string => {
  const r = spawnSync(hc, ["ls", "--json"], {
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  const all = JSON.parse(r.stdout).terminals as {
    address: string;
    name?: string;
  }[];
  const t = all.find((x) => x.name === watcherTerminalName());
  if (t === undefined)
    throw new Error(`no watcher terminal: ${r.stdout.slice(0, 900)}`);
  return t.address;
};
const showEnds = (from: number) => {
  const ends = readEnds(paths.dir).slice(from);
  for (const e of ends) say(`  end: pid ${e.pid} ${e.at} ${e.by}: ${e.why}`);
  return ends;
};

let ensuring: ReturnType<typeof setInterval> | undefined;
const ensures = new Set<ChildProcess>();
const ensure = () => {
  const c = spawn(program, ["watch", "--ensure"], {
    env,
    cwd: work,
    stdio: "ignore",
    windowsHide: true,
  });
  ensures.add(c);
  c.once("exit", () => ensures.delete(c));
};

try {
  // As on a machine whose core was started again: the watcher's kept terminal holds a shell.
  const shell = spawnSync(
    hc,
    [
      "run",
      "--bg",
      "--keep",
      "--no-parent",
      "--outlive-parent",
      "--no-notify",
      "--name",
      watcherTerminalName(),
      "--label",
      "fleet.role=watcher",
    ],
    { env, encoding: "utf8", windowsHide: true, timeout: 30_000 },
  );
  check(shell.status === 0, `a shell in the kept terminal ${shell.stderr}`);
  fleetctl("watch", "--terminal");
  say("---- 1. four upgrades while watch --ensure runs each second");
  ensuring = setInterval(ensure, 1000);
  for (let i = 1; i <= 4; i++) {
    if (i === 3) {
      const typed = spawnSync(
        hc,
        ["send", "--force", terminal(), shellWatchLine([program, "watch"])],
        { env, encoding: "utf8", windowsHide: true, timeout: 30_000 },
      );
      check(
        typed.status === 0,
        `one more start line waits in the terminal ${typed.stderr}`,
      );
    }
    const was = runningWatcher(paths)?.pid;
    const from = readEnds(paths.dir).length;
    // The step runs in a child that this program waits for, so the starts beside it come from another program.
    const starts = spawn(
      process.execPath,
      [
        "-e",
        `const { spawn } = require("node:child_process");
         for (let i = 0; i < 4; i++) setTimeout(() => spawn(${JSON.stringify(program)},
           ["watch", "--ensure"], { stdio: "ignore", windowsHide: true }), i * 1000);`,
      ],
      { env, cwd: work, stdio: "ignore", windowsHide: true },
    );
    say(`upgrade ${i}: ${upgradeStep()}`);
    await new Promise((r) =>
      starts.exitCode === null ? starts.once("exit", r) : r(0),
    );
    await sleep(1500);
    const now = runningWatcher(paths)?.pid;
    check(now !== undefined && now !== was, `a new watcher runs: pid ${now}`);
    const ends = showEnds(from);
    check(
      ends.length === 1 && ends[0]?.pid === was,
      `one end on record for pid ${was}: ${ends.length}`,
    );
    check(told().length === 0, `alerts: ${told().length}`);
  }
  clearInterval(ensuring);
  while (ensures.size > 0) await sleep(100);

  say("---- 2. the watcher is killed");
  const pid = runningWatcher(paths)?.pid ?? 0;
  const from = readEnds(paths.dir).length;
  processTreeEnd(pid);
  check(!processAlive(pid), `pid ${pid} is gone`);
  await sleep(4000);
  check(
    runningWatcher(paths) === undefined,
    `no start line was left in the terminal: ${runningWatcher(paths)?.pid ?? "none runs"}`,
  );
  fleetctl("watch", "--ensure");
  await sleep(1000);
  check(
    showEnds(from).filter((e) => e.by === "the next watcher").length === 1,
    "its end is on record once",
  );
  check(told().length === 1, `alerts: ${told().length}: ${told()[0]?.line}`);

  say("---- 3. stopped by hand");
  fleetctl("watch", "stop");
  await sleep(4000);
  check(runningWatcher(paths) === undefined, "still stopped");
  fleetctl("watch", "--ensure");
  check(runningWatcher(paths) === undefined, "still stopped after --ensure");
  fleetctl("watch", "--terminal");
  await sleep(1000);
  check(runningWatcher(paths) !== undefined, "started by hand");
  check(told().length === 1, `alerts still: ${told().length}`);
} catch (e) {
  failed++;
  say(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  clearInterval(ensuring);
  while (ensures.size > 0) await sleep(100);
  fleetctl("watch", "stop");
  core.stop();
  await sleep(500);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
say(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
