import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { buildIco, readInsigniaPngs } from "../src/insignia.ts";
import { join } from "node:path";
import { buildArgs, buildLabel, RELEASE_TARGETS } from "./release-targets.ts";

// `bun run upgrade [-- <fleetctl upgrade flags>]`: the one command that updates an installed
// FleetCommand from this checkout. It compiles this system's release binary into dist/, puts
// the UI package beside it, and runs that binary's `fleetctl upgrade`, which replaces the
// installed fleetctl and the installed FleetView mod together.
const wanted =
  process.platform === "win32"
    ? "bun-windows-x64"
    : process.platform === "darwin"
      ? "bun-darwin-arm64"
      : undefined;
const target = RELEASE_TARGETS.find((t) => t.target === wanted);
if (target === undefined) {
  console.error(
    `no release binary for ${process.platform}; run \`bun src/cli.ts upgrade\` to upgrade the UI from this checkout`,
  );
  process.exit(1);
}
mkdirSync("dist", { recursive: true });
writeFileSync(
  "dist/insignia.ico",
  buildIco(readInsigniaPngs("assets/insignia")),
);
console.log(`building ${target.file} (${target.target})`);
const built = spawnSync(
  process.execPath,
  buildArgs(target, "dist", buildLabel(), "dist/insignia.ico"),
  {
    stdio: "inherit",
  },
);
if (built.status !== 0) {
  console.error(`build failed for ${target.target}`);
  process.exit(built.status ?? 1);
}
mkdirSync("dist", { recursive: true });
for (const category of ["layouts", "mods", "themes", "assets"]) {
  if (!existsSync(category)) continue;
  rmSync(join("dist", category), { recursive: true, force: true });
  cpSync(category, join("dist", category), { recursive: true });
}
const r = spawnSync(
  join("dist", target.file),
  ["upgrade", ...process.argv.slice(2)],
  { stdio: "inherit" },
);
process.exit(r.status ?? 1);
