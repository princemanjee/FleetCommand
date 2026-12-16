// Task P10.SS1.SH1.T97: plan reads on a machine that is not the plan home see the home's plan. Found 16 Dec 2026:
// on the Mac (home prince-desktop) `fleetctl dispatch P10.SS1.SH1.T96` said "plan: no such item" until
// `fleetctl sync --on prince-desktop`, because reads never pulled from the home. Now dispatch, task and plan commands
// merge with the home first (short time limit, this machine's copy as the fallback), the watcher does it on a timer,
// and `fleetctl sync` with several Sectors connected picks the plan home without --on.
// bun test test/plan-home-t97-reads.test.ts
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  defaultFleetSettings,
  readFleetSettings,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  HOME_PULL_FRESH_MS,
  type HomePullResult,
  homeAmong,
  homePullMarkPath,
  pullFromHome,
  setPlanHome,
  syncWithHome,
} from "../src/plan-home.ts";
import { addItem, type Plan, planPath, setItem } from "../src/plan-store.ts";
import { folderSide } from "../src/private-share.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t97-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

describe("pullFromHome: when a read waits on the plan home", () => {
  const fleetHome = join(base, "fleet-home-pull");
  const project = join(base, "project");
  mkdirSync(join(project, ".fleet"), { recursive: true });
  beforeEach(() => setPlanHome("some-far-machine", { fleetHome }));
  afterEach(() => rmSync(homePullMarkPath(project), { force: true }));
  const calls: string[][] = [];
  const ok = async (argv: string[]) => {
    calls.push(argv);
    return { code: 0, timedOut: false };
  };

  test("a machine that is not the home merges with it, then a burst of reads waits once", async () => {
    calls.length = 0;
    let t = 1_000_000;
    const o = { fleetHome, env: {}, run: ok, now: () => t };
    const r = await pullFromHome(project, o);
    expect(r.state).toBe("pulled");
    expect(calls).toEqual([["plan", "sync", "--home", "--root", project]]);
    t += 2_000;
    expect((await pullFromHome(project, o)).line).toBe("pulled just now");
    expect(calls.length).toBe(1);
    // The watcher's timer pulls anyway, and so does a read after the fresh window.
    expect((await pullFromHome(project, { ...o, force: true })).state).toBe(
      "pulled",
    );
    t += HOME_PULL_FRESH_MS + 1;
    expect((await pullFromHome(project, o)).state).toBe("pulled");
    expect(calls.length).toBe(3);
  });

  test("an away home: the read goes on with this machine's copy and says so", async () => {
    const away = await pullFromHome(project, {
      fleetHome,
      env: {},
      timeoutMs: 3_000,
      run: async () => ({ code: null, timedOut: true }),
    });
    expect(away.state).toBe("timed-out");
    expect(away.line).toContain("some-far-machine did not answer within 3 s");
    expect(away.line).toContain("this machine's copy");
    rmSync(homePullMarkPath(project), { force: true });
    const failed = await pullFromHome(project, {
      fleetHome,
      env: {},
      run: async () => ({ code: 1, timedOut: false }),
    });
    expect(failed.state).toBe("failed");
  });

  test("nothing to pull: no home, on the home, tests, inside the sync, an uncommissioned folder", async () => {
    calls.length = 0;
    const o = { fleetHome, env: {}, run: ok };
    expect(
      (
        await pullFromHome(project, {
          ...o,
          env: { FLEETCTL_NO_SHARED_PLAN: "1" },
        })
      ).state,
    ).toBe("skipped");
    expect(
      (
        await pullFromHome(project, {
          ...o,
          env: { FLEETCTL_NO_HOME_PULL: "1" },
        })
      ).state,
    ).toBe("skipped");
    expect((await pullFromHome(join(base, "nowhere"), o)).line).toBe(
      "not a fleetctl project",
    );
    setPlanHome("windows", { fleetHome });
    const s = readFleetSettings(fleetHome) ?? defaultFleetSettings();
    writeFleetSettings(fleetHome, { ...s, sector: "windows" } as typeof s);
    expect((await pullFromHome(project, o)).line).toBe(
      "this machine is the plan home",
    );
    setPlanHome(undefined, { fleetHome });
    expect((await pullFromHome(project, o)).line).toBe("no plan home set");
    expect(calls).toEqual([]);
  });
});

