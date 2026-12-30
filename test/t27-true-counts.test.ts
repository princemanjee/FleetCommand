// Task P30.SS1.SH1.T27: the numbers left wrong after the page rebuild. On 24 Dec the Dashboard said "Needs you 72" (58
// automatic notices and 14 Tasks in review) and "Not landed 171" (records nothing ever cleared) with no question open and
// an empty landing queue; Plan said 1389 Tasks because it counted the decisions kept in the plan; ended agents stayed listed.
// The same in PowerShell and zsh: bun test test/t27-true-counts.test.ts
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  resetReadTextFileHandler,
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let lib: Mod;
let counts: Mod;
let mailbox: Mod;
let pages: Mod;
let store: Mod;
let plan: Mod;
let services: Mod;
let spend: Mod;
let decisions: Mod;

beforeAll(async () => {
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  lib = await load("lib.js");
  counts = await load("counts.js");
  mailbox = await load("mailbox.js");
  pages = await load("livepages.js");
  store = await load("livestore.js");
  plan = await load("planmodel.js");
  services = await load("servicesview.js");
  spend = await load("spendview.js");
  decisions = await load("decisions.js");
});
afterAll(() => {
  forgetLive(lib, sharedStore);
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});

const say = (id: string, from: string, text: string) => ({
  id,
  ts: `2026-12-24T0${id}:00:00Z`,
  type: "message",
  from,
  to: "ty",
  text,
  src: "s",
});
const itemsOf = (events: unknown[]) =>
  mailbox.conversationItems(events, { key: "s", fallback: { slug: "s" } });

describe("Needs you", () => {
  it("leaves out what an automatic program says, whatever its words", () => {
    const items = itemsOf([
      say("1", "watcher", "Is guacd-drive up? Check: fleetctl services check"),
      say("2", "director", "Antigravity is signed out; your sign-in, please?"),
      say("3", "back-end", "May I drop the old table?"),
    ]);
    expect(
      counts.needsYouItems(items, new Set()).map((x: Mod) => x.from),
    ).toEqual(["back-end"]);
  });
  it("leaves out a question put as a decision: the Decisions page counts that one", () => {
    const items = itemsOf([
      say(
        "1",
        "first-mate",
        "OPEN QUESTION: make a private repo (P1.SS1.SH1.T4.D1)?",
      ),
    ]);
    expect(counts.needsYouCount(items, new Set())).toBe(0);
  });
  it("leaves out Tasks, plain messages and an approval that has a decision", () => {
    const items = [
      { id: "r", kind: "task", status: "review" },
      { id: "b", kind: "task", status: "blocked" },
      { id: "m", kind: "msg", from: "x" },
      { id: "h", kind: "approval", hold: "P1.D1" },
      { id: "a", kind: "approval" },
    ];
    expect(
      counts.needsYouItems(items, new Set()).map((x: Mod) => x.id),
    ).toEqual(["a"]);
  });
  it("is one sum of the Mailbox's and the Decisions page's numbers, unknown until one was read", () => {
    expect(counts.needsYouTotal(1, 2)).toBe(3);
    expect(counts.needsYouTotal(undefined, 2)).toBe(2);
    expect(counts.needsYouTotal(undefined, undefined)).toBeNull();
  });
});

