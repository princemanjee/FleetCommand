// Bug B8: a Berth under .fleet/spacedock/<berth>/ carries its own biome.json. Biome found it as a
// nested root configuration and stopped, so lint and format failed in the main checkout (and the
// pre-commit hook rejected every commit) while any Berth existed. The repo's biome.json must keep
// Biome out of .fleet/ entirely.
import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const biomeBin = join(
  dirname(require.resolve("@biomejs/biome/package.json")),
  "bin",
  "biome",
);

function runBiome(cwd: string, args: string[]) {
  const r = Bun.spawnSync([process.execPath, biomeBin, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: r.exitCode,
    out: `${r.stdout.toString()}${r.stderr.toString()}`,
  };
}

describe("B8: Biome ignores .fleet/", () => {
  test("lint and format pass in a checkout that holds a Berth with its own biome.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-b8-"));
    try {
      copyFileSync(join(repoRoot, "biome.json"), join(dir, "biome.json"));
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "ok.ts"), "export const ok = 1;\n");
      const berth = join(dir, ".fleet", "spacedock", "cmd-P0.T1");
      mkdirSync(join(berth, "src"), { recursive: true });
      copyFileSync(join(repoRoot, "biome.json"), join(berth, "biome.json"));
      // Code in the Berth that would fail both checks if Biome looked at it.
      writeFileSync(
        join(berth, "src", "bad.ts"),
        "export   const bad = 1\ndebugger;\n",
      );

      const lint = runBiome(dir, ["lint", "."]);
      expect(lint.out).not.toContain("nested root configuration");
      expect(lint.code).toBe(0);

      const format = runBiome(dir, ["format", "."]);
      expect(format.out).not.toContain("nested root configuration");
      expect(format.code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
