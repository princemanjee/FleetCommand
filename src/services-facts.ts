// Can this machine run that service (task P27.SS1.SH2.T1)? `fleetctl services facts -` runs on the machine that is asked
// and says what it saw there: Docker, free memory and disk, programs, ports, containers, secrets. `whyNot` turns that
// into a reason in words that say what to do, so nothing about a machine is ever guessed from another one.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir, hostname, networkInterfaces } from "node:os";
import { delimiter } from "node:path";
import { readDiskSpace } from "./disk-guard.ts";
import { thisSector } from "./fleet-home.ts";
import {
  boxesOf,
  type ContainerDef,
  EVERY,
  expandHome,
  portOf,
  type ServiceDef,
} from "./mac-services.ts";
import { readSecret } from "./secret-store.ts";
import { osLabel } from "./sector.ts";
import { programHere } from "./services-program.ts";
import { freeGbNow } from "./test-queue.ts";

/** What a machine is asked about. */
export interface FactsRequest {
  containers: string[];
  programs: string[];
  ports: number[];
  secrets: string[];
  /** Files or folders, and settings of the machine's environment: only whether they are there. */
  paths: string[];
  env: string[];
}

export interface ContainerSeen {
  name: string;
  state: string;
  image: string;
  /** The service FleetCommand made it for, and from which definition; empty for one made by hand. */
  service: string;
  definition: string;
}

export interface Facts {
  host: string;
  sector: string;
  os: string;
  free_memory_mb: number;
  /** Null: it could not be read. */
  free_disk_mb: number | null;
  docker: {
    installed: boolean;
    running: boolean;
    /** What Docker runs: linux or windows containers. */
    os?: string;
    memory_mb?: number;
  };
  containers: ContainerSeen[];
  programs: Record<string, boolean>;
  /** Port -> something answers or listens on it. */
  ports: Record<string, boolean>;
  secrets: Record<string, boolean>;
  paths?: Record<string, boolean>;
  env?: Record<string, boolean>;
  /** Its address in the owner's private network, for a container on another machine. */
  address?: string;
}

export type Run = (
  argv: string[],
  timeoutMs: number,
) => Promise<{ code: number; out: string; err: string }>;

/** What is asked of a machine for these services. */
export function factsRequest(defs: ServiceDef[]): FactsRequest {
  const cs = defs.flatMap(boxesOf);
  const needs = defs.flatMap((d) => d.requires ?? []);
  const of = (k: "program" | "path" | "env" | "secret") =>
    needs.flatMap((r) => r[k] ?? []);
  const once = <T>(x: T[]) => [...new Set(x)];
  return {
    containers: once(cs.map((c) => c.name)),
    programs: once([
      ...defs.flatMap((d) => (d.start?.[0] ? [d.start[0]] : [])),
      ...of("program"),
    ]),
    ports: once(
      cs.flatMap((c) => (c.ports ?? []).flatMap((p) => portOf(p) ?? [])),
    ),
    secrets: once([
      ...cs.flatMap((c) => Object.values(c.secrets ?? {})),
      ...of("secret"),
    ]),
    paths: once(of("path")),
    env: once(of("env")),
  };
}

/** Which definition a container was made from: a changed definition needs a new container. */
export function definitionId(c: ContainerDef): string {
  return createHash("sha256")
    .update(JSON.stringify(c))
    .digest("hex")
    .slice(0, 12);
}

/** Where Docker is when a program started from the desktop has a short PATH (macOS). */
const DOCKER_PLACES = [
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/Applications/Docker.app/Contents/Resources/bin",
];
export function pathWithDocker(env = process.env): string {
  const had = env.PATH ?? env.Path ?? "";
  return process.platform === "darwin"
    ? [had, ...DOCKER_PLACES].filter(Boolean).join(delimiter)
    : had;
}

const hasProgram = (name: string) => programHere(name) !== undefined;

/** This machine's address for the owner's other machines: the one of its private network (Tailscale's range) first. */
export function addressOf(all = networkInterfaces()): string | undefined {
  const own = Object.entries(all).flatMap(([name, at]) =>
    // Docker's and virtual machines' own networks lead nowhere from another machine.
    /docker|^br-|veth|vEthernet|vmnet|bridge/i.test(name)
      ? []
      : (at ?? [])
          .filter((a) => a.family === "IPv4" && !a.internal)
          .map((a) => a.address),
  );
  return (
    own.find((a) => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a)) ??
    own.find((a) => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(a))
  );
}

