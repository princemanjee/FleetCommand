// Plan task 157: FleetView starts at most one fleetctl program per spacedock per refresh, measured.
// The whole mod runs here as the app runs it: main.js makes the sidebar, the center view, the
// conversation, the status bar and the header, with their real init() timers and render() calls,
// on a simulated clock. Every fleetctl program is a fake that takes simulated time to answer (and,
// for part of each run, answers slowly or fails). For every screen, ten simulated minutes are run
// and the programs started are counted the way the app was measured: starts in any minute, and
// the most alive at once.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  keepModState,
  resetSharedStore,
  resetWindowState,
  resetReadTextFileHandler,
  setExecHandler,
  setHomes,
  setNextCommand,
  setReadTextFileHandler,
  setWindowState,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const MIN = 60000;
const T0 = Date.UTC(2031, 0, 6, 9, 0, 0);
const LOCAL = ["alpha", "beta", "gamma"];
const REMOTE = ["delta", "epsilon"];

// ------------------------------------------------------------ the simulated clock
let now = T0;
let seq = 0;
const queue: { at: number; seq: number; fn: () => void }[] = [];
// A timer always lands at least 1 ms later (as the app's own timers do), so simulated time moves on.
let events = 0;
const later = (ms: number, fn: () => void) => {
  queue.push({
    at: now + (Number.isFinite(ms) ? Math.max(1, ms) : 1000),
    seq: seq++,
    fn,
  });
};
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
};
async function runUntil(t: number) {
  for (;;) {
    await settle();
    let k = -1;
    for (let i = 0; i < queue.length; i++) {
      const q = queue[i] as (typeof queue)[number];
      const best = queue[k];
      if (!best || q.at < best.at || (q.at === best.at && q.seq < best.seq))
        k = i;
    }
    const e = queue[k];
    if (!e || e.at > t) break;
    queue.splice(k, 1);
    events++;
    if (process.env.T157_DEBUG && events % 2000 === 0)
      console.log(
        `T157 debug: ${events} events, simulated ${((e.at - T0) / 1000).toFixed(1)} s, queue ${queue.length}`,
      );
    now = Math.max(now, e.at);
    setSystemTime(new Date(now));
    try {
      e.fn();
    } catch {}
  }
  now = t;
  setSystemTime(new Date(now));
  await settle();
}

// A Herdr cx on the simulated clock: timers, tasks and sleeps; everything else does nothing.
let renderWanted = false;
const handle = () => ({ focus() {}, is_focused: () => false, blur() {} });
function makeCx(): Mod {
  const base: Record<string, unknown> = {
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      const t = { done: false, cancel() {}, is_done: () => t.done };
      Promise.resolve()
        .then(() => f(cx))
        .catch(() => {})
        .finally(() => {
          t.done = true;
        });
      return t;
    },
    sleep: (ms: number) => new Promise<void>((r) => later(ms, r)),
    notify: () => {
      renderWanted = true;
    },
    focus_handle: handle,
    bind_keys: () => {},
    timer: {
      every: (ms: number, fn: (cx: unknown) => void) => {
        const t = { off: false };
        const tick = () => {
          if (t.off) return;
          later(ms, tick);
          fn(cx);
        };
        later(ms, tick);
        return {
          cancel: () => {
            t.off = true;
          },
        };
      },
      after: (ms: number, fn: (cx: unknown) => void) => {
        const t = { off: false };
        later(ms, () => {
          if (!t.off) fn(cx);
        });
        return {
          cancel: () => {
            t.off = true;
          },
        };
      },
    },
  };
  const cx: Mod = new Proxy(base, {
    get: (o, k) => (k in o ? o[k as string] : () => undefined),
  });
  return cx;
}

// ------------------------------------------------------------ the fake fleetctl
type Phase = "normal" | "slow" | "failing";
let phase: Phase = "normal";
let starts: { at: number; args: string[]; until: number }[] = [];
let alive = 0;
let peak = 0;
let overlapSame = 0;
const running = new Map<string, number>();
let home = "";
let appHome = "";
let failToggle = 0;

