// Task P30.SS1.SH1.T13 (the owner's order of 23 Dec 12:16): each opened page's data is kept in a small file of its own and
// drawn at once on the next visit; then only changes are read. Nothing is loaded for a page that is not open.
import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveSave } from "../src/screen-helpers.ts";
import { clientOf, FakeStore } from "./fake-live-store.ts";
import { WHOLE_PAGE } from "./whole-page.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const cache: any = await import("../mods/fleet-view/pagecache.js");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One window: its values, its page and project on screen, and the fleet home its caches are kept in. */
function windowOn(home: string, s: FakeStore, clock = {}) {
  const values = new store.LiveValues();
  const cursors = new Map();
  const at = {
    view: { ...WHOLE_PAGE } as { kind: string; slug?: string },
    project: "Alpha" as string | null,
  };
  const readFiles: string[] = [];
  const pages = cache.createPages({
    values,
    cursors,
    view: () => at.view,
    project: () => (at.project ? { name: at.project, machine: "mac" } : null),
    meta: () => ({ here: "pc", home: "mac" }),
    readFile: async (page: string, name: string) => {
      const p = join(home, "live", "pages", page, name);
      readFiles.push(`${page}/${name}`);
      return existsSync(p) ? readFileSync(p, "utf8") : null;
    },
    writeFile: async (name: string, text: string) =>
      writeFileSync(join(home, name), text),
    commit: async (name: string, page: string) =>
      liveSave(join(home, name), home, Date.now(), page),
    sleep,
    ...clock,
  });
  const client = clientOf(s, values, cursors);
  return {
    values,
    at,
    pages,
    readFiles,
    /** What the fill does: the open page's reads, then its cache is saved. */
    async poll() {
      const plan = pages.plan();
      const r = await client.pollOne(plan.reads);
      if (r.ok) await plan.done();
      return r;
    },
  };
}

function filled() {
  const s = new FakeStore();
  s.put("fleet", "mac._.machine", { version: "1" });
  for (const sd of ["Alpha", "Beta"]) {
    s.put("spacedocks", `mac.${sd}.listing`, { name: sd });
    s.put("spacedocks", `mac.${sd}.summary`, { open: [], recent: [] });
    for (let i = 0; i < 5; i++)
      s.put("tasks", `mac.${sd}.T${i}`, { id: `T${i}`, status: "todo" });
  }
  s.put("decisions", "mac.Alpha.H1", { kind: "hold", id: "H1" });
  s.put("decisions", "mac.Alpha.H2", {
    kind: "hold",
    id: "H2",
    answer: { at: "x" },
  });
  return s;
}

