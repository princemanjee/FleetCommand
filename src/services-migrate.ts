// `fleetctl services migrate` (task P27.SS1.SH1.T1, ADR 0010): the Mac-only mac-services.json becomes the
// fleet-wide services.json. One shot, safe to run again: once services.json is there it is only checked, never
// rewritten, and mac-services.json is no longer read (it is left in place, not deleted).
import { existsSync, writeFileSync } from "node:fs";
import {
  EVERY,
  legacyServicesPath,
  MAC_SECTOR,
  readServices,
  type ServiceDef,
  type ServicesFile,
  servicesPath,
} from "./mac-services.ts";

/** Services a rule keeps on the Mac (rule pack section 7: Docker and containers on the Mac only). */
const DOCKER_ROWS = new Set([
  "docker-desktop",
  "apex-site",
  "gambit-site",
  "apex-supabase",
  "gambit-supabase",
  "hindsight",
  "open-webui",
  "guacamole",
  "guacd",
  "guacd-drive",
]);
export const RULE_DOCKER =
  "rule pack section 7: Docker and containers run on the Mac only";
export const RULE_LOCAL_MODELS =
  "rule pack section 7: local models run on the Mac first";
export const RULE_LIVE_STORE =
  "ADR 0012 (D6): the live store runs on the Mac in Docker";

/** Services the owner's D2 says may move off the Mac (task P27.SS1.SH1.T2). */
const MOVABLE_ROWS = new Set(["omniroute"]);

/** What the Mac's legacy list becomes: every row on the Mac, the locked ones named, plus the fleet-wide rows. */
export function migrateFile(legacy: ServicesFile): ServicesFile {
  const rows: ServiceDef[] = [];
  for (const s of legacy.services) {
    if (s.name === "fleet-watcher") {
      rows.push({ ...s, host: EVERY, may_run_on: [EVERY] });
      continue;
    }
    const lock =
      DOCKER_ROWS.has(s.name) || /^fc-/.test(s.name)
        ? RULE_DOCKER
        : s.name === "omlx"
          ? RULE_LOCAL_MODELS
          : undefined;
    const may = MOVABLE_ROWS.has(s.name) ? [MAC_SECTOR, "pc"] : [MAC_SECTOR];
    rows.push({
      ...s,
      host: MAC_SECTOR,
      may_run_on: may,
      ...(lock ? { locked: lock } : {}),
    });
  }
  if (!rows.some((r) => r.name === "plan-home"))
    rows.push({
      name: "plan-home",
      what: "the plan home: the machine that holds the one plan (fleetctl plan home <sector>)",
      probe: { planHome: true },
      keeper: "the fleet setting plan_home_sector",
      host_setting: "plan_home_sector",
    });
  if (!rows.some((r) => r.name === "live-store"))
    rows.push({
      name: "live-store",
      what: "the live store FleetView reads (epic P26)",
      probe: { docker: "fc-live-store" },
      keeper: "docker restart unless-stopped",
      host: MAC_SECTOR,
      may_run_on: [MAC_SECTOR],
      locked: RULE_LIVE_STORE,
      planned: "epic P26 has not built it yet",
    });
  return { ...(legacy.chat ? { chat: legacy.chat } : {}), services: rows };
}

export function formatServicesFile(f: ServicesFile): string {
  return `${JSON.stringify(f, null, 2)}\n`;
}

/** `fleetctl services migrate`: write services.json from mac-services.json. Safe to run again. */
export function migrate(fleetHome: string): { wrote: boolean; line: string } {
  const to = servicesPath(fleetHome);
  if (existsSync(to)) {
    readServices(fleetHome); // refuses a file that breaks a lock
    return { wrote: false, line: `${to} is already there; nothing to do` };
  }
  const from = legacyServicesPath(fleetHome);
  if (!existsSync(from))
    return {
      wrote: false,
      line: `no ${from} to migrate: copy examples/services.json to ${to}`,
    };
  const legacy = readServices(fleetHome) as ServicesFile;
  const out = migrateFile(legacy);
  writeFileSync(to, formatServicesFile(out));
  // The new file must read back whole before the old one is left behind.
  readServices(fleetHome);
  return {
    wrote: true,
    line: `wrote ${to} (${out.services.length} services) from ${from}; ${from} is no longer read`,
  };
}
