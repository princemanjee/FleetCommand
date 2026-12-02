// Bug B14: in demo mode the Artifacts page stayed on "Loading plans…" for ever, because loadArtifacts
// returned before it marked the list read (A.at stayed 0). Demo mode now lists the demo plan and reads nothing.
import { afterEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
// biome-ignore lint/suspicious/noExplicitAny: the mod's state on globalThis
const art = () => (globalThis as any).__fvArt;

afterEach(() => sharedStore.delete("mp.demo"));

describe("Artifacts in demo mode (bug B14)", () => {
  it("loadArtifacts marks the list read and shows the demo plan", async () => {
    const a = await load("artifacts.js");
    Object.assign(art(), { at: 0, busy: 0, list: [], sel: null, demo: false });
    sharedStore.set("mp.demo", true);
    await a.loadArtifacts();
    expect(art().at).toBeGreaterThan(0);
    expect(art().list.length).toBe(1);
    const plan = art().list[0];
    expect(plan.spacedock).toBe(true);
    expect(plan.title).toBe("E-commerce Platform plan");
    expect(art().sel).toBe(plan.key);
    const epics = plan.body.tree.filter(
      (x: { level: string }) => x.level === "epic",
    );
    expect(epics.map((x: { title: string }) => x.title)).toEqual([
      "Deploy telecom v2.4",
      "Move billing to the EU region",
    ]);
    // Tasks of an epic hang under it.
    expect(
      plan.body.tree.find((x: { id: string }) => x.id === "13").parent,
    ).toBe("12");
  });

  it("leaving demo mode drops the demo plan so the real list is read", async () => {
    const a = await load("artifacts.js");
    sharedStore.set("mp.demo", true);
    await a.loadArtifacts();
    expect(art().demo).toBe(true);
    sharedStore.delete("mp.demo");
    // Block the real read: a busy flag set now makes loadArtifacts stop before any file is touched.
    art().busy = Date.now();
    await a.loadArtifacts();
    expect(art().demo).toBe(false);
    expect(art().list).toEqual([]);
    expect(art().at).toBe(0);
    art().busy = 0;
  });
});
