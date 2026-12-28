// Task P30.SS1.SH1.T120: the status bar and the Dashboard show what `fleetctl limits --json` read, and say why a limit
// was not read instead of asking for a login nobody needs. The readings are made up.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  keepModState,
  resetSharedStore,
  resetWindowState,
  setExecHandler,
  setWindowState,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const url = (f: string) => pathToFileURL(joinPath(p, dir, f)).href;
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

let lib: Any;
let side: Any;
let limits: Any;
beforeAll(async () => {
  resetSharedStore();
  lib = await import(url("lib.js"));
  side = await import(url("sidebar.js"));
  limits = await import(url("limitstext.js"));
});
beforeEach(() => {
  resetSharedStore();
  lib.resetReads();
  fresh();
});
/** As in a window that just opened: no read made yet, no program running, the focus on it. */
function fresh() {
  Object.assign((globalThis as Any).__fvLimitsRead, {
    at: 0,
    busyAt: 0,
    since: 0,
    asked: false,
  });
  const slots = (globalThis as Any).__fvSlots2;
  slots.held.clear();
  slots.queue.length = 0;
  slots.same.clear();
  lib.resetFleetctlRate();
  resetWindowState();
}
afterAll(() => {
  setSystemTime();
  fresh();
  resetSharedStore();
  setExecHandler(null as Any);
});

const NOW = Date.now();
const at = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;
const week = (used: number) => ({
  used,
  left: 100 - used,
  resets_at: at(NOW + 2 * DAY),
});
const READ = {
  claude: {
    ok: true,
    five_hour: null,
    seven_day: week(84),
    models: [{ name: "Fable", ...week(90) }],
    at: at(NOW - 30_000),
  },
  codex: {
    ok: false,
    err: "Codex is signed in with an API key, which has no usage windows.",
  },
};

describe("the pages read the limits (P30.SS1.SH1.T120)", () => {
  const load = async () => {
    const jobs: Promise<unknown>[] = [];
    const cx = {
      notify: () => {},
      spawn: (f: (cx: Any) => Promise<unknown>) => jobs.push(f(cx)),
    };
    side.Sidebar.prototype.loadLimits.call({}, cx);
    await Promise.all(jobs);
  };

  it("asks fleetctl for them and shows what it read", async () => {
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args) => {
      calls.push((args ?? []).map(String));
      return { code: 0, stdout: JSON.stringify(READ), stderr: "" };
    });
    await load();
    expect(calls.filter((c) => c.includes("limits"))).toEqual([
      ["limits", "--json"],
    ]);
    const [claude, codex] = side
      .limitRows(NOW)
      .map((r: Any) => side.limitText(r, NOW));
    expect(claude.text).toBe("Claude week 16% left");
    expect(claude.tip).toContain("Fable week: 10% left");
    expect(codex.text).toBe("Codex limit: not read");
    expect(codex.tip).toContain("API key");
    expect(codex.signedOut).toBe(false);
  });

  it("reads nothing for demo data or another layout", async () => {
    const calls: unknown[] = [];
    setExecHandler(async (_cmd, args) => {
      calls.push(args);
      return { code: 0, stdout: JSON.stringify(READ), stderr: "" };
    });
    sharedStore.set("mp.demo", true);
    await load();
    sharedStore.delete("mp.demo");
    sharedStore.set("layout", "someone-elses");
    await load();
    expect(calls).toEqual([]);
    expect(sharedStore.get("mp.limits")).toBeUndefined();
  });

  it("a read that failed keeps the last figure, which says its age", async () => {
    const old = {
      ...READ,
      claude: { ...READ.claude, at: at(NOW - 3 * 3_600_000) },
    };
    sharedStore.set("mp.limits", old);
    setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
    await load();
    expect(side.limitText(side.limitRows(NOW)[0], NOW).text).toBe(
      "Claude week 16% left, read 3 h ago",
    );
  });
});

