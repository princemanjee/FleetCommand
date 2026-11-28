// Plan task 93: the fleet topology. The tree is built from fake spacedocks, Ships and labelled
// terminals, and `fleetctl topology` runs against a fake core with one Sector whose own fleetctl
// answers and one that does not. The panel's counts line is checked against `spacedock ls --json`.
// The same command on macOS and Windows: bun test test/topology.test.ts
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { main } from "../src/cli.ts";
import type { SpacedockRecord } from "../src/fleet-home.ts";
import type { HcTransport } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import type { ShipSummary } from "../src/ship.ts";
import {
  buildFleet,
  runTopologyCommand,
  type TopologyFleet,
} from "../src/topology.ts";
import { getVersion } from "../src/version.ts";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

const dock = (name: string): SpacedockRecord => ({
  name,
  path: joinPath({ platform: process.platform as Platform }, tmpdir(), name),
  exists: true,
  missing: false,
  gone: false,
});

const ship = (sprint: string, rank: "captain" | "commander"): ShipSummary =>
  ({
    sprint,
    branch: `fleet/ship/sprint-${sprint}`,
    commanding_officer: { rank },
    status: "in_progress",
  }) as unknown as ShipSummary;

const term = (
  address: string,
  role: string,
  labels: Record<string, string>,
  state?: string,
) => ({
  address,
  name: address,
  labels: { "fleet.class": "claude-code", "fleet.role": role, ...labels },
  state: "live",
  ...(state === undefined ? {} : { status: { state } }),
});

describe("buildFleet", () => {
  test("puts Captain, Commanders and Fighters under their Ship", () => {
    const f = buildFleet(
      "local",
      true,
      [dock("alpha"), dock("beta")],
      (d) =>
        d.name === "alpha"
          ? [ship("1", "captain"), ship("2", "commander")]
          : [],
      [
        term(
          "c1",
          "captain",
          { "fleet.spacedock": "alpha", "fleet.ship": "1" },
          "working",
        ),
        term(
          "m1",
          "commander",
          { "fleet.spacedock": "alpha", "fleet.ship": "1", "fleet.task": "7" },
          "idle",
        ),
        term(
          "f1",
          "fighter",
          {
            "fleet.spacedock": "alpha",
            "fleet.ship": "1",
            "fleet.target": "7.1",
          },
          "blocked",
        ),
        term("m2", "commander", {
          "fleet.spacedock": "alpha",
          "fleet.ship": "2",
        }),
        term("m3", "commander", { "fleet.spacedock": "beta" }, "working"),
        { address: "x", labels: {}, state: "live" },
      ],
    );
    expect(f.counts).toEqual({
      spacedocks: 2,
      ships: 2,
      captains: 1,
      commanders: 3,
      fighters: 1,
    });
    const s1 = f.spacedocks[0]?.ships[0];
    expect(s1?.captain?.state).toBe("working");
    expect(s1?.fighters[0]).toMatchObject({
      lieutenant: "f1",
      state: "blocked",
    });
    expect(f.spacedocks[0]?.ships[1]?.commanders[0]?.state).toBe("starting");
    expect(f.spacedocks[1]?.loose).toHaveLength(1);
  });
});

