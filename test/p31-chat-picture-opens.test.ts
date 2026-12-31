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
const { Chat, picturePath, systemSeesFile } = await load("chat.js");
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

// Task P31.SS1.SH1.T35: the app's fs throws for a path outside the mod's granted folders; the system is asked instead.
describe("a picture outside the mod's granted folders", () => {
  // macOS asks as Linux does (`test -f`); only its viewer's name differs.
  const homes = {
    linux: "/srv/pictures/home",
    windows: "C:/pictures/home",
  };
  // `asked`: the exit code of the system's own question, or "no" when it cannot run. The viewer exits 0.
  function press(os: keyof typeof homes, path: string, asked: number | "no") {
    setHomes({ home: homes[os], appHome: "/srv/pictures/app" });
    setExecHandler(
      async (cmd: string, args?: string[]) => {
        ran.push([cmd, ...(args ?? [])]);
        const question = cmd === "test" || cmd === "where.exe";
        if (question && asked === "no") throw new Error(`cannot run ${cmd}`);
        return {
          code: question ? (asked as number) : 0,
          stdout: "",
          stderr: "",
        };
      },
      { raw: true },
    );
    const { c, cx } = panel(true);
    c.fileThere = () =>
      Promise.reject(new Error(`${path} is outside every granted read root`));
    return { c, done: c.openPicture(pic(path), cx) as Promise<void> };
  }

  it("a file that is there is opened", async () => {
    const unix = press("linux", "/elsewhere/shot.png", 0);
    await unix.done;
    expect(ran).toEqual([
      ["test", "-f", "/elsewhere/shot.png"],
      ["xdg-open", "/elsewhere/shot.png"],
    ]);
    expect(unix.c.picNote).toBeNull();
    ran = [];
    const { done } = press("windows", "D:/else where/shot.png", 0);
    await done;
    expect(ran).toEqual([
      ["where.exe", "/Q", "D:\\else where:shot.png"],
      ["explorer.exe", "D:\\else where\\shot.png"],
    ]);
  });

  it("a missing file gives the line and nothing is opened", async () => {
    for (const os of ["linux", "windows"] as const) {
      ran = [];
      const { c, done } = press(os, "D:/elsewhere/lost.png", 1);
      await done;
      expect(ran.length).toBe(1);
      expect(c.picNote).toContain("gone or lies on another machine");
    }
  });

  it("when the system cannot be asked, it is opened and not called gone", async () => {
    for (const asked of ["no", 2] as const) {
      ran = [];
      const { c, done } = press("linux", "/elsewhere/shot.png", asked);
      await done;
      expect(ran.at(-1)).toEqual(["xdg-open", "/elsewhere/shot.png"]);
      expect(c.picNote).toBeNull();
    }
  });

  it("a hostile name stays one argument and runs nothing else", async () => {
    const path = `/elsewhere/a b & calc "x" $(id); *.png`;
    const { done } = press("linux", path, 0);
    await done;
    expect(ran).toEqual([
      ["test", "-f", path],
      ["xdg-open", path],
    ]);
    ran = [];
    const win = press("windows", `D:/elsewhere/a b & calc "x".png`, 1);
    await win.done;
    expect(ran).toEqual([
      ["where.exe", "/Q", `D:\\elsewhere:a b & calc "x".png`],
    ]);
  });

  it("on Windows a name with * or ? is never taken as found: where.exe reads it as a pattern", async () => {
    for (const path of ["D:/elsewhere/*.png", "D:/elsewhere/sho?.png"]) {
      ran = [];
      const { c, done } = press("windows", path, 0);
      await done;
      expect(ran).toEqual([]);
      expect(c.picNote).toContain("gone or lies on another machine");
    }
  });

  it("a folder where.exe would read as something else is not asked about", async () => {
    ran = [];
    for (const path of ["C:/a;b/shot.png", "$HOME/shot.png", "shot.png"])
      expect(await systemSeesFile(path, "windows")).toBeNull();
    expect(ran).toEqual([]);
  });
});
