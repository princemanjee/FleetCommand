// `fleetctl term open <task> [--shell]` and `fleetctl term serve` (task P22.SS2.SH1.T1,
// ticket 24). `open` makes a kept shell in the Task's Berth through herdr-core's
// `terminal.run` (`keep: true`, `fleet.role=shell`), and `serve` runs the localhost-only
// WebSocket terminal bridge from `src/term-bridge.ts`. Another Sector's bridge is reached
// through the same ssh forward previews use (`src/preview.ts`).
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Berth, BerthError, getBerth } from "./berth.ts";
import { shipOf } from "./dispatch.ts";
import { getFleetHome } from "./fleet-home.ts";
import {
  createHcClient,
  type HcClient,
  HcError,
  HcRpcError,
} from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
  type HcStreamSession,
} from "./herdr/transport.ts";
import { findItem, findRepoRoot, PlanError, readPlan } from "./plan-store.ts";
import {
  previewDir,
  previewSshArgv,
  type SpawnedForward,
  spawnDetachedForward,
} from "./preview.ts";
import { processAlive, processTreeEnd } from "./proc.ts";
import { listSectors, sectorSshHost } from "./sector.ts";
import { selfCommand } from "./self-command.ts";
import {
  type BridgeTerminalInfo,
  generateBridgeToken,
  startTermBridge,
  type TermBridge,
} from "./term-bridge.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const TERM_USAGE = `Usage: fleetctl term open <task> [--shell] [--repo DIR] [--json]
       fleetctl term serve [<terminal|task>] [--terminal <address|name>] [--look-only] [--port <n>] [--token <token>] [--json]
       fleetctl term serve --on <sector> --remote-port <n> --token <token> [--port <n>] [--json]
       fleetctl term serve ... --detach     start it in the background once; a second start reuses it
       fleetctl term serve ... --stop       stop the one --detach started
  open   Start a kept shell (keep: true, fleet.role=shell) in the Task's Berth.
  serve  Serve a terminal (default: the newest live fleet.role=shell terminal) on a localhost-only
         WebSocket with a per-session token. --look-only refuses typing and resizing.
         --on <sector> forwards a localhost port to a bridge running on that Sector through the
         same ssh forward preview uses; name its port and token with --remote-port and --token.
         --detach starts the bridge (or the forward) in the background, records its port, token and
         pid under <fleet home>/term-bridges/, prints them and returns; while that one still answers,
         the same command prints it again (reused) and starts nothing. A detached bridge publishes
         its address and state on the terminal as the herdr label fleet.bridge (fleet.bridge.look
         when look-only), which FleetView reads through the herdr API, and ends once the terminal
         has finished.`;

/** A refusal or bad input from the term commands. */
export class TermError extends Error {
  readonly kind: string;
  constructor(message: string, kind = "term") {
    super(message);
    this.kind = kind;
  }
}

export interface TermDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  fleetHome?: string;
  /** How to reach herdr-core; tests pass a fake. Default: connectHc. */
  connect?: (
    opts?: ConnectOptions,
  ) => Promise<HcSession & Partial<Pick<HcStreamSession, "onClose">>>;
  connectOptions?: ConnectOptions;
  /** For `term open`: resolves the Task's Berth (tests pass a stand-in). */
  berth?: (repo: string, task: string) => Pick<Berth, "task" | "path">;
  /** Bridge poll interval in ms; tests make it small. */
  pollMs?: number;
  /** How often the bridge re-reads terminal facts for EXIT; tests may pass 0. */
  infoEveryMs?: number;
  /** Token override for a scripted serve (default: a fresh per-session token). */
  token?: string;
  /** The ssh host for a Sector (default: the core's machine list and the ssh config). */
  sshHost?: (sector: string) => Promise<string>;
  /** Starts the forward detached and returns its pid (default: the real ssh). */
  spawnForward?: (argv: string[], logFile: string) => SpawnedForward;
  /** Whether something accepts connections on this loopback port. */
  accepts?: (port: number) => Promise<boolean>;
  /** Whether this loopback port is free to listen on. */
  portFree?: (port: number) => Promise<boolean>;
  alive?: (pid: number) => boolean;
  end?: (pid: number) => void;
  timeoutMs?: number;
  sshProgram?: string;
  /** Stops a serve or forward (tests abort it; default: SIGINT/SIGTERM). */
  signal?: AbortSignal;
  /** For --detach: starts this program again in the background (default: selfCommand(), detached). */
  spawnSelf?: (argv: string[], logFile: string) => SpawnedForward;
  /** For --detach: the command that runs this program (default: selfCommand()). */
  self?: string[];
  /** For a recorded (detached) bridge: how often it checks the terminal is still there; 0 never. */
  watchEveryMs?: number;
  /** For a recorded bridge: how long it keeps serving after the terminal finished. */
  finishedGraceMs?: number;
}

/** What a detached bridge or forward leaves in `<fleet home>/term-bridges/`. */
export interface BridgeRecord {
  kind: "bridge" | "forward";
  /** The terminal served (a bridge), or empty (a forward). */
  terminal: string;
  hostname: string;
  port: number;
  url: string;
  token: string;
  lookOnly: boolean;
  pid: number;
  started: string;
  state: "live";
  sector?: string;
  remotePort?: number;
}

/** The herdr label a detached bridge sets on its terminal (`.look` when look-only). */
export const BRIDGE_LABEL = "fleet.bridge";
export function bridgeLabelKey(lookOnly: boolean): string {
  return lookOnly ? `${BRIDGE_LABEL}.look` : BRIDGE_LABEL;
}

/** The label's value: what a viewer needs to connect, and the bridge's state. */
export function bridgeLabelValue(r: BridgeRecord): string {
  return JSON.stringify({
    port: r.port,
    token: r.token,
    pid: r.pid,
    state: r.state,
    lookOnly: r.lookOnly,
  });
}

export function bridgeDir(fleetHome: string): string {
  return join(fleetHome, "term-bridges");
}

export function bridgeRecordFile(
  fleetHome: string,
  terminal: string,
  lookOnly: boolean,
): string {
  return join(
    bridgeDir(fleetHome),
    `${safeName(terminal)}${lookOnly ? ".look" : ""}.json`,
  );
}

export function forwardRecordFile(
  fleetHome: string,
  sector: string,
  remotePort: number,
): string {
  return join(
    bridgeDir(fleetHome),
    `fwd-${safeName(sector)}@${remotePort}.json`,
  );
}

export function readBridgeRecord(file: string): BridgeRecord | undefined {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as BridgeRecord;
    return typeof r.pid === "number" &&
      typeof r.port === "number" &&
      typeof r.token === "string"
      ? r
      : undefined;
  } catch {
    return undefined;
  }
}

function writeBridgeRecord(file: string, r: BridgeRecord): void {
  mkdirSync(dirname(file), { recursive: true });
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, `${JSON.stringify(r, null, 2)}\n`, { mode: 0o600 });
}

function failureKind(e: unknown): string {
  if (e instanceof TermError) return e.kind;
  if (e instanceof BerthError) return "berth";
  if (e instanceof PlanError) return "plan";
  if (e instanceof HcCoreNotRunningError) return "core_not_running";
  if (e instanceof HcRpcError) return e.kind ?? "rpc_error";
  if (e instanceof HcError) return "hc_error";
  return "error";
}

function failureMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function reportFailure(
  o: TermDeps,
  json: boolean,
  e: unknown,
  command = "term",
): number {
  const kind = failureKind(e);
  const message = failureMessage(e);
  if (json) o.err(JSON.stringify({ error: { kind, message } }));
  else for (const l of message.split("\n")) o.err(`fleetctl ${command}: ${l}`);
  return 1;
}

function shipFromPlan(repo: string, task: string): string | undefined {
  try {
    const plan = readPlan(findRepoRoot(repo));
    if (plan === undefined) return undefined;
    return shipOf(plan, findItem(plan, task)) ?? undefined;
  } catch {
    return undefined;
  }
}

function defaultBerth(
  repo: string,
  task: string,
): Pick<Berth, "task" | "path"> {
  const r = getBerth(repo, task, { ship: shipFromPlan(repo, task) });
  return { task: r.berth.task, path: r.berth.path };
}

/** Whether `--key=value` or `--key value` supplies a flag's value. */
function optionValue(
  args: string[],
  i: number,
  inline: string | undefined,
): { value: string | undefined; next: number } {
  if (inline !== undefined) return { value: inline, next: i };
  const value = args[i + 1];
  if (value === undefined || value === "" || value.startsWith("--"))
    return { value: undefined, next: i };
  return { value, next: i + 1 };
}

function splitFlag(arg: string): [string, string | undefined] {
  const eq = arg.indexOf("=");
  if (eq < 0) return [arg, undefined];
  return [arg.slice(0, eq), arg.slice(eq + 1)];
}

function parsePort(
  text: string | undefined,
  allowZero = false,
): number | undefined {
  if (text === undefined || !/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  if (!Number.isInteger(n)) return undefined;
  if (allowZero ? n < 0 || n > 65535 : n < 1 || n > 65535) return undefined;
  return n;
}

interface OpenArgs {
  task?: string;
  shell: boolean;
  repo: string;
  json: boolean;
}

function parseOpenArgs(args: string[], o: TermDeps): OpenArgs | number {
  const parsed: OpenArgs = { shell: false, repo: ".", json: false };
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--") && a !== "-h") {
      positional.push(a);
      continue;
    }
    const [flag, inline] = splitFlag(a);
    if (flag === "--shell" && inline === undefined) parsed.shell = true;
    else if (flag === "--json" && inline === undefined) parsed.json = true;
    else if (flag === "--help" || flag === "-h") {
      o.out(TERM_USAGE);
      return 0;
    } else if (flag === "--repo") {
      const got = optionValue(args, i, inline);
      if (got.value === undefined) {
        o.err(`fleetctl term open: --repo needs a folder`);
        o.err(TERM_USAGE);
        return 2;
      }
      parsed.repo = got.value;
      i = got.next;
    } else {
      o.err(`fleetctl term open: unknown option ${a}`);
      o.err(TERM_USAGE);
      return 2;
    }
  }
  if (positional.length !== 1) {
    o.err(TERM_USAGE);
    return 2;
  }
  parsed.task = positional[0] as string;
  return parsed;
}

/** Run `fleetctl term open <task> [--shell]`; returns the exit code. */
export async function runTermOpenCommand(
  args: string[],
  o: TermDeps,
): Promise<number> {
  const parsed = parseOpenArgs(args, o);
  if (typeof parsed === "number") return parsed;
  const task = parsed.task as string;
  let session: HcSession | undefined;
  try {
    const berth = (o.berth ?? defaultBerth)(parsed.repo, task);
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const run = await client.call("terminal.run", {
      cwd: berth.path,
      keep: true,
      labels: { "fleet.role": "shell", "fleet.task": task },
      no_parent: true,
      outlive_parent: true,
      no_notify: true,
    });
    if (parsed.json)
      o.out(
        JSON.stringify({
          task,
          berth: berth.path,
          terminal: run.address,
          argv: run.argv,
          labels: run.labels,
          keep: true,
        }),
      );
    else
      o.out(
        `opened kept shell ${run.address} in berth ${berth.path} for ${task} (fleet.role=shell)`,
      );
    return 0;
  } catch (e) {
    return reportFailure(o, parsed.json, e, "term open");
  } finally {
    session?.close();
  }
}

interface ServeArgs {
  positional?: string;
  terminal?: string;
  lookOnly: boolean;
  port?: number;
  token?: string;
  on?: string;
  remotePort?: number;
  json: boolean;
  detach: boolean;
  stop: boolean;
  /** Internal: the record file a detached bridge writes once listening (set by --detach). */
  record?: string;
}

function parseServeArgs(args: string[], o: TermDeps): ServeArgs | number {
  const parsed: ServeArgs = {
    lookOnly: false,
    json: false,
    detach: false,
    stop: false,
  };
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--") && a !== "-h") {
      positional.push(a);
      continue;
    }
    const [flag, inline] = splitFlag(a);
    if (flag === "--look-only" && inline === undefined) parsed.lookOnly = true;
    else if (flag === "--json" && inline === undefined) parsed.json = true;
    else if (flag === "--detach" && inline === undefined) parsed.detach = true;
    else if (flag === "--stop" && inline === undefined) parsed.stop = true;
    else if (flag === "--help" || flag === "-h") {
      o.out(TERM_USAGE);
      return 0;
    } else if (
      flag === "--record" ||
      flag === "--terminal" ||
      flag === "--port" ||
      flag === "--token" ||
      flag === "--on" ||
      flag === "--remote-port"
    ) {
      const got = optionValue(args, i, inline);
      if (got.value === undefined) {
        o.err(`fleetctl term serve: ${flag} needs a value`);
        o.err(TERM_USAGE);
        return 2;
      }
      i = got.next;
      if (flag === "--record") parsed.record = got.value;
      else if (flag === "--terminal") parsed.terminal = got.value;
      else if (flag === "--token") parsed.token = got.value;
      else if (flag === "--on") parsed.on = got.value;
      else if (flag === "--port") {
        const port = parsePort(got.value, true);
        if (port === undefined) {
          o.err(
            `fleetctl term serve: --port takes a port 0 to 65535, got ${got.value}`,
          );
          return 2;
        }
        parsed.port = port;
      } else {
        const port = parsePort(got.value);
        if (port === undefined) {
          o.err(
            `fleetctl term serve: --remote-port takes a port 1 to 65535, got ${got.value}`,
          );
          return 2;
        }
        parsed.remotePort = port;
      }
    } else {
      o.err(`fleetctl term serve: unknown option ${a}`);
      o.err(TERM_USAGE);
      return 2;
    }
  }
  if (positional.length > 1) {
    o.err(TERM_USAGE);
    return 2;
  }
  parsed.positional = positional[0];
  if (parsed.positional !== undefined && parsed.terminal !== undefined) {
    o.err(
      "fleetctl term serve: name a terminal once, not both as an argument and --terminal\n" +
        TERM_USAGE,
    );
    return 2;
  }
  if (parsed.detach && parsed.stop) {
    o.err(
      "fleetctl term serve: --detach starts a bridge and --stop ends one; give one",
    );
    return 2;
  }
  if (
    parsed.record !== undefined &&
    (parsed.detach || parsed.stop || parsed.on !== undefined)
  ) {
    o.err(
      "fleetctl term serve: --record is set by --detach for the bridge it starts",
    );
    return 2;
  }
  if (parsed.on !== undefined && parsed.stop) {
    if (parsed.remotePort === undefined) {
      o.err("fleetctl term serve --on <sector> --stop needs --remote-port <n>");
      return 2;
    }
  } else if (parsed.on !== undefined) {
    if (parsed.remotePort === undefined || parsed.token === undefined) {
      o.err(
        "fleetctl term serve --on <sector> needs --remote-port <n> and the token of the bridge running there\n" +
          TERM_USAGE,
      );
      return 2;
    }
    if (parsed.positional !== undefined || parsed.terminal !== undefined) {
      o.err(
        "fleetctl term serve --on <sector> forwards to that Sector's bridge; choose the terminal there, not here\n" +
          TERM_USAGE,
      );
      return 2;
    }
  } else {
    if (parsed.remotePort !== undefined) {
      o.err("fleetctl term serve: --remote-port goes with --on <sector>");
      return 2;
    }
    if (o.token !== undefined && parsed.token === undefined)
      parsed.token = o.token;
  }
  return parsed;
}

function newestFirst(
  a: { address: string; created_ms?: number },
  b: { address: string; created_ms?: number },
): number {
  const d = (b.created_ms ?? 0) - (a.created_ms ?? 0);
  return d !== 0 ? d : a.address.localeCompare(b.address);
}

async function resolveServedTerminal(
  client: HcClient,
  wanted: string | undefined,
  explicit: boolean,
): Promise<string> {
  if (explicit && wanted !== undefined) return wanted;
  if (wanted !== undefined) {
    const all = await client.call("terminal.list", {});
    const exact = all.terminals.find(
      (t) => t.address === wanted || t.name === wanted,
    );
    if (exact !== undefined) return exact.address;
  }
  const labels: Record<string, string> = { "fleet.role": "shell" };
  if (wanted !== undefined) labels["fleet.task"] = wanted;
  const listed = await client.call("terminal.list", { labels });
  const live = listed.terminals
    .filter((t) => t.state === "live")
    .sort(newestFirst);
  if (live[0] !== undefined) return live[0].address;
  throw new TermError(
    wanted === undefined
      ? "no live shell terminal to serve; run fleetctl term open <task> --shell or name a terminal"
      : `no terminal or shell for ${wanted}`,
    "not_found",
  );
}

function defaultAccepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = connect({ host: "127.0.0.1", port });
    c.once("connect", () => {
      c.destroy();
      resolve(true);
    });
    c.once("error", () => resolve(false));
  });
}

function defaultPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
}

function anyFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function defaultSshHost(sector: string): Promise<string> {
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc();
    const client = createHcClient(session);
    await client.hello();
    const { machines } = await listSectors(client);
    const m = machines.find(
      (x) => x.name.toLowerCase() === sector.toLowerCase(),
    );
    return m === undefined ? sector : sectorSshHost(m);
  } catch {
    // No core here: the ssh config's Host block of the Sector's name, as fleetctl's other ssh calls.
    return sector;
  } finally {
    session?.close();
  }
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, "_");
}

function lastLine(file: string): string {
  try {
    const lines = readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "");
    return lines[lines.length - 1] ?? "";
  } catch {
    return "";
  }
}

/** Resolve when the signal aborts (or SIGINT/SIGTERM arrives when no signal was given). */
function waitForStop(signal?: AbortSignal): Promise<void> {
  if (signal !== undefined) {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
  return new Promise((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

async function runServeForward(a: ServeArgs, o: TermDeps): Promise<number> {
  const sector = a.on as string;
  const remotePort = a.remotePort as number;
  const token = a.token as string;
  const fleetHome = o.fleetHome ?? getFleetHome();
  const alive = o.alive ?? processAlive;
  const accepts = o.accepts ?? defaultAccepts;
  const file = forwardRecordFile(fleetHome, sector, remotePort);
  if (a.stop)
    return stopRecorded(
      o,
      a.json,
      file,
      `the forward to ${sector} port ${remotePort}`,
    );
  if (a.detach) {
    const before = readBridgeRecord(file);
    if (before !== undefined) {
      if (alive(before.pid) && (await accepts(before.port))) {
        printDetached(o, a.json, before, true);
        return 0;
      }
      if (alive(before.pid)) (o.end ?? processTreeEnd)(before.pid);
      rmSync(file, { force: true });
    }
  }
  let target: string;
  try {
    target = await (o.sshHost ?? defaultSshHost)(sector);
  } catch (e) {
    return reportFailure(o, a.json, e, "term serve");
  }
  const localPort =
    a.port !== undefined
      ? a.port
      : (await (o.portFree ?? defaultPortFree)(remotePort))
        ? remotePort
        : await anyFreePort();
  const logFile = `${previewDir(fleetHome)}/term-${safeName(sector)}@${remotePort}.log`;
  mkdirSync(dirname(logFile), { recursive: true });
  let child: SpawnedForward;
  try {
    // Inside the try: a destination ssh could read as an option is refused here, with its reason.
    const argv = previewSshArgv(
      target,
      localPort,
      remotePort,
      o.sshProgram ?? "ssh",
    );
    child = (o.spawnForward ?? spawnDetachedForward)(argv, logFile);
  } catch (e) {
    return reportFailure(
      o,
      a.json,
      e instanceof Error ? e : new Error(String(e)),
      "term serve",
    );
  }
  const until = Date.now() + (o.timeoutMs ?? 15_000);
  let up = false;
  while (Date.now() < until) {
    if (await accepts(localPort)) {
      up = true;
      break;
    }
    if (!alive(child.pid)) break;
    await sleep(100);
  }
  if (!up) {
    if (alive(child.pid)) (o.end ?? processTreeEnd)(child.pid);
    const why = lastLine(logFile);
    return reportFailure(
      o,
      a.json,
      new TermError(
        `no forward to ${sector} (${target}): ${
          alive(child.pid) ? "timed out" : "ssh exited"
        }${why === "" ? "" : ` (${why})`}`,
        "forward",
      ),
      "term serve",
    );
  }
  const url = `ws://127.0.0.1:${localPort}/`;
  if (a.detach) {
    const r: BridgeRecord = {
      kind: "forward",
      terminal: "",
      hostname: "127.0.0.1",
      port: localPort,
      url,
      token,
      lookOnly: false,
      pid: child.pid,
      started: new Date().toISOString(),
      state: "live",
      sector,
      remotePort,
    };
    writeBridgeRecord(file, r);
    printDetached(o, a.json, r, false);
    return 0;
  }
  if (a.json)
    o.out(
      JSON.stringify({
        sector,
        target,
        hostname: "127.0.0.1",
        localPort,
        remotePort,
        url,
        token,
        pid: child.pid,
      }),
    );
  else {
    o.out(
      `forwarding 127.0.0.1:${localPort} to ${sector}'s bridge on 127.0.0.1:${remotePort}`,
    );
    o.out(`url: ${url}?token=${encodeURIComponent(token)}`);
    o.out(`token: ${token}`);
  }
  await waitForStop(o.signal);
  if (alive(child.pid)) (o.end ?? processTreeEnd)(child.pid);
  return 0;
}

