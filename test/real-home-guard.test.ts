// Task P8.SS1.SH1.T53: a test run rewrote the real PC fleet home's settings.json. launch-route's
// tests wrote settings through `getFleetHome({ home: h, env: {} })`, and the in-repo fleet home
// detection found the PC's real FleetCommand checkout instead of the throwaway home `h`.
// (1) An explicit home now wins over an in-repo fleet home outside it.
// (2) The preload snapshots every top-level file of the real fleet home and fails the run naming
//     any file that changed; here that guard is run against a stand-in "real" fleet home.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FLEET_ROOT_ENV,
  getFleetHome,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { changedFiles, LIVE_FILES, snapshotFiles } from "./preload.ts";

const base = mkdtempSync(join(tmpdir(), "fleetctl-t53-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A stand-in for the machine's real fleet: <root>/FleetCommand with a git folder and a fleet home. */
function realFleet(name: string): { root: string; home: string } {
  const root = join(base, name);
  const home = join(root, "FleetCommand", ".fleet", "home");
  mkdirSync(join(root, "FleetCommand", ".git"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ schema_version: 1, fleet_name: "owner-fleet" }),
  );
  writeFileSync(join(home, "spacedocks.json"), "[]");
  return { root, home };
}

describe("an explicit home beats the in-repo fleet home", () => {
  test("a throwaway home is never sent to a real fleet's in-repo fleet home", () => {
    const real = realFleet("fleet-a");
    const h = join(base, "throwaway-home");
    mkdirSync(h);
    const home = getFleetHome({
      home: h,
      env: { [FLEET_ROOT_ENV]: real.root },
    });
    expect(home).not.toBe(real.home);
    expect(home.toLowerCase().startsWith(h.toLowerCase())).toBe(true);
  });

  test("an in-repo fleet home inside the given home is still used", () => {
    const h = join(base, "home-with-repos");
    const real = realFleet(join("home-with-repos", "repos"));
    expect(
      getFleetHome({ home: h, env: { [FLEET_ROOT_ENV]: real.root } }),
    ).toBe(real.home);
  });
});

describe("the preload's real-fleet-home guard", () => {
  test("catches the old launch-route path rewriting settings.json, and names the file", () => {
    const real = realFleet("fleet-b");
    const before = snapshotFiles(real.home);
    // What launch-route's tests did when getFleetHome handed them the real fleet home:
    writeFleetSettings(real.home, {
      schema_version: 1,
      fleet_name: "testfleet",
      starfleet_command: "http://127.0.0.1:20128",
      starfleet_command_sector: "some-other-sector",
      memory_alpha_sector: "windows",
    });
    const changed = changedFiles(real.home, before);
    expect(changed).toContain(join(real.home, "settings.json"));
    expect(changed).not.toContain(join(real.home, "spacedocks.json"));
  });

  test("catches a top-level file that appears or goes", () => {
    const real = realFleet("fleet-c");
    const before = snapshotFiles(real.home);
    rmSync(join(real.home, "spacedocks.json"));
    writeFileSync(join(real.home, "mailbox.json"), "[]");
    expect(changedFiles(real.home, before)).toEqual([
      join(real.home, "mailbox.json"),
      join(real.home, "spacedocks.json"),
    ]);
  });

  test("is quiet when nothing changed, and over the caches the running fleet rewrites", () => {
    const real = realFleet("fleet-d");
    const before = snapshotFiles(real.home);
    for (const live of LIVE_FILES) writeFileSync(join(real.home, live), "x");
    expect(changedFiles(real.home, before)).toEqual([]);
  });
});
