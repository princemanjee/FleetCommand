// Task P10.SS1.SH1.T174: a plan change made while a machine syncs with the plan home was lost. Found on the PC on
// 19 Dec 2026: `fleetctl plan add` printed "added P27.SS1.SH1.T3" and the next command said "no such item".
// `syncWithHome` read this machine's shared plan, waited on the home over the network, then wrote
// `.fleet-plan/plan.json` without the plan's lock, over any write made during the wait; the next read took the
// overwrite in as the other side deleting the item. These tests put a slow fake home in the middle of real plan
// writes: nothing made here is lost, and the plan's lock is never held while the home is being reached.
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
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { withLedgerLock } from "../src/ledger.ts";
import { syncWithHome } from "../src/plan-home.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import {
  addItem,
  type Plan,
  planPath,
  readPlan,
  setItem,
} from "../src/plan-store.ts";
import { folderSide, type OtherSide } from "../src/private-share.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-planrace-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const fleetHome = join(base, "fleet-home");
let n = 0;

function startPlan(): Plan {
  return {
    title: "Race",
    project: "race",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "P",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "S",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "Sh",
        status: "doing",
        desc: "",
      },
    ],
  } as Plan;
}

function checkout(name: string, p: Plan | undefined): string {
  const dir = join(base, `${name}${++n}`);
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  commission(dir, { fleetHome });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  if (p !== undefined)
    writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
  return dir;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A plan home that answers slowly. During every call it takes `here`'s plan lock itself, as a plan command would:
 * a sync that held the lock across a call to the home would make it wait until it timed out, and the call counts
 * as locked.
 */
function slowHome(
  dir: string,
  here: string,
  o: { delay?: () => number; beforeRead?: () => Promise<void> } = {},
): OtherSide & { lockedCalls: number } {
  const real = folderSide(dir);
  const lockFree = async () => {
    try {
      await withLedgerLock(planPath(here), { lockTimeoutMs: 2_000 }, () => {});
    } catch {
      side.lockedCalls++;
    }
  };
  const side = {
    lockedCalls: 0,
    read: async (rel: string) => {
      await lockFree();
      if (o.beforeRead) await o.beforeRead();
      await sleep(o.delay?.() ?? 0);
      return real.read(rel);
    },
    write: real.write,
    swap: async (rel: string, seen: string | undefined, text: string) => {
      await lockFree();
      await sleep(o.delay?.() ?? 0);
      return real.swap(rel, seen, text);
    },
    list: (rel: string) => real.list(rel),
  };
  return side;
}

const opts = {
  machine: "mac",
  homeName: "pc",
  now: "2026-12-19T09:00:00.000Z",
};
const ids = (p: Plan | undefined) => new Set((p?.items ?? []).map((i) => i.id));

describe("a plan change made during a plan-home sync is kept (P10.SS1.SH1.T174)", () => {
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

  /** A home and a machine that have met once, so the next sync is a three-way merge. */
  async function metPair(): Promise<{ pc: string; mac: string }> {
    const pc = checkout("pc", startPlan());
    const mac = checkout("mac", startPlan());
    await setItem(pc, "P1", { desc: "home" });
    await setItem(mac, "P1.SS1", { desc: "mac" });
    await syncWithHome(mac, folderSide(pc), opts);
    readPlan(pc);
    readPlan(mac);
    return { pc, mac };
  }

  test("a Task added while the home is being read is still in the plan after the sync", async () => {
    const { pc, mac } = await metPair();
    let added = "";
    const home = slowHome(pc, mac, {
      beforeRead: async () => {
        added = (
          await addItem(mac, {
            level: "task",
            title: "During the wait",
            parent: "P1.SS1.SH1",
          })
        ).id;
      },
    });
    await syncWithHome(mac, home, opts);
    expect(ids(readPlan(mac)).has(added)).toBe(true);
    // And the next sync takes it to the home.
    await syncWithHome(mac, folderSide(pc), opts);
    expect(ids(readPlan(pc)).has(added)).toBe(true);
    expect(home.lockedCalls).toBe(0);
  });

  test("a change made during the first meeting (the fold) is kept", async () => {
    const pc = checkout("pc", startPlan());
    const mac = checkout("mac", startPlan());
    await setItem(pc, "P1", { desc: "home" });
    await setItem(mac, "P1.SS1", { desc: "mac" });
    let added = "";
    const home = slowHome(pc, mac, {
      beforeRead: async () => {
        added = (
          await addItem(mac, {
            level: "task",
            title: "During the fold",
            parent: "P1.SS1.SH1",
          })
        ).id;
      },
    });
    await syncWithHome(mac, home, opts);
    const mine = readPlan(mac) as Plan;
    expect(mine.items.some((i) => i.title === "During the fold")).toBe(true);
    expect(ids(mine).has(added)).toBe(true);
  });

  test("a change made while sending to a home with no plan is kept", async () => {
    const pc = checkout("pc", undefined);
    const mac = checkout("mac", startPlan());
    await setItem(mac, "P1.SS1", { desc: "mac" });
    let added = "";
    const home = slowHome(pc, mac, {
      beforeRead: async () => {
        added = (
          await addItem(mac, {
            level: "task",
            title: "During the send",
            parent: "P1.SS1.SH1",
          })
        ).id;
      },
    });
    await syncWithHome(mac, home, opts);
    expect(ids(readPlan(mac)).has(added)).toBe(true);
  });

  test("50 adds interleaved with 50 home syncs against a slow home lose nothing, and no lock is held across a call", async () => {
    const { pc, mac } = await metPair();
    const home = slowHome(pc, mac, {
      delay: () => Math.floor(Math.random() * 8),
    });
    const made: string[] = [];
    const adds = (async () => {
      for (let i = 0; i < 50; i++) {
        made.push(
          (
            await addItem(mac, {
              level: "task",
              title: `Add ${i}`,
              parent: "P1.SS1.SH1",
            })
          ).id,
        );
        await sleep(Math.floor(Math.random() * 4));
      }
    })();
    const syncs = (async () => {
      for (let i = 0; i < 50; i++) await syncWithHome(mac, home, opts);
    })();
    await Promise.all([adds, syncs]);
    expect(new Set(made).size).toBe(50);
    const mine = ids(readPlan(mac));
    expect(made.filter((id) => !mine.has(id))).toEqual([]);
    // Once things are quiet, one more sync brings the home every Task too.
    await syncWithHome(mac, folderSide(pc), opts);
    const theirs = ids(readPlan(pc));
    expect(made.filter((id) => !theirs.has(id))).toEqual([]);
    expect(readFileSync(sharedPlanPath(pc), "utf8")).toBe(
      readFileSync(sharedPlanPath(mac), "utf8"),
    );
    expect(home.lockedCalls).toBe(0);
  });

  test("with the plan home unreachable, adds made during failing syncs are all kept", async () => {
    const { mac } = await metPair();
    const away: OtherSide = {
      read: async () => {
        await sleep(3);
        throw new Error("the plan home did not answer");
      },
      write: async () => {
        throw new Error("the plan home did not answer");
      },
      swap: async () => {
        throw new Error("the plan home did not answer");
      },
      list: async () => [],
    };
    const made: string[] = [];
    const adds = (async () => {
      for (let i = 0; i < 20; i++)
        made.push(
          (
            await addItem(mac, {
              level: "task",
              title: `Away ${i}`,
              parent: "P1.SS1.SH1",
            })
          ).id,
        );
    })();
    const syncs = (async () => {
      for (let i = 0; i < 20; i++)
        await syncWithHome(mac, away, opts).catch(() => {});
    })();
    await Promise.all([adds, syncs]);
    const mine = ids(readPlan(mac));
    expect(made.filter((id) => !mine.has(id))).toEqual([]);
  });
});
