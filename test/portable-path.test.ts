import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { FLEET_HOME_ENV, listSpacedocks } from "../src/fleet-home.ts";
import { findRepoRoot } from "../src/plan-store.ts";
import { fromPortable, toPortable } from "../src/portable-path.ts";

const PC = {
  platform: "win32" as const,
  home: "C:\\Users\\me",
  root: "W:\\Code\\Github\\Firstmate\\Projects",
};
const MAC = {
  platform: "darwin" as const,
  home: "/Users/me",
  root: "/Users/me/Documents/GitHub/firstmate/projects",
};

test("the same project reads the same on a PC and a Mac", () => {
  expect(toPortable("W:\\Code\\Github\\Firstmate\\Projects\\REA", PC)).toBe(
    "~/REA",
  );
  expect(
    toPortable("/Users/me/Documents/GitHub/firstmate/projects/REA", MAC),
  ).toBe("~/REA");
  // Case and slashes do not matter on Windows; a folder inside keeps its own spelling.
  expect(toPortable("w:/code/github/firstmate/projects/REA/src", PC)).toBe(
    "~/REA/src",
  );
  expect(toPortable(PC.root, PC)).toBe("~");
  // A sibling whose name only starts the same is not inside.
  expect(toPortable("W:\\Code\\Github\\Firstmate\\ProjectsOld\\x", PC)).toBe(
    "W:/Code/Github/Firstmate/ProjectsOld/x",
  );
  // Outside the projects folder a path keeps its full form, also under the home folder.
  expect(toPortable("/Users/me/Documents/GitHub/FleetCommand", MAC)).toBe(
    "/Users/me/Documents/GitHub/FleetCommand",
  );
});

test("with no projects folder set, ~ is the home folder", () => {
  const o = { platform: "darwin" as const, home: "/Users/me", root: null };
  expect(toPortable("/Users/me/code/x", o)).toBe("~/code/x");
  expect(toPortable("/opt/x", o)).toBe("/opt/x");
  expect(fromPortable("~/code/x", o)).toBe("/Users/me/code/x");
});

test("a portable path becomes this machine's own path", () => {
  const none = { exists: () => false };
  expect(fromPortable("~/REA", { ...PC, ...none })).toBe(
    "W:\\Code\\Github\\Firstmate\\Projects\\REA",
  );
  expect(fromPortable("~/REA", { ...MAC, ...none })).toBe(
    "/Users/me/Documents/GitHub/firstmate/projects/REA",
  );
  // A real folder under the home folder wins only when the projects folder has no such folder.
  expect(
    fromPortable("~/.ssh", { ...MAC, exists: (p) => p === "/Users/me/.ssh" }),
  ).toBe("/Users/me/.ssh");
  // A shell that already turned ~ into the home folder: the missing folder is found under the projects folder.
  expect(
    fromPortable("/Users/me/REA", {
      ...MAC,
      exists: (p) => p === `${MAC.root}/REA`,
    }),
  ).toBe(`${MAC.root}/REA`);
  // A full path that exists is left alone.
  expect(fromPortable("/opt/x", { ...MAC, exists: () => true })).toBe("/opt/x");
});

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-portable-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("fleet root sets the projects folder; listings and --root use it", async () => {
  const fleetHome = join(base, "home");
  const projects = join(base, "Projects");
  const repo = join(projects, "REA");
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo });
  const before = process.env[FLEET_HOME_ENV];
  process.env[FLEET_HOME_ENV] = fleetHome;
  try {
    commission(repo, { fleetHome });
    const run = async (...args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main(
        args,
        (l) => out.push(l),
        (l) => err.push(l),
      );
      return { code, out: out.join("\n"), err: err.join("\n") };
    };
    expect((await run("fleet", "root", join(base, "nope"))).code).toBe(1);
    expect((await run("fleet", "root", projects)).code).toBe(0);
    const shown = JSON.parse((await run("fleet", "root", "--json")).out);
    expect(shown.root).toBe(projects);
    expect(shown.spacedocks).toEqual([
      { name: "REA", path: repo, portable: "~/REA" },
    ]);
    expect(listSpacedocks()[0]?.portable).toBe("~/REA");
    const ls = JSON.parse((await run("spacedock", "ls", "--json")).out);
    expect(ls[0]).toMatchObject({ name: "REA", path: repo, portable: "~/REA" });

    // A command on this machine finds the spacedock by its portable path.
    expect(findRepoRoot("~/REA")).toBe(repo);
    expect((await run("plan", "list", "--root", "~/REA")).err).not.toContain(
      "not a folder",
    );

    expect((await run("fleet", "root", "--clear")).code).toBe(0);
    expect(
      JSON.parse((await run("fleet", "root", "--json")).out).root,
    ).toBeNull();
  } finally {
    if (before === undefined) delete process.env[FLEET_HOME_ENV];
    else process.env[FLEET_HOME_ENV] = before;
  }
});
