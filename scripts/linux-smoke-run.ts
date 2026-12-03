// `bun run smoke:linux`: on the Mac, the Linux smoke run and test suite in the Mac's Linux
// containers over SSH (scripts/linux-smoke-containers.ts); on Windows, the smoke run through WSL
// (scripts/linux-smoke.ts), which takes no options.
import { dirname, resolve } from "node:path";
import {
  type ContainerSmokeOptions,
  parseSmokeArgs,
  realContainerDeps,
  runContainerSmoke,
} from "./linux-smoke-containers.ts";
import { runLinuxSmoke } from "./linux-smoke.ts";

const args = process.argv.slice(2);
let code: number;
if (process.platform === "darwin") {
  let o: ContainerSmokeOptions;
  try {
    o = parseSmokeArgs(args);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  const deps = realContainerDeps(resolve(dirname(import.meta.dir)));
  try {
    code = await runContainerSmoke(o, deps);
  } finally {
    deps.dispose();
  }
} else {
  if (args.length > 0) {
    console.error(
      "smoke:linux: options are for the Mac's Linux containers; through WSL it takes none",
    );
    process.exit(2);
  }
  code = await runLinuxSmoke({
    out: (l) => console.log(l),
    distro: process.env.FLEET_SMOKE_WSL_DISTRO,
  });
}
process.exit(code);
