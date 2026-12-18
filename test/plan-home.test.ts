// Task P10.SS1.SH1.T83: one complete plan per project, whichever machine does the work. The fold
// (src/plan-fold.ts) is tested on its own, on shapes taken from the real PC and Mac FleetCommand plans of
// 16 Dec 2026 (the PC's P1 and the Mac's P1 are different Planets; the Mac holds open work the PC lacks and
// work both made under different ids). Then two commissioned folders stand in for the PC (the plan home) and
// the Mac: the first meeting folds the Mac's plan in, later changes on either side reach the other through
// the home, and the copies never part again. Last, the command line: `plan home`, `plan fold`,
// `plan set --machine`.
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
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { foldPlan, openWork } from "../src/plan-fold.ts";
import {
  homeBasePath,
  isPlanHome,
  planHome,
  setPlanHome,
  syncWithHome,
} from "../src/plan-home.ts";
import { runPlanHome } from "../src/plan-home-cli.ts";
import type { SharedPlan } from "../src/plan-merge.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import {
  addItem,
  type Plan,
  type PlanItem,
  planConflicts,
  planPath,
  readPlan,
  setItem,
  validatePlan,
} from "../src/plan-store.ts";
import { folderSide } from "../src/private-share.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-planhome-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A git repository at `dir` (commission needs one). */
function gitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
  return dir;
}

const LABELS = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Task",
  item: "Target",
};
const NOW = "2026-12-16T09:00:00.000Z";

function lvl(
  id: string,
  level: "epic" | "feature" | "sprint",
  parent: string | null,
  title: string,
): PlanItem {
  return { id, level, parent, title, status: "doing", desc: "" };
}
function task(
  id: string,
  parent: string,
  title: string,
  extra: Partial<PlanItem> = {},
): PlanItem {
  return {
    id,
    level: "task",
    parent,
    title,
    status: "todo",
    desc: "",
    ref: 1,
    after: [],
    priority: "normal",
    ...extra,
  };
}
function chain(prefix: string, epic: string, feature: string, sprint: string) {
  return [
    lvl(prefix, "epic", null, epic),
    lvl(`${prefix}.SS1`, "feature", prefix, feature),
    lvl(`${prefix}.SS1.SH1`, "sprint", `${prefix}.SS1`, sprint),
  ];
}
const planOf = (items: PlanItem[]): Plan => ({
  title: "FleetCommand",
  project: "FleetCommand",
  labels: LABELS,
  items,
});

// The PC: P1 is a Planet of its own; P8 holds the "Decide-button proof" Task; P11 is the default sprint; P12 the
// owner's decisions, with "Publish the docs update".
function pcPlan(): Plan {
  return planOf([
    ...chain("P1", "Phase 0", "Scaffold", "Ship 1: scaffold"),
    task("P1.SS1.SH1.T1", "P1.SS1.SH1", "Watcher process", {
      status: "done",
      accepted: { words: "ok", at: NOW },
    }),
    ...chain("P8", "Delivery", "PC acceptance", "Ship 1: PC acceptance"),
    task("P8.SS1.SH1.T82", "P8.SS1.SH1", "Decide-button proof", {
      status: "backlog",
    }),
    ...chain("P11", "Default epic", "Default feature", "Default sprint"),
    task("P11.SS1.SH1.T1", "P11.SS1.SH1", "rea and rea-tool on the PC"),
    ...chain("P12", "Owner decisions", "Owner decisions", "Owner decisions"),
    task("P12.SS1.SH1.T1", "P12.SS1.SH1", "Publish the docs update", {
      status: "backlog",
    }),
  ]);
}

