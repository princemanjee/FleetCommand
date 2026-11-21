import { expect, test } from "bun:test";
import { buildArgs, RELEASE_TARGETS } from "../scripts/release-targets.ts";

test("release targets cover Windows x64, macOS arm64 and Linux x64", () => {
  expect(RELEASE_TARGETS.map((t) => t.target)).toEqual([
    "bun-windows-x64",
    "bun-darwin-arm64",
    "bun-linux-x64",
  ]);
});

test("build args compile one target into dist", () => {
  const t = RELEASE_TARGETS[0];
  if (!t) throw new Error("no targets");
  expect(buildArgs(t)).toEqual([
    "build",
    "--compile",
    "--target=bun-windows-x64",
    "src/cli.ts",
    "--outfile",
    "dist/fleetctl-windows-x64.exe",
  ]);
});
