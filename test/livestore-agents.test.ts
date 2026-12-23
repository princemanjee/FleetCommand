// Task P26.SS4.SH1.T1: the agents' live status the watcher feeds (src/livestore-agents.ts): which terminals count, which
// spacedock each is under, and what the page's key for each is.
import { describe, expect, test } from "bun:test";
import type { AgentRow } from "../src/adapters.ts";
import { agentPassOf, terminalAgentPass } from "../src/livestore-agents.ts";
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

  // Task P30.SS1.SH1.T13: the PC's core lists the ROG's First Mate (rog/t33) beside its own (t7r); both were put under
  // the one key `<pc>.FleetCommand.first-mate`, each pass over the other, and the windows lost the PC's First Mate.
  test("a terminal on another machine has its own key, named with that machine", () => {
    const r = agentPassOf(
      [
        row({ name: "first-mate", address: "t7r" }),
        row({ name: "first-mate", address: "rog/t33" }),
      ],
      ["FleetCommand"],
    );
    expect(r[0]?.agents.map((a) => [a.task, a.terminal])).toEqual([
      ["first-mate", "t7r"],
      ["first-mate@rog", "rog/t33"],
    ]);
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

// Task P30.SS1.SH1.T13: an unread terminal list is not "no terminals": the feed would take every live status off.
describe("terminalAgentPass", () => {
  test("no core to read: null, never an empty list", async () => {
    expect(await terminalAgentPass(null, ["FleetCommand"])).toBeNull();
  });
});
