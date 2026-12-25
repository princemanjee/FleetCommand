// `fleetctl preview <task> <port> [--on <sector>] [--stop] [--json]` (task P19.SS3.SH1.T2, ticket
// .scratch/cloudroom-integration/issues/30-previews.md): a dev server a task runs on another Sector
// is reached from this machine through an ssh `-L` forward over the Sector link. The command opens
// the forward, prints the localhost URL and returns; it never opens a browser or any other window.
// `--stop` ends the forward.
//
// - The Sector is the one the plan says runs the task (`machine`, task P10.SS1.SH1.T83), or `--on`.
//   A task on this machine needs no forward: its URL is printed as it is.
// - The ssh host is found the way fleetctl's other ssh calls find it (`sectorSshHost`): the core's
//   machine list and the ssh config; with no core running, the Sector's name goes to ssh as it is.
// - The forward is a detached `ssh -N -L 127.0.0.1:<local>:127.0.0.1:<port> <host>` with BatchMode
//   (a refused key fails, never prompts) and ExitOnForwardFailure. It outlives the command; its pid,
//   ports and URL are kept in `<fleet home>/previews/<task>@<port>.json`, and ssh's own messages in
//   the `.log` beside it. The local port is the same number as the remote one when it is free.
// - Asking again for a forward that is still up prints the same URL and opens nothing new.
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome, thisSector } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { findItem, findRepoRoot, requirePlan } from "./plan-store.ts";
import { processAlive, processTreeEnd } from "./proc.ts";
import { listSectors, sectorSshHost } from "./sector.ts";
import { sshDestinationArgs } from "./ssh-target.ts";

export const PREVIEW_USAGE =
  "Usage: fleetctl preview <task> <port> [--on <sector>] [--stop] [--json]";

export interface PreviewRecord {
  task: string;
  sector: string;
  /** The ssh host the forward goes to. */
  target: string;
  /** The dev server's port on the Sector. */
  port: number;
  /** The port on this machine's loopback. */
  localPort: number;
  url: string;
  /** The ssh process; 0 when no forward was needed (the task runs here). */
  pid: number;
  started: string;
}

export interface SpawnedForward {
  pid: number;
}

export interface PreviewDeps {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  cwd?: string;
  /** This machine's Sector name (default: the fleet settings'). */
  here?: string;
  /** The Sector the plan says runs a task (default: the plan in the repo around `cwd`). */
  taskSector?: (task: string) => string | undefined;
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
  /** How long to wait for the forward to accept (default 15 s). */
  timeoutMs?: number;
  sshProgram?: string;
  now?: () => Date;
}

/** The ssh command for the forward: nothing but the forward, no prompt, gone when it cannot bind. */
export function previewSshArgv(
  target: string,
  localPort: number,
  port: number,
  program = "ssh",
): string[] {
  return [
    program,
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-L",
    `127.0.0.1:${localPort}:127.0.0.1:${port}`,
    ...sshDestinationArgs(target),
  ];
}

export function previewDir(fleetHome: string): string {
  return join(fleetHome, "previews");
}

function safeName(task: string): string {
  return task.replace(/[^A-Za-z0-9._-]/g, "_");
}

export function previewFile(
  fleetHome: string,
  task: string,
  port: number,
): string {
  return join(previewDir(fleetHome), `${safeName(task)}@${port}.json`);
}

export function readPreview(file: string): PreviewRecord | undefined {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as PreviewRecord;
    return typeof r.pid === "number" && typeof r.url === "string"
      ? r
      : undefined;
  } catch {
    return undefined;
  }
}

/** Every forward recorded on this machine. */
export function listPreviews(fleetHome: string): PreviewRecord[] {
  const dir = previewDir(fleetHome);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readPreview(join(dir, f)))
    .filter((r): r is PreviewRecord => r !== undefined);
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

