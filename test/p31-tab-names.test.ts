// Task P31.SS1.SH1.T38: the tabs of the First Mate and the Orchestrator carry their names, also after a restart.
import { afterEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { herdrAppWindow, type WindowRequest } from "../src/dispatch.ts";
import type { HcClient } from "../src/herdr/client.ts";
import { startOrchestrator } from "../src/orchestrator.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import * as mock from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );

/** A stand-in `herdr-app` whose one space holds one tab with terminal t1. */
function standIn(tab: { id: string; name: string }) {
  const did: string[][] = [];
  const run = (args: string[]): string => {
    if (args[0] !== "ls") {
      did.push(args);
      return "";
    }
    return JSON.stringify({
      spaces: [
        {
          id: "fleet-hq",
          name: "First Mate",
          tabs: [{ ...tab, terminals: [{ terminal: "t1" }] }],
        },
      ],
    });
  };
  return { did, run };
}

const request = (id: string, name: string): WindowRequest => ({
  terminal: "t1",
  space: { id: "fleet-hq", name: "First Mate" },
  tab: { id, name },
});

describe("the window namer keeps a tab name the owner gave", () => {
  it("names a tab still called by a number", async () => {
    const s = standIn({ id: "first-mate", name: "1" });
    const name = herdrAppWindow({ run: s.run, keepGivenTabNames: true });
    await name?.(request("first-mate", "First Mate"));
    expect(s.did).toEqual([
      ["do", "tab.rename", "--id", "first-mate", "--name", "First Mate"],
    ]);
  });

  it("leaves a name the owner gave", async () => {
    const s = standIn({ id: "first-mate", name: "Boss" });
    const name = herdrAppWindow({ run: s.run, keepGivenTabNames: true });
    await name?.(request("first-mate", "First Mate"));
    expect(s.did).toEqual([]);
  });
});

describe("orchestrator start names its tab", () => {
  it("asks the window for the tab with the Orchestrator's own id", async () => {
    const asked: WindowRequest[] = [];
    const client = {
      call: async () => ({
        terminals: [
          {
            address: "t2",
            state: "live",
            labels: { "fleet.role": "orchestrator" },
          },
        ],
      }),
    } as unknown as Pick<HcClient, "call">;
    const r = await startOrchestrator(client, {
      shipClass: {} as never,
      folder: "/nowhere",
      elsewhere: [],
      window: async (req) => {
        asked.push(req);
        return ["could not"];
      },
    });
    expect(asked).toEqual([
      {
        terminal: "t2",
        space: { id: "fleet-hq", name: "First Mate" },
        tab: { id: "orchestrator", name: "Orchestrator" },
      },
    ]);
    expect(r.warnings).toEqual(["could not"]);
  });
});

const tab = (id: string, name: string, named = false) => ({ id, name, named });

describe("fleet-view: a window that opens names the two tabs", () => {
  afterEach(() => {
    mock.setSpacesList([]);
    mock.setAgentsList([]);
    mock.runCalls.length = 0;
    (globalThis as { __fvTabNames?: Set<string> }).__fvTabNames?.clear();
  });
  const renames = () =>
    mock.runCalls.filter((c) => c.name === "tab.rename").map((c) => c.args);

  it("names numbered tabs once, here and on another machine", async () => {
    const lib = await load("lib.js");
    mock.setSpacesList([
      {
        id: "fleet-hq",
        tabs: [tab("first-mate", "1"), tab("orchestrator", "2")],
      },
      { id: "pc/fleet-hq", tabs: [tab("pc/first-mate", "1")] },
      { id: "dock", tabs: [tab("first-mate", "1")] },
    ]);
    lib.nameHqTabs();
    lib.nameHqTabs();
    expect(renames()).toEqual([
      { id: "first-mate", name: "First Mate" },
      { id: "orchestrator", name: "Orchestrator" },
      { id: "pc/first-mate", name: "First Mate" },
    ]);
  });

  it("leaves a name the owner gave, a number too", async () => {
    const lib = await load("lib.js");
    mock.setSpacesList([
      {
        id: "fleet-hq",
        tabs: [tab("first-mate", "Boss", true), tab("orchestrator", "7", true)],
      },
    ]);
    lib.nameHqTabs();
    expect(renames()).toEqual([]);
  });

  it("never takes the tab named Orchestrator for the First Mate", async () => {
    const lib = await load("lib.js");
    const at = (address: string, id: string, tab_name: string) => ({
      address,
      space: "fleet-hq",
      tab: id,
      tab_name,
    });
    mock.setAgentsList([
      at("t2", "orchestrator", "Orchestrator"),
      at("t1", "first-mate", "First Mate"),
    ]);
    expect(lib.firstMateTerminal()?.address).toBe("t1");
    expect(lib.orchestratorTerminal()?.address).toBe("t2");
    mock.setAgentsList([at("t2", "orchestrator", "Orchestrator")]);
    expect(lib.firstMateTerminal()).toBeNull();
    mock.setAgentsList([at("t2", "orchestrator", "Boss")]);
    expect(lib.firstMateTerminal()).toBeNull();
    expect(lib.orchestratorTerminal()?.address).toBe("t2");
  });
});
