// P1.SS2.SH1.T16 batch 2: Mac Fleet topology screen and CLI fixes — clicking an agent focuses its
// terminal and switches to Terminals (or peeks remote/headless agents), fleet-scoped row keys prevent
// cross-machine address collisions, local fleet displays as "This fleet", and CLI text output lists
// loose Commanders alongside its counts line.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { runTopologyCommand } from "../src/topology.ts";
import {
  openOverlayCalls,
  resetSharedStore,
  runCalls,
  setAgentsList,
  setExecHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Mod = any;

describe("Fleet topology screen fixes (P1.SS2.SH1.T16 batch 2)", () => {
  let topo: Mod;
  beforeAll(async () => {
    resetSharedStore();
    topo = await import(
      pathToFileURL(joinPath(p, modDir, "topologyview.js")).href
    );
  });
  afterAll(() => {
    setAgentsList([]);
    setTerminalsList([]);
    runCalls.length = 0;
  });

  it("labels local fleet 'This fleet' and gives matching addresses on two machines distinct row keys", () => {
    const rows = topo.topologyRows([
      {
        name: "local",
        local: true,
        reachable: true,
        counts: {
          spacedocks: 1,
          ships: 0,
          captains: 0,
          commanders: 1,
          fighters: 0,
        },
        spacedocks: [
          {
            name: "FleetCommand",
            exists: true,
            ships: [],
            loose: [
              {
                address: "t7",
                name: "cmd-p1.ss2.sh1.t16",
                rank: "commander",
                state: "working",
                status: "working",
              },
            ],
          },
        ],
      },
      {
        name: "prince-desktop",
        local: false,
        reachable: true,
        counts: {
          spacedocks: 1,
          ships: 0,
          captains: 0,
          commanders: 1,
          fighters: 0,
        },
        spacedocks: [
          {
            name: "FleetCommand",
            exists: true,
            ships: [],
            loose: [
              {
                address: "t7",
                name: "cmd-p1.ss2.sh1.t4",
                rank: "commander",
                state: "working",
                status: "working",
              },
            ],
          },
        ],
      },
    ]);
    const fleetRows = rows.filter((r: Mod) => r.kind === "fleet");
    expect(fleetRows.map((r: Mod) => r.text)).toEqual([
      "This fleet",
      "prince-desktop",
    ]);
    const agentRows = rows.filter((r: Mod) => r.kind === "agent");
    expect(agentRows.map((r: Mod) => r.key)).toEqual([
      "a:local:t7",
      "a:prince-desktop:t7",
    ]);
  });

  it("clicking a local agent focuses it and switches the center to Terminals; a headless one is shown in the window first (task P10.SS1.SH1.T171); remote agents open look-only", async () => {
    setAgentsList([
      {
        address: "t145",
        space: "s1",
        tab_name: "P1.SS2.SH1.T10",
        status: "working",
      },
    ]);
    setTerminalsList([
      { address: "t145", state: "live" },
      { address: "t200", state: "live" },
      { address: "prince-desktop/t71", state: "live" },
    ]);

    runCalls.length = 0;
    expect(
      topo.openTopologyAgent({
        fleet: "local",
        address: "t145",
        name: "cmd-p1.ss2.sh1.t10",
      }),
    ).toBe(true);
    expect(runCalls).toContainEqual({
      name: "agent.focus",
      args: { terminal: "t145" },
    });
    expect(runCalls).toContainEqual({
      name: "layout.select",
      args: { stack: "mp-center", child: "mp-terms" },
    });

    // A headless agent (no tab in this window): `fleetctl agent show` gives it its tab, then it is focused.
    const asked: string[][] = [];
    setExecHandler(
      async (_c, args = []) => {
        if (args.includes("show")) {
          asked.push(args.slice(args.indexOf("agent")));
          setAgentsList([
            { address: "t145", space: "s1", tab_name: "P1.SS2.SH1.T10" },
            { address: "t200", space: "s2", tab_name: "s2:P1.SS2.SH1.T11" },
          ]);
          return { code: 0, stdout: '{"outcome":"shown"}', stderr: "" };
        }
        return { code: 0, stdout: "{}", stderr: "" };
      },
      { raw: true },
    );
    runCalls.length = 0;
    expect(
      topo.openTopologyAgent({
        fleet: "local",
        address: "t200",
        name: "cmd-headless",
      }),
    ).toBe(true);
    for (
      let i = 0;
      i < 40 && !runCalls.some((c) => c.name === "agent.focus");
      i++
    )
      await new Promise((r) => setTimeout(r, 50));
    expect(asked).toEqual([["agent", "show", "t200", "--json"]]);
    expect(runCalls).toContainEqual({
      name: "agent.focus",
      args: { terminal: "t200" },
    });

    // When it cannot be shown, look-only at the terminal's own size, never Herdr's resizing peek (P1.SS2.SH1.T17).
    setAgentsList([{ address: "t145", space: "s1" }]);
    setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }), {
      raw: true,
    });
    runCalls.length = 0;
    openOverlayCalls.length = 0;
    expect(
      topo.openTopologyAgent({
        fleet: "local",
        address: "t200",
        name: "cmd-headless",
      }),
    ).toBe(true);
    for (let i = 0; i < 40 && openOverlayCalls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(runCalls.some((c) => c.name === "terminal.peek")).toBe(false);
    expect(openOverlayCalls.at(-1)?.props).toEqual({
      role: "termpeek",
      terminal: "t200",
      name: "cmd-headless",
    });

    runCalls.length = 0;
    expect(
      topo.openTopologyAgent({
        fleet: "prince-desktop",
        address: "t71",
        name: "cmd-pc",
      }),
    ).toBe(true);
    // P1.SS2.SH1.T17: look-only at the terminal's own size, never Herdr's resizing peek.
    expect(runCalls.some((c) => c.name === "terminal.peek")).toBe(false);
    expect(openOverlayCalls.at(-1)?.props).toEqual({
      role: "termpeek",
      terminal: "prince-desktop/t71",
      name: "cmd-pc",
    });
  });

  it("fleetctl topology text output prints loose commanders alongside its counts line", async () => {
    const root = mkdtempSync(joinPath(p, tmpdir(), "topo-text-"));
    const fh = joinPath(p, root, "home");
    const repo = joinPath(p, root, "FleetCommand");
    mkdirSync(fh, { recursive: true });
    mkdirSync(repo, { recursive: true });
    writeFileSync(
      joinPath(p, fh, "spacedocks.json"),
      JSON.stringify([{ name: "FleetCommand", path: repo }]),
    );
    const transport: HcTransport = {
      request: async (method: string) => {
        if (method === "hello") return { generation: 1 };
        if (method === "terminal.list")
          return {
            terminals: [
              {
                address: "t15z",
                name: "cmd-p1.ss2.sh1.t16",
                labels: {
                  "fleet.class": "antigravity",
                  "fleet.role": "commander",
                  "fleet.spacedock": "FleetCommand",
                  "fleet.task": "P1.SS2.SH1.T16",
                },
                state: "live",
                status: { state: "working" },
              },
            ],
          };
        if (method === "machine.list") return { machines: [] };
        throw new Error(`unexpected ${method}`);
      },
      close: () => {},
    } as unknown as HcTransport;
    const out: string[] = [];
    try {
      const code = await runTopologyCommand(["--local"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        connect: async () => transport as unknown as HcSession,
        fleetHome: fh,
      });
      expect(code).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("spacedock FleetCommand");
      expect(text).toContain("commander cmd-p1.ss2.sh1.t16  working");
      expect(text).toContain("1 commanders");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
