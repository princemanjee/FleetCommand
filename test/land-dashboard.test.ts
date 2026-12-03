// Task P2.SS1.SH1.T57: bearings and the Dashboard show accepted work not landed yet. `fleetctl bearings
// --json` carries `landing` (each spacedock's waiting Tasks, as `fleetctl land status` lists them), and
// the Dashboard's "Not landed" tile counts them across fleets, amber once one has waited over 10 minutes.
// The same command on macOS and Windows: bun test test/land-dashboard.test.ts
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { validateBearings } from "../src/bearings.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, dir, f)).href);

const doc = (landing: unknown[]) => ({
  decisions: [],
  work: [],
  answered: [],
  heldShips: [],
  landing,
});

describe("accepted work not landed", () => {
  it("is part of the bearings document's schema", () => {
    const ok = doc([
      {
        spacedock: "FleetCommand",
        path: "/r",
        waiting: [
          {
            task: "T1",
            state: "stuck",
            accepted_at: "2026-12-03T05:00:00.000Z",
            waited_ms: 720000,
            line: "T1  waited 12m  stuck at push: rejected",
            step: "push",
            reason: "rejected",
          },
        ],
      },
    ]);
    expect(validateBearings(ok)).toEqual([]);
    expect(
      validateBearings(
        doc([{ spacedock: "x", path: "/r", waiting: [{ task: "T1" }] }]),
      ).length,
    ).toBeGreaterThan(0);
  });

  it("the Dashboard counts it across fleets, longest wait first, and marks what waited past 10 minutes", async () => {
    const dash = await load("dashboard.js");
    expect(dash.landingSummary([])).toEqual({ n: 0, overdue: 0, lines: [] });
    const s = dash.landingSummary([
      {
        fleet: "local",
        json: doc([
          {
            spacedock: "FleetCommand",
            path: "/a",
            waiting: [
              { task: "T1", waited_ms: 60000, line: "T1  waited 1m  queued" },
            ],
          },
        ]),
      },
      {
        fleet: "pc",
        json: doc([
          {
            spacedock: "wipEout",
            path: "/b",
            waiting: [
              {
                task: "T7",
                waited_ms: 900000,
                line: "T7  waited 15m  stuck at merge: x",
              },
            ],
          },
        ]),
      },
      { fleet: "gone", json: null },
    ]);
    expect(s.n).toBe(2);
    expect(s.overdue).toBe(1);
    expect(s.lines).toEqual([
      "wipEout T7 waited 15m stuck at merge: x",
      "FleetCommand T1 waited 1m queued",
    ]);
  });
});
