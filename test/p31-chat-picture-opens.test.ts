// Task P31.SS1.SH1.T33: a click on a picture in the chat opens it whole. In the window when the engine can draw the
// original (a file under the app's folder), else in the computer's own picture viewer; a file that is gone or lies on
// another machine is said so in a line; a click or Escape closes it. The files, paths and names here are made up.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { walk } from "../src/screen-check-host.ts";
import {
  keepModState,
  setExecHandler,
  setRecordElements,
  setHomes,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const { Chat, picturePath } = await load("chat.js");
const putBack = keepModState();
afterAll(() => putBack());

let ran: string[][] = [];
beforeEach(() => {
  ran = [];
  setHomes({ home: "/srv/pictures/home", appHome: "/srv/pictures/app" });
  setExecHandler(async (cmd: string, args?: string[]) => {
    ran.push([cmd, ...(args ?? [])]);
    return { code: 0, stdout: "", stderr: "" };
  });
});

const pic = (path: string) => ({
  name: "shot.png",
  path,
  size: 2048,
  image: true,
  id: "20261230-120000-abcdef01",
});
function panel(there: boolean) {
  const c: Any = Object.create(Chat.prototype);
  Object.assign(c, { thumbs: new Map(), picNote: null });
  c.fileThere = async () => there;
  const cx: Any = { notify() {}, focus_handle: () => ({ focus() {} }) };
  return { c, cx };
}
const opsOf = (e: Any) => (e.__ops as [string, Any[]][]).map(([n]) => n);
const chip = (c: Any, f: Any, remove: Any = null) => {
  setRecordElements(true);
  try {
    return c.fileChip(
      new Proxy({}, { get: () => "#888" }),
      "mp-c-f-0-0",
      f,
      remove,
    );
  } finally {
    setRecordElements(false);
  }
};

describe("a picture's box in the chat", () => {
  it("is clickable and shows the hand pointer", () => {
    const { c } = panel(true);
    const ops = opsOf(chip(c, pic("/x/shot.png")));
    expect(ops).toContain("on_click");
    expect(ops).toContain("cursor_pointer");
  });

  it("a press on a staged picture's x only removes it: the click is stopped there", () => {
    const { c } = panel(true);
    const gone: string[] = [];
    const el = chip(c, pic("/x/shot.png"), () => gone.push("x"));
    const cross = walk(el).find((e) =>
      (e as Any).__ops.some(
        ([n, a]: [string, Any[]]) =>
          n === "tooltip" && a[0] === "Remove shot.png",
      ),
    ) as Any;
    expect(cross).toBeDefined();
    const press = cross.__ops.find(([n]: [string]) => n === "on_click")[1][0];
    const stopped: string[] = [];
    press({}, { stop_propagation: () => stopped.push("stop"), notify() {} });
    expect(gone).toEqual(["x"]);
    expect(stopped).toEqual(["stop"]);
    expect(ran).toEqual([]);
  });

  it("a file kind that is no picture is not made clickable", () => {
    const { c } = panel(true);
    const ops = opsOf(
      chip(c, { ...pic("/x/a.txt"), image: false, name: "a.txt" }),
    );
    expect(ops).not.toContain("on_click");
  });
});

describe("pressing a picture", () => {
  it("every picture opens in the computer's own viewer, one in the app's folder too", async () => {
    for (const path of [
      "/elsewhere/shot.png",
      "/srv/pictures/app/chat-files/a/shot.png",
    ]) {
      ran = [];
      const { c, cx } = panel(true);
      await c.openPicture(pic(path), cx);
      expect(c.big).toBeUndefined();
      expect(ran.length).toBe(1);
      expect(ran[0]?.at(-1)).toBe(picturePath(path));
    }
  });

  it("on Windows the viewer gets the path with backslashes, elsewhere as it is", () => {
    expect(picturePath("C:/Users/x/chat-files/a/shot.png", "windows")).toBe(
      "C:\\Users\\x\\chat-files\\a\\shot.png",
    );
    expect(picturePath("/Users/x/a/shot.png", "macos")).toBe(
      "/Users/x/a/shot.png",
    );
  });

  it("says in plain words that the file is gone or on another machine, and opens nothing", async () => {
    const { c, cx } = panel(false);
    await c.openPicture(pic("/elsewhere/shot.png"), cx);
    expect(ran).toEqual([]);
    expect(c.picNote).toContain("shot.png");
    expect(c.picNote).toContain("gone or lies on another machine");
  });
});
