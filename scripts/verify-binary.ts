import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { arch, platform } from "node:os";
import { RELEASE_TARGETS } from "./release-targets.ts";
import pkg from "../package.json" with { type: "json" };

// Run the release artifact for this machine and require `--version` to print
// the package.json version. Works unchanged in PowerShell, Git Bash and zsh.
const os =
  platform() === "win32"
    ? "windows"
    : platform() === "linux"
      ? "linux"
      : "macos";
const file = RELEASE_TARGETS.map((t) => t.file).find((f) =>
  f.includes(`${os}-${arch()}`),
);
if (!file) {
  console.error(`no release artifact for ${platform()} ${arch()}`);
  process.exit(1);
}
const path = `dist/${file}`;
if (!existsSync(path)) {
  console.error(`${path} is missing; run the release build first`);
  process.exit(1);
}
const r = spawnSync(path, ["--version"], { encoding: "utf8" });
const got = r.stdout.trim();
console.log(`${path} --version -> ${got}`);
// A release binary names its build after the version: `0.1.0 (abc1234 2026-11-24)`.
if (
  r.status !== 0 ||
  !/^\S+ \(\S+ \d{4}-\d{2}-\d{2}\)$/.test(got) ||
  !got.startsWith(`${pkg.version} (`)
) {
  console.error(
    `expected ${pkg.version} followed by the build's commit and date`,
  );
  process.exit(1);
}
console.log("ok");
