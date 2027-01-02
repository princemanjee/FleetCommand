// A held project (being made, registered or removed, or paused) has nothing started or nudged in
// it. One table over each look that decides that, on a throwaway fleet home: its one project has a
// plan that cannot be read, so a look that opens the project says so, and one that passes it by
// says nothing. The active row proves each look does open it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  isHeld,
  listSpacedocks,
  type ProjectState,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import { createNewsRuntime, newsPass } from "../src/fleet-news.ts";
import { planPath } from "../src/plan-store.ts";
import { retroPass } from "../src/retro.ts";
import { epicWakePass } from "../src/retro-epic.ts";
import { standingPass } from "../src/standing-orchestrators.ts";
import {
  createStandstillRuntime,
  standstillPass,
} from "../src/standstill-alarm.ts";
import { hasDueOwnerNudges, nudgesFilePath } from "../src/supervisor.ts";
import { repeatPass } from "../src/template-repeats.ts";
import {
  createUnhandledRuntime,
  unhandledPass,
} from "../src/unhandled-work.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";

let base: string;
let home: string;
let project: string;
let before: string | undefined;

beforeEach(() => {
  before = process.env.FLEET_HOME;
  base = mkdtempSync(join(tmpdir(), "held-"));
  home = join(base, "home");
  project = join(base, "demo");
  process.env.FLEET_HOME = home;
  const plan = planPath(project);
  mkdirSync(dirname(plan), { recursive: true });
  writeFileSync(plan, "{ broken");
});

afterEach(() => {
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  rmSync(base, { recursive: true, force: true });
});

const view = async () => ({ terminals: [], machines: [] });

/** Each look, answering what it said about the project. */
const LOOKS: Record<string, () => Promise<string[]>> = {
  "standing orchestrators": async () =>
    (
      await standingPass({
        fleetHome: home,
        spacedocks: listSpacedocks(),
        ...(await view()),
      })
    ).problems,
  "repeated work": async () =>
    (
      await repeatPass({
        fleetHome: home,
        spacedocks: listSpacedocks(),
        view,
      })
    ).problems,
  retrospectives: async () => {
    const said: string[] = [];
    await retroPass({ fleetHome: home, log: (l) => said.push(l) });
    return said;
  },
  "finished Planets": async () => {
    const said: string[] = [];
    await epicWakePass({ fleetHome: home, view, log: (l) => said.push(l) });
    return said;
  },
  standstill: async () => {
    const said: string[] = [];
    await standstillPass(createStandstillRuntime(), {
      fleetHome: home,
      wakes: wakeQueuePaths(home),
      list: async () => [],
      startMate: async () => undefined,
      log: (l) => said.push(l),
    });
    return said;
  },
  "team news": async () => {
    const said: string[] = [];
    await newsPass(createNewsRuntime(), {
      fleetHome: home,
      log: (l) => said.push(l),
    });
    return said;
  },
  "unhandled work": async () => {
    const said: string[] = [];
    await unhandledPass(createUnhandledRuntime(), {
      fleetHome: home,
      wakes: wakeQueuePaths(home),
      log: (l) => said.push(l),
    });
    return said;
  },
  "owner's nudges": async () => {
    const file = nudgesFilePath(project);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ "P1.SS1.SH1.T1": { ts: 0 } }));
    return hasDueOwnerNudges(home) ? ["demo: a nudge is due"] : [];
  },
};

const HELD: ProjectState[] = ["new", "registering", "paused", "de-registering"];

function register(status?: ProjectState): void {
  writeSpacedockRegistry(home, [
    { name: "demo", path: project, ...(status ? { status } : {}) },
  ]);
}

describe("a held project", () => {
  test("every state but active is held", () => {
    expect(HELD.map(isHeld)).toEqual([true, true, true, true]);
    expect([isHeld("active"), isHeld(undefined)]).toEqual([false, false]);
  });

  for (const [name, look] of Object.entries(LOOKS)) {
    test(`${name}: looks at an active project and passes a held one by`, async () => {
      register();
      expect((await look()).join("\n")).toContain("demo");
      for (const status of HELD) {
        register(status);
        expect({ status, said: await look() }).toEqual({ status, said: [] });
      }
    });
  }
});
