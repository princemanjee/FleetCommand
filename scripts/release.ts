import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { buildIco, readInsigniaPngs } from "../src/insignia.ts";
import {
  buildArgs,
  buildLabel,
  RELEASE_TARGETS,
  windowsIconBuilds,
} from "./release-targets.ts";

// Build every release artifact into dist/. The Bun executable that runs this
// script is the one that compiles, so no other toolchain is needed. Every binary carries the
// same build label, so `fleetctl --version` names the commit and date.
const label = buildLabel();
// The Starfleet insignia is the icon of the Windows program (ticket 34).
mkdirSync("dist", { recursive: true });
const insigniaIco = "dist/insignia.ico";
writeFileSync(insigniaIco, buildIco(readInsigniaPngs("assets/insignia")));
for (const t of RELEASE_TARGETS) {
  // Bun puts the icon in only when it runs on Windows; built elsewhere, the Windows binary
  // gets the insignia from the `fleetctl upgrade` that installs it on the PC.
  const iconNote =
    t.target.startsWith("bun-windows") && !windowsIconBuilds(t, insigniaIco)
      ? ", icon added on install"
      : "";
  console.log(`building ${t.file} (${t.target}${iconNote})`);
  const r = spawnSync(
    process.execPath,
    buildArgs(t, "dist", label, insigniaIco),
    {
      stdio: "inherit",
    },
  );
  if (r.status !== 0) {
    console.error(`release build failed for ${t.target}`);
    process.exit(r.status ?? 1);
  }
}

// Ship the UI package (layouts, mods, themes) beside the binaries, so
// `fleetctl install ui` finds it next to the executable it runs from.
mkdirSync("dist", { recursive: true });
for (const category of ["layouts", "mods", "themes", "assets", "skills"]) {
  if (!existsSync(category)) continue;
  rmSync(`dist/${category}`, { recursive: true, force: true });
  cpSync(category, `dist/${category}`, { recursive: true });
}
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
