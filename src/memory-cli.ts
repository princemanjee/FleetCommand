// `fleetctl memory` (plan task 87): designate, adopt, hub start, writer and status for
// Memory Alpha. The logic is in src/memory-alpha.ts.
import { createHcClient, HcError } from "./herdr/client.ts";
import {
  connectHc,
  type ConnectOptions,
  type HcSession,
} from "./herdr/transport.ts";
import {
  adopt,
  claimWriter,
  designate,
  HUB_PORT,
  MemoryError,
  type MemoryOptions,
  memoryStatus,
  releaseWriter,
  type RunKept,
  startHub,
} from "./memory-alpha.ts";

export const MEMORY_USAGE = `Usage: fleetctl memory status [--json]
       fleetctl memory designate <sector>
       fleetctl memory adopt [--archive <path>]
       fleetctl memory hub start [--port N] [--public-address URL]
       fleetctl memory writer claim <name> | release`;

export interface MemoryCommandOptions extends MemoryOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** Tests pass a fake runner instead of the core. */
  run?: RunKept;
  fetchFn?: typeof fetch;
}

function flag(args: string[], name: string): string | undefined | null {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  return args[i + 1] ?? null;
}

export async function runMemoryCommand(
  args: string[],
  o: MemoryCommandOptions,
): Promise<number> {
  const [sub, ...rest] = args;
  try {
    if (sub === "status" && rest.every((a) => a === "--json")) {
      const st = await memoryStatus({ ...o, fetchFn: o.fetchFn });
      if (rest.includes("--json")) o.out(JSON.stringify(st));
      else {
        o.out(
          `designated Sector: ${st.designated_sector}${st.this_sector === st.designated_sector ? " (this one)" : ""}`,
        );
        o.out(`archive: ${st.archive.path ?? "not adopted"}`);
        o.out(
          st.hub.count === 0
            ? "hub: none"
            : `hub: ${st.hub.address} (${st.hub.reachable ? "answering" : `not answering: ${st.hub.reason ?? "unknown"}`})`,
        );
        o.out(
          `writer: only the ${st.writer.allowed}${st.writer.current ? `; held by ${st.writer.current}` : "; free"}`,
        );
        for (const s of st.star_sectors)
          o.out(
            `star sector ${s.name}${s.decks.length ? ` (decks: ${s.decks.map((d) => d.name).join(", ")})` : ""}`,
          );
      }
      return 0;
    }
    if (sub === "designate" && rest.length === 1) {
      designate(rest[0] as string, o);
      o.out(`designated Sector: ${rest[0]}`);
      return 0;
    }
    if (
      sub === "adopt" &&
      (rest.length === 0 || (rest.length === 2 && rest[0] === "--archive"))
    ) {
      const r = adopt({ ...o, archivePath: rest[1] });
      o.out(
        `adopted ${r.archive_path} (${r.source}) with ${r.side_files.length} side file(s)`,
      );
      return 0;
    }
    if (sub === "hub" && rest[0] === "start") {
      const port = flag(rest, "--port");
      const pub = flag(rest, "--public-address");
      if (port === null || pub === null) return usage(o);
      const hub = await startHub(o.run ?? coreRunner(o), {
        ...o,
        port: port === undefined ? HUB_PORT : Number(port),
        publicAddress: pub,
      });
      o.out(`hub started in ${hub.terminal} at ${hub.address}`);
      return 0;
    }
    if (sub === "writer" && rest[0] === "claim" && rest.length === 2) {
      const c = claimWriter(rest[1] as string, o);
      o.out(`writer claimed by ${c.holder}`);
      return 0;
    }
    if (sub === "writer" && rest[0] === "release" && rest.length === 1) {
      o.out(releaseWriter(o) ? "writer released" : "no writer was held");
      return 0;
    }
  } catch (e) {
    if (e instanceof MemoryError || e instanceof HcError) {
      o.err(`fleetctl memory: ${e.message}`);
      return 1;
    }
    throw e;
  }
  return usage(o);
}

function usage(o: MemoryCommandOptions): number {
  o.err(MEMORY_USAGE);
  return 1;
}

/** The real runner: a kept terminal through herdr-core (never the default session's terminals otherwise). */
function coreRunner(o: MemoryCommandOptions): RunKept {
  return async (argv, opts) => {
    const session = await (o.connect ?? connectHc)(o.connectOptions);
    try {
      const client = createHcClient(session);
      await client.hello();
      const r = await client.call("terminal.run", {
        argv,
        on: opts.on,
        name: opts.name,
        keep: true,
      });
      return { address: r.address };
    } finally {
      session.close();
    }
  };
}