describe("Not landed", () => {
  const fill = (listing: object) => {
    const v = new store.LiveValues();
    v.set("fleet", "mac._.machine", { reachable: true });
    v.set("spacedocks", "mac.A.listing", { name: "A", path: "/A", ...listing });
    v.set("spacedocks", "mac.A.dock", {
      landing: ["T1", "T2", "T3", "T4", "T5"].map((task) => ({
        task,
        queuedAt: "2026-12-03T00:00:00Z",
        at: task === "T5" ? "2026-12-03T00:00:00Z" : new Date().toISOString(),
      })),
    });
    v.set("tasks", "mac.A.T1", { id: "T1", status: "done", accepted: {} });
    v.set("tasks", "mac.A.T2", { id: "T2", status: "review" });
    v.set("tasks", "mac.A.T3", { id: "T3", status: "review", accepted: {} });
    v.set("tasks", "mac.A.T5", { id: "T5", status: "review", accepted: {} });
    return v;
  };
  const tasks = (v: Mod) =>
    (pages.liveBearings(v, { here: "mac" })[0].json.landing[0]?.waiting ?? [])
      .map((w: Mod) => w.task)
      .sort();
  it("is the landing queue the watcher read, not the records", () => {
    expect(tasks(fill({ landing: [] }))).toEqual([]);
    expect(
      tasks(
        fill({
          landing: [
            { task: "T9", state: "stuck", accepted_at: "2026-12-24T00:00:00Z" },
          ],
        }),
      ),
    ).toEqual(["T9"]);
  });
  it("from an older watcher, only an accepted Task that is not done and moved within a day", () => {
    expect(tasks(fill({}))).toEqual(["T3"]);
  });
});

describe("a decision kept in the plan is no Task", () => {
  const items = [
    { id: "P1", level: "epic", status: "doing", title: "P" },
    { id: "T1", level: "task", parent: "P1", status: "blocked", title: "a" },
    { id: "T2", level: "task", parent: "P1", status: "done", title: "b" },
    {
      id: "T1.D1",
      level: "task",
      parent: "P1",
      status: "blocked",
      title: "Decision: a?",
      hold: { state: "open" },
    },
  ];
  it("in the plan's counts, its board and its parents' progress", () => {
    const m = plan.buildPlanModel(items, {});
    expect(m.levelCount.task).toBe(2);
    expect(plan.countsOf(m, "P1")).toMatchObject({ total: 2, done: 1 });
    expect(
      plan.boardColumns(m).flatMap((c: Mod) => c.tasks.map((t: Mod) => t.id)),
    ).toEqual(["T1", "T2"]);
  });
  it("in every page's task sets and open counts", () => {
    const projects = [
      { slug: "local:A", name: "A", fleet: "local", tasks: items.slice(1) },
    ];
    const sets = lib.taskSets(projects);
    expect(sets.blocked.map((b: Mod) => b.x.id)).toEqual(["T1"]);
    expect(sets.held.map((b: Mod) => b.x.id)).toEqual(["T1.D1"]);
    expect(sets.open).toBe(1);
    expect(counts.openTaskCount(items)).toBe(1);
  });
});

describe("the Agents list", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const row = (v: object) =>
    pages.liveAgentRow({ task: "T1", name: "cmd-t1", ...v }, "local", now);
  it("marks an agent ended when its terminal is gone, whatever it last reported", () => {
    expect(row({ state: "paused", at: "2026-12-08T00:00:00Z" }).ended).toBe(
      true,
    );
    expect(
      row({ state: "paused", live: { status: "idle", at: "x" } }).ended,
    ).toBe(false);
    expect(row({ asleep: true, at: "2026-12-08T00:00:00Z" }).ended).toBe(false);
  });
  it("does not call one just dispatched ended", () => {
    expect(row({ dispatchedAt: "2026-12-24T11:58:00Z" }).ended).toBe(false);
  });
  it("lists the ones that run, sleep or were never the store's", () => {
    const pr = {
      slug: "s",
      name: "A",
      fleet: "local",
      agents: [{ name: "gone", ended: true }, { name: "roster" }],
    };
    expect(lib.listedAgents([pr]).map(({ a }: { a: Mod }) => a.name)).toEqual([
      "roster",
    ]);
  });
});

