// Task P4.SS1.SH1.T9: an answer origin does not have is a loud warning on the Decisions page.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  resetSharedStore,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const url = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
const dec: Mod = await import(url("decisions.js"));
const fleets: Mod = await import(url("fleetsel.js"));

const answer = {
  id: "P1.SS1.SH1.T1.D1",
  at: "2026-12-10T13:49:00Z",
  option: "Files",
  reason: "not pushed: git fetch failed",
};
const group = { spacedock: "Game", path: "/game", answers: [answer] };

describe("unsynced answers in the app", () => {
  test("every fleet's are merged, one row an answer", () => {
    const merged = fleets.mergeBearings([
      { fleet: "local", json: { unsynced: [group] } },
      { fleet: "pc", json: { unsynced: [group] } },
      { fleet: "old", json: {} },
    ]);
    expect(
      dec.unsyncedRows(merged.unsynced).map((r: Mod) => [r.fleet, r.id]),
    ).toEqual([
      ["local", answer.id],
      ["pc", answer.id],
    ]);
    expect(
      fleets.mergeBearings([{ fleet: "local", json: {} }]),
    ).not.toHaveProperty("unsynced");
  });

  test("the page says which answer, where and why, even with nothing waiting", () => {
    const G = (globalThis as Mod).__fvDec3;
    const kept = { ...G };
    resetSharedStore();
    setRecordElements(true);
    try {
      Object.assign(G, {
        at: Date.now(),
        raw: [],
        projects: [],
        unsynced: [group],
        sel: "all",
      });
      const words: string[] = [];
      const seen = new Set<unknown>();
      const walk = (e: unknown) => {
        if (typeof e === "string") words.push(e);
        if (!e || typeof e === "string" || seen.has(e)) return;
        seen.add(e);
        for (const [n, a] of (e as RecordedElement).__ops ?? [])
          if (n === "child" || n === "content") walk(a[0]);
          else if (n === "children") for (const c of a[0] as unknown[]) walk(c);
      };
      const cx = { spawn: () => {}, notify: () => {} };
      const theme = { foreground: "#fff", muted: "#aaa", dim: "#888" };
      walk(dec.decisionsView({ projects: [] }, theme, cx, () => {}));
      const text = words.join("\n");
      expect(text).toContain("1 answer has not reached the other machines");
      expect(text).toContain(answer.id);
      expect(text).toContain("git fetch failed");
    } finally {
      setRecordElements(false);
      Object.assign(G, kept, { unsynced: [] });
    }
  });
});
