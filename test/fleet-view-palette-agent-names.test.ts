// Task P31.SS1.SH1.T4: one agent was "cmd-docs-1" in the side list and "P1.SS1.SH1.T1" in the command list, so a search
// for the name seen at the left found nothing. The command list names it as the side list does, and finds it by that
// name, by its terminal's name and by its Task.
import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTerminalsList } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const lib = await load("lib.js");
const palette = await load("palette.js");

const terminal = (name: string, task: string, at: string) => ({
  address: at,
  name,
  state: "live",
  status: "idle",
  agent: "claude",
  cwd: "/tmp/docs",
  labels: {
    "fleet.spacedock": "docs",
    "fleet.task": task,
    "fleet.role": "commander",
    "fleet.class": "claude-code",
  },
});
const agent = (name: string, task: string) => ({
  name,
  task,
  role: "commander",
  commander: true,
});

/** The command list's agent lines for `agents` of one project, searched for `query`. */
const found = (agents: Any[], query: string) => {
  const p = { name: "docs", slug: "local:docs", fleet: "local", agents };
  const list = new palette.Palette();
  list.items = list.agentEntries(
    p,
    { ...p, tasks: [] },
    agents,
    (text: string) => text,
    lib.crewNow([p]),
  );
  // What the palette's own set-up would give it before it is searched.
  list.stack = [];
  list.recent = [];
  list.query = query;
  return list
    .rows()
    .filter((r: Any) => r.e.group === "Agents")
    .map((r: Any) => r.e.title);
};

afterEach(() => setTerminalsList([]));

describe("palette: an agent has the side list's name (P31.SS1.SH1.T4)", () => {
  it("is named and found by its terminal's name and by its Task", () => {
    setTerminalsList([terminal("cmd-docs-1", "P1.SS1.SH1.T1", "t1")]);
    const agents = [agent("P1.SS1.SH1.T1", "P1.SS1.SH1.T1")];
    expect(found(agents, "cmd-docs-1")).toEqual(["cmd-docs-1"]);
    expect(found(agents, "P1.SS1.SH1.T1")).toEqual(["cmd-docs-1"]);
  });

  it("writes a Commander's short id, found by it and by the whole name", () => {
    setTerminalsList([terminal("cmd-p1.ss2.sh1.t3", "P1.SS2.SH1.T3", "t3")]);
    const agents = [agent("cmd-p1.ss2.sh1.t3", "P1.SS2.SH1.T3")];
    for (const q of ["P1.2.1 T3", "cmd-p1.ss2.sh1.t3", "P1.SS2.SH1.T3"])
      expect(found(agents, q)).toEqual(["P1.2.1 T3"]);
  });

  it("says that name in the agent's actions too", async () => {
    const actions = await load("actions.js");
    setTerminalsList([terminal("cmd-docs-1", "P1.SS1.SH1.T1", "t1")]);
    const p = {
      name: "docs",
      slug: "local:docs",
      fleet: "local",
      agents: [agent("P1.SS1.SH1.T1", "P1.SS1.SH1.T1")],
    };
    expect(actions.sideName(p, "P1.SS1.SH1.T1", lib.crewNow([p]))).toBe(
      "cmd-docs-1",
    );
  });

  it("has one line for an agent listed under both names", () => {
    setTerminalsList([terminal("cmd-docs-1", "P1.SS1.SH1.T1", "t1")]);
    const agents = [
      agent("P1.SS1.SH1.T1", "P1.SS1.SH1.T1"),
      agent("cmd-docs-1", "P1.SS1.SH1.T1"),
    ];
    expect(found(agents, "cmd-docs-1")).toEqual(["cmd-docs-1"]);
  });
});
