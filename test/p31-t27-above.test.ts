// Task P31.SS1.SH1.T27: the window check holds the order of a page's rows: what is open stands above what is done.
import { describe, expect, test } from "bun:test";
import { pagesFor } from "../src/window-check-pages.ts";
import { type Capture, type PageSpec, provePage } from "../src/window-check.ts";
import { proveNumbers } from "../src/window-check-proof.ts";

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

// A card at the foot of the window is built in one run and not in another: its row begins with "?".
describe("a row that is checked only where it is drawn", () => {
  const prove = (words: string[]) =>
    proveNumbers(
      { part: "view", words },
      {
        truth: { ref: 6 },
        under: {},
        readings: [],
        fixed: [],
        lines: [["?", "Write the notes", "#{ref}"]],
      },
    );

  test("a card that is not drawn says nothing", () => {
    expect(prove(["Other"]).open).toEqual([]);
  });

  test("a card that is drawn has its number compared", () => {
    expect(prove(["Write the notes", "#6"]).right).toBe(1);
    expect(prove(["Write the notes", "#7"]).wrong).toHaveLength(1);
  });
});

// The words of the two cards as the window drew them (run of 31 Dec): both say "decisions" after an "x of y".
describe("each project card's line about what waits is held to its own project", () => {
  const card = (ship: string, of: string, waiting: number) => [
    "Ship",
    ship,
    of,
    `Waiting on you: ${waiting} decisions`,
  ];
  test("both cards are right", () => {
    const rows = pagesFor({ shop: "/s", here: "sample-mac" })
      .find((p) => p.id === "projects")
      ?.lines?.filter((r) => r.some((el) => el.startsWith("Waiting on you")));
    const n = proveNumbers(
      {
        part: "view",
        words: [
          ...card("Intake", "0 of 1", 2),
          ...card("Checkout sprint 1", "2 of 3", 3),
        ],
      },
      {
        truth: {
          "done:P1.SS1.SH1": 2,
          "tasks:P1.SS1.SH1": 3,
          decisionsShop: 3,
          "done:P1.SS1.SH1@sample-site": 0,
          "tasks:P1.SS1.SH1@sample-site": 1,
          decisionsSite: 2,
        },
        readings: [],
        under: {},
        fixed: [],
        lines: rows,
      },
    );
    expect({ wrong: n.wrong, open: n.open }).toEqual({ wrong: [], open: [] });
  });
});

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