async function runServeLocal(a: ServeArgs, given: TermDeps): Promise<number> {
  // A detached bridge runs in a terminal the core removes once it exits: what it says on stderr also goes to
  // the log beside its record, which `--detach` quotes when the bridge does not start.
  const log = a.record?.replace(/\.json$/, ".log");
  const o: TermDeps =
    log === undefined
      ? given
      : {
          ...given,
          err: (l) => {
            given.err(l);
            try {
              refuseRealWrite(log, "the real fleet home");
              appendFileSync(log, `${l}\n`);
            } catch {
              // the log is a help, never a reason to stop
            }
          },
        };
  const token =
    a.token ?? (o.token !== undefined ? o.token : generateBridgeToken());
  let session: HcSession | undefined;
  let bridge: TermBridge | undefined;
  let coreGone = false;
  let closing = false;
  let record: BridgeRecord | undefined;
  try {
    const opened = await (o.connect ?? connectHc)(o.connectOptions);
    session = opened;
    const client = createHcClient(session);
    await client.hello();
    const address = await resolveServedTerminal(
      client,
      a.terminal ?? a.positional,
      a.terminal !== undefined,
    );
    const ops = createTerminalOps(client);
    // Task P30.SS2.SH4.T13: failures were swallowed. Each new one is said once (the poll repeats the same one).
    let lastError = "";
    // A bridge whose line to the core is gone can neither show nor type: it ends, so its viewers see the drop and
    // find or start another one, instead of typing into nothing.
    const lost = new Promise<void>((resolve) => {
      opened.onClose?.((e) => {
        if (closing) return;
        coreGone = true;
        o.err(`fleetctl term serve: lost the core: ${failureMessage(e)}`);
        resolve();
      });
    });
    bridge = await startTermBridge({
      onError: (e) => {
        const said = failureMessage(e);
        if (said === lastError) return;
        lastError = said;
        o.err(`fleetctl term serve: ${address}: ${said}`);
      },
      terminal: address,
      ops,
      token,
      lookOnly: a.lookOnly,
      port: a.port ?? 0,
      pollMs: o.pollMs ?? 120,
      infoEveryMs: o.infoEveryMs ?? 1500,
      info: () =>
        client.call("terminal.get", { terminal: address }) as Promise<
          BridgeTerminalInfo | undefined
        >,
    });
    const url = `ws://127.0.0.1:${bridge.port}/`;
    if (a.record !== undefined) {
      record = {
        kind: "bridge",
        terminal: address,
        hostname: bridge.hostname,
        port: bridge.port,
        url,
        token: bridge.token,
        lookOnly: bridge.lookOnly,
        pid: process.pid,
        started: new Date().toISOString(),
        state: "live",
      };
      writeBridgeRecord(a.record, record);
      // The herdr API path: FleetView reads this label through terminals(). Only this machine's
      // terminals carry it, so the port it names is always on the terminal's own machine.
      if (!address.includes("/"))
        await setBridgeLabel(
          client,
          address,
          bridgeLabelKey(a.lookOnly),
          bridgeLabelValue(record),
          o,
        );
    }
    if (a.json)
      o.out(
        JSON.stringify({
          terminal: bridge.terminal,
          hostname: bridge.hostname,
          port: bridge.port,
          url,
          token: bridge.token,
          lookOnly: bridge.lookOnly,
        }),
      );
    else {
      o.out(
        `serving ${bridge.terminal} on ${bridge.hostname}:${bridge.port}${
          bridge.lookOnly ? " (look-only)" : ""
        }`,
      );
      o.out(`url: ${url}?token=${encodeURIComponent(bridge.token)}`);
      o.out(`token: ${bridge.token}`);
    }
    if (a.record === undefined)
      await Promise.race([waitForStop(o.signal), lost]);
    else {
      const watched = watchTerminal(client, address, o);
      await Promise.race([waitForStop(o.signal), watched.done, lost]);
      watched.cancel();
    }
    return 0;
  } catch (e) {
    return reportFailure(o, a.json, e, "term serve");
  } finally {
    closing = true;
    if (bridge !== undefined) await bridge.stop();
    if (a.record !== undefined && record !== undefined) {
      if (readBridgeRecord(a.record)?.pid === process.pid)
        rmSync(a.record, { force: true });
      if (session !== undefined && !coreGone && !record.terminal.includes("/"))
        await setBridgeLabel(
          createHcClient(session),
          record.terminal,
          bridgeLabelKey(record.lookOnly),
          "",
          o,
        );
    }
    session?.close();
  }
}

