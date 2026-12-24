// `fleetctl memory` commands of plan task 116: reach Memory Alpha from any fleet (route, sitrep,
// file, search), keep what is filed while the hub is away (queue, flush) and copy the archive to a
// second Sector (backup). The logic is in src/memory-remote.ts and src/memory-backup.ts; this
// file is the command line, the real wiring to herdr-core and the periodic tick the watcher runs.
import { closeAgent } from "./adapters.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { createHcClient, HcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  type HcSession,
} from "./herdr/transport.ts";
import {
  flushHindsightQueue,
  isHindsightEnabled,
  readHindsightQueue,
} from "./hindsight.ts";
import {
  checkHealth,
  fleetSectors,
  isDesignatedHere,
  localSector,
  MemoryError,
  type MemoryOptions,
  patchRecord,
  type RunKept,
  readRecord,
  releaseWriter,
  startHub,
} from "./memory-alpha.ts";
import {
  type BackupCopy,
  type BackupTarget,
  backupDest,
  backupDue,
  copyOf,
  folderTarget,
  type HubControl,
  readBackupRecord,
  receiveChunk,
  receiveFinish,
  receiveManifest,
  receiveStatus,
  runBackup,
  sectorTarget,
} from "./memory-backup.ts";
import {
  fileEntry,
  flushQueue,
  HubRefused,
  HubUnreachable,
  type RemoteOptions,
  readQueue,
  readRoute,
  searchMemory,
  setRoute,
  subspaceSitrep,
} from "./memory-remote.ts";
import { readSecret, type SecretBackend } from "./secret-store.ts";
import { otherSector } from "./verify-sectors.ts";

export const MEMORY_REMOTE_USAGE = `       fleetctl memory route [show] [--json] | route set tunnel [--address http://127.0.0.1:<port>] | route set tls --address https://<host>:<port> [--ca <pem>] [--token-secret <name>]
       fleetctl memory sitrep [--json]
       fleetctl memory file --wing <w> --room <r> [--source <s>] <text|->
       fleetctl memory search <query> [--limit N] [--json]
       fleetctl memory queue [--json] | flush [--json]
       fleetctl memory backup [--to <sector>] [--to-folder <path>] [--json]
       fleetctl memory backup status [--json] | schedule <hours>|off|show`;

export interface MemoryRemoteCommandOptions extends RemoteOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  backend?: SecretBackend;
  /** Standard input as bytes (`memory file -`, the receiving side of a backup). */
  stdin?: () => Promise<Buffer>;
  /** Tests give the copy's destination and the hub control instead of the core's. */
  backupTarget?: BackupTarget;
  hubControl?: HubControl;
  /** Starts the hub as a kept terminal (the real one goes through herdr-core). */
  runKept?: () => RunKept;
}

function flag(args: string[], name: string): string | undefined | null {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? null : v;
}

function without(args: string[], names: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (names.includes(a)) i++;
    else out.push(a);
  }
  return out;
}

async function readProcessStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** The bearer token for a hub this Sector hosts, when one is stored; the hub gets it in its environment. */
export async function hubToken(
  o: MemoryOptions & { backend?: SecretBackend },
): Promise<string | undefined> {
  try {
    return await readSecret(readRoute(o).token_secret, o);
  } catch {
    return undefined;
  }
}

