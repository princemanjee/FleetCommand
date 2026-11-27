// Task P8.SS1.SH1.T10, seen in the owner's window:
// (1) Agent page "..." > Remove on a scratch agent: fleetctl dropped it at once, but the Agents list and the agent's page
//     kept it for 3 to 6 minutes. Now the agent leaves at once when fleetctl confirms, and an answer read before the
//     remove cannot bring it back; the first answer read after it decides.
// (2) The fleet-wide roster showed as "Team lead" of FleetCommand: leadOf fell back to the first agent.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

beforeEach(() => {
  (
    globalThis as { __fvGoneAgents?: Map<string, number> }
  ).__fvGoneAgents?.clear();
});

describe("Agent Remove: the agent leaves at once and stays gone (T10)", () => {
  it("an answer read before the remove cannot bring the agent back", async () => {
    const lib = await mod("lib.js");
    const before = Date.now() - 1000;
    lib.agentRemoved("local", "t10-agent");
    const roster = [{ name: "t10-agent" }, { name: "other" }];
    expect(
      lib
        .keepAgents(roster, "local", before)
        .map((a: { name: string }) => a.name),
    ).toEqual(["other"]);
    // An answer of unknown age is treated as old.
    expect(
      lib
        .keepAgents(roster, "local", null)
        .map((a: { name: string }) => a.name),
    ).toEqual(["other"]);
    // Another fleet's agent of the same name is not touched.
    expect(
      lib.keepAgents(roster, "macstudios-mac-studio", before),
    ).toHaveLength(2);
  });

  it("the first answer read after the remove decides: joined again shows again", async () => {
    const lib = await mod("lib.js");
    lib.agentRemoved("local", "t10-agent");
    const after = Date.now() + 1;
    expect(
      lib.keepAgents([{ name: "t10-agent" }], "local", after),
    ).toHaveLength(1);
    // Settled: an older answer no longer hides it either (it is in the roster again).
    expect(
      lib.keepAgents([{ name: "t10-agent" }], "local", after - 60_000),
    ).toHaveLength(1);
  });

  it("Remove records the agent as gone only after fleetctl confirms", async () => {
    const src = await Bun.file(joinPath(p, modDir, "actions.js")).text();
    expect(src).toContain(
      'if (await change(["agent", "rm", name], { p: slug }, `Removed ${name}`) && !demo()) agentRemoved(p.fleet, name);',
    );
  });

  it("the sidebar and the agent page both filter their roster", async () => {
    const src = await Bun.file(joinPath(p, modDir, "lib.js")).text();
    expect(src).toContain("const fleetAgents = keepAgents(");
    expect(src).toContain(
      "keepAgents(agRes.json.map((a) => normalizeAgent(a, fleet)), fleet, answerAt(S))",
    );
  });
});

describe("Team lead is never just the first agent (T10)", () => {
  it("a roster agent with no lead flag or lead-like role is nobody's lead", async () => {
    const lib = await mod("lib.js");
    expect(
      lib.leadOf({ agents: [{ name: "t10-agent", role: "worker" }] }),
    ).toBeNull();
    expect(
      lib.leadOf({
        agents: [
          { name: "a", role: "worker" },
          { name: "b", role: "worker", lead: true },
        ],
      }),
    ).toBe("b");
    expect(lib.leadOf({ agents: [{ name: "x", role: "architect" }] })).toBe(
      "x",
    );
  });
});
