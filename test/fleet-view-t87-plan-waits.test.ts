// Task P8.SS1.SH1.T87: in the owner's window GambitFighters' Plan page stayed on its loading skeleton while
// its two reads answer in a tenth of a second from a shell. The Decisions page asks a model for suggested
// options (`fleetctl hold suggest`, most of a minute each, one per open decision) and those asks held
// FleetView's two fleetctl slots, so every read the Plan page needed waited behind them; each ask also counted
// as a change, so the page then waited for a new fleet-wide read. A model call now has its own lane, is no
// change, and a read for the spacedock on screen goes to the front of the queue.
import { afterEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const libPath = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "lib.js",
);
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const ok: ExecResult = { code: 0, stdout: "[]", stderr: "" };

// A fake fleetctl: `hold suggest` and any call whose words include "slow" wait until released.
function fakeFleetctl() {
  const started: string[] = [];
  const waiting: Array<() => void> = [];
  setExecHandler(
    async (_c, args = []) => {
      const a = args.map(String);
      started.push(a.join(" "));
      if (a.includes("suggest") || a.includes("slow"))
        await new Promise<void>((r) => waiting.push(r));
      return ok;
    },
    { raw: true },
  );
  return {
    started,
    release() {
      for (const r of waiting.splice(0)) r();
    },
  };
}
const within = <T>(pr: Promise<T>, ms: number) =>
  Promise.race([
    pr.then(() => "answered"),
    new Promise((r) => setTimeout(() => r("still waiting"), ms)),
  ]);

describe("the page on screen never waits behind model calls (task P8.SS1.SH1.T87)", () => {
  let fake: ReturnType<typeof fakeFleetctl> | null = null;
  afterEach(() => {
    fake?.release();
    fake = null;
    resetSharedStore();
  });

  it("two `hold suggest` asks running leave the read slots free: the Plan page's read answers at once", async () => {
    const lib: Mod = await import(pathToFileURL(libPath).href);
    fake = fakeFleetctl();
    const a = lib.fleetctlFor("local", ["hold", "suggest", "T1", "--json"]);
    const b = lib.fleetctlFor("local", ["hold", "suggest", "T2", "--json"]);
    await new Promise((r) => setTimeout(r, 20));
    // One model call at a time, in its own lane.
    expect(lib.fleetctlModelLane()).toEqual({ alive: 1, waiting: 1 });
    expect(lib.fleetctlAlive().alive).toBe(0);
    const read = lib.fleetctlFor("local", ["plan", "ls"], {
      json: true,
      root: "W:\\Code\\Github\\GambitFighters",
    });
    expect(await within(read, 1000)).toBe("answered");
    fake.release();
    await a;
    fake.release();
    await b;
  });

  it("a `hold suggest` ask is no change: the reads kept before it are still kept", async () => {
    const lib: Mod = await import(pathToFileURL(libPath).href);
    fake = fakeFleetctl();
    const call = () =>
      lib.fleetctlFor("local", ["plan", "export"], { root: "W:\\kept-repo" });
    await call();
    const ask = lib.fleetctlFor("local", ["hold", "suggest", "T3", "--json"]);
    await new Promise((r) => setTimeout(r, 20));
    fake.release();
    await ask;
    await call();
    expect(fake.started.filter((s) => s.startsWith("plan export"))).toEqual([
      "plan export --root W:\\kept-repo",
    ]);
  });

  it("a read for the spacedock on screen goes ahead of the other screens' queued reads", async () => {
    const lib: Mod = await import(pathToFileURL(libPath).href);
    fake = fakeFleetctl();
    const shown = "W:\\Code\\Github\\GambitFighters";
    // biome-ignore lint/suspicious/noExplicitAny: the mod's spacedock cache on globalThis
    const cache = (globalThis as any).__fvSpacedocks as Map<string, unknown>;
    cache.set("local:GambitFighters", {
      slug: "local:GambitFighters",
      name: "GambitFighters",
      fleet: "local",
      path: shown,
    });
    sharedStore.set("mp.center", "mp-view");
    sharedStore.set("mp.view", {
      kind: "project",
      slug: "local:GambitFighters",
      tab: "plan",
    });
    // Both read slots busy, then a background read queued before the page's own.
    const busy = [
      lib.execFleetctl(["screen", "fleet", "--json", "slow", "1"]),
      lib.execFleetctl(["screen", "fleet", "--json", "slow", "2"]),
    ];
    const other = lib.execFleetctl([
      "plan",
      "ls",
      "--json",
      "--root",
      "W:\\other",
    ]);
    const mine = lib.execFleetctl(["plan", "ls", "--json", "--root", shown]);
    await new Promise((r) => setTimeout(r, 20));
    fake.release();
    await Promise.all([...busy, other, mine]);
    const order = fake.started.filter((s) => s.startsWith("plan ls"));
    expect(order).toEqual([
      `plan ls --json --root ${shown}`,
      "plan ls --json --root W:\\other",
    ]);
    cache.delete("local:GambitFighters");
  });
});
