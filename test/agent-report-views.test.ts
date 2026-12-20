// P20.SS3.SH1.T2: the dashboard ranks a Commander's blocked or needs-decision report with the needs it already
// shows, and the agents view reads the report (state and line) from the terminal row.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setTerminalsList } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

function project(report: unknown) {
  return {
    slug: "local:Demo",
    name: "Demo",
    agents: [
      {
        name: "cmd-p1.ss1.sh1.t1",
        commander: true,
        term: { address: "t1", state: "live", ...(report ? { report } : {}) },
      },
    ],
    tasks: [],
  };
}

describe("reported status in FleetView (P20.SS3.SH1.T2)", () => {
  let lib: Mod;
  let dash: Mod;
  beforeAll(async () => {
    resetSharedStore();
    setTerminalsList([
      {
        address: "t1",
        name: "cmd-p1.ss1.sh1.t1",
        state: "live",
        status: "working",
        agent: "claude-code",
      },
    ]);
    lib = await import(pathToFileURL(joinPath(p, dir, "lib.js")).href);
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
  });

  it("agentReport reads the terminal's report, or null", () => {
    const a = project({ state: "blocked", line: "schema?", age: "1m ago" })
      .agents[0];
    expect(lib.agentReport(a)).toEqual({
      state: "blocked",
      line: "schema?",
      age: "1m ago",
    });
    expect(lib.agentReport(project(null).agents[0])).toBeNull();
  });

  it("a blocked report is a need with its line; no report adds none", () => {
    const G = dash.dashboardRows(
      [project({ state: "blocked", line: "waiting on the schema" })],
      [],
      new Set(),
    );
    expect(G.needs).toHaveLength(1);
    expect(G.needs[0].text).toBe("Reported blocked · waiting on the schema");
    expect(G.working).toHaveLength(0);
    expect(dash.dashboardRows([project(null)], [], new Set()).needs).toEqual(
      [],
    );
  });

  it("a working report stays a working row and shows its line", () => {
    const G = dash.dashboardRows(
      [project({ state: "working", line: "writing tests" })],
      [],
      new Set(),
    );
    expect(G.needs).toEqual([]);
    expect(G.working[0].text).toContain("reported working: writing tests");
  });
});