async function setBridgeLabel(
  client: HcClient,
  terminal: string,
  key: string,
  value: string,
  o: TermDeps,
): Promise<void> {
  try {
    await client.call("terminal.label", { terminal, labels: { [key]: value } });
  } catch (e) {
    // A label that cannot be set leaves only the hc fallback to find this bridge; say so, go on.
    o.err(
      `fleetctl term serve: could not set the ${key} label on ${terminal}: ${failureMessage(e)}`,
    );
  }
}

/**
 * A recorded (detached) bridge ends by itself once its terminal is gone or has finished (after a
 * grace so a viewer still gets EXIT), so stale bridges do not pile up polling the core.
 */
function watchTerminal(
  client: HcClient,
  address: string,
  o: TermDeps,
): { done: Promise<void>; cancel: () => void } {
  const every = o.watchEveryMs ?? 5000;
  const grace = o.finishedGraceMs ?? 10_000;
  let timer: ReturnType<typeof setInterval> | undefined;
  let finishedAt: number | undefined;
  let busy = false;
  const done = new Promise<void>((resolve) => {
    if (every <= 0) return;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const t = (await client.call("terminal.get", { terminal: address })) as
          | { state?: string }
          | undefined;
        if (t?.state === "finished") {
          finishedAt ??= Date.now();
          if (Date.now() - finishedAt >= grace) resolve();
        }
      } catch (e) {
        if (e instanceof HcRpcError && e.kind === "not_found") resolve();
      } finally {
        busy = false;
      }
    }, every);
  });
  return {
    done,
    cancel: () => {
      if (timer !== undefined) clearInterval(timer);
    },
  };
}