const item = (id: string, level: string, parent: string | null) => ({
  id,
  level,
  parent,
  title: id,
  status: level === "task" ? "todo" : "active",
  priority: "normal",
});
const PLAN = [
  item("E1", "epic", null),
  item("F1", "feature", "E1"),
  item("S1", "sprint", "F1"),
  item("T1", "task", "S1"),
  item("T2", "task", "S1"),
];
const rootOf = (fleet: string, name: string) =>
  fleet === "local" ? join(home, "repos", name) : `/remote/${name}`;
const listOf = (fleet: string) =>
  (fleet === "local" ? LOCAL : REMOTE).map((name) => ({
    name,
    path: rootOf(fleet, name),
    exists: true,
  }));
const snapshotOf = (fleet: string, name: string) => ({
  plan: PLAN,
  show: { name, path: rootOf(fleet, name), status: "active", berths: [] },
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: {},
  reservations: [],
  ...(fleet === "local" ? {} : { events: [] }),
});
const listing = {
  fleets: [
    { name: "local", local: true, version: "1", compatible: true },
    { name: "mac", local: false, version: "1", compatible: true },
  ],
  unreachable: [],
};
function answer(a: string[]): { code: number; stdout: string } {
  let fleet = "local";
  let w = a;
  if (w[0] === "--fleet") {
    fleet = String(w[1]);
    w = w.slice(2);
  }
  const opt = (k: string) => w[w.indexOf(k) + 1];
  const j = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v) });
  const two = `${w[0]} ${w[1]}`;
  if (two === "screen fleet") {
    const out: Record<string, unknown> = {
      fleets: listing,
      groups: ["local", "mac"].map((f) => ({
        fleet: f,
        ok: true,
        err: "",
        spacedocks: listOf(f),
        agents: [],
        bearings: { groups: [] },
      })),
      sectors: { machines: [] },
      here: { name: "this-pc", host: "this-pc", os: "Windows" },
      home: { home },
      supervisor: { updated: "", status: {}, actions: [] },
      secrets: [],
      stats: {
        cpu: { usagePercent: 5 },
        memory: { usedBytes: 1, totalBytes: 2 },
        disk: { usedBytes: 1, totalBytes: 2 },
      },
    };
    if (w.includes("--snapshots"))
      out.snapshots = {
        local: Object.fromEntries(
          LOCAL.map((n) => [n, snapshotOf("local", n)]),
        ),
        mac: Object.fromEntries(REMOTE.map((n) => [n, snapshotOf("mac", n)])),
      };
    return j(out);
  }
  if (two === "screen snapshot")
    return j(snapshotOf(fleet, String(opt("--name"))));
  if (two === "screen activity") {
    writeFileSync(String(w[3]), "");
    return { code: 0, stdout: "" };
  }
  if (two === "screen events") return j([]);
  // What an older FleetView asks one command at a time.
  if (two === "fleet ls") return j(listing);
  if (two === "fleet home") return j({ home });
  if (two === "spacedock ls") return j(listOf(fleet));
  if (two === "spacedock show") return j(snapshotOf(fleet, String(w[2])).show);
  if (two === "sector here") return j({ name: "this-pc", host: "this-pc" });
  if (two === "sector ls") return j({ machines: [] });
  if (two === "plan list" || two === "task list") return j(PLAN);
  if (two === "plan health" || w[0] === "bearings") return j({});
  if (two === "watch supervisor") return j({ updated: "", status: {} });
  if (w[0] === "stats")
    return j({
      cpu: { usagePercent: 5 },
      memory: { usedBytes: 1, totalBytes: 2 },
    });
  if (w[0] === "usage") return j({ days: [], folders: [] });
  return j([]);
}
const durationOf = (a: string[]) => {
  const heavy = a.includes("screen") || a.includes("plan");
  if (phase === "slow") return heavy ? 6000 : 3000;
  return heavy ? 400 : 150;
};
async function fakeExec(command: string, args: string[] = []) {
  if (command !== "fleetctl") return { code: 1, stdout: "", stderr: "" };
  const a = args.map(String);
  const key = JSON.stringify(a);
  if ((running.get(key) ?? 0) > 0 && !a.includes("activity")) overlapSame++;
  running.set(key, (running.get(key) ?? 0) + 1);
  alive++;
  peak = Math.max(peak, alive);
  const dur = durationOf(a);
  starts.push({ at: now, args: a, until: now + dur });
  await new Promise<void>((r) => later(dur, r));
  alive--;
  running.set(key, (running.get(key) ?? 1) - 1);
  if (phase === "failing" && failToggle++ % 2 === 0)
    return { code: 1, stdout: "", stderr: "fleetctl: it failed" };
  const r = answer(a);
  return { ...r, stderr: "" };
}

