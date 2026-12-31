// Task P31.SS1.SH1.T27: the window check holds the order of a page's rows: what is open stands above what is done.
import { describe, expect, test } from "bun:test";
import { pagesFor } from "../src/window-check-pages.ts";
import { type Capture, type PageSpec, provePage } from "../src/window-check.ts";

const spec = {
  id: "project-plan",
  title: "Plan",
  go: "x",
  above: [["Operations", "Earlier groundwork"]],
} as PageSpec;
const shot = (words: string[]): Capture[] => [
  {
    second: 10,
    picture: "p.png",
    parts: [{ part: "view", words, drawing: false }],
    cut: [],
  },
];
const said = (words: string[]) =>
  provePage(spec, shot(words), {})
    .findings.filter((f) => /above|is not on the page/.test(f.text))
    .map((f) => `${f.level ?? "fault"}: ${f.text}`);

describe("a row that must stand above another", () => {
  test("in that order nothing is said", () => {
    expect(said(["P1.SS2", "Operations", "Earlier groundwork"])).toEqual([]);
  });

  test("the other way round is a fault", () => {
    expect(said(["Earlier groundwork", "Operations"])).toEqual([
      'fault: "Operations" does not stand above "Earlier groundwork"',
    ]);
  });

  test("a row that is not there is a fault", () => {
    expect(said(["Operations"])).toEqual([
      'fault: "Earlier groundwork" is not on the page, so the order of the rows was not seen',
    ]);
  });

  test("the Plan page holds its finished parent below the open ones", () => {
    const plan = pagesFor({ shop: "/s", here: "sample-mac" }).find(
      (p) => p.id === "project-plan",
    );
    expect(plan?.above).toContainEqual(["Operations", "Earlier groundwork"]);
  });
});
