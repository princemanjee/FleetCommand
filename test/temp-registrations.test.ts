// Task P10.SS1.SH1.T217: tests and proofs never register projects in the real fleet home.
//  1. A temporary folder is never registered in the real fleet home, even when FLEET_HOME is set to
//     it explicitly (a shell that exported the real home, as a Commander's does).
//  2. `fleetctl spacedock rm --force <path>` removes the registration of a temporary folder that
//     still exists, and never deletes the folder itself.
//  3. The suite's watched real-home registry: a change to it fails the run (test/preload.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { removeMissingSpacedock } from "../src/decommission.ts";
import {
  getFleetHome,
  isScratchInRealHome,
  readSpacedockRegistry,
  registerSpacedock,
  writeSpacedockRegistry,
} from "../src/fleet-home.ts";
import { classifyRealHomeChanges, realRegistry } from "./preload.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t217-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function repoIn(name: string): string {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "a\n");
  return dir;
}

describe("a temporary folder is never registered in the real fleet home", () => {
  const userHome = join(base, "user");
  const fleetRoot = join(base, "repos");
  mkdirSync(userHome, { recursive: true });
  mkdirSync(join(fleetRoot, "FleetCommand", ".git"), { recursive: true });
  const real = { home: userHome, env: { FLEET_ROOT: fleetRoot } };
  const realHome = getFleetHome(real);

  test("the stand-in real home is inside the test's folder", () => {
    expect(realHome.startsWith(base)).toBe(true);
  });

  test("FLEET_HOME naming the real home does not let a scratch repo in", () => {
    const repo = repoIn("scratch-x");
    const named = { ...real, env: { ...real.env, FLEET_HOME: realHome } };
    expect(isScratchInRealHome(repo, named)).toBe(true);
    const r = registerSpacedock({
      spacedock: { name: "scratch-x", path: repo },
      ...named,
    });
    expect(r.registered).toBe(false);
    expect(readSpacedockRegistry(realHome)).toEqual([]);
  });

  test("a throwaway fleet home still takes a scratch repo", () => {
    const repo = repoIn("scratch-y");
    const own = join(base, "throwaway-home");
    expect(isScratchInRealHome(repo, { ...real, fleetHome: own })).toBe(false);
    expect(
      isScratchInRealHome(repo, {
        ...real,
        env: { ...real.env, FLEET_HOME: own },
      }),
    ).toBe(false);
  });
});

describe("fleetctl spacedock rm --force", () => {
  const home = join(base, "rm-home");
  const had = process.env.FLEET_HOME;
  process.env.FLEET_HOME = home;
  afterAll(() => {
    if (had === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = had;
  });
  const run = (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    ) as number;
    return { code, out, err };
  };

  test("removes a temp-folder registration whose folder still exists, and keeps the folder", () => {
    const repo = repoIn("rm-a");
    writeSpacedockRegistry(home, [{ name: "rm-a", path: repo }]);
    const r = run(["spacedock", "rm", "--force", repo]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(readSpacedockRegistry(home)).toEqual([]);
    expect(existsSync(join(repo, "a.txt"))).toBe(true);
  });

  test("without --force a folder that exists is still refused", () => {
    const repo = repoIn("rm-b");
    writeSpacedockRegistry(home, [{ name: "rm-b", path: repo }]);
    const r = run(["spacedock", "rm", repo]);
    expect(r.code).not.toBe(0);
    expect(readSpacedockRegistry(home).length).toBe(1);
  });

  test("--force does not remove a folder that exists outside the temporary folder", () => {
    const repo = repoIn("rm-c");
    writeSpacedockRegistry(home, [{ name: "rm-c", path: repo }]);
    expect(() =>
      removeMissingSpacedock(repo, {
        fleetHome: home,
        force: true,
        tempRoots: [join(base, "elsewhere")],
      }),
    ).toThrow(/exists/);
    expect(readSpacedockRegistry(home).length).toBe(1);
  });
});

describe("the suite watches the real fleet home's registry", () => {
  test("any change to the real spacedock registry fails the run", () => {
    expect(realRegistry.endsWith("spacedocks.json")).toBe(true);
    const folder = join(base, "watched-home");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "spacedocks.json"), "[]");
    const before = new Map([["spacedocks.json", "[]"]]);
    writeFileSync(join(folder, "spacedocks.json"), '[{"name":"x"}]');
    const r = classifyRealHomeChanges(folder, before, []);
    expect(r.fail.length).toBe(1);
    expect(r.warn).toEqual([]);
  });
});
