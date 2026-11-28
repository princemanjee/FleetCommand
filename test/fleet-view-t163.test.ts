// Task 163: the terminal button at the top right (and Ctrl+`) always brings up the lead agent's terminal of the
// space on screen. Before, it showed whatever tab the space had active (a worker's after a sidebar click), a
// layout rewrite put the page back over the terminal, a second press did not hide it, and an ended terminal
// showed nothing.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  notifyCalls,
  resetSharedStore,
  runCalls,
  setAgentsList,
  setExecHandler,
  setLayoutTree,
  setPanesList,
  setSpacesList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const layoutsDir = joinPath(p, import.meta.dir, "..", "layouts");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

// The space "firstmate": tab 1 runs the lead agent "1" (Claude Code), tab 2 a shell, tab 3 a worker.
type Tab = { id: string; index: number; name: string; active: boolean };
const tabs = (active: string, extra: Tab[] = []): Tab[] => [
  ...extra,
  { id: "tab1", index: 1, name: "1", active: active === "tab1" },
  { id: "tab2", index: 2, name: "shell", active: active === "tab2" },
  { id: "tab3", index: 3, name: "fc-t84", active: active === "tab3" },
];
function space(active = "tab1", extra: Tab[] = [], lead = true) {
  const list = tabs(active, extra);
  setSpacesList([
    { id: "s9", index: 1, name: "other", active: false, tabs: [] },
    {
      id: "s1",
      index: 2,
      name: "firstmate",
      active: true,
      machine: null,
      tabs: list,
    },
  ]);
  const panes = [
    ...(lead
      ? [{ pane: "p1", tab: "tab1", terminal: "t19", status: "idle" }]
      : []),
    { pane: "p2", tab: "tab2", terminal: "t20", status: null },
    { pane: "p3", tab: "tab3", terminal: "t21", status: "working" },
    ...extra.map((x, i) => ({
      pane: `px${i}`,
      tab: x.id,
      terminal: `t9${i}`,
      status: "idle",
    })),
  ];
  setPanesList(panes);
  setAgentsList([
    ...(lead
      ? [
          {
            address: "t19",
            space: "s1",
            tab: "tab1",
            tab_name: "1",
            app: "claude-code",
          },
        ]
      : []),
    {
      address: "t21",
      space: "s1",
      tab: "tab3",
      tab_name: "fc-t84",
      app: "claude-code",
    },
    ...extra.map((x, i) => ({
      address: `t9${i}`,
      space: "s1",
      tab: x.id,
      tab_name: x.name,
      app: "claude-code",
    })),
  ]);
}
const calls = (name: string) =>
  runCalls.filter((c) => c.name === name).map((c) => c.args);
const centerSelects = () =>
  calls("layout.select").map((a) => (a as { child: string }).child);

beforeEach(() => {
  resetSharedStore();
  runCalls.length = 0;
  notifyCalls.length = 0;
});
afterEach(() => {
  setSpacesList([]);
  setPanesList([]);
  setAgentsList([]);
  setLayoutTree({});
  resetSharedStore();
});

describe("the terminal button shows the lead agent's terminal (task 163)", () => {
  it("from any page: the dashboard, a project's page, another agent's page", async () => {
    const lib = await load("lib.js");
    for (const v of [
      { kind: "dashboard" },
      { kind: "project", slug: "herdr-s1", tab: "overview" },
      { kind: "project", slug: "herdr-s1", tab: "agent", agent: "fc-t84" },
      { kind: "map" },
    ]) {
      resetSharedStore();
      runCalls.length = 0;
      sharedStore.set("mp.view", v);
      space("tab1");
      expect(lib.terminalButton()).toBe("shown");
      expect(calls("agent.focus")).toEqual([{ terminal: "t19" }]);
      expect(centerSelects()).toEqual(["mp-terms"]);
      expect(sharedStore.get("mp.center")).toBe("mp-terms");
    }
  });

  it("not the tab the space has active: a worker's tab or a shell was shown last", async () => {
    const lib = await load("lib.js");
    space("tab3");
    sharedStore.set("mp.center", "mp-terms"); // the worker's terminal is on screen
    expect(lib.terminalButton()).toBe("shown");
    expect(calls("agent.focus")).toEqual([{ terminal: "t19" }]);
    space("tab2");
    runCalls.length = 0;
    expect(lib.terminalButton()).toBe("shown");
    expect(calls("agent.focus")).toEqual([{ terminal: "t19" }]);
  });

  it("a spacedock's flagged lead names the tab when the page's spacedock owns the space", async () => {
    const lib = await load("lib.js");
    space("tab1");
    const project = {
      name: "firstmate",
      slug: "local:firstmate",
      agents: [
        { name: "1", lead: false },
        { name: "fc-t84", lead: true },
      ],
    };
    setSpacesList([
      {
        id: "s1",
        index: 1,
        name: "firstmate",
        named: true,
        active: true,
        tabs: tabs("tab1"),
      },
    ]);
    expect(lib.terminalButton(project)).toBe("shown");
    expect(calls("agent.focus")).toEqual([{ terminal: "t21" }]);
  });

  it("a second press hides it, a third brings back the same terminal", async () => {
    const lib = await load("lib.js");
    space("tab1");
    expect(lib.terminalButton()).toBe("shown");
    // on screen now: the terminal area, its tab active
    expect(lib.terminalButton()).toBe("hidden");
    expect(centerSelects()).toEqual(["mp-terms", "mp-view"]);
    expect(sharedStore.get("mp.center")).toBe("mp-view");
    // meanwhile a new agent tab came first in the space, and a worker's tab became the active one
    space("tab3", [{ id: "tab0", index: 0, name: "0", active: false }]);
    runCalls.length = 0;
    expect(lib.terminalButton()).toBe("shown");
    expect(calls("agent.focus")).toEqual([{ terminal: "t19" }]);
    expect(centerSelects()).toEqual(["mp-terms"]);
  });

  it("Ctrl+` and the header button both go through it", () => {
    const toolbar = readFileSync(joinPath(p, modDir, "toolbar.js"), "utf8");
    const keys = readFileSync(joinPath(p, modDir, "shortcuts.js"), "utf8");
    expect(toolbar).toContain("terminalButton(");
    expect(toolbar).not.toContain("showTerminalsFor(");
    // The handler, whatever else it does (P1.SS2.SH1.T17 added: on an agent's page, that agent's terminal).
    const handler =
      /if \(c === "toggle-terminals"\) \{([\s\S]*?)\n {2}\}/.exec(keys)?.[1] ??
      "";
    expect(handler).toContain(
      'if (terminalButton() === "shown") focusTerminal();',
    );
    expect(handler).toContain("terminalButton(p, v)");
    expect(handler).not.toContain("showTerminalsFor(");
  });
});

