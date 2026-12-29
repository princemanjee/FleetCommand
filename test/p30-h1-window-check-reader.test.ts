// Two ways the window check misread its own pictures (bundle 1, 29 Dec). Each has its opposite beside it: a text that
// is really cut must still be said to be.
import { describe, expect, test } from "bun:test";
import {
  mergeRead,
  secondLook,
  textsInPicture,
} from "../src/window-check-proof.ts";

const line = (text: string, x: number, y: number, w: number) => ({
  text,
  x,
  y,
  w,
  h: 12,
  sure: 1,
});
const read = (lines: ReturnType<typeof line>[], k = 1) => ({
  width: 1900 * k,
  height: 986 * k,
  lines,
  texts: lines.map((l) => l.text),
});

describe("a row the reader stopped half way along", () => {
  const row = "admiral · claude-code · opus · high";
  // The template's name stands over the row: a text of its own, not the start of the row.
  const first = read([
    line("admiral", 303, 129, 52),
    line("admiral · claude-code", 303, 150, 143),
  ]);
  const every = [row, "admiral"];
  const look = (again: ReturnType<typeof read>[]) =>
    secondLook(textsInPicture(first, [row]), [row], again, [], every, first)
      .cut;
  const half = read([line("admiral · claude-code", 379, 187, 179)], 1.25);

  test("is whole when one size reads all of it at the same place", () => {
    const whole = read([line(row, 455, 225, 351)], 1.5);
    expect(look([half, whole])).toEqual([]);
  });

  test("is cut when no size reads more of it there", () => {
    const still = read([line("admiral · claude-code", 455, 225, 215)], 1.5);
    expect(look([half, still])).toEqual([row]);
  });

  test("is another row's when that whole row is read there", () => {
    const other = "admiral · claude-code · opus · medium";
    const whole = read([line(other, 455, 225, 372)], 1.5);
    const cut = secondLook(
      textsInPicture(first, [row]),
      [row],
      [half, whole],
      [],
      [...every, other],
      first,
    ).cut;
    expect(cut).toEqual([]);
  });

  test("is cut though the same words stand whole somewhere else", () => {
    const elsewhere = read([line(row, 455, 700, 351)], 1.5);
    expect(look([half, elsewhere])).toEqual([row]);
  });
});

describe("a line that ends at the edge of the reader's piece", () => {
  const text = "To you: The certificate ends on Friday. May I renew it?";
  // It starts 3 px right of the right half's left edge, so it is no whole line of that piece.
  const piece = (said: string) => ({
    ...line(said, 803, 280, 535),
    pass: "half",
    tx: 800,
    ty: 140,
    tw: 1100,
    th: 200,
  });
  const seen = (said: string) =>
    textsInPicture(
      mergeRead({ width: 1900, height: 986, lines: [piece(said)] }),
      [text],
    );

  test("still shows the words that piece read", () => {
    expect(seen(text).unseen).toEqual([]);
  });

  test("does not show words it did not read", () => {
    expect(seen("To you: The certificate ends on").unseen).toEqual([text]);
  });
});
