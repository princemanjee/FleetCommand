// Does the made-up fleetctl hide this computer? (task P24.SS3.SH1.T6)
//
//   bun scripts/manual-mask-check.ts
//
// Compiles scripts/manual-fleet-cli.ts as the picture script does, asks it for the machine's name and figures, and
// says for each whether it is the made-up one. It never prints a real value.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "fc-manual-mask-"));
const bin = join(dir, process.platform === "win32" ? "f.exe" : "f");
let bad = 0;
try {
  const cli = join(here, "scripts", "manual-fleet-cli.ts");
  const built = spawnSync(
    process.execPath,
    ["build", "--compile", cli, "--outfile", bin],
    { encoding: "utf8", windowsHide: true },
  );
  if (built.status !== 0) throw new Error(built.stderr);
  const env = {
    ...process.env,
    FC_MANUAL_HOST: "made-up",
    FC_MANUAL_OS: "win32",
    FC_MANUAL_HOME: dir,
    FLEET_HOME: join(dir, "fleet"),
  };
  console.log(`bun ${Bun.version}, ${cpus().length} cores here`);
  for (const a of [
    ["sector", "here", "--json"],
    ["stats", "--json"],
  ]) {
    const r = spawnSync(bin, a, { env, encoding: "utf8", windowsHide: true });
    const text = `${r.stdout}${r.stderr}`;
    const real = text.toLowerCase().includes(hostname().toLowerCase());
    let cores: unknown;
    try {
      cores = JSON.parse(r.stdout).cpu?.cores;
    } catch {}
    if (real || (cores !== undefined && cores !== 12)) bad++;
    console.log(
      `${a.join(" ")}: exit ${r.status}, real name ${real ? "SHOWN" : "hidden"}, made-up name ${text.includes("made-up") ? "shown" : "absent"}${cores === undefined ? "" : `, ${cores} cores`}`,
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(bad ? 1 : 0);
