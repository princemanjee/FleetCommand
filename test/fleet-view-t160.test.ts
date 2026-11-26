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

  // T23: with StarFleet Command down or unauthorised the page still shows what the session logs say was used.
  const day = (agents: Record<string, unknown>, unpriced: string[] = []) => ({
    days: [{ day: "2026-11-26", unpriced, agents }],
  });
  const claude = {
    input: 10,
    output: 90,
    cacheRead: 1000,
    cacheWrite: 0,
    costUsd: 17.4358,
    unpriced: [],
  };

  it("log spend: the logs' estimate is the number, added over fleets, with the agents the panel's usage card reads", () => {
    const r = spend.logSpend(
      [day({ claude }), day({ claude: { ...claude, costUsd: 2.5 } })],
      "2026-11-26",
    );
    expect(r.costUsd).toBeCloseTo(19.9358, 6);
    expect(r.agents.find((a: Mod) => a.agent === "claude")).toMatchObject({
      log_tokens: 200,
      log_cost_usd: 19.9358,
    });
    expect(spend.logSpendText(r)).toBe("~$19.94");
  });

  it("log spend: models with no price are named plainly, never shown as nothing", () => {
    const r = spend.logSpend(
      [
        day({
          claude: { ...claude, costUsd: 0, unpriced: ["claude-fable-5"] },
        }),
      ],
      "2026-11-26",
    );
    expect(r.unpriced).toEqual(["claude-fable-5"]);
    expect(spend.logSpendNote(r)).toContain("claude-fable-5");
    expect(spend.logSpendNote(r)).toContain("no per-token price");
    expect(spend.logSpendText(r)).toBe("Cannot be worked out");
  });

  it("log spend: a day with no usage in the logs says so", () => {
    const r = spend.logSpend([{ days: [] }], "2026-11-26");
    expect(spend.logSpendText(r)).toBe("No usage in the logs today");
  });

  it("log spend: the note says it is an estimate at list price, not money paid", () => {
    const r = spend.logSpend([day({ claude })], "2026-11-26");
    expect(spend.logSpendNote(r)).toContain("list price");
    expect(spend.logSpendNote(r)).toContain("not what was paid");
  });
});