// The Mac: P1 means something else (its own "FleetCommand" Planet, with done history and an open Task); P3 is the
// same "Owner decisions" Planet the PC calls P12, holding the same two Tasks plus an open one only the Mac has,
// with a decision under it; P4 is the default sprint, with an open Task only the Mac has.
function macPlan(): Plan {
  return planOf([
    ...chain("P1", "FleetCommand", "Loose ends", "Open items"),
    task("P1.SS1.SH1.T1", "P1.SS1.SH1", "Mac acceptance in the real app", {
      status: "done",
    }),
    task("P1.SS1.SH1.T2", "P1.SS1.SH1", "Mac: the PC terminal peek", {
      status: "doing",
      after: ["P1.SS1.SH1.T1"],
    }),
    ...chain("P3", "Owner decisions", "Owner decisions", "Owner decisions"),
    task(
      "P3.SS1.SH1.T1",
      "P3.SS1.SH1",
      "Record the owner's answer: Decision 5",
    ),
    task("P3.SS1.SH1.T1.D1", "P3.SS1.SH1", "Decision: Decision 5", {
      status: "blocked",
      hold: {
        origin: "P3.SS1.SH1.T1",
        state: "open",
        prompt: "Decision 5?",
        options: ["Yes", "No"],
        reasons: "",
      },
    }),
    task("P3.SS1.SH1.T2", "P3.SS1.SH1", "Publish the docs update", {
      status: "backlog",
    }),
    task("P3.SS1.SH1.T3", "P3.SS1.SH1", "Decide-button proof", {
      status: "backlog",
    }),
    ...chain("P4", "Default epic", "Default feature", "Default sprint"),
    task("P4.SS1.SH1.T5", "P4.SS1.SH1", "Mac landings fail to push", {
      status: "backlog",
    }),
  ]);
}

const FROM = { from: "macstudios-mac-studio", machine: "windows", now: NOW };

describe("folding the Mac's plan into the one plan", () => {
  test("every open item of the Mac is in the one plan exactly once, and nothing of either side is lost", () => {
    const pc = pcPlan();
    const mac = macPlan();
    const r = foldPlan(pc, mac, FROM);
    const ids = new Set(r.plan.items.map((i) => i.id));
    // Nothing of the PC's plan changed.
    for (const i of pc.items)
      expect(r.plan.items.find((x) => x.id === i.id)).toEqual(i);
    // Every Mac item maps to an item of the one plan.
    for (const i of mac.items)
      expect(ids.has(r.map.get(i.id) as string)).toBe(true);
    // Every open Mac task or work item is there once: no two items of one title among them.
    for (const w of openWork(mac)) {
      const to = r.map.get(w.id) as string;
      const same = r.plan.items.filter(
        (x) => x.level === w.level && x.title === w.title,
      );
      expect(same.map((x) => x.id)).toEqual([to]);
    }
  });

  test("the same work joins, an id that meant something else moves and is recorded, a free id is kept", () => {
    const r = foldPlan(pcPlan(), macPlan(), FROM);
    const to = (id: string) => r.map.get(id);
    // Same level and title under the parent it maps to: the Mac's P3 is the PC's P12.
    expect(to("P3")).toBe("P12");
    expect(to("P3.SS1.SH1.T2")).toBe("P12.SS1.SH1.T1");
    // The only Task of that title anywhere: the Mac's Decide-button proof is the PC's P8 one.
    expect(to("P3.SS1.SH1.T3")).toBe("P8.SS1.SH1.T82");
    // The default epic joins; its Mac-only Task is added under the PC's default sprint, with a new id.
    expect(to("P4")).toBe("P11");
    expect(to("P4.SS1.SH1.T5")).toBe("P11.SS1.SH1.T5");
    // P1 meant two things: the Mac's moves to the next free Planet id with all under it.
    expect(to("P1")).toBe("P13");
    expect(to("P1.SS1.SH1.T2")).toBe("P13.SS1.SH1.T2");
    // A decision follows its task.
    expect(to("P3.SS1.SH1.T1")).toBe("P12.SS1.SH1.T2");
    const d = r.plan.items.find((i) => i.id === to("P3.SS1.SH1.T1.D1"));
    expect(d?.hold?.origin).toBe("P12.SS1.SH1.T2");
    // `after` follows the move.
    expect(r.plan.items.find((i) => i.id === "P13.SS1.SH1.T2")?.after).toEqual([
      "P13.SS1.SH1.T1",
    ]);
    // Every move is recorded with the old and the new id; every join too.
    const moved = r.added.filter((c) => c.kind === "renumbered");
    expect(moved.map((c) => [c.other, c.kept])).toContainEqual(["P1", "P13"]);
    expect(moved.map((c) => [c.other, c.kept])).toContainEqual([
      "P4.SS1.SH1.T5",
      "P11.SS1.SH1.T5",
    ]);
    expect(r.moved.length).toBe(moved.length);
    expect(r.added.filter((c) => c.kind === "duplicate").length).toBe(
      r.joined.length,
    );
    expect(r.plan.conflicts?.length).toBe(r.added.length);
  });

  test("of two items of one title, an open item joins the open one", () => {
    const pc = pcPlan();
    pc.items.push(
      task("P12.SS1.SH1.T2", "P12.SS1.SH1", "Publish the docs update", {
        status: "done",
        accepted: { words: "ok", at: NOW },
      }),
    );
    // The PC's open copy is T1 here; put the done one first so order alone would pick it.
    pc.items.sort((a, b) =>
      a.id === "P12.SS1.SH1.T2" ? -1 : b.id === "P12.SS1.SH1.T2" ? 1 : 0,
    );
    const r = foldPlan(pc, macPlan(), FROM);
    expect(r.map.get("P3.SS1.SH1.T2")).toBe("P12.SS1.SH1.T1");
  });

  test("an item whose id is free keeps it", () => {
    const pc = pcPlan();
    const mac = planOf([
      ...macPlan().items,
      ...chain("P20", "Mac only", "Mac only", "Mac only"),
      task("P20.SS1.SH1.T1", "P20.SS1.SH1", "Mac-only work"),
    ]);
    const r = foldPlan(pc, mac, FROM);
    expect(r.map.get("P20.SS1.SH1.T1")).toBe("P20.SS1.SH1.T1");
    expect(r.kept).toContain("P20.SS1.SH1.T1");
  });

  test("work added from the Mac carries the Mac as its machine; a decision and a named machine are left alone", () => {
    const mac = macPlan();
    const named = mac.items.find((i) => i.id === "P1.SS1.SH1.T1") as PlanItem;
    named.machine = "rog";
    const r = foldPlan(pcPlan(), mac, FROM);
    const at = (id: string) =>
      r.plan.items.find((i) => i.id === r.map.get(id)) as PlanItem;
    expect(at("P4.SS1.SH1.T5").machine).toBe("macstudios-mac-studio");
    expect(at("P1.SS1.SH1.T2").machine).toBe("macstudios-mac-studio");
    expect(at("P1.SS1.SH1.T1").machine).toBe("rog");
    expect(at("P3.SS1.SH1.T1.D1").machine).toBeUndefined();
    // A joined item keeps the one plan's fields.
    expect(at("P3.SS1.SH1.T3").machine).toBeUndefined();
  });

  test("folding the same plan again adds nothing", () => {
    const once = foldPlan(pcPlan(), macPlan(), FROM);
    const twice = foldPlan(once.plan, macPlan(), FROM);
    expect(twice.plan.items.length).toBe(once.plan.items.length);
    expect(twice.moved).toEqual([]);
    expect(twice.kept).toEqual([]);
    // No record is listed twice.
    expect(twice.added).toEqual([]);
    expect(twice.plan.conflicts?.length).toBe(once.plan.conflicts?.length);
  });

  test("a folded plan's ids are unique and its parents exist", () => {
    const r = foldPlan(pcPlan(), macPlan(), FROM);
    const { conflicts: _c, ...plain } = r.plan as SharedPlan;
    expect(validatePlan(plain)).toEqual([]);
  });
});

