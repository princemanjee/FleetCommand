// Task P30.SS2.SH1.T23: on 30 Dec the window check said of the Dashboard "texts lie over each other in the picture" in 4
// of 5 runs, with nothing over anything. A row's age stands halfway between the two lines of its text, so the reader
// boxes it with the upper line, and that tall box touches the lower one. The two lines were known as one text only where
// every letter was read right; the age read as a word ("1m" as "im") or two wrong letters in a line made them two.
// The boxes below are the reader's own, from the saved pictures of those runs.
import { describe, expect, test } from "bun:test";
import { provePicture, type ReadLine } from "../src/window-check-proof.ts";

const line = (
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
): ReadLine => ({ text, x, y, w, h, sure: 1 });

const ORDER = "The order page is ready on staging. May I merge it?";
const CART =
  "#P2.SS1.SH1.T1 Grill, spec and tickets: Fix bug B1: The cart total ignores the delivery cost";
const DRAWN = [ORDER, CART, "#P1.SS1.SH1.T1", "Codex · ?"];

const over = (a: ReadLine, b: ReadLine, drawn = [...DRAWN, "1m", "2m"]) =>
  provePicture(
    { width: 1900, height: 986, lines: [a, b], whole: [a, b] },
    { head: "Dashboard", words: drawn, all: drawn },
  ).wrong.filter((w) => w.includes("lie over each other"));

// dd2 and dd3, dashboard-plain-10s-part2.png.
const orderUpper = line(
  "The order page is ready on staging. May im",
  341,
  343,
  329,
  35,
);
const orderLower = line("I merge it?", 342, 372, 85, 14);
// side1 and side2, dashboard-dark-10s-part3.png.
const cartUpper = line(
  "#P2.SS1.SH1.T1 Grill, spec and tickets: Fix bug 2m",
  292,
  406,
  376,
  33,
);
const cartLower = line(
  "B1: The cart total idnores the deliverv cost",
  292,
  436,
  320,
  8,
);

describe("the Dashboard of 30 Dec: one text on two lines, its age beside it", () => {
  test("the age read as a word is still the age", () => {
    expect(over(orderUpper, orderLower)).toEqual([]);
    expect(over(orderLower, orderUpper)).toEqual([]);
  });

  test("a line with two letters read wrongly is still that line", () => {
    expect(over(cartUpper, cartLower)).toEqual([]);
  });
});

describe("a true overlap in the same place is still found", () => {
  test("another text over the lower line", () => {
    expect(
      over(orderUpper, line("Codex is asking", 342, 372, 110, 14)),
    ).toHaveLength(1);
    expect(
      over(cartUpper, line("Spent this week and this month", 292, 436, 320, 8)),
    ).toHaveLength(1);
  });

  test("the lower line of another row's text", () => {
    expect(over(orderUpper, { ...cartLower, x: 342, y: 372 })).toHaveLength(1);
    expect(over(cartUpper, { ...orderLower, x: 292, y: 432 })).toHaveLength(1);
  });

  test("a short lower line with other letters: too short for a wrong one", () => {
    expect(
      over(orderUpper, line("I merged at", 342, 372, 85, 14)),
    ).toHaveLength(1);
  });

  test("a last word that is no age, or an age on a page that draws none", () => {
    expect(
      over({ ...orderUpper, text: `${ORDER.slice(0, 39)} Codex` }, orderLower),
    ).toHaveLength(1);
    expect(over(orderUpper, orderLower, DRAWN)).toHaveLength(1);
  });

  test("the two lines drawn on each other, not one below the other", () => {
    expect(
      over({ ...orderUpper, h: 16 }, { ...orderLower, y: 346 }),
    ).toHaveLength(1);
  });
});
