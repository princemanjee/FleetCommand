// P30.SS2.SH1.T14: the wording notes left on the Spend page by P30.SS2.SH3.T3.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { childrenOf, opsOf } from "../src/screen-check-host.ts";
import { resetSharedStore, setRecordElements } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
let spend: any;

beforeAll(async () => {
  resetSharedStore();
  spend = await import(pathToFileURL(joinPath(p, dir, "spendview.js")).href);
});

const DOWN = "fleetctl spend panel: StarFleet Command is not reachable";

describe("the long total in the bottom line", () => {
  const hist = {
    since: "2026-12-23",
    total: { cost_usd: 15.68 },
    sources: [{ counted: true }],
  };
  it("names the day, as the tile does", () => {
    const h = { hist, err: null };
    expect(spend.spendSince(h, {}).label).toBe("Since 23 Dec 2026");
    expect(spend.moneyLine({ panel: null, err: null }, h)).toContain(
      "~$15.68 SINCE 23 DEC 2026",
    );
  });
});

describe("the four money tiles in a narrow window", () => {
  const T = {
    primary: "#000",
    foreground: "#000",
    muted: "#000",
    dim: "#000",
    border: "#000",
    surface: "#000",
    hover: "#000",
    raised: "#000",
  };
  // Each tile as wide as its amount, the four in two rows where one has no room: an amount broke in the middle
  // ("$2.0" over "0") at 1200 wide with the chat open.
  it("go to a second row rather than break an amount", () => {
    setRecordElements(true);
    const strip = spend.moneyStrip(T, "mp-t", { notify() {} }, { later: true });
    expect(opsOf(strip).map(([n]) => n)).toContain("flex_wrap");
    for (const tile of childrenOf(strip)) {
      const min = opsOf(tile).find(([n]) => n === "min_w");
      expect(Number(min?.[1][0])).toBeGreaterThanOrEqual(200);
    }
    setRecordElements(false);
  });
});

describe("one note from several machines", () => {
  const got = (fleet: string) => ({
    fleet,
    json: {
      total: {},
      sources: [],
      palace_note: "no MemPalace on this machine",
    },
  });
  it("is said once, with the machines it is of", () => {
    const { notes } = spend.mergeHistories([got("local"), got("sample-pc")]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toStartWith("no MemPalace on this machine (");
    expect(notes[0]).toContain("sample-pc");
  });
  it("is left as it is for one machine", () => {
    expect(spend.mergeHistories([got("local")]).notes).toEqual([
      "no MemPalace on this machine",
    ]);
  });
});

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

// The made-up fleet's figures: $2.24 a day in the logs for seven days, and $2.00 through StarFleet Command today.
describe("the week and the month beside what was routed today", () => {
  const days = [23, 24, 25, 26, 27, 28, 29].map((d) => ({
    day: `2026-12-${d}`,
    agents: { claude: { tokens: 1000, costUsd: 2.24 } },
  }));
  const routed = [{ agent: "claude", gateway_tokens: 153_600 }];
  const out = () => [spend.outsideUsage({ days }, routed, "2026-12-29")];
  it("keeps the logs of the days before", () => {
    const week = spend.logSpend(out(), "2026-12-29", "2026-12-23");
    expect(week.costUsd).toBeCloseTo(6 * 2.24);
    const total = { requests: 6, cost_usd: 2 };
    expect(
      spend.spendWeek({
        panel: { total, week: { since: "2026-12-23", total } },
        outsideWeek: week,
      }).value,
    ).toBe("~$15.44");
  });
  it("does not count today's twice", () => {
    expect(spend.logSpend(out(), "2026-12-29").costUsd).toBe(0);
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
