// Task P30.SS2.SH1.T11: a page longer than the window is read in parts. The readings are the Mac text reader's own, of
// a saved picture of the Board (whole run of 29 Dec 2026, plain look) cut into two views as a shorter window shows them:
// "first" from the page's top, "second" scrolled 360 pixels, "far" scrolled so far that a piece between is in neither.
import { describe, expect, test } from "bun:test";
import {
  LOOK_AGAIN,
  type Reader,
  readParts,
  takeParts,
} from "../dev/window-check-read.ts";
import { pagesFor } from "../src/window-check-pages.ts";
import type { Read } from "../src/window-check-proof.ts";
import {
  isLongPage,
  LONG_PAGES,
  movedBy,
  type PagePart,
  proveWhole,
  type View,
} from "../src/window-check-whole.ts";
import board from "./fixtures/window-check-whole-board.json" with {
  type: "json",
};

type Name = "first" | "second" | "far";
/** One view; `change` gives a line other words, or takes it away with "". */
const view = (
  name: Name,
  change: Record<string, string> = {},
  words: string[] = board.words,
): View => {
  const { width, height } = board[name];
  const lines = (from: "lines" | "whole") =>
    (board[name][from] as [string, number, number, number, number][]).map(
      ([text, x, y, w, h]) => {
        const hit = Object.keys(change).find((k) => text.includes(k));
        return {
          text: hit === undefined ? text : text.replace(hit, change[hit] ?? ""),
          x,
          y,
          w,
          h,
          sure: 1,
        };
      },
    );
  const texts = [...lines("lines"), ...lines("whole")].map((l) => l.text);
  const read: Read = {
    width,
    height,
    lines: lines("lines"),
    // One reading's own lines: two of them on each other are two texts on each other.
    whole: lines("whole"),
    texts,
    inner: texts,
  };
  const keep = (l: { x: number; y: number }) =>
    l.y < 0.955 * height && l.x < 0.79 * width;
  return {
    read,
    place: {
      ...read,
      lines: read.lines.filter(keep),
      whole: (read.whole ?? []).filter(keep),
      foot: 0.955 * height,
    },
    words,
  };
};
const prove = (...views: View[]) =>
  proveWhole(views, { head: "Board", all: board.words });
const notShown = /does not show every text/;

describe("a page read in parts", () => {
  test("the first picture alone leaves the texts further down not proven", () => {
    const p = prove(view("first"));
    expect(p.open.some((s) => notShown.test(s))).toBe(true);
  });
  test("with the second one every text is shown, and nothing is said that is not so", () => {
    const p = prove(view("first"), view("second"));
    expect({ wrong: p.wrong, open: p.open, missed: p.missed }).toEqual({
      wrong: [],
      open: [],
      missed: undefined,
    });
    expect(p.proven).toContain(
      "the pictures of the page's 2 parts show 56 of its 56 texts",
    );
  });
  test("a text cut in the further part is red", () => {
    const p = prove(
      view("first"),
      view("second", { "Draft the steps": "Draft the st" }),
    );
    expect(p.wrong.join()).toContain(
      'only its beginning is shown: "Draft the steps"',
    );
  });
  test("a text whose beginning is covered in the further part is red", () => {
    const p = prove(
      view("first"),
      view("second", { "Nightly package": "Xqzkw##package" }),
    );
    expect(p.wrong.join()).toContain(
      'its beginning is covered: "Nightly package report"',
    );
  });
  test("texts in no part of a page read to its end are named, as covered, crushed or off its side", () => {
    const gone = {
      "Draft the steps": "",
      "Nightly package report": "",
      "Build script for staging": "",
    };
    const p = prove(view("first", gone), view("second", gone));
    const said = p.open.find((s) => notShown.test(s)) as string;
    expect(p.details[said]).toContain('3: "Build script for staging"');
    expect(p.details[said]).toContain("from its top to its bottom");
  });
  test("where the parts do not meet, that is said and no text is blamed", () => {
    const gone = { "Draft the steps": "" };
    const p = prove(view("first"), view("far", gone));
    const said = p.open.find((s) => notShown.test(s)) as string;
    expect(p.details[said]).toContain("do not meet");
  });
  test("a page that did not move says so", () => {
    const p = prove(view("first"), view("first"));
    const said = p.open.find((s) => notShown.test(s)) as string;
    expect(p.details[said]).toContain("did not move");
  });
  test("a text only the further part drew is judged too", () => {
    const more = [...board.words, "A row drawn after the scroll", "Two more"];
    const p = prove(
      view("first"),
      view("second", {}, [...more, "And a third one here"]),
    );
    const said = p.open.find((s) => notShown.test(s)) as string;
    expect(p.details[said]).toContain("A row drawn after the scroll");
  });
  test("how far the page moved is read from texts that stand once", () => {
    const at = (n: Name) => view(n).place;
    expect(movedBy(at("first"), at("second"))).toBeWithin(355, 366);
    expect(movedBy(at("first"), at("first"))).toBe(0);
    expect(movedBy(at("first"), at("far"))).toBeUndefined();
  });
});

