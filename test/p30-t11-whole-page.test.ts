// Task P30.SS2.SH1.T11: a page longer than the window is read in parts. The readings are the Mac text reader's own, of
// a saved picture of the Board (whole run of 29 Dec 2026, plain look) cut into two views as a shorter window shows them:
// "first" from the page's top, "second" scrolled 360 pixels, "far" scrolled so far that a piece between is in neither.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
  isWidePage,
  LONG_PAGES,
  movedBy,
  type PagePart,
  proveWhole,
  type View,
  WIDE_PAGES,
} from "../src/window-check-whole.ts";
import board from "./fixtures/window-check-whole-board.json" with {
  type: "json",
};
import { resetSharedStore, setRecordElements } from "./herdr-mod-mock.ts";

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
  // Task P31.SS1.SH1.T27: the header does not scroll, and the first picture has judged it. One reading of a further part
  // that missed it made "the picture is of another page" of a page whose every picture shows its name.
  test("a header the reader missed in a further part says nothing of the page", () => {
    const p = prove(view("first"), view("second", { Board: "" }));
    expect(p.wrong.filter((w) => w.includes("another page"))).toEqual([]);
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
  test("the middle picture closes the gap between the first and the last", () => {
    const ends = prove(view("first"), view("far"));
    expect(ends.proven.join()).toContain("2 parts show 54 of its 56 texts");
    const all = prove(view("first"), view("second"), view("far"));
    expect([all.wrong, all.open]).toEqual([[], []]);
    expect(all.proven).toContain(
      "the pictures of the page's 3 parts show 56 of its 56 texts",
    );
    // A text that is in none of the three is now one of a page read whole.
    const gone = {
      "Draft the steps": "",
      "Nightly package report": "",
      "Build script for staging": "",
    };
    const p = prove(
      view("first", gone),
      view("second", gone),
      view("far", gone),
    );
    const said = p.open.find((s) => notShown.test(s)) as string;
    expect(p.details[said]).toContain("from its top to its bottom");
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
      "fleet-view.page:middle",
      "draw",
      "dashboard-10s-part2.png",
      "fleet-view.page:bottom",
      "draw",
      "dashboard-10s-part3.png",
      "fleet-view.page:top",
      "draw",
    ]);
    expect(parts).toEqual([
      { picture: "dashboard-10s-part2.png", words: ["A"] },
      { picture: "dashboard-10s-part3.png", words: ["A"] },
    ]);
  });
  test("a page with a part wider than its place has one more picture, with the chat folded", async () => {
    const did: string[] = [];
    const o = {
      picture: "project-plan-10s.png",
      run: (c: string) => did.push(c),
      draw: () => {},
      take: async (picture: string) => ({
        picture,
        parts: [{ part: "view project/plan", words: ["Done"] }],
      }),
      sleep: async () => {},
    };
    const chat = (there: boolean) => async (to: "fold" | "open") => {
      did.push(`chat ${to}`);
      return there;
    };
    const parts = await takeParts({ ...o, chat: chat(true) });
    expect(did.slice(-3)).toEqual([
      "chat fold",
      "chat open",
      "fleet-view.page:top",
    ]);
    expect(parts.at(-1)).toEqual({
      picture: "project-plan-10s-part4.png",
      words: ["Done"],
      wide: true,
    });
    // The chat could not be folded: no picture that says the same again.
    did.length = 0;
    expect(await takeParts({ ...o, chat: chat(false) })).toHaveLength(2);
    expect(did).not.toContain("chat open");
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

describe("page:middle", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  type Any = any;
  const load = (file: string): Promise<Any> =>
    import(
      pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file))
        .href
    );
  afterEach(() => {
    setRecordElements(false);
    resetSharedStore();
  });
  /** The page drawn `times` times, `all` pixels long in a window that shows 800: what was scrolled to, and its children. */
  const drawn = async (all: number, times = 1) => {
    const { Workspace } = await load("workspace.js");
    const { runCommand } = await load("palette.js");
    const asked: number[] = [];
    const ws = {
      pageScroll: {
        scroll_to_item: (i: number) => asked.push(i),
        content_size: () => ({ height: all }),
        viewport_size: () => ({ height: 800 }),
      },
      pageBand: () => null,
    };
    runCommand("page:middle");
    setRecordElements(true);
    const kids = (el: Any): Any[] =>
      (el?.__ops ?? [])
        .filter(([name]: [string]) => name === "child")
        .map(([, args]: [string, unknown[]]) => args[0]);
    const area = (el: Any): Any =>
      kids(el).includes("body") ? el : kids(el).map(area).find(Boolean);
    const draws = Array.from({ length: times }, () =>
      kids(area(Workspace.prototype.pageArea.call(ws, "body"))),
    );
    return { asked, draws };
  };
  const op = (el: Any, name: string) =>
    el.__ops.find(([n]: [string]) => n === name)?.[1][0];

  test("scrolls to a mark as high as the window, in the middle of the page, once", async () => {
    const { asked, draws } = await drawn(2000, 2);
    expect(asked).toEqual([3]);
    const mark = draws[0]?.[3];
    expect([op(mark, "top"), op(mark, "h")]).toEqual([600, 800]);
    // The next draw has the page's own three children again.
    expect(draws[1]).toHaveLength(3);
  });
  test("leaves a page that fits the window where it is", async () => {
    const { asked, draws } = await drawn(700);
    expect(asked).toEqual([]);
    expect(draws[0]).toHaveLength(3);
  });
});

describe("which pages", () => {
  const pages = pagesFor({ shop: "sample-shop", here: "sample-mac" });
  test("every long page is a page of the check, in each look", () => {
    for (const id of LONG_PAGES)
      expect(pages.some((p) => p.id === id)).toBe(true);
    for (const id of WIDE_PAGES) expect(LONG_PAGES.has(id)).toBe(true);
    expect(isLongPage("dashboard@dark")).toBe(true);
    expect(isLongPage("limits@lcars")).toBe(true); // its model rows (task P31.SS1.SH1.T26)
    expect(isLongPage("project-tasks")).toBe(false);
    expect(isWidePage("project-plan@dark")).toBe(true);
    expect(isWidePage("project-board")).toBe(false);
  });
  test("the Activity page's closed list of agents is not looked for either", () => {
    const p = pages.find((x) => x.id === "project-activity");
    expect(p?.hidden).toEqual(["All agents"]);
  });
  test("the picture of the wider page says nothing of how far the page moved down", () => {
    const gone = {
      "Draft the steps": "",
      "Nightly package report": "",
      "Build script for staging": "",
    };
    const how = (last: View) => {
      const p = prove(view("second", gone), view("far", gone), last);
      return p.details[p.open.find((s) => notShown.test(s)) as string];
    };
    expect(how(view("first", gone))).toContain("do not meet");
    expect(how({ ...view("first", gone), wide: true })).toContain(
      "from its top to its bottom",
    );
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
