// Task P30.SS2.SH2.T1 (ticket C1): one shared way to say "reading", "last known", "could not read" and "nothing there". "None" and 0
// are drawn only after a read that worked. First the shared part, then each page that uses it, before, after and without a read.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isLoading } from "../src/window-check-proof.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  type RecordedElement,
  type RecordedOp,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const rs = await load("readstate.js");
const lib = await load("lib.js");
const artifacts = await load("artifacts.js");
const map = await load("mapview.js");
const agentsview = await load("agentsview.js");
const work = await load("workspace.js");
const bugs = await load("bugsview.js");
const assim = await load("assimilationsview.js");
const decisions = await load("decisions.js");
const dash = await load("dashboard.js");
const projects = await load("projectsview.js");
const model = await load("projectsmodel.js");

const WORDS = { what: "the plans", none: "No plans yet." };
const words = (s: object) => rs.stateText(rs.readState(s), WORDS);

describe("the shared part", () => {
  it("says it is reading until a read worked, whatever the number is", () => {
    for (const s of [{}, { n: 0 }, { n: 5 }, { done: true, n: null }]) {
      const st = rs.readState(s);
      expect(st.is).toBe("reading");
      expect(rs.countOf(st)).toBeNull();
      expect(rs.countText(st)).toBe("–");
      expect(words(s)).toBe("Reading the plans…");
    }
    expect(isLoading("Reading the plans…")).toBe(true);
  });

  it("says why when no read ever worked", () => {
    const s = { n: 0, err: new Error("no answer in 5 s\nat line 3") };
    expect(rs.readState(s).is).toBe("failed");
    expect(rs.countOf(rs.readState(s))).toBeNull();
    expect(words(s)).toBe("Could not read the plans: no answer in 5 s");
  });

  it("keeps what the last read gave, with its time, and calls an old none not known", () => {
    const st = rs.readState({
      done: true,
      n: 3,
      err: "gone",
      old: "as of 04:36",
    });
    expect(st.is).toBe("last");
    expect(rs.countOf(st)).toBe(3);
    expect(rs.oldNote(st)).toBe("as of 04:36 · could not be read again: gone");
    expect(rs.stateText(st, WORDS)).toBeNull();
    const none = { done: true, n: 0, old: "as of 04:36" };
    expect(rs.countOf(rs.readState(none))).toBeNull();
    expect(rs.saysNone(rs.readState(none))).toBe(false);
    expect(words(none)).toContain("not known");
  });

  it("says none and 0 only after a read that worked", () => {
    const st = rs.readState({ done: true, n: 0 });
    expect(st.is).toBe("empty");
    expect(rs.countText(st)).toBe("0");
    expect(rs.stateText(st, WORDS)).toBe("No plans yet.");
    expect(rs.stateText(rs.readState({ done: true, n: 2 }), WORDS)).toBeNull();
  });

  const now = Date.parse("2026-12-28T17:18:00Z");
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  const m = (day: string, started: number, beat: number) => ({
    version: `0.12.0 (abc1234 ${day})`,
    watcher: { startedAt: ago(started), lastPassAt: ago(beat) },
  });
  const feed = (self: object, sent = false) =>
    rs.feedState(self, { sent, since: "2026-12-28", now });
  it("takes a machine whose feed has not run since its start as being read, never as older", () => {
    expect(feed({}, true)).toBe("sent");
    // Upgraded a minute ago: its value is still the old build's, and no pass has run since.
    expect(feed(m("2026-12-20", 90000, 80))).toBe("reading");
    expect(feed(m("2026-12-28", 30, 2))).toBe("reading");
    expect(feed(m("2026-12-20", 90000, 3))).toBe("older");
    expect(feed(m("2026-12-28", 90000, 3))).toBe("missing");
  });
});

// ------------------------------------------------------------------ the pages