describe("when the lead agent's terminal is gone (task 163)", () => {
  it("it says so and offers the space's other terminals, showing nothing else", async () => {
    const lib = await load("lib.js");
    space("tab1");
    expect(lib.terminalButton()).toBe("shown");
    space("tab2", [], false); // agent "1" ended: its tab closed
    runCalls.length = 0;
    expect(lib.terminalButton()).toBe("gone");
    expect(calls("agent.focus")).toEqual([]);
    expect(centerSelects()).toEqual([]);
    expect(String(notifyCalls.at(-1)?.title)).toBe("1's terminal is gone");
    expect(String(notifyCalls.at(-1)?.body)).toContain("other terminals (2)");
    expect(sharedStore.get("mp.spaceTerms")).toMatchObject({ space: "s1" });
    const rows = lib.spaceTermChoices("s1");
    expect(rows.map((x: { address: string }) => x.address)).toEqual([
      "t20",
      "t21",
    ]);
    // picking one shows it and the button keeps to it from then on
    rows[1].go();
    expect(calls("agent.focus")).toEqual([{ terminal: "t21" }]);
    expect(centerSelects()).toEqual(["mp-terms"]);
    runCalls.length = 0;
    rows[0].go(); // a shell: its tab, then the keyboard on it
    expect(calls("tab.select")).toEqual([{ id: "tab2" }]);
    expect(calls("pane.focus")).toEqual([{ terminal: "t20" }]);
    space("tab3", [], false);
    runCalls.length = 0;
    sharedStore.set("mp.center", "mp-view");
    expect(lib.terminalButton()).toBe("shown");
    expect(calls("pane.focus")).toEqual([{ terminal: "t20" }]);
  });

  // Task P8.SS1.SH1.T10, seen in the owner's window: a worker space whose remembered terminal had ended (T26's)
  // and that now runs one worker answered with "gone" and a picker of one row; the tooltip still named the ended one.
  it("with one terminal left in the space, it shows that one and the tooltip names it", async () => {
    const lib = await load("lib.js");
    space("tab1");
    expect(lib.terminalButton()).toBe("shown"); // remembers t19
    setSpacesList([
      {
        id: "s1",
        index: 1,
        name: "firstmate",
        active: true,
        machine: null,
        tabs: [{ id: "tab3", index: 3, name: "fc-t84", active: true }],
      },
    ]);
    setPanesList([
      { pane: "p3", tab: "tab3", terminal: "t21", status: "working" },
    ]);
    setAgentsList([
      {
        address: "t21",
        space: "s1",
        tab: "tab3",
        tab_name: "fc-t84",
        app: "claude-code",
      },
    ]);
    expect(lib.leadTerminal(lib.activeSpace()).term?.address).toBe("t21");
    sharedStore.set("mp.center", "mp-view");
    runCalls.length = 0;
    notifyCalls.length = 0;
    expect(lib.terminalButton()).toBe("shown");
    expect(calls("agent.focus")).toEqual([{ terminal: "t21" }]);
    expect(centerSelects()).toEqual(["mp-terms"]);
    expect(notifyCalls).toEqual([]);
    expect(sharedStore.get("mp.leadTerm")).toMatchObject({
      s1: { address: "t21" },
    });
    expect(lib.terminalButton()).toBe("hidden");
  });

  it("the offer lists the terminals and a new one", async () => {
    const actions = await load("actions.js");
    space("tab2", [], false);
    const frame = await actions.actionsFor({
      kind: "spaceterms",
      space: "s1",
      label: "firstmate",
    });
    expect(frame.items.map((x: { title: string }) => x.title)).toEqual([
      "shell",
      "fc-t84",
      "New terminal",
    ]);
  });

  it("a space where no agent runs says so instead of showing an empty area", async () => {
    const lib = await load("lib.js");
    setSpacesList([
      { id: "s2", index: 1, name: "empty", active: true, tabs: [] },
    ]);
    expect(lib.terminalButton()).toBe("gone");
    expect(centerSelects()).toEqual([]);
    expect(String(notifyCalls.at(-1)?.title)).toBe(
      "No agent is running in empty",
    );
  });
});