describe("the plan home: other machines read and update the one plan", () => {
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
  let n = 0;
  const fleetHome = join(base, "fleet-home");
  function checkout(name: string, p: Plan): string {
    const dir = gitRepo(join(base, `${name}${++n}`));
    commission(dir, { fleetHome });
    mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
    writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
    return dir;
  }
  const shared = (d: string) => readFileSync(sharedPlanPath(d), "utf8");
  const opts = {
    machine: "macstudios-mac-studio",
    homeName: "prince-desktop",
    now: NOW,
  };

  test("the first meeting folds the Mac's copy into the home's, and both hold the same plan", async () => {
    const pc = checkout("pc", pcPlan());
    const mac = checkout("mac", macPlan());
    // Each side shares its own plan first (a plan read writes .fleet-plan/plan.json).
    await setItem(pc, "P1.SS1.SH1.T1", { desc: "x" });
    await setItem(mac, "P4.SS1.SH1.T5", { desc: "y" });
    const r = await syncWithHome(mac, folderSide(pc), opts);
    expect(r.plan).toBe("folded");
    expect(shared(pc)).toBe(shared(mac));
    expect(existsSync(homeBasePath(mac))).toBe(true);
    // The home's next read takes the folded plan in: the Mac's open Task is in the one plan, once.
    const one = readPlan(pc) as Plan;
    const landings = one.items.filter(
      (i) => i.title === "Mac landings fail to push",
    );
    expect(landings.map((i) => [i.id, i.machine])).toEqual([
      ["P11.SS1.SH1.T5", "macstudios-mac-studio"],
    ]);
    expect(one.items.length).toBe((readPlan(mac) as Plan).items.length);
    // The moves are listed for the supervisor.
    expect(
      planConflicts(pc).some(
        (c) => c.kind === "renumbered" && c.other === "P1" && c.kept === "P13",
      ),
    ).toBe(true);
  });

  test("a change on the Mac reaches the home, a change on the home reaches the Mac, and they never part", async () => {
    const pc = checkout("pc", pcPlan());
    const mac = checkout("mac", macPlan());
    await setItem(pc, "P1.SS1.SH1.T1", { desc: "x" });
    await setItem(mac, "P4.SS1.SH1.T5", { desc: "y" });
    await syncWithHome(mac, folderSide(pc), opts);
    readPlan(pc);
    readPlan(mac);
    // The Mac adds a Task and starts another; the PC (the home) assigns one to the Mac.
    const added = await addItem(mac, {
      level: "task",
      title: "New Mac work",
      parent: "P11.SS1.SH1",
    });
    await setItem(mac, "P11.SS1.SH1.T5", { status: "doing" });
    await setItem(pc, "P8.SS1.SH1.T82", { machine: "macstudios-mac-studio" });
    const r = await syncWithHome(mac, folderSide(pc), opts);
    expect(r.plan).toBe("merged");
    expect(shared(pc)).toBe(shared(mac));
    const home = readPlan(pc) as Plan;
    const there = readPlan(mac) as Plan;
    expect(home.items.find((i) => i.id === added.id)?.title).toBe(
      "New Mac work",
    );
    expect(home.items.find((i) => i.id === "P11.SS1.SH1.T5")?.status).toBe(
      "doing",
    );
    expect(there.items.find((i) => i.id === "P8.SS1.SH1.T82")?.machine).toBe(
      "macstudios-mac-studio",
    );
    expect(there.items.map((i) => i.id).sort()).toEqual(
      home.items.map((i) => i.id).sort(),
    );
    // Nothing more to do: the next sync finds them the same.
    expect((await syncWithHome(mac, folderSide(pc), opts)).plan).toBe("same");
  });

  test("a home with no plan yet gets the Mac's", async () => {
    const pc = gitRepo(join(base, `empty${++n}`));
    commission(pc, { fleetHome });
    const mac = checkout("mac", macPlan());
    await setItem(mac, "P4.SS1.SH1.T5", { desc: "y" });
    const r = await syncWithHome(mac, folderSide(pc), opts);
    expect(r.plan).toBe("sent");
    expect(shared(pc)).toBe(shared(mac));
  });

  test("which machine is the home: by its Sector name or its host name", () => {
    expect(isPlanHome(undefined, { sector: "macos", host: "mac" })).toBe(true);
    expect(
      isPlanHome("prince-desktop", {
        sector: "windows",
        host: "PRINCE-Desktop",
      }),
    ).toBe(true);
    expect(isPlanHome("windows", { sector: "windows", host: "x" })).toBe(true);
    expect(
      isPlanHome("prince-desktop", {
        sector: "macos",
        host: "MacStudio.local",
      }),
    ).toBe(false);
  });
});

