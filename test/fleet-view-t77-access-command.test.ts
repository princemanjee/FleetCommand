// Task P10.SS1.SH1.T77: a scripted Machine access flip (`access-flip:...`) is kept in shared state, which outlives a
// mod reload and an app restart. It runs once: a view made later must not flip the switch again.
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const file = (f: string) =>
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f);
const { takeAccessCommand } = await import(
  pathToFileURL(file("agentsview.js")).href
);

const NOW = 1_800_000_000_000;
const cmd = (at?: number) => ({
  slug: "s",
  agent: "a",
  machine: "rog",
  kind: "on",
  at,
});
const put = (at?: number) => sharedStore.set("mp.accessCmd", cmd(at));

describe("takeAccessCommand", () => {
  beforeEach(() => resetSharedStore());

  it("gives a fresh command to the first view that asks and to no view after it", () => {
    put(NOW);
    expect(takeAccessCommand("s", "a", NOW + 300)).toEqual(cmd(NOW));
    expect(takeAccessCommand("s", "a", NOW + 600)).toBeNull();
    expect(sharedStore.get("mp.accessCmd") ?? null).toBeNull();
  });

  it("leaves a fresh command for the page it names", () => {
    put(NOW);
    expect(takeAccessCommand("s", "other", NOW)).toBeNull();
    expect(takeAccessCommand("other", "a", NOW)).toBeNull();
    expect(takeAccessCommand("s", "a", NOW)).toEqual(cmd(NOW));
  });

  it("drops a command left behind, whichever agent's page looks", () => {
    put(NOW - 3_600_000);
    expect(takeAccessCommand("s", "other", NOW)).toBeNull();
    expect(sharedStore.get("mp.accessCmd") ?? null).toBeNull();
  });

  it("drops a command with no time on it", () => {
    put();
    expect(takeAccessCommand("s", "a", NOW)).toBeNull();
  });

  it("takes the same flip again when it is asked for again", () => {
    put(NOW);
    takeAccessCommand("s", "a", NOW);
    put(NOW + 5000);
    expect(takeAccessCommand("s", "a", NOW + 5100)?.at).toBe(NOW + 5000);
  });

  it("is the only way the workspace reads the command", () => {
    const src = readFileSync(file("workspace.js"), "utf8");
    expect(src).toContain("takeAccessCommand(p.slug, name)");
    expect(src).not.toContain('shared("mp.accessCmd")');
  });
});
