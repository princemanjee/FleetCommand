// Sectors, remote exec and remote files (plan task 32). FleetCommand calls each
// herdr-core machine a Sector. This wraps herdr-core's machine list, run on a
// machine, exec on a machine and the file read, write and edit methods over the
// typed client (src/herdr/client.ts), and adds `fleetctl sector ls` and
// `fleetctl exec --on <sector>` (`sector add` lives in src/sector-add.ts). Nothing here starts, stops or reconfigures a
// core; only what the caller asks to run or write changes anything.
// Standard library only.

import { readSync } from "node:fs";
import { hostname } from "node:os";
import { readSectorDiskStatus } from "./disk-guard.ts";
import {
  ensureFleetHome,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import { observeCore, readRoster, selfCore } from "./fleet-roster.ts";
import {
  createHcClient,
  type HcClient,
  HcError,
  HcRpcError,
} from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import type {
  Edit,
  FileReadResult,
  FileResult,
  MachineExecResult,
  MachineListResult,
  RunResult,
} from "./herdr/types.ts";
import { herdrHomeDir } from "./install.ts";
import { runSectorAdd, type SshRunner } from "./sector-add.ts";
import { installedUiDigest } from "./sector-builds.ts";
import {
  idFor,
  type MembersOptions,
  memberLine,
  membersHere,
  runSectorMerge,
  runSectorRename,
  runSectorSync,
  shareChange,
} from "./sector-members.ts";
import {
  DEFAULT_PAIRED_SECTORS,
  localSectorName,
  pairedSectors,
  refusePairedNames,
  refuseSectorName,
} from "./sector-names.ts";
import { updateSettingsFile } from "./sector-settings.ts";
import { defaultSshConfig, readSshConfig, type SshHost } from "./ssh-config.ts";
import { getVersion } from "./version.ts";

export const SECTOR_USAGE =
  "Usage: fleetctl sector ls [--json] | sector here [--json] | sector add <user@host> [--name <name>] | sector import [--file <ssh-config>] [--dry-run] [--json] | sector rm <machine> [--yes] [--json] | sector rename <machine> <new-name> [--json] | sector sync [--json] | sector set-name [<name>] [--json] | sector pair [<a> <b> [...]] [--json] | sector push <sector> <local> <remote> [--json] | sector pull <sector> <remote> <local> [--json]";
export const SET_NAME_USAGE =
  "Usage: fleetctl sector set-name [<name>] [--json]";
export const PAIR_USAGE =
  "Usage: fleetctl sector pair [<a> <b> [...]] [--json]";

/** This machine, the one fleetctl runs on: the core's machine list (`sector ls`) never holds it. */
/**
 * Another machine's output, written whole before fleetctl exits. `process.stdout.write` into a pipe is
 * asynchronous in Bun and `process.exit` dropped what had not gone out: the PC's 172 KB `shipslog --json`
 * reached the Ship's Log as 131072 bytes of broken JSON (P1.SS2.SH1.T11). `Bun.write` returns once it is written.
 */
export async function writeStdout(bytes: Uint8Array): Promise<void> {
  if (bytes.length > 0) await Bun.write(Bun.stdout, bytes);
}
export async function writeStderr(bytes: Uint8Array): Promise<void> {
  if (bytes.length > 0) await Bun.write(Bun.stderr, bytes);
}

export interface HereMachine {
  /** This fleet's name for it (the fleet settings' name), else its host name. */
  name: string;
  /** Its host name. */
  host: string;
  /** "Windows", "macOS" or "Linux". */
  os: string;
}

export function osLabel(platform: string): string {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  return platform === "linux" ? "Linux" : platform;
}

/** This machine, named as its fleet names it. */
export function hereMachine(
  o: { fleetHome?: string; host?: string; platform?: string } = {},
): HereMachine {
  const host = o.host ?? hostname();
  let name = "";
  try {
    name = readFleetSettings(o.fleetHome ?? getFleetHome())?.name ?? "";
  } catch {
    name = "";
  }
  return {
    name: name.trim() || host,
    host,
    os: osLabel(o.platform ?? process.platform),
  };
}
export const EXEC_USAGE =
  "Usage: fleetctl exec --on <sector> [--cwd <dir>] [--timeout <seconds>] [--line] -- <program> [args...]";

/** Where a request runs: the Sector's name, or nothing for this core's own machine. */
export interface SectorTarget {
  on?: string | null;
  cwd?: string | null;
}

/** The machines this core has added, exactly as `hc machine ls --json` returns them. */
export function listSectors(client: HcClient): Promise<MachineListResult> {
  return client.call("machine.list", {});
}

/**
 * The ssh host that reaches a Sector, as fleetctl's own ssh calls (the Memory Alpha forward) and
 * herdr-core's transport do: the Sector's name when the ssh config has a `Host` block of that
 * name, so its HostName, User, HostKeyAlias and BatchMode apply; else the target herdr-core
 * recorded. A recorded `user@name.local` target skips that block and fails wherever mDNS does.
 */
export function sectorSshHost(
  m: { name: string; target: string },
  sshConfig: string = defaultSshConfig(),
): string {
  let hosts: SshHost[] = [];
  try {
    hosts = readSshConfig(sshConfig);
  } catch {
    return m.target;
  }
  const name = m.name.toLowerCase();
  return hosts.some((h) => h.name.toLowerCase() === name) ? m.name : m.target;
}

export interface ExecOptions extends SectorTarget {
  /** Seconds before the program is ended (core default 60, at most 600). */
  timeout?: number | null;
  env?: Record<string, string>;
  /** Bytes for its standard input. */
  input?: Uint8Array | null;
  /**
   * This exec only reads: a quick one (a timeout of at most HEDGED_EXEC_MAX_SECONDS) that gets no
   * answer in 4 s is sent once more on a fresh connection, first answer winning. A longer one is
   * never sent twice (see execHedged). Never set it on a program that writes.
   */
  idempotent?: boolean;
}

/**
 * The longest timeout, in seconds, of an exec that may be sent a second time (task P10.SS1.SH1.T157). A machine runs
 * at most 16 execs at once ("16 execs are running already"), and a duplicate cannot end its twin, so each exec sent
 * twice held a second slot until both had run to the end. A whole fleetctl command run on the Mac for a container
 * (`fleetctl --fleet fc-fedora hold list`, the Decisions page's reads of every container) takes longer than 4 s; it
 * was sent twice by the PC and each copy sent its container exec twice again, so one read held up to six of the
 * Mac's slots. Only a quick probe (`fleetctl --version`, finding fleetctl) is still sent twice.
 */
export const HEDGED_EXEC_MAX_SECONDS = 20;

/** Whether an exec may be sent a second time on a stalled connection: marked read-only, and a quick probe. */
export function execHedged(o: ExecOptions): boolean {
  return (
    o.idempotent === true &&
    typeof o.timeout === "number" &&
    o.timeout <= HEDGED_EXEC_MAX_SECONDS
  );
}

export interface ExecOutcome {
  code: number | null;
  signal: number | null;
  ms: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  timedOut: boolean;
  truncated: boolean;
}

function decode(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function toOutcome(r: MachineExecResult): ExecOutcome {
  return {
    code: r.code ?? null,
    signal: r.signal ?? null,
    ms: r.ms,
    stdout: decode(r.stdout),
    stderr: decode(r.stderr),
    timedOut: r.timed_out,
    truncated: r.truncated,
  };
}

function execParams(o: ExecOptions) {
  return {
    on: o.on ?? null,
    cwd: o.cwd ?? null,
    timeout: o.timeout ?? null,
    ...(o.env === undefined ? {} : { env: o.env }),
    ...(o.input == null
      ? {}
      : { input: Buffer.from(o.input).toString("base64") }),
  };
}

/** Run a program as given (no shell) on a Sector, without a terminal. */
export async function execOnSector(
  client: HcClient,
  argv: string[],
  o: ExecOptions = {},
): Promise<ExecOutcome> {
  if (argv.length === 0) throw new HcError("exec needs a program to run");
  return toOutcome(
    await client.call(
      "machine.exec",
      { argv, ...execParams(o) },
      { idempotent: execHedged(o) },
    ),
  );
}

/** Run a shell line in the Sector's own shell, without a terminal. */
export async function execLineOnSector(
  client: HcClient,
  line: string,
  o: ExecOptions = {},
): Promise<ExecOutcome> {
  return toOutcome(
    await client.call(
      "machine.exec",
      { line, ...execParams(o) },
      { idempotent: execHedged(o) },
    ),
  );
}

/** Start a program in a new terminal on a Sector (`terminal.run` with `on`). Changes state: the caller decides. */
export function runOnSector(
  client: HcClient,
  argv: string[],
  o: SectorTarget & { wait?: boolean; name?: string | null } = {},
): Promise<RunResult> {
  return client.call("terminal.run", {
    argv,
    on: o.on ?? null,
    cwd: o.cwd ?? null,
    ...(o.wait === undefined ? {} : { wait: o.wait }),
    ...(o.name == null ? {} : { name: o.name }),
  });
}

/**
 * Read a text file on a Sector: lines from `offset`, at most `limit`. One call gives a few MB at most: `last` less
 * than `lines` means there is more. For a whole file use `readWholeSectorFile` (src/sector-large-file.ts).
 */
export function readSectorFile(
  client: HcClient,
  path: string,
  o: SectorTarget & { offset?: number | null; limit?: number | null } = {},
): Promise<FileReadResult> {
  return client.call("file.read", {
    path,
    on: o.on ?? null,
    cwd: o.cwd ?? null,
    offset: o.offset ?? null,
    limit: o.limit ?? null,
  });
}

/**
 * Write a file on a Sector, making missing folders; swapped in whole. The core refuses more than 8 MB: for a file
 * of any size use `writeWholeSectorFile` (src/sector-large-file.ts).
 */
export function writeSectorFile(
  client: HcClient,
  path: string,
  data: Uint8Array | string,
  o: SectorTarget = {},
): Promise<FileResult> {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  return client.call("file.write", {
    path,
    data: Buffer.from(bytes).toString("base64"),
    on: o.on ?? null,
    cwd: o.cwd ?? null,
  });
}

/** Replace exact text in a file on a Sector; all edits are made or none. */
export function editSectorFile(
  client: HcClient,
  path: string,
  edits: Edit[],
  o: SectorTarget = {},
): Promise<FileResult> {
  return client.call("file.edit", {
    path,
    edits,
    on: o.on ?? null,
    cwd: o.cwd ?? null,
  });
}

export interface SectorCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Raw output for `exec`: the program's own bytes. Default: process.stdout. */
  writeOut?: (bytes: Uint8Array) => unknown;
  writeErr?: (bytes: Uint8Array) => unknown;
  /** The fleet home `sector here` reads this machine's name from (default: the fleet home). */
  fleetHome?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** `sector rm`: whether a person can answer (default: standard input is a terminal). */
  interactive?: boolean;
  /** `sector rm`: asks the question; true goes ahead (default: one line from standard input). */
  confirm?: (question: string) => boolean | Promise<boolean>;
  /** `sector rm`: this machine's host name (default: the operating system's). */
  hereHost?: string;
  /** `sector add`: how ssh is run; tests pass a stand-in. Default: the real ssh. */
  ssh?: SshRunner;
}

function errorBody(e: unknown): { kind: string; message: string } {
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

export async function withClient(
  o: SectorCommandOptions,
  json: boolean,
  fn: (client: HcClient) => Promise<number>,
  /** The command to name in a plain-text error: `fleetctl <name>: <kind>: <message>`. */
  name?: string,
): Promise<number> {
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    return await fn(client);
  } catch (e) {
    const body = errorBody(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else if (name === undefined) o.err(`${body.kind}: ${body.message}`);
    else o.err(`fleetctl ${name}: ${body.kind}: ${body.message}`);
    return 1;
  } finally {
    session?.close();
  }
}

/**
 * `fleetctl sector ls|here|add|import|rm|rename|sync|merge`. `ls --json` prints what
 * `hc machine ls --json` prints (`machines`) and, when the core gives its id, every member of the
 * fleet as this machine sees it (`members`, task P2.SS1.SH1.T65).
 */
export async function runSectorCommand(
  args: string[],
  o: MembersOptions,
): Promise<number> {
  if (args[0] === "sync") return runSectorSync(args.slice(1), o);
  if (args[0] === "merge") return runSectorMerge(args.slice(1), o);
  if (args[0] === "rename") return runSectorRename(args.slice(1), o);
  if (args[0] === "import") return runSectorImport(args.slice(1), o);
  if (args[0] === "rm") return runSectorRm(args.slice(1), o);
  if (args[0] === "add") return runSectorAdd(args.slice(1), o);
  if (args[0] === "set-name")
    return runSectorSettingCommand("set-name", args.slice(1), o);
  if (args[0] === "pair")
    return runSectorSettingCommand("pair", args.slice(1), o);
  if (args[0] === "here") {
    const rest = args.slice(1);
    if (rest.some((a) => a !== "--json")) {
      o.err(SECTOR_USAGE);
      return 1;
    }
    const here = hereMachine({ fleetHome: o.fleetHome });
    const disk = readSectorDiskStatus({ fleetHome: o.fleetHome });
    // The build and disk space travel with the answer, so another machine's doctor can report them.
    if (rest.includes("--json"))
      o.out(
        JSON.stringify({
          ...here,
          version: getVersion(),
          ui: installedUiDigest(herdrHomeDir({})),
          ...(disk === null ? {} : { disk }),
        }),
      );
    else
      o.out(`${here.name.padEnd(24)} this machine  ${here.host} (${here.os})`);
    return 0;
  }
  if (args[0] !== "ls") {
    o.err(SECTOR_USAGE);
    return 1;
  }
  const rest = args.slice(1);
  for (const a of rest)
    if (a !== "--json") {
      o.err(`unknown option ${a}`);
      o.err(SECTOR_USAGE);
      return 1;
    }
  const json = rest.includes("--json");
  return withClient(
    o,
    json,
    async (client) => {
      const list = await listSectors(client);
      const members = await membersHere(client, list.machines, o.fleetHome);
      if (json)
        o.out(
          JSON.stringify(
            members === null ? list : { ...list, members: members.rows },
          ),
        );
      else if (members !== null)
        for (const r of members.rows) o.out(memberLine(r));
      else if (list.machines.length === 0) o.out("no sectors added");
      else
        for (const m of list.machines)
          o.out(`${m.name.padEnd(24)} ${m.state.padEnd(12)} ${m.target}`);
      return 0;
    },
    "sector ls",
  );
}

function askLine(question: string): boolean {
  process.stdout.write(`${question} [y/N] `);
  const buf = Buffer.alloc(256);
  let n = 0;
  try {
    n = readSync(0, buf, 0, buf.length, null);
  } catch {
    return false;
  }
  const line = buf.subarray(0, n).toString("utf8").trim().toLowerCase();
  return line === "y" || line === "yes";
}

/**
 * `fleetctl sector rm <machine> [--yes] [--json]`: forgets the machine in this fleet's list of machines
 * (herdr-core `machine.rm`). It runs nothing on the other machine and touches none of its files, its
 * fleet home or any secret; it refuses this machine. It asks first; --yes skips the question, and a
 * command that is not interactive refuses without it.
 */
async function runSectorRm(args: string[], o: MembersOptions): Promise<number> {
  let yes = false;
  let json = false;
  const names: string[] = [];
  for (const a of args) {
    if (a === "--yes" || a === "-y") yes = true;
    else if (a === "--json") json = true;
    else if (a.startsWith("-")) {
      o.err(`unknown option ${a}`);
      o.err(SECTOR_USAGE);
      return 1;
    } else names.push(a);
  }
  const name = names[0];
  if (names.length !== 1 || name === undefined || name === "") {
    o.err(SECTOR_USAGE);
    return 1;
  }
  const fail = (kind: string, message: string): number => {
    if (json) o.err(JSON.stringify({ error: { kind, message } }));
    else o.err(`fleetctl sector rm: ${kind}: ${message}`);
    return 1;
  };
  const here = hereMachine({ fleetHome: o.fleetHome, host: o.hereHost });
  const mine = [here.name, here.host, "local"].map((x) => x.toLowerCase());
  if (mine.includes(name.toLowerCase()))
    return fail(
      "this_machine",
      `${name} is this machine; only another machine can be removed`,
    );
  if (!yes) {
    const interactive = o.interactive ?? process.stdin.isTTY === true;
    if (!interactive)
      return fail(
        "not_interactive",
        `cannot ask here; pass --yes to remove ${name}`,
      );
    const ok = await (o.confirm ?? askLine)(
      `Remove ${name} from this fleet's machines? Its files and terminals are left alone.`,
    );
    if (!ok) return fail("cancelled", `${name} was not removed`);
  }
  return withClient(
    o,
    json,
    async (client) => {
      // Shared membership (task P2.SS1.SH1.T65): the removal is recorded and reaches every machine.
      const self = await selfCore(client);
      const machines =
        self === null ? [] : (await listSectors(client)).machines;
      const roster =
        self === null
          ? null
          : observeCore(readRoster(o.fleetHome), self, machines, Date.now());
      const id = roster === null ? undefined : idFor(name, machines, roster);
      if (self !== null && id === self.id)
        return fail(
          "this_machine",
          `${name} is this machine; only another machine can be removed`,
        );
      if (id === undefined || machines.some((m) => m.name === name))
        await client.call("machine.rm", { machine: name });
      const notes: string[] = [];
      if (!json) o.out(`removed ${name}`);
      if (id !== undefined)
        await shareChange(
          client,
          { ...o, out: (l) => (json ? notes.push(l) : o.out(l)) },
          { id, name, removed: true },
          self,
        );
      if (json)
        o.out(
          JSON.stringify(
            notes.length === 0 ? { removed: name } : { removed: name, notes },
          ),
        );
      return 0;
    },
    "sector rm",
  );
}

/**
 * `fleetctl sector set-name [<name>]` and `fleetctl sector pair [<a> <b> [...]]` (ADR 0003): set this
 * machine's Sector name (the fleet setting `sector`) or the Sectors the merge guard needs a pass from
 * (`paired_sectors`). With no names they show the current values and need no core. With names they
 * check each against herdr-core's machine list (the Sector name must not be one of its machines; each
 * paired name must be this Sector or one of its machines), then write settings.json atomically.
 */
async function runSectorSettingCommand(
  which: "set-name" | "pair",
  args: string[],
  o: SectorCommandOptions,
): Promise<number> {
  const usage = which === "pair" ? PAIR_USAGE : SET_NAME_USAGE;
  const json = args.includes("--json");
  const names: string[] = [];
  for (const a of args) {
    if (a === "--json") continue;
    if (a.startsWith("-")) {
      o.err(`unknown option ${a}`);
      o.err(usage);
      return 1;
    }
    names.push(a);
  }
  const fail = (kind: string, message: string): number => {
    if (json) o.err(JSON.stringify({ error: { kind, message } }));
    else o.err(`fleetctl sector ${which}: ${kind}: ${message}`);
    return 1;
  };
  const homeDir = getFleetHome({ fleetHome: o.fleetHome });
  if (names.length === 0) {
    const settings = readFleetSettings(homeDir);
    const local = localSectorName({ settings });
    const paired = pairedSectors(settings);
    const pairedSet = settings?.paired_sectors !== undefined;
    const sectorSet = settings?.sector !== undefined;
    if (json)
      o.out(
        JSON.stringify({
          sector: local,
          sector_set: sectorSet,
          paired_sectors: paired,
          paired_sectors_set: pairedSet,
        }),
      );
    else if (which === "set-name")
      o.out(
        `${local}  (${sectorSet ? "set in the fleet settings" : "default for this system"})`,
      );
    else
      o.out(
        `${paired.join(", ")}  (${pairedSet ? "set in the fleet settings" : `default ${DEFAULT_PAIRED_SECTORS.join(", ")}`})`,
      );
    return 0;
  }
  if (which === "set-name" && names.length !== 1) {
    o.err(SET_NAME_USAGE);
    return 1;
  }
  if (which === "set-name" && names[0] === "") {
    o.err(SET_NAME_USAGE);
    return 1;
  }
  return withClient(
    o,
    json,
    async (client) => {
      ensureFleetHome({ fleetHome: o.fleetHome });
      const coreNames = (await listSectors(client)).machines.map((m) => m.name);
      const before = readFleetSettings(homeDir);
      const local = localSectorName({ settings: before });
      if (which === "set-name") {
        const name = names[0] as string;
        const refusal = refuseSectorName(name, coreNames);
        if (refusal !== null) return fail("refused", refusal);
        updateSettingsFile(homeDir, { sector: name });
        // The paired list names Sectors by name: one that named this machine no longer does.
        const stale = local !== name && pairedSectors(before).includes(local);
        const note = stale
          ? `; paired Sectors still name ${local}: run fleetctl sector pair to list ${name} instead`
          : "";
        if (json)
          o.out(
            JSON.stringify({ sector: name, was: local, note: note || null }),
          );
        else o.out(`sector set to ${name} (was ${local})${note}`);
        return 0;
      }
      const refusal = refusePairedNames(names, local, coreNames);
      if (refusal !== null) return fail("refused", refusal);
      const list = [...new Set(names)];
      updateSettingsFile(homeDir, { paired_sectors: list });
      if (json) o.out(JSON.stringify({ paired_sectors: list }));
      else o.out(`paired Sectors set to ${list.join(", ")}`);
      return 0;
    },
    `sector ${which}`,
  );
}

/** `fleetctl sector import`: list the hosts of an SSH config, or add them as Sectors. */
async function runSectorImport(
  args: string[],
  o: SectorCommandOptions,
): Promise<number> {
  let file: string | undefined;
  let dry = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--dry-run") dry = true;
    else if (a === "--json") json = true;
    else if (a === "--file") file = args[++i];
    else if (a.startsWith("--file=")) file = a.slice(7);
    else {
      o.err(`unknown option ${a}`);
      o.err(SECTOR_USAGE);
      return 1;
    }
  }
  if (args.includes("--file") && file === undefined) {
    o.err(SECTOR_USAGE);
    return 1;
  }
  const path = file ?? defaultSshConfig();
  let hosts: SshHost[];
  try {
    hosts = readSshConfig(path);
  } catch (e) {
    const message = `cannot read ${path}: ${e instanceof Error ? e.message : String(e)}`;
    if (json)
      o.err(JSON.stringify({ error: { kind: "config_unreadable", message } }));
    else o.err(`fleetctl sector import: config_unreadable: ${message}`);
    return 1;
  }
  const rows = hosts.map((h) => ({ ...h, action: "add" as string }));
  if (!dry) {
    const code = await withClient(
      o,
      json,
      async (client) => {
        const have = new Set(
          (await listSectors(client)).machines.map((m) => m.name),
        );
        for (const r of rows) {
          if (have.has(r.name)) {
            r.action = "exists";
            continue;
          }
          try {
            await client.call("machine.add", { name: r.name, target: r.name });
            r.action = "added";
          } catch (e) {
            r.action = `failed: ${errorBody(e).message}`;
          }
        }
        return 0;
      },
      "sector import",
    );
    if (code !== 0) return code;
  }
  if (json) o.out(JSON.stringify({ file: path, dry_run: dry, hosts: rows }));
  else if (rows.length === 0) o.out(`no hosts in ${path}`);
  else
    for (const r of rows)
      o.out(
        `${r.name.padEnd(24)} ${(r.hostname ?? "").padEnd(24)} ${r.action}`,
      );
  return rows.some((r) => r.action.startsWith("failed")) ? 1 : 0;
}

/** `fleetctl exec --on <sector> -- <program> [args...]`: print what it wrote, exit with its code. */
export async function runExecCommand(
  args: string[],
  o: SectorCommandOptions,
): Promise<number> {
  const dash = args.indexOf("--");
  const flags = dash < 0 ? args : args.slice(0, dash);
  const argv = dash < 0 ? [] : args.slice(dash + 1);
  let on: string | undefined;
  let cwd: string | undefined;
  let timeout: number | undefined;
  let line = false;
  for (let i = 0; i < flags.length; i++) {
    const a = flags[i] as string;
    const value = (name: string): string | undefined =>
      a === name ? flags[++i] : a.slice(name.length + 1);
    if (a === "--line") line = true;
    else if (a === "--on" || a.startsWith("--on=")) on = value("--on");
    else if (a === "--cwd" || a.startsWith("--cwd=")) cwd = value("--cwd");
    else if (a === "--timeout" || a.startsWith("--timeout=")) {
      const n = Number(value("--timeout"));
      if (!Number.isFinite(n) || n <= 0) {
        o.err("--timeout needs a positive number of seconds");
        o.err(EXEC_USAGE);
        return 1;
      }
      timeout = n;
    } else {
      o.err(`unknown option ${a}`);
      o.err(EXEC_USAGE);
      return 1;
    }
  }
  if (on === undefined || on === "" || argv.length === 0) {
    o.err(EXEC_USAGE);
    return 1;
  }
  return withClient(
    // Bug B49: wait for the reply as long as the program may run (the core's limit is 600 s).
    {
      ...o,
      connectOptions: {
        ...o.connectOptions,
        timeoutMs: Math.max(
          o.connectOptions?.timeoutMs ?? 0,
          (timeout ?? 600) * 1000 + 20_000,
        ),
      },
    },
    false,
    async (client) => {
      const opts: ExecOptions = { on, cwd, timeout };
      const r = line
        ? await execLineOnSector(client, argv.join(" "), opts)
        : await execOnSector(client, argv, opts);
      await (o.writeOut ?? writeStdout)(r.stdout);
      await (o.writeErr ?? writeStderr)(r.stderr);
      if (r.timedOut) {
        o.err(`exec on ${on} timed out after ${r.ms} ms`);
        return 124;
      }
      if (r.code != null) return r.code;
      return r.signal != null ? 128 + r.signal : 1;
    },
    "exec",
  );
}
