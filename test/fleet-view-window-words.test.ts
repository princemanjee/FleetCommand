// Task P30.SS2.SH1.T1: the words each part of the window draws, kept for `fleetctl window check`. Only a check's own
// window keeps them (its kept value mp.windowCheck); the owner's window is never touched.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setHomes, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const words: Mod = await import(
  pathToFileURL(joinPath(p, modDir, "words.js")).href
);

/** A stand-in for the runtime's elements: one prototype for all, as there. */
class El {
  kids: unknown[] = [];
  child(x: unknown) {
    this.kids.push(x);
    return this;
  }
  children(xs: unknown[]) {
    this.kids.push(...xs);
    return this;
  }
}
const div = () => new El();

// The window answers into a file of its own Herdr home, never into a kept value: setting one draws every part again,
// and the check must not change what it looks at.
const appHome = mkdtempSync(join(tmpdir(), "fv-words-"));
const file = join(appHome, "mods", "fleet-view", ".gen", "window-words.json");
const said = (): Mod =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
afterAll(() => {
  setHomes({ appHome: null });
  rmSync(appHome, { recursive: true, force: true });
});

beforeEach(() => {
  words.resetWords();
  setHomes({ appHome });
  rmSync(file, { force: true });
  sharedStore.delete("mp.windowCheck");
  sharedStore.delete("mp.words");
});

describe("the words a window draws (window check)", () => {
  it("keeps nothing and changes nothing in a window that is not a check's", async () => {
    const before = El.prototype.child;
    const v = { roleName: "header" };
    words.wordsBegin(v, div);
    div().child("Dashboard");
    words.wordsEnd(v, "header");
    expect(El.prototype.child).toBe(before);
    await words.sayWords("t1");
    expect(said()).toBeUndefined();
    expect(sharedStore.has("mp.words")).toBe(false);
  });

  it("keeps each part's words from its last finished draw, in the order drawn", async () => {
    sharedStore.set("mp.windowCheck", true);
    const head = { roleName: "header" };
    const body = { roleName: "view" };
    words.wordsBegin(head, div);
    div().child("Dashboard").child(div().child("First Mate"));
    words.wordsEnd(head, "header");
    words.wordsBegin(body, div);
    div().children(["3 working", 7, div()]);
    words.wordText("a chat line drawn as markdown");
    words.wordsEnd(body, "view bugs");
    // drawn again: the new words take the old ones' place
    words.wordsBegin(head, div);
    div().child("Bugs");
    words.wordsEnd(head, "header");
    await words.sayWords("t2");
    const got = said();
    expect(got.tag).toBe("t2");
    expect(sharedStore.has("mp.words")).toBe(false); // no kept value is set: that would draw every part again
    expect(got.parts).toEqual([
      { part: "header", words: ["Bugs"], drawing: false },
      {
        part: "view bugs",
        words: ["3 working", "7", "a chat line drawn as markdown"],
        drawing: false,
      },
    ]);
  });

  // P39.SS2.SH2.T8: a lazy list draws its rows after its part's draw has ended, so the check found no row's text.
  it("keeps the words of rows a list draws after the part's draw, once a row", async () => {
    sharedStore.set("mp.windowCheck", true);
    const body = { roleName: "view" };
    words.wordsBegin(body, div);
    div().child("Board");
    const row = words.wordsLater();
    const draw = (key: string, text: string) =>
      row(key, () => div().child(text));
    words.wordsEnd(body, "view project/board");
    draw("sh-1", "Checkout sprint 1");
    draw("sh-2", "Release pipeline");
    draw("sh-1", "Checkout sprint 1"); // the next frame
    div().child("drawn by nobody's part");
    await words.sayWords("t6");
    expect(said().parts[0].words).toEqual([
      "Board",
      "Checkout sprint 1",
      "Release pipeline",
    ]);
  });

  it("says which part began a draw and never finished it", async () => {
    sharedStore.set("mp.windowCheck", true);
    const chat = { roleName: "chat" };
    words.wordsBegin(chat, div);
    div().child("Team chat");
    words.wordsEnd(chat, "chat");
    words.wordsBegin(chat, div);
    div().child("half a");
    // no end: the runtime cut the draw off; another part draws after it
    const head = { roleName: "header" };
    words.wordsBegin(head, div);
    div().child("Dashboard");
    words.wordsEnd(head, "header");
    await words.sayWords("t3");
    const got = said();
    expect(got.parts).toEqual([
      { part: "chat", words: ["Team chat"], drawing: true },
      { part: "header", words: ["Dashboard"], drawing: false },
    ]);
  });

  it("keeps a part's words when another part draws in the middle of its draw", async () => {
    sharedStore.set("mp.windowCheck", true);
    const body = { roleName: "view" };
    const head = { roleName: "header" };
    words.wordsBegin(body, div);
    div().child("Spent today");
    // a kept value set while the page draws makes the header draw at once, inside the page's draw
    words.wordsBegin(head, div);
    div().child("Dashboard");
    words.wordsEnd(head, "header");
    div().child("Agents working");
    words.wordsEnd(body, "view dashboard");
    div().child("after every draw: kept nowhere");
    await words.sayWords("t5");
    expect(said().parts).toEqual([
      {
        part: "view dashboard",
        words: ["Spent today", "Agents working"],
        drawing: false,
      },
      { part: "header", words: ["Dashboard"], drawing: false },
    ]);
  });

  it("says what a part drew that is not words (the grey bars of a part still reading), and what the caller adds", async () => {
    sharedStore.set("mp.windowCheck", true);
    const body = { roleName: "view" };
    words.wordsBegin(body, div);
    div().child("Bugs");
    words.wordMark("skeleton");
    words.wordMark("skeleton");
    words.wordsEnd(body, "view bugs");
    await words.sayWords("t6", { pages: { views: [{ cmd: "bugs" }] } });
    expect(said().parts).toEqual([
      {
        part: "view bugs",
        words: ["Bugs"],
        drawing: false,
        marks: ["skeleton"],
      },
    ]);
    expect(said().pages).toEqual({ views: [{ cmd: "bugs" }] });
    // the next draw has no bars: the mark is gone
    words.wordsBegin(body, div);
    div().child("Bugs");
    words.wordsEnd(body, "view bugs");
    await words.sayWords("t7");
    expect(said().parts).toEqual([
      { part: "view bugs", words: ["Bugs"], drawing: false },
    ]);
    // outside a check's window a mark is nothing
    words.resetWords();
    sharedStore.delete("mp.windowCheck");
    words.wordMark("skeleton");
  });

  it("forgets a part that has gone, such as a closed dialog", async () => {
    sharedStore.set("mp.windowCheck", true);
    const form = { roleName: "form" };
    words.wordsBegin(form, div);
    div().child("Record decision");
    words.wordsEnd(form, "form");
    words.wordsGone(form);
    await words.sayWords("t4");
    expect(said().parts).toEqual([]);
  });
});
