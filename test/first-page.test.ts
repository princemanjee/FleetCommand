// Task P30.SS1.SH1.T19: the FIRST page of a freshly opened window, whichever it is, is drawn from the local copy; until its
// values are read it says it is reading, never "none", "nothing" or 0; and Dollars wasted is the failure log's own total.
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveSave } from "../src/screen-helpers.ts";
import { clientOf, FakeStore } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const reads: Any = await import(mod("pagereads.js"));
const live: Any = await import(mod("livepages.js"));
const lib: Any = await import(mod("lib.js"));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OLD = "0.10.3 (e384aa41 2026-12-23)"; // a watcher that keeps no summaries
const NEWER = "0.10.3 (21f0602f 2026-12-24)";
const cx: Any = {
  timer: { after: (ms: number, f: () => void) => void setTimeout(f, ms) },
};

// Every test file of one Bun process shares the mod's state: the machine and the store values set here made the Dashboard's
// totals of the next file (b19-dashboard-totals) read from this file's copy (task P30.SS2.SH2.T4). All is put back.
let putBack = () => {};
let valuesBefore = new Map<string, Map<string, Any>>();
beforeAll(() => {
  putBack = mock.keepModState();
  valuesBefore = new Map(
    [...lib.liveValues().buckets].map(([b, m]: [string, Map<string, Any>]) => [
      b,
      new Map(m),
    ]),
  );
});
afterAll(() => {
  const v = lib.liveValues();
  for (const b of [...v.buckets.keys()]) {
    const was = valuesBefore.get(b);
    for (const k of v.keys(b)) if (!was?.has(k)) v.set(b, k, undefined);
    for (const [k, x] of was ?? []) v.set(b, k, x);
  }
  putBack();
});

describe("the page on screen before its values are read", () => {
  const pages = { ready: true, base: true, opening: false };
  const lend = () =>
    lib.setLivePages({
      ready: () => pages.ready,
      baseReady: () => pages.base,
      opening: () => pages.opening,
    });
  const show = (kind: string) => mock.sharedStore.set("mp.view", { kind });
  const fill = () => {
    const v = lib.liveValues();
    v.set("spacedocks", "mac.Alpha.listing", { name: "Alpha" });
    v.set("spacedocks", "mac.Alpha.summary", { open: [], recent: [] });
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live" });
  };
  afterEach(() => {
    Object.assign(pages, { ready: true, base: true, opening: false });
    lib.setLivePending(false);
    lib.setLiveStepper(null);
    lib.setLivePages(null);
    lib.setLiveState({ phase: "off" });
    mock.sharedStore.delete("mp.view");
  });

  const FROM_COPY = [...reads.PAGES, "artifacts", "limits"];

  test("every page drawn from the copy says it is reading while the copy is on its way in", () => {
    lib.setLivePending(true);
    for (const kind of FROM_COPY) {
      show(kind);
      expect([kind, lib.livePageWait()]).toEqual([kind, "reading"]);
    }
  });

  test("and while the projects are still being built from it; then it draws", async () => {
    fill();
    lend();
    lib.setLiveStepper({ sleep });
    for (const kind of FROM_COPY) {
      show(kind);
      expect([kind, lib.livePageWait()]).toEqual([kind, "reading"]);
    }
    expect(lib.projectsBuildWanted()).toBe(true); // the wait itself asks for the build
    await lib.runProjectsBuild(sleep);
    for (const kind of FROM_COPY) {
      show(kind);
      expect([kind, lib.livePageWait()]).toEqual([kind, null]);
    }
  });

  test("a page with values of its own waits for them while its cache loads, also with the store down", () => {
    fill();
    lend();
    Object.assign(pages, { ready: false, opening: true });
    lib.setLiveState({ phase: "down", error: "no answer" });
    show("dashboard");
    expect(lib.livePageWait()).toBe("reading");
    pages.opening = false;
    expect(lib.livePageWait()).toBe("down");
  });

  test("a load waits for the page's values, and goes on when they are in", async () => {
    fill();
    lib.setLivePending(true);
    show("machines");
    let on = false;
    const load = lib.livePageRead(cx).then(() => {
      on = true;
    });
    await sleep(60);
    expect(on).toBe(false);
    lib.setLivePending(false);
    await load;
    expect(on).toBe(true);
  });

  test("a machine being measured is not Offline", () => {
    expect(lib.vmHealth({ ok: false, err: "Measuring…" }, null)[0]).toBe(
      "Checking",
    );
    expect(lib.vmHealth({ ok: false, err: "no route" }, null)[0]).toBe(
      "Not connected",
    );
  });
});

