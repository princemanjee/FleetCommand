// Plan task 48: `fleetctl watch`. Starting it twice leaves one process, and stopping and
// restarting it loses no ledger record. Real watcher processes run against throwaway
// repositories and a throwaway fleet home; HC_SESSION names a session that does not exist, so
// the watcher never reaches a real core. B26: every watcher this file starts is tracked, and
// a stop is only believed once the watcher's pid is dead, on either system. The same command
// in PowerShell and zsh:
// bun test test/watch.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commission } from "../src/commission.ts";
import { appendEvent } from "../src/ledger.ts";
import { processEnd } from "../src/proc.ts";
import { selfCommand } from "../src/self-command.ts";
import { startWatcherBackground } from "../src/watch-cli.ts";
import { runningWatcher, stopWatcher, watcherPaths } from "../src/watcher.ts";
import { noteProcess, stillRuns } from "./same-process.ts";
import { forgetBackground, trackBackground } from "./track-processes.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-watch-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
const env = {
  ...process.env,
  FLEET_HOME: fleetHome,
  HC_SESSION: "no-such-watch-test-session",
};
const paths = watcherPaths(fleetHome);
afterAll(async () => {
  await stopWatcher(fleetHome);
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function repo(name: string): string {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  commission(dir);
  return dir;
}

function fleetctl(...args: string[]) {
  const [program, ...rest] = selfCommand();
  return spawnSync(program as string, [...rest, ...args], {
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
}

function handledIds(): string[] {
  if (!existsSync(paths.records)) return [];
  return readFileSync(paths.records, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => (JSON.parse(l) as { record: { id: string } }).record.id);
}

async function until(f: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(50);
  }
}

describe("fleetctl watch", () => {
  test("usage errors exit 2", () => {
    expect(fleetctl("watch", "bogus").status).toBe(2);
  });

  test("starting it twice leaves one process; stop and restart lose no record", async () => {
    const dock = repo("dock");
    const ids: string[] = [];
    const write = async (n: number) => {
      for (let i = 0; i < n; i++)
        ids.push((await appendEvent(dock, { kind: "test.write" })).record.id);
    };
    await write(5);

    const first = fleetctl("watch", "--background");
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("started");
    const firstPid = runningWatcher(paths)?.pid as number;
    trackBackground(firstPid, "the watcher the first stop ends");
    const firstWatcher = noteProcess(firstPid);
    const second = fleetctl("watch", "--background");
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("already running");
    // A foreground start while one runs also reports it and exits.
    const third = fleetctl("watch");
    expect(third.status).toBe(0);
    expect(third.stdout).toContain("already running");
    await sleep(1500); // any extra process would have taken over or died by now
    const holder = runningWatcher(paths);
    expect(holder).toBeDefined();
    expect(fleetctl("watch", "status").stdout).toContain(`pid ${holder?.pid}`);

    await until(() => handledIds().length >= 5);
    await write(3);
    await until(() => handledIds().length >= 8);

    // Stop, write while it is down, restart: nothing lost, nothing repeated.
    expect(fleetctl("watch", "stop").stdout).toContain("stopped");
    expect(runningWatcher(paths)).toBeUndefined();
    expect(stillRuns(firstWatcher)).toBe(false);
    forgetBackground(firstPid);
    await write(4);
    expect(fleetctl("watch", "--background").stdout).toContain("started");
    const restartedPid = runningWatcher(paths)?.pid as number;
    trackBackground(restartedPid, "the restarted watcher");
    const restarted = noteProcess(restartedPid);
    await until(() => handledIds().length >= 12);
    await sleep(1000);
    expect(handledIds()).toEqual(ids);

    // A killed watcher (no chance to clean up) loses nothing either.
    processEnd(restartedPid);
    await until(() => runningWatcher(paths) === undefined);
    expect(stillRuns(restarted)).toBe(false);
    forgetBackground(restartedPid);
    await write(2);
    expect(fleetctl("watch", "--background").stdout).toContain("started");
    const thirdPid = runningWatcher(paths)?.pid as number;
    trackBackground(thirdPid, "the third watcher");
    const thirdWatcher = noteProcess(thirdPid);
    await until(() => handledIds().length >= 14);
    expect(new Set(handledIds())).toEqual(new Set(ids));
    expect(fleetctl("watch", "stop").status).toBe(0);
    expect(stillRuns(thirdWatcher)).toBe(false);
    forgetBackground(thirdPid);
    // Legitimately slow: eleven real fleetctl processes (each 0.2 to 1 s on Windows, where
    // every pid check starts a process too) and 2.5 s of deliberate settling. About 7 s.
  }, 30_000);

  test("stop ends the detached process, not just the lock", async () => {
    // Its own fleet home, so this start and stop touch no lock of the file's watcher.
    const home = join(base, "stop-home");
    mkdirSync(home, { recursive: true });
    const r = await startWatcherBackground(home, {
      ...process.env,
      FLEET_HOME: home,
      HC_SESSION: "no-such-watch-test-session",
    });
    if (!r.ok) throw new Error(`startWatcherBackground: ${r.problem}`);
    expect(r.started).toBe(true);
    trackBackground(r.pid, "the watcher the stop ends");
    const watcher = noteProcess(r.pid);
    expect(await stopWatcher(home)).toBe(true);
    // It is gone, not merely off the lock: that very process is dead on either system.
    expect(stillRuns(watcher)).toBe(false);
    forgetBackground(r.pid);
    rmSync(home, { recursive: true, force: true });
  });

  test("a spacedock registered later is followed too", async () => {
    // A watcher an earlier failed test left holding the lock would keep this one's child out.
    await stopWatcher(fleetHome);
    const before = handledIds().length;
    const child = spawn(
      selfCommand()[0] as string,
      [...selfCommand().slice(1), "watch"],
      { env, stdio: "ignore" },
    );
    await until(() => runningWatcher(paths)?.pid === child.pid);
    trackBackground(child.pid as number, "the later-registered watcher");
    const later = noteProcess(child.pid as number);
    const dock = repo("dock2");
    const { record } = await appendEvent(dock, { kind: "test.write" });
    await until(() => handledIds().includes(record.id));
    expect(handledIds().length).toBe(before + 1);
    await stopWatcher(fleetHome);
    expect(stillRuns(later)).toBe(false);
    forgetBackground(child.pid as number);
  });
});
