// Task P30.SS2.SH6.T1 (ticket H1): machine figures are filled in. Network was a dash on every machine but the demo's,
// a probe that failed once wiped a machine's CPU, the Metrics tab drew one flat line, and a tile not read showed "–".
// Every machine and program here is made up.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
// @ts-expect-error plain JS module of the FleetView mod
const lib: Any = await import("../mods/fleet-view/lib.js");
// @ts-expect-error plain JS module of the FleetView mod
const status: Any = await import("../mods/fleet-view/status.js");
// @ts-expect-error plain JS module of the FleetView mod
const vm: Any = await import("../mods/fleet-view/vmview.js");

const wait = () => new Promise<void>((r) => setTimeout(r, 10));
const pending: Promise<unknown>[] = [];
const cx: Any = {
  spawn: (f: Any) => void pending.push(Promise.resolve(f(cx))),
  timer: { after: () => {}, every: () => ({ cancel() {} }) },
  notify: () => {},
};
const settle = async () => {
  await Promise.all(pending.splice(0));
  await wait();
};
const GOOD = {
  ok: true,
  cpu: 12,
  rx: null,
  tx: null,
  ram: 40,
  memTotal: 100,
  memUsed: 40,
  disk: 50,
  diskTotal: 200,
  diskUsed: 100,
  os: "Ubuntu 24.04",
  cores: 4,
  uptime: 3600,
};
const answer = (stdout: string) => async () => ({
  code: 0,
  stdout,
  stderr: "",
});
const TWO_READINGS = "net 1000 2000\nnet 4000 2500\n";

let restore = () => {};
beforeEach(() => {
  restore = mock.keepModState();
  (globalThis as Any).__fvNet?.clear();
  mock.sharedStore.delete("mp.vmstats");
});
afterEach(() => {
  mock.sharedStore.delete("mp.vmstats");
  restore();
});

describe("Network is measured where it can be", () => {
  test("this computer and a container are read from two counters a second apart", async () => {
    const asked: Any[] = [];
    const run = async (cmd: string, args: string[], o: Any) => {
      asked.push([cmd, o.on, args.join(" ").includes("sleep 1")]);
      return (await answer(TWO_READINGS)()) as Any;
    };
    expect(await status.readNet(run, { name: "here", local: true })).toEqual({
      rx: 3000,
      tx: 500,
    });
    await status.readNet(run, { name: "box", herdr: true });
    expect(asked).toEqual([
      ["sh", undefined, true],
      ["sh", "box", true],
    ]);
  });

  test("a machine that cannot be measured has no Network", async () => {
    const none = async () => {
      throw new Error("cannot start sh: program not found");
    };
    expect(await status.readNet(none, { name: "pc", herdr: true })).toBeNull();
    const m = { name: "pc", herdr: true };
    expect(status.netOf(m, { ...GOOD }, cx, none).state).toBe("reading");
    await settle();
    expect(status.netOf(m, { ...GOOD }, cx, none).state).toBe("none");
    expect(status.netOf(m, { ...GOOD, os: "Windows 11" }, cx, none).state).toBe(
      "none",
    );
  });

  test("the page is drawn again when the next reading is due", async () => {
    const due: number[] = [];
    const page = { ...cx, timer: { after: (ms: number) => due.push(ms) } };
    const spawning = {
      ...page,
      spawn: (f: Any) => void pending.push(Promise.resolve(f(page))),
    };
    status.netOf(
      { name: "here", local: true },
      GOOD,
      spawning,
      answer(TWO_READINGS),
    );
    await settle();
    expect(due).toEqual([15000]);
  });

  test("a reading is kept for the tile and the line", async () => {
    const m = { name: "here", local: true };
    const run = answer(TWO_READINGS);
    status.netOf(m, GOOD, cx, run);
    await settle();
    expect(status.netOf(m, GOOD, cx, run)).toMatchObject({
      state: "ok",
      rx: 3000,
      tx: 500,
      history: [3500],
    });
  });
});

