// Task P30.SS1.SH1.T76, second part: machines are upgraded one after another, so for a while an older FleetCommand
// writes the same plan with no check and no record of what it takes away. Here the build before this task (BEFORE,
// taken from git and loaded beside this one) runs one of the machines, both ways round. What a person did on the old
// machine must stand and be listed; what the old machine only wrote over must come back and be listed.
//
// Then the saves that are stopped or refused half way, and the guards of the first part, each with the case that fails
// without it.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TAR } from "../dev/p30-t76-random-plans.ts";
import { homeBasePath, setPlanHome, syncWithHome } from "../src/plan-home.ts";
import { runHomeSync } from "../src/plan-home-cli.ts";
import {
  mergePlans,
  recordGone,
  type SharedPlan,
  stable,
} from "../src/plan-merge.ts";
import { OLD_PLAN_REL, oldPlanPath } from "../src/plan-old.ts";
import {
  covers,
  isSealed,
  joinSeals,
  meet,
  versionOf,
} from "../src/plan-seal.ts";
import {
  parseShared,
  SHARED_PLAN_REL,
  sharedConflicts,
  sharedPlanPath,
  stripConflicts,
} from "../src/plan-share.ts";
import {
  acceptItem,
  addItem,
  moveItem,
  type Plan,
  type PlanItem,
  planConflicts,
  planPath,
  readPlan,
  rejectItem,
  removeItem,
  setItem,
  syncPlan,
  updatePlan,
} from "../src/plan-store.ts";
import { readUnreadable } from "../src/plan-unreadable.ts";
import {
  folderSide,
  type OtherSide,
  SwapUnavailable,
  shareWithOther,
} from "../src/private-share.ts";
import { renameOver } from "../src/rename-over.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t76m-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const SHIP = "P1.SS1.SH1";
const T = (n: number) => `${SHIP}.T${n}`;
const NOW = "2026-12-25T19:00:00.000Z";
/** main before this task. */
const BEFORE = "734b7aa4";
const ROOT = resolve(import.meta.dir, "..");
const hasBefore =
  spawnSync("git", ["cat-file", "-e", `${BEFORE}^{commit}`], { cwd: ROOT })
    .status === 0;
if (!hasBefore)
  console.log(
    `${BEFORE} is not in this clone: the mixed-build tests are skipped`,
  );

interface OldBuild {
  store: typeof import("../src/plan-store.ts");
  home: typeof import("../src/plan-home.ts");
}
let old: OldBuild;
beforeAll(async () => {
  if (!hasBefore) return;
  const dir = join(base, "before");
  mkdirSync(dir);
  const tar = join(base, "before.tar");
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  };
  run("git", ["archive", "-o", tar, BEFORE]);
  run(TAR, ["-xf", tar, "-C", dir]);
  symlinkSync(
    join(ROOT, "node_modules"),
    join(dir, "node_modules"),
    "junction",
  );
  old = {
    store: await import(join(dir, "src", "plan-store.ts")),
    home: await import(join(dir, "src", "plan-home.ts")),
  };
});

const accepted = { words: "good", at: "2026-12-25T18:50:58.000Z" };
function task(n: number, over: Partial<PlanItem> = {}): PlanItem {
  return {
    id: T(n),
    level: "task",
    parent: SHIP,
    title: `Task ${n}`,
    status: "review",
    desc: `first text ${n}`,
    ref: n,
    after: [],
    priority: "normal",
    created: `2026-12-25T10:00:00.00${n}Z`,
    ...over,
  } as PlanItem;
}
function planOf(tasks: PlanItem[]): Plan {
  const lvl = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  return {
    title: "t",
    project: "t76",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl(SHIP, "sprint", "P1.SS1"),
      ...tasks,
    ],
  } as Plan;
}

let n = 0;
function checkout(name: string, p: Plan): string {
  const dir = join(base, `${name}${++n}`);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
  return dir;
}
const at = (p: Plan | undefined, id: string) =>
  p?.items.find((i) => i.id === id);
const titles = (p: Plan | undefined) =>
  (p?.items ?? []).filter((i) => i.level === "task").map((i) => i.title);
