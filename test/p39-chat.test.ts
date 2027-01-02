// Task P39.SS2.SH2.T11: the chat reads 100 lines of each machine (instead of 400), always keeps every recent line of the
// owner, First Mate, Orchestrator and Director, and "Earlier" reads more from the live store.
import { afterEach, describe, expect, test } from "bun:test";
import { madeUpPlan, madeUpRecords } from "../dev/made-up-fleet.ts";
import { nothing, recordChanges } from "../src/livestore-keys.ts";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const reads: Any = await import(mod("reads-chat.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const lib: Any = await import(mod("lib.js"));
const chat: Any = await import(mod("chat.js"));
const live: Any = await import(mod("livepages.js"));

afterEach(() => {
  forgetLive(lib, mock.sharedStore);
});

const at = (n: number) =>
  new Date(Date.UTC(2026, 11, 25, 0, 0, n)).toISOString();

const say = (id: string, n: number, from: string, to = "admiral") => ({
  id,
  ts: at(n),
  kind: "message.say",
  from,
  to,
  text: `line ${id}`,
});

const report = (id: string, n: number) => ({
  id,
  ts: at(n),
  kind: "ship.report",
  from: "cmd-P1.SS1.SH1.T1",
  text: `report ${id}`,
});

/** Byte size of every log value the client holds after a poll. */
function logBytes(values: Any): number {
  let bytes = 0;
  for (const [, val] of values.entries("log"))
    bytes += Buffer.byteLength(JSON.stringify(val));
  return bytes;
}

describe("P39.SS2.SH2.T11: the chat reads the lines it shows", () => {
  test("opening a project with a made-up plan as large as the owner's sends at most 0.15 MB of chat lines", async () => {
    const plan = madeUpPlan("FleetCommand", 1200);
    const recs = madeUpRecords(plan);
    const s = new FakeStore();
    // Other machines' lines and the main voices written before the busy machine floods the log.
    s.log("rog.FleetCommand.r1", say("r1", 1, "ty", "first-mate"));
    s.log("mac.FleetCommand.m1", say("m1", 2, "ty", "first-mate"));
    s.log("mac.FleetCommand.o1", say("o1", 3, "orchestrator"));
    s.log("rog.FleetCommand.d1", say("d1", 4, "director"));
    s.log("mac.FleetCommand.f1", say("f1", 5, "first-mate"));
    for (const r of recs) {
      for (const c of recordChanges(
        { machine: "pc", spacedock: "FleetCommand" },
        r as Any,
        nothing,
      )) {
        if (c.bucket === "log" && c.op === "append") s.log(c.key, c.value);
      }
    }

    expect(reads.CHAT_LINES).toBe(100);

    const vNow = new store.LiveValues();
    const rNow = await clientOf(s, vNow).pollOne(
      reads.chatReads({ project: "FleetCommand", machines: ["mac", "rog"] }),
    );
    expect(rNow.ok).toBe(true);
    const bytesNow = logBytes(vNow);
    expect(bytesNow).toBeLessThanOrEqual(150_000);

    // Same store, old 400-line read: exceeds 0.15 MB (proves this check is red without the change).
    const vOld = new store.LiveValues();
    const rOld = await clientOf(s, vOld).pollOne(
      reads
        .chatReads({ project: "FleetCommand", machines: ["mac", "rog"] })
        .map((r: Any) => ({ ...r, last: 400 })),
    );
    expect(rOld.ok).toBe(true);
    expect(logBytes(vOld)).toBeGreaterThan(150_000);

    // With one busy machine, the other machines' lines and every main voice stay.
    const ids = new Set([...vNow.entries("log")].map(([, x]: Any) => x.id));
    for (const id of ["r1", "m1", "o1", "d1", "f1"]) expect(ids).toContain(id);
  });

  test("with a busy second machine, owner, First Mate, Orchestrator and Director lines beyond 100 are all kept", async () => {
    const s = new FakeStore();
    s.log("mac.FleetCommand.owner", say("owner", 1, "ty", "first-mate"));
    s.log("mac.FleetCommand.fm", say("fm", 2, "first-mate"));
    s.log("mac.FleetCommand.orch", say("orch", 3, "orchestrator"));
    s.log("mac.FleetCommand.dir", say("dir", 4, "director"));
    for (let i = 0; i < 250; i++)
      s.log(`mac.FleetCommand.mr${i}`, report(`mr${i}`, 10 + i));
    for (let i = 0; i < 250; i++)
      s.log(`pc.FleetCommand.pr${i}`, report(`pr${i}`, 1000 + i));

    const v = new store.LiveValues();
    const r = await clientOf(s, v).pollOne(
      reads.chatReads({ project: "FleetCommand", machines: ["mac"] }),
    );
    expect(r.ok).toBe(true);
    const ids = new Set([...v.entries("log")].map(([, x]: Any) => x.id));
    expect(ids).toContain("owner");
    expect(ids).toContain("fm");
    expect(ids).toContain("orch");
    expect(ids).toContain("dir");
    // 100 newest from * (pc), 100 newest from mac + 4 main voices = 204 lines.
    expect(ids.size).toBe(204);
  });

  test("Earlier asks the live store for more lines and reads older ones past the initial 100", async () => {
    const s = new FakeStore();
    for (let i = 0; i < 320; i++)
      s.log(`pc.FleetCommand.p${i}`, report(`p${i}`, i));

    const values = new store.LiveValues();
    const cursors = new Map();
    const client = clientOf(s, values, cursors);
    const pages = cache.createPages({
      values,
      cursors,
      view: () => ({ kind: "project", tab: "overview" }),
      project: () => ({ name: "FleetCommand", machine: "pc" }),
      chat: () => ({ name: "FleetCommand" }),
      meta: () => ({ here: "pc" }),
      sleep: async () => {},
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
    });

    const logReads = () =>
      pages
        .plan()
        .reads.flatMap((r: Any) => (typeof r === "function" ? r() : [r]))
        .filter((r: Any) => r.bucket === "log");

    // Initial read: 100 lines.
    await client.pollOne(logReads());
    expect(values.bucket("log").size).toBe(100);
    expect(values.get("log", "pc.FleetCommand.p0")).toBeUndefined();
    expect(values.get("log", "pc.FleetCommand.p220")).toBeDefined();

    // First "Earlier": grows to 200 lines and actually fetches older lines from FakeStore.
    expect(pages.readMoreChat("FleetCommand", 200)).toBe(true);
    expect(pages.chatLimit("FleetCommand")).toBe(200);
    await client.pollOne(logReads());
    expect(values.bucket("log").size).toBe(200);
    expect(values.get("log", "pc.FleetCommand.p120")).toBeDefined();
    expect(values.get("log", "pc.FleetCommand.p20")).toBeUndefined();

    // Second "Earlier": grows to 300 lines.
    expect(pages.readMoreChat("FleetCommand", 300)).toBe(true);
    expect(pages.chatLimit("FleetCommand")).toBe(300);
    await client.pollOne(logReads());
    expect(values.bucket("log").size).toBe(300);
    expect(values.get("log", "pc.FleetCommand.p20")).toBeDefined();

    pages.stop();
  });

  test("Chat.prototype.earlier asks the live store for more lines when nearing the start of what is held", () => {
    const asked: number[] = [];
    lib.setLivePages({
      readMoreChat: (_name: string, last: number) => {
        asked.push(last);
        return true;
      },
      chatLimit: () => asked.at(-1) ?? reads.CHAT_LINES,
    });
    const list = Array.from({ length: 100 }, (_, i) => ({
      id: `e${i}`,
      ts: at(i),
      type: "message",
      from: "first-mate",
      to: "ty",
      text: `msg ${i}`,
    }));
    const fakeChat: Any = {
      project: { name: "FleetCommand" },
      firstMateHome: () => false,
      homeChat: null,
      page: { earlier: 20, newer: 0, lines: list.slice(20) },
      lines: () => list,
      topLine: () => 0,
      scroll: null,
      placeLine: () => {},
    };
    const cx = { notify: () => {}, timer: { after: () => {} } };
    chat.Chat.prototype.earlier.call(fakeChat, cx);
    expect(asked).toEqual([reads.CHAT_LINES + reads.CHAT_MORE]);
    chat.Chat.prototype.earlier.call(fakeChat, cx);
    expect(asked).toEqual([
      reads.CHAT_LINES + reads.CHAT_MORE,
      reads.CHAT_LINES + reads.CHAT_MORE * 2,
    ]);
  });

  test("Activity tab still reads 400 log lines per machine while Overview reads 100", async () => {
    const s = new FakeStore();
    for (let i = 0; i < 450; i++)
      s.log(`pc.FleetCommand.a${i}`, report(`a${i}`, i));

    let tab = "overview";
    const values = new store.LiveValues();
    const cursors = new Map();
    const client = clientOf(s, values, cursors);
    const pages = cache.createPages({
      values,
      cursors,
      view: () => ({ kind: "project", tab }),
      project: () => ({ name: "FleetCommand", machine: "pc" }),
      chat: () => ({ name: "FleetCommand" }),
      meta: () => ({ here: "pc" }),
      sleep: async () => {},
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
    });

    const logReads = () =>
      pages
        .plan()
        .reads.flatMap((r: Any) => (typeof r === "function" ? r() : [r]))
        .filter((r: Any) => r.bucket === "log");

    // Overview: 100 lines.
    await client.pollOne(logReads());
    expect(values.bucket("log").size).toBe(100);
    expect(values.get("log", "pc.FleetCommand.a50")).toBeUndefined();

    // Activity tab: widens to 400 lines so it shows what it showed before.
    tab = "activity";
    await client.pollOne(logReads());
    expect(values.bucket("log").size).toBe(400);
    expect(values.get("log", "pc.FleetCommand.a50")).toBeDefined();
    expect(values.get("log", "pc.FleetCommand.a49")).toBeUndefined();

    pages.stop();
  });

  test("an opened ticket's agent loaded alone does not jump to the front of the chat's side list", () => {
    const v = new store.LiveValues();
    v.set("fleet", "pc._.machine", { version: "1" });
    v.set("spacedocks", "pc.Alpha.listing", {
      name: "Alpha",
      path: "/x/Alpha",
    });
    v.set("spacedocks", "pc.Alpha.summary", {
      agents: {
        "P1.SS1.SH1.T1": {
          name: "cmd-P1.SS1.SH1.T1",
          task: "P1.SS1.SH1.T1",
          live: { status: "working" },
        },
        "P1.SS1.SH1.T2": {
          name: "cmd-P1.SS1.SH1.T2",
          task: "P1.SS1.SH1.T2",
          live: { status: "working" },
        },
        "P1.SS1.SH1.T3": {
          name: "cmd-P1.SS1.SH1.T3",
          task: "P1.SS1.SH1.T3",
          live: { status: "working" },
        },
      },
    });
    // ticketReads loads the opened ticket's agent record alone before the rest of the roster.
    v.set("agents", "pc.Alpha.P1.SS1.SH1.T3", {
      name: "cmd-P1.SS1.SH1.T3",
      task: "P1.SS1.SH1.T3",
      class: "claude-code",
      rank: "build",
      live: { status: "working" },
    });

    const seen = live.pageValues(v, null);
    const [project] = live.liveProjects(seen, {
      here: "pc",
      build: (planItems: Any[]) => ({
        tasks: planItems,
        ships: [],
        spaceStations: [],
      }),
      slug: (f: string, n: string) => `${f}/${n}`,
      normalizeAgent: (a: Any) => a,
    });
    expect(chat.sideAgents(project, [])).toEqual([
      "cmd-P1.SS1.SH1.T1",
      "cmd-P1.SS1.SH1.T2",
      "cmd-P1.SS1.SH1.T3",
    ]);
  });
});