describe("a machine's figures and their history", () => {
  const bar = () => {
    const b = new status.Status();
    Object.assign(b, { stats: {}, history: {}, machines: [] });
    return b;
  };

  test("one failed probe does not take the CPU away; a minute of them does", () => {
    const b = bar();
    const m = { name: "box", herdr: true };
    b.put(m, GOOD, 1_000);
    b.put(m, { ok: false, err: "timed out" }, 16_000);
    expect(b.stats.box).toMatchObject({ ok: true, cpu: 12 });
    b.put(m, { ok: false, err: "timed out" }, 120_000);
    expect(b.stats.box).toMatchObject({ ok: false, err: "timed out" });
  });

  test("CPU, memory, disk and network are each kept over time", () => {
    const b = bar();
    const m = { name: "box", herdr: true };
    b.put(m, GOOD, 1_000);
    b.put(m, { ...GOOD, cpu: 30, ram: 41, disk: 51, rx: 5, tx: 6 }, 16_000);
    expect(b.stats.box).toMatchObject({
      cpuHistory: [12, 30],
      ramHistory: [40, 41],
      diskHistory: [50, 51],
      netHistory: [11],
      since: 1_000,
    });
  });
});

describe("the status bar's limits", () => {
  const cells = () => {
    const b = new status.Status();
    Object.assign(b, {
      machines: [],
      projects: [],
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    return b
      .items({ dim: "", accent: "", foreground: "" })
      .filter((i: Any) => String(i.id).startsWith("lim-"))
      .map((i: Any) => i.text);
  };

  test("say reading only while they are read, and are left out when unknown", () => {
    const G = globalThis as Any;
    const before = G.__fvLimitsRead;
    try {
      mock.sharedStore.delete("mp.limits");
      G.__fvLimitsRead = { busyAt: 0 };
      expect(cells()).toEqual([]);
      G.__fvLimitsRead = { busyAt: Date.now() };
      expect(cells()).toEqual([
        "Claude limit: reading…",
        "Codex limit: reading…",
      ]);
      mock.sharedStore.set("mp.limits", {
        claude: { ok: false, err: "no answer" },
        codex: { ok: false, err: "no answer" },
      });
      expect(cells()).toEqual([]);
    } finally {
      G.__fvLimitsRead = before;
      mock.sharedStore.delete("mp.limits");
    }
  });
});

/** The words one tab of a machine's page draws. */
function page(st: Any, tab: string, m: Any = {}) {
  const machine = {
    name: "box",
    herdr: true,
    state: "connected",
    user: "u",
    ...m,
  };
  if (st) mock.sharedStore.set("mp.vmstats", { box: st });
  const ws = {
    machines: [machine],
    projects: [],
    contentW: () => 1200,
    width: 1200,
    metaRow: (_t: unknown, k: string, v: string) => `${k}: ${v}`,
  };
  lib.resetStore();
  mock.setRecordElements(true);
  try {
    const words: string[] = [];
    const seen = new Set();
    const walk = (e: Any) => {
      if (typeof e === "string") words.push(e);
      if (!e || typeof e === "string" || seen.has(e)) return;
      seen.add(e);
      for (const [n, a] of e.__ops ?? [])
        if (n === "child") walk(a[0]);
        else if (n === "children") a[0].forEach(walk);
    };
    walk(vm.vmView(ws, {}, { kind: "vm", name: "box", tab }, {}));
    return words;
  } finally {
    mock.setRecordElements(false);
  }
}

describe("the machine's page", () => {
  test("a Windows machine has no Network tile and no dash", () => {
    const words = page({ ...GOOD, os: "Windows 11" }, "overview");
    expect(words).toContain("CPU");
    expect(words).not.toContain("Network");
    expect(words.filter((w) => w.includes("–"))).toEqual([]);
  });

  test("a machine not read yet says it is being read, never a dash", () => {
    const words = page(undefined, "overview");
    expect(words).toContain("…");
    expect(words.filter((w) => w.includes("–"))).toEqual([]);
    expect(words.join("|")).not.toContain("Uptime");
  });

  test("Metrics draws a line for each figure once there are two readings", () => {
    const one = page(
      { ...GOOD, cpuHistory: [12], since: Date.now() },
      "metrics",
    );
    expect(one.join("|")).toContain("the line starts with the second reading");
    const two = page(
      {
        ...GOOD,
        rx: 10,
        tx: 20,
        cpuHistory: [12, 20],
        ramHistory: [40, 42],
        diskHistory: [50, 50],
        netHistory: [30, 40],
        since: Date.now() - 180_000,
      },
      "metrics",
    );
    for (const title of ["CPU", "Memory", "Disk", "Network"])
      expect(two).toContain(title);
    expect(two.join("|")).not.toContain("second reading");
    expect(two.filter((w) => w === "over the last 3 min")).toHaveLength(4);
  });
});
