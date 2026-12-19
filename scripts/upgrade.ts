import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  homeElsewhere,
  mainCheckoutOf,
  registeredCopyElsewhere,
  sameFolder,
} from "../src/clones.ts";
import { installDependencies } from "../src/dependency-install.ts";
import { buildIco, readInsigniaPngs } from "../src/insignia.ts";
import { cleanCopyAllowed } from "../src/land-update-guard.ts";
import { FLEETCTL_IDENTIFIER, signFleetctl } from "../src/mac-signing.ts";
import { artifactFor, buildArgs, buildLabel } from "./release-targets.ts";

// `bun run upgrade [-- <fleetctl upgrade flags>]`: the one command that updates an installed
// FleetCommand from this checkout. It refuses immediately from a checkout that is not the
// registered one, before compiling or touching dist/. Otherwise it compiles this system's
// release binary into dist/, puts the UI package beside it, and runs that binary's
// `fleetctl upgrade`, which replaces the installed fleetctl and the installed FleetView mod.
const cwd = process.cwd();
const registered = registeredCopyElsewhere(cwd);
// T142: a landing updates from a clean copy on main (FLEETCTL_CLEAN_COPY=1) when the registered
// checkout is on another branch or has uncommitted work; only such a copy passes.
if (registered !== null && !cleanCopyAllowed(mainCheckoutOf(cwd) ?? cwd)) {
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
// T167: a branch that added a dependency broke the build ("Could not resolve") on machines that had
// not run `bun install`. Install from the lockfile first; a failure stops here with its reason.
const installed = installDependencies(cwd);
if (!installed.ok) {
  console.error(`upgrade: ${installed.reason}`);
  process.exit(1);
}
// This system's build: Windows, macOS or Linux, on x64 or arm64.
const target = artifactFor(process.platform, process.arch);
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
// On a Mac, sign the build with the local identity so the keychain's "Always Allow" survives
// upgrades (an ad-hoc build is a new program to the keychain each time). It works from Terminal
// and over SSH (the identity lives in its own keychain). A failed signing says why and never
// stops the upgrade; `fleetctl upgrade` then keeps an installed fleetctl that is signed.
if (process.platform === "darwin") {
  const program = join("dist", target.file);
  const signed = signFleetctl(program);
  if (signed.kind === "signed")
    console.log(
      `signed ${program} as ${FLEETCTL_IDENTIFIER}${signed.created ? " (made the local signing certificate in its own keychain)" : ""}`,
    );
  else
    console.error(
      `could not sign ${program} as ${FLEETCTL_IDENTIFIER}: ${signed.reason}. An installed fleetctl signed as ${FLEETCTL_IDENTIFIER} is kept; an ad-hoc one is replaced and the keychain will ask for your password again`,
    );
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
