// P30.SS2.SH1.T14: the wording notes left on the Spend page by P30.SS2.SH3.T3.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
let spend: any;

beforeAll(async () => {
  resetSharedStore();
  spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
});

const DOWN = "fleetctl spend panel: StarFleet Command is not reachable";

describe("the heading of a failed read", () => {
  it("names the machines where others were read", () => {
    const st = { panel: {}, failed: ["ROG", "box-1"] };
    expect(spend.bannerTitle(st, `ROG, box-1: ${DOWN}`)).toBe(
      "StarFleet Command is down on ROG, box-1",
    );
  });
  it("says it of all where nothing was read", () => {
    expect(spend.bannerTitle({ panel: null, failed: ["ROG"] }, DOWN)).toBe(
      "StarFleet Command is down",
    );
  });
  it("leaves a heading that names them already", () => {
    const err = `mac: not authorised; rog: ${DOWN}`;
    expect(spend.bannerTitle({ panel: {}, failed: ["mac", "rog"] }, err)).toBe(
      spend.spendErrorTitle(err),
    );
  });
});

describe("today's routed requests", () => {
  const total = { input: 0, output: 0 };
  it("an empty day says that only routed requests are counted", () => {
    expect(spend.requestsLine({ ...total, requests: 0 })).toStartWith(
      "0 requests through StarFleet Command · ",
    );
  });
  it("a day with requests reads as before", () => {
    expect(spend.requestsLine({ ...total, requests: 1 })).toStartWith(
      "1 request · ",
    );
  });
});

describe('the "Since" tile', () => {
  const hist = {
    since: "2023-09-18",
    total: { cost_usd: 124 },
    sources: [{ counted: true }],
  };
  it("says which machines it leaves out", () => {
    const x = spend.spendSince({ hist, err: null }, { unread: ["mac"] });
    expect(x.sub).toBe("estimate · 1 source · Mac not counted");
  });
  it("says nothing where every machine was read", () => {
    expect(spend.spendSince({ hist, err: null }, {}).sub).toBe(
      "estimate · 1 source",
    );
  });
});
