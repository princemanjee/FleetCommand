// P32.SS1.SH2.T71: after a restart of the computer no herdr-core runs, and `watch --ensure` starts it. Each test has a
// private core of its own (test/private-core.ts) and a throwaway fleet home; the core in use is never touched.
// bun test test/watch-ensure-core.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHcClient } from "../src/herdr/client.ts";
import { launchAgentPlist, systemdUnits } from "../src/watch-autostart.ts";
import { ensureWatcher, WATCHER_ROLE_LABELS } from "../src/watch-cli.ts";
import { stopWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const hc = findHc();
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-ensure-core-")));
const cores: PrivateCore[] = [];
const homes: string[] = [];
const wasHome = process.env.FLEET_HOME;

afterAll(async () => {
  for (const h of homes) await stopWatcher(h);
  for (const c of cores) c.stop();
  process.env.FLEET_HOME = wasHome;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}, 120_000);

const run = (c: PrivateCore, ...args: string[]) =>
  spawnSync(hc as string, args, {
    env: c.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });

const corePid = (c: PrivateCore): number | undefined => {
  const r = run(c, "server", "status");
  return r.status === 0 ? JSON.parse(r.stdout).pid : undefined;
};

/** A private core that is not running, as after a restart of the machine, and a fleet home for its watcher. */
function absentCore(name: string) {
  const home = join(base, name);
  homes.push(home);
  process.env.FLEET_HOME = home;
  const core = startPrivateCore(hc as string, { FLEET_HOME: home });
  cores.push(core);
  // With no terminal in it, a stop leaves no record behind.
  run(core, "server", "stop");
  expect(corePid(core)).toBeUndefined();
  const o = {
    env: core.env,
    argv: [
      process.execPath,
      join(import.meta.dir, "..", "src", "cli.ts"),
      "watch",
    ],
    waitMs: 0,
    startWaitMs: 60_000,
  };
  return { home, core, o };
}

async function watcherTerminals(core: PrivateCore) {
  const session = await core.connect();
  try {
    const client = createHcClient(session);
    await client.hello();
    return (
      await client.call("terminal.list", {
        labels: { ...WATCHER_ROLE_LABELS },
      })
    ).terminals;
  } finally {
    session.close();
  }
}

test("the timer of macOS and Linux leaves the started core running when its run ends", () => {
  expect(launchAgentPlist("/usr/local/bin/fleetctl", "/home/x")).toContain(
    "<key>AbandonProcessGroup</key>\n  <true/>",
  );
  expect(systemdUnits("/usr/local/bin/fleetctl").service).toContain(
    "\nKillMode=process\n",
  );
});

describe.skipIf(hc === undefined)("watch --ensure with no herdr-core", () => {
  test("twice at once starts one core and one watcher in it", async () => {
    const { home, core, o } = absentCore("twice");
    const both = await Promise.all([
      ensureWatcher(home, o),
      ensureWatcher(home, o),
    ]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(corePid(core)).toBeDefined();
    expect(await watcherTerminals(core)).toHaveLength(1);
  }, 180_000);

  test("a core ended by hand stays ended, until the machine is started again", async () => {
    const { home, core, o } = absentCore("by-hand");
    expect((await ensureWatcher(home, o)).ok).toBe(true);
    run(core, "server", "stop");
    await stopWatcher(home);
    // `stopWatcher` is not `watch stop`: no mark of the watcher's own holds the next ensure back.
    const r = await ensureWatcher(home, o);
    expect(r.ok).toBe(false);
    expect(corePid(core)).toBeUndefined();
    const after = await ensureWatcher(home, {
      ...o,
      bootedAt: Date.now() + 1000,
    });
    expect(after.ok).toBe(true);
    expect(corePid(core)).toBeDefined();
  }, 180_000);

  test("a core that died without being ended is started again, its watcher still there", async () => {
    const { home, core, o } = absentCore("died");
    expect((await ensureWatcher(home, o)).ok).toBe(true);
    const pid = corePid(core) as number;
    process.kill(pid);
    const until = Date.now() + 10_000;
    while (corePid(core) !== undefined && Date.now() < until)
      await Bun.sleep(200);
    expect((await ensureWatcher(home, o)).ok).toBe(true);
    expect(corePid(core)).toBeDefined();
    expect(corePid(core)).not.toBe(pid);
  }, 180_000);
});
