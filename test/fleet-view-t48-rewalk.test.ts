// P8.SS1.SH1.T48: the PC re-walk of Dashboard, Spend, Machines, Agents, Mailbox and Decisions after the
// 27 Nov merges. Each case is a control that failed in his window. The same on Windows and macOS:
// bun test test/fleet-view-t48-rewalk.test.ts
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

describe("Dashboard Needs you (P8.SS1.SH1.T48)", () => {
  let dash: Mod;
  beforeAll(async () => {
    resetSharedStore();
    dash = await import(pathToFileURL(joinPath(p, dir, "dashboard.js")).href);
  });

  // His window: tile 18 (waiting terminals not counted, V21) with "2 waiting · 12 blocked · 4 review" under
  // it, and the list tab beside it read 20.
  const rows = [
    { key: "w:a", waiting: true },
    { key: "w:b", waiting: true },
    ...Array.from({ length: 12 }, () => ({ taskId: "T", text: "Blocked · x" })),
    ...Array.from({ length: 4 }, () => ({ taskId: "T", text: "Review · x" })),
    { key: "m:1", text: "a question" },
    { key: "m:2", text: "an approval" },
  ];
  it("the tile's line counts what the tile counts and names the waiting rows apart", () => {
    expect(dash.needsSub(rows)).toBe(
      "12 blocked · 4 review · 2 asking · +2 waiting in a terminal",
    );
  });
  it("the list tab shows the tile's number, the waiting rows after a +", () => {
    expect(dash.groupCount("needs", rows)).toBe("18 +2");
    expect(dash.groupCount("needs", rows.slice(2))).toBe("18");
    expect(dash.groupCount("working", rows)).toBe("20");
  });
});

describe("Spend page (P8.SS1.SH1.T48)", () => {
  let spend: Mod;
  beforeAll(async () => {
    spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
  });
  it("a source with tokens and no price says so, not ~$0.0000", () => {
    expect(spend.usageCost({ log_tokens: 66000, log_cost_usd: 0 })).toBe(
      "not priced",
    );
    expect(spend.usageCost({ log_tokens: 0, log_cost_usd: 0 })).toBe("$0");
    expect(spend.usageCost({ log_tokens: 1.8e6, log_cost_usd: 1487.2 })).toBe(
      "~$1487",
    );
  });
  it("the banner names each fleet's case when they differ", () => {
    const err =
      "local: StarFleet Command is not reachable at http://127.0.0.1:20128 (x); macstudios-mac-studio: StarFleet Command is running but FleetCommand is not authorised to read usage; create a key";
    expect(spend.spendErrorTitle(err)).toBe(
      "Spend not read: this fleet StarFleet Command down, macstudios-mac-studio not authorised",
    );
    expect(
      spend.spendErrorTitle(
        "mac: FleetCommand is not authorised to read usage",
      ),
    ).toBe("Not authorised to read usage");
  });
});
