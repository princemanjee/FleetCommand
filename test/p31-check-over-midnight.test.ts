import { describe, expect, test } from "bun:test";
import { madeFacts, pagesFor } from "../src/window-check-pages.ts";

/** The day headings of the Activity page and the number the check expects under each, at one local time. */
function daysAt(h: number, m: number) {
  const now = new Date(2026, 11, 31, h, m);
  const facts = madeFacts(now);
  const page = pagesFor({ shop: "sample-shop", here: "sample-mac", now }).find(
    (p) => p.id === "project-activity",
  );
  const days = (page?.lines ?? [])
    .filter((l) => l[0] === "Today" || l[0] === "Yesterday")
    .map((l) => [l[0], facts[String(l[1]).replace(/^\{(.*)\} runs$/, "$1")]]);
  return { days: Object.fromEntries(days), all: facts["made:runs"] };
}

describe("the window check knows each day's runs on both sides of midnight", () => {
  for (const [h, m, days] of [
    [23, 50, { Today: 8 }],
    [0, 5, { Today: 5, Yesterday: 3 }],
    [1, 30, { Today: 7, Yesterday: 1 }],
    [2, 40, { Today: 8 }],
  ] as const)
    test(`at ${h}:${m}`, () => {
      const got = daysAt(h, m);
      expect(got.days).toEqual(days);
      expect(
        Object.values(days).reduce((a: number, b: number) => a + b, 0),
      ).toBe(Number(got.all));
    });
});
