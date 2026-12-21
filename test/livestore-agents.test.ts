// Task P26.SS4.SH1.T1: the agents' live status the watcher feeds (src/livestore-agents.ts): which terminals count, which
// spacedock each is under, and what the page's key for each is.
import { describe, expect, test } from "bun:test";
import type { AgentRow } from "../src/adapters.ts";
import { agentPassOf } from "../src/livestore-agents.ts";
import { agentPassChanges } from "../src/livestore-keys.ts";

const row = (o: Partial<AgentRow>): AgentRow => ({
  address: "t1",
  name: "cmd-p1",
  class: "claude-code",
  state: "working",
  status: "working",
  turn: 0,
  cwd: "/x",
  ...o,
});

describe("agentPassOf", () => {
  test("working, starting, idle and blocked terminals count; ended and unknown ones do not", () => {
    const r = agentPassOf(
      [
        row({ task: "P1.T1", spacedock: "FleetCommand", state: "working" }),
        row({ task: "P1.T2", spacedock: "FleetCommand", state: "starting" }),
        row({ task: "P1.T3", spacedock: "FleetCommand", state: "idle" }),
        row({ task: "P1.T4", spacedock: "FleetCommand", state: "blocked" }),
        row({ task: "P1.T5", spacedock: "FleetCommand", state: "exited" }),
        row({ task: "P1.T6", spacedock: "FleetCommand", state: "unknown" }),
      ],
      ["FleetCommand"],
    );
    expect(r).toHaveLength(1);
    expect(r[0]?.agents.map((a) => [a.task, a.status])).toEqual([
      ["P1.T1", "working"],
      ["P1.T2", "working"],
      ["P1.T3", "idle"],
      ["P1.T4", "blocked"],
    ]);
  });

  test("the First Mate has no spacedock label: it is FleetCommand's", () => {
    const r = agentPassOf([row({ name: "first-mate" })], ["FleetCommand"]);
    expect(r[0]?.spacedock).toBe("FleetCommand");
    expect(r[0]?.agents[0]?.task).toBe("first-mate");
    expect(agentPassOf([row({ name: "first-mate" })], [])).toEqual([]);
  });
});

describe("agentPassChanges keeps what the records gave", () => {
  test("the live status is added to the agent's value", () => {
    const w = { machine: "mac", spacedock: "FleetCommand" };
    const was = { task: "P1.T1", name: "cmd-p1.t1", state: "working" };
    const out = agentPassChanges(
      w,
      [{ task: "P1.T1", status: "working" }],
      "2026-12-21T00:00:00Z",
      () => was,
    );
    expect(out).toHaveLength(1);
    expect((out[0] as { value?: unknown }).value).toMatchObject({
      name: "cmd-p1.t1",
      state: "working",
      live: { status: "working" },
    });
  });
});
