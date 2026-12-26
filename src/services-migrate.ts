// `fleetctl services migrate` (task P27.SS1.SH1.T1, ADR 0010): the Mac-only mac-services.json becomes the
// fleet-wide services.json. One shot, safe to run again: once services.json is there it is only checked, never
// rewritten, and mac-services.json is no longer read (it is left in place, not deleted). Nobody has to run it: an old
// list is read as the new one, and the first change or exchange with another machine writes it (src/services-store.ts).
import {
  hasServicesFile,
  legacyServicesPath,
  readServices,
  servicesPath,
} from "./mac-services.ts";
import { readList, writeList } from "./services-store.ts";

/** `fleetctl services migrate`: write services.json from mac-services.json. Safe to run again. */
export function migrate(fleetHome: string): { wrote: boolean; line: string } {
  const to = servicesPath(fleetHome);
  if (hasServicesFile(fleetHome)) {
    readServices(fleetHome); // refuses a file that breaks a lock
    return { wrote: false, line: `${to} is already there; nothing to do` };
  }
  const from = legacyServicesPath(fleetHome);
  const list = readList(fleetHome, true);
  if (list === undefined)
    return {
      wrote: false,
      line: `no ${from} to migrate: copy examples/services.json to ${to}`,
    };
  writeList(fleetHome, list);
  return {
    wrote: true,
    line: `wrote ${to} (${list.services.length} services) from ${from}; ${from} is no longer read`,
  };
}
