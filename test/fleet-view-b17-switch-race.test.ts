// Bug B17 (P10.SS1.SH1.T21, mirrored as P2.SS1.SH1.T9): opening a slow spacedock and at once a fast one left
// the page on its loading skeleton until the next refresh. The slow load finished last and set the project and
// loadedKey to the slow spacedock while the view (and `wanted`) already named the fast one, so render started no
// new load. A load that finishes for a view no longer on screen is now dropped.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  resetWindowState,
  setAgentsList,
  setExecHandler,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const fleetAnswer = {
  fleets: {
    fleets: [
      {
        name: "local",
        local: true,
        version: "0.1.0",
        reachable: true,
        compatible: true,
      },
    ],
    unreachable: [],
  },
  groups: [
    {
      fleet: "local",
      ok: true,
      err: "",
      spacedocks: [
        { name: "slowdock", path: "/work/slowdock" },
        { name: "fastdock", path: "/work/fastdock" },
      ],
      agents: [],
      bearings: null,
    },
  ],
  sectors: [],
  here: { name: "mac", host: "mac" },
  home: null,
  supervisor: null,
  secrets: [],
  stats: null,
  terminals: [],
};
const snapshot = {
  plan: [],
  show: null,
  agents: [],
  ships: [],
  berths: [],
  holds: [],
  health: null,
  reservations: [],
  terminals: null,
};

// Every write the mod might attempt is caught here: the handler answers reads and refuses everything else.
const programs: string[][] = [];
let releaseSlow: () => void = () => {};

describe("switching spacedocks quickly (B17)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let lib: any, ws: any;
  beforeAll(async () => {
    lib = await load("lib.js");
    ws = await load("workspace.js");
    resetSharedStore();
    resetWindowState();
    setAgentsList([]);
    setTerminalsList([]);
    const slowGate = new Promise<void>((r) => {
      releaseSlow = r;
    });
    setExecHandler(
      async (_command, args = []): Promise<ExecResult> => {
        const a = args.map(String);
        programs.push(a);
        if (a.includes("screen") && a.includes("fleet"))
          return { code: 0, stdout: JSON.stringify(fleetAnswer), stderr: "" };
        if (a.includes("screen") && a.includes("snapshot")) {
          if (a.some((x) => x.includes("slowdock"))) await slowGate;
          return { code: 0, stdout: JSON.stringify(snapshot), stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "not in this test" };
      },
      { raw: true },
    );
    await lib.listProjects();
  });
  afterAll(() => resetSharedStore());

  it("shows the spacedock opened last, even when the one opened first finishes later", async () => {
    const slow = lib.cachedSpacedock("slowdock");
    const fast = lib.cachedSpacedock("fastdock");
    expect(slow?.slug).toBeTruthy();
    expect(fast?.slug).toBeTruthy();
    const w = Object.create(ws.Workspace.prototype);
    Object.assign(w, { usage: {}, projects: [], events: [] });
    const cx = {
      notify: () => {},
      spawn: (fn: (c: unknown) => unknown) => fn(cx),
    };
    const slowView = { kind: "project", slug: slow.slug, tab: "overview" };
    const fastView = { kind: "project", slug: fast.slug, tab: "overview" };

    // Render opens the slow spacedock, then (before it loads) the fast one.
    sharedStore.set("mp.view", slowView);
    const first = w.reload(cx);
    await new Promise((r) => setTimeout(r, 20));
    sharedStore.set("mp.view", fastView);
    await w.reload(cx);
    expect(w.project?.slug).toBe(fast.slug);

    // The slow load now finishes last.
    releaseSlow();
    await first;

    expect(w.loadedKey).toBe(w.key(fastView));
    expect(w.project?.slug).toBe(fast.slug);
    // Nothing the mod ran was a write: only reads of the fleet and snapshots.
    const reads = programs.filter(
      (a) =>
        a[0] === "screen" ||
        a[0] === "usage" ||
        (a[0] === "agent" && a[1] === "ls"),
    );
    expect(reads).toEqual(programs);
  });

  it("a page made anew by a switch of the look has the open project's last lines from its first draw (P30.SS1.SH1.T64)", async () => {
    const fast = lib.cachedSpacedock("fastdock");
    const slow = lib.cachedSpacedock("slowdock");
    const lines = [{ id: "m1", ts: "2026-12-26T01:00:00Z", text: "made up" }];
    lib.keepLists({ lines: { slug: fast.slug, events: lines } });
    const opened = async (slug: string) => {
      sharedStore.set("mp.view", { kind: "project", slug, tab: "overview" });
      const w = Object.create(ws.Workspace.prototype);
      Object.assign(w, { usage: {}, projects: [], events: [] });
      const drawn: unknown[] = [];
      const cx = {
        notify: () => {
          if (w.project) drawn.push([w.eventsOf, w.events]);
        },
        spawn: (fn: (c: unknown) => unknown) => fn(cx),
      };
      await w.reload(cx);
      return { w, first: drawn[0] };
    };
    expect((await opened(fast.slug)).first).toEqual([fast.slug, lines]);
    // Another project's lines are never taken for this one's, and its own are kept once they are read.
    const other = await opened(slow.slug);
    expect(other.first).toEqual([null, []]);
    expect(lib.keptLists().lines).toEqual({
      slug: slow.slug,
      events: other.w.events,
    });
    lib.keptLists().lines = undefined;
  });
});