/** One window on `home`: its values and page caches, filled by `poll` from the store. */
function windowOn(
  home: string,
  s: FakeStore,
  kind = "dashboard",
  values: Any = new store.LiveValues(),
) {
  const cursors = new Map();
  const pages = cache.createPages({
    values,
    cursors,
    view: () => ({ kind }),
    project: () => ({ name: "Alpha", machine: "pc" }),
    meta: () => ({ here: "mac", home: "pc" }),
    readFile: async (page: string, name: string) => {
      const p = join(home, "live", "pages", page, name);
      return existsSync(p) ? readFileSync(p, "utf8") : null;
    },
    writeFile: async (name: string, text: string) =>
      writeFileSync(join(home, name), text),
    commit: async (name: string, page: string) =>
      liveSave(join(home, name), home, Date.now(), page),
    sleep,
  });
  const client = clientOf(s, values, cursors);
  return {
    values,
    pages,
    async poll() {
      const plan = pages.plan();
      const r = await client.pollOne(plan.reads);
      if (r.ok) await plan.done();
      return r;
    },
  };
}
async function withHome(f: (home: string) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "first-page-"));
  try {
    await f(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
function olderFleet() {
  const s = new FakeStore();
  s.put("fleet", "pc._.machine", { name: "pc", version: OLD });
  s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha" });
  s.put("spacedocks", "pc.Alpha.summary", {
    agents: { T1: { task: "T1", live: { status: "working" } } },
    open: [],
    recent: [],
  });
  s.put("agents", "pc.Alpha.T1", { task: "T1", state: "done" });
  s.put("decisions", "pc.Alpha.H1", { kind: "hold", id: "H1" });
  s.put("decisions", "pc.Alpha.H2", {
    kind: "hold",
    id: "H2",
    answer: { at: "x" },
  });
  s.put("tasks", "pc.Alpha.T1", { id: "T1", status: "done" });
  return s;
}

describe("the first page's own small slice", () => {
  test("what every page shares is drawn first, without answered decisions; an ended agent does not run in it", () =>
    withHome(async (home) => {
      const s = olderFleet();
      await windowOn(home, s, "projects-page").poll();
      const b = windowOn(home, s, "projects-page");
      let first: string[] = [];
      await b.pages.open(() => {
        first = [
          ...b.values.keys("decisions"),
          ...b.values.keys("agents"),
          ...b.values.keys("tasks"),
        ];
      });
      expect(first).toEqual(["pc.Alpha.H1", "pc.Alpha.T1"]);
      expect(
        live.pageValues(b.values, null).get("agents", "pc.Alpha.T1").live,
      ).toBeUndefined();
      // The rest follows.
      expect(b.values.keys("decisions").sort()).toEqual([
        "pc.Alpha.H1",
        "pc.Alpha.H2",
      ]);
      expect(b.values.keys("tasks")).toEqual(["pc.Alpha.T1"]);
    }));

  test("a window without the answered decisions' cache reads them again, none is missed", () =>
    withHome(async (home) => {
      const s = olderFleet();
      await windowOn(home, s).poll();
      rmSync(join(home, "live", "pages", cache.OLDER_NAME), {
        recursive: true,
      });
      const b = windowOn(home, s);
      await b.pages.open();
      expect(b.values.keys("decisions")).toEqual(["pc.Alpha.H1"]);
      await b.poll();
      expect(b.values.keys("decisions").sort()).toEqual([
        "pc.Alpha.H1",
        "pc.Alpha.H2",
      ]);
    }));

  test("a page that was read and holds nothing is read, not missing", () =>
    withHome(async (home) => {
      const s = olderFleet();
      await windowOn(home, s, "assimilations").poll();
      const b = windowOn(home, s, "assimilations");
      await b.pages.open();
      expect(b.pages.ready()).toBe(true);
    }));

  const LONG = { desc: "long ".repeat(50), detail: { why: "w" } };
  test("a project's Tasks are drawn without their long texts first; the texts follow", () =>
    withHome(async (home) => {
      const s = olderFleet();
      s.put("tasks", "pc.Alpha.T2", { id: "T2", status: "todo", ...LONG });
      await windowOn(home, s, "projects-page").poll();
      const b = windowOn(home, s, "projects-page");
      let first: Any = null;
      await b.pages.open(null, () => {
        first = b.values.get("tasks", "pc.Alpha.T2");
      });
      expect(first).toEqual({ id: "T2", status: "todo", cut: true });
      const whole = { id: "T2", status: "todo", ...LONG };
      expect(b.values.get("tasks", "pc.Alpha.T2")).toEqual(whole);
      // A quiet read brings nothing, a change is read.
      s.put("tasks", "pc.Alpha.T2", { ...whole, status: "done" });
      await b.poll();
      expect(b.values.get("tasks", "pc.Alpha.T2")).toEqual({
        ...whole,
        status: "done",
      });
    }));

  test("a project's messages are in before the page is drawn from its own part", () =>
    withHome(async (home) => {
      const s = olderFleet();
      await windowOn(home, s, "project").poll();
      const b = windowOn(home, s, "project");
      let chatIn: Any = null;
      await b.pages.open(null, () => {
        chatIn = b.pages.chatReady();
      });
      expect(chatIn).toBe(true);
    }));

  // Seen on the PC on 24 Dec after its watcher was upgraded: the shared cache still held the agent at work, the page's cache
  // knew it had ended, and the page's place said that change was read. The agent stayed under Running agents for good.
  const ended = async (home: string) => {
    const s = olderFleet();
    s.put("agents", "pc.Alpha.T7", { task: "T7", live: { status: "working" } });
    await windowOn(home, s, "projects-page").poll(); // the shared cache, with T7 at work
    s.put("fleet", "pc._.machine", { name: "pc", version: NEWER });
    s.put("agents", "pc.Alpha.T7", { task: "T7", state: "done" });
    const base = join(home, "live", "pages", "base");
    const kept = join(home, "base-then");
    cpSync(base, kept, { recursive: true });
    await windowOn(home, s, "projects-page").poll(); // the page's own cache, with T7 ended
    rmSync(base, { recursive: true });
    cpSync(kept, base, { recursive: true });
    return s;
  };
  test("an agent that ended is not running because another cache is older", () =>
    withHome(async (home) => {
      const s = await ended(home);
      const c = windowOn(home, s, "projects-page");
      await c.pages.open();
      expect(c.values.get("agents", "pc.Alpha.T7").live).toBeUndefined();
      await c.poll();
      expect(c.values.get("agents", "pc.Alpha.T7").live).toBeUndefined();
    }));

  test("a page's cache older than the shared one: its summary says who runs, until the page is read", () =>
    withHome(async (home) => {
      const s = new FakeStore();
      const summary = (agents: Any) =>
        s.put("spacedocks", "pc.Alpha.summary", {
          agents,
          open: [],
          recent: [],
        });
      const T7 = { task: "T7", class: "claude-code" };
      const working = { ...T7, live: { status: "working" } };
      s.put("fleet", "pc._.machine", { name: "pc", version: NEWER });
      s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha" });
      s.put("agents", "pc.Alpha.T7", working);
      summary({ T7: working });
      await windowOn(home, s, "projects-page").poll();
      await sleep(5);
      s.put("agents", "pc.Alpha.T7", T7);
      summary({});
      await windowOn(home, s, "mailbox").poll(); // only the shared cache is saved again
      // What Tasks lists, through lib.js as the window draws it.
      const c = windowOn(home, s, "projects-page", lib.liveValues());
      await c.pages.open();
      expect(c.values.get("agents", "pc.Alpha.T7")).toEqual(working);
      lib.setLiveWho({ here: "pc", home: "pc" });
      lib.setLiveState({ phase: "live" });
      lib.setLivePages(c.pages);
      mock.sharedStore.set("mp.view", { kind: "projects-page" });
      const slug = lib.liveProjectsNow().find((p: Any) => p.name === "Alpha");
      mock.sharedStore.set("mp.project", slug.slug);
      const runs = () =>
        lib
          .liveProjectsNow()
          .flatMap((p: Any) => p.agents)
          .filter((a: Any) => a.liveStatus)
          .map((a: Any) => a.task);
      expect(c.pages.behind()).toBe(true);
      expect(runs()).toEqual([]);
      await c.poll();
      expect(c.pages.behind()).toBe(false);
      expect(runs()).toEqual([]);
      lib.setLivePages(null);
      lib.setLiveState({ phase: "off" });
      mock.sharedStore.delete("mp.view");
      mock.sharedStore.delete("mp.project");
    }));

  test("a cache an older build saved is drawn, and read whole again", () =>
    withHome(async (home) => {
      const s = olderFleet();
      const a = windowOn(home, s, "projects-page");
      await a.poll();
      // Its place says all was read, its value is an old one.
      const dir = join(home, "live", "pages", a.pages.current());
      for (const f of readdirSync(dir)) {
        const at = join(dir, f);
        const text = readFileSync(at, "utf8");
        writeFileSync(
          at,
          text
            .replace('"caches":2', '"caches":1')
            .replace('"state":"done"', '"live":{"status":"working"}'),
        );
      }
      rmSync(join(home, "live", "pages", "base"), { recursive: true });
      const b = windowOn(home, s, "projects-page");
      await b.pages.open();
      expect(b.pages.ready()).toBe(true);
      expect(b.values.get("agents", "pc.Alpha.T1").live).toBeDefined();
      await b.poll();
      expect(b.values.get("agents", "pc.Alpha.T1").live).toBeUndefined();
    }));

  test("a window without the texts' cache reads the Tasks whole", () =>
    withHome(async (home) => {
      const s = olderFleet();
      const whole = { id: "T2", status: "todo", ...LONG };
      s.put("tasks", "pc.Alpha.T2", whole);
      const a = windowOn(home, s, "projects-page");
      await a.poll();
      rmSync(join(home, "live", "pages", cache.textName(a.pages.current())), {
        recursive: true,
      });
      const b = windowOn(home, s, "projects-page");
      await b.pages.open();
      expect(b.values.get("tasks", "pc.Alpha.T2").cut).toBe(true);
      await b.poll();
      expect(b.values.get("tasks", "pc.Alpha.T2")).toEqual(whole);
    }));

  test("the money is in every page's slice", () => {
    for (const k of ["mac._.panel", "mac._.history", "mac._.waste"])
      expect([k, reads.inReads(reads.BASE, "spend", k)]).toEqual([k, true]);
  });
});

describe("Dollars wasted", () => {
  const report = (logTotal: number) =>
    JSON.stringify({
      ok: true,
      json: { file: "FAILURE-LOG.md", logTotal, count: 2, entries: [] },
    });
  /** An older watcher's report: parts, and a head without its totals. */
  const putReport = (s: FakeStore, rev: string, text: string) => {
    const half = Math.ceil(text.length / 2);
    const cut = [text.slice(0, half), text.slice(half)];
    cut.forEach((t, i) => {
      s.put("spend", `pc._.waste.part.${i}`, { rev, i, text: t });
    });
    s.put("spend", "pc._.waste", {
      ok: true,
      parts: 2,
      rev,
      chars: text.length,
    });
  };

  test("the next window has the log's total from its copy, with the report's list not kept", () =>
    withHome(async (home) => {
      const s = olderFleet();
      putReport(s, "r1", report(20203.22));
      const a = windowOn(home, s);
      await a.poll(); // finds a head without totals, so the list is asked for
      const b = windowOn(home, s);
      await b.pages.open();
      expect(live.liveWaste(b.values, "mac")?.logTotal).toBe(20203.22);
      expect(
        b.values.keys("spend").filter((k: string) => k.includes(".part.")),
      ).toEqual([]);
    }));

  test("a report that is there and cannot be read whole yet is being read, never 'no failure log'", () => {
    const v = new store.LiveValues();
    v.set("spend", "mac._.waste", { ok: true, json: { error: "no log" } });
    v.set("spend", "pc._.waste", { ok: true, parts: 2, rev: "r1" });
    expect(live.liveWaste(v, "mac")).toBeNull();
  });

  test("totals kept from the report before are shown, and the new list is asked for", () => {
    const brief = { logTotal: 5, count: 1 };
    expect(cache.OLDER_NAME).toBe("base-older");
    expect(live.bareWaste({ parts: 2, rev: "r2", brief, briefRev: "r1" })).toBe(
      true,
    );
    expect(live.bareWaste({ parts: 2, rev: "r2", brief })).toBe(false);
  });
});
