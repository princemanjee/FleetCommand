import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  homeElsewhere,
  mainCheckoutOf,
  registeredCopyElsewhere,
  sameFolder,
} from "../src/clones.ts";
import { buildIco, readInsigniaPngs } from "../src/insignia.ts";
import { buildArgs, buildLabel, RELEASE_TARGETS } from "./release-targets.ts";

// `bun run upgrade [-- <fleetctl upgrade flags>]`: the one command that updates an installed
// FleetCommand from this checkout. It refuses immediately from a checkout that is not the
// registered one, before compiling or touching dist/. Otherwise it compiles this system's
// release binary into dist/, puts the UI package beside it, and runs that binary's
// `fleetctl upgrade`, which replaces the installed fleetctl and the installed FleetView mod.
const cwd = process.cwd();
const registered = registeredCopyElsewhere(cwd);
if (registered !== null) {
  const main = mainCheckoutOf(cwd) ?? cwd;
  const home = homeElsewhere(registered.path, registered.name);
  const isHome = home !== null && sameFolder(home, main);
  console.error(
    isHome
      ? `fleetctl upgrade: ${main} is the home of ${registered.name}, but the registered copy is ${registered.path}. Run fleetctl consolidate to move the registration to its home, or upgrade from ${registered.path} (nothing was changed or removed)`
      : `fleetctl upgrade: ${cwd} is a stray clone of ${registered.name}; the registered one is ${registered.path}. Run the upgrade from there (nothing was changed or removed)`,
  );
  process.exit(1);
}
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
