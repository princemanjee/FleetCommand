// Task P30.SS2.SH4.T18: three texts seen in the real window that said what was not true. (1) Red alert, "work is
// stopped", for a question whose Task is finished. (2) A Merge button on a Task that is done. (3) "0 running now" on a
// machine where agents run while automatic starts are off.
import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCharter } from "../src/charter.ts";
import { machineStates, planStarts } from "../src/director.ts";
import { allText } from "../src/screen-check-host.ts";
import {
  type RecordedElement,
  resetSharedStore,
  setExecHandler,
  setHomes,
  setRecordElements,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const lib = await load("lib.js");
const dec = await load("decisions.js");
const taskpanel = await load("taskpanel.js");
const limits = await load("limitsview.js");
const M = await load("limitsmodel.js");
const side = await load("sidebar.js");

const G = globalThis as Mod;
const theme = new Proxy({}, { get: () => "#777777" });
const cx = {
  spawn: (f: (c: unknown) => unknown) => void f(cx),
  notify: () => {},
  stop_propagation: () => {},
  timer: { after: () => {}, every: () => {} },
};
const said = (e: unknown) => allText(e as never).join("|");
const opsOf = (e: unknown) => (e as RecordedElement | null)?.__ops ?? [];
function byId(e: unknown, id: string, seen = new Set<unknown>()): unknown {
  if (Array.isArray(e)) {
    for (const x of e) {
      const hit = byId(x, id, seen);
      if (hit) return hit;
    }
    return undefined;
  }
  if (typeof e !== "function" || seen.has(e)) return undefined;
  seen.add(e);
  if (opsOf(e).some(([n, a]) => n === "id" && a[0] === id)) return e;
  for (const [, args] of opsOf(e)) {
    const hit = byId(args, id, seen);
    if (hit) return hit;
  }
  return undefined;
}

afterEach(() => {
  setRecordElements(false);
  setHomes({ home: null });
  setTerminalsList([]);
  G.__fvHere.m = null;
  lib.resetReads();
  lib.clearSpacedockCache();
});

describe("Decisions: no red alert for a question on a finished Task", () => {
  const level = (tasks: { id: string; status: string }[], ids: string[]) => {
    G.__fvDec3.raw = dec.bearingsToRaw({
      decisions: [
        {
          spacedock: "Dock",
          path: "/w/dock",
          holds: ids.map((id) => ({
            id: `${id}.D1`,
            origin: id,
            prompt: "Which way?",
            options: ["Left", "Right"],
            state: "open",
          })),
        },
      ],
    });
    G.__fvDec3.ver++;
    const got = dec.decisionsWaiting(
      [{ slug: "dock", name: "Dock", path: "/w/dock", tasks, agents: [] }],
      "all",
    );
    return { n: got.n, level: got.level, group: got.groups[0] };
  };

  it("a finished Task: the question waits, and no work is stopped", () => {
    const got = level([{ id: "t1", status: "done" }], ["t1"]);
    expect(got.n).toBe(1);
    expect(got.level).toBe("yellow");
    expect(got.group.stops).toBe(false);
  });

  it("an unfinished Task: red, as before", () => {
    expect(level([{ id: "t1", status: "doing" }], ["t1"]).level).toBe("red");
  });

  it("a finished and an unfinished one: red", () => {
    const tasks = [
      { id: "t1", status: "done" },
      { id: "t2", status: "doing" },
    ];
    expect(level(tasks, ["t1", "t2"]).level).toBe("red");
  });
});

describe("the Task panel: Merge on a done Task only while something is left to merge", () => {
  // `ahead`: the commits `berth diff` says the default branch does not have; null: the read fails.
  const panel = (status: string, ahead: number | null) => {
    const reads: string[][] = [];
    setExecHandler(
      async (_c, args = []) => {
        if (!args.includes("diff"))
          return { code: 0, stdout: "{}", stderr: "" };
        reads.push(args);
        return ahead === null
          ? { code: 1, stdout: "", stderr: "no" }
          : { code: 0, stdout: JSON.stringify({ ahead }), stderr: "" };
      },
      { raw: true },
    );
    setHomes({ home: "/Users/someone" });
    setRecordElements(true);
    lib.cacheSpacedocks([
      { slug: "dock", name: "dock", path: "/w/dock", fleet: "local" },
    ]);
    const task = {
      id: "t1",
      title: "Add the one file",
      status,
      accepted: "yes",
      worktree: { branch: "fleet/cmd/t1", path: "/w/dock/.fleet/t1" },
    };
    const project = {
      slug: "dock",
      name: "Dock",
      path: "/w/dock",
      tasks: [task],
    };
    const host: Mod = { tpProject: project, reload: () => {} };
    const draw = () =>
      taskpanel.taskPanel(host, theme, { slug: "dock", id: "t1" });
    const merge = async () => {
      draw();
      await Bun.sleep(20); // the branch is read
      return byId(draw(), "mp-tp-merge");
    };
    return { host, draw, merge, task, reads };
  };

  it("two minutes open: one read, of the count alone", async () => {
    const p = panel("done", 2);
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    try {
      for (let s = 0; s <= 120; s += 3) {
        p.draw();
        await Bun.sleep(1);
        now += 3000;
        lib.resetReads(); // no kept answer hides a second read
      }
    } finally {
      Date.now = real;
    }
    expect(p.reads.length).toBe(1);
    // Narrowed to a path no file has: the answer holds the count and no diff text.
    expect(p.reads[0]).toContain("--file");
  });

  it("read again after the branch or the status changed", async () => {
    const p = panel("done", 2);
    const look = async () => {
      lib.resetReads();
      await p.merge();
    };
    await look();
    Object.assign(p.task.worktree, { head: "abc1234" });
    await look();
    expect(p.reads.length).toBe(2);
    p.task.status = "review";
    await look();
    expect(p.reads.length).toBe(2);
    p.task.status = "done";
    await look();
    expect(p.reads.length).toBe(3);
  });

  it("done, the default branch lacks nothing of it: no button", async () => {
    const p = panel("done", 0);
    p.draw();
    await Bun.sleep(20);
    // The chat's look every 3 s draws again once the read came back.
    expect(taskpanel.taskNoteMoved(p.host)).toBe(true);
    expect(await p.merge()).toBeUndefined();
    expect(taskpanel.taskNoteMoved(p.host)).toBe(false);
  });

  it("done with commits not merged: the button is there", async () => {
    expect(await panel("done", 2).merge()).toBeDefined();
  });

  it("done, the branch cannot be read: the button stays", async () => {
    expect(await panel("done", null).merge()).toBeDefined();
  });

  it("in review: the button is there", async () => {
    expect(await panel("review", 2).merge()).toBeDefined();
  });
});

describe("the activity bar's tooltip", () => {
  // What the page publishes for one open question on a Task of this status, and the tooltip it gives.
  const tip = (status: string) => {
    setRecordElements(true);
    resetSharedStore();
    G.__fvDec3.raw = dec.bearingsToRaw({
      decisions: [
        {
          spacedock: "Dock",
          path: "/w/dock",
          holds: [
            {
              id: "t1.D1",
              origin: "t1",
              prompt: "Which way?",
              options: ["Left", "Right"],
              state: "open",
            },
          ],
        },
      ],
    });
    G.__fvDec3.ver++;
    const got = dec.decisionsWaiting(
      [
        {
          slug: "dock",
          name: "Dock",
          path: "/w/dock",
          tasks: [{ id: "t1", status }],
          agents: [],
        },
      ],
      "all",
    );
    sharedStore.set("mp.decisions", {
      n: got.n,
      level: got.level,
      ...(got.idle ? { idle: true } : {}),
    });
    const bar = side.Sidebar.prototype.activityBar.call(
      Object.create(side.Sidebar.prototype),
      theme,
      { kind: "decisions" },
    );
    const cell = byId(bar, "mp-act-decisions");
    return String(opsOf(cell).find(([n]) => n === "tooltip")?.[1][0]);
  };

  it("a finished Task's question: no work is stopped, and none is said to continue", () => {
    const text = tip("done");
    expect(text).toContain("1 waiting on you, no work is stopped");
    expect(text).not.toContain("work continues");
  });

  it("an unfinished Task's: work is stopped", () => {
    expect(tip("doing")).toContain("work is stopped");
  });
});

describe("the machine limits: this machine under the charter's other name for it", () => {
  const charter = parseCharter(`schema_version = 1

[director]
start = true
classes = ["claude-code"]

[director.caps]
claude-code = 15

[[director.machines]]
name = "mac"

[[director.machines]]
name = "rog"
`).director as NonNullable<ReturnType<typeof parseCharter>["director"]>;
  // The Director calls a Mac "macos"; the core lists only the other machines.
  const states = machineStates(charter, [], new Map(), "macos", new Map());

  it("is not said to be missing from the machine list, and one that is missing still is", () => {
    expect(states[0]?.unavailable).toBe(
      'is named "mac" in the charter and "macos" to the Director, so it gets nothing new',
    );
    expect(states[1]?.unavailable).toBe("is not in herdr-core's machine list");
  });

  it("starts stay as they were: nothing starts on either", () => {
    const { starts, skips } = planStarts({
      def: charter,
      machines: states,
      classTotals: {},
      tasks: [
        {
          spacedock: "s",
          root: "/r",
          id: "T1",
          title: "t",
          priority: "normal",
        },
      ],
      login: () => ({ signedIn: true, detail: "", at: "" }),
    });
    expect(starts).toEqual([]);
    expect(skips).toHaveLength(1);
  });
});

describe("the machine limits: the agents that run, with automatic starts off", () => {
  const term = (address: string, role: string) => ({
    address,
    name: `a-${address}`,
    state: "live",
    status: "working",
    argv: ["claude"],
    cwd: "/w",
    labels: { "fleet.class": "claude-code", "fleet.role": role },
  });

  it("counts them on this machine, though the Director's dry run counted none", async () => {
    setRecordElements(true);
    G.__fvHere.m = { name: "mac" };
    setTerminalsList([
      term("t1", "first-mate"),
      term("t2", "commander"),
      term("t3", "fighter"),
      term("rog/t1", "commander"),
    ]);
    const S = G.__fvLimits;
    S.show = M.showOf({ machines: [{ name: "mac" }, { name: "rog" }] });
    S.run = M.runningOf({
      machines: [
        { def: { name: "mac" }, running: { cloud: 0, local: 0 } },
        { def: { name: "rog" }, running: { cloud: 0, local: 0 } },
      ],
      idle: "no spacedock's [director] has start = true",
    });
    S.at = Date.now();
    await Bun.sleep(1); // the window's lists are read once per turn
    const card = said(limits.machineLimitsCard(theme, "mac", cx));
    expect(card).toContain("2 running now");
    expect(card).toContain("2 cloud agents");
    expect(said(limits.machineLimitsCard(theme, "rog", cx))).toContain(
      "1 cloud agent|",
    );
  });

  // Task P30.SS2.SH1.T14: the window check's made-up fleet showed "0 running now" with four agents running. A window
  // knows its machine by the live store's name before (or without) this machine's own reading.
  it("counts them where only the live store has named this machine", async () => {
    setRecordElements(true);
    G.__fvHere.m = null;
    lib.setLiveWho({ here: "mac" });
    setTerminalsList([term("t2", "commander"), term("t3", "fighter")]);
    const S = G.__fvLimits;
    S.show = M.showOf({ machines: [{ name: "mac" }] });
    S.run = M.runningOf({
      machines: [{ def: { name: "mac" }, running: { cloud: 0, local: 0 } }],
    });
    S.at = Date.now();
    await Bun.sleep(1);
    expect(said(limits.machineLimitsCard(theme, "mac", cx))).toContain(
      "2 running now",
    );
    lib.setLiveWho({ here: null });
  });
});
