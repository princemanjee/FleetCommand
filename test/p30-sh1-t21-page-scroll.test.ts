// Test for page:top and page:bottom commands implementation
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  notifyCalls,
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let palette: Mod;
let workspace: Mod;

beforeAll(async () => {
  palette = await load("palette.js");
  workspace = await load("workspace.js");
});

beforeEach(() => {
  resetSharedStore();
  notifyCalls.length = 0;
});

describe("page:top and page:bottom commands", () => {
  it("should handle page:top command without throwing", () => {
    expect(() => {
      palette.runCommand("page:top");
    }).not.toThrow();
  });

  it("should handle page:bottom command without throwing", () => {
    expect(() => {
      palette.runCommand("page:bottom");
    }).not.toThrow();
  });

  it("should set shared state with correct directory for page:top", () => {
    palette.runCommand("page:top");
    const scrollCmd = sharedStore.get("mp.pageScroll") as any;
    expect(scrollCmd).toBeDefined();
    expect(scrollCmd?.dir).toBe("page:top");
    expect(scrollCmd?.n).toBeGreaterThan(0);
  });

  it("should set shared state with correct directory for page:bottom", () => {
    palette.runCommand("page:bottom");
    const scrollCmd = sharedStore.get("mp.pageScroll") as any;
    expect(scrollCmd).toBeDefined();
    expect(scrollCmd?.dir).toBe("page:bottom");
    expect(scrollCmd?.n).toBeGreaterThan(0);
  });
});

describe("workspace pageArea scroll handling", () => {
  it("leaves a command 5 s old or older alone, as in a new workspace after a look switch", () => {
    const asked: number[] = [];
    const ws = {
      pageScroll: { scroll_to_item: (i: number) => asked.push(i) },
      pageBand: () => null,
    };
    sharedStore.set("mp.pageScroll", {
      dir: "page:bottom",
      n: Date.now() - 5000,
    });
    workspace.Workspace.prototype.pageArea.call(ws, "body");
    expect(asked).toEqual([]);
  });

  it("asks for item 2 on page:bottom and 0 on page:top, once per n, between two ends with -16 margins", () => {
    const asked: number[] = [];
    const ws = {
      pageScroll: { scroll_to_item: (i: number) => asked.push(i) },
      pageBand: () => null,
    };
    const draw = () => {
      setRecordElements(true);
      try {
        return workspace.Workspace.prototype.pageArea.call(ws, "body");
      } finally {
        setRecordElements(false);
      }
    };
    const now = Date.now();
    sharedStore.set("mp.pageScroll", { dir: "page:bottom", n: now - 1 });
    draw();
    draw();
    expect(asked).toEqual([2]);
    sharedStore.set("mp.pageScroll", { dir: "page:top", n: now });
    const drawn = draw();
    draw();
    expect(asked).toEqual([2, 0]);

    // The area is the element whose children are an end, the body and an end.
    const kids = (el: Mod): Mod[] =>
      (el?.__ops ?? [])
        .filter(([name]: [string]) => name === "child")
        .map(([, args]: [string, unknown[]]) => args[0]);
    const area = (el: Mod): Mod =>
      kids(el).includes("body") ? el : kids(el).map(area).find(Boolean);
    const found = kids(area(drawn));
    expect(found).toHaveLength(3);
    const op = (el: Mod, name: string) =>
      el.__ops.find(([n]: [string]) => n === name)?.[1][0];
    expect(op(found[0], "mb")).toBe(-16);
    expect(op(found[2], "mt")).toBe(-16);
  });
});