describe("fleetctl topology", () => {
  test("lists this fleet, a Sector's fleet and a fleet that cannot be reached; counts match spacedock ls", async () => {
    const V = getVersion();
    const root = mkdtempSync(
      joinPath({ platform: process.platform as Platform }, tmpdir(), "topo-"),
    );
    const fh = joinPath(
      { platform: process.platform as Platform },
      root,
      "home",
    );
    const repo = joinPath(
      { platform: process.platform as Platform },
      root,
      "repo-a",
    );
    mkdirSync(fh, { recursive: true });
    mkdirSync(repo, { recursive: true });
    writeFileSync(
      joinPath(
        { platform: process.platform as Platform },
        fh,
        "spacedocks.json",
      ),
      JSON.stringify([{ name: "repo-a", path: repo }]),
    );
    const remote: TopologyFleet = {
      name: "ignored",
      local: true,
      reachable: true,
      first_mate: {
        address: "t3",
        name: "first-mate",
        rank: "first-mate",
        state: "idle",
        status: "idle",
      },
      spacedocks: [],
      counts: {
        spacedocks: 0,
        ships: 0,
        captains: 0,
        commanders: 0,
        fighters: 0,
      },
    };
    const transport: HcTransport = {
      request: async (method: string, params: unknown) => {
        const p = params as Record<string, unknown>;
        if (method === "hello") return { generation: 1 };
        if (method === "terminal.list")
          return {
            terminals: [
              // This fleet's First Mate, and the other machine's seen through the core: only the
              // first is this fleet's; the other fleet's own fleetctl reports its own (D18).
              {
                address: "fm",
                name: "first-mate",
                labels: { "fleet.role": "first-mate" },
                state: "live",
                status: { state: "working" },
              },
              {
                address: "win/fm",
                name: "first-mate",
                labels: { "fleet.role": "first-mate" },
                state: "live",
              },
              term(
                "m9",
                "commander",
                { "fleet.spacedock": "repo-a" },
                "working",
              ),
              // Another machine's terminal of a spacedock of the same name (terminal.list spans machines):
              // it is that machine's, never a second Commander here (task P8.SS1.SH1.T10).
              term(
                "win/t71",
                "commander",
                { "fleet.spacedock": "repo-a" },
                "working",
              ),
            ],
          };
        if (method === "machine.list")
          return {
            machines: [
              {
                host: "win",
                id: "win",
                name: "win",
                state: "connected",
                target: "win",
              },
              {
                host: "off",
                id: "off",
                name: "off",
                state: "disconnected",
                target: "off",
              },
            ],
          };
        if (method === "machine.exec") {
          const argv = p.argv as string[];
          const out = argv[1] === "--version" ? V : JSON.stringify(remote);
          return {
            code: 0,
            signal: null,
            ms: 1,
            stdout: b64(out),
            stderr: b64(""),
            timed_out: false,
            truncated: false,
          };
        }
        throw new Error(`unexpected ${method}`);
      },
      close: () => {},
    } as unknown as HcTransport;
    const session = transport as unknown as HcSession;
    const out: string[] = [];
    const saved = process.env.FLEET_HOME;
    try {
      const code = await runTopologyCommand(["--json"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        connect: async () => session,
        fleetHome: fh,
      });
      expect(code).toBe(0);
      const t = JSON.parse(out[0] as string) as { fleets: TopologyFleet[] };
      expect(t.fleets.map((f) => [f.name, f.reachable])).toEqual([
        ["local", true],
        ["win", true],
        ["off", false],
      ]);
      const local = t.fleets[0] as TopologyFleet;
      expect(local.counts.commanders).toBe(1);
      // A First Mate on both machines: both show, each under its own fleet.
      expect(local.first_mate?.address).toBe("fm");
      expect(local.first_mate?.rank).toBe("first-mate");
      expect(t.fleets[1]?.first_mate?.address).toBe("t3");
      expect(t.fleets[2]?.first_mate).toBeNull();
      // The text form names both First Mates, one under each fleet.
      const text: string[] = [];
      await runTopologyCommand([], {
        out: (l) => text.push(l),
        err: (l) => text.push(l),
        connect: async () => session,
        fleetHome: fh,
      });
      const mateLines = text.join("\n").split("\n");
      expect(mateLines.filter((l) => l.startsWith("  first mate "))).toEqual([
        "  first mate first-mate  working",
        "  first mate first-mate  idle",
      ]);
      // The panel's spacedock count equals `fleetctl spacedock ls --json`.
      process.env.FLEET_HOME = fh;
      const lines: string[] = [];
      await main(
        ["spacedock", "ls", "--json"],
        (l) => lines.push(l),
        () => {},
      );
      expect(JSON.parse(lines.join("\n"))).toHaveLength(
        local.counts.spacedocks,
      );
      expect(local.counts.spacedocks).toBe(1);
      expect(t.fleets[2]?.reason).toContain("disconnected");
    } finally {
      if (saved === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