// ------------------------------------------------------------ the app
const ROLES = ["status", "sidebar", "view", "chat", "header", "tabs", "lights"];
let Main: Mod;
const MAIN = pathToFileURL(
  join(import.meta.dir, "..", "mods", "fleet-view", "main.js"),
).href;
let lib: Mod;
let spend: Mod;
let views: Mod[] = [];
function startApp() {
  views = ROLES.map((role) => {
    const v = new Main();
    try {
      v.init({ role }, makeCx());
    } catch {}
    return v;
  });
  later(1000, function render() {
    later(1000, render);
    if (!renderWanted) return;
    renderWanted = false;
    for (const v of views) {
      try {
        v.render(makeCx());
      } catch {}
    }
  });
}
/**
 * A read of the Activity page works on real files before it starts its program, and the simulated clock does not wait for
 * those: on a busy PC one begun before the layout was hidden started its program "minutes" after it (task
 * P30.SS1.SH1.T132). This waits, on the real clock, until a read that has begun has its program.
 */
async function activityAtItsProgram() {
  const act = (globalThis as Mod).__fvActivity;
  const from = performance.now();
  const started = () =>
    starts.some((s) => s.args.includes("activity") && s.at >= act.busy);
  while (act?.busy && !started() && performance.now() - from < 5000)
    await new Promise((r) => setTimeout(r, 2));
}
function freshState() {
  queue.length = 0; // the old app's timers go with it
  starts = [];
  alive = 0;
  peak = 0;
  overlapSame = 0;
  running.clear();
  phase = "normal";
  lib.resetStore?.();
  lib.resetReads?.();
  lib.resetFleetctlRate?.();
  lib.resetAlivePeak?.();
  lib.resetFleetctl?.();
  lib.resetFleetHome?.();
  lib.clearSpacedockCache?.();
  spend.forgetKeptMoney();
  for (const slots of [
    (globalThis as Mod).__fvSlots,
    (globalThis as Mod).__fvSlots2,
  ]) {
    if (!slots) continue;
    slots.alive = 0;
    slots.held?.clear?.();
    slots.queue.length = 0;
    slots.same?.clear?.();
  }
  const act = (globalThis as Mod).__fvActivity;
  if (act) {
    act.busy = 0;
    act.startAt = 0;
    act.dur = 0;
    act.quietAt = 0;
  }
}

/**
 * How many programs a minute are started between `from` and `to`. Each command is taken by itself, and each of its starts
 * is spread over the time since the one before, so a start just inside or outside an edge counts for the part of its wait
 * that lies inside. Counted whole, a read made every 5 minutes, or a 40 s one a second over the edge, decided which of two
 * times had more, and the same code gave 6.7, 7.0 or 7.3 beside 6.7 (task P30.SS1.SH1.T122).
 */
function paceOf(
  list: { at: number; args: string[] }[],
  from: number,
  to: number,
): number {
  const byCommand = new Map<string, number[]>();
  for (const s of list) {
    const k = JSON.stringify(s.args);
    byCommand.set(k, [...(byCommand.get(k) ?? []), s.at]);
  }
  let n = 0;
  for (const at of byCommand.values()) {
    let wait = 0; // the last wait that ended before `to`
    let last: number | undefined;
    for (const t of at) {
      if (t >= to) break;
      if (last === undefined) n += t >= from ? 1 : 0;
      else {
        wait = t - last;
        n += Math.max(0, t - Math.max(last, from)) / wait;
      }
      last = t;
    }
    // The wait that goes on past `to`: what starts after it belongs to another time, so it can only make it longer.
    const next = at.find((t) => t >= to);
    if (last === undefined || (wait === 0 && next === undefined)) continue;
    n +=
      (to - Math.max(last, from)) /
      Math.max(wait, next === undefined ? 0 : next - last, to - last);
  }
  return n / ((to - from) / MIN);
}

