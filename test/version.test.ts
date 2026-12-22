import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgs, type ReleaseTarget } from "../scripts/release-targets.ts";
import { getVersion } from "../src/version.ts";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

test("run from source, the version says it is a source checkout", () => {
  expect(getVersion()).toBe(`${pkg.version} (source checkout)`);
});

// A compiled build names the commit and date it was built from, so an old copy shows as old.
// It is built for this machine (any OS and processor), so the copy can run here.
const host: ReleaseTarget = {
  target: `bun-${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`,
  file: `fleetctl-host${process.platform === "win32" ? ".exe" : ""}`,
};
test("a compiled build prints the version with its commit and date", () => {
  const out = mkdtempSync(join(tmpdir(), "fc-ver-"));
  try {
    const built = spawnSync(
      process.execPath,
      buildArgs(host, out, "abc1234 2026-11-24"),
      { encoding: "utf8", cwd: join(import.meta.dir, "..") },
    );
    // The compiler's own words show when it fails (task P10.SS1.SH1.T236: a bare exit 66 said nothing).
    expect({
      status: built.status,
      said: built.status === 0 ? "" : `${built.stdout}${built.stderr}`,
    }).toEqual({ status: 0, said: "" });
    const r = spawnSync(join(out, host.file), ["--version"], {
      encoding: "utf8",
    });
    expect(r.stdout.trim()).toBe(`${pkg.version} (abc1234 2026-11-24)`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 120_000);
