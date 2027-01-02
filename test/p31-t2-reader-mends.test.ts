// Task P31.SS1.SH1.T2: two mends of the window check's picture reader, taken from P30.SS2.SH1.T14 and SH3.T5, so a text
// that is whole in the picture is not said to be cut.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOOK_AGAIN, readMissed } from "../dev/window-check-read.ts";
import { type Capture, type PageSpec, provePage } from "../src/window-check.ts";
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

// Task P32.SS1.SH2.T30. What the whole run of 30 Dec missed on seven of its 111 pictures, all in the dark look: small
// letters the reader could not read at the picture's own size and reads at 1.25 and 1.5 times it, and a clock that had
// ticked on between the picture and the words.
describe("window check: a text the reader missed at the picture's own size", () => {
  // The header of Spacedock: Epics, dark, as the reader gave it at each size.
  const header = "This fleet · Sample Shop plan";
  const read = (k: number, ...lines: ReturnType<typeof line>[]) => ({
    width: 1900 * k,
    height: 986 * k,
    lines,
    texts: lines.map((l) => l.text),
  });
  const own = read(
    1,
    line("sampLe-shop > EDics", 397, 16, 143, 8),
    line("orking inis fleet • sample snop plan", 590, 16, 240, 8),
  );
  const larger = [
    read(
      1.25,
      line("• 2 working This fleet Sample Shop plan", 700, 16, 341, 17),
    ),
    read(
      1.5,
      line("2 working This fleet • Sample Shop plan", 857, 20, 389, 16),
    ),
  ];
  const look = (again: ReturnType<typeof read>[], first = own) =>
    secondLook(
      textsInPicture(first, [header]),
      [header],
      again,
      [],
      [header],
      first,
    );

  test("is found where a larger reading has it whole", () => {
    expect(textsInPicture(own, [header]).unseen).toEqual([header]);
    expect(look(larger).unseen).toEqual([]);
    expect(look([own, larger[1] as typeof own]).unseen).toEqual([]);
  });
  test("stays missed where no larger reading has it, or there is none", () => {
    expect(look([own, own]).unseen).toEqual([header]);
    expect(look([]).unseen).toEqual([header]);
  });
  test("is cut where every larger reading shows its beginning only", () => {
    const cutAt = (k: number) =>
      read(
        k,
        line("This fleet · Sample Sh…", 700 * k, 16 * k, 200 * k, 14 * k),
      );
    const both = look([cutAt(1.25), cutAt(1.5)]);
    expect([both.cut, both.unseen]).toEqual([[header], []]);
    const one = look([cutAt(1.25), own]);
    expect([one.cut, one.unseen]).toEqual([[], [header]]);
  });

  const spec: PageSpec = {
    id: "project-epics",
    title: "Spacedock: Epics",
    go: "x",
    view: "project/epics",
    head: "sample-shop",
  };
  const shot = (again?: (typeof own)[]): Capture => ({
    second: 10,
    picture: "project-epics-dark-10s.png",
    cut: [],
    parts: [
      { part: "header", words: [header], drawing: false },
      { part: "view project/epics", words: [], drawing: false },
    ],
    read: own,
    ...(again === undefined ? {} : { again }),
  });
  const said = (c: Capture) =>
    provePage(spec, [c], {})
      .findings.filter((f) => f.part === "reader")
      .map((f) => f.detail);
  test("the page says it only when the larger readings miss it too", () => {
    expect(said(shot())).toEqual([`the header: "${header}"`]);
    expect(said(shot([own, own]))).toEqual([`the header: "${header}"`]);
    expect(said(shot(larger))).toEqual([]);
  });

  test("its picture is read again at the larger sizes, with the further parts of its page, and no other is", async () => {
    const asked: string[] = [];
    const reader = (fails?: number) => ({
      read: async (files: string[], scale = 1) => {
        asked.push(...files.map((f) => `${f} ${scale}`));
        return new Map(
          scale === fails
            ? []
            : files.map((f) => [
                f,
                larger[LOOK_AGAIN.indexOf(scale)] as typeof own,
              ]),
        );
      },
    });
    const missed: Capture = {
      ...shot(),
      rest: [{ picture: "part2.png", words: [], read: own }],
    };
    const whole: Capture = {
      ...shot(),
      picture: "other.png",
      read: larger[0] as typeof own,
    };
    const shots = [missed, whole].map((capture) => ({ spec, capture }));
    expect(await readMissed(reader(), (p) => p, shots)).toEqual([
      "project-epics-dark-10s.png",
      "part2.png",
    ]);
    expect(asked).toEqual([
      "project-epics-dark-10s.png 1.25",
      "part2.png 1.25",
      "project-epics-dark-10s.png 1.5",
      "part2.png 1.5",
    ]);
    expect(said(missed)).toEqual([]);
    expect(missed.rest?.[0]?.again).toEqual(larger);
    expect(whole.again).toBeUndefined();
    // A size that could not be read leaves no second look.
    const half = shot();
    await readMissed(reader(1.5), (p) => p, [{ spec, capture: half }]);
    expect(half.again).toBeUndefined();
  });
});

describe("window check: a clock that ticked on between the picture and the words", () => {
  const words = ["read Mac 22:20:03 · PC 22:20:03"];
  const unseen = (text: string) => {
    const lines = [line(text, 88, 490, 209, 14)];
    return textsInPicture(
      { width: 1900, height: 986, lines, texts: [text] },
      words,
    ).unseen;
  };
  test("is the same text, up to a minute apart", () => {
    expect(unseen("read Mac 22:19:57 • PC 22:19:57")).toEqual([]);
    expect(unseen("read Mac 22:20:59 • PC 22:20:59")).toEqual([]);
  });
  test("is another text with a time further off, or other words", () => {
    expect(unseen("read Mac 19:47:31 • PC 19:47:31")).toEqual(words);
    expect(unseen("seen Box 22:19:57 • PC 22:19:57")).toEqual(words);
  });
});

test("window check: the known faults hold no line for the reader", () => {
  const list = JSON.parse(
    readFileSync(
      join(import.meta.dir, "..", "dev", "window-check-known-faults.json"),
      "utf8",
    ),
  ) as { part: string }[];
  expect(list.filter((l) => l.part === "reader")).toEqual([]);
});

describe("window check: a part of the header's line that is left out whole", () => {
  const spec: PageSpec = {
    id: "project-prs",
    title: "Spacedock: PRs",
    go: "x",
    view: "project/prs",
    head: "sample-shop",
  };
  const said = (words: string[], drawn: string[]) => {
    const lines = drawn.map((w, i) => line(w, 100 + 300 * i, 16, 200, 14));
    const shot: Capture = {
      second: 10,
      picture: "project-prs-10s.png",
      cut: [],
      parts: [
        { part: "header", words, drawing: false },
        { part: "view project/prs", words: [], drawing: false },
      ],
      read: {
        width: 1900,
        height: 986,
        lines,
        texts: lines.map((l) => l.text),
      },
    };
    return provePage(spec, [shot], {})
      .findings.filter((f) => f.part === "reader")
      .map((f) => f.detail);
  };
  const words = ["This fleet", "· Sample Shop plan"];

  test("is not looked for in the picture", () => {
    expect(said(words, ["This fleet"])).toEqual([]);
  });

  test("any other header text the picture does not show stays not proven", () => {
    expect(said(words, [])).toEqual(['the header: "This fleet"']);
    expect(said([...words, "2 working"], ["This fleet"])).toEqual([
      'the header: "2 working"',
    ]);
  });
});