// What one screen does in ten simulated minutes: 0-4 min fleetctl answers at once, 4-7 min it is
// slow (3-6 s a program), 7-10 min every other program fails.
async function tenMinutes(shared: Record<string, unknown>) {
  freshState();
  resetSharedStore();
  sharedStore.set("layout", "fleet-view");
  sharedStore.set("mp.splashDone", true);
  sharedStore.set("mp.expanded", [
    ...LOCAL.map((n) => `local:${n}`),
    ...REMOTE.map((n) => `mac:${n}`),
  ]);
  for (const [k, v] of Object.entries(shared)) sharedStore.set(k, v);
  const start = now;
  startApp();
  await runUntil(start + 4 * MIN);
  phase = "slow";
  await runUntil(start + 7 * MIN);
  phase = "failing";
  await runUntil(start + 10 * MIN);
  phase = "normal";
  const inMinute = (from: number) =>
    starts.filter((s) => s.at >= from && s.at < from + MIN).length;
  // Every minute after the first (the first one loads everything once).
  let most = 0;
  for (let t = start + MIN; t + MIN <= start + 10 * MIN; t += 5000)
    most = Math.max(most, inMinute(t));
  const pace = (a: number, b: number) =>
    paceOf(starts, start + a * MIN, start + b * MIN);
  return {
    most,
    peak,
    overlapSame,
    normal: pace(1, 4),
    slow: pace(4, 7),
    failing: pace(7, 10),
    total: starts.length,
    by: Object.entries(
      starts.reduce<Record<string, number>>((m, s) => {
        const w = s.args[0] === "--fleet" ? s.args.slice(2) : s.args;
        const k = w.slice(0, 2).join(" ");
        m[k] = (m[k] ?? 0) + 1;
        return m;
      }, {}),
    )
      .sort((x, y) => y[1] - x[1])
      .slice(0, 6)
      .map(([k, n]) => `${k} x${n}`)
      .join(", "),
  };
}

const project = (slug: string, tab: string) => ({
  "mp.view": { kind: "project", slug, tab },
  "mp.project": slug,
  "mp.center": "mp-view",
});
const SCREENS: [string, Record<string, unknown>][] = [
  [
    "terminal page (sidebar only)",
    { ...project("local:alpha", "overview"), "mp.center": "mp-terms" },
  ],
  ["map", { "mp.view": { kind: "map" }, "mp.center": "mp-view" }],
  ["dashboard", { "mp.view": { kind: "dashboard" }, "mp.center": "mp-view" }],
  ...["local:alpha", "local:beta", "mac:delta"].flatMap((slug) =>
    ["overview", "tasks", "plan", "machines", "agents", "activity"].map(
      (tab) =>
        [`${slug} ${tab}`, project(slug, tab)] as [
          string,
          Record<string, unknown>,
        ],
    ),
  ),
];

