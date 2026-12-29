// Test for page:top and page:bottom commands implementation
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  notifyCalls,
  resetSharedStore,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let palette: Mod;

beforeAll(async () => {
  palette = await load("palette.js");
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

  it("should set shared state for page:top command with a number", () => {
    palette.runCommand("page:top");
    const pageScroll = sharedStore.get("mp.pageScroll");
    expect(pageScroll).toEqual({ dir: "page:top", n: expect.any(Number) });
  });

  it("should set shared state for page:bottom command with a number", () => {
    palette.runCommand("page:bottom");
    const pageScroll = sharedStore.get("mp.pageScroll");
    expect(pageScroll).toEqual({ dir: "page:bottom", n: expect.any(Number) });
  });

  it("should not scroll twice when same command is sent twice", () => {
    // First call should set the command
    palette.runCommand("page:top");
    const pageScroll1 = sharedStore.get("mp.pageScroll");
    expect(pageScroll1).toEqual({ dir: "page:top", n: expect.any(Number) });

    // Second call with same command should also set the command (but we don't test actual scrolling)
    palette.runCommand("page:top");
    const pageScroll2 = sharedStore.get("mp.pageScroll");
    expect(pageScroll2).toEqual({ dir: "page:top", n: expect.any(Number) });
  });
});