/** Start ssh detached, its output to `logFile`, so it outlives this command. */
export function spawnDetachedForward(
  argv: string[],
  logFile: string,
): SpawnedForward {
  const fd = openSync(logFile, "w");
  try {
    const [program, ...rest] = argv;
    const child = spawn(program as string, rest, {
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    if (child.pid === undefined)
      throw new Error(`could not start ${program as string}`);
    return { pid: child.pid };
  } finally {
    closeSync(fd);
  }
}

function defaultTaskSector(cwd: string): (task: string) => string | undefined {
  return (task) => {
    const item = findItem(requirePlan(findRepoRoot(cwd)), task);
    return item.machine;
  };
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

function parsePort(text: string | undefined): number | undefined {
  if (text === undefined || !/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : undefined;
}

export async function runPreviewCommand(
  args: string[],
  d: PreviewDeps,
): Promise<number> {
  const positional: string[] = [];
  let stop = false;
  let json = false;
  let on: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--stop") stop = true;
    else if (a === "--json") json = true;
    else if (a === "--on") {
      on = args[++i];
      if (on === undefined || on === "") {
        d.err(PREVIEW_USAGE);
        return 2;
      }
    } else if (a.startsWith("-")) {
      d.err(`fleetctl preview: unknown option ${a}\n${PREVIEW_USAGE}`);
      return 2;
    } else positional.push(a);
  }
  const [task, portText] = positional;
  const port = parsePort(portText);
  if (positional.length !== 2 || task === undefined || port === undefined) {
    d.err(PREVIEW_USAGE);
    return 2;
  }
  const fleetHome = d.fleetHome ?? getFleetHome();
  const file = previewFile(fleetHome, task, port);
  const alive = d.alive ?? processAlive;
  const accepts = d.accepts ?? defaultAccepts;
  const say = (r: PreviewRecord | null, line: string) =>
    json
      ? d.out(JSON.stringify(r === null ? { stopped: true, task, port } : r))
      : d.out(line);

  if (stop) {
    const r = readPreview(file);
    if (r === undefined) {
      d.err(`fleetctl preview: no preview of ${task} port ${port} is open`);
      return 1;
    }
    if (r.pid > 0 && alive(r.pid)) (d.end ?? processTreeEnd)(r.pid);
    rmSync(file, { force: true });
    rmSync(file.replace(/\.json$/, ".log"), { force: true });
    say(null, `preview of ${task} port ${port} stopped (${r.url} is closed)`);
    return 0;
  }

  // Already open and still answering: the same URL, nothing new started.
  const before = readPreview(file);
  if (before !== undefined && before.pid > 0) {
    if (alive(before.pid) && (await accepts(before.localPort))) {
      say(before, before.url);
      return 0;
    }
    if (alive(before.pid)) (d.end ?? processTreeEnd)(before.pid);
    rmSync(file, { force: true });
  }

  let sector = on;
  if (sector === undefined) {
    try {
      sector = (d.taskSector ?? defaultTaskSector(d.cwd ?? process.cwd()))(
        task,
      );
    } catch (e) {
      d.err(
        `fleetctl preview: ${e instanceof Error ? e.message : String(e)} (name the Sector with --on)`,
      );
      return 1;
    }
    if (sector === undefined) {
      d.err(
        `fleetctl preview: the plan names no Sector for ${task}: name it with --on <sector>`,
      );
      return 1;
    }
  }
  const here = d.here ?? thisSector({ fleetHome });
  const now = (d.now ?? (() => new Date()))().toISOString();

  if (sector.toLowerCase() === here.toLowerCase()) {
    const r: PreviewRecord = {
      task,
      sector,
      target: "",
      port,
      localPort: port,
      url: `http://localhost:${port}/`,
      pid: 0,
      started: now,
    };
    if (!json)
      d.err(`${task} runs on this machine (${sector}); no forward is needed`);
    say(r, r.url);
    return 0;
  }

  const target = await (d.sshHost ?? defaultSshHost)(sector);
  const localPort = (await (d.portFree ?? defaultPortFree)(port))
    ? port
    : await anyFreePort();
  mkdirSync(previewDir(fleetHome), { recursive: true });
  const logFile = file.replace(/\.json$/, ".log");
  let child: SpawnedForward;
  try {
    // Inside the try: a destination ssh could read as an option is refused here, with its reason.
    const argv = previewSshArgv(target, localPort, port, d.sshProgram ?? "ssh");
    child = (d.spawnForward ?? spawnDetachedForward)(argv, logFile);
  } catch (e) {
    d.err(
      `fleetctl preview: could not start ssh: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
  const until = Date.now() + (d.timeoutMs ?? 15_000);
  let up = false;
  while (Date.now() < until) {
    if (await accepts(localPort)) {
      up = true;
      break;
    }
    if (!alive(child.pid)) break;
    await sleep(150);
  }
  if (!up) {
    if (alive(child.pid)) (d.end ?? processTreeEnd)(child.pid);
    const why = lastLine(logFile);
    d.err(
      `fleetctl preview: no forward to ${sector} (${target}): ${alive(child.pid) ? "timed out" : "ssh exited"}${why === "" ? "" : ` (${why})`}`,
    );
    return 1;
  }
  const r: PreviewRecord = {
    task,
    sector,
    target,
    port,
    localPort,
    url: `http://localhost:${localPort}/`,
    pid: child.pid,
    started: now,
  };
  writeFileSync(file, `${JSON.stringify(r, null, 2)}\n`);
  if (!json)
    d.err(
      `forwarding localhost:${localPort} to port ${port} on ${sector}; stop it with fleetctl preview ${task} ${port} --stop`,
    );
  say(r, r.url);
  return 0;
}