/** Whether something has this port: it answers, or it cannot be taken. */
async function portBusy(port: number): Promise<boolean> {
  const answers = await new Promise<boolean>((res) => {
    const s = connect({ port, host: "127.0.0.1" });
    const end = (v: boolean) => {
      s.destroy();
      res(v);
    };
    s.setTimeout(800, () => end(false));
    s.once("connect", () => end(true));
    s.once("error", () => end(false));
  });
  if (answers) return true;
  return new Promise<boolean>((res) => {
    const s = createServer();
    // A port below 1024 may need more rights than this program has; Docker has them.
    s.once("error", (e: { code?: string }) => res(e.code === "EADDRINUSE"));
    s.listen(port, "0.0.0.0", () => s.close(() => res(false)));
  });
}

const CONTAINER_FORMAT =
  '{{.Names}}\t{{.State}}\t{{.Image}}\t{{.Label "fleet.service"}}\t{{.Label "fleet.definition"}}';

/** What this machine sees of itself. */
export async function readFacts(
  q: FactsRequest,
  fleetHome: string,
  run: Run,
): Promise<Facts> {
  const installed = hasProgram("docker");
  const info = installed
    ? await run(
        ["docker", "info", "--format", "{{.OSType}} {{.MemTotal}}"],
        15_000,
      )
    : { code: 127, out: "", err: "" };
  const [os = "", mem = ""] = info.out.trim().split(/\s+/);
  const running = info.code === 0 && os !== "";
  const containers: ContainerSeen[] = [];
  if (running && q.containers.length) {
    const ps = await run(
      ["docker", "ps", "-a", "--no-trunc", "--format", CONTAINER_FORMAT],
      15_000,
    );
    for (const line of ps.out.split(/\r?\n/)) {
      const [name = "", state = "", image = "", service = "", definition = ""] =
        line.split("\t");
      if (q.containers.includes(name))
        containers.push({ name, state, image, service, definition });
    }
  }
  const disk = readDiskSpace(homedir());
  const address = addressOf();
  const ports = await Promise.all(
    q.ports.map(async (p) => [String(p), await portBusy(p)] as const),
  );
  const secrets = await Promise.all(
    q.secrets.map(
      async (n) =>
        [
          n,
          await readSecret(n, { fleetHome }).then(
            () => true,
            () => false,
          ),
        ] as const,
    ),
  );
  return {
    host: hostname(),
    sector: thisSector({ fleetHome }),
    os: osLabel(process.platform),
    free_memory_mb: Math.round(freeGbNow() * 1024),
    free_disk_mb: disk === null ? null : Math.round(disk.freeBytes / 1024 ** 2),
    docker: {
      installed,
      running,
      ...(running
        ? { os, memory_mb: Math.round(Number(mem) / 1024 ** 2) }
        : {}),
    },
    containers,
    programs: Object.fromEntries(q.programs.map((p) => [p, hasProgram(p)])),
    ports: Object.fromEntries(ports),
    secrets: Object.fromEntries(secrets),
    paths: Object.fromEntries(
      (q.paths ?? []).map((p) => [p, existsSync(expandHome(p))]),
    ),
    env: Object.fromEntries((q.env ?? []).map((e) => [e, !!process.env[e]])),
    ...(address ? { address } : {}),
  };
}

const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
/** What a container needs when the list does not say. */
const NEEDS = { memory_mb: 256, disk_mb: 2048 };

