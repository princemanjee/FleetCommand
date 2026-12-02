// P8.SS1.SH1.T39: the Dashboard shows money spent as a "Spend today" tile, the Spend page's own number
// (fleetctl spend panel, the session-log estimate when it cannot be read), and a click opens the Spend page.
// No sidebar entry is added.
import { beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const DOWN =
  "fleetctl spend panel: StarFleet Command is not reachable at http://127.0.0.1:20128 (connection refused or failed), so no spend can be read; start it with `fleetctl route start`, or use another Sector's with `fleetctl route use <sector>`";

describe("Dashboard spend tile (P8.SS1.SH1.T39)", () => {
  let spend: Mod;
  beforeAll(async () => {
    resetSharedStore();
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
  });

  it("with the panel read, the tile is the Spend page's total", () => {
    const panel = { total: { requests: 3, cost_usd: 1.5 } };
    expect(spend.spendTile({ panel, err: null, logs: null })).toEqual({
      value: "$1.50",
      sub: "3 requests · through StarFleet Command",
      tone: "ok",
    });
    expect(spend.spendTotalText(panel)).toBe("$1.50");
  });

  it("an empty day is $0, not an error", () => {
    const t = spend.spendTile({
      panel: { total: { requests: 0, cost_usd: 0 } },
      err: null,
      logs: null,
    });
    expect(t.value).toBe("$0");
    expect(t.tone).toBe("dim");
  });

  it("StarFleet Command down: the session-log estimate, as on the Spend page", () => {
    const logs = spend.logSpend(
      [
        {
          days: [
            {
              day: "2026-11-27",
              agents: { claude: { input: 10, output: 5, costUsd: 4.25 } },
            },
          ],
        },
      ],
      "2026-11-27",
    );
    const t = spend.spendTile({ panel: null, err: DOWN, logs });
    expect(t.value).toBe(spend.logSpendText(logs));
    expect(t.value).toBe("~$4.25");
    expect(t.sub).toBe("estimate from session logs");
  });

  it("down with no logs names the case; not read yet is a wait", () => {
    expect(spend.spendTile({ panel: null, err: DOWN, logs: null })).toEqual({
      value: "—",
      sub: "StarFleet Command is down",
      tone: "bad",
    });
    expect(spend.spendTile({ panel: null, err: null, logs: null }).tone).toBe(
      "wait",
    );
  });

  it("the Dashboard carries the tile, opens the Spend page, and the sidebar gains no entry", () => {
    const dash = readFileSync(joinPath(p, dir, "dashboard.js"), "utf8");
    expect(dash).toContain('label: "Spend today"');
    expect(dash).toContain('setShared("mp.view", { kind: "spend" })');
    // Bug B19: the whole fleet's spend, whatever the fleet selector says.
    expect(dash).toContain("ensureSpend(cx, true)");
    const side = readFileSync(joinPath(p, dir, "sidebar.js"), "utf8");
    expect(side).not.toMatch(/kind: "spend"/);
  });
  it("the estimate reads the logs' local day, not the UTC day (P1.SS2.SH1.T10)", () => {
    // 20:00 local on Nov 27 is already Nov 28 in UTC west of Greenwich; the logs count it as Nov 27.
    const evening = new Date(2026, 10, 27, 20, 0, 0);
    expect(spend.localDay(evening)).toBe("2026-11-27");
    expect(spend.localDay(new Date(2026, 0, 5, 0, 30))).toBe("2026-01-05");
    const src = readFileSync(joinPath(p, dir, "spendview.js"), "utf8");
    expect(src).not.toContain("toISOString().slice(0, 10)");
  });
});