function printDetached(
  o: TermDeps,
  json: boolean,
  r: BridgeRecord,
  reused: boolean,
): void {
  if (json) {
    o.out(JSON.stringify({ ...r, reused }));
    return;
  }
  const what =
    r.kind === "forward"
      ? `forward 127.0.0.1:${r.port} to ${r.sector}'s bridge on 127.0.0.1:${r.remotePort}`
      : `bridge for ${r.terminal} on ${r.hostname}:${r.port}${r.lookOnly ? " (look-only)" : ""}`;
  o.out(`${reused ? "reusing" : "started"} ${what} (pid ${r.pid})`);
  o.out(`url: ${r.url}?token=${encodeURIComponent(r.token)}`);
  o.out(`token: ${r.token}`);
}

function stopRecorded(
  o: TermDeps,
  json: boolean,
  file: string,
  what: string,
): number {
  const r = readBridgeRecord(file);
  if (r === undefined) {
    if (json) o.out(JSON.stringify({ stopped: false, reason: "none running" }));
    else o.err(`fleetctl term serve: no detached ${what} is running`);
    return json ? 0 : 1;
  }
  if (r.pid > 0 && (o.alive ?? processAlive)(r.pid))
    (o.end ?? processTreeEnd)(r.pid);
  rmSync(file, { force: true });
  if (json) o.out(JSON.stringify({ stopped: true, ...r }));
  else o.out(`stopped ${what} (pid ${r.pid}, port ${r.port})`);
  return 0;
}