/** Why `machine` cannot run `def`, or undefined when it can. `facts`: what it said, or why it said nothing. */
export function whyNot(
  def: ServiceDef,
  machine: string,
  facts: Facts | { away: string },
  /** Its secrets are put there before its containers are made. */
  secretsCome = false,
): string | undefined {
  if (def.may_run_on?.includes(EVERY) || def.host === EVERY)
    return "it runs on every machine";
  if (def.host_setting !== undefined)
    return `it is set with: fleetctl plan home ${machine}`;
  const may = def.may_run_on ?? (def.locked && def.host ? [def.host] : []);
  if (
    may.length > 0 &&
    !may.some((m) => m.toLowerCase() === machine.toLowerCase())
  )
    return def.locked ?? `the list lets it run on ${may.join(", ")} only`;
  if (def.fixed !== undefined) return def.fixed;
  const boxes = boxesOf(def);
  const program = boxes.length ? undefined : def.start?.[0];
  if (!boxes.length && program === undefined)
    return "the list does not say how to set it up on another machine; give it a container or a start command (fleetctl services add)";
  if ("away" in facts) return facts.away;
  if (program !== undefined) {
    const lacking = (def.requires ?? []).filter(
      (r) =>
        (r.program && !facts.programs[r.program]) ||
        (r.path && !facts.paths?.[r.path]) ||
        (r.env && !facts.env?.[r.env]) ||
        (r.secret && !facts.secrets[r.secret]),
    );
    if (lacking.length)
      return `${lacking.map((r) => r.program ?? r.path ?? r.env ?? r.secret).join(", ")} ${lacking.length === 1 ? "is" : "are"} not there; ${[...new Set(lacking.map((r) => r.todo))].join("; ")}`;
    if (!facts.programs[program])
      return program === "/bin/sh"
        ? "it is started by a shell script and there is no shell for it there; install Git for Windows there, which brings one"
        : `the program ${program} is not there; install it there`;
  } else {
    if (!facts.docker.installed)
      return "Docker is not installed there; install Docker Desktop there";
    if (!facts.docker.running)
      return "Docker is installed there but not running; start Docker Desktop there";
    if (facts.docker.os !== "linux")
      return "Docker runs Windows containers there; switch it to Linux containers";
    const there = (c: ContainerDef) =>
      facts.containers.find((x) => x.name === c.name);
    for (const c of boxes) {
      const seen = there(c);
      if (seen && !ours(def, seen, c))
        return `a container called ${c.name} that FleetCommand did not make is there; rename it, or give this one another name`;
    }
    const lacking = [
      ...new Set(boxes.flatMap((c) => Object.values(c.secrets ?? {}))),
    ].filter((n) => !facts.secrets[n]);
    if (lacking.length && !secretsCome)
      return `the secret ${lacking.join(", ")} is not there yet; run there: fleetctl secret pull ${lacking[0]}`;
    const taken = boxes
      .filter((c) => there(c)?.state !== "running")
      .flatMap((c) => (c.ports ?? []).flatMap((p) => portOf(p) ?? []))
      .filter((p) => facts.ports[p]);
    if (taken.length)
      return `port ${[...new Set(taken)].join(", ")} is used by something else there; stop that program there, then look again`;
  }
  const needs = { ...NEEDS, ...def.needs };
  const most = facts.docker.memory_mb;
  if (boxes.length && most !== undefined && needs.memory_mb > most)
    return `too little memory: it needs ${gb(needs.memory_mb)} and Docker has ${gb(most)} there`;
  if (facts.free_memory_mb < needs.memory_mb)
    return `too little memory: it needs ${gb(needs.memory_mb)} and ${gb(facts.free_memory_mb)} is free there`;
  if (facts.free_disk_mb !== null && facts.free_disk_mb < needs.disk_mb)
    return `too little disk space: it needs ${gb(needs.disk_mb)} and ${gb(facts.free_disk_mb)} is free there`;
  return undefined;
}

/** Whether a container of this name may be used for `def`: made for it, or its stopped old one from the same image. */
export function ours(
  def: ServiceDef,
  seen: ContainerSeen,
  c = def.container,
): boolean {
  if (seen.service !== "") return seen.service === def.name;
  return seen.state !== "running" && sameImage(seen.image, c?.image ?? "");
}

/** One without a name is known by its number, which stands in the name FleetCommand gives it (services-read.ts). */
function sameImage(seen: string, image: string): boolean {
  const plain = (x: string) => x.replace(/:latest$/, "");
  const id = seen.replace(/^sha256:/, "");
  return (
    plain(seen) === plain(image) ||
    (/^[0-9a-f]{12,64}$/.test(id) && image.endsWith(`:${id.slice(0, 12)}`))
  );
}
