// Two rules of the window check's picture reading (task P30.SS2.SH6.T1): a cut that is in the picture stays a finding,
// and the words of a line at its piece's edge are in the picture.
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
  h: 14,
  sure: 1,
});
const read = (lines: ReturnType<typeof line>[], k = 1) =>
  mergeRead({
    width: 1900 * k,
    height: 986 * k,
    lines: lines.map((l) => ({
      ...l,
      x: l.x * k,
      y: l.y * k,
      w: l.w * k,
      h: l.h * k,
    })),
  });

describe("a text cut by its box with no dots", () => {
  // The fault the check puts into itself: a title cut two letters short.
  test("is cut when every size reads it two letters short", () => {
    const title = "Staging rule";
    const cutTitle = (k: number) =>
      read([line("= Staging ru", 1061, 140, 98)], k);
    const one = cutTitle(1);
    const t = textsInPicture(one, [title], [], [title]);
    expect(t.cut).toEqual([title]);
    expect(
      secondLook(t, [title], [cutTitle(1.25), cutTitle(1.5)], [], [title]).cut,
    ).toEqual([title]);
  });
});

describe("a line at its piece's edge", () => {
  const atEdge = mergeRead({
    width: 1900,
    height: 986,
    lines: [
      {
        ...line("May I renew the staging certificate?", 803, 280, 300),
        pass: "band",
        tx: 0,
        ty: 140,
        tw: 1900,
        th: 154,
      },
    ],
  });

  test("shows the words it read", () => {
    const words = ["May I renew the staging certificate?"];
    expect(textsInPicture(atEdge, words, [], words).unseen).toEqual([]);
  });

  test("does not show words it did not read", () => {
    const words = ["The courier's date is read on the order page"];
    expect(textsInPicture(atEdge, words, [], words).unseen).toEqual(words);
  });
});
