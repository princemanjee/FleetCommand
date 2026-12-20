// Task P27.SS1.SH1.T3: FleetView's Machines > Services and a machine's Services tab. The rows are exactly what
// `fleetctl services list --json` prints, a locked row offers no move, and the Mac's tab lists what the Mac hosts.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

const listing = {
  this_host: "macos",
  services: [
    {
      name: "live-store",
      what: "the live store",
      host: "macos",
      may_run_on: ["macos"],
      locked: "ADR 0012 (D6): the live store runs on the Mac in Docker",
      movable: false,
      state: "planned",
      saw: "planned: epic P26",
      checked_at: null,
      keeper: null,
    },
    {
      name: "omniroute",
      what: "OmniRoute",
      host: "macos",
      may_run_on: ["macos", "windows"],
      locked: null,
      movable: true,
      state: "up",
      saw: "HTTP 200",
      checked_at: "2026-12-20T10:00:00Z",
      keeper: "local.omniroute.server",
    },
    {
      name: "fleet-watcher",
      what: "the watcher",
      host: "every",
      may_run_on: ["every"],
      locked: null,
      movable: false,
      state: "up",
      saw: "running",
      checked_at: null,
      keeper: "com.fleetcommand.watcher",
    },
    {
      name: "plan-home",
      what: "the plan home",
      host: "windows",
      may_run_on: ["macos", "windows"],
      locked: null,
      movable: true,
      state: "unknown",
      saw: "no check from windows yet",
      checked_at: null,
      keeper: null,
    },
  ],
};

describe("FleetView services page (P27.SS1.SH1.T3)", () => {
  let sv: Mod;
  beforeAll(async () => {
    sv = await import(
      pathToFileURL(joinPath(p, modDir, "servicesview.js")).href
    );
  });

  it("keeps fleetctl's rows, in its order", () => {
    const rows = sv.serviceRows(listing);
    expect(rows.map((r: Mod) => r.name)).toEqual(
      listing.services.map((s) => s.name),
    );
    expect(rows[1].host).toBe("macos");
    expect(rows[1].keeper).toBe("local.omniroute.server");
  });

  it("offers a move only to a movable row that is not locked", () => {
    const rows = sv.serviceRows(listing);
    const by = (n: string) => rows.find((r: Mod) => r.name === n);
    expect(sv.moveTargets(by("omniroute"))).toEqual(["windows"]);
    expect(sv.moveTargets(by("plan-home"))).toEqual(["macos"]);
    expect(sv.moveTargets(by("live-store"))).toEqual([]);
    expect(sv.moveTargets(by("fleet-watcher"))).toEqual([]);
    expect(by("live-store").locked).toContain("ADR 0012");
  });

  it("a row marked movable but locked is still not movable", () => {
    const [row] = sv.serviceRows({
      services: [
        {
          name: "x",
          host: "macos",
          may_run_on: ["macos", "windows"],
          locked: "rule",
          movable: true,
          state: "up",
        },
      ],
    });
    expect(sv.moveTargets(row)).toEqual([]);
  });

  it("a machine's tab shows what it hosts, and the per-machine services", () => {
    const rows = sv.serviceRows(listing);
    expect(sv.hostedOn(rows, "macos").map((r: Mod) => r.name)).toEqual([
      "live-store",
      "omniroute",
      "fleet-watcher",
    ]);
    expect(sv.hostedOn(rows, "windows").map((r: Mod) => r.name)).toEqual([
      "fleet-watcher",
      "plan-home",
    ]);
  });

  it("reads fleetctl only: no file read, and Move runs `services move`", () => {
    const src = readFileSync(joinPath(p, modDir, "servicesview.js"), "utf8");
    expect(src).not.toMatch(/readFile|safefs|services\.json"\)/);
    expect(src).toContain('["services", "list"]');
    expect(src).toContain('["services", "move"');
  });
});