/** Pauses the hub by ending its kept terminal; resumes by starting it again on the same port. */
export function coreHubControl(
  o: MemoryRemoteCommandOptions,
  runKept: () => RunKept,
): HubControl {
  let rec = readRecord(o).hub;
  return {
    async pause() {
      rec = readRecord(o).hub;
      if (rec?.terminal === undefined) return false;
      if (!(await checkHealth(rec.address, 2000)).reachable) return false;
      const session = await (o.connect ?? connectHc)(o.connectOptions);
      try {
        const client = createHcClient(session);
        await client.hello();
        await closeAgent(client, rec.terminal);
      } finally {
        session.close();
      }
      releaseWriter(o);
      for (let i = 0; i < 50; i++) {
        if (!(await checkHealth(rec.address, 500)).reachable) return true;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new MemoryError("the hub did not stop: the copy was not started");
    },
    async resume() {
      if (rec === undefined) return;
      await startHub(runKept(), {
        ...o,
        port: Number(new URL(rec.address).port || 8765),
        publicAddress: rec.public_address,
        token: await hubToken(o),
      });
    },
  };
}

async function withTarget<T>(
  o: MemoryRemoteCommandOptions,
  sector: string,
  dest: string | undefined,
  fn: (t: BackupTarget) => Promise<T>,
): Promise<T> {
  if (o.backupTarget !== undefined) return fn(o.backupTarget);
  const session = await (o.connect ?? connectHc)(o.connectOptions);
  try {
    const client = createHcClient(session);
    await client.hello();
    return await fn(
      sectorTarget(client, sector, {
        dest,
        program: await fleetctlOn(
          client,
          sector,
          remoteProgram(o.env ?? process.env),
        ),
      }),
    );
  } finally {
    session.close();
  }
}

/** Run a copy to `sector` (or a folder) and record the outcome in the settings. */
export async function backupNow(
  o: MemoryRemoteCommandOptions,
  to: { sector?: string; folder?: string } = {},
) {
  const rec = readBackupRecord(o);
  const here = localSector(o);
  const sector =
    to.sector ??
    rec.sector ??
    fleetSectors(o).find((s) => s !== here) ??
    otherSector(here);
  const dest = to.folder ?? rec.dest;
  const hub =
    o.hubControl ??
    (readRecord(o).hub === undefined
      ? undefined
      : coreHubControl(o, o.runKept ?? (() => coreRunner(o))));
  try {
    const r =
      to.folder !== undefined
        ? await runBackup(folderTarget(to.folder), { ...o, hub })
        : await withTarget(o, sector, dest, (t) => runBackup(t, { ...o, hub }));
    patchRecord(o, {
      backup: {
        ...rec,
        ...(to.folder === undefined ? { sector, dest } : {}),
        last: r.copy,
        last_error: undefined,
      },
    });
    return r;
  } catch (e) {
    patchRecord(o, {
      backup: {
        ...rec,
        last_error: {
          at: new Date().toISOString(),
          message: e instanceof Error ? e.message : String(e),
        },
      },
    });
    throw e;
  }
}

/** The real runner: a kept terminal through herdr-core (never the default session's terminals otherwise). */
export function coreRunner(o: MemoryRemoteCommandOptions): RunKept {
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
        ...(opts.env === undefined ? {} : { env: opts.env }),
      });
      return { address: r.address };
    } finally {
      session.close();
    }
  };
}

/**
 * What the watcher runs now and then: send the queue when the hub answers again, and make the
 * scheduled backup when it is due and this Sector holds the archive. Does nothing when neither applies.
 */
