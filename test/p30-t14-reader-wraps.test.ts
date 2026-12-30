// Task P30.SS2.SH1.T14: two texts of the whole check of 29 Dec that wrap on two lines, are whole in the picture, and were
// read as a fault. The boxes are the reader's own, from the saved pictures.
import { describe, expect, test } from "bun:test";
import { provePicture, textsInPicture } from "../src/window-check-proof.ts";

const line = (text: string, x: number, y: number, w: number, h: number) => ({
  text,
  x,
  y,
  w,
  h,
  sure: 1,
});
const read = (lines: ReturnType<typeof line>[], texts?: string[]) => ({
  width: 1900,
  height: 986,
  lines,
  texts: texts ?? lines.map((l) => l.text),
});

// Bugs, dark: every box of the note's second line is read with two wrong letters, one of them in its last word.
describe("a second line that the box misreads and another pass reads right", () => {
  const note =
    "Pick the project (on either machine), say what happens and what should happen. It gets a Space Station under that project's Bugs Planet at once, and starts with an Intake: questions, spec and tickets. The fix waits for your go.";
  const top = line(note.slice(0, note.indexOf(" waits")), 115, 93, 1500, 17);
  const under = line("waits for vour do_", 115, 115, 129, 8);
  const cut = (lines: ReturnType<typeof line>[], more: string[]) =>
    textsInPicture(read(lines, [...lines.map((l) => l.text), ...more]), [note])
      .cut;

  test("is not cut", () => {
    expect(cut([top, under], ["waits for your go."])).toEqual([]);
  });

  test("is cut where no pass read the rest, or no line stands under the first", () => {
    expect(cut([top, under], [])).toEqual([note]);
    expect(cut([top], ["waits for your go."])).toEqual([note]);
  });
});

// Dashboard, plain: the row's age "4m" stands between the two lines, and the reader boxed it with the upper one.
describe("a wrapped row with its age beside it", () => {
  const row =
    "#P2.SS1.SH1.T1 Grill, spec and tickets: Fix bug B1: The cart total ignores the delivery cost";
  const upper = line(
    "#P2.SS1.SH1.T1 Grill, spec and tickets: Fix bug 4m",
    292,
    406,
    379,
    33,
  );
  const over = (second: string) =>
    provePicture(read([upper, line(second, 292, 433, 323, 13)]), {
      head: "Dashboard",
      words: [row, "4m"],
      all: [row, "4m"],
    }).wrong.filter((w) => w.includes("lie over each other"));

  test("is one text", () => {
    expect(over("B1: The cart total ignores the delivery cost")).toEqual([]);
  });

  test("another text in that place still lies over it", () => {
    expect(over("Spent this week and this month")).toHaveLength(1);
  });
});
