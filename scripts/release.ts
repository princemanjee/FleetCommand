import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { buildArgs, RELEASE_TARGETS } from "./release-targets.ts";

// Build every release artifact into dist/. The Bun executable that runs this
// script is the one that compiles, so no other toolchain is needed.
for (const t of RELEASE_TARGETS) {
  console.log(`building ${t.file} (${t.target})`);
  const r = spawnSync(process.execPath, buildArgs(t), { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`release build failed for ${t.target}`);
    process.exit(r.status ?? 1);
  }
}

// Ship the UI package (layouts, mods, themes) beside the binaries, so
// `fleetctl install ui` finds it next to the executable it runs from.
mkdirSync("dist", { recursive: true });
for (const category of ["layouts", "mods", "themes"]) {
  if (!existsSync(category)) continue;
  rmSync(`dist/${category}`, { recursive: true, force: true });
  cpSync(category, `dist/${category}`, { recursive: true });
}
// The First Mate's contract beside the binaries, where `fleetctl hq` looks for it when it
// runs from a release rather than a checkout.
cpSync("docs/supervisor-contract.md", "dist/supervisor-contract.md");
// The history of FleetCommand's own entries, so an install upgrades a copy older than the
// installer: made fresh from git where this is a checkout, else the committed copy.
const history = spawnSync(
  process.execPath,
  ["scripts/generate-ui-history.ts", "dist/ui-history.json"],
  { stdio: "inherit" },
);
if (history.status !== 0 && existsSync("ui-history.json"))
  cpSync("ui-history.json", "dist/ui-history.json");
console.log(`built ${RELEASE_TARGETS.length} artifacts in dist/`);
