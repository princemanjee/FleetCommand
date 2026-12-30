// Task P9.SS2.SH3.T4: FleetCommand's Activity view was interrupted ("This view could not be re-rendered") because
// projectRuns looked up every run's agent with liveAgent, and each lookup read and scanned terminals() and
// agents() again. A project with a long history and several live Commanders must read each list a fixed number
// of times, however many runs and terminals it has, and draw the same runs as before.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  herdrReads,
  setAgentsList,
  setPanesList,
  setSpacesList,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const HOUR = 60 * 60 * 1000;
const cmd = (i: number) => `cmd-P9.SS2.SH3.T${i}`;

// A project of `agents` Commanders, each with `runsEach` runs (an hour apart, so each step starts a run), the
// first `live` of them running in a terminal the window shows, plus `extra` other terminals on the machine.
function bigProject(
  slug: string,
  agents: number,
  runsEach: number,
  live: number,
  extra: number,
) {
  const now = Date.now();
  const events: Array<Record<string, unknown>> = [];
  for (let i = 0; i < agents; i++)
    for (let k = 0; k < runsEach; k++)
      events.push({
        type: "tool",
        from: cmd(i),
        text: `bun run check ${k}`,
        ts: new Date(now - (k + 1) * HOUR - i * 1000).toISOString(),
      });
  const terminals: Array<Record<string, unknown>> = [];
  const windowAgents: Array<Record<string, unknown>> = [];
  for (let j = 0; j < extra; j++)
    terminals.push({ address: `t-other-${j}`, state: "live", status: "idle" });
  for (let i = 0; i < live; i++) {
    terminals.push({
      address: `t-${i}`,
      state: "live",
      status: "working",
      name: cmd(i).toLowerCase(),
      agent: "claude",
    });
    windowAgents.push({
      address: `t-${i}`,
      status: "working",
      space: "s1",
      space_name: "FleetCommand",
      tab_name: cmd(i),
    });
  }
  const project = {
    slug,
    name: "FleetCommand",
    tasks: [],
    agents: Array.from({ length: agents }, (_, i) => ({
      name: cmd(i),
      commander: true,
      address: i < live ? `t-${i}` : `t-gone-${i}`,
    })),
  };
  return { project, ws: { events }, terminals, windowAgents };
}

async function runsOf(
  slug: string,
  agents: number,
  runsEach: number,
  live: number,
  extra: number,
) {
  const { projectRuns } = await load("projectactivity.js");
  const b = bigProject(slug, agents, runsEach, live, extra);
  setTerminalsList(b.terminals);
  setAgentsList(b.windowAgents);
  setSpacesList([{ id: "s1", name: "FleetCommand", machine: null }]);
  setPanesList([]);
  for (const k of Object.keys(herdrReads))
    herdrReads[k as keyof typeof herdrReads] = 0;
  const runs = projectRuns(b.ws, b.project, null);
  return { runs, reads: { ...herdrReads } };
}

describe("project activity runs read the terminal lists once (task P9.SS2.SH3.T4)", () => {
  beforeEach(() => sharedStore.delete("mp.demo"));

  it("a long history with 6 live Commanders reads terminals() and agents() at most once each", async () => {
    const { runs, reads } = await runsOf(
      "local:FleetCommand-big",
      40,
      60,
      6,
      200,
    );
    expect(runs.length).toBe(40 * 60);
    expect(reads.terminals).toBeLessThanOrEqual(1);
    expect(reads.agents).toBeLessThanOrEqual(1);
    expect(reads.spaces).toBeLessThanOrEqual(1);
    expect(reads.panes).toBeLessThanOrEqual(1);
  });

  it("the number of reads does not grow with the project", async () => {
    const small = await runsOf("local:FleetCommand-small", 2, 2, 1, 1);
    const big = await runsOf("local:FleetCommand-huge", 60, 80, 8, 500);
    expect(big.reads).toEqual(small.reads);
  });

  it("every Commander's run is marked as its agent's, on this computer", async () => {
    const { runs } = await runsOf("local:FleetCommand-same", 8, 3, 5, 10);
    expect(runs.length).toBe(24);
    for (const r of runs) {
      expect(r.machOn).toBe(true);
      expect(r.mach).toBeNull();
    }
    // Task P31.SS1.SH1.T12: a working agent's newest run is live however old its last line; its older runs are
    // not, and no run of an agent without a terminal is.
    for (let i = 0; i < 8; i++) {
      const own = runs
        .filter((r: { a: string }) => r.a === cmd(i))
        .sort((x: { last: number }, y: { last: number }) => y.last - x.last);
      expect(own.map((r: { live: boolean }) => r.live)).toEqual([
        i < 5,
        false,
        false,
      ]);
    }
  });

  it("are kept between draws, and built again when a terminal's state changes or a message comes in (P30.SS1.SH1.T64)", async () => {
    const { projectRuns } = await load("projectactivity.js");
    const b = bigProject("local:FleetCommand-kept", 3, 2, 2, 0);
    const now = Date.now;
    const at = now();
    Date.now = () => at; // the runs are built again each minute as well
    try {
      setTerminalsList(b.terminals);
      setAgentsList(b.windowAgents);
      const first = projectRuns(b.ws, b.project, null);
      expect(projectRuns(b.ws, b.project, null)).toBe(first);
      setAgentsList(b.windowAgents.map((a) => ({ ...a, status: "blocked" })));
      const second = projectRuns(b.ws, b.project, null);
      expect(second).not.toBe(first);
      const more = {
        type: "tool",
        from: cmd(0),
        text: "bun test",
        ts: new Date(at).toISOString(),
      };
      const events = [...b.ws.events, more];
      expect(projectRuns({ events }, b.project, null)).toHaveLength(
        second.length + 1,
      );
    } finally {
      Date.now = now;
    }
  });

  it("liveAgent alone still answers as before: a dispatched Commander by its terminal, a gone one as null", async () => {
    const lib = await load("lib.js");
    const b = bigProject("local:FleetCommand-one", 3, 1, 2, 0);
    setTerminalsList(b.terminals);
    setAgentsList(b.windowAgents);
    expect(lib.liveAgent(b.project, cmd(0))?.address).toBe("t-0");
    expect(lib.liveAgent(b.project, cmd(2))).toBeNull();
    const ix = lib.liveIndex();
    expect(lib.liveAgent(b.project, cmd(1), ix)?.address).toBe("t-1");
  });
});
