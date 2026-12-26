// `fleetctl services` (tasks P10.SS1.SH1.T116 and P27.SS1.SH1.T1): the fleet's services, which machine hosts each,
// whether each answers, and the launch agents that bring the Mac's back. The probes are in src/mac-services.ts,
// the hosts and the list in src/services.ts.
import { readFileSync } from "node:fs";
import { getFleetHome, listSpacedocks, thisSector } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc, type HcSession } from "./herdr/transport.ts";
import {
  type Answer,
  checkAll,
  ensureService,
  formatCheck,
  installAgents,
  probe,
  type Runner,
  realRun,
  SERVICES_USAGE,
  type ServicesFile,
  servicesPath,
} from "./mac-services.ts";
import { type MailboxOptions, say } from "./mailbox.ts";
import { homePeers, type SectorEntry } from "./plan-home-cli.ts";
import { execOnSector, listSectors } from "./sector.ts";
import {
  formatList,
  hereIn,
  listRows,
  localServices,
  recordCheck,
} from "./services.ts";
import {
  activeSummary,
  decideVote,
  readVoterState,
  writeVoterState,
} from "./services-backup.ts";
import {
  CHOOSE_COMMANDS,
  CHOOSE_USAGE,
  probeSent,
  runChooseCommand,
} from "./services-choose-cli.ts";
import type { DataDocker } from "./services-data.ts";
import { openFleet, type ServicesFleet, syncList } from "./services-fleet.ts";
import { migrate } from "./services-migrate.ts";
import { startService, stopService } from "./services-program.ts";
import { type ExecOn, moveService } from "./services-move.ts";
import { readList } from "./services-store.ts";
/** The owner's name in the team chat (FleetView's HUMAN_NAME). */
export const OWNER_CHAT_NAME = "ty";

