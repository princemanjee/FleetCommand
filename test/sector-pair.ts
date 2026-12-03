// The two-Sector tests on any system (ADR 0003). On Windows and macOS this machine is `windows` or
// `macos` and the paired list is the default. On a system with no built-in Sector (Linux), the
// suite's throwaway fleet home names this machine `fc-linux` and pairs it with `macos`, as a Linux
// fleet would, so the same tests run there too.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { otherSector, sectorOf } from "../src/verify-sectors.ts";

export const LINUX_TEST_SECTOR = "fc-linux";

export function pairThisMachine(
  fleetHome: string,
  platform: string = process.platform,
): { local: string; remote: string; sectors: string[] } {
  const builtin = sectorOf(platform);
  if (builtin !== null)
    return {
      local: builtin,
      remote: otherSector(builtin),
      sectors: ["windows", "macos"],
    };
  const sectors = [LINUX_TEST_SECTOR, "macos"];
  mkdirSync(fleetHome, { recursive: true });
  writeFileSync(
    join(fleetHome, "settings.json"),
    `${JSON.stringify({ schema_version: 1, fleet_name: LINUX_TEST_SECTOR, sector: LINUX_TEST_SECTOR, paired_sectors: sectors }, null, 2)}\n`,
  );
  return { local: LINUX_TEST_SECTOR, remote: "macos", sectors };
}
