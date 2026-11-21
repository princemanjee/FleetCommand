// Plan task 160: the Spend page tells the three cases apart — the service is down, the read is
// not authorised, and there is simply no spend yet — from the wording src/spend.ts owns, so the
// page never invents its own. The error text the page classifies is the very message fleetctl
// prints, read from the source module, not retyped here.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { NOT_AUTHORIZED_MESSAGE } from "../src/spend.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

// The very error fleetctl prints for the two failed reads (src/spend.ts owns the wording).
const UNAUTHORIZED = `fleetctl spend panel: ${NOT_AUTHORIZED_MESSAGE}`;
const DOWN =
  "fleetctl spend panel: StarFleet Command is not reachable at http://127.0.0.1:20128 (connection refused or failed), so no spend can be read; start it with `fleetctl route start`, or use another Sector's with `fleetctl route use <sector>`";

describe("spend page states (plan task 160)", () => {
  let spend: Mod;

  beforeAll(async () => {
    resetSharedStore();
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
  });

  it("a 401 or 403 is the not-authorised case, with the setup command", () => {
    expect(spend.spendCase(UNAUTHORIZED)).toBe("unauthorised");
    expect(spend.spendErrorTitle(UNAUTHORIZED)).toBe(
      "Not authorised to read usage",
    );
    const body = spend.spendBannerText(UNAUTHORIZED);
    expect(body).toContain(
      "StarFleet Command is running but FleetCommand is not authorised to read usage",
    );
    expect(body).toContain("fleetctl secret set starfleet-admin -");
  });

  it("a service that does not answer is the service-down case, with the start command", () => {
    expect(spend.spendCase(DOWN)).toBe("down");
    expect(spend.spendErrorTitle(DOWN)).toBe("StarFleet Command is down");
    expect(spend.spendBannerText(DOWN)).toContain("fleetctl route start");
  });

  it("anything else stays an unrecognised error", () => {
    expect(
      spend.spendCase("fleetctl spend panel: GET /api/usage/keys answered 500"),
    ).toBe("error");
    expect(spend.spendErrorTitle("boom")).toBe("Spend could not be read");
  });

  it("an empty day is no spend yet, not an error", () => {
    expect(spend.spendTotalText({ total: { requests: 0, cost_usd: 0 } })).toBe(
      "No spend yet today",
    );
    expect(
      spend.spendTotalText({ total: { requests: 3, cost_usd: 1.5 } }),
    ).toBe("$1.50");
  });
});
