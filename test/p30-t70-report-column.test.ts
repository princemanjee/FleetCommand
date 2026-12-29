// P30.SS1.SH1.T70: what a Commander says with `fleetctl report` rides on its terminal row, the agents view shows
// it in a Report column, and the Dashboard lists a blocked or needs-decision report once among what needs you.
import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import type { Terminal } from "../src/herdr/types.ts";
import { appendEvent } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { spacedockTerminals } from "../src/screen-fleet.ts";
import type { AgentTerminal } from "../src/screen-terminals.ts";
import { withReports } from "../src/terminal-report.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (file: string): Promise<Mod> =>
  import(
    pathToFileURL(
      joinPath(p, import.meta.dir, "..", "mods", "fleet-view", file),
    ).href
  );
const dash = await load("dashboard.js");
const agents = await load("agentsview.js");

const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fleet-t70-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ACTOR = "cmd-P1.SS1.SH1.T1";
async function dock(...reports: Record<string, unknown>[]): Promise<string> {
  const r = joinPath(p, base, `r${Math.random().toString(36).slice(2)}`);
  mkdirSync(joinPath(p, r, ".fleet"), { recursive: true });
  for (const data of reports)
    await appendEvent(
      r,
      { kind: "ship.report", actor: ACTOR, data },
      { mirrorDir: null },
    );
  return r;
}
const places = (path: string, fleet = "local") => [
  { fleet, spacedocks: [{ name: "demo", path }] },
];
const row = (over: Partial<AgentTerminal> = {}) =>
  ({
    address: "t1",
    fleet: "local",
    spacedock: "demo",
    task: "P1.SS1.SH1.T1",
    ...over,
  }) as AgentTerminal;

describe("the report on a terminal row", () => {
  it("is the Task's newest one", async () => {
    const r = await dock(
      { state: "working", line: "start" },
      { state: "blocked", line: "waiting for a key", key: "k" },
    );
    const [t] = withReports([row()], places(r));
    expect(t?.report).toMatchObject({
      state: "blocked",
      line: "waiting for a key",
    });
  });

  it("says unknown for what could not be established, and marks a held decision", async () => {
    const r = await dock({
      state: "needs-decision",
      unknown: true,
      line: "which one?",
    });
    expect(withReports([row()], places(r))[0]?.report?.state).toBe("unknown");
    const held = await dock({
      state: "needs-decision",
      line: "which one?",
      options: [{ label: "a" }],
    });
    expect(withReports([row()], places(held))[0]?.report?.held).toBe(true);
  });

  it("is absent with no Task, no ledger, another Task or another machine's folder", async () => {
    const r = await dock({ state: "blocked", line: "x" });
    const rows = withReports(
      [
        row({ task: null }),
        row({ spacedock: "gone" }),
        row({ task: "P9.SS9.SH9.T9" }),
      ],
      places(r),
    );
    expect(rows.every((t) => t.report === undefined)).toBe(true);
    const far = withReports([row({ fleet: "pc" })], places(r, "pc"));
    expect(far[0]?.report).toBeUndefined();
  });

  it("comes with `screen snapshot`'s terminals", async () => {
    const r = await dock({ state: "blocked", line: "waiting for a key" });
    const term = {
      address: "t1",
      name: ACTOR,
      state: "live",
      cwd: r,
      labels: { "fleet.role": "commander", "fleet.task": "P1.SS1.SH1.T1" },
    } as unknown as Terminal;
    const list = await spacedockTerminals(
      async () => [term],
      "local",
      r,
      "demo",
    );
    expect((list?.[0] as { report?: { line: string } }).report?.line).toBe(
      "waiting for a key",
    );
  });
});

const NAME = "cmd-p1.ss1.sh1.t1";
const project = (report: unknown, tasks: Mod[] = []) => ({
  slug: "local:Demo",
  name: "Demo",
  fleet: "local",
  path: "/d",
  agents: [
    {
      name: NAME,
      commander: true,
      term: { address: "t1", state: "live", ...(report ? { report } : {}) },
    },
  ],
  tasks,
  planItems: tasks,
});
const LIVE = { address: "t1", name: NAME, status: "idle" };

describe("the agents view", () => {
  it("reads the report's state and line for its column", () => {
    const P = project({ state: "blocked", line: "waiting for a key" });
    const f = agents.agentFacts({}, P, P.agents[0], LIVE);
    expect(f.report).toBe("blocked · waiting for a key");
    const none = project(null);
    expect(agents.agentFacts({}, none, none.agents[0], LIVE).report).toBe("");
  });
});

describe("the Dashboard's needs", () => {
  const blocked = { state: "blocked", line: "waiting for a key" };
  const needs = (P: Mod, mail: Mod[] = [], decided: Mod[] = []) =>
    dash.reportNeeds([P], () => LIVE, mail, decided);

  it("lists a blocked report once, with its line", () => {
    const rows = needs(project(blocked));
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe("Reported blocked · waiting for a key");
  });

  it("lists a needs-decision report that is no held decision", () => {
    expect(
      needs(project({ state: "needs-decision", line: "a or b?" })),
    ).toHaveLength(1);
    expect(
      needs(project({ state: "needs-decision", line: "a or b?", held: true })),
    ).toHaveLength(0);
  });

  it("lists no other state", () => {
    for (const state of ["working", "done", "failed", "paused", "unknown"])
      expect(needs(project({ state, line: "x" }))).toHaveLength(0);
  });

  it("reads the live store's row, which has no terminal of its own", async () => {
    const { liveAgentRow } = await load("livepages.js");
    const a = liveAgentRow(
      {
        name: NAME,
        task: "P1.SS1.SH1.T1",
        rank: "commander",
        state: "blocked",
        line: "waiting for a key",
        reportAt: "2026-12-29T13:00:00Z",
        live: { status: "idle" },
      },
      "local",
    );
    const P = { ...project(null), agents: [a] };
    expect(needs(P)[0].text).toBe("Reported blocked · waiting for a key");
    expect(agents.agentFacts({}, P, a, LIVE).report).toBe(
      "blocked · waiting for a key",
    );
    expect(needs(P, [], [{ title: "waiting for a key" }])).toHaveLength(0);
  });

  it("never lists a Task twice", () => {
    const task = {
      id: "P1.SS1.SH1.T1",
      title: "Paint",
      status: "blocked",
      agent: NAME,
      level: "task",
    };
    const P = project(blocked, [task]);
    const taskMail = {
      id: "m1",
      kind: "task",
      slug: "local:Demo",
      from: "x",
      taskId: task.id,
    };
    const ask = { id: "m2", kind: "ask", slug: "local:Demo", from: NAME };
    expect(needs(P, [taskMail])).toHaveLength(0);
    expect(needs(P, [ask])).toHaveLength(0);
    expect(needs(P, [], [{ title: "Blocked: Paint" }])).toHaveLength(0);
    expect(needs(P)[0].text).toContain("#P1.SS1.SH1.T1 Paint");
  });

  it("counts apart from the number the sidebar's badge shows", () => {
    const rows = needs(project(blocked));
    expect(dash.groupCount("needs", rows)).toBe("0 +1");
    expect(dash.needsSub(rows)).toBe("+1 reported");
  });
});
