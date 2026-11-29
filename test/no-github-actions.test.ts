// The owner's rule: GitHub Actions is never used. Everything is built and checked
// on the owner's machines (`bun run check`, the merge guard) and only built files
// are uploaded (P8.SS1.SH1.T78). This test fails if any workflow file comes back.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const workflows = join(root, ".github", "workflows");

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

describe("no GitHub Actions", () => {
  test("no file exists under .github/workflows", () => {
    expect(filesUnder(workflows)).toEqual([]);
  });

  test("git tracks no file under .github/workflows", () => {
    const r = spawnSync("git", ["ls-files", "--", ".github/workflows"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("");
  });
});