describe("nothing but the button hides the terminal (task 163)", () => {
  const fileTree = () =>
    JSON.parse(
      readFileSync(joinPath(p, layoutsDir, "fleet-view.json"), "utf8"),
    );
  const centerOf = (tree: unknown): string | undefined => {
    let found: string | undefined;
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      const o = n as { id?: string; active?: string; children?: unknown[] };
      if (o.id === "mp-center") found = o.active;
      for (const c of o.children ?? []) walk(c);
    };
    walk(tree);
    return found;
  };
  const sentTrees: unknown[] = [];
  beforeEach(() => {
    sentTrees.length = 0;
    setExecHandler(async (command, args = []) => {
      if (command === "herdr-app" && args[1] === "layout.set")
        sentTrees.push(JSON.parse(String(args[3])));
      return { code: 0, stdout: "", stderr: "" };
    });
  });

  it("the layout file says the page; a rewrite of the layout keeps the terminal (machine terminal block)", async () => {
    const lib = await load("lib.js");
    expect(centerOf(fileTree())).toBe("mp-view");
    setLayoutTree(fileTree());
    sharedStore.set("mp.center", "mp-terms");
    await lib.bindBlocks([lib.termBlock("mp-vmterm-term", { terminal: "t5" })]);
    expect(sentTrees).toHaveLength(1);
    expect(centerOf(sentTrees[0])).toBe("mp-terms");
  });

  it("the chat panel's resize of the layout keeps the terminal", async () => {
    const { Chat } = await load("chat.js");
    const tree = fileTree();
    const walk = (n: { id?: string; max?: number; children?: unknown[] }) => {
      if (n.id === "mp-chat-col") n.max = 760; // an older running layout: the chat asks for room
      for (const c of n.children ?? []) walk(c as typeof n);
    };
    walk(tree);
    setLayoutTree(tree);
    sharedStore.set("mp.center", "mp-terms");
    await Chat.prototype.ensureRoom.call({});
    expect(sentTrees).toHaveLength(1);
    expect(centerOf(sentTrees[0])).toBe("mp-terms");
  });

  it("a bridge colour change keeps the terminal and leaves the read layout alone", async () => {
    const secrets = await load("secrets.js");
    const tree = fileTree();
    setLayoutTree(tree);
    sharedStore.set("mp.center", "mp-terms");
    secrets.applyBridgeColour("nightdrive", { persist: false });
    // The layout goes to the app through its command line (not the mod's run).
    expect(sentTrees).toHaveLength(1);
    expect(centerOf(sentTrees[0])).toBe("mp-terms");
    expect(centerOf(tree)).toBe("mp-view");
  });

  it("a layout built again (switch, LCARS, the rebuild after an upgrade) puts the terminal back", async () => {
    const lib = await load("lib.js");
    sharedStore.set("mp.center", "mp-terms");
    expect(lib.restoreCenter()).toBe("mp-terms");
    expect(calls("layout.select")).toEqual([
      { stack: "mp-center", child: "mp-terms" },
    ]);
    runCalls.length = 0;
    sharedStore.set("mp.center", "mp-view");
    lib.restoreCenter();
    expect(calls("layout.select")).toEqual([]); // the page: the file's own choice
    const ws = readFileSync(joinPath(p, modDir, "workspace.js"), "utf8");
    const init = ws.slice(
      ws.indexOf("  init(cx) {"),
      ws.indexOf("watchData(cx"),
    );
    expect(init).toContain("restoreCenter();");
  });

  it("a page's reload and an unfocused window's refresh select nothing", async () => {
    const lib = await load("lib.js");
    space("tab1");
    expect(lib.terminalButton()).toBe("shown");
    runCalls.length = 0;
    // what a refresh reads (the space's terminals, the lead) runs no command and changes no choice
    lib.leadTerminal(lib.activeSpace());
    lib.spaceTerminals(lib.activeSpace());
    expect(runCalls).toEqual([]);
    expect(sharedStore.get("mp.center")).toBe("mp-terms");
  });
});
