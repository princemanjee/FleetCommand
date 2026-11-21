// Task 154 (Mac acceptance): a spacedock page opened by its plain name ("go:project:wipEout", the
// form a person types or a link carries) loaded the spacedock under its full key ("local:wipEout")
// and then showed its loading skeleton for ever, because the page waited for a project whose key
// equals the name. The view now takes the loaded spacedock's key.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetReadTextFileHandler,
  resetSharedStore,
  setReadTextFileHandler,
  sharedStore,
  resetWindowState,
  setAgentsList,
  setExecHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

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
      spacedocks: [{ name: "alpha", path: "/work/alpha" }],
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

describe("a spacedock page opened by its plain name (task 154)", () => {
  let lib: Mod;
  beforeAll(async () => {
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    resetSharedStore();
    resetWindowState();
    setAgentsList([]);
    setTerminalsList([]);
    setExecHandler(
      async (_command, args = []): Promise<ExecResult> => {
        const a = args.map(String);
        if (a.includes("screen") && a.includes("fleet"))
          return { code: 0, stdout: JSON.stringify(fleetAnswer), stderr: "" };
        if (a.includes("screen") && a.includes("snapshot"))
          return { code: 0, stdout: JSON.stringify(snapshot), stderr: "" };
        return { code: 1, stdout: "", stderr: "not in this test" };
      },
      { raw: true },
    );
  });

  it("loads under a key other than the name, and the view takes that key", async () => {
    const v = { kind: "project", slug: "alpha", tab: "tasks" };
    const loaded = await lib.loadProject("alpha");
    expect(loaded).not.toBeNull();
    expect(loaded.slug).not.toBe("alpha");
    expect(lib.canonicalProjectView(v, loaded)).toEqual({
      kind: "project",
      slug: loaded.slug,
      tab: "tasks",
    });
  });

  it("leaves a view that already names the loaded spacedock, and every other view, alone", async () => {
    const loaded = await lib.loadProject("alpha");
    const v = { kind: "project", slug: loaded.slug, tab: "overview" };
    expect(lib.canonicalProjectView(v, loaded)).toBeNull();
    expect(lib.canonicalProjectView({ kind: "map" }, loaded)).toBeNull();
    expect(lib.canonicalProjectView(v, null)).toBeNull();
  });

  it("the workspace applies it after loading the page", async () => {
    const src = await Bun.file(joinPath(p, modDir, "workspace.js")).text();
    expect(src).toContain("canonicalProjectView(v, p)");
  });
});

describe("moving to another spacedock from an agent's page (task 154)", () => {
  it("opens the next spacedock's Overview, not an agent tab without its agent", async () => {
    const lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    sharedStore.set("mp.view", {
      kind: "project",
      slug: "agent-x",
      tab: "agent",
      agent: "x",
      via: "agents",
    });
    lib.selectProject("local:alpha");
    expect(sharedStore.get("mp.view")).toEqual({
      kind: "project",
      slug: "local:alpha",
      tab: "overview",
    });
    sharedStore.set("mp.view", {
      kind: "project",
      slug: "local:alpha",
      tab: "tasks",
    });
    lib.selectProject("local:beta");
    expect(sharedStore.get("mp.view")).toEqual({
      kind: "project",
      slug: "local:beta",
      tab: "tasks",
    });
  });
});

describe("the next/previous spacedock command (task 154)", () => {
  it("leaves the tab to selectProject, which drops an agent's page", async () => {
    const src = await Bun.file(joinPath(p, modDir, "shortcuts.js")).text();
    const step = src.slice(src.indexOf("async function stepProject"));
    expect(step.slice(0, step.indexOf("\n}"))).toContain(
      "selectProject(next.slug);",
    );
  });
});

describe("two copies of one screen, one per layout (task 154)", () => {
  it("both keep their loops; a newer build of the mod ends them", async () => {
    const url = pathToFileURL(joinPath(p, modDir, "lib.js")).href;
    const lib = await import(url);
    const timers: { fn: (cx: unknown) => void; cancelled: boolean }[] = [];
    const cx = {
      spawn: () => ({}),
      sleep: () => new Promise(() => {}),
      timer: {
        every: (_ms: number, fn: (cx: unknown) => void) => {
          const t = { fn, cancelled: false };
          timers.push(t);
          return {
            cancel() {
              t.cancelled = true;
            },
          };
        },
      },
    };
    // The fleet-view layout's status bar, then the LCARS layout's: the same screen, the same key.
    lib.watchData(cx, () => {}, 10000, "status");
    lib.watchData(cx, () => {}, 10000, "status");
    for (const t of timers) t.fn(cx);
    expect(timers.filter((t) => t.cancelled)).toHaveLength(0);
    // A saved file loads a new build of the module (its first line marks itself the newest build): the old
    // build's loops end at their next tick.
    const g = globalThis as { __fvBuildNow?: unknown };
    const current = g.__fvBuildNow;
    g.__fvBuildNow = {};
    for (const t of timers) t.fn(cx);
    g.__fvBuildNow = current; // other test files in this process still hold the build they imported
    expect(timers.map((t) => t.cancelled)).toEqual(timers.map(() => true));
  });
});

describe("a new fleetctl recorded while the old one failed (task 154)", () => {
  it("drops the old error once the file names another program", async () => {
    const lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    let file = JSON.stringify({ command: "/bin/fleetctl-missing", args: [] });
    setReadTextFileHandler(async () => file);
    lib.resetFleetctl();
    await lib.primeFleetctl(1);
    lib.noteFleetctl(new Error("cannot run /bin/fleetctl-missing"));
    expect(lib.fleetctlProblem()).not.toBeNull();
    // The same file read again keeps the error; a file naming another program drops it.
    await lib.primeFleetctl(20000);
    expect(lib.fleetctlProblem()).not.toBeNull();
    file = JSON.stringify({ command: "/bin/fleetctl", args: [] });
    await lib.primeFleetctl(40000);
    expect(lib.fleetctlProblem()).toBeNull();
    expect(lib.fleetctlBin()).toBe("/bin/fleetctl");
    resetReadTextFileHandler();
  });
});

describe("a narrow window (task 154)", () => {
  it("folds the chat, then the explorer, so the page keeps its width; a wide window keeps both open", async () => {
    const tb = await import(
      pathToFileURL(joinPath(p, modDir, "toolbar.js")).href
    );
    const open = { left: "open", right: "open" };
    expect(tb.fitPanels(open, 1280)).toEqual(open);
    // 640 px (half the window): 268 + 380 left the page nothing.
    expect(tb.fitPanels(open, 640)).toEqual({ left: "rail", right: "rail" });
    // In between, the chat folds first.
    expect(tb.fitPanels(open, 900)).toEqual({ left: "open", right: "rail" });
    // A hidden chat stays hidden; an unknown width changes nothing.
    expect(tb.fitPanels({ left: "open", right: "hidden" }, 760)).toEqual({
      left: "open",
      right: "hidden",
    });
    expect(tb.fitPanels(open, 0)).toEqual(open);
  });
});