function texts(e: unknown, seen = new Set<unknown>()): string[] {
  if (typeof e === "string" || typeof e === "number") return [String(e)];
  if (!e || seen.has(e)) return [];
  seen.add(e);
  if (Array.isArray(e)) return e.flatMap((x) => texts(x, seen));
  const ops: RecordedOp[] = (e as RecordedElement).__ops ?? [];
  return ops
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([, a]) => texts(a[0], seen));
}
const cx = {
  notify: () => {},
  spawn: () => {},
  timer: { after: () => {}, every: () => ({ cancel: () => {} }) },
};
const theme = { accent: "#3366cc", accent_foreground: "#ffffff" };
const said = (draw: () => unknown) => texts(draw()).join(" | ");
const ws = { contentW: () => 1200, width: 1200, navMark: (el: unknown) => el };

describe("the pages", () => {
  // What the pages keep on globalThis is put back: the other files of the run share these modules.
  const g = globalThis as Mod;
  const KEYS = ["__fvArt", "__fvMap", "__fvBugs", "__fvAssim"];
  const kept: Record<string, object> = {};
  const put = (key: string, v: object) => {
    for (const k of Object.keys(g[key])) if (!(k in v)) delete g[key][k];
    Object.assign(g[key], v);
  };
  beforeAll(() => {
    for (const k of KEYS) kept[k] = { ...g[k] };
    setRecordElements(true);
  });
  afterAll(() => {
    setRecordElements(false);
    for (const k of KEYS) put(k, kept[k] ?? {});
    forgetLive(lib, sharedStore);
    lib.resetReads();
  });
  beforeEach(() => {
    resetSharedStore();
    forgetLive(lib, sharedStore);
    lib.resetReads();
    setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
  });
  afterEach(() => {
    lib.setLivePending(false);
    for (const k of KEYS) put(k, kept[k] ?? {});
  });

  describe("Artifacts", () => {
    const plan = (more: object) => ({
      key: "sd|x",
      id: "Demo",
      title: "Demo plan",
      project: "Demo",
      planOf: "Demo",
      spacedock: true,
      h: {},
      mtime: "",
      ctx: null,
      body: { text: "# Demo", tree: [], labels: null, at: Date.now() },
      ...more,
    });
    const breakdown = (a: object) => {
      Object.assign(g.__fvArt, {
        list: [a],
        sel: "sd|x",
        tab: "tree",
        at: Date.now(),
        unread: false,
        err: null,
        fmpAt: Date.now(),
        body: {},
        wantPlan: false,
      });
      sharedStore.set("mp.view", { kind: "artifacts" });
      return said(() => artifacts.artifactsView(ws, theme, cx));
    };
    it("a breakdown that is still read says so, never that there is none", () => {
      const s = breakdown(plan({ part: true }));
      expect(s).toContain("Reading the whole plan…");
      expect(s).not.toContain("no breakdown yet");
    });
    it("a part whose store stopped answering says so, not that it is read", () => {
      lib.setLiveWho({ here: "mac" });
      lib.setLiveState({ phase: "down", error: "refused" });
      const s = breakdown(plan({ part: true }));
      expect(s).toContain("The live store stopped answering");
      expect(s).not.toContain("Reading the whole plan…");
    });
    it("a plan that could not be read says why", () => {
      const s = breakdown(plan({ err: new Error("disk away") }));
      expect(s).toContain("Could not read this plan: disk away");
      expect(s).not.toContain("no breakdown yet");
    });
    it("a report whose file is on its way says Reading beside no 'no breakdown'", () => {
      const s = breakdown(plan({ spacedock: false, planOf: null, body: null }));
      expect(s).toContain("Reading this report…");
      expect(s).not.toMatch(/has no breakdown|no breakdown yet/);
    });
    it("an empty plan that was read says there is none", () => {
      expect(breakdown(plan({}))).toContain("no breakdown yet");
    });
    it("a list that failed says why, and 'No plans yet' waits for a read", () => {
      Object.assign(g.__fvArt, { list: [], at: 0, unread: false, err: null });
      expect(artifacts.plansState().is).toBe("reading");
      Object.assign(g.__fvArt, { at: 1, err: new Error("no list") });
      expect(artifacts.plansNone()).toBe(false);
      expect(artifacts.plansState().is).toBe("failed");
      Object.assign(g.__fvArt, { err: null });
      expect(artifacts.plansNone()).toBe(true);
    });
  });

  describe("the Map", () => {
    const draw = () => said(() => map.mapView(ws, theme, cx));
    const none = { projects: [], taskProjects: null, ended: null, err: null };
    it("never says No agents before a read worked", () => {
      Object.assign(g.__fvMap, none, { at: 0, okAt: 0 });
      expect(draw()).toContain("Reading the fleet…");
      expect(draw()).not.toMatch(/No agent/);
      Object.assign(g.__fvMap, { at: Date.now(), err: new Error("no list") });
      expect(draw()).toContain("Could not read the fleet: no list");
      expect(draw()).not.toMatch(/No agent/);
    });
    it("a press on the Ion Nebula says that nothing is blocked, only once that is read", () => {
      const now = Date.now();
      Object.assign(g.__fvMap, none, { at: now, okAt: now, blList: true });
      try {
        lib.setLivePending(true);
        expect(draw()).toContain("Reading the Tasks…");
        expect(draw()).not.toContain("Nothing is blocked");
        lib.setLivePending(false);
        expect(draw()).toContain("Nothing is blocked");
        g.__fvMap.blList = false;
        expect(draw()).not.toContain("Nothing is blocked");
      } finally {
        lib.setLivePending(false);
        g.__fvMap.blList = false;
      }
    });
    it("nor while the window's copy is on its way, though a draw came first", () => {
      Object.assign(g.__fvMap, none, { at: Date.now(), okAt: Date.now() });
      lib.setLivePending(true);
      expect(draw()).not.toMatch(/No agent/);
      lib.setLivePending(false);
      expect(draw()).toMatch(/No agents/);
    });
  });

  describe("an agent's page", () => {
    const p = { slug: "a", name: "Demo", tasks: [], agents: [], machines: [] };
    const a = { name: "cmd-x" };
    const now = (live: unknown, agent: object = a) =>
      said(() =>
        new work.Workspace().agentNow(theme, p, agent, {
          a: agent,
          live,
          cur: null,
          now: null,
          task: "",
        }),
      );
    it("says neither Stopped nor 'No task in progress' before the crew is read", () => {
      lib.setLivePending(true);
      for (const live of [null, { status: "working" }]) {
        expect(now(live)).toContain("Reading");
        expect(now(live)).not.toMatch(/Stopped|Ended|[Nn]o task in progress/);
      }
      expect(
        said(() => new work.Workspace().agentPage(theme, p, "cmd-x", cx)),
      ).toContain("Reading what this agent does…");
      lib.setLivePending(false);
      expect(now({ status: "working" })).toContain("No task in progress.");
      expect(now(null)).toContain("no task in progress.");
    });
    it("its tokens are being read until the first round over the logs ended, whatever it found", () => {
      const act = g.__fvActivity;
      const was = {
        polls: act.polls,
        err: act.err,
        startAt: act.startAt,
        busy: act.busy,
      };
      const full = { ...p, agents: [a] };
      const strip = () =>
        said(() =>
          Object.assign(new work.Workspace(), { machines: [] }).agentPage(
            theme,
            full,
            "cmd-x",
            cx,
          ),
        );
      try {
        Object.assign(act, { polls: 0, err: null, startAt: 0, busy: 0 });
        expect(strip()).toContain("Tokens today · 7d | …");
        Object.assign(act, { startAt: 1, busy: 1 });
        expect(strip()).toContain("Tokens today · 7d | …");
        act.busy = 0; // the round failed and a change of look cleared its error
        expect(strip()).toContain("Tokens today · 7d | not read");
        act.polls = 1;
        expect(strip()).toContain("Tokens today · 7d | none");
      } finally {
        Object.assign(act, was);
      }
    });
    it("names the Task its own record names, when the plan here does not hold it", () => {
      const s = now({ status: "working" }, { ...a, task: "P1.SS1.SH1.T9" });
      expect(s).toContain("P1.SS1.SH1.T9");
      expect(s).not.toContain("No task in progress");
    });
    it("a project's agents: none only once they were read", () => {
      const tab = () =>
        said(() => agentsview.agentsTab({ ...ws, events: [] }, theme, p));
      lib.setLivePending(true);
      expect(tab()).toContain("Reading the agents…");
      expect(tab()).not.toMatch(/No agents yet|0 running/);
      lib.setLivePending(false);
      expect(tab()).toContain("No agents yet.");
    });
  });

  describe("Bugs", () => {
    const machine = (day: string, started: number, beat: number) => ({
      reachable: true,
      version: `0.12.0 (abc1234 ${day})`,
      watcher: {
        startedAt: new Date(Date.now() - started * 1000).toISOString(),
        lastPassAt: new Date(Date.now() - beat * 1000).toISOString(),
      },
    });
    const page = async (pc: object) => {
      const v = lib.liveValues();
      v.set("fleet", "mac._.machine", machine("2026-12-28", 9000, 2));
      v.set("bugs", "mac._.sent", { unread: [] });
      v.set("fleet", "pc._.machine", pc);
      lib.setLiveWho({ here: "mac" });
      lib.setLiveState({ phase: "live" });
      await bugs.loadBugs();
      return said(() => bugs.bugsView({}, theme, cx, () => {}));
    };
    it("a machine just upgraded is being read, not older", async () => {
      const s = await page(machine("2026-12-20", 90000, 80));
      expect(s).toContain("Reading…");
      expect(s).not.toMatch(/older than this page|No bugs/);
      expect(bugs.bugsHeader().sub).toBe("reading the list");
    });
    it("one that runs an old build is still named as older", async () => {
      const s = await page(machine("2026-12-20", 90000, 2));
      expect(s).toContain("older than this page");
      expect(bugs.bugsHeader().sub).toBe("not read");
    });
  });

  describe("Assimilations", () => {
    const joined = () => {
      const v = lib.liveValues();
      for (const m of ["mac", "pc"])
        v.set("fleet", `${m}._.machine`, { reachable: true });
      lib.setLiveWho({ here: "mac" });
      lib.setLiveState({ phase: "live" });
      put("__fvAssim", {
        ...kept.__fvAssim,
        list: null,
        own: null,
        ownRead: false,
        ownAt: 0,
        ownErr: null,
        err: null,
      });
    };
    const page = () => {
      sharedStore.set("mp.view", { kind: "assimilations" });
      return said(() => assim.assimilationsView(ws, theme, cx));
    };
    const ONE = {
      id: "a1",
      title: "Study of Alpha",
      project: "Demo",
      stage: "scanning",
      species: [],
    };
    const answers = (stdout: string, code = 0) =>
      setExecHandler(async (_c, args = []) =>
        args.map(String).includes("assimilation")
          ? { code, stdout, stderr: code ? "store is locked" : "" }
          : { code: 1, stdout: "", stderr: "no" },
      );
    it("the store's empty list is no answer: this machine's own is read and shown", async () => {
      joined();
      answers(JSON.stringify([ONE]));
      await assim.loadAssimilations({ force: true }); // as the Map and Decisions do
      expect(assim.listState().is).toBe("reading");
      expect(map.reaSaid()).toBe("not read yet"); // the Map's empty zone is not "none"
      expect(page()).not.toMatch(/No Assimilation|\b0 Assimilation/);
      expect(page()).toContain("Reading the Assimilations…");
      await assim.loadAssimilations({ ask: true });
      expect(map.reaSaid()).toBe("");
      expect(page()).not.toContain("Reading the Assimilations…");
      expect(page()).toContain("Study of Alpha");
    });
    it("this machine's list is read once ahead of the page, while the window opens", async () => {
      joined();
      let asked = 0;
      setExecHandler(async (_c, args = []) => {
        if (args.map(String).includes("assimilation")) asked++;
        return { code: 0, stdout: JSON.stringify([ONE]), stderr: "" };
      });
      await assim.primeOwn({ ...cx, notify: () => {} });
      expect(page()).toContain("Study of Alpha");
      await assim.primeOwn({ ...cx, notify: () => {} });
      expect(asked).toBe(1);
    });
    it("none here is not none everywhere", async () => {
      joined();
      answers("[]");
      await assim.loadAssimilations({ ask: true });
      expect(page()).toContain("Not known for");
      expect(page()).not.toContain("No Assimilation yet");
    });
    it("a read that failed says why", async () => {
      joined();
      answers("", 1);
      await assim.loadAssimilations({ ask: true });
      expect(assim.listState().is).toBe("failed");
      expect(page()).toMatch(/Could not read the Assimilations: .*locked/);
      expect(page()).not.toMatch(/No Assimilation|\b0 Assimilation/);
    });
  });

  describe("the Map's Assimilations", () => {
    const LONG = "How the old shop takes payments and sends the parcels";
    const cells = (e: unknown, out: RecordedOp[][] = []): RecordedOp[][] => {
      if (Array.isArray(e)) for (const x of e) cells(x, out);
      const ops: RecordedOp[] = (e as RecordedElement)?.__ops ?? [];
      if (ops.some(([n, a]) => n === "child" && a[0] === LONG)) out.push(ops);
      for (const [n, a] of ops)
        if (n === "child" || n === "children") cells(a[0], out);
      return out;
    };
    it("a cube's name is drawn whole, however long, never cut with an ellipsis", () => {
      const a = { id: "a1", title: LONG, project: "Demo", stage: "scanning" };
      Object.assign(g.__fvAssim, { list: [{ ...a, species: [] }] });
      Object.assign(g.__fvMap, { at: Date.now(), projects: [] });
      sharedStore.set("mp.view", { kind: "map" });
      const names = cells(map.mapView(ws, theme, cx));
      expect(names.length).toBe(1);
      const ops = (names[0] ?? []).map(([n]) => n);
      expect(ops).not.toContain("truncate");
      expect(ops).toContain("whitespace_normal");
    });
    it("its room grows with the name", () => {
      const of = (title: string) => map.cubeName(180, [{ title }]);
      expect(of(LONG).h).toBeGreaterThan(of("Short").h);
      expect(of(LONG).w * (of(LONG).h / 14)).toBeGreaterThan(LONG.length * 6.5);
    });
  });

  describe("Projects", () => {
    const task = (id: string, status: string) => ({
      id,
      level: "task",
      status,
      title: id,
      parent: null,
    });
    // The machine "pc" answers at an address of this computer, as a test container does: its plan was never looked for.
    const joined = () => {
      const v = lib.liveValues();
      for (const m of ["mac", "pc"])
        v.set("fleet", `${m}._.machine`, { reachable: true });
      v.set("spacedocks", "pc.Site.listing", {
        name: "Site",
        path: "/work/site",
        planAt: "2026-12-28T10:00:00Z",
      });
      lib.setLiveWho({ here: "mac" });
      lib.setLiveState({ phase: "live" });
      const p = projects.projectsPage();
      for (const m of ["plans", "fulls", "machines", "reach", "statuses"])
        p.data[m].clear();
      p.data.machines.set("pc", { reach: "online", hosted: true, why: "" });
      Object.assign(p, { at: 0, busy: 0, slowBusy: 0, rows: null });
      p.data.listed = [];
      return v;
    };
    const card = async () => {
      await projects.loadProjectsPage(() => {});
      return projects
        .projectsPage()
        .rows.find((r: { name: string }) => r.name === "Site");
    };
    it("a plan on a machine at this computer's own address is read, not called missing", async () => {
      const v = joined();
      v.set("tasks", "pc.Site.T1", task("T1", "todo"));
      v.set("tasks", "pc.Site.T2", task("T2", "todo"));
      await card();
      const { data } = projects.projectsPage();
      expect(data.plans.get("site").missing).toBeUndefined();
      expect(data.plans.get("site").items.length).toBe(2);
      expect((await card()).noPlan).toBe(false);
    });
    it("a machine whose values do not say yet is being read: no 'No plan yet', no 0 of 0", async () => {
      joined();
      // Its registry names a second project, and no value of that one is in yet.
      projects
        .projectsPage()
        .data.remoteLists.set("pc", [{ name: "Later", path: "/work/later" }]);
      const site = await card();
      const row = projects
        .projectsPage()
        .rows.find((r: { name: string }) => r.name === "Later");
      expect([row.noPlan, row.part]).toEqual([false, true]);
      const s = said(() => projects.projectsView(ws, theme, cx));
      expect(s).toContain("Reading its plan file…");
      expect(s).toContain("counting…");
      expect(site.name).toBe("Site");
    });
    it("a Commander at work there is counted, also on a Task that waits on a decision", async () => {
      const v = joined();
      // Its watcher passed a moment ago, so what it says of its agents holds.
      v.set("fleet", "pc._.machine", {
        reachable: true,
        watcher: { lastPassAt: new Date().toISOString() },
      });
      v.set("tasks", "pc.Site.T1", task("T1", "doing"));
      v.set("agents", "pc.Site.T1", {
        task: "T1",
        name: "cmd-site-1",
        kind: "commander",
        state: "working",
        at: new Date().toISOString(),
        live: { status: "working", at: new Date().toISOString() },
      });
      v.set("decisions", "pc.Site.D1", {
        kind: "hold",
        id: "D1",
        origin: "T1",
        prompt: "Keep the old home page?",
        state: "open",
        options: ["Yes", "No"],
      });
      const r = await card();
      expect(r.admiral.length).toBe(1);
      expect(r.working.map((w: { id: string }) => w.id)).toEqual(["T1"]);
      expect(projects.cardsNow().counts.working).toBe(1);
      // Between two reads of the page only the crew's list moves: a card read before its Commander started counts it too.
      const before = model.projectSummary({
        name: "Site",
        plan: [task("T1", "doing")],
        holds: [{ id: "D1", origin: "T1", state: "open", prompt: "Keep it?" }],
      });
      expect(before.working).toEqual([]);
      const on = { live: [{ task: "T1", name: "cmd-site-1" }], unheard: [] };
      const after = model.cardNow(before, on);
      expect(after.working.map((w: { id: string }) => w.id)).toEqual(["T1"]);
      expect(after.other).toEqual([]);
    });
    it("'No plan yet' is said once the machine's values say there is none", async () => {
      const v = joined();
      v.set("spacedocks", "pc.Site.listing", {
        name: "Site",
        path: "/work/site",
      });
      const r = await card();
      expect([r.noPlan, r.part]).toEqual([true, false]);
    });
    afterAll(() => {
      const p = projects.projectsPage();
      for (const m of Object.values(p.data)) if (m instanceof Map) m.clear();
      p.data.listed = [];
      Object.assign(p, { at: 0, busy: 0, slowBusy: 0, rows: null });
    });
  });

  describe("Decisions and the Dashboard", () => {
    it("the Decisions header reads before it says nothing waits", () => {
      lib.setLivePending(true);
      expect(decisions.decisionsHeader()).not.toContain("Nothing waiting");
    });
    it("the Dashboard's grey lines say what is read from the first moment", () => {
      const quiet = { ...cx, spawn: () => {}, notify: () => {} };
      // While the store is waited for the page starts no read: one never run would stay "busy" for the files after this one.
      lib.setLivePending(true);
      expect(said(() => dash.dashboardView({}, theme, quiet))).toContain(
        "Reading the projects…",
      );
    });
    it("no machine in the list is a dash, never 0", () => {
      const t = dash.machinesTile([], theme);
      expect(t.value).toBe("–");
      expect(isLoading(t.sub)).toBe(true);
    });
    it("the failure log is not 'being read' while the store is away", () => {
      const wait = { value: "…", sub: "reading the failure log", tone: "wait" };
      expect(dash.wasteSaid(wait)).toEqual(wait);
      lib.setLiveWho({ here: "mac" });
      lib.setLiveState({ phase: "down", error: "refused" });
      expect(dash.wasteSaid(wait).sub).toContain("not known");
      expect(dash.wasteSaid(wait).value).toBe("–");
    });
  });
});
