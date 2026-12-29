// Two rules of the window check's picture reading (task P30.SS2.SH6.T1): a cut that is in the picture stays a finding,
// and the words of a line at its piece's edge are in the picture.
import { describe, expect, test } from "bun:test";
import {
  mergeRead,
  provePicture,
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

describe("a row the reader stopped half way along", () => {
  const row = "admiral · claude-code · opus · high";
  const every = [row, "admiral", "admiral · claude-code · opus · medium"];
  const half = (k: number) =>
    read([line("admiral • claude-code", 455, 225, 180)], k);
  const after = (again: ReturnType<typeof read>) => {
    const one = half(1);
    return secondLook(
      textsInPicture(one, [row], [], every),
      [row],
      [half(1.25), again],
      [],
      every,
      one,
    ).cut;
  };

  test("is whole when one size reads all of it at its place", () => {
    expect(after(read([line(row, 455, 225, 370)], 1.5))).toEqual([]);
  });

  test("is cut when the whole row is read somewhere else", () => {
    expect(after(read([line(row, 455, 600, 370)], 1.5))).toEqual([row]);
  });

  test("is cut when another text that begins the same is read there", () => {
    const other = "admiral · claude-code · opus · medium";
    expect(after(read([line(other, 455, 225, 390)], 1.5))).toEqual([row]);
  });
});

describe("a wrapped text at the page's bottom edge", () => {
  const text =
    'skill "mattpocock-skills:grilling" (named by template admiral) not found in the plugin cache or the synced plugin folder on machine sample-mac';
  const first =
    'skill "mattpocock-skills:grilling" (named by template admiral) not found in the plugin cache or the synced';
  const words = [text, "Check fails", "Templates"];
  const said = (y: number) => {
    const picture = {
      ...read([
        line("Templates", 380, 20, 80),
        line("Check fails", 680, y - 24, 90),
        line(first, 684, y, 760),
      ]),
      foot: 956,
    };
    return provePicture(picture, {
      words,
      all: words,
      head: "Templates",
    }).wrong.join(" ");
  };

  test("is further down than the window shows, not cut", () => {
    expect(said(936)).not.toContain("cut off");
  });

  test("is cut in the middle of the page", () => {
    expect(said(500)).toContain("cut off");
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

  // The planted text over another, as the reader read it (run ready4, the 1 s picture): the row's beginning is under
  // the title, and a piece's edge line read the one word "Never" by itself.
  test("does not hide a covered text", () => {
    const row = "Never deploy to staging without a passing check.";
    const at = (
      pass: string,
      text: string,
      [x, y, w, h]: [number, number, number, number],
      [tx, ty, tw, th]: [number, number, number, number],
    ) => ({ pass, text, x, y, w, h, tx, ty, tw, th, sure: 1 });
    const over = mergeRead({
      width: 1900,
      height: 986,
      lines: [
        at(
          "whole",
          "Nevstageplor te staging without a passing check.",
          [1060, 138, 348, 32],
          [0, 0, 1900, 986],
        ),
        at(
          "half",
          "Nevstagepg rote staging without a passing check.",
          [1056, 136, 352, 27],
          [800, 0, 1100, 200],
        ),
        at(
          "band",
          "Neverageploy to staging without a passing check.",
          [1056, 135, 352, 46],
          [0, 140, 1900, 200],
        ),
        at("half", "Never", [1058, 140, 39, 25], [0, 140, 1100, 200]),
        at(
          "half",
          "Never gaptoy to staging without a passing check.",
          [1055, 136, 354, 44],
          [800, 140, 1100, 200],
        ),
      ],
    });
    expect(textsInPicture(over, [row], [], [row]).covered).toEqual([row]);
  });

  test("does not show words it did not read", () => {
    const words = ["The courier's date is read on the order page"];
    expect(textsInPicture(atEdge, words, [], words).unseen).toEqual(words);
  });
});
