// Task P30.SS1.SH1.T76: two machines saving the plan at the same moment lost a Task. Each read the plan home's copy,
// merged, and wrote the whole file back, so the last write won; the first machine's next merge then found its Task
// missing at the home, unchanged here, and took that for a removal, with no conflict listed. On 25 Dec 2026 two
// acceptances given on the Mac at 18:50:58Z went the same way and their merges stopped with "not accepted".
//
// Now a write to the home happens only when the home still holds the text that was read (`OtherSide.swap`, checked and
// written under the plan's lock on the home), and a missing Task, acceptance or answer is a removal only when the side
// that lacks it recorded that (`recordGone`, src/plan-merge.ts).
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { sectorSide } from "../src/fleet-sync.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { homeBasePath, setPlanHome, syncWithHome } from "../src/plan-home.ts";
import { runHomeSync } from "../src/plan-home-cli.ts";
import { mergePlans, recordGone, type SharedPlan } from "../src/plan-merge.ts";
import { withSeal } from "../src/plan-seal.ts";
import {
  clearedConflicts,
  parseShared,
  planTextHash,
  SHARED_PLAN_REL,
  serializeShared,
  sharedConflicts,
  sharedPlanPath,
  stripConflicts,
  swapShared,
} from "../src/plan-share.ts";
import {
  acceptItem,
  addItem,
  authorizeItems,
  isAuthorized,
  moveItem,
  type Plan,
  type PlanItem,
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

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t76-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const SHIP = "P1.SS1.SH1";
const NOW = "2026-12-25T19:00:00.000Z";
const REL = SHARED_PLAN_REL;

function task(n: number, over: Partial<PlanItem> = {}): PlanItem {
  return {
    id: `${SHIP}.T${n}`,
    level: "task",
    parent: SHIP,
    title: `Task ${n}`,
    status: "review",
    desc: "",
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
/** A commissioned folder holding `p` as its plan, never shared yet. */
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
const opts = (machine: string) => ({ machine, homeName: "pc" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/** The home and two machines that have all met it. */
async function fleet(p: Plan) {
  const pc = checkout("pc", p);
  const mac = checkout("mac", p);
  const rog = checkout("rog", p);
  await setItem(pc, "P1", { desc: "shared" });
  for (const [dir, name] of [
    [mac, "mac"],
    [rog, "rog"],
  ] as const) {
    await syncPlan(dir);
    await syncWithHome(dir, folderSide(pc), opts(name));
    readPlan(dir);
  }
  readPlan(pc);
  return { pc, mac, rog };
}

/** The home, with `between` run once after the first read: what another machine does while this one merges. */
function during(dir: string, between: () => Promise<unknown>): OtherSide {
  const real = folderSide(dir);
  let ran = false;
  return {
    ...real,
    read: async (rel) => {
      const text = await real.read(rel);
      if (!ran && rel === REL) {
        ran = true;
        await between();
      }
      return text;
    },
  };
}

describe("a merge never takes a gap for a removal", () => {
  const accepted = { words: "good", at: "2026-12-25T18:50:58.000Z" };
  // All three written by this build: a gap with no record is a loss (plan-t76-mixed-builds.test.ts has the older one).
  const sealed = (p: SharedPlan, from?: SharedPlan): SharedPlan => ({
    ...p,
    conflicts: withSeal(
      p,
      [
        ...(p.conflicts ?? []).filter((c) => c.kind !== "seal"),
        ...(from?.conflicts ?? []).filter((c) => c.kind === "seal"),
      ],
      "test",
    ),
  });
  const merge = (b0: SharedPlan, home: SharedPlan, mine: SharedPlan) => {
    const b = sealed(b0);
    return mergePlans(b, sealed(home, b), sealed(mine, b), {
      machine: "mac",
      now: NOW,
    });
  };

  test("the 25 Dec case: an acceptance the home lost is kept and listed", () => {
    const b = planOf([task(1, { accepted }), task(2)]);
    const r = merge(b, planOf([task(1), task(2)]), b);
    expect(at(r.plan, T1)?.accepted).toEqual(accepted);
    expect(r.added).toHaveLength(1);
    expect(r.added[0]).toMatchObject({ kind: "restored", id: T1 });
    // And the other way round.
    expect(
      at(merge(b, b, planOf([task(1), task(2)])).plan, T1)?.accepted,
    ).toEqual(accepted);
  });

  test("a done status, with its dates, is kept", () => {
    const done = task(1, { status: "done", completed: NOW, accepted });
    const b = planOf([done]);
    expect(at(merge(b, planOf([task(1)]), b).plan, T1)).toEqual(done);
  });

  test("an answer is kept", () => {
    const hold = {
      origin: T1,
      prompt: "Which?",
      options: [
        { label: "a", reason: "a" },
        { label: "b", reason: "b" },
      ],
      state: "answered",
      answer: { at: NOW, choice: 1, text: "a" },
    } as unknown as PlanItem["hold"];
    const open = { ...hold, state: "open" } as Record<string, unknown>;
    delete open.answer;
    const d = (h: unknown) =>
      planOf([
        task(1),
        task(2, { id: `${T1}.D1`, hold: h as PlanItem["hold"] }),
      ]);
    const r = merge(d(hold), d(open), d(hold));
    expect(at(r.plan, `${T1}.D1`)?.hold).toEqual(hold as never);
  });

  test("a Task missing with no record is kept and listed; with a record it goes, and nothing else does", () => {
    const b = planOf([task(1), task(2)]);
    const without = planOf([task(1)]);
    const kept = merge(b, without, b);
    expect(at(kept.plan, T2)).toEqual(task(2));
    expect(kept.added[0]).toMatchObject({ kind: "restored", id: T2 });
    const conflicts = recordGone(b, without, [], { machine: "pc", now: NOW });
    const gone = merge(b, { ...without, conflicts }, b);
    expect(titles(gone.plan)).toEqual(["Task 1"]);
    expect(gone.added).toEqual([]);
  });

  test("a stale copy without the record of a removal does not bring the Task back", () => {
    const b = planOf([task(1)]) as SharedPlan;
    b.conflicts = recordGone(planOf([task(1), task(2)]), b, [], {
      machine: "pc",
      now: NOW,
    });
    // As an old copy is: with no seal that says it has seen the removal.
    const seen = sealed(b);
    const r = mergePlans(seen, planOf([task(1), task(2)]), sealed(b, seen), {
      machine: "mac",
      now: NOW,
    });
    expect(titles(r.plan)).toEqual(["Task 1"]);
    // A new Task under the same id is another Task: it is kept.
    const fresh = task(2, { title: "New", created: NOW });
    expect(titles(merge(b, planOf([task(1), fresh]), b).plan)).toEqual([
      "Task 1",
      "New",
    ]);
  });

  test("a Task whose id two merges in turn moved elsewhere is one Task", () => {
    const b = planOf([task(1)]);
    const x = task(2, { title: "Mine" });
    const y = task(3, { title: "Next" });
    // Here: Mine is T2, Next is T3. The home knows Mine as T3 (it was T4 in between), and lists both moves.
    const move = (from: number, to: number) => ({
      at: NOW,
      on: "rog",
      kind: "renumbered" as const,
      id: `${SHIP}.T${to}`,
      kept: `${SHIP}.T${to}`,
      other: `${SHIP}.T${from}`,
      line: "",
    });
    const home: SharedPlan = planOf([
      task(1),
      task(2, { title: "Theirs", created: NOW }),
      { ...x, id: `${SHIP}.T3` },
    ]);
    home.conflicts = [move(2, 4), move(4, 3)];
    const r = merge(b, home, planOf([task(1), x, y]));
    expect(titles(r.plan).sort()).toEqual(["Mine", "Next", "Task 1", "Theirs"]);
    // The home's ids stay as they are.
    expect(at(r.plan, T2)?.title).toBe("Theirs");
    expect(at(r.plan, `${SHIP}.T3`)?.title).toBe("Mine");
  });

  describe("copies of one Task joined again", () => {
    // One Task that merges gave several ids: T2 was worked on, T3 to T5 were closed as copies of it.
    const made = "2026-12-20T10:00:00.000Z";
    const copy = (n: number, words: string, when: string, worked: number) =>
      task(n, {
        title: "Repair the pump",
        created: made,
        status: "done",
        completed: when,
        accepted: { words, at: when },
        detail: {
          agent: `cmd-p1.ss1.sh1.t${worked}`,
          branch: `fleet/cmd/P1.SS1.SH1.T${worked}`,
        },
      });
    const real = copy(
      2,
      "Merged; the pump runs",
      "2026-12-20T20:00:00.000Z",
      2,
    );
    const closed = (n: number) =>
      copy(n, "Closed as a copy of T2", `2026-12-24T08:00:0${n}.000Z`, 9);
    const moves = [2, 3, 4, 5].map((n) => ({
      at: made,
      on: "rog",
      kind: "renumbered" as const,
      id: `${SHIP}.T${n}`,
      kept: `${SHIP}.T${n}`,
      other: `${SHIP}.T9`,
      line: `moved to ${n}`,
    }));
    const listed = (...tasks: PlanItem[]): SharedPlan => ({
      ...planOf([task(1), ...tasks]),
      conflicts: moves,
    });
    const sorted = (p: Plan) =>
      [...p.items].sort((a, b) => a.id.localeCompare(b.id));
    const meet = (a: SharedPlan, b: SharedPlan, machine = "mac") =>
      mergePlans(undefined, a, b, { machine, now: NOW });

    test("the kept one's acceptance, dates and status stay; what the copies said is a note", () => {
      const all = listed(closed(5), real, closed(3), closed(4));
      const r = meet(all, all);
      const kept = at(r.plan, T2) as PlanItem;
      expect(titles(r.plan)).toEqual(["Repair the pump", "Task 1"].reverse());
      expect(kept.accepted).toEqual(real.accepted as never);
      expect(kept.completed).toBe(real.completed as string);
      expect(kept.status).toBe("done");
      expect(kept.detail).toEqual(real.detail as never);
      const notes = (kept.notes ?? []).map((x) => x.text);
      expect(notes.length).toBe(3);
      for (const n of [3, 4, 5]) {
        const its = notes.find((x) => x.includes(`${SHIP}.T${n} `));
        expect(its).toContain("Closed as a copy of T2");
        expect(its).toContain(`2026-12-24T08:00:0${n}.000Z`);
      }
    });

    test("the same on every machine, whichever starts first", async () => {
      const mine = listed(real, closed(3), closed(4));
      const yours = listed(closed(4), closed(5), real);
      const one = meet(mine, yours, "mac").plan;
      const two = meet(yours, mine, "pc").plan;
      expect(sorted(one)).toEqual(sorted(two));
      // Through the files too: each machine is the first to start this build once.
      const ends: PlanItem[][] = [];
      for (const first of ["mac", "pc"]) {
        const all = listed(real, closed(3), closed(4), closed(5));
        const pc = checkout("pc", stripConflicts(all));
        const mac = checkout("mac", stripConflicts(all));
        const text = serializeShared(stripConflicts(all), all.conflicts);
        for (const dir of [pc, mac]) {
          mkdirSync(join(dir, ".fleet-plan"), { recursive: true });
          writeFileSync(join(dir, ".fleet-plan", "plan.json"), text);
          // As a machine that ran the older build: all met.
          for (const f of ["shared-base", "home-base"])
            writeFileSync(
              join(dir, ".fleet", "ledger", `plan.${f}.json`),
              text,
            );
        }
        const order = first === "mac" ? [mac, pc] : [pc, mac];
        for (const dir of order) {
          readPlan(dir);
          await setItem(dir, T1, { desc: `started ${first}` });
        }
        for (let i = 0; i < 3; i++) {
          await syncWithHome(mac, folderSide(pc), opts("mac"));
          readPlan(pc);
          readPlan(mac);
        }
        const p = readPlan(pc) as Plan;
        expect(sorted(readPlan(mac) as Plan)).toEqual(sorted(p));
        expect(titles(p).sort()).toEqual(["Repair the pump", "Task 1"]);
        expect(at(p, T2)?.notes?.length).toBe(3);
        ends.push(sorted(p).filter((i) => i.id !== T1));
      }
      expect(ends[0]).toEqual(ends[1] as PlanItem[]);
    });

    test("the one worked on under its own number is kept, then the lowest; a copy fills what is missing", () => {
      // T4 was worked on; T2 and T3 were not.
      const all = listed(
        copy(2, "closed", "2026-12-24T08:00:02.000Z", 9),
        copy(4, "Merged; the pump runs", "2026-12-20T20:00:00.000Z", 4),
        closed(3),
      );
      const r = meet(all, all).plan;
      expect(at(r, `${SHIP}.T4`)?.accepted?.words).toBe(
        "Merged; the pump runs",
      );
      expect(titles(r).length).toBe(2);
      // Neither was: the lowest number, with the acceptance only a copy has.
      const bare = { ...closed(3) };
      delete bare.accepted;
      const two = listed(closed(5), bare);
      const s = meet(two, two).plan;
      expect(at(s, `${SHIP}.T3`)?.accepted).toEqual(
        closed(5).accepted as never,
      );
      expect(at(s, `${SHIP}.T3`)?.completed).toBe(bare.completed as string);
    });

    test("a copy with something under it stays", () => {
      const all = listed(
        real,
        closed(3),
        task(6, { title: "Which pump?", parent: `${SHIP}.T3`, level: "item" }),
      );
      expect(titles(meet(all, all).plan).length).toBe(3);
    });

    test("a copy that got further is the one kept", () => {
      const open = { ...closed(3), status: "todo" as const };
      delete open.accepted;
      delete open.completed;
      const r = meet(listed(open, real), listed(open, real)).plan;
      expect(at(r, T2)?.status).toBe("done");
      expect(at(r, T2)?.notes?.[0]?.text).toContain("status todo");
    });
  });

  test("an acceptance made after a recorded rejection counts, even from a side whose records were cleared", () => {
    const was = planOf([task(1, { accepted })]);
    const b = planOf([task(1)]) as SharedPlan;
    b.conflicts = recordGone(was, b, [], { machine: "pc", now: NOW });
    // An older FleetCommand's --clear all took the record out there.
    const later = { words: "now it is", at: "2026-12-25T19:30:00.000Z" };
    const anew = merge(b, planOf([task(1, { accepted: later })]), b);
    expect(at(anew.plan, T1)?.accepted).toEqual(later);
    // The one that was rejected, back from an old copy, does not.
    const old = merge(b, planOf([task(1, { accepted })]), b);
    expect(at(old.plan, T1)?.accepted).toBeUndefined();
  });

  test("an older acceptance or answer never takes the place of a newer one", () => {
    const newer = { words: "second", at: NOW };
    const b = planOf([task(1, { accepted: newer })]);
    const stale = planOf([task(1, { accepted })]);
    expect(at(merge(b, stale, b).plan, T1)?.accepted).toEqual(newer);
    // Nor from an older FleetCommand's copy.
    const old = mergePlans(b, stale, b, { machine: "mac", now: NOW });
    expect(at(old.plan, T1)?.accepted).toEqual(newer);
  });

  test("clearing the conflict list keeps the records of removals", () => {
    const list = recordGone(planOf([task(1), task(2)]), planOf([task(1)]), [], {
      machine: "pc",
      now: NOW,
    });
    expect(list).toHaveLength(1);
    expect(clearedConflicts(list, "all")).toEqual(list);
  });
});

describe("a write to the home happens only on the copy that was read", () => {
  test("a Task and an acceptance that land there during a merge are kept on every copy", async () => {
    const { pc, mac, rog } = await fleet(planOf([task(1), task(2)]));
    await addItem(rog, { level: "task", title: "From the ROG", parent: SHIP });
    const home = during(pc, async () => {
      await acceptItem(mac, T1, "good");
      await addItem(mac, {
        level: "task",
        title: "From the Mac",
        parent: SHIP,
      });
      await syncWithHome(mac, folderSide(pc), opts("mac"));
    });
    await syncWithHome(rog, home, opts("rog"));
    for (const dir of [pc, rog]) {
      expect(titles(readPlan(dir))).toContain("From the Mac");
      expect(titles(readPlan(dir))).toContain("From the ROG");
      expect(at(readPlan(dir), T1)?.accepted?.words).toBe("good");
    }
    // Nothing had to be brought back: it was never lost.
    expect(sharedConflicts(pc).filter((c) => c.kind === "restored")).toEqual(
      [],
    );
  });

  test("a home that moves at every try is left alone, both copies stay, and the First Mate is told of it", async () => {
    const { pc, mac } = await fleet(planOf([task(1)]));
    await addItem(mac, { level: "task", title: "Waits", parent: SHIP });
    const real = folderSide(pc);
    const before = homeText(pc);
    let tries = 0;
    const busy: OtherSide = {
      ...real,
      swap: async () => {
        tries++;
        return "changed";
      },
    };
    const r = await syncWithHome(mac, busy, opts("mac"));
    expect(r.plan).toBe("busy");
    expect(tries).toBeGreaterThan(1);
    expect(homeText(pc)).toBe(before);
    expect(titles(readPlan(mac))).toContain("Waits");
    expect(readUnreadable(mac).map((x) => x.where)).toEqual(["home-busy"]);
    // The next sync that gets through closes the record.
    await syncWithHome(mac, real, opts("mac"));
    expect(readUnreadable(mac)).toEqual([]);
    expect(titles(readPlan(pc))).toContain("Waits");
  });

  test("fleetctl sync between two machines checks both copies too", async () => {
    const { pc, mac } = await fleet(planOf([task(1)]));
    await addItem(mac, { level: "task", title: "Mac", parent: SHIP });
    const other = during(mac, async () => {
      await addItem(pc, {
        level: "task",
        title: "Here meanwhile",
        parent: SHIP,
      });
      await addItem(mac, {
        level: "task",
        title: "There meanwhile",
        parent: SHIP,
      });
    });
    await shareWithOther(pc, other, { machine: "pc", otherName: "mac" });
    for (const dir of [pc, mac])
      expect(titles(readPlan(dir)).sort()).toEqual([
        "Here meanwhile",
        "Mac",
        "Task 1",
        "There meanwhile",
      ]);
  });

  test("swapShared writes only over the copy named, and never a text that is no plan", async () => {
    const { pc } = await fleet(planOf([task(1)]));
    const seen = homeText(pc);
    const next = serializeShared(planOf([task(1), task(2)]));
    expect(await swapShared(pc, planTextHash("other"), next)).toBe("changed");
    expect(await swapShared(pc, planTextHash(undefined), next)).toBe("changed");
    expect(homeText(pc)).toBe(seen);
    expect(await swapShared(pc, planTextHash(seen), next)).toBe("written");
    expect(homeText(pc)).toBe(next);
    await expect(swapShared(pc, planTextHash(next), "{}")).rejects.toThrow();
    expect(homeText(pc)).toBe(next);
  });

  test("fleetctl plan swap does it on the home, from standard input", async () => {
    const { pc } = await fleet(planOf([task(1)]));
    const seen = homeText(pc);
    const next = serializeShared(planOf([task(1), task(2)]));
    const run = async (expectHash: string) => {
      const out: string[] = [];
      const code = await runPlanCommand(
        "plan",
        ["swap", "--expect", expectHash, "--root", pc],
        {
          out: (l: string) => out.push(l),
          err: (l: string) => out.push(l),
          readStdin: () => Buffer.from(next, "utf8"),
        } as never,
      );
      return { code, out: out.join("\n") };
    };
    expect(await run("none")).toEqual({ code: 0, out: "plan-swap: changed" });
    expect(homeText(pc)).toBe(seen);
    expect(await run(planTextHash(seen))).toEqual({
      code: 0,
      out: "plan-swap: written",
    });
    expect(titles(readPlan(pc))).toEqual(["Task 1", "Task 2"]);
  });
});

describe("the check on the other machine", () => {
  test("of several processes that name the same copy, one writes and the others are told it changed", async () => {
    const { pc } = await fleet(planOf([task(1)]));
    const expectHash = planTextHash(homeText(pc));
    const texts = [2, 3, 4, 5].map((k) =>
      serializeShared(planOf([task(1), task(k)])),
    );
    const said = await Promise.all(
      texts.map(async (text) => {
        const p = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "..", "src", "cli.ts"),
            "plan",
            "swap",
            "--expect",
            expectHash,
            "--root",
            pc,
          ],
          { stdin: Buffer.from(text), stdout: "pipe", stderr: "pipe" },
        );
        const out = (await new Response(p.stdout).text()).trim();
        expect(await p.exited).toBe(0);
        return out;
      }),
    );
    expect(said.filter((x) => x === "plan-swap: written")).toHaveLength(1);
    expect(said.filter((x) => x === "plan-swap: changed")).toHaveLength(3);
    expect(homeText(pc)).toBe(
      texts[said.indexOf("plan-swap: written")] as string,
    );
  });

  /** The link to a machine whose fleetctl answers `plan swap` with `r`. */
  const linkTo = (r: { code: number; out?: string; err?: string }) => {
    const calls: { argv: string[]; input?: string }[] = [];
    const b64 = (t = "") => Buffer.from(t).toString("base64");
    const client = {
      call: async (_m: string, p: { argv: string[]; input?: string }) => {
        const swap = p.argv.includes("swap");
        if (swap) calls.push(p);
        return {
          code: swap ? r.code : 0,
          ms: 1,
          stdout: b64(swap ? r.out : "0.10.3\n"),
          stderr: b64(swap ? r.err : ""),
          timed_out: false,
          truncated: false,
        };
      },
    };
    const side = sectorSide(client as never, {
      name: "home",
      target: "",
      os: "Windows",
      path: "W:/x",
    });
    return { side, calls };
  };

  test("the link sends the copy it read by its hash and the plan as input, and reads the answer", async () => {
    const { side, calls } = linkTo({ code: 0, out: "plan-swap: changed\r\n" });
    expect(await side.swap(REL, "old", "new")).toBe("changed");
    expect(calls[0]?.argv.slice(-6)).toEqual([
      "plan",
      "swap",
      "--expect",
      planTextHash("old"),
      "--root",
      "W:/x",
    ]);
    expect(Buffer.from(calls[0]?.input ?? "", "base64").toString()).toBe("new");
    const ok = linkTo({ code: 0, out: "plan-swap: written\n" });
    expect(await ok.side.swap(REL, undefined, "new")).toBe("written");
    // A failure is never read as an answer.
    const bad = linkTo({ code: 1, err: "fleetctl plan: disk full" });
    await expect(bad.side.swap(REL, "old", "new")).rejects.toThrow("disk full");
  });

  test("a home too old to check writes nothing: both copies stay, the line says to upgrade it, and the command says it is not merged", async () => {
    const { pc, mac } = await fleet(planOf([task(1)]));
    await addItem(mac, { level: "task", title: "Waits", parent: SHIP });
    const before = homeText(pc);
    const old = linkTo({
      code: 1,
      err: "Usage: fleetctl plan import <file> [--replace]\n",
    });
    await expect(old.side.swap(REL, "old", "new")).rejects.toThrow(
      SwapUnavailable,
    );
    const fleetHome = join(base, `fleet-home${n}`);
    mkdirSync(fleetHome, { recursive: true });
    setPlanHome("t76-home", { fleetHome });
    const out: string[] = [];
    const code = await runHomeSync(
      mac,
      { json: false },
      {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        fleetHome,
        homeSide: async () => ({ ...folderSide(pc), swap: old.side.swap }),
      },
    );
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("upgrade FleetCommand there");
    expect(homeText(pc)).toBe(before);
    expect(titles(readPlan(mac))).toContain("Waits");
    // The First Mate was told, once.
    expect(readUnreadable(mac)).toMatchObject([
      { where: "home-busy", told: true },
    ]);
  });
});

describe("a save on the home does not write over what a machine just sent", () => {
  test("a copy sent while the home's own save is under way is merged in", async () => {
    const { pc } = await fleet(planOf([task(1), task(2)]));
    const accepted = { words: "good", at: NOW };
    // An older FleetCommand writes with no lock, so its write can land inside a save.
    await updatePlan(pc, {}, (cur) => {
      const sent = parseShared(homeText(pc)) as SharedPlan;
      writeFileSync(
        sharedPlanPath(pc),
        serializeShared(
          {
            ...sent,
            items: sent.items.map((i) =>
              i.id === T1 ? { ...i, accepted } : i,
            ),
          },
          sent.conflicts,
        ),
      );
      return {
        plan: {
          ...(cur as Plan),
          items: (cur as Plan).items.map((i) =>
            i.id === T2 ? { ...i, desc: "home edit" } : i,
          ),
        },
        result: undefined,
      };
    });
    for (const p of [readPlan(pc), parseShared(homeText(pc))]) {
      expect(at(p, T1)?.accepted).toEqual(accepted);
      expect(at(p, T2)?.desc).toBe("home edit");
    }
  });
});

describe("what a sync does to a change made while it runs", () => {
  test("a rejection stands when that same sync gave the Task another id", async () => {
    const { pc, mac } = await fleet(planOf([task(1)]));
    const made = await addItem(mac, {
      level: "task",
      parent: SHIP,
      title: "Made on the Mac",
    });
    await acceptItem(mac, made.id, "good");
    await addItem(pc, { level: "task", parent: SHIP, title: "Made at home" });
    // The Mac rejects it after its sync read both plans; the sync gives it the next free id at the home.
    const side = during(pc, () => rejectItem(mac, made.id));
    await syncWithHome(mac, side, opts("mac"));
    readPlan(pc);
    await syncWithHome(mac, folderSide(pc), opts("mac"));
    for (const dir of [pc, mac]) {
      const p = readPlan(dir);
      const its = p?.items.filter((i) => i.title === "Made on the Mac") ?? [];
      expect(its.length).toBe(1);
      expect(its[0]?.id).not.toBe(made.id);
      expect(its[0]?.accepted).toBeUndefined();
    }
  });

  test("an edit older than the one a remover saw does not bring the Task back; a later one does", async () => {
    const { pc, mac } = await fleet(planOf([task(1), task(2), task(3)]));
    await setItem(mac, T1, { desc: "older" });
    await setItem(mac, T2, { desc: "older" });
    await sleep(5);
    await setItem(pc, T1, { desc: "newer" });
    await removeItem(pc, T1);
    await removeItem(pc, T2);
    await syncWithHome(mac, folderSide(pc), opts("mac"));
    for (const dir of [pc, mac]) {
      expect(titles(readPlan(dir)).sort()).toEqual(["Task 2", "Task 3"]);
      expect(at(readPlan(dir), T2)?.desc).toBe("older");
    }
    // The text that went with it is listed.
    expect(
      sharedConflicts(pc)
        .map((c) => c.line)
        .join("\n"),
    ).toContain("older older went with it");
  });
});

describe("the owner's word to start a Task (P30.SS1.SH1.T109)", () => {
  const starts = (dir: string, id: string) =>
    isAuthorized(at(readPlan(dir), id) as PlanItem);

  test("a press on one machine and a take back on another both reach every copy, through a merge", async () => {
    const { pc, mac, rog } = await fleet(
      planOf([task(1, { status: "todo" }), task(2, { status: "todo" })]),
    );
    await authorizeItems(pc, T2, true);
    readPlan(pc);
    await syncWithHome(mac, folderSide(pc), opts("mac"));
    expect(starts(mac, T2)).toBe(true);
    // The Mac presses one and takes the other back while the home and the ROG change the same Tasks.
    await authorizeItems(mac, T1, true);
    await authorizeItems(mac, T2, false);
    await setItem(rog, T1, { desc: "by the rog" });
    const both = during(pc, async () => {
      await setItem(pc, T2, { desc: "by the home" });
      await syncWithHome(rog, folderSide(pc), opts("rog"));
    });
    await syncWithHome(mac, both, opts("mac"));
    readPlan(pc);
    for (const [dir, name] of [
      [rog, "rog"],
      [mac, "mac"],
    ] as const) {
      await syncWithHome(dir, folderSide(pc), opts(name));
      readPlan(pc);
    }
    for (const dir of [pc, mac, rog]) {
      expect(starts(dir, T1)).toBe(true);
      expect(starts(dir, T2)).toBe(false);
      expect(at(readPlan(dir), T1)?.desc).toBe("by the rog");
      expect(at(readPlan(dir), T2)?.desc).toBe("by the home");
    }
  });

  test("an older copy put back, and a fold with no common text, do not lose it", async () => {
    const { pc, mac } = await fleet(planOf([task(1, { status: "todo" })]));
    const older = homeText(pc);
    await authorizeItems(pc, T1, true);
    writeFileSync(sharedPlanPath(pc), older);
    expect(starts(pc, T1)).toBe(true);
    // The Mac presses it and has lost what the two last agreed.
    await authorizeItems(pc, T1, false);
    await syncWithHome(mac, folderSide(pc), opts("mac"));
    readPlan(mac);
    await authorizeItems(mac, T1, true);
    rmSync(homeBasePath(mac));
    await syncWithHome(mac, folderSide(pc), opts("mac"));
    expect(starts(pc, T1)).toBe(true);
    expect(starts(mac, T1)).toBe(true);
  });
});

describe("the steps the owner tries", () => {
  test("1. two homes each add 20 Tasks while syncing in a loop: all 40 are on both, none ever left the home", async () => {
    const { pc, mac, rog } = await fleet(planOf([task(1)]));
    const real = folderSide(pc);
    const lost: string[] = [];
    let met = 0;
    // A slow link, and a look at the home around every write: no Task it held may be gone after.
    const link: OtherSide = {
      ...real,
      read: async (rel) => {
        const t = await real.read(rel);
        await sleep(Math.random() * 6);
        return t;
      },
      swap: async (rel, seen, text) => {
        await sleep(Math.random() * 6);
        const had = titles(parseShared(homeText(pc)));
        const r = await real.swap(rel, seen, text);
        if (r === "changed") met++;
        const has = titles(parseShared(homeText(pc)));
        lost.push(...had.filter((t) => !has.includes(t)));
        return r;
      },
    };
    // Each round syncs and adds a Task meanwhile, so both machines keep writing to the home at once.
    const work = async (dir: string, name: string) => {
      for (let i = 0; i < 20; i++) {
        const sync = syncWithHome(dir, link, opts(name));
        await sleep(Math.random() * 6);
        await addItem(dir, {
          level: "task",
          title: `${name} ${i}`,
          parent: SHIP,
        });
        await sync;
      }
    };
    await Promise.all([work(mac, "mac"), work(rog, "rog")]);
    for (const [dir, name] of [
      [mac, "mac"],
      [rog, "rog"],
      [mac, "mac"],
    ] as const)
      await syncWithHome(dir, real, opts(name));
    const want = ["Task 1"];
    for (let i = 0; i < 20; i++) want.push(`mac ${i}`, `rog ${i}`);
    for (const dir of [mac, rog, pc])
      expect(titles(readPlan(dir)).sort()).toEqual([...want].sort());
    expect(lost).toEqual([]);
    // They did write at the same moment, or this shows nothing.
    expect(met).toBeGreaterThan(0);
    expect(sharedConflicts(pc).filter((c) => c.kind === "restored")).toEqual(
      [],
    );
  });

  test("2. a Task removed on one side goes from every copy, and nothing else does", async () => {
    const { pc, mac, rog } = await fleet(planOf([task(1), task(2), task(3)]));
    await removeItem(mac, T2);
    for (const [dir, name] of [
      [mac, "mac"],
      [rog, "rog"],
      [mac, "mac"],
    ] as const)
      await syncWithHome(dir, folderSide(pc), opts(name));
    for (const dir of [pc, mac, rog])
      expect(titles(readPlan(dir))).toEqual(["Task 1", "Task 3"]);
    // Bookkeeping, not something to look at.
    expect(sharedConflicts(pc).filter((c) => c.acknowledged !== true)).toEqual(
      [],
    );
  });

  test("a Task added on one machine under a Planet the other closed is kept and marked on both (P32.SS1.SH2.T28)", async () => {
    const p = planOf([task(1)]);
    p.items.push({ ...(at(p, "P1") as PlanItem), id: "P2", title: "P2" });
    const { pc, mac, rog } = await fleet(p);
    await setItem(mac, "P1", { closed: "P2" });
    await addItem(rog, { level: "task", parent: SHIP, title: "Found there" });
    const sync = async () => {
      for (const [dir, name] of [
        [mac, "mac"],
        [rog, "rog"],
        [mac, "mac"],
      ] as const)
        await syncWithHome(dir, folderSide(pc), opts(name));
    };
    await sync();
    const dirs = [pc, mac, rog];
    for (const dir of dirs) {
      const plan = readPlan(dir);
      expect(titles(plan)).toEqual(["Task 1", "Found there"]);
      const found = at(plan, T2);
      expect(found?.detail?.closed_exception).toBe("other-machine");
      expect(found?.notes).toHaveLength(1);
      expect(found?.notes?.[0]?.text).toContain("P1 is closed for new Tasks");
      expect(at(plan, T1)?.detail?.closed_exception).toBeUndefined();
    }
    const texts = () =>
      dirs.flatMap((d) => [homeText(d), readFileSync(planPath(d), "utf8")]);
    const before = texts();
    await sync();
    expect(texts()).toEqual(before);
  });

  test("a rejection and a step back made on purpose reach every copy", async () => {
    const { pc, mac, rog } = await fleet(
      planOf([
        task(1, { accepted: { words: "good", at: NOW } }),
        task(2, { status: "doing" }),
      ]),
    );
    await rejectItem(mac, T1);
    await moveItem(mac, T2, "block", { reason: "waits" });
    for (const [dir, name] of [
      [mac, "mac"],
      [rog, "rog"],
    ] as const)
      await syncWithHome(dir, folderSide(pc), opts(name));
    for (const dir of [pc, mac, rog]) {
      const p = readPlan(dir);
      expect(at(p, T1)?.accepted).toBeUndefined();
      expect(at(p, T1)?.status).toBe("doing");
      expect(at(p, T2)?.status).toBe("blocked");
      expect(at(p, T2)?.blocked_reason).toBe("waits");
    }
    expect(existsSync(planPath(pc))).toBe(true);
  });
});
