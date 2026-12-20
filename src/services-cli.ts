// `fleetctl services` (tasks P10.SS1.SH1.T116 and P27.SS1.SH1.T1): the fleet's services, which machine hosts each,
// whether each answers, and the launch agents that bring the Mac's back. The probes are in src/mac-services.ts,
// the hosts and the list in src/services.ts.
import { getFleetHome, listSpacedocks, thisSector } from "./fleet-home.ts";
import {
  type Answer,
  checkAll,
  ensureService,
  formatCheck,
  installAgents,
  type Runner,
  readServices,
  realRun,
  SERVICES_USAGE,
  type ServicesFile,
  servicesPath,
} from "./mac-services.ts";
import { type MailboxOptions, say } from "./mailbox.ts";
import {
  formatList,
  listRows,
  localServices,
  recordCheck,
} from "./services.ts";

import { migrate } from "./services-migrate.ts";
import { moveService } from "./services-move.ts";
/** The owner's name in the team chat (FleetView's HUMAN_NAME). */
export const OWNER_CHAT_NAME = "ty";

export interface ServicesCliOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  run?: Runner;
}

/** Post one line to the owner in the team chat of the file's spacedock (default FleetCommand). */
export async function postToOwner(
  file: ServicesFile,
  line: string,
  fleetHome: string,
  o: MailboxOptions = {},
): Promise<string | undefined> {
  const name = file.chat ?? "FleetCommand";
  const sd = listSpacedocks({ fleetHome }).find(
    (s) => s.name === name && s.exists,
  );
  if (sd === undefined)
    return `no spacedock named ${name} on this machine: not posted`;
  await say(sd.path, "watcher", OWNER_CHAT_NAME, line, o);
  return undefined;
}

export async function runServicesCommand(
  args: string[],
  o: ServicesCliOptions,
): Promise<number> {
  const fleetHome = o.fleetHome ?? getFleetHome();
  const run = o.run ?? realRun;
  const sub = args[0];
  if (
    sub !== "list" &&
    sub !== "migrate" &&
    sub !== "check" &&
    sub !== "ensure" &&
    sub !== "install" &&
    sub !== "move"
  ) {
    o.err(SERVICES_USAGE);
    return 1;
  }
  if (sub === "migrate") {
    try {
      o.out(migrate(fleetHome).line);
      return 0;
    } catch (e) {
      o.err(e instanceof Error ? e.message : String(e));
      return 1;
    }
  }

  if (sub === "move") {
    // Parse arguments: services move <name> --to <machine> [--dry-run]
    const serviceName = args[1];
    if (!serviceName) {
      o.err("Usage: fleetctl services move <name> --to <machine>");
      return 1;
    }

    const toIndex = args.indexOf("--to");
    if (toIndex === -1) {
      o.err("Usage: fleetctl services move <name> --to <machine>");
      return 1;
    }

    const targetHost = args[toIndex + 1];
    if (!targetHost) {
      o.err("Usage: fleetctl services move <name> --to <machine>");
      return 1;
    }

    const dryRun = args.includes("--dry-run");

    const success = await moveService(serviceName, targetHost, {
      out: o.out,
      err: o.err,
      fleetHome,
      run,
      dryRun,
    });

    return success ? 0 : 1;
  }
  let all: ServicesFile | undefined;
  try {
    all = readServices(fleetHome);
  } catch (e) {
    o.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  if (all === undefined) {
    o.err(
      `no ${servicesPath(fleetHome)}: copy examples/services.json there (docs/development.md, "The Mac after a reboot")`,
    );
    return 1;
  }
  // Every command but list works on the services this machine hosts, and no others.
  const file = localServices(all, fleetHome);
  if (sub === "list") {
    if (args.includes("--check")) recordCheck(fleetHome, checkAll(file, run));
    const rows = listRows(all, fleetHome);
    if (args.includes("--json"))
      o.out(
        JSON.stringify({
          this_host: thisSector({ fleetHome }),
          services: rows,
        }),
      );
    else for (const l of formatList(rows)) o.out(l);
    return 0;
  }
  if (sub === "check") {
    const answers: Answer[] = checkAll(file, run);
    recordCheck(fleetHome, answers);
    if (args.includes("--json")) o.out(JSON.stringify({ services: answers }));
    else for (const l of formatCheck(file, answers)) o.out(l);
    const down = answers.filter((a) => !a.ok);
    if (args.includes("--post") && down.length) {
      const who = thisSector({ fleetHome });
      const why = await postToOwner(
        file,
        `On ${who === "macos" ? "the Mac" : who}, ${down.length} service${down.length === 1 ? " does" : "s do"} not answer: ${down.map((a) => `${a.name} (${a.saw})`).join(", ")}`.slice(
          0,
          480,
        ),
        fleetHome,
      ).catch((e) => (e instanceof Error ? e.message : String(e)));
      if (why) o.err(why);
    }
    return down.length ? 1 : 0;
  }
  if (sub === "ensure") {
    const def = file.services.find((s) => s.name === args[1]);
    if (def === undefined) {
      const elsewhere = all.services.some((s) => s.name === args[1]);
      o.err(
        elsewhere
          ? `${args[1]} is not hosted on this machine (${thisSector({ fleetHome })}); see fleetctl services list`
          : `no service named ${args[1] ?? "(none)"} in ${servicesPath(fleetHome)}`,
      );
      return 1;
    }
    o.out(
      `${new Date().toISOString()} ${ensureService(def, fleetHome, { run })}`,
    );
    return 0;
  }
  const at = args.indexOf("--fleetctl");
  const fleetctl = at > 0 ? args[at + 1] : undefined;
  if (at > 0 && !fleetctl) {
    o.err(SERVICES_USAGE);
    return 1;
  }
  return installAgents(file, {
    run,
    out: o.out,
    dryRun: args.includes("--dry-run"),
    ...(fleetctl ? { fleetctl } : {}),
  });
}