describe("Services", () => {
  const svc = (name: string) => ({ name, host: "macos", state: "up" });
  const none = { ok: false, err: "no W:/x/services.json: copy examples/..." };
  it("a machine with no list shows the other machine's, and moves a service there", () => {
    const r = services.mergeServices([
      { fleet: "local", ...none },
      { fleet: "mac", ok: true, json: { services: [svc("a"), svc("b")] } },
    ]);
    expect(r.rows.map((x: Mod) => [x.name, x.fleet])).toEqual([
      ["a", "mac"],
      ["b", "mac"],
    ]);
    expect(r.err).toBe("");
  });
  it("lists a service named on two machines once, and a failed read is said", () => {
    const r = services.mergeServices([
      { fleet: "local", ok: true, json: { services: [svc("a")] } },
      { fleet: "mac", ok: true, json: { services: [svc("a")] } },
    ]);
    expect(r.rows.map((x: Mod) => x.fleet)).toEqual(["local"]);
    const bad = { fleet: "mac", ok: false, err: "timed out" };
    expect(
      services.mergeServices([{ fleet: "local", ...none }, bad]).err,
    ).toContain("timed out");
  });
});

describe("Spend", () => {
  const down =
    "StarFleet Command is not reachable at http://127.0.0.1:20128, so no spend can be read; start it with `fleetctl route start`";
  it("says once what several machines answer alike", () => {
    const text = spend.spendErrors([
      { fleet: "fc-arch", err: `fleetctl spend panel: ${down}` },
      { fleet: "fc-kali", err: `fleetctl spend panel: ${down}` },
      { fleet: "mac", err: "not authorised to read usage" },
    ]);
    expect(text.match(/not reachable/g)).toHaveLength(1);
    expect(text).toContain("fc-arch, fc-kali: ");
    expect(text).toContain("mac: not authorised");
    expect(spend.spendErrorTitle(text)).toBe(
      "Spend not read: fc-arch, fc-kali StarFleet Command down, mac not authorised",
    );
  });
});

describe("Decisions", () => {
  it("the header says it is reading until the decisions were read", () => {
    // biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
    const G = (globalThis as any).__fvDec3;
    const was = { at: G.at, raw: G.raw, wasRead: G.wasRead };
    G.wasRead = false;
    G.at = 0;
    G.raw = [];
    expect(decisions.decisionsHeader()).toMatch(/^Reading/);
    G.at = Date.now();
    expect(decisions.decisionsHeader()).toBe("Nothing waiting");
    Object.assign(G, was);
  });
  it("one decision listed by two machines counts once while the projects are still being built", () => {
    // biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
    const g = globalThis as any;
    const G = g.__fvDec3;
    const L = g.__fvLive;
    const was = { raw: G.raw, proj: L.proj, stepper: L.stepper };
    const copy = (fleet: string, path: string) => ({
      project: "Orchard",
      fleet,
      path,
      items: [
        {
          key: "T1.D1",
          title: "Release it?",
          options: ["Yes", "No"],
          details: [],
          state: "open",
          answer: null,
          links: ["T1"],
        },
      ],
    });
    lib.liveValues().set("fleet", "mac._.machine", { reachable: true });
    lib.setLiveWho({ here: "mac" });
    lib.setLiveState({ phase: "live" });
    L.proj = null;
    lib.setLiveStepper({ spawn: () => {}, sleep: async () => {} });
    G.raw = [copy("local", "/o"), copy("pc", "C:/o")];
    G.ver++;
    expect(decisions.decisionsWaiting([], "all").n).toBe(1);
    lib.setLiveStepper(was.stepper ?? null);
    L.proj = was.proj;
    G.raw = was.raw;
    G.ver++;
    forgetLive(lib, sharedStore);
  });
  it("a blocked Task whose decision was just answered no longer counts as blocked", () => {
    const at = Date.now();
    const blocked = [
      { x: { id: "T1", status: "blocked" }, p: { slug: "local:A", name: "A" } },
      { x: { id: "T2", status: "blocked" }, p: { slug: "local:A", name: "A" } },
      { x: { id: "T3", status: "blocked" }, p: { slug: "local:A", name: "A" } },
    ];
    const hold = (key: string, origin: string, when: number | null) => ({
      key,
      links: [origin],
      answer: when === null ? null : { at: new Date(when).toISOString() },
    });
    const items = [
      hold("T1.D1", "T1", at),
      hold("T2.D1", "T2", at),
      hold("T2.D2", "T2", null),
      hold("T3.D1", "T3", at - 86_400_000),
    ];
    const groups = [{ key: lib.projectBase(blocked[0]?.p), items }];
    expect(
      decisions
        .stillBlocked(blocked, groups, at)
        .map((b: { x: { id: string } }) => b.x.id),
    ).toEqual(["T2", "T3"]);
  });
});

