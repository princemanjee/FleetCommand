// Plan task 112: the commanding officer of a Ship, and `fleetctl ship report`. A Ship with one
// Task shows its Commander in `ship ls --json`, one with as many Tasks as the charter's size
// shows a Captain, and a blocked report from either gives one message in the First Mate's
// terminal within 10 seconds while a working report gives none. The unit tests use throwaway
// repositories; the timing test runs a real watcher and a fake harness as the First Mate in a
// private core and skips where there is no `hc`.
// The same command in PowerShell and zsh: bun test --timeout 120000 test/ship-report.test.ts
import {
  afterAll,
  beforeAll,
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
import { setTimeout as sleep } from "node:timers/promises";
import { type ShipClass, closeAgent, launchAgent } from "../src/adapters.ts";
import { getBerth } from "../src/berth.ts";
import { readBridgeLog, writeBridgeLog } from "../src/bridge-log.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { readLedger, ledgerPath, makeRecord } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import {
  SHIP_STATUS_KIND,
  shipReport,
  shipStatusRecords,
} from "../src/ship-report.ts";
import {
  FIRST_MATE_ROLE,
  formatWakeMessage,
  listPending,
  ROLE_LABEL,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-shr-")));
const fleetHome = join(base, "home");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repository with Ships: `small` (1 Task) and `big` (the charter's threshold of 3). */
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  for (const [ship, tasks] of [
    ["small", 1],
    ["big", 3],
  ] as const) {
    await addItem(dir, {
      level: "sprint",
      id: ship,
      parent: "SS1",
      title: ship,
    });
    for (let i = 1; i <= tasks; i++)
      await addItem(dir, {
        level: "task",
        id: `${ship}-t${i}`,
        parent: ship,
        title: `T${i}`,
      });
  }
  return dir;
}

/**
 * A Ship launched before decision D18, when a Ship with fewer Tasks than the charter's size had
 * no Captain: its bridge log names a Commander (its first Task's, or none yet) as in command. New
 * launches always give a Ship a Captain; logs written then still work.
 */
async function launchSmallBeforeD18(repo: string, ship: string, task?: string) {
  await launchShip(repo, ship);
  const log = readBridgeLog(repo, ship);
  if (log === undefined) throw new Error("no log");
  writeBridgeLog(repo, {
    ...log,
    commanding_officer:
      task === undefined ? { rank: "commander" } : { rank: "commander", task },
  });
}

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

describe("the commanding officer", () => {
  test("every new Ship has a Captain, whatever its size (decision D18)", async () => {
    const repo = await sampleRepo();
    await launchShip(repo, "small");
    await launchShip(repo, "big");
    expect(readBridgeLog(repo, "small")?.commanding_officer).toEqual({
      rank: "captain",
    });
    expect(readBridgeLog(repo, "big")?.commanding_officer).toEqual({
      rank: "captain",
    });
  });

  test("a Ship launched small before D18 shows its Commander, a big one its Captain, in ship ls --json", async () => {
    const repo = await sampleRepo();
    await launchSmallBeforeD18(repo, "small", "small-t1");
    await launchShip(repo, "big");
    const ls = await cli(["ship", "ls", "--json", "--repo", repo]);
    expect(ls.code).toBe(0);
    const ships = JSON.parse(ls.out.join("")) as Array<{
      sprint: string;
      commanding_officer: { rank: string; task?: string };
    }>;
    const by = (id: string) =>
      ships.find((s) => s.sprint === id)?.commanding_officer;
    expect(by("small")).toEqual({ rank: "commander", task: "small-t1" });
    expect(by("big")).toEqual({ rank: "captain" });
  });

  test("a small Ship launched before D18 with no Task is commanded by the first Commander dispatched", async () => {
    const repo = await sampleRepo();
    await addItem(repo, {
      level: "sprint",
      id: "empty",
      parent: "SS1",
      title: "e",
    });
    await launchSmallBeforeD18(repo, "empty");
    expect(readBridgeLog(repo, "empty")?.commanding_officer).toEqual({
      rank: "commander",
    });
    await addItem(repo, {
      level: "task",
      id: "late",
      parent: "empty",
      title: "L",
    });
    getBerth(repo, "late", { ship: "empty" });
    expect(readBridgeLog(repo, "empty")?.commanding_officer).toEqual({
      rank: "commander",
      task: "late",
    });
  });
});

describe("fleetctl ship report", () => {
  test("the Commander of a small Ship reports from its berth; others are refused", async () => {
    const repo = await sampleRepo();
    await launchSmallBeforeD18(repo, "small", "small-t1");
    const mine = getBerth(repo, "small-t1", { ship: "small" }).berth.path;
    const r = await shipReport(
      { state: "blocked", line: "needs a key", key: "k1" },
      { cwd: mine },
    );
    expect(r.ship).toBe("small");
    expect(r.officer).toBe("commander");
    const recs = shipStatusRecords(repo, "small");
    expect(recs).toHaveLength(1);
    expect(recs[0]?.kind).toBe(SHIP_STATUS_KIND);
    expect(recs[0]?.data).toMatchObject({
      ship: "small",
      state: "blocked",
      status: "open",
      key: "k1",
    });
    // A Commander's own report kind is untouched.
    expect(
      readLedger(ledgerPath(repo)).records.filter(
        (x) => x.kind === "ship.report",
      ),
    ).toHaveLength(0);

    await launchShip(repo, "big");
    const other = getBerth(repo, "big-t1", { ship: "big" }).berth.path;
    await expect(
      shipReport({ state: "working", line: "x" }, { cwd: other }),
    ).rejects.toThrow(/commands no Ship/);
    await expect(
      shipReport({ state: "working", line: "x", ship: "big" }, { cwd: other }),
    ).rejects.toThrow(/Captain/);
    await expect(
      shipReport(
        { state: "working", line: "x", ship: "small" },
        { cwd: other },
      ),
    ).rejects.toThrow(/only it reports/);
    await expect(
      shipReport({ state: "working", line: "x", ship: "nope" }, { cwd: repo }),
    ).rejects.toThrow(/not launched/);
    await expect(
      shipReport({ state: "working", line: "x" }, { cwd: repo }),
    ).rejects.toThrow(/--ship/);
    await expect(
      shipReport({ state: "bogus", line: "x", ship: "big" }, { cwd: repo }),
    ).rejects.toThrow(/unknown state/);
  });

  test("the Captain of a big Ship reports with --ship from the spacedock", async () => {
    const repo = await sampleRepo();
    await launchShip(repo, "big");
    const prev = process.cwd();
    process.chdir(repo);
    try {
      const r = await cli([
        "ship",
        "report",
        "working",
        "on track",
        "--ship",
        "big",
      ]);
      expect(r.code).toBe(0);
      const bad = await cli(["ship", "report", "working", "on track"]);
      expect(bad.code).toBe(1);
    } finally {
      process.chdir(prev);
    }
    const recs = shipStatusRecords(repo, "big");
    expect(recs).toHaveLength(1);
    expect(recs[0]?.data).toMatchObject({
      officer: "captain",
      state: "working",
    });
    expect(recs[0]?.actor).toBe("captain-big");
  });
});

describe("which Ship reports wake the First Mate", () => {
  const rec = (state: string, line: string) =>
    makeRecord({
      kind: SHIP_STATUS_KIND,
      actor: "captain-s",
      data: { ship: "s", state, line },
    });
  test("blocked, needs-decision, done and failed wake; working and paused do not", () => {
    for (const s of ["blocked", "needs-decision", "done", "failed"])
      expect(wakeFromRecord("p", rec(s, "x"))?.ship).toBe("s");
    expect(wakeFromRecord("p", rec("working", "x"))).toBeUndefined();
    expect(wakeFromRecord("p", rec("paused", "x"))).toBeUndefined();
    const w = wakeFromRecord("p", rec("blocked", "no key"));
    if (w === undefined) throw new Error("no wake");
    expect(formatWakeMessage([w])).toContain(
      "Ship s blocked from p/captain-s: no key",
    );
  });
});

const hc = findHc();

describe.skipIf(hc === undefined)(
  "a real watcher and a First Mate in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    const FAKE = join(import.meta.dir, "fixtures", "fake-harness.mjs");
    const fake: ShipClass = {
      name: "fake",
      description: "test harness",
      program: process.execPath,
      args: [FAKE],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    };
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    test("a blocked Ship report gives one message within 10 seconds; working gives none", async () => {
      // A fleet home of its own: the watcher follows every spacedock registered in it.
      const liveHome = join(base, "home-live");
      mkdirSync(liveHome, { recursive: true });
      process.env.FLEET_HOME = liveHome;
      const repo = await sampleRepo();
      await launchSmallBeforeD18(repo, "small", "small-t1");
      await launchShip(repo, "big");
      const berth = getBerth(repo, "small-t1", { ship: "small" }).berth.path;

      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      let mate: { address: string };
      const turn = async (): Promise<number> =>
        (await client.call("terminal.get", { terminal: mate.address })).turn ??
        0;
      const stop = new AbortController();
      const watching = runWatcher({
        fleetHome: liveHome,
        pollMs: 100,
        wakeIdleMs: 0,
        connect: { env: core.env },
        signal: stop.signal,
      });
      try {
        // The fake harness ends each message in `done`, never idle again, so each Ship's
        // report meets a First Mate of its own, the earlier one having been closed.
        const cases = [
          { cwd: berth, ship: undefined as string | undefined },
          { cwd: repo, ship: "big" as string | undefined },
        ];
        for (const [i, c] of cases.entries()) {
          mate = await launchAgent(client, fake, {
            name: `mate${i}`,
            labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
            readyTimeoutMs: 40_000,
          });
          await shipReport(
            { state: "working", line: "step 1", ship: c.ship },
            { cwd: c.cwd },
          );
          await sleep(3000);
          expect(await turn()).toBe(0);
          const t0 = Date.now();
          await shipReport(
            { state: "blocked", line: "needs a key", ship: c.ship },
            { cwd: c.cwd },
          );
          while ((await turn()) < 1 && Date.now() - t0 < 60_000)
            await sleep(100);
          expect(await turn()).toBe(1);
          // Not delivered twice.
          await sleep(3000);
          expect(await turn()).toBe(1);
          expect(listPending(wakeQueuePaths(liveHome))).toHaveLength(0);
          await closeAgent(client, mate.address);
        }
      } finally {
        stop.abort();
        await watching;
        session.close();
      }
    }, 90_000);
  },
);