describe("the parts are taken and read", () => {
  test("scrolled down, drawn once, taken, and back at the top", async () => {
    const did: string[] = [];
    const parts = await takeParts({
      picture: "dashboard-10s.png",
      run: (c) => did.push(c),
      draw: () => did.push("draw"),
      take: async (picture) => {
        did.push(picture);
        return { picture, parts: [{ part: "view dashboard", words: ["A"] }] };
      },
      sleep: async () => {},
    });
    expect(did).toEqual([
      "fleet-view.page:bottom",
      "draw",
      "dashboard-10s-part2.png",
      "fleet-view.page:top",
      "draw",
    ]);
    expect(parts).toEqual([
      { picture: "dashboard-10s-part2.png", words: ["A"] },
    ]);
  });
  test("a page with no first picture is not scrolled, and a withheld part is left out", async () => {
    const did: string[] = [];
    const o = {
      run: (c: string) => did.push(c),
      draw: () => {},
      take: async () => ({ picture: "", parts: [] }),
      sleep: async () => {},
    };
    expect(await takeParts({ ...o, picture: "" })).toEqual([]);
    expect(did).toEqual([]);
    expect(await takeParts({ ...o, picture: "a.png" })).toEqual([]);
  });
  test("only a doubtful part is read at the other sizes, and one with no answer is named", async () => {
    const asked: string[] = [];
    const reading = view("second").read;
    const reader: Reader = {
      read: async (files, scale = 1) => {
        for (const f of files) asked.push(`${f}@${scale}`);
        return new Map<string, Read>(
          files.filter((f) => !f.includes("lost")).map((f) => [f, reading]),
        );
      },
    };
    const part = (picture: string): PagePart => ({ picture, words: [] });
    const [plain, doubt, lost] = [part("a"), part("b"), part("lost")];
    const failed = await readParts(reader, (p) => `/${p}`, [
      { part: plain, doubtful: () => false },
      { part: doubt, doubtful: () => true },
      { part: lost, doubtful: () => true },
    ]);
    expect(failed).toEqual(["lost"]);
    expect(asked).toEqual([
      "/a@1",
      "/b@1",
      "/lost@1",
      ...LOOK_AGAIN.map((k) => `/b@${k}`),
    ]);
    expect([plain.again, doubt.again?.length]).toEqual([
      undefined,
      LOOK_AGAIN.length,
    ]);
  });
});

describe("which pages", () => {
  const pages = pagesFor({ shop: "sample-shop", here: "sample-mac" });
  test("every long page is a page of the check, in each look", () => {
    for (const id of LONG_PAGES)
      expect(pages.some((p) => p.id === id)).toBe(true);
    expect(isLongPage("dashboard@dark")).toBe(true);
    expect(isLongPage("project-tasks")).toBe(false);
  });
  test("the Tasks page's closed list of agents is not looked for in its picture", () => {
    const hidden = pages.find((p) => p.id === "project-tasks")?.hidden ?? [];
    for (const name of [
      "All agents",
      "builder",
      "cmd-p1.ss1.sh1.t1",
      "cmd-p1.ss1.sh1.t2",
      "cmd-p1.ss1.sh1.t3",
      "cmd-p1.ss2.sh1.t1",
      "cmd-p1.ss2.sh1.t2",
      "cmd-p1.ss2.sh1.t3",
    ])
      expect(hidden).toContain(name);
  });
});