describe("Needs you while a part of it is still being read", () => {
  it("a nought counts only when the Mailbox and the decisions were both read; a wait already found shows at once", async () => {
    const c = await import(
      new URL("../mods/fleet-view/counts.js", import.meta.url).href
    );
    expect(c.needsYouTotal(undefined, 0)).toBeNull();
    expect(c.needsYouTotal(0, undefined)).toBeNull();
    expect(c.needsYouTotal(undefined, undefined)).toBeNull();
    expect(c.needsYouTotal(0, 0)).toBe(0);
    expect(c.needsYouTotal(undefined, 2)).toBe(2);
    expect(c.needsYouTotal(1, 2)).toBe(3);
  });
});

describe("a summary its machine's watcher does not keep (a build older than the summaries, one left by a rebuild)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  const load = (f: string): Promise<any> =>
    import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
  const OLD = "0.10.3 (e384aa41 2026-12-23)";
  const NEW = "0.10.3 (2359a02e 2026-12-24)";
  const fleet = async (version: string) => {
    const { LiveValues } = await load("livestore.js");
    const v = new LiveValues();
    v.set("fleet", "pc._.machine", { name: "pc", version });
    v.set("spacedocks", "pc.Orchard.listing", { name: "Orchard" });
    v.set("spacedocks", "pc.Orchard.summary", {
      counts: {},
      tasks: [{ id: "T1", title: "Prune", status: "in_progress" }],
      agents: { T1: { task: "T1", live: { status: "working" } } },
      open: ["T1.D1"],
      recent: [],
    });
    // The records since: the agent's terminal ended, the Task is done.
    v.set("agents", "pc.Orchard.T1", { task: "T1", state: "done" });
    v.set("tasks", "pc.Orchard.T1", {
      id: "T1",
      title: "Prune",
      status: "done",
    });
    return v;
  };

  it("has its machine's decisions and agents read from their own records, so a new decision is not missed", async () => {
    const { decisionsNamed } = await load("pagecache.js");
    const { openReads } = await load("pagereads.js");
    const old = openReads(decisionsNamed(await fleet(OLD)));
    expect(old).toContainEqual({ bucket: "decisions", filter: "pc.>" });
    expect(old).toContainEqual({ bucket: "agents", filter: "pc.>" });
    expect(openReads(decisionsNamed(await fleet(NEW)))).toEqual([
      { bucket: "decisions", name: "open", keys: ["pc.Orchard.T1.D1"] },
    ]);
  });

  it("never covers a newer record: an ended agent does not run, a done Task is done", async () => {
    const { pageValues } = await load("livepages.js");
    const old = pageValues(await fleet(OLD), null);
    expect(old.get("agents", "pc.Orchard.T1").live).toBeUndefined();
    expect(old.get("tasks", "pc.Orchard.T1").status).toBe("done");
    const kept = pageValues(await fleet(NEW), null);
    expect(kept.get("agents", "pc.Orchard.T1").live).toEqual({
      status: "working",
    });
  });

  it("an agent that works keeps its status from its own record", async () => {
    const { pageValues } = await load("livepages.js");
    const v = await fleet(OLD);
    v.set("agents", "pc.Orchard.T2", {
      task: "T2",
      live: { status: "working" },
    });
    expect(pageValues(v, null).get("agents", "pc.Orchard.T2").live).toEqual({
      status: "working",
    });
  });

  it("a machine that names no build keeps its summary", async () => {
    const { decisionsNamed } = await load("pagecache.js");
    const v = await fleet(NEW);
    v.set("fleet", "pc._.machine", { name: "pc" });
    expect(decisionsNamed(v).without).toEqual([]);
  });
});
