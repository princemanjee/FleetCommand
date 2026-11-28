// Sidebar (rail) icon colours, owner 2026-11-27: Dashboard and Clipboard blue, Agents gold, Tokens & Access
// (the security icon) red, Mailbox green, Machines yellow; the other rail icons keep the bar's colour.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const WANT: Record<string, string> = {
  dash: "blue",
  clipboard: "blue",
  agents: "gold",
  tokens: "red",
  mailbox: "green",
  vms: "yellow",
};
const DARK_BAR = "#1e1f22";
const LIGHT_BAR = "#f3f3f3";

describe("fleet-view: rail icon colours", () => {
  it("gives each named icon its colour and leaves the others alone", async () => {
    const sb = await load("sidebar.js");
    for (const a of sb.ACTIVITY) {
      expect([a.id, a.tint]).toEqual([a.id, WANT[a.id]]);
      if (!WANT[a.id]) expect(sb.railTint(a, DARK_BAR)).toBeNull();
    }
  });

  it("has a dark-bar and a light-bar shade of each colour", async () => {
    const sb = await load("sidebar.js");
    const byId = (id: string) =>
      sb.ACTIVITY.find((a: { id: string }) => a.id === id);
    expect(sb.railTint(byId("dash"), DARK_BAR)).toBe("#60a5fa");
    expect(sb.railTint(byId("clipboard"), LIGHT_BAR)).toBe("#2563eb");
    expect(sb.railTint(byId("agents"), DARK_BAR)).toBe("#f0b429");
    expect(sb.railTint(byId("tokens"), DARK_BAR)).toBe("#f87171");
    expect(sb.railTint(byId("mailbox"), DARK_BAR)).toBe("#4ade80");
    expect(sb.railTint(byId("vms"), DARK_BAR)).toBe("#facc15");
    expect(sb.railTint(byId("vms"), LIGHT_BAR)).toBe("#a68a00");
  });

  it("reads a light bar as light and a dark or odd one as dark", async () => {
    const sb = await load("sidebar.js");
    expect(sb.lightBar(LIGHT_BAR)).toBe(true);
    expect(sb.lightBar("#ffffffcc")).toBe(true);
    expect(sb.lightBar(DARK_BAR)).toBe(false);
    expect(sb.lightBar(undefined)).toBe(false);
  });

  it("paints the rail icon with the tint before the lit / dim colour", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(joinPath(p, modDir, "sidebar.js"), "utf8");
    expect(src).toContain(
      "alert ?? railTint(a, t.chrome) ?? (active ? t.foreground : t.dim)",
    );
  });
});