export interface ServicesCliOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  run?: Runner;
  /** Runs a program on a machine, for `services move`; tests pass a fake. */
  exec?: ExecOn;
  /** The fleet's machines; tests pass a made-up one. A command given a fleet home and no fleet reaches no machine. */
  fleet?: ServicesFleet;
  readStdin?: () => string;
  /** The Docker that `services data` works with; tests give a made-up one. */
  docker?: DataDocker;
  sleep?: (ms: number) => Promise<void>;
  probeWithinMs?: number;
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
  const fleet = async (): Promise<ServicesFleet> =>
    o.fleet ?? (await openFleet(fleetHome));
  const reaches = o.fleet !== undefined || o.fleetHome === undefined;
  if (sub !== undefined && CHOOSE_COMMANDS.includes(sub))
    return runChooseCommand(args, { ...o, fleetHome, fleet, run });
  // Containers go the way of `services set`, which leaves the old one running until the new one answers.
  const moved =
    sub === "move"
      ? readList(fleetHome)?.services.find((s) => s.name === args[1])
      : undefined;
  if (moved?.container || moved?.read_from || moved?.with) {
    const to = args[args.indexOf("--to") + 1];
    if (args.includes("--to") && to)
      return runChooseCommand(
        [
          "set",
          args[1] as string,
          "--primary",
          to,
          ...args.filter((a) => a === "--dry-run" || a === "--json"),
        ],
        { ...o, fleetHome, fleet, run },
      );
  }
  if (
    sub !== "list" &&
    sub !== "migrate" &&
    sub !== "check" &&
    sub !== "ensure" &&
    sub !== "install" &&
    sub !== "move" &&
    sub !== "stop" &&
    sub !== "start" &&
    sub !== "probe" &&
    sub !== "vote" &&
    sub !== "active"
  ) {
    o.err(`${SERVICES_USAGE}\n${CHOOSE_USAGE}`);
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

    let session: HcSession | undefined;
    const here = thisSector({ fleetHome });
    const exec: ExecOn = async (host, argv, timeoutMs) => {
      if (host.toLowerCase() === here.toLowerCase())
        return run(argv, timeoutMs);
      try {
        session ??= await connectHc();
        const r = await execOnSector(createHcClient(session), argv, {
          on: host,
          timeout: Math.ceil(timeoutMs / 1000),
        });
        return {
          code: r.timedOut ? 124 : (r.code ?? 1),
          stdout: Buffer.from(r.stdout).toString("utf8"),
        };
      } catch (e) {
        return {
          code: 1,
          stdout: `cannot reach ${host}: ${e instanceof Error ? e.message : e}`,
        };
      }
    };
    // Every machine that keeps OmniRoute's address: this one and each connected peer (never a container or sandbox).
    const machines = async (): Promise<string[]> => {
      session ??= await connectHc();
      const listed = ((await listSectors(createHcClient(session))).machines ??
        []) as unknown as SectorEntry[];
      return [here, ...homePeers(listed).map((m) => m.name)];
    };
    try {
      const success = await moveService(serviceName, targetHost, {
        out: o.out,
        err: o.err,
        fleetHome,
        run,
        exec: o.exec ?? exec,
        dryRun,
        ...(o.exec ? {} : { machines }),
      });
      return success ? 0 : 1;
    } finally {
      session?.close();
    }
  }
  if (sub === "probe" && args[1] === "-") {
    try {
      const a = probeSent(
        (o.readStdin ?? (() => readFileSync(0, "utf8")))(),
        run,
        fleetHome,
      );
      o.out(a.saw);
      return a.ok ? 0 : 1;
    } catch (e) {
      o.err(e instanceof Error ? e.message : String(e));
      return 1;
    }
  }
  /** Give this machine's list and checks to the others and take theirs; a machine that is away is no error. */
  const exchange = async (): Promise<void> => {
    if (!reaches) return;
    const f = await fleet();
    try {
      await syncList(fleetHome, f);
    } finally {
      f.close();
    }
  };
  let all: ServicesFile | undefined;
  try {
    all = readList(fleetHome);
    if (all === undefined && sub === "list") {
      // The list is the fleet's: a machine that has none yet takes it from one that has.
      await exchange();
      all = readList(fleetHome);
    }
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
  if (sub === "vote") {
    const service = args[1];
    const candAt = args.indexOf("--candidate");
    const termAt = args.indexOf("--term");
    const candidate = candAt >= 0 ? args[candAt + 1] : undefined;
    const term = termAt >= 0 ? Number(args[termAt + 1]) : Number.NaN;
    if (!service || !candidate || !Number.isInteger(term) || term <= 0) {
      o.err(
        "Usage: fleetctl services vote <service> --candidate <machine> --term <n> [--holder-alive] [--json]",
      );
      return 2;
    }
    const list = readList(fleetHome);
    const def = list?.services.find((s) => s.name === service);
    if (!def?.backup) {
      o.err(`service ${service} has no backup configured`);
      return 1;
    }
    const currentHolder = def.active?.holder ?? def.primary ?? def.host ?? null;
    const holderAlive = args.includes("--holder-alive");
    const nowMono = performance.now();
    const state = readVoterState(fleetHome, service, nowMono);
    const decision = decideVote(
      state,
      { candidate, term, holderAlive, currentHolder },
      nowMono,
    );
    if (decision.grant) writeVoterState(fleetHome, service, decision.nextState);
    if (args.includes("--json"))
      o.out(
        JSON.stringify({
          service,
          candidate,
          term,
          grant: decision.grant,
          why: decision.why,
        }),
      );
    else o.out(`${decision.grant ? "grant" : "deny"}: ${decision.why}`);
    return decision.grant ? 0 : 1;
  }
  if (sub === "active") {
    const list = readList(fleetHome);
    if (!list) {
      o.err(`no ${servicesPath(fleetHome)}: copy examples/services.json there`);
      return 1;
    }
    const voterCount = Object.keys(list.machines ?? {}).length || undefined;
    const only = args[1] && !args[1].startsWith("--") ? args[1] : undefined;
    const items = list.services
      .filter((s) => s.backup && (!only || s.name === only))
      .map((s) => ({ name: s.name, ...activeSummary(s, voterCount) }));
    if (args.includes("--json")) o.out(JSON.stringify({ services: items }));
    else if (items.length === 0) o.out("no services have a backup configured");
    else
      for (const it of items) {
        const note = it.notice ? ` (${it.notice})` : "";
        o.out(
          `${it.name}: ${it.holder ?? "unset"} (${it.role ?? "unknown"}, term ${it.term}) — ${it.reason}${note}`,
        );
      }
    return 0;
  }
  if (sub === "list") {
    if (args.includes("--check"))
      recordCheck(fleetHome, checkAll(file, run), {}, undefined, all.machines);
    const rows = listRows(all, fleetHome);
    if (args.includes("--json"))
      o.out(
        JSON.stringify({
          this_host: hereIn(all.machines, { fleetHome }),
          services: rows,
        }),
      );
    else for (const l of formatList(rows)) o.out(l);
    return 0;
  }
  if (sub === "check") {
    const answers: Answer[] = checkAll(file, run);
    recordCheck(fleetHome, answers, {}, undefined, all.machines);
    // Where no launch agent keeps a program, the watcher does.
    if (args.includes("--start"))
      for (const a of answers) {
        const def = file.services.find((s) => s.name === a.name);
        if (!a.ok && def?.start && !def.container)
          o.err(startService(def, fleetHome, { run }));
      }
    // The watcher runs this every five minutes, which is what evens out the machines' lists.
    await exchange().catch((e) =>
      o.err(e instanceof Error ? e.message : String(e)),
    );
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
  if (sub === "stop" || sub === "start" || sub === "probe") {
    // What `services move` runs on the machine that hosts (or will host) the service: any service in the list.
    const def = all.services.find((s) => s.name === args[1]);
    if (def === undefined) {
      o.err(
        `no service named ${args[1] ?? "(none)"} in ${servicesPath(fleetHome)}`,
      );
      return 1;
    }
    if (sub === "probe") {
      const a = probe(def, run);
      o.out(a.saw);
      return a.ok ? 0 : 1;
    }
    if (sub === "start") {
      o.out(startService(def, fleetHome, { run }));
      return 0;
    }
    try {
      o.out(`${def.name}: ${stopService(def, { run })}`);
      return 0;
    } catch (e) {
      o.err(e instanceof Error ? e.message : String(e));
      return 1;
    }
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
