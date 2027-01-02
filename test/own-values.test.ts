// Task P30.SS1.SH1.T32: with the machine that holds the live store off the network, this machine's own decisions, tasks and
// agents come from its own records (`fleetctl screen own`, mods/fleet-view/ownread.js), values of other machines keep their
// age, a machine not heard from is not online, and no old number reads as a current one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeDecisionFile } from "../src/decision-files.ts";
import type { CoreLook } from "../src/livestore-agents.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { type OwnHead, ownAnswer, runScreenOwn } from "../src/own-values.ts";
import { clientOf, FakeStore } from "./fake-live-store.ts";
import { sharedStore } from "./herdr-mod-mock.ts";
import { WHOLE_PAGE } from "./whole-page.ts";

// @ts-expect-error plain JS module of the FleetView mod
const own: any = await import("../mods/fleet-view/ownread.js");
// @ts-expect-error plain JS module of the FleetView mod
const cache: any = await import("../mods/fleet-view/pagecache.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const lib: any = await import("../mods/fleet-view/lib.js");
// @ts-expect-error plain JS module of the FleetView mod
const pages: any = await import("../mods/fleet-view/livepages.js");
// @ts-expect-error plain JS module of the FleetView mod
const read: any = await import("../mods/fleet-view/livestore-read.js");
// @ts-expect-error plain JS module of the FleetView mod
const decisions: any = await import("../mods/fleet-view/decisions.js");

const T0 = Date.parse("2026-12-24T16:00:00.000Z");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fleet home joined as `pc`, with the spacedocks named, each with a plan of `tasks`. */
function rig(docks: Record<string, string[]> = { FC: ["P1.T1", "P1.T2"] }) {
  const root = mkdtempSync(join(tmpdir(), "own-values-"));
  dirs.push(root);
  const home = join(root, "home");
  mkdirSync(home);
  writeJoin(home, {
    machine: "pc",
    hub: "mac",
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: 1,
    joinedAt: "2026-12-20T00:00:00.000Z",
  });
  const list = Object.keys(docks).map((name) => ({
    name,
    path: join(root, name),
  }));
  let seq = 0;
  const holds: Record<string, Record<string, object>> = {};
  const plan = (name: string, tasks: string[] = docks[name] ?? []) => {
    docks[name] = tasks;
    writeFileSync(
      join(root, name, ".fleet", "ledger", "plan.json"),
      JSON.stringify({
        title: name,
        project: name,
        items: [
          ...tasks.map((id) => ({
            id,
            type: "task",
            title: `task ${id}`,
            status: "backlog",
          })),
          ...Object.entries(holds[name] ?? {}).map(([id, hold]) => ({
            id,
            type: "decision",
            title: `question ${id}`,
            status: "blocked",
            hold,
          })),
        ],
      }),
    );
  };
  for (const [name, tasks] of Object.entries(docks)) {
    mkdirSync(join(root, name, ".fleet", "ledger"), { recursive: true });
    plan(name, tasks);
  }
  const line = (name: string, kind: string, data: object) => {
    seq++;
    appendFileSync(
      join(root, name, ".fleet", "ledger", "events.jsonl"),
      `${JSON.stringify({ v: 1, id: `rec-${seq}`, ts: new Date(T0 - 60_000 + seq * 1000).toISOString(), kind, actor: "cmd", data })}\n`,
    );
  };
  const put = (name: string, id: string, hold: object) => {
    holds[name] = { ...holds[name], [id]: hold };
    plan(name);
  };
  const open = (id: string) => ({
    state: "open",
    prompt: `question ${id}`,
    options: ["Yes", "No"],
    at: new Date(T0 - 60_000).toISOString(),
  });
  const hold = (name: string, id: string) => put(name, id, open(id));
  const answer = (name: string, id: string) =>
    put(name, id, {
      ...open(id),
      state: "answered",
      answer: {
        option: "Yes",
        words: "Yes",
        at: new Date(T0 - 30_000).toISOString(),
      },
    });
  return { root, home, docks: () => list, plan, line, hold, answer };
}
type Rig = ReturnType<typeof rig>;

const quiet: CoreLook = { agents: [], machines: [] };
const parse = (text: string) => {
  const lines = text.split("\n");
  expect(lines[0]).toBe("FVOWN1");
  return {
    head: JSON.parse(lines[1] as string) as OwnHead,
    rows: lines.slice(2).map((l) => JSON.parse(l) as [string, string, any?]),
  };
};
const ask = async (
  r: Rig,
  o: {
    after?: string;
    view?: string;
    look?: CoreLook;
    chars?: number;
    now?: number;
  } = {},
) =>
  parse(
    await ownAnswer(
      { fleetHome: r.home, id: "w1", after: o.after, view: o.view },
      {
        look: async () => o.look ?? quiet,
        spacedocks: r.docks,
        now: () => o.now ?? T0,
        chars: o.chars,
      },
    ),
  );

describe("fleetctl screen own", () => {
  test("gives this machine's open decisions of every project, and the tasks of the project in view only", async () => {
    const r = rig({ FC: ["P1.T1"], Other: ["P9.T9"] });
    r.hold("FC", "P1.T1.D1");
    r.hold("Other", "P9.T9.D1");
    const { head, rows } = await ask(r, { view: "FC" });
    expect(head).toMatchObject({
      full: true,
      more: false,
      machine: "pc",
      view: "FC",
      terminals: true,
    });
    const keys = rows.map(([b, k]) => `${b}/${k}`);
    expect(keys).toContain("decisions/pc.FC.P1.T1.D1");
    expect(keys).toContain("decisions/pc.Other.P9.T9.D1");
    expect(keys).toContain("tasks/pc.FC.P1.T1");
    expect(keys).not.toContain("tasks/pc.Other.P9.T9");
    expect(keys).toContain("spacedocks/pc.Other.summary");
  });

  test("the next answer holds only what changed: an unchanged one is empty, an answered decision comes at once", async () => {
    const r = rig();
    r.hold("FC", "P1.T1.D1");
    const a = await ask(r, { view: "FC" });
    const b = await ask(r, { view: "FC", after: a.head.rev, now: T0 + 3000 });
    expect(b.head.full).toBe(false);
    expect(b.rows).toEqual([]);
    r.answer("FC", "P1.T1.D1");
    const c = await ask(r, { view: "FC", after: b.head.rev, now: T0 + 6000 });
    const d = c.rows.find(([, k]) => k === "pc.FC.P1.T1.D1");
    expect(d?.[2]?.answer).toBeTruthy();
    expect(c.rows.some(([, k]) => k === "pc.FC.P1.T1")).toBe(false);
  });

  test("a decision with its file here and no place in this plan is given, as hold list shows it", async () => {
    const r = rig();
    const a = await ask(r, { view: "FC" });
    const record = (state: "open" | "answered") => ({
      id: "P5.T1.D1",
      origin: "P5.T1",
      origin_title: "elsewhere",
      title: "Decision: q",
      prompt: "from another machine",
      options: ["Yes", "No"],
      reasons: "",
      state,
      held_on: "mac",
    });
    writeDecisionFile(join(r.root, "FC"), record("open"));
    const b = await ask(r, { view: "FC", after: a.head.rev });
    const d = b.rows.find(([, k]) => k === "pc.FC.P5.T1.D1");
    expect(d?.[2]).toMatchObject({
      kind: "hold",
      id: "P5.T1.D1",
      state: "open",
      prompt: "from another machine",
    });
    writeDecisionFile(join(r.root, "FC"), record("answered"));
    const c = await ask(r, { view: "FC", after: b.head.rev });
    expect(c.rows.find(([, k]) => k === "pc.FC.P5.T1.D1")?.[2]?.state).toBe(
      "answered",
    );
  });

  test("a task taken off the plan is named without a value", async () => {
    const r = rig();
    const a = await ask(r, { view: "FC" });
    r.plan("FC", ["P1.T1"]);
    const b = await ask(r, { view: "FC", after: a.head.rev });
    expect(b.rows).toContainEqual(["tasks", "pc.FC.P1.T2"]);
  });

  test("an answer the window does not hold gets everything again", async () => {
    const r = rig();
    const a = await ask(r, { view: "FC" });
    const b = await ask(r, { view: "FC", after: "another" });
    expect(b.head.full).toBe(true);
    expect(b.rows.length).toBe(a.rows.length);
  });

  test("a long answer comes in parts, the decisions before the tasks, and nothing is lost", async () => {
    const r = rig({ FC: Array.from({ length: 40 }, (_, i) => `P1.T${i}`) });
    r.hold("FC", "P1.T1.D1");
    const got: string[] = [];
    let after: string | undefined;
    let parts = 0;
    for (let more = true; more; parts++) {
      const p = await ask(r, { view: "FC", after, chars: 1500 });
      expect(p.head.full).toBe(true);
      got.push(...p.rows.map(([b, k]) => `${b}/${k}`));
      after = p.head.rev;
      more = p.head.more;
      expect(parts).toBeLessThan(100);
    }
    expect(parts).toBeGreaterThan(2);
    expect(got.filter((k) => /^tasks\/pc\.FC\.P1\.T\d+$/.test(k)).length).toBe(
      40,
    );
    expect(new Set(got).size).toBe(got.length);
    expect(got.findIndex((k) => k.startsWith("decisions/"))).toBeLessThan(
      got.findIndex((k) => k.startsWith("tasks/")),
    );
    const next = await ask(r, { view: "FC", after });
    expect(next.head.full).toBe(false);
  });

  test("only the terminals the core lists have an agent running, and an agent at the same work is not given again", async () => {
    const r = rig();
    r.line("FC", "ship.dispatch", { task: "P1.T1", model: "m" });
    r.line("FC", "ship.dispatch", { task: "P1.T2", model: "m" });
    const look: CoreLook = {
      agents: [
        { spacedock: "FC", agents: [{ task: "P1.T1", status: "working" }] },
      ],
      machines: [{ name: "mac", host: "studio", connected: false }],
    };
    const a = await ask(r, { view: "FC", look });
    const agent = (id: string) =>
      a.rows.find(([b, k]) => b === "agents" && k === `pc.FC.${id}`)?.[2];
    expect(agent("P1.T1")?.live?.status).toBe("working");
    expect(agent("P1.T2")).toBeTruthy();
    expect(agent("P1.T2")?.live).toBeUndefined();
    expect(a.head.machines).toEqual(look.machines);
    r.hold("FC", "P1.T2.D1"); // something moved, so the records are read
    const b = await ask(r, {
      view: "FC",
      look,
      after: a.head.rev,
      now: T0 + 60_000,
    });
    expect(b.rows.some(([, k]) => k === "pc.FC.P1.T1")).toBe(false);
  });

  test("the terminals that could not be read are said so", async () => {
    const r = rig();
    const { head } = await ask(r, { look: { agents: null, machines: null } });
    expect(head.terminals).toBe(false);
    expect(head.machines).toBeNull();
  });

  test("refuses a name that is not a file name, and a machine that never joined a store", async () => {
    const r = rig();
    await expect(
      ownAnswer({ fleetHome: r.home, id: "../x" }, { look: async () => quiet }),
    ).rejects.toThrow("--id");
    await expect(
      ownAnswer(
        { fleetHome: join(r.root, "none"), id: "w" },
        { look: async () => quiet },
      ),
    ).rejects.toThrow("not joined");
    expect(existsSync(join(r.root, "none"))).toBe(false);
    const said: string[] = [];
    expect(
      await runScreenOwn(
        ["--what"],
        () => {},
        (s) => said.push(s),
      ),
    ).toBe(1);
    expect(said[0]).toContain("Usage: fleetctl screen own");
  });

  test("keeps one small file per window", async () => {
    const r = rig();
    await ask(r);
    await ask(r);
    expect(readdirSync(join(r.home, "live", "own"))).toEqual(["w1.json"]);
  });
});

/** The window's reader over the real program's answers. */
function reader(
  r: Rig,
  values: any,
  view: () => string | null = () => "FC",
  look: () => CoreLook = () => quiet,
) {
  let slept = 0;
  const o = own.createOwnRead({
    values,
    view,
    sleep: async () => {
      slept++;
    },
    id: "w1",
    run: async (args: string[]) => {
      const at = (k: string) => {
        const i = args.indexOf(k);
        return i < 0 ? undefined : args[i + 1];
      };
      try {
        const out = await ownAnswer(
          {
            fleetHome: r.home,
            id: at("--id") as string,
            after: at("--after"),
            view: at("--view"),
          },
          { look: async () => look(), spacedocks: r.docks },
        );
        return { ok: true, out };
      } catch (e) {
        return { ok: false, err: String((e as Error).message) };
      }
    },
  });
  return { o, slept: () => slept };
}

describe("the window's values from this machine's records", () => {
  test("old values of this machine give way to its records; another machine's stay as they were", async () => {
    const r = rig();
    r.hold("FC", "P1.T1.D1");
    const v = new store.LiveValues();
    v.set("decisions", "pc.FC.P1.T1.D9", { kind: "hold", id: "P1.T1.D9" });
    v.set("tasks", "pc.FC.P1.T77", { id: "P1.T77", title: "gone" });
    v.set("agents", "pc.FC.P1.T1", {
      task: "P1.T1",
      live: { status: "working" },
    });
    v.set("decisions", "mac.X.P2.T1.D1", { kind: "hold", id: "P2.T1.D1" });
    v.set("spacedocks", "pc.FC.listing", { berths: [{ task: "P1.T1" }] });
    v.set("decisions", "pc.Gone.P1.T1.D1", {
      kind: "hold",
      answer: { at: "x" },
    });
    const { o } = reader(r, v);
    expect(await o.read()).toMatchObject({ ok: true });
    expect(v.get("decisions", "pc.FC.P1.T1.D1")).toBeTruthy();
    expect(v.get("decisions", "pc.FC.P1.T1.D9")).toBeUndefined();
    expect(v.get("tasks", "pc.FC.P1.T77")).toBeUndefined();
    expect(v.get("agents", "pc.FC.P1.T1")).toBeUndefined();
    expect(v.get("decisions", "mac.X.P2.T1.D1")).toBeTruthy();
    // The watcher's part of the listing is not in the records: it stays.
    expect(v.get("spacedocks", "pc.FC.listing").berths).toHaveLength(1);
    // Answered, in a project not in view: the answer does not hold it, so nothing is said of it.
    expect(v.get("decisions", "pc.Gone.P1.T1.D1")).toBeTruthy();
  });

  test("a read that finds nothing new changes no value, so nothing is built or drawn again", async () => {
    const r = rig();
    const v = new store.LiveValues();
    const { o } = reader(r, v);
    await o.read();
    const rev = v.rev;
    expect(await o.read()).toEqual({ ok: true, changed: 0 });
    expect(v.rev).toBe(rev);
  });

  test("a project opened later is given whole once: what was kept of it from before goes", async () => {
    const r = rig({ FC: ["P1.T1"], Other: ["P9.T9"] });
    const v = new store.LiveValues();
    v.set("tasks", "pc.Other.P9.T1", { id: "P9.T1" });
    let at = "FC";
    const { o } = reader(r, v, () => at);
    await o.read();
    expect(v.get("tasks", "pc.Other.P9.T1")).toBeTruthy();
    at = "Other";
    await o.read();
    expect(v.get("tasks", "pc.Other.P9.T1")).toBeUndefined();
    expect(v.get("tasks", "pc.Other.P9.T9")).toBeTruthy();
    expect(v.get("tasks", "pc.FC.P1.T1")).toBeTruthy();
  });

  test("each page it holds everything for is ready, also one never opened here; a page that reads a project only with that project", () => {
    let v: { kind: string } = { kind: "dashboard" };
    const c = cache.createPages({
      values: new store.LiveValues(),
      cursors: new Map(),
      view: () => v,
      project: () => ({ name: "FC", machine: "pc" }),
      meta: () => ({}),
      sleep: async () => {},
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
    });
    expect(c.ready()).toBe(false);
    c.ownRead(null, "pc");
    expect(c.ready()).toBe(true);
    v = { ...WHOLE_PAGE };
    c.ownRead(null, "pc");
    expect(c.ready()).toBe(false);
    c.ownRead("FC", "pc");
    expect(c.ready()).toBe(true);
    v = { kind: "bugs" };
    c.ownRead("FC", "pc");
    expect(c.ready()).toBe(false);
  });

  test("a failed read keeps the values and says why", async () => {
    const r = rig();
    const v = new store.LiveValues();
    v.set("decisions", "pc.FC.P1.T1.D9", { kind: "hold" });
    rmSync(join(r.home, "live-store"), { recursive: true });
    const { o } = reader(r, v);
    expect((await o.read()).ok).toBe(false);
    expect(v.get("decisions", "pc.FC.P1.T1.D9")).toBeTruthy();
    expect(o.state()).toMatchObject({ at: null });
    expect(o.state().error).toContain("not joined");
  });

  test("a large answer lets the window go on between its lines", async () => {
    const r = rig({ FC: Array.from({ length: 50 }, (_, i) => `P1.T${i}`) });
    const v = new store.LiveValues();
    const { o } = reader(r, v);
    let t = 0;
    let slept = 0;
    const slow = own.createOwnRead({
      values: v,
      view: () => "FC",
      now: () => {
        t += 10;
        return t;
      },
      sleep: async () => {
        slept++;
      },
      id: "w2",
      run: async () => ({
        ok: true,
        out: await ownAnswer(
          { fleetHome: r.home, id: "w2", view: "FC" },
          { look: async () => quiet, spacedocks: r.docks },
        ),
      }),
    });
    await slow.read();
    expect(slept).toBeGreaterThan(10);
    await o.read();
  });

  test("a store that is back does not put its old values over the records, and does once these reads end", async () => {
    const r = rig();
    r.hold("FC", "P1.T1.D1");
    r.answer("FC", "P1.T1.D1");
    const st = new FakeStore();
    const old = { kind: "hold", id: "P1.T1.D1", state: "open" };
    st.put("decisions", "pc.FC.P1.T1.D1", old);
    st.put("decisions", "mac.X.P2.T1.D1", old);
    st.put("spacedocks", "pc.FC.listing", { berths: [1], path: "old" });
    const v = new store.LiveValues();
    const { o } = reader(r, v);
    await o.read();
    const client = clientOf(st, v, new Map(), o);
    expect((await client.pollOne()).ok).toBe(true);
    expect(v.get("decisions", "pc.FC.P1.T1.D1").answer).toBeTruthy();
    expect(v.get("decisions", "mac.X.P2.T1.D1")).toBeTruthy();
    expect(v.get("spacedocks", "pc.FC.listing").berths).toEqual([1]);
    expect(v.get("spacedocks", "pc.FC.listing").path).not.toBe("old");
    o.turn(false);
    st.put("decisions", "pc.FC.P1.T1.D1", { ...old, state: "newer" });
    await client.pollOne();
    expect(v.get("decisions", "pc.FC.P1.T1.D1").state).toBe("newer");
  });

  test("the store has caught up when this machine's watcher passed lately, and after the store was away", () => {
    const at = (ms: number) => ({
      watcher: { lastPassAt: new Date(ms).toISOString() },
    });
    expect(own.storeCaughtUp(at(T0 - 5000), T0, T0 - 9000)).toBe(true);
    expect(own.storeCaughtUp(at(T0 - 5000), T0, T0 - 1000)).toBe(false);
    expect(own.storeCaughtUp(at(T0 - 7 * 3600_000), T0, 0)).toBe(false);
    expect(own.storeCaughtUp(undefined, T0, 0)).toBe(false);
  });
});

describe("a machine not heard from", () => {
  const HEARD = T0 - 7 * 3600_000;
  const fleet = () => {
    const v = new store.LiveValues();
    const beat = (ms: number) => ({
      reachable: true,
      watcher: { lastPassAt: new Date(ms).toISOString() },
      stats: { cpu: 5, at: new Date(ms).toISOString() },
    });
    v.set("fleet", "pc._.machine", beat(HEARD));
    v.set("fleet", "mac._.machine", beat(HEARD));
    v.set("fleet", "fc-debian._.machine", beat(HEARD));
    v.set("fleet", "rog._.machine", beat(HEARD));
    v.asOf = HEARD;
    return v;
  };
  const names = (m: Map<string, unknown>) => [...m.keys()].sort();

  test("the store away: each machine the core is not connected to; never this one", () => {
    const v = fleet();
    const o = {
      here: "pc",
      now: T0,
      downAt: T0 - own.DOWN_SILENT_MS,
      machines: [
        { name: "rog", host: "laptop", connected: true },
        { name: "mac", host: "studio", connected: false },
      ],
    };
    const m = own.silentMachines(v, o);
    expect(names(m)).toEqual(["fc-debian", "mac"]);
    expect(m.get("mac")).toBe(HEARD);
    // One failed poll says nothing of a machine the core does not know; one the core lost is silent at once.
    expect(names(own.silentMachines(v, { ...o, downAt: T0 }))).toEqual(["mac"]);
  });

  test("the store answers: one whose watcher put nothing for ten minutes", () => {
    const v = fleet();
    v.set("fleet", "rog._.machine", {
      watcher: { lastPassAt: new Date(T0 - 60_000).toISOString() },
    });
    v.set("fleet", "old._.machine", { reachable: true }); // an older watcher says no time
    expect(
      names(own.silentMachines(v, { here: "pc", now: T0, live: true })),
    ).toEqual(["fc-debian", "mac"]);
  });

  test("its row, its projects and its agents say so, and it is not counted online", () => {
    const v = fleet();
    v.set("spacedocks", "mac.X.listing", { name: "X" });
    v.set("agents", "mac.X.P2.T1", {
      task: "P2.T1",
      live: { status: "working" },
    });
    const silent = new Map([["mac", HEARD]]);
    const o = {
      here: "pc",
      silent,
      heardText: () => "not heard from since 04:36",
    };
    const rows = pages.liveMachineRows(v, o);
    const mac = rows.find((m: any) => m.name === "mac");
    expect(mac).toMatchObject({
      online: false,
      unheard: true,
      state: "not heard from since 04:36",
    });
    expect(mac.stats).toBeUndefined();
    expect(lib.machineOnline(mac, { mac: { ok: true, cpu: 3 } })).toBe(false);
    expect(lib.vmHealth({ ok: true, cpu: 3 }, mac)[0]).toBe("Not connected");
    expect(rows.find((m: any) => m.name === "pc").online).toBe(true);
    const drawn = pages.pageValues(v, null, { silent, summaries: false });
    expect(drawn.get("agents", "mac.X.P2.T1").live).toBeUndefined();
    expect(v.get("agents", "mac.X.P2.T1").live).toBeTruthy();
  });
});

describe("what the pages say while the store is away", () => {
  const NOW = Date.now();
  const OLD = NOW - 7 * 3600_000;
  const g = globalThis as any;
  beforeEach(() => {
    g.__fvLive.own = null;
    g.__fvLive.silent = null;
    g.__fvLive.downAt = null;
    g.__fvLive.askedAt = null;
    g.__fvLive.state = { phase: null, error: null }; // what another file's tests left
    const v = lib.liveValues();
    v.buckets.clear();
    v.asOf = OLD;
    sharedStore.delete("mp.decisions");
    lib.setLiveWho({ here: "pc", home: "mac" });
    lib.setLiveState({
      phase: "down",
      error: "The live store cannot be reached.",
    });
    g.__fvLive.pages = {
      ready: () => true,
      baseReady: () => true,
      current: () => "decisions",
      behind: () => false,
    };
    g.__fvLive.held = true;
  });
  afterEach(() => {
    g.__fvLive.own = null;
    g.__fvLive.silent = null;
    g.__fvLive.pages = null;
    g.__fvLive.held = false;
    g.__fvLive.downAt = null;
    lib.liveValues().buckets.clear();
    lib.setLiveState({ phase: null, error: null });
    lib.setLiveWho({ here: null, home: null });
  });

  test("the plan home not heard from: this machine stands in, and the home is home again once the store answers", () => {
    lib.liveValues().set("fleet", "mac._.machine", {
      reachable: true,
      watcher: { lastPassAt: new Date(OLD).toISOString() },
    });
    expect(lib.silentSince("mac")).toBe(OLD);
    expect(lib.liveHomeInfo()).toEqual({ home: "pc", here: true });
    expect(lib.planHomeFleetNow()).toBe("local");
    lib.liveValues().set("fleet", "mac._.machine", {
      reachable: true,
      watcher: { lastPassAt: new Date(NOW).toISOString() },
    });
    lib.setLiveState({ phase: "live", error: null, liveAt: NOW });
    expect(lib.liveHomeInfo()).toEqual({ home: "mac", here: false });
  });

  test("a window just opened does not wait for its first poll to fail: three seconds without an answer are enough", () => {
    g.__fvLive.downAt = null;
    g.__fvLive.askedAt = null;
    g.__fvLive.state = { phase: null, error: null };
    lib.liveValues().set("fleet", "mac._.machine", {
      reachable: true,
      watcher: { lastPassAt: new Date(OLD).toISOString() },
    });
    lib.setLiveState({ phase: "loading", error: null });
    expect(lib.silentSince("mac")).toBeUndefined();
    g.__fvLive.askedAt -= 3000;
    g.__fvLive.silent = null;
    expect(lib.silentSince("mac")).toBe(OLD);
  });

  test("numbers are current only once this machine's records were read, and again not when that stops", () => {
    lib.liveValues().set("fleet", "pc._.machine", { reachable: true });
    expect(lib.ownCurrent()).toBe(false);
    expect(lib.oldText()).toStartWith("as of ");
    lib.setLiveOwn({ at: Date.now(), error: null, machines: [] });
    expect(lib.ownCurrent()).toBe(true);
    expect(lib.oldText()).toBe("");
    expect(lib.ownCurrent(Date.now() + 2 * own.OWN_FRESH_MS)).toBe(false);
  });

  test("'Nothing waiting' is never said from old values, and the badge shows no number from them", () => {
    lib.liveValues().set("fleet", "pc._.machine", { reachable: true });
    decisions.liveSync(true);
    expect(decisions.decisionsHeader()).not.toContain("Nothing waiting");
    expect(decisions.decisionsHeader()).toContain("as of ");
    expect(decisions.mailboxHeader(0)).not.toContain("All clear");
    sharedStore.set("mp.decisions", { n: 3, old: "as of 04:36" });
    expect(lib.needsYouNow()).not.toBe(3);
  });

  test("the note: this machine is current, the others have their age; or why it is not", () => {
    const say = (o: object) =>
      read.downNote(
        { joined: true, phase: "down", held: true, asOf: 1, ...o },
        () => "as of 04:36",
      );
    expect(say({ own: { at: 5, error: null } }).text).toContain(
      "This machine is current",
    );
    expect(say({ own: { at: 5, error: null } }).text).toContain(
      "the other machines are as of 04:36",
    );
    expect(say({ own: { at: null, error: "no core" } }).text).toContain(
      "no core",
    );
    expect(say({}).text).toContain("as of 04:36");
  });
});

describe("an idle window with the store away", () => {
  // The rule of P30.SS1.SH1.T33: a window where nothing changed draws nothing. These reads run every 3 s.
  const answer = (o: object, lines: unknown[] = []) => ({
    ok: true,
    out: [
      "FVOWN1",
      JSON.stringify({
        rev: "r1",
        full: false,
        more: false,
        machine: "pc",
        at: "2026-12-24T16:00:00.000Z",
        view: null,
        terminals: true,
        machines: [{ name: "mac", host: "mac", connected: false }],
        ...o,
      }),
      ...lines.map((l) => JSON.stringify(l)),
    ].join("\n"),
    err: "",
  });
  const DECISION = ["decisions", "pc.FC.D1", { id: "D1", state: "open" }];

  test("draws for a changed value, a failure or a page that became ready, and for nothing else", async () => {
    let now = 1_000_000;
    let next: object = answer({ full: true }, [DECISION]);
    let ready = false;
    let current = true;
    let draws = 0;
    const reader = own.createOwnRead({
      values: new store.LiveValues(),
      run: async () => next,
      view: () => null,
      sleep: async () => {},
      now: () => now,
      id: "w1",
    });
    const news = own.ownNews(() => draws++);
    const reads = async (n: number) => {
      const before = draws;
      for (let i = 0; i < n; i++) {
        now += 3000;
        const r = await reader.read();
        news(r, reader.state(), [ready, current]);
      }
      return draws - before;
    };
    expect(await reads(1)).toBe(1);
    next = answer({});
    expect(await reads(20)).toBe(0);
    next = answer({}, [DECISION]); // given again, the same
    expect(await reads(5)).toBe(0);
    next = answer({}, [["decisions", "pc.FC.D2", { id: "D2", state: "open" }]]);
    expect(await reads(5)).toBe(1);
    ready = true;
    expect(await reads(5)).toBe(1);
    next = { ok: false, out: "", err: "no answer" };
    expect(await reads(5)).toBe(1);
    current = false; // a minute without one: the values are old now
    expect(await reads(5)).toBe(1);
    next = answer({ machines: [{ name: "mac", host: "m", connected: true }] });
    current = true;
    expect(await reads(5)).toBe(1);
  });
});
