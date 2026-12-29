// Task P8.SS1.SH1.T53: a test run rewrote the real PC fleet home's settings.json. launch-route's
// tests wrote settings through `getFleetHome({ home: h, env: {} })`, and the in-repo fleet home
// detection found the PC's real FleetCommand checkout instead of the throwaway home `h`.
// (1) An explicit home now wins over an in-repo fleet home outside it.
// (2) The preload snapshots every top-level file of the real fleet home and fails the run naming
//     any file that changed; here that guard is run against a stand-in "real" fleet home.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FLEET_ROOT_ENV,
  getFleetHome,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { readSessionUsage } from "../src/session-logs.ts";
import {
  changedFiles,
  classifyRealHomeChanges,
  isLiveFile,
  LIVE_FILES,
  snapshotFiles,
} from "./preload.ts";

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

  // The running fleet opens this lock to read the limits (src/limits.ts); it stopped a landing on 29 Dec 2026.
  test("is quiet when limits.lock and its journal appear or go", () => {
    const real = realFleet("fleet-d-limits");
    const names = ["limits.lock", "limits.lock-journal"];
    const empty = snapshotFiles(real.home);
    for (const n of names) writeFileSync(join(real.home, n), "x");
    expect(changedFiles(real.home, empty)).toEqual([]);
    const held = snapshotFiles(real.home);
    for (const n of names) rmSync(join(real.home, n));
    expect(changedFiles(real.home, held)).toEqual([]);
  });

  test("ignores a window's live-last temp files and the shared screen-reads.json, while still catching other new files", () => {
    const real = realFleet("fleet-d-window");
    const before = snapshotFiles(real.home);
    writeFileSync(join(real.home, "live-last.my4o1z92-rf1a33.tmp"), "{}");
    writeFileSync(join(real.home, "live-last.my4o1z92-rf1a33.3.tmp"), "{}");
    writeFileSync(join(real.home, "screen-reads.json"), "{}");
    expect(changedFiles(real.home, before)).toEqual([]);
    expect(isLiveFile("live-last.abc.tmp")).toBe(true);
    expect(isLiveFile("live-last.abc.12.tmp")).toBe(true);
    expect(isLiveFile("screen-reads.json")).toBe(true);
    expect(isLiveFile("live-last.json")).toBe(false);
    expect(isLiveFile("live-last.abc.x.tmp")).toBe(false);

    // Any other new file still fails the run.
    writeFileSync(join(real.home, "live-last.json"), "{}");
    expect(changedFiles(real.home, before)).toEqual([
      join(real.home, "live-last.json"),
    ]);
    expect(
      classifyRealHomeChanges(real.home, before, [join(base, "run")]).fail,
    ).toEqual([join(real.home, "live-last.json")]);
  });

  test("ignores atomic .tmp siblings of live caches written mid-run, while still catching non-live .tmp files", () => {
    const real = realFleet("fleet-d-tmp");
    const before = snapshotFiles(real.home);
    writeFileSync(join(real.home, "usage-cache.json.5416.tmp"), "{}");
    writeFileSync(join(real.home, "spend-history.json.1234.tmp"), "{}");
    writeFileSync(join(real.home, "route-watch.json.999.tmp"), "{}");
    writeFileSync(join(real.home, "fleet-members.json.42.1700000.tmp"), "{}");
    expect(changedFiles(real.home, before)).toEqual([]);
    expect(
      classifyRealHomeChanges(real.home, before, [join(base, "run")]).fail,
    ).toEqual([]);
    expect(isLiveFile("usage-cache.json.5416.tmp")).toBe(true);
    expect(isLiveFile("settings.json.5416.tmp")).toBe(false);

    // Non-live temp files still fail the guard.
    writeFileSync(join(real.home, "settings.json.5416.tmp"), "{}");
    expect(changedFiles(real.home, before)).toEqual([
      join(real.home, "settings.json.5416.tmp"),
    ]);
    expect(
      classifyRealHomeChanges(real.home, before, [join(base, "run")]).fail,
    ).toEqual([join(real.home, "settings.json.5416.tmp")]);
  });

  test("readSessionUsage cleans up its .tmp file when renaming onto the cache fails", () => {
    const sub = join(base, "usage-tmp-cleanup");
    const claudeDir = join(sub, ".claude", "projects", "p");
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(claudeDir, "a.jsonl"),
      `${JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-08T00:25:00.000Z",
        message: {
          id: "m1",
          model: "claude-sonnet-4-5",
          usage: { input_tokens: 10, output_tokens: 20 },
        },
      })}\n`,
    );
    // Point cacheFile at an existing directory so renameSync fails.
    const cacheDir = join(sub, "usage-cache.json");
    mkdirSync(cacheDir, { recursive: true });
    const res = readSessionUsage({
      home: sub,
      claudeDir,
      codexDir: join(sub, "no-codex"),
      cacheFile: cacheDir,
    });
    expect(res.rows.length).toBe(1);
    const leftovers = readdirSync(sub).filter((n) => n.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
  });
});

// Bug B2: the live fleet rewrote its own settings.json while a merge check ran, and the run
// failed as a bare "(fail) (unnamed)". Only a change that bears a trace of the run fails it now.
describe("which real-fleet-home changes fail the run", () => {
  test("the running fleet's own settings change is a warning naming the changed keys", () => {
    const real = realFleet("fleet-e");
    const before = snapshotFiles(real.home);
    writeFileSync(
      join(real.home, "settings.json"),
      JSON.stringify({
        schema_version: 1,
        fleet_name: "owner-fleet",
        starfleet_command: "https://10.0.0.9:20128",
      }),
    );
    const r = classifyRealHomeChanges(real.home, before, [join(base, "run")]);
    expect(r.fail).toEqual([]);
    expect(r.warn).toEqual([
      `${join(real.home, "settings.json")} (starfleet_command)`,
    ]);
  });

  test("a change that names the run's temporary folders fails, in any spelling", () => {
    const real = realFleet("fleet-f");
    const run = join(base, "run-temp");
    const before = snapshotFiles(real.home);
    writeFileSync(
      join(real.home, "settings.json"),
      JSON.stringify({ schema_version: 1, projects_root: join(run, "repos") }),
    );
    expect(classifyRealHomeChanges(real.home, before, [run]).fail).toEqual([
      join(real.home, "settings.json"),
    ]);
    const before2 = snapshotFiles(real.home);
    writeFileSync(
      join(real.home, "settings.json"),
      `{"projects_root": "${run.replaceAll("\\", "/")}/x"}`,
    );
    expect(classifyRealHomeChanges(real.home, before2, [run]).fail).toEqual([
      join(real.home, "settings.json"),
    ]);
  });

  test("the spacedock registry changing, or a file appearing or going, always fails", () => {
    const real = realFleet("fleet-g");
    const before = snapshotFiles(real.home);
    writeFileSync(join(real.home, "spacedocks.json"), '[{"name":"x"}]');
    writeFileSync(join(real.home, "mailbox.json"), "[]");
    expect(classifyRealHomeChanges(real.home, before, []).fail).toEqual([
      join(real.home, "mailbox.json"),
      join(real.home, "spacedocks.json"),
    ]);
  });
});