describe("FleetView fleetctl starts in the running app (plan task 157)", () => {
  let base: string;
  let putBack: () => void = () => {};
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "fleetview-t157-"));
    home = join(base, "fleet-home");
    appHome = join(base, "app");
    mkdirSync(join(home, "screen", "projects"), { recursive: true });
    mkdirSync(join(appHome, "mods", "fleet-view", ".gen"), { recursive: true });
    for (const n of LOCAL)
      mkdirSync(join(home, "repos", n), { recursive: true });
    lib = await import(
      pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"))
        .href
    );
    spend = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "spendview.js"),
      ).href
    );
    // Under an address of its own (Herdr too loads main.js?v=N): Bun kept this file's main.js for the next test file,
    // whose views then read this file's mock and not their own (task P30.SS1.SH1.T44).
    Main = (await import(`${MAIN}?t157`)).default;
    // Once the mod is loaded (on the real clock) and before anything of it runs.
    putBack = keepModState();
    // A line an earlier test file left undelivered is sent and copied again on the timer lent here, and each try is a start.
    const keep = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "ownerkeep.js"),
      ).href
    );
    keep.setBackupForTest(null);
    setHomes({ home: base, appHome });
    setReadTextFileHandler(async () => null);
    setNextCommand(() => new Promise(() => {})); // no command comes while the screens run
    resetWindowState();
    setSystemTime(new Date(now));
    setExecHandler(fakeExec, { raw: true });
  });
  afterAll(async () => {
    queue.length = 0;
    await settle();
    setSystemTime();
    putBack();
    rmSync(base, { recursive: true, force: true });
    resetReadTextFileHandler();
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  });

  it("the pace of a time does not depend on where its edges fall, and shows a command started more often", () => {
    const every = (secs: number, first: number, args: string[]) =>
      Array.from({ length: Math.floor((600 - first) / secs) + 1 }, (_, i) => ({
        at: (first + i * secs) * 1000,
        args,
      }));
    for (let first = 0; first < 40; first++) {
      const list = [
        ...every(40, first, ["spend"]),
        ...every(300, first, ["usage"]),
      ];
      for (const [a, b] of [
        [1, 4],
        [4, 7],
      ] as const)
        expect(paceOf(list, a * MIN, b * MIN)).toBeCloseTo(1.5 + 0.2, 6);
    }
    // Twice as often from the fourth minute on: seen, in that time only.
    const more = [
      ...every(40, 0, ["spend"]).filter((s) => s.at < 4 * MIN),
      ...every(20, 240, ["spend"]),
    ];
    expect(paceOf(more, MIN, 4 * MIN)).toBeCloseTo(1.5, 6);
    expect(paceOf(more, 4 * MIN, 7 * MIN)).toBeCloseTo(3, 6);
    // A command never asked before counts whole.
    const fresh = [{ at: 5 * MIN, args: ["new"] }];
    expect(paceOf(fresh, 4 * MIN, 7 * MIN)).toBeCloseTo(1 / 3, 6);
  });

  for (const [name, shared] of SCREENS) {
    it(`${name}: at most 12 starts in any minute and 2 alive, slow or failing`, async () => {
      const r = await tenMinutes(shared);
      console.log(
        `T157 ${name}: most in a minute ${r.most}, per minute normal ${r.normal.toFixed(1)} slow ${r.slow.toFixed(1)} failing ${r.failing.toFixed(1)}, alive at once ${r.peak}, ${r.total} in 10 min (${r.by})`,
      );
      // The Dashboard has room to spare: at 12 of 12 one late start on a busy machine stopped a merge (task P30.SS2.SH4.T6).
      expect(r.most).toBeLessThanOrEqual(name === "dashboard" ? 10 : 12);
      expect(r.peak).toBeLessThanOrEqual(2);
      expect(r.overlapSame).toBe(0); // a read already running is never started again beside it
      // A slow fleetctl is waited for: it never makes more programs start.
      expect(r.slow).toBeLessThanOrEqual(r.normal);
      expect(r.failing).toBeLessThanOrEqual(12);
    }, 300000);
  }

  // Plan task 159: an unfocused window is often still in view, so it keeps refreshing, at a quarter of the pace
  // (a few programs in 5 minutes); another layout shown starts nothing.
  it("an unfocused window refreshes slowly and another layout starts nothing, once the first answers are in", async () => {
    for (const hide of ["window", "layout"]) {
      freshState();
      resetSharedStore();
      sharedStore.set("layout", "fleet-view");
      for (const [k, v] of Object.entries(project("local:alpha", "tasks")))
        sharedStore.set(k, v);
      const start = now;
      startApp();
      await runUntil(start + MIN);
      await activityAtItsProgram();
      if (hide === "window")
        setWindowState({ buttons: false, active: false, platform: "win32" });
      else sharedStore.set("layout", "main");
      const before = starts.length;
      await runUntil(start + 6 * MIN);
      const during = starts
        .slice(before)
        .filter((s) => s.at >= start + MIN + 5000);
      resetWindowState();
      sharedStore.set("layout", "fleet-view");
      console.log(
        `T157 hidden ${hide}: ${during.length} starts in 5 min ${during.map((d) => d.args.slice(0, 2).join(" ")).join(", ")}`,
      );
      if (hide === "window") {
        expect(during.length).toBeGreaterThan(0);
        expect(during.length).toBeLessThanOrEqual(10);
      } else expect(during.length).toBe(0);
    }
  }, 300000);

  it("a reload while programs run never leaves later calls waiting for ever", async () => {
    freshState();
    resetSharedStore();
    sharedStore.set("layout", "fleet-view");
    for (const [k, v] of Object.entries(project("local:alpha", "overview")))
      sharedStore.set(k, v);
    const start = now;
    phase = "slow"; // programs take seconds, so a reload finds some running
    startApp();
    await runUntil(start + 2 * MIN);
    // Reload at a moment a program is running.
    while (!starts.some((s) => s.until > now) && now < start + 5 * MIN)
      await runUntil(now + 250);
    const running = starts.filter((s) => s.until > now).length;
    // The reload: the old build's tasks go, and the answers its running programs would have had never arrive.
    queue.length = 0;
    phase = "normal";
    startApp();
    await runUntil(start + 12 * MIN);
    const lastMinutes = starts.filter((s) => s.at >= start + 8 * MIN).length;
    console.log(
      `T157 reload with ${running} programs running: ${lastMinutes} starts in the last 4 minutes`,
    );
    expect(running).toBeGreaterThan(0);
    expect(lastMinutes).toBeGreaterThan(0); // fleetctl is still asked: the old build's slots were taken back
    expect(lastMinutes).toBeLessThanOrEqual(4 * 12);
  }, 300000);

  it("a reload leaves no timer of the old build running", async () => {
    freshState();
    resetSharedStore();
    sharedStore.set("layout", "fleet-view");
    for (const [k, v] of Object.entries(project("local:alpha", "overview")))
      sharedStore.set(k, v);
    const start = now;
    startApp();
    await runUntil(start + 2 * MIN);
    // The app reloads the mod in place: every copy is made again, the old ones' timers stay queued.
    startApp();
    startApp();
    await runUntil(start + 4 * MIN);
    const lastMinute = starts.filter((s) => s.at >= start + 3 * MIN).length;
    console.log(
      `T157 after two reloads: ${lastMinute} starts in the last minute`,
    );
    expect(lastMinute).toBeLessThanOrEqual(12);
    expect(peak).toBeLessThanOrEqual(2);
  }, 300000);
});