describe("a task command on the Mac sees a Task the home made a moment ago", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.FLEETCTL_NO_SHARED_PLAN;
    delete process.env.FLEETCTL_NO_SHARED_PLAN;
    process.env.FLEETCTL_NO_HOME_SYNC = "1";
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.FLEETCTL_NO_SHARED_PLAN;
    else process.env.FLEETCTL_NO_SHARED_PLAN = saved;
    delete process.env.FLEETCTL_NO_HOME_SYNC;
  });
  const fleetHome = join(base, "fleet-home-e2e");
  const plan: Plan = {
    title: "FleetCommand",
    project: "FleetCommand",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P10",
        level: "epic",
        parent: null,
        title: "P",
        status: "doing",
        desc: "",
      },
      {
        id: "P10.SS1",
        level: "feature",
        parent: "P10",
        title: "S",
        status: "doing",
        desc: "",
      },
      {
        id: "P10.SS1.SH1",
        level: "sprint",
        parent: "P10.SS1",
        title: "Ship",
        status: "doing",
        desc: "",
      },
    ],
  };
  function checkout(name: string): string {
    const dir = join(base, `${name}${++n}`);
    mkdirSync(dir, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    commission(dir, { fleetHome });
    mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
    writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
    return dir;
  }

  test("without the pull it is 'no such item'; with it the Task is there", async () => {
    const pc = checkout("pc");
    const mac = checkout("mac");
    const opts = { machine: "mac", homeName: "prince-desktop" };
    // Each side shares its own plan first (a plan write writes .fleet-plan/plan.json).
    await setItem(pc, "P10", { desc: "x" });
    await setItem(mac, "P10.SS1", { desc: "y" });
    await syncWithHome(mac, folderSide(pc), opts); // they have met
    const made = await addItem(pc, {
      level: "task",
      parent: "P10.SS1.SH1",
      title: "the Task made on the PC",
    });
    const show = async (
      homePull: (root: string) => Promise<HomePullResult>,
    ): Promise<{ code: number; out: string[]; err: string[] }> => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runPlanCommand(
        "task",
        ["show", made.id, "--root", mac],
        {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          homePull,
        },
      );
      return { code, out, err };
    };
    const stale = await show(async () => ({ state: "skipped", line: "off" }));
    expect(stale.code).toBe(1);
    expect(stale.err.join("\n")).toContain("no such item");
    const pulled = await show(async (root) => {
      await syncWithHome(root, folderSide(pc), opts);
      return { state: "pulled", line: "merged" };
    });
    expect(pulled.code).toBe(0);
    expect(pulled.out.join("\n")).toContain("the Task made on the PC");
  });

  test("an away home: the command still answers from this machine's copy, with one line on stderr", async () => {
    const mac = checkout("mac");
    const r: string[] = [];
    const code = await runPlanCommand(
      "plan",
      ["show", "P10.SS1.SH1", "--root", mac],
      {
        out: () => {},
        err: (l) => r.push(l),
        homePull: async () => ({
          state: "timed-out",
          line: "the plan home prince-desktop did not answer within 8 s: using this machine's copy of the plan",
        }),
      },
    );
    expect(code).toBe(0);
    expect(r).toEqual([
      "fleetctl plan: the plan home prince-desktop did not answer within 8 s: using this machine's copy of the plan",
    ]);
  });
});

describe("fleetctl sync with several Sectors connected picks the plan home", () => {
  const connected = [
    { name: "rog", host: "rog-laptop" },
    { name: "prince-desktop", host: "PRINCE-DESKTOP" },
  ];
  test("by its Sector name or its host name", () => {
    expect(homeAmong(connected, "prince-desktop", false)?.name).toBe(
      "prince-desktop",
    );
    expect(homeAmong(connected, "Rog-Laptop.local", false)?.name).toBe("rog");
  });
  test("not on the home itself, with no home, or when the home is not connected", () => {
    expect(homeAmong(connected, "prince-desktop", true)).toBeUndefined();
    expect(homeAmong(connected, undefined, false)).toBeUndefined();
    expect(homeAmong(connected, "elsewhere", false)).toBeUndefined();
  });
});
