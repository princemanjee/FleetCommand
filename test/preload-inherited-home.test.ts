// P8.SS1.SH1.T46: a Commander's `bun test` inherited the real fleet home in FLEET_HOME, the preload
// (test/preload.ts) noted that value like any other and removed it when the run ended. The preload
// now removes only folders inside the run's temporary folder, never the inherited FLEET_HOME, and
// still points the tests at a temporary home. The same command in PowerShell and zsh:
// bun test test/preload-inherited-home.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanUpNotedHomes, mayRemove, tempRoots } from "./preload.ts";

const repoRoot = join(dirname(import.meta.path), "..");
const base = mkdtempSync(join(tmpdir(), "fc-inherited-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A folder that looks like a real fleet home, with a marker file in it. */
function realLookingHome(name: string): { home: string; marker: string } {
  const home = join(base, name, ".fleet", "home");
  mkdirSync(join(home, "first-mate"), { recursive: true });
  writeFileSync(join(home, "agents.json"), "{}\n");
  const marker = join(home, "first-mate", "marker.txt");
  writeFileSync(marker, "keep me\n");
  return { home, marker };
}

describe("the preload's end-of-run cleanup", () => {
  test("never removes the FLEET_HOME the run inherited, even inside the temporary folder", () => {
    const { home, marker } = realLookingHome("inherited");
    cleanUpNotedHomes([home, join(home, "first-mate"), dirname(home)], {
      inherited: home,
      tempRoots,
    });
    expect(existsSync(marker)).toBe(true);
  });

  test("never removes a folder outside the run's temporary folder", () => {
    const outside = join(repoRoot, ".fleet", "home");
    expect(mayRemove(outside, { tempRoots })).toBe(false);
    expect(mayRemove(repoRoot, { tempRoots })).toBe(false);
    for (const root of tempRoots)
      expect(mayRemove(root, { tempRoots })).toBe(false);
  });

  test("still removes a fleet home a test made inside the temporary folder", () => {
    const made = join(base, "made-by-a-test", "fleet-home");
    mkdirSync(made, { recursive: true });
    cleanUpNotedHomes([made], {
      inherited: join(base, "inherited"),
      tempRoots,
    });
    expect(existsSync(made)).toBe(false);
  });

  test("a bun test run started with FLEET_HOME set keeps that folder and its marker", () => {
    const { home, marker } = realLookingHome("child-run");
    const run = spawnSync(
      process.execPath,
      ["test", "test/preload.test.ts", "test/fleet-home-guard.test.ts"],
      {
        cwd: repoRoot,
        env: { ...process.env, FLEET_HOME: home },
        encoding: "utf8",
        timeout: 120_000,
        windowsHide: true,
      },
    );
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(join(home, "agents.json"))).toBe(true);
  }, 150_000);
});
