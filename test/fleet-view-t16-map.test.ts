// P1.SS2.SH1.T16 batch 1: Mac Agent map screen fixes — distinct project filter chips across machines,
// readable ship labels (wide slots + compact Commander names), zoomed sector sign placement above ships,
// and Esc closing open map popovers.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setZoom } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Mod = any;

describe("Agent map fixes (P1.SS2.SH1.T16 batch 1)", () => {
  let map: Mod;
  beforeAll(async () => {
    resetSharedStore();
    map = await import(pathToFileURL(joinPath(p, modDir, "mapview.js")).href);
  });
  afterAll(() => {
    const S = (globalThis as unknown as { __fvMap?: Mod }).__fvMap;
    if (S) {
      S.W = 0;
      S.H = 0;
      S.zoom = 1;
      S.pan = { x: 0, y: 0 };
    }
  });

  it("distinguishes duplicate and remote project filter chips by machine", () => {
    const named = [
      {
        slug: "prince-desktop:FleetCommand",
        name: "FleetCommand",
        fleet: "prince-desktop",
        local: false,
      },
      {
        slug: "local:FleetCommand",
        name: "FleetCommand",
        fleet: "local",
        local: true,
      },
      {
        slug: "local:OmniRoute",
        name: "OmniRoute",
        fleet: "local",
        local: true,
      },
      {
        slug: "prince-desktop:firstmate",
        name: "firstmate",
        fleet: "prince-desktop",
        local: false,
      },
    ];
    const pcFc = map.chipLabel(named[0], named);
    const localFc = map.chipLabel(named[1], named);
    expect(pcFc).toBe("FleetCommand · prince");
    expect(localFc).toMatch(/^FleetCommand · (Mac|PC|Linux)$/);
    expect(pcFc).not.toBe(localFc);
    expect(map.chipLabel(named[2], named)).toBe("OmniRoute");
    expect(map.chipLabel(named[3], named)).toBe("firstmate · prince");
  });

  it("compacts hierarchical Commander names so sprint ships stay distinguishable while plain names stay whole", () => {
    expect(map.mapShipName("cmd-p1.ss2.sh1.t16")).toBe("cmd-p1…t16");
    expect(map.mapShipName("cmd-p1.ss2.sh1.t10")).toBe("cmd-p1…t10");
    expect(map.mapShipName("first-mate")).toBe("first-mate");
    expect(map.mapShipName("fleet-watcher")).toBe("fleet-watcher");
  });

  it("gives a lone ship in Spacedock full label width instead of truncating first-mate to fir...", () => {
    setZoom(1);
    const S = (globalThis as unknown as { __fvMap: Mod }).__fvMap;
    S.W = 1400;
    S.H = 900;
    S.zoom = 1;
    S.pan = { x: 0, y: 0 };
    const mate = {
      key: "prince-desktop:FleetCommand/first-mate",
      state: "review",
      zone: "review",
      a: { name: "first-mate" },
    };
    const ships = [mate];
    const G = map.fitShips(ships);
    map.packZones(G, ships);
    expect(S.pos[mate.key].lw).toBeGreaterThanOrEqual(160);
  });

  it("keeps sector signs above the ship grid at 60%, 100%, and 150% zoom", () => {
    setZoom(1);
    const S = (globalThis as unknown as { __fvMap: Mod }).__fvMap;
    S.W = 1400;
    S.H = 900;
    S.pan = { x: 0, y: 0 };
    for (const z of [0.6, 1, 1.5]) {
      S.zoom = z;
      const G = map.geo();
      for (const zone of Object.values(map.ZONES) as Array<{
        cell: number[];
        rect: number[];
        sign: number[];
      }>) {
        const { y } = map.signPos(G, zone);
        const cellTop = G.oy + (zone.cell[1] as number) * G.ih;
        const rectTop = G.oy + (zone.rect[1] as number) * G.ih;
        expect(y).toBeGreaterThan(cellTop);
        expect(y).toBeLessThan(rectTop);
      }
    }
  });

  it("Esc dismisses open map popovers (past ships, more list, blocked list, assimilation, legend)", () => {
    const S = (globalThis as unknown as { __fvMap: Mod }).__fvMap;
    S.confirm = null;
    S.sel = null;
    S.assimSel = "local/REA/T1";
    S.blList = true;
    S.pastOpen = true;
    S.moreOpen = "working";
    S.legend = true;

    const esc = () => map.mapKey({ key: "escape", modifiers: {} }, {});
    expect(esc()).toBe(true);
    expect(S.assimSel).toBeNull();
    expect(esc()).toBe(true);
    expect(S.blList).toBe(false);
    expect(esc()).toBe(true);
    expect(S.pastOpen).toBe(false);
    expect(esc()).toBe(true);
    expect(S.moreOpen).toBeNull();
    expect(esc()).toBe(true);
    expect(S.legend).toBe(false);
    expect(esc()).toBe(false);
  });
});
