// `fleetctl services` (task P10.SS1.SH1.T116): the Mac's services, whether each answers, and the launch agents
// that bring them back. The work is in src/mac-services.ts.
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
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
  let file: ServicesFile | undefined;
  try {
    file = readServices(fleetHome);
  } catch (e) {
    o.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
  if (sub !== "check" && sub !== "ensure" && sub !== "install") {
    o.err(SERVICES_USAGE);
    return 1;
  }
  if (file === undefined) {
    o.err(
      `no ${servicesPath(fleetHome)}: copy examples/mac-services.json there (docs/development.md, "The Mac after a reboot")`,
    );
    return 1;
  }
  if (sub === "check") {
    const answers: Answer[] = checkAll(file, run);
    if (args.includes("--json")) o.out(JSON.stringify({ services: answers }));
    else for (const l of formatCheck(file, answers)) o.out(l);
    const down = answers.filter((a) => !a.ok);
    if (args.includes("--post") && down.length) {
      const why = await postToOwner(
        file,
        `On the Mac, ${down.length} service${down.length === 1 ? " does" : "s do"} not answer: ${down.map((a) => `${a.name} (${a.saw})`).join(", ")}`.slice(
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
      o.err(
        `no service named ${args[1] ?? "(none)"} in ${servicesPath(fleetHome)}`,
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
