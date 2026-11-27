// Task P8.SS1.SH1.T10, seen in the owner's window: Settings marked "LCARS" under Bridge colours while the window
// used the plain light theme. The page trusted the choice saved in the app's shared store over the layout the
// window shows, and an upgrade or a layout reset puts the shipped theme back without touching that saved choice.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  runCalls,
  setExecHandler,
  setLayoutTree,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
type Secrets = {
  currentBridgeColour: (now?: number) => string;
  applyBridgeColour: (c: string, opts?: { persist?: boolean }) => unknown;
};
const load = async (): Promise<Secrets> =>
  (await import(
    pathToFileURL(joinPath(p, modDir, "secrets.js")).href
  )) as Secrets;
const plain = { light: "hyper-view-light", dark: "hyper-view-dark" };

beforeEach(() => {
  resetSharedStore();
  runCalls.length = 0;
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});
afterEach(() => {
  setLayoutTree({});
  resetSharedStore();
});

describe("Bridge colours show what the window uses (T10)", () => {
  it("an old saved choice does not hide the theme the layout really has", async () => {
    const s = await load();
    setLayoutTree({ id: "fleet-view-lcars", theme: plain });
    sharedStore.set("mp.bridgeColors", "lcars"); // saved before an upgrade put the shipped theme back
    expect(s.currentBridgeColour()).toBe("none");
    setLayoutTree({ id: "fleet-view-lcars", theme: "fleet-view-nightdrive" });
    expect(s.currentBridgeColour()).toBe("nightdrive");
  });

  it("a pick shows at once while the window is still applying it, then the layout decides", async () => {
    const s = await load();
    setLayoutTree({ id: "fleet-view-lcars", theme: plain });
    s.applyBridgeColour("lcars", { persist: false });
    expect(s.currentBridgeColour()).toBe("lcars"); // the layout has not changed yet
    expect(s.currentBridgeColour(Date.now() + 60_000)).toBe("none"); // it never took: say so
    setLayoutTree({ id: "fleet-view-lcars", theme: "lcars-colours" });
    expect(s.currentBridgeColour(Date.now() + 60_000)).toBe("lcars");
  });
});
