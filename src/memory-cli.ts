// `fleetctl memory` (plan task 87): designate, adopt, hub start, writer and status for
// Memory Alpha. The logic is in src/memory-alpha.ts.
import { existsSync, readFileSync } from "node:fs";
import { SILO_DIR } from "./commission.ts";
import { HcError } from "./herdr/client.ts";
import type { ConnectOptions, HcSession } from "./herdr/transport.ts";
import {
  fileDecision,
  type FilingResult,
  fileTaskReport,
  searchStarSector,
} from "./memory-filing.ts";
import { joinPath, type Platform } from "./paths.ts";
import { findRepoRoot, PlanError, readPlan } from "./plan-store.ts";
import { REPORTS_DIR } from "./teardown.ts";
import { createConduit, listConduits, removeConduit } from "./conduit.ts";
import {
  coreRunner,
  hubToken,
  MEMORY_REMOTE_USAGE,
  runMemoryRemoteCommand,
} from "./memory-remote-cli.ts";
import { readFilingHold, readQueue, readRoute } from "./memory-remote.ts";
import {
  HARNESSES,
  HookError,
  type Harness,
  installHooks,
} from "./memory-hooks.ts";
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
       fleetctl memory writer claim <name> | release
       fleetctl memory file report <task> [--repo DIR]
       fleetctl memory file decision <id> [--repo DIR]
       fleetctl memory search <star-sector> <phrase>
       fleetctl memory hooks install --harness claude-code|codex [--file <path>] [--hub <url>] [--agent <name>]
       fleetctl memory conduit create <deck> <deck> [--label L] | ls <deck> [--json] | rm <id>
${MEMORY_REMOTE_USAGE}`;

export interface MemoryCommandOptions extends MemoryOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** Tests pass a fake runner instead of the core. */
  run?: RunKept;
  fetchFn?: typeof fetch;
  token?: string;
  /** The rest of the plan task 116 commands take their test doubles from here. */
  remote?: Partial<
    Omit<
      import("./memory-remote-cli.ts").MemoryRemoteCommandOptions,
      "out" | "err"
    >
  >;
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
      if (rest.includes("--json"))
        o.out(
          JSON.stringify({
            ...st,
            route: readRoute(o),
            queue: {
              waiting: readQueue(o).length,
              ...(readFilingHold(o) === null ? {} : { held: true }),
            },
          }),
        );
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
          `route: ${readRoute(o).mode}${readRoute(o).default ? " (the default)" : ""}; ${readQueue(o).length} filed entries waiting`,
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
      await designate(rest[0] as string, o);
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
        token: await hubToken(o),
        port: port === undefined ? HUB_PORT : Number(port),
        publicAddress: pub,
      });
      o.out(`hub started in ${hub.terminal} at ${hub.address}`);
      return 0;
    }
    if (sub === "hooks" && rest[0] === "install") {
      const h = flag(rest, "--harness");
      const file = flag(rest, "--file");
      const hub = flag(rest, "--hub");
      const agent = flag(rest, "--agent");
      if (
        !h ||
        !(HARNESSES as readonly string[]).includes(h) ||
        file === null ||
        hub === null ||
        agent === null
      )
        return usage(o);
      const r = installHooks({
        ...o,
        harness: h as Harness,
        file,
        hub,
        agent,
      });
      o.out(
        `installed ${r.events.join(", ")} hooks in ${r.file} (hub ${r.hub})`,
      );
      return 0;
    }
    if (sub === "conduit" && rest[0] === "create") {
      const lab = flag(rest, "--label");
      const pos = rest
        .slice(1)
        .filter((a, i, l) => a !== "--label" && l[i - 1] !== "--label");
      if (lab === null || pos.length !== 2) return usage(o);
      const c = await createConduit(pos[0] as string, pos[1] as string, lab, {
        ...o,
        fetchFn: o.fetchFn,
      });
      o.out(
        `conduit ${c.id}: ${c.source.star_sector}/${c.source.deck} <-> ${c.target.star_sector}/${c.target.deck}`,
      );
      return 0;
    }
    if (
      sub === "conduit" &&
      rest[0] === "ls" &&
      rest.length >= 2 &&
      rest.slice(2).every((a) => a === "--json")
    ) {
      const list = await listConduits(rest[1] as string, {
        ...o,
        fetchFn: o.fetchFn,
      });
      if (rest.includes("--json")) o.out(JSON.stringify(list));
      else if (list.length === 0) o.out("no Subspace Conduits");
      else
        for (const c of list)
          o.out(
            `conduit ${c.id}: ${c.source.star_sector}/${c.source.deck} <-> ${c.target.star_sector}/${c.target.deck}${c.label ? ` (${c.label})` : ""}`,
          );
      return 0;
    }
    if (sub === "conduit" && rest[0] === "rm" && rest.length === 2) {
      await removeConduit(rest[1] as string, { ...o, fetchFn: o.fetchFn });
      o.out(`conduit ${rest[1]} removed`);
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
    if (
      sub === "search" &&
      rest.length === 2 &&
      !rest[0]?.startsWith("-") &&
      !rest[1]?.startsWith("-")
    ) {
      const text = await searchStarSector(
        rest[0] as string,
        rest[1] as string,
        o,
      );
      o.out(text === "" ? "no entries" : text);
      return 0;
    }
    if (
      sub === "file" &&
      (rest[0] === "report" || rest[0] === "decision") &&
      rest.length >= 2 &&
      (rest.length === 2 || (rest.length === 4 && rest[2] === "--repo"))
    ) {
      const root = findRepoRoot(rest[3] ?? ".", {});
      const id = rest[1] as string;
      const plan = readPlan(root, {});
      let r: FilingResult;
      if (rest[0] === "decision") {
        if (plan === undefined)
          throw new MemoryError("no plan in this repository");
        r = await fileDecision(root, plan, id, o);
      } else {
        const kept = joinPath(
          { platform: process.platform as Platform },
          root,
          SILO_DIR,
          REPORTS_DIR,
          `${id}.json`,
        );
        if (!existsSync(kept))
          throw new MemoryError(`no kept report for ${id} (${kept})`);
        const body = JSON.parse(readFileSync(kept, "utf8")) as {
          reports?: { ts: string; state: string; line: string }[];
        };
        r = await fileTaskReport(root, id, body.reports ?? [], { ...o, plan });
      }
      o.out(
        r === "skipped"
          ? "nothing filed: no hub is recorded or no report to file"
          : r === "already"
            ? `already filed: ${id}`
            : `filed ${rest[0]} ${id}`,
      );
      return 0;
    }
    const handled = await runMemoryRemoteCommand(sub, rest, {
      ...o,
      runKept: () => o.run ?? coreRunner(o),
      ...o.remote,
    });
    if (handled !== undefined) return handled;
  } catch (e) {
    if (
      e instanceof MemoryError ||
      e instanceof HcError ||
      e instanceof PlanError ||
      e instanceof HookError
    ) {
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
