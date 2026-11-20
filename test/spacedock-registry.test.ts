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
import { commission } from "../src/commission.ts";
import { decommission } from "../src/decommission.ts";
import {
  readSpacedockRegistry,
  getFleetHome,
  spacedockMirrorDir,
} from "../src/fleet-home.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-sdreg-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function repoAt(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  g("init", "-q");
  g("config", "user.email", "t@example.invalid");
  g("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  g("add", "a.txt");
  g("commit", "-q", "-m", "init");
  commission(dir);
  return dir;
}

function run(args: string[]): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const code = main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  ) as number;
  return { code, out, err };
}

describe("B17: a spacedock whose folder is gone can be removed", () => {
  test("decommission by path and by name, and spacedock rm", () => {
    for (const how of ["path", "name", "rm"] as const) {
      const dir = repoAt(join(base, `gone-${how}`));
      const mirror = spacedockMirrorDir(dir);
      expect(existsSync(mirror)).toBe(true);
      rmSync(dir, { recursive: true, force: true });
      const arg = how === "name" ? `gone-${how}` : dir;
      const r =
        how === "rm"
          ? run(["spacedock", "rm", arg])
          : run(["decommission", arg]);
      expect(r.err).toEqual([]);
      expect(r.code).toBe(0);
      expect(
        readSpacedockRegistry(getFleetHome()).some(
          (e) => e.name === `gone-${how}`,
        ),
      ).toBe(false);
      expect(existsSync(mirror)).toBe(false);
    }
  });

  test("an unknown missing path is still an error", () => {
    expect(() => decommission(join(base, "never-registered"))).toThrow(
      /not a folder/,
    );
  });
});

describe("B18: same-named spacedocks are told apart", () => {
  test("show and set refuse an ambiguous name, naming both paths; a path works", () => {
    const a = repoAt(join(base, "a", "repo"));
    const b = repoAt(join(base, "b", "repo"));
    const r = run(["spacedock", "set", "repo", "--desc", "which one"]);
    expect(r.code).toBe(1);
    const text = r.err.join("\n");
    expect(text).toContain("ambiguous");
    expect(text).toContain(a);
    expect(text).toContain(b);
    expect(run(["spacedock", "show", "repo"]).code).toBe(1);
    expect(
      readSpacedockRegistry(getFleetHome()).some((e) => e.desc !== undefined),
    ).toBe(false);

    expect(run(["spacedock", "set", b, "--desc", "second"]).code).toBe(0);
    const reg = readSpacedockRegistry(getFleetHome());
    expect(reg.find((e) => e.path === b)?.desc).toBe("second");
    expect(reg.find((e) => e.path === a)?.desc).toBeUndefined();

    // Renaming the second one by path makes both addressable by name.
    expect(run(["spacedock", "set", b, "--name", "repo2"]).code).toBe(0);
    expect(run(["spacedock", "show", "repo2"]).code).toBe(0);
    expect(run(["spacedock", "show", "repo"]).code).toBe(0);
  });
});
