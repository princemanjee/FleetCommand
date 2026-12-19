// Whether this machine is one of FleetCommand's Linux test containers (containers/linux): the image installs the keeper,
// `fleet-install`, which keeps the container's FleetCommand copy on its host's main. A container follows its host and
// never acts for the fleet: it does not spread an upgrade (src/fleet-upgrade.ts) and does not raise the docs update
// decision (src/docs-publish.ts, task P10.SS1.SH1.T157).
import { existsSync } from "node:fs";

/** What a FleetCommand Linux container's image installs (containers/linux/*.Dockerfile). */
export const CONTAINER_KEEPER = "/usr/local/bin/fleet-install";

/**
 * Set to 1 to leave the container check out. The test preload sets it, since the containers run the suite too and a
 * test of the plan home's behaviour must not change with the machine it runs on.
 */
export const NO_CONTAINER_CHECK_ENV = "FLEETCTL_NO_CONTAINER_CHECK";

/** Whether this is a FleetCommand Linux container kept by `fleet-install`. */
export function isFleetContainer(
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (env[NO_CONTAINER_CHECK_ENV] === "1") return false;
  return exists(CONTAINER_KEEPER);
}
