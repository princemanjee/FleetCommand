// P20.SS3.SH1.T2: FleetView reads each Commander's newest report through the terminal list.
// `withReports` adds the Task's newest `ship.report` (state, line, age) to its terminal row, from the
// spacedock's ledger; the agents view and the dashboard read it as `term.report`.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendEvent } from "../src/ledger.ts";
import type { AgentTerminal } from "../src/screen-terminals.ts";
import { withReports } from "../src/terminal-report.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleet-term-report-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function term(over: Partial<AgentTerminal>): AgentTerminal {
  return {
    address: "t1",
    machine: null,
    name: "cmd-P1.SS1.SH1.T1",
    app: "claude",
    harness: "claude-code",
    model: null,
    route: null,
    state: "idle",
    msg: null,
    folder: "",
    fleet: "local",
    spacedock: "demo",
    launched: "fleetcommand",
    role: "commander",
    task: "P1.SS1.SH1.T1",
    space: null,
    status_ms: null,
    created_ms: null,
    ...over,
  };
}

async function root(): Promise<string> {
  const r = join(base, `r${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(r, ".fleet"), { recursive: true });
  return r;
}

describe("terminal reports for FleetView", () => {
  test("a Commander that reported blocked carries the state and its line", async () => {
    const r = await root();
    const places = [
      { fleet: "local", spacedocks: [{ name: "demo", path: r }] },
    ];
    const actor = "cmd-P1.SS1.SH1.T1";
    await appendEvent(
      r,
      { kind: "ship.report", actor, data: { state: "working", line: "start" } },
      { mirrorDir: null },
    );
    await appendEvent(
      r,
      {
        kind: "ship.report",
        actor,
        data: { state: "blocked", line: "waiting on the schema" },
      },
      { mirrorDir: null },
    );
    const [t] = withReports([term({})], places);
    expect(t?.report?.state).toBe("blocked");
    expect(t?.report?.line).toBe("waiting on the schema");
    expect(typeof t?.report?.age).toBe("string");
  });

  test("another Task's report, no Task and no ledger leave the row as it is", async () => {
    const r = await root();
    const places = [
      { fleet: "local", spacedocks: [{ name: "demo", path: r }] },
    ];
    await appendEvent(
      r,
      {
        kind: "ship.report",
        actor: "cmd-P9.SS9.SH9.T9",
        data: { state: "blocked", line: "not mine" },
      },
      { mirrorDir: null },
    );
    const rows = withReports(
      [
        term({}),
        term({ address: "t2", task: null }),
        term({ address: "t3", spacedock: "gone" }),
      ],
      places,
    );
    expect(rows.every((x) => x.report === undefined)).toBe(true);
  });
});
