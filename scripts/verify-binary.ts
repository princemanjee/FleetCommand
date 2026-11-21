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
if (r.status !== 0 || got !== pkg.version) {
  console.error(`expected ${pkg.version}`);
  process.exit(1);
}
console.log("ok");
