// FleetView keeps its fleetctl slots (at most 2 alive) on globalThis, so every test file in one Bun
// process shares them. test/fleet-view-t157.test.ts runs on a clock set to 2031 and ends with fake
// calls still running; their slots stay held until 2031. On the PC's merge check (B25 round, 2 Dec)
// the next file, test/fleet-view-t159.test.ts, then waited 120 s on every call. A new fake fleetctl
// (setExecHandler) must give the old program's slots back.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type ExecResult, setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const libPath = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "lib.js",
);

describe("FleetView fleetctl slots across test files", () => {
  it("a new fake fleetctl frees the slots an old one left held", async () => {
    // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
    const lib: any = await import(pathToFileURL(libPath).href);
    // biome-ignore lint/suspicious/noExplicitAny: the mod's slots on globalThis
    const slots = (globalThis as any).__fvSlots2;
    const far = Date.UTC(2031, 0, 6);
    slots.held.set({}, far);
    slots.held.set({}, far);
    slots.queue.push(() => {});
    setExecHandler(
      async (): Promise<ExecResult> => ({ code: 0, stdout: "{}", stderr: "" }),
      { raw: true },
    );
    expect(slots.held.size).toBe(0);
    expect(slots.queue.length).toBe(0);
    const answer = await Promise.race([
      lib.execFleetctl(["screen", "fleet"]).then(() => "answered"),
      new Promise((r) => setTimeout(() => r("still waiting"), 2000)),
    ]);
    expect(answer).toBe("answered");
  });
});
