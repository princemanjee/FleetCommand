// Plan task 56: fleetctl hq. The first run opens one terminal labelled as the First Mate and
// a second run attaches to it instead of opening another. Everything that changes state runs
// in a private core the test starts and stops; the Herdr window is a recording stand-in, so
// no real window or terminal is touched. Skips where there is no `hc`.
// The same command in PowerShell and zsh: bun test --timeout 120000 test/hq.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHcClient } from "../src/herdr/client.ts";
import { HcCoreNotRunningError } from "../src/herdr/transport.ts";
import { findFirstMate, HQ_USAGE, runHqCommand } from "../src/hq.ts";
import { processAlive } from "../src/proc.ts";
import { runningWatcher, stopWatcher, watcherPaths } from "../src/watcher.ts";
import { main } from "../src/cli.ts";
import { startWatcherBackground } from "../src/watch-cli.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";
import { forgetBackground, trackBackground } from "./track-processes.ts";

const base = mkdtempSync(join(tmpdir(), "fc-hq-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("fleetctl hq usage and lookup", () => {
  test("an unknown option prints the usage and exits 1", async () => {
    const err: string[] = [];
    expect(
      await main(
        ["hq", "--nope"],
        () => {},
        (l) => err.push(l),
      ),
    ).toBe(1);
    expect(err.join("\n")).toBe(HQ_USAGE);
  });

  // B24r: the no-core failure carries the kind, like `fleetctl recover` and the others do.
  test("no core running is core_not_running and starts nothing", async () => {
    const err: string[] = [];
    const code = await runHqCommand([], {
      out: () => {},
      err: (l) => err.push(l),
      connect: async () => {
        throw new HcCoreNotRunningError("no herdr-core is running here");
      },
      focus: () => undefined,
      watcher: async () => undefined,
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toMatch(/^fleetctl hq: core_not_running: /);
  });

  test("only a live terminal with the First Mate role counts", () => {
    const t = (labels: Record<string, string>, state: string) =>
      ({ address: "t1", labels, state }) as never;
    expect(findFirstMate([t({ "fleet.role": "commander" }, "running")])).toBe(
      undefined,
    );
    expect(findFirstMate([t({ "fleet.role": "first-mate" }, "finished")])).toBe(
      undefined,
    );
    expect(
      findFirstMate([t({ "fleet.role": "first-mate" }, "running")]),
    ).toBeDefined();
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "fleetctl hq in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    test("without the contract it says so and starts nothing", async () => {
      const err: string[] = [];
      const empty = join(base, "empty");
      mkdirSync(empty);
      const code = await runHqCommand(["--cwd", empty], {
        out: () => {},
        err: (l) => err.push(l),
        connectOptions: { env: core.env, timeoutMs: 60_000 },
        focus: () => undefined,
        watcher: async () => undefined,
      });
      expect(code).toBe(1);
      expect(err.join("\n")).toContain("AGENTS.md");
    });

    test("the first run opens one First Mate terminal, the second attaches to it", async () => {
      const fleetHome = join(base, "home");
      mkdirSync(fleetHome, { recursive: true });
      const dir = join(base, "contract");
      mkdirSync(dir);
      writeFileSync(join(dir, "AGENTS.md"), "# contract\n");
      // A stand-in harness as the First Mate's program, and the watcher from the real code
      // in the private core's environment, with a throwaway fleet home.
      const fake = join(import.meta.dir, "fixtures", "fake-harness.mjs");
      const savedHome = process.env.FLEET_HOME;
      process.env.FLEET_HOME = fleetHome;
      const focused: string[] = [];
      let watcherPid: number | undefined;
      const run = async (): Promise<{ code: number; out: string[] }> => {
        const out: string[] = [];
        const code = await runHqCommand(["--cwd", dir], {
          out: (l) => out.push(l),
          err: (l) => out.push(`err: ${l}`),
          connectOptions: { env: core.env, timeoutMs: 60_000 },
          focus: (a) => {
            focused.push(a);
            return undefined;
          },
          watcher: async () => {
            const r = await startWatcherBackground(fleetHome, {
              ...core.env,
              FLEET_HOME: fleetHome,
            });
            if (r.ok) {
              // B26: the detached watcher must be dead when the test ends.
              watcherPid = r.pid;
              trackBackground(r.pid, "the hq watcher");
              return undefined;
            }
            return r.problem;
          },
          harness: { program: process.execPath, args: [fake] },
        });
        return { code, out };
      };
      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      try {
        const first = await run();
        expect(first.code).toBe(0);
        expect(first.out[0]).toContain("started the First Mate");
        const labelled = async () =>
          (
            await client.call("terminal.list", {
              labels: { "fleet.role": "first-mate" },
            })
          ).terminals;
        expect(await labelled()).toHaveLength(1);
        const address = (await labelled())[0]?.address as string;
        expect(runningWatcher(watcherPaths(fleetHome))).toBeDefined();

        const second = await run();
        expect(second.code).toBe(0);
        expect(second.out[0]).toContain(
          `attached to the First Mate at ${address}`,
        );
        expect(await labelled()).toHaveLength(1);
        expect(focused).toEqual([address, address]);
        // Still exactly one watcher.
        expect(runningWatcher(watcherPaths(fleetHome))).toBeDefined();
      } finally {
        await stopWatcher(fleetHome);
        if (watcherPid !== undefined) {
          // The stop must have ended the process, not just released the lock.
          expect(processAlive(watcherPid)).toBe(false);
          forgetBackground(watcherPid);
        }
        session.close();
        if (savedHome === undefined) delete process.env.FLEET_HOME;
        else process.env.FLEET_HOME = savedHome;
      }
    }, 120_000);
  },
);