export async function memoryTick(
  o: MemoryRemoteCommandOptions,
  log: (line: string) => void = () => {},
): Promise<void> {
  if (readQueue(o).length > 0) {
    const r = await flushQueue(o).catch((e) => {
      log(`memory queue: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    });
    if (r !== undefined && r.sent.length > 0)
      log(`memory queue: sent ${r.sent.length}, ${r.waiting} waiting`);
  }
  if (isHindsightEnabled(o) && readHindsightQueue(o).length > 0) {
    const r = await flushHindsightQueue(o).catch((e) => {
      log(`hindsight queue: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    });
    if (r !== undefined && r.sent.length > 0)
      log(`hindsight queue: sent ${r.sent.length}, ${r.waiting} waiting`);
  }
  if (isDesignatedHere(o) && backupDue(o)) {
    try {
      const r = await backupNow(o);
      log(
        `memory backup: ${r.sent_files} file(s) sent to ${r.copy.sector}, ${r.skipped_files} unchanged`,
      );
    } catch (e) {
      log(`memory backup: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// The commands

function printJson(o: MemoryRemoteCommandOptions, v: unknown): void {
  o.out(JSON.stringify(v));
}

function describeCopy(c: BackupCopy): string {
  return `${c.sector}: ${c.files} file(s), ${c.bytes} bytes, ${c.at} (${c.age_seconds}s ago, ${c.fresh ? "newer than a day" : "older than a day"})`;
}

/** Returns the exit code when `sub` is one of these commands, else undefined. */
export async function runMemoryRemoteCommand(
  sub: string | undefined,
  rest: string[],
  o: MemoryRemoteCommandOptions,
): Promise<number | undefined> {
  const json = rest.includes("--json");
  try {
    if (sub === "route") {
      const verb =
        rest[0] === undefined || rest[0].startsWith("--") ? "show" : rest[0];
      if (verb === "show") {
        const r = readRoute(o);
        if (json) printJson(o, r);
        else
          o.out(
            `route: ${r.mode}${r.default ? " (the default)" : ""}, hub ${r.address}${r.ca_file ? `, CA ${r.ca_file}` : ""}, token secret ${r.token_secret}`,
          );
        return 0;
      }
      if (verb === "set" && (rest[1] === "tunnel" || rest[1] === "tls")) {
        const address = flag(rest, "--address");
        const ca = flag(rest, "--ca");
        const secret = flag(rest, "--token-secret");
        if (address === null || ca === null || secret === null)
          return undefined;
        const r = setRoute(
          {
            mode: rest[1],
            address,
            ca_file: ca,
            token_secret: secret,
          },
          o,
        );
        o.out(`route set: ${r.mode}, hub ${r.address}`);
        return 0;
      }
      return undefined;
    }
    if (sub === "sitrep" && rest.every((a) => a === "--json")) {
      const r = await subspaceSitrep(o);
      if (json) printJson(o, r);
      else o.out(typeof r === "string" ? r : JSON.stringify(r, null, 2));
      return 0;
    }
    if (sub === "file") {
      const wing = flag(rest, "--wing");
      const room = flag(rest, "--room");
      const source = flag(rest, "--source");
      if (!wing || !room || source === null) return undefined;
      const pos = without(rest, ["--wing", "--room", "--source"]).filter(
        (a) => a !== "--json",
      );
      if (pos.length !== 1) return undefined;
      let content = pos[0] as string;
      if (content === "-")
        content = (await (o.stdin ?? readProcessStdin)())
          .toString("utf8")
          .replace(/\r?\n$/, "");
      const r = await fileEntry(
        { wing, room, content, ...(source ? { source_file: source } : {}) },
        o,
      );
      if (json) printJson(o, r);
      else if (r.filed) o.out(`filed ${r.id}`);
      else
        o.out(
          `queued ${r.id}: the hub is not answering${r.stopped ? ` (${r.stopped})` : ""}; ${r.waiting} waiting, sent in order when it answers`,
        );
      return 0;
    }
    if (sub === "search") {
      const limit = flag(rest, "--limit");
      if (limit === null) return undefined;
      const pos = without(rest, ["--limit"]).filter((a) => a !== "--json");
      if (pos.length !== 1) return undefined;
      const r = (await searchMemory(pos[0] as string, {
        ...o,
        limit: limit === undefined ? undefined : Number(limit),
      })) as { results?: Record<string, unknown>[] };
      if (json) printJson(o, r);
      else
        for (const x of r.results ?? [])
          o.out(
            `${x.wing ?? "?"}/${x.room ?? "?"}: ${String(x.text ?? x.content ?? "").split(/\r?\n/)[0]}`,
          );
      return 0;
    }
    if (sub === "queue" && rest.every((a) => a === "--json")) {
      const q = readQueue(o);
      if (json)
        printJson(o, {
          waiting: q.length,
          entries: q.map((e) => ({
            id: e.id,
            ts: e.ts,
            wing: e.args.wing,
            room: e.args.room,
          })),
        });
      else {
        o.out(`${q.length} waiting`);
        for (const e of q)
          o.out(`${e.ts} ${e.args.wing}/${e.args.room} ${e.id}`);
      }
      return 0;
    }
    if (sub === "flush" && rest.every((a) => a === "--json")) {
      const r = await flushQueue(o);
      if (json) printJson(o, r);
      else
        o.out(
          `sent ${r.sent.length}, rejected ${r.rejected.length}, ${r.waiting} waiting${r.stopped ? ` (${r.stopped})` : ""}`,
        );
      return 0;
    }
    if (sub === "backup") return await backupCommand(rest, o, json);
  } catch (e) {
    if (
      e instanceof MemoryError ||
      e instanceof HubUnreachable ||
      e instanceof HubRefused ||
      e instanceof HcError
    ) {
      o.err(`fleetctl memory: ${e.message}`);
      return 1;
    }
    throw e;
  }
  return undefined;
}

async function backupCommand(
  rest: string[],
  o: MemoryRemoteCommandOptions,
  json: boolean,
): Promise<number | undefined> {
  const verb = rest[0];
  if (verb === "recv") return recvCommand(rest.slice(1), o);
  const rec = readBackupRecord(o);
  if (verb === "schedule") {
    const v = rest[1];
    if (v === "show" || v === undefined) {
      const text =
        rec.every_hours === undefined
          ? "no schedule"
          : `every ${rec.every_hours} hour(s) to ${rec.sector ?? "the other Sector"}`;
      if (json)
        printJson(o, {
          every_hours: rec.every_hours ?? null,
          sector: rec.sector ?? null,
        });
      else o.out(text);
      return 0;
    }
    if (v === "off") {
      patchRecord(o, { backup: { ...rec, every_hours: undefined } });
      o.out("backup schedule off");
      return 0;
    }
    const hours = Number(v);
    if (!Number.isFinite(hours) || hours <= 0 || hours > 24 * 30)
      return undefined;
    patchRecord(o, { backup: { ...rec, every_hours: hours } });
    o.out(`backup every ${hours} hour(s), run by fleetctl watch`);
    return 0;
  }
  if (verb === "status") {
    const sector = rec.sector;
    let copies: BackupCopy[] = [];
    let reachable = false;
    let reason: string | undefined;
    if (sector !== undefined || o.backupTarget !== undefined) {
      try {
        const mark = await withTarget(o, sector ?? "", rec.dest, (t) =>
          t.status(),
        );
        reachable = true;
        if (mark !== null) {
          copies = [
            copyOf(sector ?? o.backupTarget?.label ?? "", mark, rec.dest),
          ];
        }
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
      }
    }
    if (copies.length === 0 && rec.last !== undefined && !reachable) {
      copies = [
        copyOf(
          rec.last.sector,
          {
            v: 1,
            at: rec.last.at,
            files: rec.last.files,
            bytes: rec.last.bytes,
          },
          rec.last.dest,
        ),
      ];
    }
    if (json)
      printJson(o, {
        copies,
        destination_reachable: reachable,
        ...(reason ? { reason } : {}),
        ...(rec.last_error ? { last_error: rec.last_error } : {}),
      });
    else {
      for (const c of copies) o.out(describeCopy(c));
      if (copies.length === 0) o.out("no copy yet");
      if (reason) o.out(`destination not answering: ${reason}`);
    }
    return 0;
  }
  // `memory backup [--to S] [--to-folder P] [--json]`: copy now.
  const to = flag(rest, "--to");
  const folder = flag(rest, "--to-folder");
  if (to === null || folder === null) return undefined;
  if (without(rest, ["--to", "--to-folder"]).some((a) => a !== "--json"))
    return undefined;
  const r = await backupNow(o, { sector: to, folder });
  const local = localSector(o);
  if (json)
    printJson(o, {
      ok: true,
      this_sector: local,
      copies: [r.copy],
      second_sector: r.copy.sector !== local,
      sent_files: r.sent_files,
      sent_bytes: r.sent_bytes,
      skipped_files: r.skipped_files,
      resumed_files: r.resumed_files,
      hub_paused: r.hub_paused,
    });
  else {
    o.out(
      `copied to ${r.copy.sector}: ${r.sent_files} file(s) sent (${r.sent_bytes} bytes), ${r.skipped_files} unchanged${r.resumed_files ? `, ${r.resumed_files} resumed` : ""}${r.hub_paused ? "; the hub was paused and is running again" : ""}`,
    );
    o.out(describeCopy(r.copy));
  }
  return 0;
}

/** The destination's half, run by the sending Sector through herdr-core: JSON answers on one line. */
async function recvCommand(
  rest: string[],
  o: MemoryRemoteCommandOptions,
): Promise<number | undefined> {
  const verb = rest[0];
  const args = rest.slice(1);
  const dest = backupDest({ ...o, dest: flag(args, "--dest") ?? undefined });
  const num = (name: string): number => {
    const v = flag(args, name);
    const n = Number(v);
    if (v === undefined || v === null || !Number.isInteger(n) || n < 0)
      throw new MemoryError(`${name} needs a whole number`);
    return n;
  };
  if (verb === "manifest") {
    printJson(o, receiveManifest(dest));
    return 0;
  }
  if (verb === "status") {
    printJson(o, receiveStatus(dest));
    return 0;
  }
  if (verb === "chunk") {
    const rel = flag(args, "--rel");
    const sha256 = flag(args, "--sha256");
    if (!rel || !sha256) return undefined;
    const data = await (o.stdin ?? readProcessStdin)();
    const done = receiveChunk(
      dest,
      {
        rel,
        offset: num("--offset"),
        total: num("--total"),
        sha256,
        mtime: num("--mtime"),
      },
      data,
    );
    printJson(o, { ok: true, done, bytes: data.length });
    return 0;
  }
  if (verb === "finish") {
    const at = flag(args, "--at");
    if (!at) return undefined;
    const from = flag(args, "--from");
    printJson(
      o,
      receiveFinish(dest, {
        v: 1,
        at,
        files: num("--files"),
        bytes: num("--bytes"),
        from: from ?? null,
      }),
    );
    return 0;
  }
  return undefined;
}