// Task P30.SS1.SH1.T42: the files after this one in the same Bun process share the mod's state. The timer this file's
// sidebar lent, last ticked in 2031, held each step of the owner-input backup for a second, and the chat's tests failed.
describe("after the simulated app, the next test file finds the mod as it was", () => {
  it("has the real clock, no lent timer, no time from the simulated clock and a fleetctl that answers", async () => {
    const g = globalThis as Mod;
    expect(Date.now()).toBeLessThan(T0);
    expect(g.__fvTimer?.pumpedAt ?? 0).toBeLessThan(T0);
    const ahead: string[] = [];
    const seen = new Set<unknown>();
    const look = (v: unknown, path: string) => {
      if (typeof v === "number" && v >= T0 && v <= now) ahead.push(path);
      if (!v || typeof v !== "object" || seen.has(v)) return;
      seen.add(v);
      if (v instanceof Map || v instanceof Set)
        for (const [k, x] of v.entries()) look(x, `${path}.${String(k)}`);
      else for (const [k, x] of Object.entries(v)) look(x, `${path}.${k}`);
    };
    // The modules' own exports (__fvModNs: the demo's sample dates) are not state.
    for (const k of Object.keys(g))
      if (k.startsWith("__fv") && k !== "__fvModNs") look(g[k], k);
    expect(ahead).toEqual([]);
    const answered = await Promise.race([
      lib
        .freeTask(() => lib.fleetctlUrgent("local", ["fleet", "home"]))
        .then(() => "answered"),
      new Promise((r) => setTimeout(() => r("still waiting"), 900)),
    ]);
    expect(answered).toBe("answered");
  });
});
