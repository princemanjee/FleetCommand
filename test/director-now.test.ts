// Start work NOW asks for one Director pass at once (task P33.SS1.SH2.T2): of the watcher where one runs, of this process
// where none does, and of the First Mate's machine where that is another.
import { afterEach, describe, expect, test } from "bun:test";
import {
  makeStandinFleet,
  ownerCharter,
  STANDIN_SPACEDOCK,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import {
  askDirectorNow,
  askHere,
  type DirectorAnswer,
  passAsked,
  writeAnswer,
} from "../src/director-now.ts";
import { LABEL_ROLE } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { authorizeItems, setItem } from "../src/plan-store.ts";
import { runningWatcher, runWatcher, watcherPaths } from "../src/watcher.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

let fleet: StandinFleet | undefined;
afterEach(() => {
  fleet?.cleanup();
  fleet = undefined;
});

/** Nothing starts by itself, and T2 waits for T1. */
async function waiting(charter = ownerCharter()): Promise<StandinFleet> {
  fleet = await makeStandinFleet({
    tasks: 2,
    prepared: false,
    charter: charter.replace("start = true", "start = false"),
  });
  await setItem(fleet.repo, "T2", { after: ["T1"] });
  await authorizeItems(fleet.repo, "T2", true, { first: true });
  return fleet;
}

const WAITS = {
  spacedock: STANDIN_SPACEDOCK,
  id: "T2",
  state: "waits" as const,
  words: 'T1 "Stand-in task 1"',
};
const firstMate = (address: string) =>
  [
    { address, state: "live", labels: { [LABEL_ROLE]: "first-mate" } },
  ] as unknown as Terminal[];

describe("one pass at once", () => {
  test("with no watcher the pass runs here", async () => {
    const f = await waiting();
    const a = await askDirectorNow(f.repo, {
      fleetHome: f.fleetHome,
      list: f.deps.list,
      pass: f.pass,
    });
    expect(a).toEqual({ words: [WAITS] });
  });

  test("a watcher is asked, and its decision is given when the start takes longer than the wait", async () => {
    const f = await waiting();
    const starting: DirectorAnswer = {
      words: [{ ...WAITS, state: "starting", words: "on mac as claude-code" }],
    };
    let passes = 0;
    const asked = askHere({
      fleetHome: f.fleetHome,
      watched: () => true,
      pass: async () => {
        passes += 1;
        return f.pass();
      },
      waitMs: 1_000,
    });
    while (!passAsked(f.fleetHome, 0)) await Bun.sleep(10);
    // An answer of a pass that began before the press does not count.
    writeAnswer(f.fleetHome, Date.now() - 60_000, true, { words: [WAITS] });
    await Bun.sleep(200);
    writeAnswer(f.fleetHome, Date.now(), false, starting);
    expect(await asked).toEqual(starting);
    expect(passes).toBe(0);
    expect(passAsked(f.fleetHome, Date.now())).toBe(false);
    expect(passAsked(f.fleetHome, 0, Date.now() + 10 * 60_000)).toBe(false);
  });

  test("a watcher that does not answer is said", async () => {
    const f = await waiting();
    const a = await askHere({
      fleetHome: f.fleetHome,
      watched: () => true,
      waitMs: 300,
    });
    expect(a.words).toEqual([]);
    expect(a.problem).toContain("did not answer");
  });

  test("where the First Mate runs on another machine, that machine is asked, once the press is with the plan home", async () => {
    const f = await waiting();
    const calls: string[] = [];
    const ask = (code: number, out: string, state: "pulled" | "failed") =>
      askDirectorNow(f.repo, {
        fleetHome: f.fleetHome,
        list: async () => ({ terminals: firstMate("mac/t7"), machines: [] }),
        pass: async () => {
          throw new Error("not here");
        },
        pull: async () => {
          calls.push("pull");
          return { state, line: "the plan home is away" };
        },
        fleetctlOn: async (core, args) => {
          calls.push(`${core}: ${args.join(" ")}`);
          return { code, out };
        },
      });
    const other = { ...WAITS, spacedock: "other" };
    const said = `a warning line\n${JSON.stringify({ words: [other, WAITS] })}\n`;
    expect(await ask(0, said, "pulled")).toEqual({ words: [WAITS] });
    expect(calls).toEqual([
      "pull",
      `mac: director now --project ${STANDIN_SPACEDOCK} --json`,
    ]);
    expect((await ask(1, "Usage: old build", "pulled")).problem).toContain(
      "mac, where the First Mate runs, could not be asked: Usage: old build",
    );
    calls.length = 0;
    expect((await ask(0, said, "failed")).problem).toBe(
      "the plan home is away",
    );
    expect(calls).toEqual(["pull"]);
  });

  const hc = findHc();
  test.skipIf(hc === undefined)(
    "a real watcher does the pass within seconds, not after its minute (skipped without hc)",
    async () => {
      // One machine, taken out of use: no login of the real machine is checked and no agent can start.
      const f = await waiting(
        `${ownerCharter().split("[[director.machines]]")[0]}[[director.machines]]\nname = "mac"\nmax_cloud = 1\ndegraded = "a test"\n`,
      );
      const core = startPrivateCore(hc as string);
      const stop = new AbortController();
      let watching: Promise<unknown> | undefined;
      try {
        watching = runWatcher({
          fleetHome: f.fleetHome,
          connect: { env: core.env },
          signal: stop.signal,
          // Its own pass is an hour away: only the asking brings one.
          directorMs: 3_600_000,
          supervisorInitialDelayMs: 3_600_000,
          firstMateMs: null,
        });
        const paths = watcherPaths(f.fleetHome);
        while (runningWatcher(paths) === undefined) await Bun.sleep(50);
        const a = await askHere({ fleetHome: f.fleetHome, waitMs: 40_000 });
        expect(a).toEqual({ words: [WAITS] });
      } finally {
        stop.abort();
        await watching;
        core.stop();
      }
    },
    90_000,
  );
});
