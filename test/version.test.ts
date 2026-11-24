import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgs, RELEASE_TARGETS } from "../scripts/release-targets.ts";
import { getVersion } from "../src/version.ts";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

test("run from source, the version says it is a source checkout", () => {
  expect(getVersion()).toBe(`${pkg.version} (source checkout)`);
});

// A compiled build names the commit and date it was built from, so an old copy shows as old.
const host = RELEASE_TARGETS.find(
  (t) =>
    t.target ===
    (process.platform === "win32" ? "bun-windows-x64" : "bun-darwin-arm64"),
);
test.skipIf(host === undefined)(
  "a compiled build prints the version with its commit and date",
  () => {
    const out = mkdtempSync(join(tmpdir(), "fc-ver-"));
    try {
      const built = spawnSync(
        process.execPath,
        buildArgs(
          host as (typeof RELEASE_TARGETS)[number],
          out,
          "abc1234 2026-11-24",
        ),
        { encoding: "utf8", cwd: join(import.meta.dir, "..") },
      );
      expect(built.status).toBe(0);
      const r = spawnSync(
        join(out, (host as { file: string }).file),
        ["--version"],
        {
          encoding: "utf8",
        },
      );
      expect(r.stdout.trim()).toBe(`${pkg.version} (abc1234 2026-11-24)`);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
  120_000,
);