const homeText = (dir: string) => readFileSync(sharedPlanPath(dir), "utf8");
/** The file the older build reads and writes. */
const oldText = (dir: string) => readFileSync(oldPlanPath(dir), "utf8");
const opts = (machine: string) => ({ machine, homeName: "pc" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lines = (dir: string) => planConflicts(dir).map((c) => c.line);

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

const newSync = (dir: string, pc: string, name: string) =>
  syncWithHome(dir, folderSide(pc), opts(name));
/** The old build's sync: it writes the home's file whole, whatever is there. */
const oldSync = (dir: string, side: OtherSide, name: string) =>
  old.home.syncWithHome(dir, side as never, opts(name));

/** The home and the ROG on this build, the Mac on the one before; all have met. */
async function mixed(p: Plan) {
  const pc = checkout("pc", p);
  const mac = checkout("mac", p);
  const rog = checkout("rog", p);
  await setItem(pc, "P1", { desc: "shared" });
  await old.store.syncPlan(mac);
  await oldSync(mac, folderSide(pc), "mac");
  old.store.readPlan(mac);
  await syncPlan(rog);
  await newSync(rog, pc, "rog");
  await oldSync(mac, folderSide(pc), "mac");
  old.store.readPlan(mac);
  readPlan(pc);
  return { pc, mac, rog };
}

/** The home, with `between` run once after the first read of the plan. */
function during(dir: string, between: () => Promise<unknown>): OtherSide {
  const real = folderSide(dir);
  let ran = false;
  return {
    ...real,
    read: async (rel) => {
      const text = await real.read(rel);
      if (!ran && (rel === SHARED_PLAN_REL || rel === OLD_PLAN_REL)) {
        ran = true;
        await between();
      }
      return text;
    },
  };
}

describe.skipIf(!hasBefore)(
  "the home on this build, the Mac on the one before",
  () => {
    const start = () =>
      planOf([
        task(1, { accepted }),
        task(2, { status: "doing" }),
        task(3),
        task(4, { status: "done", completed: NOW, accepted }),
        task(5),
      ]);

    test("a block, a rejection, a removal and a reopen made on the Mac stand on every copy, and are listed", async () => {
      const { pc, mac, rog } = await mixed(start());
      await old.store.rejectItem(mac, T(1));
      await old.store.moveItem(mac, T(2), "block", { reason: "waits" });
      await old.store.removeItem(mac, T(3));
      await old.store.setItem(mac, T(4), { status: "doing" });
      await oldSync(mac, folderSide(pc), "mac");
      readPlan(pc);
      // Twice round, so a copy that would undo them has its chance.
      for (let i = 0; i < 2; i++) {
        await newSync(rog, pc, "rog");
        readPlan(rog);
        readPlan(pc);
        await oldSync(mac, folderSide(pc), "mac");
        old.store.readPlan(mac);
      }
      for (const p of [readPlan(pc), readPlan(rog), old.store.readPlan(mac)]) {
        expect(at(p, T(1))?.accepted).toBeUndefined();
        expect(at(p, T(2))).toMatchObject({
          status: "blocked",
          blocked_reason: "waits",
        });
        expect(at(p, T(3))).toBeUndefined();
        expect(at(p, T(4))?.status).toBe("doing");
        expect(titles(p)).toEqual(["Task 1", "Task 2", "Task 4", "Task 5"]);
      }
      const said = lines(pc);
      for (const id of [T(1), T(2), T(3), T(4)])
        expect(said.some((l) => l.startsWith(`${id} `))).toBe(true);
      expect(said.every((l) => l.includes("older FleetCommand"))).toBe(true);
    });

    test("the same when a third machine writes to the home before the home reads it", async () => {
      const { pc, mac, rog } = await mixed(start());
      await old.store.rejectItem(mac, T(1));
      await old.store.removeItem(mac, T(3));
      await setItem(rog, T(2), { desc: "the ROG's text" });
      await oldSync(mac, folderSide(pc), "mac");
      // The home's `plan swap` takes the Mac's in first, says the copy changed, and the ROG merges again.
      await newSync(rog, pc, "rog");
      for (const p of [readPlan(rog), readPlan(pc)]) {
        expect(at(p, T(1))?.accepted).toBeUndefined();
        expect(at(p, T(2))?.desc).toBe("the ROG's text");
        expect(at(p, T(3))).toBeUndefined();
      }
    });

    test("an old copy written over the home's newest copy: the shared plan never loses a thing, what the Mac did stands", async () => {
      const { pc, mac, rog } = await mixed(start());
      await old.store.removeItem(mac, T(3));
      await old.store.setItem(mac, T(5), { desc: "the Mac's text" });
      // The Mac read the home, and then the home changed; the Mac writes its merge over it.
      const side = during(pc, async () => {
        await setItem(pc, T(1), { desc: "new text", priority: "urgent" });
        await setItem(pc, T(2), { title: "New title" });
        await acceptItem(pc, T(5), "good too");
        await addItem(pc, { level: "task", title: "Added", parent: SHIP });
      });
      await oldSync(mac, side, "mac");
      expect(at(parseShared(oldText(pc)), T(1))?.desc).toBe("first text 1");
      expect(at(parseShared(homeText(pc)), T(1))?.desc).toBe("new text");
      readPlan(pc);
      await newSync(rog, pc, "rog");
      await oldSync(mac, folderSide(pc), "mac");
      for (const p of [readPlan(pc), readPlan(rog), old.store.readPlan(mac)]) {
        expect(at(p, T(1))).toMatchObject({
          desc: "new text",
          priority: "urgent",
        });
        expect(at(p, T(2))?.title).toBe("New title");
        expect(at(p, T(5))?.accepted?.words).toBe("good too");
        expect(at(p, T(5))?.desc).toBe("the Mac's text");
        expect(titles(p)).toContain("Added");
        expect(at(p, T(3))).toBeUndefined();
      }
      // Nothing was gone, so nothing is said to be back; the removal is listed.
      const said = lines(pc);
      expect(said.length).toBeGreaterThan(0);
      expect(said.filter((l) => !l.startsWith(`${T(3)} "Task 3"`))).toEqual([]);
    });

    test("a copy the home was sent and had not read is not written over by the old machine", async () => {
      const { pc, mac, rog } = await mixed(start());
      await setItem(rog, T(1), { desc: "the ROG's text" });
      await old.store.setItem(mac, T(5), { desc: "the Mac's text" });
      await oldSync(
        mac,
        during(pc, () => newSync(rog, pc, "rog")),
        "mac",
      );
      expect(at(parseShared(oldText(pc)), T(1))?.desc).toBe("first text 1");
      // The ROG is away: only the home can know.
      const p = readPlan(pc);
      expect(at(p, T(1))?.desc).toBe("the ROG's text");
      expect(at(p, T(5))?.desc).toBe("the Mac's text");
    });

    test("a removal on the old machine from a copy another machine never saw reaches that machine", async () => {
      const { pc, mac, rog } = await mixed(start());
      await setItem(pc, T(1), { desc: "home text" });
      await oldSync(mac, folderSide(pc), "mac"); // the Mac has it, the ROG never saw this copy
      await old.store.removeItem(mac, T(3));
      let newest = "";
      const side = during(pc, async () => {
        await setItem(rog, T(2), { desc: "the ROG's text" });
        await newSync(rog, pc, "rog");
        newest = homeText(pc);
      });
      await oldSync(mac, side, "mac");
      expect(homeText(pc)).toBe(newest);
      readPlan(pc);
      await newSync(rog, pc, "rog");
      const p = readPlan(rog);
      expect(at(p, T(2))?.desc).toBe("the ROG's text");
      expect(at(p, T(1))?.desc).toBe("home text");
      expect(at(p, T(3))).toBeUndefined();
    });

    test("a Task removed on the old machine, its id given to a new one there, stays removed", async () => {
      const { pc, mac, rog } = await mixed(start());
      await old.store.removeItem(mac, T(5));
      const add = { level: "task" as const, parent: SHIP, title: "mac new" };
      expect((await old.store.addItem(mac, add)).id).toBe(T(5));
      await oldSync(mac, folderSide(pc), "mac");
      const p = readPlan(pc);
      await newSync(rog, pc, "rog");
      for (const q of [p, readPlan(rog)]) {
        expect(titles(q)).toContain("mac new");
        expect(titles(q)).not.toContain("Task 5");
      }
    });

    test("all three at work at once: every Task and every text is on every copy", async () => {
      const { pc, mac, rog } = await mixed(start());
      const slow = (): OtherSide => {
        const real = folderSide(pc);
        return {
          ...real,
          read: async (rel) => {
            const t = await real.read(rel);
            await sleep(Math.random() * 5);
            return t;
          },
        };
      };
      const add = { level: "task" as const, parent: SHIP };
      const work = async (
        name: string,
        dir: string,
        store: OldBuild["store"],
        own: number,
        sync?: () => Promise<unknown>,
      ) => {
        for (let i = 0; i < 12; i++) {
          const s = sync?.();
          // The older build writes over a save made on its own machine during its own sync: that never gets here.
          if (store === old.store) await s;
          await sleep(Math.random() * 5);
          await store.addItem(dir, { ...add, title: `${name} ${i}` });
          await store.setItem(dir, T(own), { desc: `${name} text ${i}` });
          await s;
        }
      };
      const now = { addItem, setItem } as OldBuild["store"];
      await Promise.all([
        work("pc", pc, now, 1),
        work("rog", rog, now, 2, () => syncWithHome(rog, slow(), opts("rog"))),
        work("mac", mac, old.store, 3, () => oldSync(mac, slow(), "mac")),
      ]);
      for (let i = 0; i < 2; i++) {
        readPlan(pc);
        await newSync(rog, pc, "rog");
        readPlan(pc);
        await oldSync(mac, folderSide(pc), "mac");
      }
      const want = [1, 2, 3, 4, 5].map((i) => `Task ${i}`);
      for (let i = 0; i < 12; i++) want.push(`pc ${i}`, `rog ${i}`, `mac ${i}`);
      for (const p of [readPlan(pc), readPlan(rog)]) {
        expect(titles(p).sort()).toEqual([...want].sort());
        expect(at(p, T(1))?.desc).toBe("pc text 11");
        expect(at(p, T(2))?.desc).toBe("rog text 11");
        expect(at(p, T(3))?.desc).toBe("mac text 11");
        expect(at(p, T(1))?.accepted).toEqual(accepted);
      }
      // The old Mac is not shown a Task whose id meant another one there; the rest it has.
      const shown = titles(old.store.readPlan(mac));
      for (const t of shown) expect(want).toContain(t);
      for (let i = 1; i <= 5; i++) expect(shown).toContain(`Task ${i}`);
    });
  },
);

describe.skipIf(!hasBefore)(
  "the home on the build before, the Mac on this one",
  () => {
    test("nothing is written there, both machines' changes stay, and the upgrade brings them together", async () => {
      const p = planOf([task(1, { accepted }), task(2), task(3)]);
      const pc = checkout("pc", p);
      const mac = checkout("mac", p);
      await old.store.setItem(pc, "P1", { desc: "shared" });
      // Both on the old build: they have met. Then the Mac is upgraded.
      await old.store.syncPlan(mac);
      await oldSync(mac, folderSide(pc), "mac");
      old.store.readPlan(mac);
      old.store.readPlan(pc);
      readPlan(mac);

      await old.store.rejectItem(pc, T(1));
      await old.store.removeItem(pc, T(3));
      await acceptItem(mac, T(2), "good");
      await addItem(mac, { level: "task", title: "On the Mac", parent: SHIP });
      const there = oldText(pc);
      const here = homeText(mac);
      const r = await syncWithHome(
        mac,
        {
          ...folderSide(pc),
          swap: async () => {
            throw new SwapUnavailable("the home's FleetCommand is older");
          },
        },
        opts("mac"),
      );
      expect(r.plan).toBe("busy");
      expect(oldText(pc)).toBe(there);
      expect(existsSync(sharedPlanPath(pc))).toBe(false);
      expect(homeText(mac)).toBe(here);

      // The home is upgraded.
      readPlan(pc);
      await newSync(mac, pc, "mac");
      for (const q of [readPlan(pc), readPlan(mac)]) {
        expect(at(q, T(1))?.accepted).toBeUndefined();
        expect(at(q, T(2))?.accepted?.words).toBe("good");
        expect(titles(q)).toEqual(["Task 1", "Task 2", "On the Mac"]);
      }
    });
  },
);

/** Two machines on this build that have met. */
async function pair(p: Plan) {
  const pc = checkout("pc", p);
  const mac = checkout("mac", p);
  await setItem(pc, "P1", { desc: "shared" });
  await syncPlan(mac);
  await newSync(mac, pc, "mac");
  readPlan(mac);
  readPlan(pc);
  return { pc, mac };
}

describe("a removal that was recorded wins", () => {
  test("also over a machine that lost the text both last agreed on, whichever side removed it", async () => {
    const { pc, mac } = await pair(planOf([task(1), task(2), task(3)]));
    await removeItem(pc, T(2));
    await removeItem(mac, T(3));
    rmSync(homeBasePath(mac));
    await newSync(mac, pc, "mac");
    for (const p of [readPlan(pc), readPlan(mac)])
      expect(titles(p)).toEqual(["Task 1"]);
  });

  test("and in a merge with no base", () => {
    const all = planOf([task(1), task(2)]);
    const less = planOf([task(1)]) as SharedPlan;
    less.conflicts = recordGone(all, less, [], { machine: "pc", now: NOW });
    const o = { machine: "mac", now: NOW };
    expect(titles(mergePlans(undefined, less, all, o).plan)).toEqual([
      "Task 1",
    ]);
    expect(titles(mergePlans(undefined, all, less, o).plan)).toEqual([
      "Task 1",
    ]);
  });

  test("a Task added and removed since two machines met does not come back", () => {
    const b = planOf([task(1)]);
    const less = planOf([task(1)]) as SharedPlan;
    less.conflicts = recordGone(planOf([task(1), task(2)]), less, [], {
      machine: "pc",
      now: NOW,
    });
    // A third machine passed the Task on before it was removed.
    const r = mergePlans(b, less, planOf([task(1), task(2)]), {
      machine: "mac",
      now: NOW,
    });
    expect(titles(r.plan)).toEqual(["Task 1"]);
  });
});

describe("a home that cannot be reached or written is said and recorded", () => {
  const fails = async (side: OtherSide, mac: string) => {
    const fleetHome = join(base, `fleet-home${++n}`);
    mkdirSync(fleetHome, { recursive: true });
    setPlanHome("pc", { fleetHome });
    const out: string[] = [];
    const code = await runHomeSync(
      mac,
      { json: false },
      {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        fleetHome,
        homeSide: async () => side,
      },
    );
    return { code, out };
  };

  test("a write that is refused, and a read that fails", async () => {
    const { pc, mac } = await pair(planOf([task(1)]));
    await setItem(mac, T(1), { desc: "waits here" });
    const real = folderSide(pc);
    for (const side of [
      {
        ...real,
        swap: async () => {
          throw new Error("EACCES: permission denied");
        },
      },
      { ...real, read: async () => undefined, failed: () => "EACCES: no link" },
    ] as OtherSide[]) {
      const r = await fails(side, mac);
      expect(r.code).toBe(1);
      expect(r.out).toHaveLength(1);
      expect(r.out[0]).toContain("not synced with the plan home pc");
      expect(r.out[0]).toContain("EACCES");
      expect(readUnreadable(mac)).toMatchObject([
        { where: "home-away", told: true },
      ]);
    }
    expect(at(readPlan(mac), T(1))?.desc).toBe("waits here");
    await newSync(mac, pc, "mac");
    expect(readUnreadable(mac)).toEqual([]);
    expect(at(readPlan(pc), T(1))?.desc).toBe("waits here");
  });
});

describe("a save that is stopped or refused half way", () => {
  test("a rename another program holds up is tried again for a short time", () => {
    let tries = 0;
    const held = () => {
      if (++tries < 4)
        throw Object.assign(new Error("held"), { code: "EPERM" });
    };
    renameOver("a", "b", held);
    expect(tries).toBe(4);
    const always = () => {
      throw Object.assign(new Error("held"), { code: "EPERM" });
    };
    expect(() => renameOver("a", "b", always, 30)).toThrow("held");
  });

  // Windows refuses the rename while a reader holds the file; a folder that takes no write stands in for it here.
  const posix = process.platform !== "win32" && process.getuid?.() !== 0;

  test.skipIf(!posix)(
    "a change that was saved is not reported as failed; the next read shares it, with what it took away",
    async () => {
      const { pc, mac } = await pair(planOf([task(1, { accepted }), task(2)]));
      const dir = join(mac, ".fleet-plan", "v2");
      chmodSync(dir, 0o555);
      try {
        await rejectItem(mac, T(1));
        expect(readUnreadable(mac)).toMatchObject([{ where: "share-late" }]);
        // A second one while it still cannot be shared.
        await removeItem(mac, T(2));
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(titles(parseShared(homeText(mac)))).toEqual(["Task 1", "Task 2"]);
      // The sync takes it along.
      await newSync(mac, pc, "mac");
      expect(readUnreadable(mac)).toEqual([]);
      for (const p of [readPlan(pc), readPlan(mac)]) {
        expect(titles(p)).toEqual(["Task 1"]);
        expect(at(p, T(1))?.accepted).toBeUndefined();
      }
    },
  );

  test.skipIf(!posix)(
    "two reads stopped in a row do not make one Task two",
    async () => {
      const { pc, mac } = await pair(planOf([task(1)]));
      const add = { level: "task" as const, parent: SHIP };
      const mine = await addItem(mac, { ...add, title: "Mine" });
      expect(mine.id).toBe(T(2));
      const theirs = async (title: string) => {
        await addItem(pc, { ...add, title });
        writeFileSync(sharedPlanPath(mac), homeText(pc));
      };
      const dir = join(mac, ".fleet-plan", "v2");
      for (const title of ["Theirs", "Theirs too"]) {
        await theirs(title);
        chmodSync(dir, 0o555);
        try {
          expect(titles(readPlan(mac))).toContain("Mine");
        } finally {
          chmodSync(dir, 0o755);
        }
      }
      readPlan(mac);
      await newSync(mac, pc, "mac");
      for (const p of [readPlan(pc), readPlan(mac)])
        expect(titles(p).sort()).toEqual([
          "Mine",
          "Task 1",
          "Theirs",
          "Theirs too",
        ]);
    },
  );
});

describe("the guards of the first part", () => {
  test("a save here during a sync is not written over by it (the `still` check)", async () => {
    const { pc, mac } = await pair(planOf([task(1), task(2)]));
    await setItem(pc, T(1), { desc: "from the home" });
    // Only the local plan changes: as a save does before its shared copy is written.
    const side = during(pc, async () => {
      const p = JSON.parse(readFileSync(planPath(mac), "utf8")) as Plan;
      (at(p, T(2)) as PlanItem).desc = "saved here";
      writeFileSync(planPath(mac), `${JSON.stringify(p, null, 1)}\n`);
    });
    let writes = 0;
    await syncWithHome(
      mac,
      {
        ...side,
        read: async (rel) => {
          if (rel === SHARED_PLAN_REL) writes++;
          return side.read(rel);
        },
      },
      opts("mac"),
    );
    // It started again.
    expect(writes).toBe(2);
    expect(at(readPlan(mac), T(2))?.desc).toBe("saved here");
    expect(at(readPlan(mac), T(1))?.desc).toBe("from the home");
  });

  test("fleetctl sync does not write over what the other machine saved meanwhile", async () => {
    const { pc, mac } = await pair(planOf([task(1)]));
    await addItem(mac, { level: "task", title: "Mac's", parent: SHIP });
    await shareWithOther(
      mac,
      during(pc, () =>
        addItem(pc, { level: "task", title: "PC's", parent: SHIP }),
      ),
      { machine: "mac", otherName: "pc" },
    );
    expect(titles(parseShared(homeText(pc))).sort()).toEqual([
      "Mac's",
      "PC's",
      "Task 1",
    ]);
  });

  test("a shared copy that lost a Task with no record is merged, not taken (dropsAnything)", async () => {
    const { pc } = await pair(planOf([task(1), task(2)]));
    const p = parseShared(homeText(pc)) as SharedPlan;
    p.items = p.items.filter((i) => i.id !== T(2));
    const { sealedText } = await import("../src/plan-share.ts");
    writeFileSync(
      sharedPlanPath(pc),
      sealedText(pc, stripConflicts(p), p.conflicts),
    );
    expect(titles(readPlan(pc))).toEqual(["Task 1", "Task 2"]);
    expect(lines(pc)).toContainEqual(expect.stringContaining("Task 2"));
  });

  test("a save keeps its own list beside what landed under it (shareStored)", async () => {
    const { pc, mac } = await pair(planOf([task(1), task(2)]));
    await setItem(mac, T(1), { desc: "the Mac's" });
    await updatePlan(pc, {}, (cur) => {
      writeFileSync(sharedPlanPath(pc), homeText(mac));
      const p = structuredClone(cur) as Plan;
      p.items = p.items.filter((i) => i.id !== T(2));
      return { plan: p, result: undefined };
    });
    // The save itself merged the two: no later read is needed for it.
    const local = JSON.parse(readFileSync(planPath(pc), "utf8")) as Plan;
    for (const p of [local, parseShared(homeText(pc)), readPlan(pc)]) {
      expect(at(p, T(1))?.desc).toBe("the Mac's");
      expect(at(p, T(2))).toBeUndefined();
    }
  });

  test("a save that lands while a read takes in a copy is not written over (the re-read under the lock)", async () => {
    const { pc, mac } = await pair(planOf([task(1), task(2)]));
    await setItem(mac, T(1), { desc: "the Mac's" });
    writeFileSync(sharedPlanPath(pc), homeText(mac));
    // The read asks whether sharing is on right after its first look at the local plan: the save lands there.
    const env = process.env;
    let landed = false;
    process.env = new Proxy(env, {
      get(target, name) {
        if (name === "FLEETCTL_NO_SHARED_PLAN" && !landed) {
          landed = true;
          const p = JSON.parse(readFileSync(planPath(pc), "utf8")) as Plan;
          (at(p, T(2)) as PlanItem).desc = "saved here";
          writeFileSync(planPath(pc), `${JSON.stringify(p, null, 1)}\n`);
        }
        return Reflect.get(target, name);
      },
    });
    let p: Plan | undefined;
    try {
      p = readPlan(pc);
    } finally {
      process.env = env;
    }
    expect(landed).toBe(true);
    for (const q of [p, readPlan(pc), parseShared(homeText(pc))]) {
      expect(at(q, T(2))?.desc).toBe("saved here");
      expect(at(q, T(1))?.desc).toBe("the Mac's");
    }
  });
});

// Seen in 10 of 150 runs of "all three at work at once" on 25 Dec: an older build can stay on one copy for good and
// write it over the home's again and again, with Tasks of its own under ids the home has given to others since. The
// copy it was made from had left the last 20 kept, and then the home read "another Task under this id" as a new title
// and dropped its own Task from its plan. It never came back.
describe("an old copy whose id is another Task's by now", () => {
  const made = (n: number, title: string, at: string) =>
    task(n, { title, desc: `${title}'s text`, created: at });
  const T_PC = "2026-12-25T11:00:00.000Z";
  const T_MAC = "2026-12-25T11:00:01.000Z";
  const both = (p: Plan) => {
    expect(titles(p).sort()).toEqual(["Task 1", "mac 0", "pc 0"]);
    expect(p.items.find((i) => i.title === "pc 0")?.desc).toBe("pc 0's text");
    expect(p.items.find((i) => i.title === "mac 0")?.desc).toBe("mac 0's text");
  };

  test("the merge keeps both, whichever side has it and with no kept copy to go by", () => {
    const base = planOf([task(1), made(2, "pc 0", T_PC)]);
    const old = planOf([task(1), made(2, "mac 0", T_MAC)]);
    const o = { machine: "pc", now: NOW };
    for (const r of [
      mergePlans(base, base, old, o),
      mergePlans(base, old, base, o),
    ]) {
      both(r.plan);
      expect(at(r.plan, T(2))?.title).toBe("pc 0"); // the one both had keeps its id
      expect(r.added.map((c) => c.kind)).toContain("renumbered");
    }
  });

  test("a new title alone is still a new title", () => {
    const base = planOf([task(1), made(2, "pc 0", T_PC)]);
    const next = planOf([task(1), made(2, "pc 0, renamed", T_PC)]);
    const r = mergePlans(base, base, next, { machine: "pc", now: NOW });
    expect(titles(r.plan)).toEqual(["Task 1", "pc 0, renamed"]);
  });

  test("a Task removed on purpose, its id given to a new one, stays removed", () => {
    const base = planOf([task(1), made(2, "pc 0", T_PC)]) as SharedPlan;
    const next = planOf([task(1), made(2, "mac 0", T_MAC)]) as SharedPlan;
    next.conflicts = recordGone(base, planOf([task(1)]), [], {
      machine: "mac",
      now: NOW,
    });
    const r = mergePlans(base, base, next, { machine: "pc", now: NOW });
    expect(titles(r.plan)).toEqual(["Task 1", "mac 0"]);
  });

  test("an old machine that stays on one copy while the home saves far more than 20 times", async () => {
    const pc = checkout("pc", planOf([task(1)]));
    await setItem(pc, T(1), { desc: "text 0" });
    const stale = parseShared(homeText(pc)) as SharedPlan;
    const add = { level: "task" as const, parent: SHIP };
    for (let i = 1; i <= 60; i++) {
      if (i <= 3) await addItem(pc, { ...add, title: `pc ${i}` });
      await setItem(pc, T(1), { desc: `text ${i}` });
      if (i % 15 !== 0) continue;
      // The old machine: one more Task of its own on its old copy, written whole over the home's.
      const k = stale.items.length - 3;
      stale.items.push(made(1 + k, `mac ${k}`, `2026-12-25T12:00:0${k}.000Z`));
      writeFileSync(sharedPlanPath(pc), `${JSON.stringify(stale, null, 1)}\n`);
      const p = readPlan(pc);
      expect(at(p, T(1))?.desc).toBe(`text ${i}`);
      const macs = Array.from({ length: k }, (_, j) => `mac ${j + 1}`);
      expect(titles(p).sort()).toEqual(
        ["Task 1", ...macs, "pc 1", "pc 2", "pc 3"].sort(),
      );
    }
  });

  test("the home not read for a while: another machine's writes do not push that copy out", async () => {
    const pc = checkout("pc", planOf([task(1)]));
    const rog = checkout("rog", planOf([task(1)]));
    await setItem(pc, T(1), { desc: "text 0" });
    await newSync(rog, pc, "rog");
    readPlan(rog);
    const stale = homeText(pc);
    await setItem(pc, T(1), { desc: "text 1" });
    await addItem(pc, { level: "task", parent: SHIP, title: "pc 1" });
    writeFileSync(sharedPlanPath(pc), stale);
    for (let i = 1; i <= 25; i++) {
      await addItem(rog, { level: "task", parent: SHIP, title: `rog ${i}` });
      await newSync(rog, pc, "rog");
    }
    const p = readPlan(pc);
    expect(at(p, T(1))?.desc).toBe("text 1");
    expect(titles(p)).toHaveLength(27);
    expect(titles(p)).toContain("pc 1");
  });
});

describe("the seal", () => {
  test("every save has one, it holds, and it is never listed or cleared", async () => {
    const { pc, mac } = await pair(planOf([task(1)]));
    await moveItem(mac, T(1), "block", { reason: "x" });
    await newSync(mac, pc, "mac");
    readPlan(pc);
    for (const dir of [pc, mac]) {
      const p = parseShared(homeText(dir)) as SharedPlan;
      expect(isSealed(p)).toBe(true);
      expect(
        sharedConflicts(dir).filter((c) => c.kind === "seal"),
      ).toHaveLength(1);
      expect(planConflicts(dir).filter((c) => c.kind === "seal")).toEqual([]);
      p.items = p.items.slice(0, -1);
      expect(isSealed(p)).toBe(false);
    }
    expect(homeText(pc)).toBe(homeText(mac));
    expect(existsSync(join(pc, ".fleet", "ledger", "plan-history"))).toBe(true);
  });

  test("versions", () => {
    expect(covers({ a: 2, b: 1 }, { a: 2 })).toBe(true);
    expect(covers({ a: 2 }, { a: 2, b: 1 })).toBe(false);
    expect(meet({ a: 2, b: 5 }, { a: 3, c: 1 })).toEqual({ a: 2 });
    const j = joinSeals(
      { hash: "x", version: { a: 1 } },
      { hash: "y", version: { b: 1 } },
    );
    expect(j).toEqual({ hash: "merged", version: { a: 1, b: 1 } });
    expect(versionOf(undefined)).toEqual({});
    expect(stable(j.version)).toBe('{"a":1,"b":1}');
  });
});