async function withHome(f: (home: string) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "page-cache-"));
  try {
    await f(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("a page's cache", () => {
  test("a page is not ready before its first read, and only its own data came", () =>
    withHome(async (home) => {
      const s = filled();
      const w = windowOn(home, s);
      await w.pages.open();
      expect(w.pages.ready()).toBe(false);
      await w.poll();
      expect(w.pages.ready()).toBe(true);
      expect(w.values.keys("tasks").length).toBe(5);
      expect(s.sent.some((x) => x.includes("Beta.T"))).toBe(false);
      // A whole project has its decisions too; nobody else's are asked for.
      expect(
        s.sent.filter(
          (x) => x.includes("$KV.decisions") && !x.includes("Alpha"),
        ),
      ).toEqual([]);
    }));

  // Task P30.SS1.SH1.T64: the runtime ends a step past 50 ms without a word, and the poll that waited for the save ended with it.
  test("is saved in short steps", () =>
    withHome(async (home) => {
      const s = filled();
      for (let i = 0; i < 300; i++)
        s.put("tasks", `mac.Alpha.M${i}`, { id: `M${i}`, status: "todo" });
      let t = 1_000_000;
      let from = t;
      let longest = 0;
      const w = windowOn(home, s, {
        now: () => ++t, // each look at the clock is a millisecond of work
        sleep: async (ms: number) => {
          longest = Math.max(longest, t - from);
          await sleep(0);
          t += ms;
          from = t;
        },
      });
      await w.pages.open();
      await w.poll();
      expect(w.pages.saves()).toBeGreaterThan(0);
      expect(longest).toBeLessThan(cache.SAVE_SLICE_MS * 3);
    }));

  test("whose save was cut off is saved after the next read, though nothing changed", () =>
    withHome(async (home) => {
      const s = filled();
      let cut = false;
      const w = windowOn(home, s, {
        sleep: (ms: number) => (cut ? new Promise(() => {}) : sleep(ms)),
      });
      await w.pages.open();
      cut = true;
      w.poll(); // never ends, as a step the runtime cut off
      await sleep(50);
      expect(w.pages.ready()).toBe(true);
      expect(w.pages.saves()).toBe(0);
      cut = false;
      await w.poll();
      const b = windowOn(home, s);
      await b.pages.open();
      expect(b.values.keys("tasks").length).toBe(5);
    }));

  test("the next window draws the page from its cache with the store down, then reads only changes", () =>
    withHome(async (home) => {
      const s = filled();
      const a = windowOn(home, s);
      await a.pages.open();
      await a.poll();
      s.sent = [];
      const b = windowOn(home, s);
      await b.pages.open();
      expect(b.pages.ready()).toBe(true); // before any poll
      expect(b.values.keys("tasks").length).toBe(5);
      expect(b.values.get("spacedocks", "mac.Alpha.listing").name).toBe(
        "Alpha",
      );
      expect(s.sent).toEqual([]);
      s.put("tasks", "mac.Alpha.T2", { id: "T2", status: "done" });
      await b.poll();
      expect(s.sent).toEqual(["$KV.tasks.mac.Alpha.T2"]);
      expect(b.values.get("tasks", "mac.Alpha.T2").status).toBe("done");
    }));

  test("another project's page is its own cache, read only when it is opened", () =>
    withHome(async (home) => {
      const s = filled();
      const a = windowOn(home, s);
      await a.pages.open();
      await a.poll();
      a.at.project = "Beta";
      expect(a.pages.ready()).toBe(false);
      await a.pages.open();
      await a.poll();
      expect(a.pages.ready()).toBe(true);
      const b = windowOn(home, s);
      await b.pages.open();
      expect(b.readFiles.some((f) => f.includes("Beta"))).toBe(false);
      expect(
        b.values.keys("tasks").every((k: string) => k.includes("Alpha")),
      ).toBe(true);
      const text = readFileSync(
        join(home, "live", "pages", "project--Alpha--mac", "last.json"),
        "utf8",
      );
      expect(text.includes("Beta.T")).toBe(false);
    }));

  test("a value read this run is never put back by an older cache", () =>
    withHome(async (home) => {
      const s = filled();
      const a = windowOn(home, s);
      await a.pages.open();
      await a.poll();
      const b = windowOn(home, s);
      b.values.set("tasks", "mac.Alpha.T0", { id: "T0", status: "newer" });
      await b.pages.open();
      expect(b.values.get("tasks", "mac.Alpha.T0").status).toBe("newer");
    }));

  test("a page opened while another is read is not taken for read, and the caches do not mix", () =>
    withHome(async (home) => {
      const s = filled();
      const w = windowOn(home, s);
      await w.pages.open();
      const plan = w.pages.plan();
      w.at.project = "Beta"; // the owner clicks another project before the read is done
      expect((await clientOf(s, w.values).pollOne(plan.reads)).ok).toBe(true);
      await plan.done();
      expect(w.pages.ready()).toBe(false);
      expect(
        w.values.keys("tasks").every((k: string) => k.includes("Alpha")),
      ).toBe(true);
      expect(
        existsSync(
          join(home, "live", "pages", "project--Alpha--mac", "last.json"),
        ),
      ).toBe(true);
      expect(
        existsSync(join(home, "live", "pages", "project--Beta--mac")),
      ).toBe(false);
    }));

  test("a quiet read saves nothing again", () =>
    withHome(async (home) => {
      const s = filled();
      const w = windowOn(home, s);
      await w.pages.open();
      await w.poll();
      const saves = w.pages.saves();
      await w.poll();
      expect(w.pages.saves()).toBe(saves);
    }));

  test("Decisions reads only the open ones the summaries name", () =>
    withHome(async (home) => {
      const s = filled();
      s.put("spacedocks", "mac.Alpha.summary", { open: ["H1"], recent: [] });
      const w = windowOn(home, s);
      w.at.view = { kind: "decisions" };
      await w.pages.open();
      await w.poll();
      expect(w.values.keys("decisions")).toEqual(["mac.Alpha.H1"]);
      // Answered elsewhere: the summary drops it, and the window gets its answered value, not a stale open one.
      s.put("decisions", "mac.Alpha.H1", {
        kind: "hold",
        id: "H1",
        answer: { at: "y" },
      });
      s.put("spacedocks", "mac.Alpha.summary", { open: [], recent: [] });
      await w.poll();
      expect(w.values.get("decisions", "mac.Alpha.H1").answer.at).toBe("y");
    }));

  test("Decisions with no summary anywhere reads every decision: none that waits is missed", () =>
    withHome(async (home) => {
      const s = filled();
      for (const sd of ["Alpha", "Beta"])
        s.del("spacedocks", `mac.${sd}.summary`);
      const w = windowOn(home, s);
      w.at.view = { kind: "decisions" };
      await w.pages.open();
      await w.poll();
      expect(w.values.keys("decisions").length).toBe(2);
    }));

  test("a page with nothing of its own is drawn from the shared cache", () =>
    withHome(async (home) => {
      const s = filled();
      const a = windowOn(home, s);
      a.at.view = { kind: "mailbox" };
      await a.pages.open();
      expect(a.pages.ready()).toBe(false);
      await a.poll();
      const b = windowOn(home, s);
      b.at.view = { kind: "mailbox" };
      await b.pages.open();
      expect(b.pages.ready()).toBe(true);
    }));

  test("only the copy the page shows is read, not every machine's", () =>
    withHome(async (home) => {
      const s = filled();
      s.put("tasks", "pc.Alpha.T1", { id: "T1", status: "todo" });
      const w = windowOn(home, s);
      await w.pages.open();
      await w.poll();
      expect(
        w.values.keys("tasks").every((k: string) => k.startsWith("mac.")),
      ).toBe(true);
    }));

  test("live-save refuses a page name that leaves the pages folder", () =>
    withHome(async (home) => {
      writeFileSync(join(home, "live-last.a-b.tmp"), "x");
      expect(() =>
        liveSave(join(home, "live-last.a-b.tmp"), home, Date.now(), "../x"),
      ).toThrow();
    }));
});

// The supervisor's message 29: the Mac's chat of a PC agent said "No messages yet"; it is read from the local copy.
describe("the messages of the project in view", () => {
  const line = (n: number) => ({
    id: `m${n}`,
    kind: "message.say",
    text: `line ${n}`,
  });

  test("the newest of the project come from every machine, however busy the others are, and are back in a new window at once", () =>
    withHome(async (home) => {
      const s = filled();
      s.log("mac.Alpha.m1", line(1));
      s.log("pc.Alpha.m2", line(2));
      for (let i = 10; i < 40; i++) s.log(`pc.Beta.m${i}`, line(i));
      s.log("pc.Alpha.m3", line(3));
      const w = windowOn(home, s);
      w.at.view = { kind: "mailbox" };
      await w.pages.open();
      expect(w.pages.chatReady()).toBe(false);
      await w.poll();
      expect(w.values.keys("log").sort()).toEqual([
        "mac.Alpha.m1",
        "pc.Alpha.m2",
        "pc.Alpha.m3",
      ]);
      expect(w.pages.chatReady()).toBe(true);

      const again = windowOn(home, s);
      again.at.view = { kind: "topology" }; // another page: the chat's cache is the same
      await again.pages.open();
      expect(again.values.get("log", "pc.Alpha.m3")?.text).toBe("line 3");
      expect(again.pages.chatReady()).toBe(true);
      s.sent = [];
      s.log("pc.Alpha.m4", line(4));
      await again.poll();
      expect(s.sent.filter((x) => x.startsWith("log."))).toEqual([
        "log.pc.Alpha.m4",
      ]);
    }));

  test("only the newest lines are kept, looking back as far as needed", async () => {
    const s = new FakeStore();
    for (let i = 0; i < 12; i++) {
      s.log(`pc.Alpha.m${i}`, line(i));
      for (let k = 0; k < 9; k++) s.log(`pc.Beta.x${i}-${k}`, line(k));
    }
    const values = new store.LiveValues();
    const c = store.createLiveClient({
      join: { machine: "pc", host: "store", wsPort: 1 },
      connect: async () => s.connect(),
      password: async () => ({ ok: true, value: "x" }),
      values,
      pageBatch: 3,
      logLookBack: 10,
      sleep,
      answerMs: 1000,
      pollLimitMs: 5000,
    });
    const r = await c.pollOne([
      { bucket: "log", filter: "*.Alpha.>", last: 4 },
    ]);
    expect(r.ok).toBe(true);
    expect(values.keys("log")).toEqual(
      [8, 9, 10, 11].map((n) => `pc.Alpha.m${n}`),
    );
  });
});