/** A detached bridge being started: whether it still runs, how to end it, and whether a record is its own. */
interface Launched {
  owns: (r: BridgeRecord) => boolean;
  alive: () => Promise<boolean>;
  end: () => Promise<void>;
  /** Called once the wait is over (closes the core session the launcher used). */
  done: () => void;
}

/** A child started by `TermDeps.spawnSelf` (tests): a plain process with a pid. */
function spawnedLauncher(child: SpawnedForward, o: TermDeps): Launched {
  const alive = o.alive ?? processAlive;
  return {
    owns: (r) => r.pid === child.pid,
    alive: async () => alive(child.pid),
    end: async () => (o.end ?? processTreeEnd)(child.pid),
    done: () => {},
  };
}

/** The name of a detached bridge's own terminal: unique among live terminals, at most 32 of a-z 0-9 - _ . */
export function bridgeTerminalName(
  terminal: string,
  lookOnly: boolean,
): string {
  const base = terminal.toLowerCase().replace(/[^a-z0-9_.-]/g, "-");
  return `bridge-${base}${lookOnly ? "-look" : ""}`.slice(0, 32);
}

/**
 * The default: the bridge runs in a terminal of its own that herdr-core keeps (`outlive_parent`, no parent,
 * removed once it exits). A plain detached child is not enough: `hc exec` (FleetView's way to run fleetctl on
 * the Mac, and its hc fallback) ends every process its command started once that command returns, so a bridge
 * started under it was killed before FleetView could connect. The core keeps its terminals whoever asked.
 */
