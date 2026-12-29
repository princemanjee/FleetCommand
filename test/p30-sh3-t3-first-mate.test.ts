// P30.SS2.SH3.T3: the First Mate's own terminal is found by the agent, not by an id or a tab name it had before.
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

let mod: Any;
beforeAll(async () => {
  // @ts-expect-error plain JS module of the FleetView mod
  mod = await import("../mods/fleet-view/activityview.js");
});
beforeEach(() => mock.resetSharedStore());

const MATE = { address: "t1n0", name: "first-mate" };

describe("the agent page of the First Mate's own terminal", () => {
  const two = { name: "2" };
  const space = { slug: "herdr-fleet-hq", agents: [two] };

  it("is the First Mate's page where a spacedock lists the First Mate", () => {
    const listed = { name: "first-mate", firstMate: true };
    const dock = { slug: "local:FleetCommand", agents: [listed] };
    const found = mod.firstMatePage([space, dock], space, two, "t1n0", MATE);
    expect(found.p).toBe(dock);
    expect(found.a).toBe(listed);
  });

  it("is read as the First Mate where no spacedock lists it", () => {
    const found = mod.firstMatePage([space], space, two, "t1n0", MATE);
    expect(found.p).toBe(space);
    expect(mod.namesOfAgent(found.a)).toContain("first-mate");
  });

  it("is left alone for any other terminal, or another machine's", () => {
    expect(mod.firstMatePage([space], space, two, "t9n0", MATE)).toBeNull();
    const far = { ...space, fleet: "prince-rog" };
    expect(mod.firstMatePage([far], far, two, "t1n0", MATE)).toBeNull();
    expect(mod.firstMatePage([space], space, two, "t1n0", null)).toBeNull();
  });
});

describe("the terminals switch", () => {
  it("follows the First Mate to the terminal it works in now", () => {
    const other = { address: "t7", name: "builder", at: 1 };
    mock.sharedStore.set("mp.leadTerm", {
      hq: { address: "t0", name: "First Mate", at: 1 },
      shop: other,
    });
    mod.followFirstMate(MATE);
    const kept = mock.sharedStore.get("mp.leadTerm") as Any;
    expect(kept.hq.address).toBe("t1n0");
    expect(kept.shop).toEqual(other);
  });

  it("changes nothing while no First Mate runs", () => {
    const kept = { hq: { address: "t0", name: "First Mate", at: 1 } };
    mock.sharedStore.set("mp.leadTerm", kept);
    mod.followFirstMate(null);
    expect(mock.sharedStore.get("mp.leadTerm")).toEqual(kept);
  });
});
