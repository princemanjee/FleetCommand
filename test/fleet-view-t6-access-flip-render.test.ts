// Task P4.SS1.SH1.T6: the palette's access-flip command is consumed while the agent page draws. The first build
// called saveAccess(cx) inside agentPage(t, p, name), which had no cx: the real PC window showed "This view could
// not be re-rendered … cx is not defined" and nothing was saved. Here the real agent page is drawn with a flip
// pending, and the programs the mod would start are caught: `agent set`, then `agent join` for a terminal-only
// agent, each once.
//   bun test test/fleet-view-t6-access-flip-render.test.ts
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  notifyCalls,
  resetSharedStore,
  setExecHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const pl = { platform: process.platform as Platform };
const modDir = joinPath(pl, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(pl, modDir, f)).href);
const theme = new Proxy({} as Record<string, string>, { get: () => "#808080" });
const cx = {
  notify: () => {},
  stop_propagation: () => {},
  spawn: (fn: (c: unknown) => unknown) => fn(cx),
  timer: { after: (_ms: number, fn: () => void) => fn() },
};
const settle = () => new Promise((r) => setTimeout(r, 80));
const programs: string[][] = [];

describe("access-flip drawn on the real agent page", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let ws: any;
  beforeAll(async () => {
    ws = await load("workspace.js");
    setRecordElements(true);
  });
  afterAll(() => {
    setRecordElements(false);
    resetSharedStore();
  });
  beforeEach(() => {
    programs.length = 0;
    notifyCalls.length = 0;
    resetSharedStore();
    setExecHandler(
      async (command, args) => {
        const w = (args ?? []).map(String);
        programs.push([command, ...w]);
        const i = w.indexOf("agent");
        if (i >= 0 && w[i + 1] === "set")
          return {
            code: 1,
            stdout: "",
            stderr: "fleetctl agent set: no agent named first-mate",
          };
        return { code: 0, stdout: "ok", stderr: "" };
      },
      { raw: true },
    );
  });

  it("flips rog once, saves with set then join, draws without throwing and shows no error toast", async () => {
    const p = {
      slug: "local:FleetCommand",
      name: "FleetCommand",
      fleet: "local",
      status: "active",
      machines: ["windows", "rog"],
      agents: [{ name: "first-mate", machines: ["windows"], sudo: [] }],
      tasks: [],
      events: [],
    };
    const w = Object.create(ws.Workspace.prototype);
    Object.assign(w, {
      machines: [{ name: "windows", here: true }, { name: "rog" }],
      projects: [],
      events: [],
      width: 1200,
      contentW: () => 1100,
      reload: () => {},
    });
    sharedStore.set("mp.accessCmd", {
      slug: p.slug,
      agent: "first-mate",
      machine: "rog",
      kind: "on",
      at: Date.now(),
    });
    expect(() => w.agentPage(theme, p, "first-mate", cx)).not.toThrow();
    await settle();
    expect(w.agentAccess.rog.on).toBe(true);
    const agentCalls = programs
      .map((a) => a.slice(a.indexOf("agent")))
      .filter((a) => a[0] === "agent");
    expect(agentCalls.map((a) => a.slice(0, 3))).toEqual([
      ["agent", "set", "first-mate"],
      ["agent", "join", "first-mate"],
    ]);
    expect(agentCalls[1]).toContain("--machines");
    expect(notifyCalls.filter((n) => n.level === "error")).toEqual([]);
    // drawn again: the same command does not flip a second time
    w.agentPage(theme, p, "first-mate", cx);
    await settle();
    expect(w.agentAccess.rog.on).toBe(true);
    expect(programs.filter((a) => a.includes("agent")).length).toBe(2);
  });
});
