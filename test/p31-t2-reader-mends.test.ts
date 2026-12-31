// Task P31.SS1.SH1.T2: two mends of the window check's picture reader, taken from P30.SS2.SH1.T14 and SH3.T5, so a text
// that is whole in the picture is not said to be cut.
import { describe, expect, test } from "bun:test";
import { secondLook, textsInPicture } from "../src/window-check-proof.ts";

const line = (text: string, x: number, y: number, w: number, h: number) => ({
  text,
  x,
  y,
  w,
  h,
  sure: 1,
});

describe("window check: a whole row the reader boxed in two", () => {
  const below = "commander · claude-code · opus · high";
  const words = [below, "commander · claude-code · sonnet · medium"];
  // As the reader boxed the saved picture of Templates, dark.
  const start = line("commander • claude-code", 305, 616, 153, 8);
  const rest = line("* claude-code • sonnet • medium", 372, 617, 204, 8);
  const cut = (lines: ReturnType<typeof line>[]) =>
    textsInPicture({ width: 1900, height: 1000, lines }, words).cut;

  test("its first box is not the cut start of a text below the window", () => {
    const whole = line(
      "commander • claude-code • sonnet • medium",
      303,
      729,
      273,
      8,
    );
    expect(cut([start, rest, whole])).toEqual([]);
  });
  test("a text that is cut is still seen, alone or with another column beside it", () => {
    expect(cut([start])).toContain(below);
    expect(cut([start, line("check fails", 466, 617, 76, 8)])).toContain(below);
  });
});

describe("window check: a short name read in dots", () => {
  const at = (text: string, y: number) => line(text, 1837, y, 41, 11);
  // Each enlarged reading has a line that ends in dots, as the real ones had, beside what it reads whole.
  const big = (...whole: ReturnType<typeof at>[]) => {
    const lines = [...whole, at("P1.2…", 320)];
    return {
      width: 1900,
      height: 986,
      lines,
      texts: lines.map((l) => l.text),
    };
  };
  const first = { cut: [], covered: [], dotted: ['P1.2… (of "P1.2.1")'] };
  const words = ["P1.2.1", "T1", "P1.2.1", "T2"];

  test("is no cut when an enlarged reading has it whole as often as the page draws it", () => {
    const both = big(at("P1.2.1", 183), at("P1.2.1", 261));
    expect(secondLook(first, words, [both, both]).dotted).toEqual([]);
  });
  test("may be cut when one of the two is read whole nowhere", () => {
    const one = big(at("P1.2.1", 261));
    expect(secondLook(first, words, [one, one]).dotted).toEqual(first.dotted);
  });
});

// The status bar of a project's Settings, 30 Dec (task P31.SS1.SH1.T3): "CPU 23%" stood whole in the picture, and one
// piece of it, read with little trust, gave "CPU 2.......", at one and a half times its size too.
describe("window check: a line the reader hardly trusts, beside a sure one", () => {
  const words = ["1 waiting for orders", "CPU 23%", "RAM 40%", "Disk 50%"];
  const unsure = { ...line("CPU 2.......", 2207, 1367, 118, 30), sure: 0.3 };
  const row =
    "•1 waiting for orders CPU 23%....... RAM 40%...... Disk 50%......";
  const dotted = (lines: ReturnType<typeof line>[]) =>
    textsInPicture(
      { width: 2850, height: 1479, lines, texts: lines.map((l) => l.text) },
      words,
    ).dotted;
  const cut = ['CPU 2… (of "CPU 23%")'];

  test("is no cut where the sure one has the whole text at the same place", () => {
    expect(
      dotted([unsure, line("CPU 23%......", 2207, 1371, 105, 30)]),
    ).toEqual([]);
    // The sure one may be the whole row: where the text stands in it is reckoned from its letters.
    expect(dotted([unsure, line(row, 1967, 1368, 700, 33)])).toEqual([]);
  });
  test("stays a cut where the whole text stands elsewhere, or the cut line is as sure", () => {
    expect(dotted([unsure, line("CPU 23%", 2207, 300, 105, 30)])).toEqual(cut);
    expect(dotted([unsure, line("CPU 23%", 1200, 1368, 105, 30)])).toEqual(cut);
    expect(
      dotted([
        { ...unsure, sure: 1 },
        line("CPU 23%......", 2207, 1371, 105, 30),
      ]),
    ).toEqual(cut);
  });
});