describe("the command line", () => {
  const fleetHome = join(base, "cli-home");
  test("plan home sets, shows and clears where the one plan lives", () => {
    const out: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      fleetHome,
    };
    expect(planHome({ fleetHome })).toBeUndefined();
    expect(
      runPlanHome(["prince-desktop"], { clear: false, json: true }, o),
    ).toBe(0);
    expect(planHome({ fleetHome })).toBe("prince-desktop");
    expect(JSON.parse(out.at(-1) as string).home).toBe("prince-desktop");
    expect(runPlanHome([], { clear: true, json: false }, o)).toBe(0);
    expect(out.at(-1)).toContain("no plan home set");
    setPlanHome("windows", { fleetHome });
    expect(planHome({ fleetHome })).toBe("windows");
    expect(() => setPlanHome("not a name", { fleetHome })).toThrow();
  });

  async function run(...args: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  // Task P10.SS1.SH1.T91: FleetView's `screen fleet` asks for the plan home from the app's folder, which is no
  // repository. It answered "not inside a git repository", so the screens saw no plan home at all.
  test("plan home is read and set from a folder that is no repository", async () => {
    const outside = join(base, "not-a-repo");
    mkdirSync(outside, { recursive: true });
    const fh = join(base, "outside-home");
    const was = { cwd: process.cwd(), fh: process.env.FLEET_HOME };
    process.chdir(outside);
    process.env.FLEET_HOME = fh;
    try {
      const set = await run("plan", "home", "prince-desktop", "--json");
      expect(set.err).toBe("");
      expect(set.code).toBe(0);
      expect(JSON.parse(set.out).home).toBe("prince-desktop");
      const read = await run("plan", "home", "--json");
      expect(read.code).toBe(0);
      expect(JSON.parse(read.out).home).toBe("prince-desktop");
    } finally {
      process.chdir(was.cwd);
      if (was.fh === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = was.fh;
    }
  });

  test("plan fold folds a plan file in; task set --machine names and clears the machine", async () => {
    const dir = gitRepo(join(base, "cli-repo"));
    commission(dir, { fleetHome: join(base, "cli-home2") });
    mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
    writeFileSync(planPath(dir), `${JSON.stringify(pcPlan(), null, 1)}\n`);
    const file = join(base, "mac-plan.json");
    writeFileSync(file, JSON.stringify(macPlan()));
    const f = await run(
      "plan",
      "fold",
      file,
      "--from",
      "macstudios-mac-studio",
      "--root",
      dir,
    );
    expect(f.err).toBe("");
    expect(f.code).toBe(0);
    expect(f.out).toContain("moved P1 -> P13");
    // Run again: nothing added, nothing written.
    const before = readFileSync(planPath(dir), "utf8");
    const again = await run(
      "plan",
      "fold",
      file,
      "--from",
      "macstudios-mac-studio",
      "--root",
      dir,
    );
    expect(again.code).toBe(0);
    expect(again.out).toContain(
      "0 added under their own id, 0 added under a new id",
    );
    expect(readFileSync(planPath(dir), "utf8")).toBe(before);
    const plan = readPlan(dir) as Plan;
    expect(
      plan.items.find((i) => i.title === "Mac landings fail to push")?.machine,
    ).toBe("macstudios-mac-studio");
    const s = await run(
      "task",
      "set",
      "P8.SS1.SH1.T82",
      "--machine",
      "macstudios-mac-studio",
      "--root",
      dir,
    );
    expect(s.code).toBe(0);
    expect(
      (readPlan(dir) as Plan).items.find((i) => i.id === "P8.SS1.SH1.T82")
        ?.machine,
    ).toBe("macstudios-mac-studio");
    expect(
      (await run("task", "show", "P8.SS1.SH1.T82", "--root", dir)).out,
    ).toContain("machine: macstudios-mac-studio");
    await run(
      "task",
      "set",
      "P8.SS1.SH1.T82",
      "--machine",
      "none",
      "--root",
      dir,
    );
    expect(
      (readPlan(dir) as Plan).items.find((i) => i.id === "P8.SS1.SH1.T82")
        ?.machine,
    ).toBeUndefined();
    // A task added with a machine; a Planet cannot have one.
    const a = await run(
      "task",
      "add",
      "--parent",
      "P1.SS1.SH1",
      "--machine",
      "rog",
      "--root",
      dir,
      "ROG work",
    );
    expect(a.code).toBe(0);
    const bad = await run(
      "plan",
      "set",
      "P1",
      "--machine",
      "rog",
      "--root",
      dir,
    );
    expect(bad.code).not.toBe(0);
  });

  test("an item's detail holds plain values for the plans page's detail view (T84)", () => {
    const p = pcPlan();
    (p.items[3] as PlanItem).detail = {
      agent: "cmd-p1.ss1.sh1.t1",
      tools: ["bun", "git"],
      tokens: 1200,
      tests: true,
    };
    // Mined values say where they came from.
    (p.items[3] as PlanItem).detail_sources = {
      tokens: "transcript:~/.claude/projects/x/abc.jsonl#120",
      agent: "recorded",
    };
    expect(validatePlan(p)).toEqual([]);
    (p.items[3] as PlanItem).detail_sources = { tokens: "" };
    expect(validatePlan(p).length).toBe(1);
    delete (p.items[3] as PlanItem).detail_sources;
    (p.items[3] as PlanItem).detail = { Bad: { x: 1 } } as never;
    expect(validatePlan(p).length).toBe(2);
  });
});