describe("when a window reads the limits (P30.SS1.SH1.T120)", () => {
  const T0 = Date.UTC(2031, 0, 6, 9, 0, 0);
  const SEC = 1000;
  const MIN = 60 * SEC;
  let reads: number[] = [];
  let now = T0;
  // Bun 1.4 shares the modules between the files of a run: no time of 2031 stays behind.
  let putBack = () => {};
  beforeAll(() => {
    putBack = keepModState();
  });
  afterAll(() => {
    setSystemTime();
    putBack();
  });
  beforeEach(() => {
    reads = [];
    now = T0;
    setSystemTime(new Date(now));
    setExecHandler(async (_cmd, args) => {
      if ((args ?? []).includes("limits")) reads.push((now - T0) / SEC);
      return { code: 0, stdout: JSON.stringify(READ), stderr: "" };
    });
  });
  /** The window's own turn, once a second, for `ms`. */
  const pass = async (ms: number) => {
    for (const end = now + ms; now < end; ) {
      now += SEC;
      setSystemTime(new Date(now));
      const jobs: Promise<unknown>[] = [];
      side.limitsTurn({
        notify: () => {},
        spawn: (f: (cx: Any) => Promise<unknown>) =>
          jobs.push(f({ notify() {} })),
      });
      await Promise.all(jobs);
    }
  };
  const look = (o: { active: boolean; visible?: boolean }) =>
    setWindowState({ buttons: false, platform: "darwin", ...o } as Any);
  const held = () =>
    (globalThis as Any).__fvSlots2.held as Map<unknown, number>;

  it("with the focus: about once a minute", async () => {
    await pass(5 * MIN);
    expect(reads).toEqual([1, 62, 123, 184, 245]);
  });

  it("starts only while no other program runs, so an urgent one is never the third", async () => {
    const other = {};
    held().set(other, now + 60 * MIN);
    await pass(20 * SEC);
    expect(reads).toEqual([]);
    held().delete(other);
    await pass(SEC);
    expect(reads).toEqual([21]);
  });

  it("after half a minute of waiting takes the free place beside one program, never a third", async () => {
    const [a, b] = [{}, {}];
    held().set(a, now + 60 * MIN);
    held().set(b, now + 60 * MIN);
    await pass(5 * MIN);
    expect(reads).toEqual([]);
    held().delete(b);
    await pass(SEC);
    expect(reads).toEqual([301]);
  });

  it("without the focus: every ten minutes, and at once when the focus is back", async () => {
    await pass(SEC);
    look({ active: false });
    await pass(9 * MIN);
    expect(reads).toEqual([1]);
    await pass(2 * MIN);
    expect(reads).toEqual([1, 601]);
    look({ active: true });
    await pass(SEC);
    expect(reads).toEqual([1, 601, 662]);
  });

  it("the focus back within the minute reads nothing yet", async () => {
    await pass(SEC);
    look({ active: false });
    await pass(20 * SEC);
    look({ active: true });
    await pass(20 * SEC);
    expect(reads).toEqual([1]);
  });

  it("a window that cannot be seen, or another layout, reads nothing", async () => {
    look({ active: false, visible: false });
    await pass(30 * MIN);
    expect(reads).toEqual([]);
    look({ active: true, visible: true });
    sharedStore.set("layout", "someone-elses");
    await pass(30 * MIN);
    expect(reads).toEqual([]);
    sharedStore.delete("layout");
    await pass(SEC);
    expect(reads).toHaveLength(1);
  });
});

describe("what the figures say (P30.SS1.SH1.T120)", () => {
  it("only a signed-out program asks for a login", () => {
    const out = limits.limitPanel(
      {
        claude: { ok: false, err: "Claude Code: no answer in 20 s." },
        codex: { ok: false, err: "Codex is not signed in.", signed_out: true },
      },
      { now: NOW },
    );
    expect(out.rows.map((r: Any) => r.text)).toEqual([
      "Claude limit: not read",
      "Codex log in",
    ]);
    expect(out.rows[0].tip).toContain("no answer in 20 s");
  });

  it("a figure whose age is not known is not shown as new", () => {
    sharedStore.set("mp.limits", {
      ...READ,
      claude: { ...READ.claude, at: null, undated: true },
      checked: NOW,
    });
    const f = side.limitText(side.limitRows(NOW)[0], NOW);
    expect(f.text).toBe("Claude week 16% left, age not known");
    expect(f.stale).toBe(true);
  });

  it("the Dashboard has a bar for each window", () => {
    expect(
      limits
        .limitPanel(READ, { now: NOW })
        .rows.map((r: Any) => r.label ?? r.text),
    ).toEqual(["Claude week", "Claude Fable week", "Codex limit: not read"]);
  });
});
