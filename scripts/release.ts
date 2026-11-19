import { spawnSync } from "node:child_process";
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
console.log(`built ${RELEASE_TARGETS.length} artifacts in dist/`);
