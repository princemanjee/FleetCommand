// Task P10.SS1.SH1.T76: a scripted press on Tokens & Access (`secret-edit:<name>`) is kept in shared state, which
// outlives a mod reload and an app restart. It runs once: a view made later must not open the form again.
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const file = (f: string) =>
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f);
const { takeSecretCommand } = await import(
  pathToFileURL(file("secrets.js")).href
);

const NOW = 1_800_000_000_000;
const put = (at: number) =>
  sharedStore.set("mp.secretCmd", { op: "edit", name: "t76", at });

describe("takeSecretCommand", () => {
  beforeEach(() => resetSharedStore());

  it("gives a fresh command to the first view that asks and to no view after it", () => {
    put(NOW);
    expect(takeSecretCommand(NOW + 300)).toEqual({
      op: "edit",
      name: "t76",
      at: NOW,
    });
    // the view a reload, a layout switch or a restart makes
    expect(takeSecretCommand(NOW + 600)).toBeNull();
    expect(sharedStore.get("mp.secretCmd") ?? null).toBeNull();
  });

  it("drops a command left behind by an earlier session or an older build", () => {
    put(NOW - 3_600_000);
    expect(takeSecretCommand(NOW)).toBeNull();
    expect(sharedStore.get("mp.secretCmd") ?? null).toBeNull();
  });

  it("drops a command with no time on it", () => {
    sharedStore.set("mp.secretCmd", { op: "edit", name: "t76" });
    expect(takeSecretCommand(NOW)).toBeNull();
  });

  it("takes the same command again when it is asked for again", () => {
    put(NOW);
    takeSecretCommand(NOW);
    put(NOW + 5000);
    expect(takeSecretCommand(NOW + 5100)?.at).toBe(NOW + 5000);
  });

  it("is the only way the workspace reads the command", () => {
    const src = readFileSync(file("workspace.js"), "utf8");
    expect(src).toContain("takeSecretCommand()");
    expect(src).not.toContain('shared("mp.secretCmd")');
  });
});