async function coreLauncher(
  argv: string[],
  terminal: string,
  lookOnly: boolean,
  fleetHome: string,
  o: TermDeps,
): Promise<Launched> {
  const session = await (o.connect ?? connectHc)(o.connectOptions);
  const client = createHcClient(session);
  await client.hello();
  const run = await client.call("terminal.run", {
    argv,
    env: { FLEET_HOME: fleetHome },
    labels: { "fleet.role": "bridge", "fleet.bridge.for": terminal },
    name: bridgeTerminalName(terminal, lookOnly),
    no_parent: true,
    outlive_parent: true,
    no_notify: true,
    rm: true,
  });
  const at = run.address;
  return {
    owns: () => true,
    alive: async () => {
      try {
        const t = (await client.call("terminal.get", { terminal: at })) as
          | { state?: string }
          | undefined;
        return t?.state !== "finished";
      } catch {
        return false;
      }
    },
    end: async () => {
      try {
        await client.call("terminal.kill", { terminal: at });
      } catch {
        // already gone
      }
    },
    done: () => session.close(),
  };
}

/** `fleetctl term serve [terminal] [--look-only] --detach | --stop`: a bridge in the background. */
async function runServeDetached(a: ServeArgs, o: TermDeps): Promise<number> {
  const fleetHome = o.fleetHome ?? getFleetHome();
  const alive = o.alive ?? processAlive;
  const accepts = o.accepts ?? defaultAccepts;
  const wanted = a.terminal ?? a.positional;
  let address: string;
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    address = await resolveServedTerminal(
      client,
      wanted,
      a.terminal !== undefined,
    );
    if (a.stop) {
      const file = bridgeRecordFile(fleetHome, address, a.lookOnly);
      const code = stopRecorded(o, a.json, file, `bridge for ${address}`);
      if (!address.includes("/"))
        await setBridgeLabel(
          client,
          address,
          bridgeLabelKey(a.lookOnly),
          "",
          o,
        );
      return code;
    }
  } catch (e) {
    // No core: --stop still ends a bridge named exactly as it was started.
    if (a.stop && wanted !== undefined)
      return stopRecorded(
        o,
        a.json,
        bridgeRecordFile(fleetHome, wanted, a.lookOnly),
        `bridge for ${wanted}`,
      );
    return reportFailure(o, a.json, e, "term serve");
  } finally {
    session?.close();
  }
  const file = bridgeRecordFile(fleetHome, address, a.lookOnly);
  const before = readBridgeRecord(file);
  if (before !== undefined) {
    if (alive(before.pid) && (await accepts(before.port))) {
      printDetached(o, a.json, before, true);
      return 0;
    }
    if (alive(before.pid)) (o.end ?? processTreeEnd)(before.pid);
    rmSync(file, { force: true });
  }
  // The token is the child's own (a fresh one) unless one was named: never on a command line by default.
  const token = a.token ?? o.token;
  const argv = [
    ...(o.self ?? selfCommand()),
    "term",
    "serve",
    "--terminal",
    address,
    "--record",
    file,
    "--json",
    ...(a.lookOnly ? ["--look-only"] : []),
    ...(a.port !== undefined ? ["--port", String(a.port)] : []),
    ...(token !== undefined ? ["--token", token] : []),
  ];
  const logFile = file.replace(/\.json$/, ".log");
  mkdirSync(dirname(logFile), { recursive: true });
  rmSync(logFile, { force: true });
  let child: Launched;
  try {
    child =
      o.spawnSelf !== undefined
        ? spawnedLauncher(o.spawnSelf(argv, logFile), o)
        : await coreLauncher(argv, address, a.lookOnly, fleetHome, o);
  } catch (e) {
    return reportFailure(
      o,
      a.json,
      e instanceof Error ? e : new Error(String(e)),
      "term serve",
    );
  }
  try {
    const until = Date.now() + (o.timeoutMs ?? 15_000);
    while (Date.now() < until) {
      const r = existsSync(file) ? readBridgeRecord(file) : undefined;
      if (r !== undefined && child.owns(r) && (await accepts(r.port))) {
        printDetached(o, a.json, r, false);
        return 0;
      }
      if (!(await child.alive())) break;
      await sleep(100);
    }
  } finally {
    child.done();
  }
  const running = await child.alive();
  if (running) await child.end();
  const why = lastLine(logFile);
  return reportFailure(
    o,
    a.json,
    new TermError(
      `the detached bridge for ${address} did not start: ${running ? "timed out" : "it exited"}${
        why === "" ? "" : ` (${why})`
      }`,
      "detach",
    ),
    "term serve",
  );
}

/** Run `fleetctl term serve ...`; returns the exit code. */
export async function runTermServeCommand(
  args: string[],
  o: TermDeps,
): Promise<number> {
  const parsed = parseServeArgs(args, o);
  if (typeof parsed === "number") return parsed;
  if (parsed.on !== undefined) return runServeForward(parsed, o);
  if (parsed.detach || parsed.stop) return runServeDetached(parsed, o);
  return runServeLocal(parsed, o);
}

/** Run `fleetctl term ...`; returns the exit code. */
export async function runTermCommand(
  args: string[],
  o: TermDeps,
): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "open") return runTermOpenCommand(rest, o);
  if (sub === "serve") return runTermServeCommand(rest, o);
  if (sub === "--help" || sub === "-h" || sub === "help") {
    o.out(TERM_USAGE);
    return 0;
  }
  if (sub === undefined) {
    o.err(TERM_USAGE);
    return 2;
  }
  o.err(`fleetctl term: unknown command ${sub}`);
  o.err(TERM_USAGE);
  return 2;
}
