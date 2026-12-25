// Task P10.SS1.SH1.T73: what task P2.SS1.SH1.T74 left keyed without the repo or the machine.
// GambitFighters and PRMLLMLibrary both have a task P1.SS1.SH1.T1, so their Commanders share a
// terminal name, and GambitFighters on the PC and on the Mac are two spaces with one name.
// Same command in PowerShell and zsh: bun test test/fleet-view-t73-two-repos.test.ts
import { afterEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  runCalls,
  setAgentsList,
  setPanesList,
  setSpacesList,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const loadMod = (file: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, file)).href);

const lib = await loadMod("lib.js");
const taskpanel = await loadMod("taskpanel.js");

const MAC = "macstudios-mac-studio";
const ID = "P1.SS1.SH1.T1";
const NAME = "cmd-p1.ss1.sh1.t1";
const pcSpace = {
  id: "GambitFighters",
  name: "GambitFighters",
  named: true,
  machine: null,
};
const macSpace = {
  id: `${MAC}/GambitFighters`,
  name: "GambitFighters",
  named: true,
  machine: MAC,
};
const pc = { slug: "gambit", name: "GambitFighters", fleet: "local" };
const mac = { slug: "gambit-mac", name: "GambitFighters", fleet: MAC };

afterEach(() => {
  setAgentsList([]);
  setPanesList([]);
  setSpacesList([]);
  setTerminalsList([]);
  resetSharedStore();
  runCalls.length = 0;
});

describe("a repo's space is the one on its own machine", () => {
  for (const [order, list] of [
    ["this computer's space first", [pcSpace, macSpace]],
    ["the Mac's space first", [macSpace, pcSpace]],
  ] as const) {
    test(order, () => {
      setSpacesList([...list]);
      expect(lib.projectSpace(pc)?.id).toBe("GambitFighters");
      expect(lib.projectSpace(mac)?.id).toBe(`${MAC}/GambitFighters`);
    });
  }

  test("a repo with no space on its machine gets none, not the other machine's", () => {
    setSpacesList([pcSpace]);
    expect(lib.projectSpace(mac)).toBeNull();
    setSpacesList([macSpace]);
    expect(lib.projectSpace(pc)).toBeNull();
  });
});

describe("an agent's terminal is looked up on its repo's machine", () => {
  const agent = {
    address: "t147",
    space: "GambitFighters",
    space_name: "GambitFighters",
    tab: "x",
    tab_name: "builder",
    status: "idle",
  };

  test("the Mac repo's agent is not the PC's agent of the same name", () => {
    setSpacesList([pcSpace, macSpace]);
    setAgentsList([agent]);
    const agents = [{ name: "builder" }];
    expect(lib.liveAgent({ ...pc, agents }, "builder")?.address).toBe("t147");
    expect(lib.liveAgent({ ...mac, agents }, "builder")).toBeNull();
  });

  test("nor the PC's terminal that has reported no status yet", () => {
    setSpacesList([
      { ...pcSpace, tabs: [{ id: "tb", name: "builder", named: true }] },
    ]);
    setPanesList([{ tab: "tb", terminal: "t147", pane: "p1" }]);
    const agents = [{ name: "builder" }];
    expect(lib.liveAgent({ ...pc, agents }, "builder")?.address).toBe("t147");
    expect(lib.liveAgent({ ...mac, agents }, "builder")).toBeNull();
  });
});

describe("an agent waiting in one repo does not mark its namesake in another", () => {
  const waiting = [{ slug: "prmllm", name: NAME, why: "ask" }];
  const live = { status: "idle" };

  test("isWaiting is per repo", () => {
    sharedStore.set("mp.waiting", waiting);
    expect(lib.isWaiting(NAME, live, "prmllm")).toBe(true);
    expect(lib.isWaiting(NAME, live, "gambit")).toBe(false);
  });

  test("the other repo's Commander is not shown stopped at a question", () => {
    sharedStore.set("mp.waiting", waiting);
    const a = { name: NAME, commander: true, task: ID };
    const tasks = [{ id: ID, title: "Set up", status: "doing" }];
    expect(lib.shipState({ slug: "prmllm", tasks }, a, live).why).toContain(
      "question",
    );
    expect(lib.shipState({ slug: "gambit", tasks }, a, live).why).not.toContain(
      "question",
    );
  });
});

describe("the tab row leaves out a task tab that names no repo and has no terminal", () => {
  const ids = (tabs: object[]) =>
    lib.tabsShown({ tabs }).map((t: { id: string }) => t.id);

  test("the dead bare tab is left out", () => {
    expect(ids([{ id: ID, name: "1", terminals: [] }])).toEqual([]);
    expect(ids([{ id: `${MAC}/${ID}`, name: "1", terminals: [] }])).toEqual([]);
  });

  test("the same, from the window's panes", () => {
    setPanesList([{ tab: "GambitFighters:P1.SS1.SH1.T2", terminal: "t148" }]);
    expect(
      ids([
        { id: ID, name: "1" },
        { id: "GambitFighters:P1.SS1.SH1.T2", name: "T2" },
      ]),
    ).toEqual(["GambitFighters:P1.SS1.SH1.T2"]);
  });

  test("a bare tab that still runs a terminal, a repo's own tab and a plain tab stay", () => {
    const tabs = [
      { id: ID, name: "old", terminals: [{ terminal: "t14c" }] },
      { id: `GambitFighters:${ID}`, name: "own", terminals: [] },
      { id: "notes", name: "notes", terminals: [] },
    ];
    expect(ids(tabs)).toEqual([ID, `GambitFighters:${ID}`, "notes"]);
  });
});

describe("clicking a task row shows the task even when the right column is hidden", () => {
  test("a hidden column is shown with the task in it", () => {
    sharedStore.set("mp.chatHidden", true);
    taskpanel.openTaskPanel("gambit", ID);
    expect(sharedStore.get("mp.taskPanel")).toMatchObject({
      slug: "gambit",
      id: ID,
    });
    expect(sharedStore.get("mp.chatHidden")).toBe(false);
    expect(runCalls.map((c) => c.name)).toContain("layout.show");
  });
});
