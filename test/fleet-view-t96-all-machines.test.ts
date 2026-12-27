// Task P30.SS1.SH1.T96, second part: on 26 Dec 2026 the chat said "The messages of FleetCommand on rog could not be read just
// now" with the machine right there, and after a new script runtime the lines of the other two machines were gone.
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatTail } from "../src/chat-log.ts";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const reads: Any = await import(mod("pagereads.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const kept: Any = await import(mod("chatkept.js"));
const saved: Any = await import(mod("chatsaved.js"));

const home = realpathSync(mkdtempSync(join(tmpdir(), "fv-t96-kept-")));
beforeAll(() => {
  // A test file before this one in the process may leave its own answer to a file read (fleet-view-t32-editor.test.ts does):
  // here files are read from the disk, as when the file runs alone.
  mock.resetReadTextFileHandler();
  mock.setHomes({ appHome: home });
});
afterAll(() => {
  mock.setHomes({ appHome: null });
  rmSync(home, { recursive: true, force: true });
});
afterEach(() => {
  mock.sharedStore.delete("mp.project");
  forgetLive(lib, mock.sharedStore);
});

const at = (n: number) =>
  new Date(Date.UTC(2026, 11, 25, 0, 0, n)).toISOString();
const said = (id: string, n: number, from = "ty", to = "first-mate") => ({
  id,
  ts: at(n),
  kind: "message.say",
  from,
  to,
  text: `line ${id}`,
});
const event = (id: string, n: number, from = "ty") => ({
  id,
  ts: at(n),
  kind: "message.say",
  type: "message",
  from,
  to: "first-mate",
  text: `line ${id}`,
});
const report = (id: string, n: number) => ({
  id,
  ts: at(n),
  kind: "ship.report",
  from: "cmd-P1.SS1.SH1.T1",
  text: `report ${id}`,
});

describe("the other machines' lines are read", () => {
  test("a busy machine's reports push out no line written on another machine, nor the owner's older ones", async () => {
    const s = new FakeStore();
    s.log("rog.FleetCommand.r1", said("r1", 1));
    s.log("mac.FleetCommand.m1", said("m1", 2));
    for (let i = 0; i < 900; i++)
      s.log(`mac.FleetCommand.x${i}`, report(`x${i}`, 10 + i));
    for (let i = 0; i < 900; i++)
      s.log(`pc.FleetCommand.p${i}`, report(`p${i}`, 2000 + i));
    const ids = async (machines?: string[]) => {
      const v = new store.LiveValues();
      const r = await clientOf(s, v).pollOne(
        reads.chatReads({ project: "FleetCommand", machines }),
      );
      expect(r.ok).toBe(true);
      return [...v.entries("log")].map(([, x]: Any) => x.id);
    };
    // The fault: the newest 400 of all machines are one machine's reports.
    expect(await ids()).not.toContain("r1");
    const all = await ids(["mac", "rog"]);
    expect(all).toContain("r1");
    expect(all).toContain("m1"); // beyond that machine's own newest 400
    expect(all.length).toBeLessThan(400 * 2 + 10);
  });

  test("the First Mate conversation's project is read with no project in view, from each other machine that lists it", () => {
    const values = new store.LiveValues();
    for (const m of ["pc", "mac", "rog"])
      values.set("spacedocks", `${m}.FleetCommand.listing`, {
        name: "FleetCommand",
      });
    values.set("spacedocks", "mac.Other.listing", { name: "Other" });
    const pages = cache.createPages({
      values,
      cursors: new Map(),
      view: () => ({ kind: "dashboard" }),
      project: () => null,
      mate: () => "FleetCommand",
      meta: () => ({ here: "pc" }),
      sleep: async () => {},
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
    });
    const filters = pages
      .plan()
      .reads.flatMap((r: Any) => (typeof r === "function" ? r() : [r]))
      .filter((r: Any) => r.bucket === "log")
      .map((r: Any) => r.filter);
    pages.stop();
    expect(filters).toEqual([
      "*.FleetCommand.>",
      "mac.FleetCommand.>",
      "rog.FleetCommand.>",
    ]);
  });

  test("in the First Mate's space, another machine's lines come from the local copy and no failure is said", async () => {
    const v = lib.liveValues();
    v.set("fleet", "pc._.machine", { watcher: { lastPassAt: at(0) } });
    v.set("fleet", "rog._.machine", { watcher: { lastPassAt: at(0) } });
    v.set("spacedocks", "rog.FleetCommand.listing", {
      name: "FleetCommand",
      path: "C:/FleetCommand",
    });
    v.set("log", "rog.FleetCommand.r1", said("r1", 1));
    lib.setLiveWho({ here: "pc", home: "pc" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({
      ready: () => true,
      baseReady: () => true,
      opening: () => false,
      chatReady: (n: string) => n === "FleetCommand",
      chatRead: () => true,
    });
    mock.sharedStore.set("mp.project", "herdr-fleet-hq");
    expect(lib.mateChatProject()).toBe("FleetCommand");
    await lib.listProjects();
    const got = await lib.loadEvents("rog:FleetCommand");
    expect(got.map((e: Any) => e.text)).toEqual(["line r1"]);
    expect(lib.chatNote(["rog:FleetCommand"])).toBeNull();
    mock.sharedStore.set("mp.project", "local:Other");
    expect(lib.mateChatProject()).toBeNull();
  });
});

describe("the last lines read are kept on disk", () => {
  test("a new script runtime has them again with the other machines away, and a shorter read takes none away", async () => {
    const id = "conversation-1";
    await kept.withKept(id, [
      { slug: "FleetCommand", events: [event("a", 1), event("b", 4)] },
      { slug: "rog:FleetCommand", events: [event("r", 2)] },
      { slug: "mac:FleetCommand", events: [event("m", 3)] },
    ]);
    await kept.saveKept(id);
    // A new runtime: memory gone, the file there.
    (globalThis as Any).__fvChatKept.clear();
    const parts = await kept.withKept(id, [
      { slug: "local:FleetCommand", events: [event("c", 5)] }, // a trimmed chat file
      { slug: "rog:FleetCommand", events: [] }, // could not be read
    ]);
    const of = (slug: string) =>
      parts.find((p: Any) => p.slug === slug)?.events.map((e: Any) => e.id);
    expect(of("local:FleetCommand")).toEqual(["a", "b", "c"]);
    expect(of("rog:FleetCommand")).toEqual(["r"]);
    expect(of("mac:FleetCommand")).toEqual(["m"]); // not even listed now
    expect(parts.find((p: Any) => p.slug === "mac:FleetCommand").kept).toBe(
      true,
    );
    expect(
      JSON.parse(readFileSync(kept.keptFile(id), "utf8")).copies[
        "rog:FleetCommand"
      ],
    ).toHaveLength(1);
  });

  test("the saved list takes in older lines of another machine, before one machine's reports", async () => {
    const reports = Array.from({ length: 500 }, (_x, i) => ({
      ...event(`p${i}`, 100 + i, "cmd-P1"),
      type: "task",
    }));
    const others = [event("r", 1), event("m", 2)];
    expect(await saved.saveChat("t96", { events: reports })).toBe(true);
    // As long as before and with the same newest line: it is another list all the same.
    expect(
      await saved.saveChat("t96", { events: [...others, ...reports] }),
    ).toBe(true);
    const back = (await saved.readSavedChat("t96")).events;
    expect(back).toHaveLength(saved.SAVED_MAX);
    expect(back.slice(0, 2).map((e: Any) => e.id)).toEqual(["r", "m"]);
  });

  test("a full file loses other agents' lines and the First Mate's oldest before any of the owner's", () => {
    const pad = "x".repeat(900);
    const list = Array.from({ length: 900 }, (_x, i) => ({
      ...event(`${i}`, i, ["ty", "first-mate", "cmd-P1"][i % 3]),
      text: i % 3 === 0 ? `owner ${i}` : pad,
    }));
    const body = kept.keptText("x", new Map([["local:A", list]]));
    expect(body.length).toBeLessThan(kept.KEPT_CHARS);
    const back = JSON.parse(body).copies["local:A"];
    expect(back.filter((e: Any) => e.from === "ty")).toHaveLength(300);
  });
});

describe("the chat file of a copy", () => {
  test("a trim keeps the owner's lines before the Ships' reports", () => {
    const rec = (kind: string, from: string, text: string) =>
      JSON.stringify({ kind, data: { from, text } });
    const lines = [
      rec("message.say", "ty", "the owner's first"),
      ...Array.from({ length: 200 }, (_x, i) =>
        rec("ship.report", "cmd", `report ${i} ${"r".repeat(80)}`),
      ),
      rec("message.say", "first-mate", "the answer"),
    ];
    const out = chatTail(lines.join("\n"), 4000);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(4000);
    expect(out).toContain("the owner's first");
    expect(out).toContain("report 199");
    expect(out).not.toContain("report 0 ");
    expect(out.trimEnd().endsWith(lines.at(-1) as string)).toBe(true);
  });
});
