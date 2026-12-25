// Task P30.SS2.SH1.T1: the words each part of the window draws, kept for `fleetctl window check`. Only a check's own
// window keeps them (its kept value mp.windowCheck); the owner's window is never touched.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { sharedStore } from "./herdr-mod-mock.ts";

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

beforeEach(() => {
  words.resetWords();
  sharedStore.delete("mp.windowCheck");
  sharedStore.delete("mp.words");
});

describe("the words a window draws (window check)", () => {
  it("keeps nothing and changes nothing in a window that is not a check's", () => {
    const before = El.prototype.child;
    const v = { roleName: "header" };
    words.wordsBegin(v, div);
    div().child("Dashboard");
    words.wordsEnd(v, "header");
    expect(El.prototype.child).toBe(before);
    words.sayWords("t1");
    expect(sharedStore.get("mp.words")).toBeUndefined();
  });

  it("keeps each part's words from its last finished draw, in the order drawn", () => {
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
    words.sayWords("t2");
    const said = sharedStore.get("mp.words") as Mod;
    expect(said.tag).toBe("t2");
    expect(said.parts).toEqual([
      { part: "header", words: ["Bugs"], drawing: false },
      {
        part: "view bugs",
        words: ["3 working", "7", "a chat line drawn as markdown"],
        drawing: false,
      },
    ]);
  });

  it("says which part began a draw and never finished it", () => {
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
    words.sayWords("t3");
    const said = sharedStore.get("mp.words") as Mod;
    expect(said.parts).toEqual([
      { part: "chat", words: ["Team chat"], drawing: true },
      { part: "header", words: ["Dashboard"], drawing: false },
    ]);
  });

  it("keeps a part's words when another part draws in the middle of its draw", () => {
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
    words.sayWords("t5");
    expect((sharedStore.get("mp.words") as Mod).parts).toEqual([
      {
        part: "view dashboard",
        words: ["Spent today", "Agents working"],
        drawing: false,
      },
      { part: "header", words: ["Dashboard"], drawing: false },
    ]);
  });

  it("forgets a part that has gone, such as a closed dialog", () => {
    sharedStore.set("mp.windowCheck", true);
    const form = { roleName: "form" };
    words.wordsBegin(form, div);
    div().child("Record decision");
    words.wordsEnd(form, "form");
    words.wordsGone(form);
    words.sayWords("t4");
    expect((sharedStore.get("mp.words") as Mod).parts).toEqual([]);
  });
});
