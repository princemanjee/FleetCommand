// A project in a temporary folder never reaches the real fleet (task P30.SS2.SH5.T16). `tempRoots` stands the made-up
// folder in for the system's temporary folder, so the fleet home beside it counts as a real one.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  readSpacedockRegistry,
  registerSpacedock,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import { sweepTemporaryProjects } from "../src/watcher.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t16-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const temp = join(base, "temp");
const tempRoots = [temp];

function repo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

const json = (file: string, v: unknown) =>
  writeFileSync(file, JSON.stringify(v));
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("commission does not register a temporary project when HOME is faked and FLEET_HOME inherited", () => {
  const fleetHome = join(base, "real-a");
  const root = repo(join(temp, "made-up"));
  const fakeHome = join(temp, "empty-home");
  mkdirSync(fakeHome, { recursive: true });
  const r = commission(root, {
    home: fakeHome,
    env: { FLEET_HOME: fleetHome, HOME: fakeHome },
    tempRoots,
  });
  expect(r.changes.join("\n")).toContain("not registered");
  expect(readSpacedockRegistry(fleetHome)).toEqual([]);
});

test("a register that does not go through commission refuses it too, and a temporary home still takes it", () => {
  const fleetHome = join(base, "real-c");
  const fakeHome = join(temp, "empty-home-c");
  mkdirSync(fakeHome, { recursive: true });
  const root = repo(join(temp, "made-up-c"));
  const register = (opts: {
    env?: Record<string, string>;
    fleetHome?: string;
  }) =>
    registerSpacedock({
      spacedock: { name: "made-up-c", path: root },
      home: fakeHome,
      tempRoots,
      ...opts,
    });
  const faked = { HOME: fakeHome, FLEET_HOME: fleetHome };
  expect(register({ env: faked }).scratch).toBe(true);
  expect(register({ fleetHome, env: {} }).scratch).toBe(true);
  expect(readSpacedockRegistry(fleetHome)).toEqual([]);
  const own = join(temp, "own-home-c");
  expect(register({ env: { ...faked, FLEET_HOME: own } }).registered).toBe(
    true,
  );
});

describe("the watcher's sweep", () => {
  const fleetHome = join(base, "real-b");
  const made = repo(join(temp, "made-up-first-mate"));
  const gone = join(temp, "scratch-repo"); // listed in the feed's files only, its folder gone
  const real = repo(join(base, "repos", "Real"));
  const plan = (root: string) => join(root, ".fleet", "ledger", "plan.json");
  const ledger = (root: string) =>
    join(root, ".fleet", "ledger", "events.jsonl");
  const live = join(fleetHome, "live-store");
  mkdirSync(live, { recursive: true });
  mkdirSync(join(fleetHome, "watcher"), { recursive: true });
  writeSpacedockRegistry(fleetHome, [
    { name: "made-up-first-mate", path: made },
    { name: "Real", path: real },
  ]);
  const hashes = (name: string) => ({
    mtimeMs: 1,
    keys: { [`tasks/mac.${name}.P1`]: "h" },
  });
  json(join(live, "plan-hashes.json"), {
    [plan(made)]: hashes("made-up-first-mate"),
    [plan(gone)]: hashes("scratch-repo"),
    [plan(real)]: hashes("Real"),
  });
  const positions = { [ledger(made)]: 5, [ledger(real)]: 7 };
  json(join(live, "positions.json"), positions);
  json(join(fleetHome, "watcher", "position.json"), positions);
  json(join(fleetHome, "strays.json"), { [made]: {}, [real]: {} });

  const store = new Set([
    "decisions/mac.made-up-first-mate.P1.D1",
    "spacedocks/mac.made-up-first-mate",
    "tasks/mac.scratch-repo.P1",
    "tasks/mac.Real.P1",
    "tasks/pc.made-up-first-mate.P1", // another machine's: its own watcher's to remove
  ]);
  const open = async () => ({
    machine: "mac",
    keys: async (bucket: string) =>
      [...store]
        .filter((k) => k.startsWith(`${bucket}/`))
        .map((k) => k.slice(bucket.length + 1)),
    delete: async (bucket: string, key: string) => {
      store.delete(`${bucket}/${key}`);
    },
    close: () => {},
  });

  test("a store that does not answer leaves the traces for the next pass", async () => {
    await expect(
      sweepTemporaryProjects({
        fleetHome,
        tempRoots,
        open: async () => {
          throw new Error("store down");
        },
      }),
    ).rejects.toThrow("store down");
    expect(Object.keys(read(join(live, "plan-hashes.json"))).length).toBe(3);
    // out of the list all the same
    expect(readSpacedockRegistry(fleetHome).map((e) => e.name)).toEqual([
      "Real",
    ]);
  });

  test("takes them out of the lists and the store, keeps the folders and the real project", async () => {
    await sweepTemporaryProjects({ fleetHome, tempRoots, open });
    expect([...store].sort()).toEqual([
      "tasks/mac.Real.P1",
      "tasks/pc.made-up-first-mate.P1",
    ]);
    expect(Object.keys(read(join(live, "plan-hashes.json")))).toEqual([
      plan(real),
    ]);
    for (const f of [
      join(live, "positions.json"),
      join(fleetHome, "watcher", "position.json"),
    ])
      expect(read(f)).toEqual({ [ledger(real)]: 7 });
    expect(Object.keys(read(join(fleetHome, "strays.json")))).toEqual([real]);
    expect(existsSync(made)).toBe(true);
  });

  test("a fleet home that is itself temporary keeps its temporary projects", async () => {
    const own = join(temp, "own-home");
    writeSpacedockRegistry(own, [{ name: "m", path: made }]);
    await sweepTemporaryProjects({ fleetHome: own, tempRoots, open });
    expect(readSpacedockRegistry(own).length).toBe(1);
  });
});
