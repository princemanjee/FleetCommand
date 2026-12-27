// Everything on the Mac comes back by itself after a reboot (task P10.SS1.SH1.T116).
//
// The Mac's services are listed in `<fleet home>/mac-services.json` (the example: examples/mac-services.json).
// Each one has a probe (does it answer?) and, when FleetCommand keeps it running, a start command run by
// its own launch agent, `local.fleetcommand.svc.<name>`: `fleetctl services ensure <name>` at login and every
// minute, which starts it only when its probe fails. Docker Desktop's agent also restarts Docker when its
// engine has not answered for `restartAfterMs` while the app runs (a VM that died leaves the app up and an
// error dialog open; nothing else brings it back).
//
//   fleetctl services check [--json] [--post]   every service and whether it answers; exit 1 if any does not
//   fleetctl services ensure <name>             start one that does not answer (what the launch agents run)
//   fleetctl services install [--dry-run]       write and load the launch agents
//
// The watcher runs the check after a login (its first five minutes) and then every five minutes, and posts to
// the owner's team chat each service that is down after the login, newly down twice running, or back.
// Standard library only; every program is run with an argument list, never a shell line.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix } from "node:path";
import { readFleetSettings } from "./fleet-home.ts";
import type { ActiveRecord, Voting } from "./services-backup.ts";
import { refuseRealWrite } from "./test-guard.ts";

export interface ServiceProbe {
  /** An HTTP(S) address that must answer with one of `codes` (default: any status below 500). */
  http?: string;
  codes?: number[];
  /** Ask `http` at this address instead of the name's own (`curl --resolve <host>:<port>:<resolve>`). */
  resolve?: string;
  /** A Docker container that must be running and not unhealthy; with `oneshot`, one that ran and exited 0. */
  docker?: string;
  oneshot?: boolean;
  /** Docker Desktop's engine answers (`docker info`). */
  engine?: boolean;
  /** A machine herdr-core must hold connected (`hc machine ls`). */
  machine?: string;
  /** A launch agent that must be loaded with a running process. */
  launchd?: string;
  /** The plan home: answers when the fleet setting `plan_home_sector` names a Sector. */
  planHome?: boolean;
  /** A file holding a process id (plain, or JSON with "pid"; `~/` and `<fleet home>/` allowed) whose process runs. */
  pidfile?: string;
}

/** Where a container's data is: a named volume, or a folder of the machine. */
export interface ContainerVolume {
  /** A volume's name, or a folder's path on the machine (`/...`, `~/...` or `C:\...`). */
  name: string;
  /** Where the container sees it. */
  path: string;
  /** `keep` (the default): the data must come along when the service moves. `fresh`: it may start empty there. */
  data?: "keep" | "fresh";
  read_only?: boolean;
  /** It is one file of the machine, not a folder. */
  file?: boolean;
  /**
   * `fleet`: a path that exists only where the definition was read; another machine keeps its copy in the fleet home.
   * `repo`: `name` is a spacedock, and each machine uses its own copy's git folder.
   */
  place?: "fleet" | "repo";
}

/** What another container of the group must be before this one starts. */
export interface StartsAfter {
  name: string;
  until: "started" | "healthy" | "done";
}

export interface ContainerHealth {
  test: string[];
  interval_ms?: number;
  timeout_ms?: number;
  start_ms?: number;
  retries?: number;
}

/** How one container is made, on any machine (task P27.SS1.SH2.T1). */
export interface ContainerDef {
  name: string;
  image: string;
  /** `<machine port>:<container port>`, or `<address>:<machine port>:<container port>`. */
  ports?: string[];
  volumes?: ContainerVolume[];
  env?: Record<string, string>;
  /** Setting -> the name `fleetctl secret` keeps its value under. The value itself is never in the list. */
  secrets?: Record<string, string>;
  /** Arguments after the image. */
  args?: string[];
  extra_hosts?: string[];
  /** Docker's restart rule while it is the running one. Default `unless-stopped`. */
  restart?: string;
  /** What follows is read from a running container (src/services-read.ts); it is there only where it differs. */
  entrypoint?: string[];
  user?: string;
  workdir?: string;
  hostname?: string;
  cpus?: number;
  /** How long it has to end by itself when it is stopped. */
  stop_s?: number;
  /** `linux/arm64`: the image is for this processor only. */
  platform?: string;
  memory_mb?: number;
  shm_mb?: number;
  cap_add?: string[];
  cap_drop?: string[];
  init?: boolean;
  networks?: { name: string; aliases?: string[] }[];
  health?: ContainerHealth;
  after?: StartsAfter[];
  /** It does one thing and ends; it has worked when it ended with 0. */
  once?: boolean;
}

/** Where a service's definition is read: the containers of compose projects, or containers by name. */
export interface ReadFrom {
  compose?: string[];
  containers?: string[];
  /** Path in the container -> the spacedock whose git folder is mounted there. */
  repo?: Record<string, string>;
}

/** What a program needs on a machine, and what to do when it is not there. */
export interface Requirement {
  program?: string;
  path?: string;
  /** A setting of the machine's own environment. */
  env?: string;
  secret?: string;
  todo: string;
}

/** Which change of a service is the newer one: the higher `rev`; the time, then the name, break a tie. */
export interface Changed {
  rev: number;
  at_ms: number;
  by: string;
}

export interface ServiceDef {
  name: string;
  /** One line: what it is. */
  what: string;
  probe: ServiceProbe;
  /** What keeps it running, for the check's list: a launch agent's label, "docker restart unless-stopped", ... */
  keeper?: string;
  /** The program and arguments that start it; a service with `start` gets the launch agent `local.fleetcommand.svc.<name>`. */
  start?: string[];
  /** Docker Desktop only: restart the app when its engine has not answered this long while it runs. */
  restartAfterMs?: number;
  /**
   * The machine that runs it, or `every` for a per-machine service. Default `macos` (a legacy mac-services.json). The
   * file calls it `primary` (task P27.SS1.SH2.T1); an older file's `host` is read as the primary.
   */
  host?: string;
  /** Only null, once read: it is set up on no machine yet. */
  primary?: string | null;
  /** The machine that stands ready to take over. */
  backup?: string | null;
  /** Which machine is currently in charge (only for services with a backup). */
  active?: ActiveRecord;
  /** Who votes on that and where it runs; without it the backup only stands ready (task P27.SS1.SH2.T2). */
  voting?: Voting;
  /** How its container is made on a machine. */
  container?: ContainerDef;
  /** The same for a group: they move together, and start in this order. */
  containers?: ContainerDef[];
  /** The definition is read from what runs, so nobody types it. */
  read_from?: ReadFrom;
  /** The machine `containers` was read on: the paths of `place: "fleet"` are that machine's. */
  read_on?: string;
  /** It is a part of this other service and moves with it. */
  with?: string;
  /** Services its containers reach at `host.docker.internal`, wherever those run. */
  uses?: string[];
  /** Its containers are machines of the fleet, signed in to as this user at the port that leads to their port 22. */
  fleet_user?: string;
  /** What a person still has to do after a move. */
  after_move?: string;
  /** A program's own launch agent on the Mac, when FleetCommand did not make it. */
  agent?: string;
  requires?: Requirement[];
  /** What a machine must have free for it. */
  needs?: { memory_mb?: number; disk_mb?: number };
  /** Why it cannot be set up on another machine, when no lock and no check says it. */
  fixed?: string;
  changed?: Changed;
  /** The fleet setting that names the host (`plan_home_sector`), so the host has no second copy here. */
  host_setting?: string;
  /** The Sectors it may run on (`every` for a per-machine service). Default: just its host. */
  may_run_on?: string[];
  /** The rule that ties it to its may_run_on Sectors: it cannot be moved off them. */
  locked?: string;
  /** Not built yet: the list shows it, no probe runs and nothing is posted (a one-line reason). */
  planned?: string;
}

/** What a machine calls itself, so a list from another machine can be matched to it. */
export interface MachineNames {
  host: string;
  sector: string;
}

export interface ServicesFile {
  /** The spacedock whose team chat the watcher posts in (default FleetCommand). */
  chat?: string;
  /** The fleet's name of a machine -> what that machine calls itself. */
  machines?: Record<string, MachineNames>;
  services: ServiceDef[];
}

export interface RunResult {
  code: number;
  stdout: string;
}
export type Runner = (argv: string[], timeoutMs: number) => RunResult;

export const AGENT_PREFIX = "local.fleetcommand.svc.";
/** Ensure does not start a service again sooner than this after the last try. */
export const START_EVERY_MS = 2 * 60_000;
/** Docker Desktop took over four minutes to start on 17 Dec (it applied an update), so it is given eight. */
export const DOCKER_RESTART_AFTER_MS = 8 * 60_000;

export const realRun: Runner = (argv, timeoutMs) => {
  const [cmd, ...args] = argv;
  if (cmd === undefined) return { code: 127, stdout: "" };
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? "" };
};

const home = () => process.env.HOME || homedir();
/** `~/` at the start of a path or argument is the home folder. */
export function expandHome(s: string, h = home()): string {
  return s === "~" ? h : s.startsWith("~/") ? posix.join(h, s.slice(2)) : s;
}

/** The fleet-wide list (task P27.SS1.SH1.T1). */
export function servicesPath(fleetHome: string): string {
  return join(fleetHome, "services.json");
}
/** The Mac-only list it replaces; read as the Mac's list until `fleetctl services migrate` writes services.json. */
export function legacyServicesPath(fleetHome: string): string {
  return join(fleetHome, "mac-services.json");
}

/** Whether this fleet home has the fleet-wide list, not only the old Mac one. */
export function hasServicesFile(fleetHome: string): boolean {
  return existsSync(servicesPath(fleetHome));
}

/** The Sector the legacy list belongs to (ADR 0003's default name for the Mac). */
export const MAC_SECTOR = "macos";
/** A per-machine service (the watcher) has this for its host and its may_run_on. */
export const EVERY = "every";

/**
 * The lock the lists before 26 Dec 2026 had on every container. The owner asked to choose, so it is read as the default
 * choice (the Mac) and no longer as a lock. Agents still use Docker on the Mac only: that rule is the rule pack's.
 */
export const RULE_DOCKER =
  "rule pack section 7: Docker and containers run on the Mac only";
export const RULE_LOCAL_MODELS =
  "local models run on the Mac only (rule pack section 7); for another machine the owner changes that rule first";
export const RULE_LIVE_STORE =
  "the live store runs on the Mac in Docker (ADR 0012, D6); it can have a backup: fleetctl livestore backup <machine>, on the Mac";
const OLD_RULE_LIVE_STORE =
  "the live store runs on the Mac in Docker (ADR 0012, D6); another machine for it comes with P27.SS1.SH2.T2, and until then there is nothing to set up";
/** What older lists have for these two: they named the rule and not what to do about it. */
const OLD_LOCKS: Record<string, string> = {
  "rule pack section 7: local models run on the Mac first": RULE_LOCAL_MODELS,
  "ADR 0012 (D6): the live store runs on the Mac in Docker; its backup comes with P27.SS1.SH2.T2":
    RULE_LIVE_STORE,
  [OLD_RULE_LIVE_STORE]: RULE_LIVE_STORE,
};

/** The live store's row (container fleet-live-store, epic P26). */
export const LIVE_STORE_ROW: ServiceDef = {
  name: "live-store",
  what: "the live store FleetView reads (epic P26)",
  probe: { docker: "fleet-live-store" },
  keeper:
    "docker restart unless-stopped; the Mac's watcher (fleetctl livestore up)",
  host: MAC_SECTOR,
  may_run_on: [MAC_SECTOR],
  locked: RULE_LIVE_STORE,
};

const CONTAINER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The containers of a service, in the order they start; none for a program. */
export const boxesOf = (s: ServiceDef): ContainerDef[] =>
  s.container ? [s.container] : (s.containers ?? []);

/** Why a container's definition cannot be used, or undefined when it can. */
export function containerProblem(s: ServiceDef): string | undefined {
  if (s.containers !== undefined && !Array.isArray(s.containers))
    return `${s.name}: its containers must be a list`;
  for (const c of boxesOf(s)) {
    const why = boxProblem(s, c);
    if (why !== undefined) return why;
  }
  return undefined;
}

function boxProblem(s: ServiceDef, c: ContainerDef): string | undefined {
  const bad = (what: string) => `${s.name}: its container ${what}`;
  if (typeof c.name !== "string" || !CONTAINER_NAME_RE.test(c.name))
    return bad("needs a name (letters, digits, _ . -)");
  if (typeof c.image !== "string" || !/^[^\s-]\S*$/.test(c.image))
    return bad("needs an image");
  for (const p of c.ports ?? [])
    if (portOf(p) === undefined)
      return bad(`has the port "${p}"; write <machine port>:<container port>`);
  for (const v of c.volumes ?? []) {
    if (!v?.name || !v.path?.startsWith("/") || /[,\n]/.test(v.name + v.path))
      return bad("has a volume without a name and a path in the container");
    if (v.data !== undefined && v.data !== "keep" && v.data !== "fresh")
      return bad(`has a volume whose data is "${v.data}"; it is keep or fresh`);
  }
  for (const k of [
    ...Object.keys(c.env ?? {}),
    ...Object.keys(c.secrets ?? {}),
  ])
    if (!ENV_NAME_RE.test(k)) return bad(`has the setting name "${k}"`);
  return undefined;
}

/** The machine's port in a container's `ports` line, or undefined when it is not one. */
export function portOf(line: string): number | undefined {
  const m =
    /^(?:(?:[0-9.]+|\[[0-9a-fA-F:]+\]):)?(\d+):\d+(?:\/(?:tcp|udp))?$/.exec(
      line,
    );
  const n = Number(m?.[1]);
  return n > 0 && n < 65536 ? n : undefined;
}

/** One service of a list file, an older list's too, as the program uses it. */
export function readRow(raw: ServiceDef): ServiceDef {
  if (raw.name === LIVE_STORE_ROW.name && raw.planned !== undefined)
    return { ...LIVE_STORE_ROW };
  const s: ServiceDef = { ...raw, probe: { ...raw.probe } };
  if (s.primary !== undefined) {
    delete s.host;
    if (s.primary !== null) {
      s.host = s.primary;
      delete s.primary;
    }
  }
  if (s.backup === null) delete s.backup;
  if (s.locked === RULE_DOCKER) {
    delete s.locked;
    delete s.may_run_on;
  } else if (s.locked) s.locked = OLD_LOCKS[s.locked] ?? s.locked;
  return s;
}

/** Why this service's host, may_run_on and lock do not fit, or undefined when they do. */
export function hostProblem(s: ServiceDef): string | undefined {
  if (s.backup && s.backup === s.host)
    return `${s.name}: its primary and its backup are both ${s.backup}`;
  if (s.host_setting !== undefined && s.host !== undefined)
    return `${s.name}: names its host twice (host and host_setting); the setting is the one copy`;
  const host =
    s.host_setting !== undefined ? undefined : (s.host ?? MAC_SECTOR);
  const may = s.may_run_on ?? (host === undefined ? undefined : [host]);
  if (s.locked !== undefined) {
    if (s.locked.trim() === "")
      return `${s.name}: locked must name the rule that ties it`;
    if (host === undefined)
      return `${s.name}: locked by "${s.locked}" but its host comes from the setting ${s.host_setting}, so it cannot be locked`;
    if (!may?.includes(host))
      return `${s.name}: locked by "${s.locked}" to ${(may ?? []).join(", ") || "no Sector"}, but its host is ${host}, which is outside may_run_on`;
  }
  return undefined;
}

/** The list: services.json, else the legacy mac-services.json (every service then hosted on the Mac). */
export function readServices(fleetHome: string): ServicesFile | undefined {
  for (const f of [servicesPath(fleetHome), legacyServicesPath(fleetHome)]) {
    if (!existsSync(f)) continue;
    return parseServices(readFileSync(f, "utf8"), f, fleetHome);
  }
  return undefined;
}

/** A list's text as the program uses it; throws, naming `from`, when a service in it cannot be used. */
export function parseServices(
  text: string,
  from: string,
  fleetHome: string,
): ServicesFile {
  const v = JSON.parse(text) as Partial<ServicesFile>;
  if (!Array.isArray(v?.services))
    throw new Error(`${from}: "services" must be a list`);
  for (const s of v.services)
    if (
      !s ||
      typeof s.name !== "string" ||
      !/^[a-z0-9][a-z0-9-]*$/.test(s.name) ||
      !s.probe
    )
      throw new Error(
        `${from}: every service needs a name (lower case, digits, -) and a probe`,
      );
  const services = v.services.map(readRow);
  for (const s of services) {
    const why = hostProblem(s) ?? containerProblem(s);
    if (why !== undefined) throw new Error(`${from}: ${why}`);
    (s.probe as { [FLEET_HOME]?: string })[FLEET_HOME] = fleetHome;
  }
  return {
    chat: v.chat,
    ...(v.machines ? { machines: v.machines } : {}),
    services,
  };
}

/** The plan home sector in the fleet settings of `fleetHome`, or undefined. */
export function planHomeOf(fleetHome: string): string | undefined {
  try {
    return readFleetSettings(fleetHome)?.plan_home_sector;
  } catch {
    return undefined;
  }
}

export interface Answer {
  name: string;
  ok: boolean;
  /** What the probe saw, in a few words. */
  saw: string;
}

/** Ask one service whether it answers. */
export function probe(def: ServiceDef, run: Runner = realRun): Answer {
  const p = def.probe;
  const a = (ok: boolean, saw: string): Answer => ({ name: def.name, ok, saw });
  if (def.planned !== undefined) return a(true, `planned: ${def.planned}`);
  if (p.http !== undefined) {
    const argv = [
      "curl",
      "-sk",
      "-m",
      "5",
      "-o",
      "/dev/null",
      "-w",
      "%{http_code}",
    ];
    if (p.resolve !== undefined) {
      const u = new URL(p.http);
      const port = u.port || (u.protocol === "https:" ? "443" : "80");
      argv.push("--resolve", `${u.hostname}:${port}:${p.resolve}`);
    }
    argv.push(p.http);
    const r = run(argv, 8000);
    const code = Number.parseInt(r.stdout.trim(), 10) || 0;
    if (code === 0) return a(false, "no answer");
    const ok = p.codes ? p.codes.includes(code) : code < 500;
    return a(ok, `HTTP ${code}`);
  }
  if (p.docker !== undefined) {
    const r = run(
      [
        "docker",
        "inspect",
        "-f",
        "{{.State.Status}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
        p.docker,
      ],
      10_000,
    );
    if (r.code !== 0)
      return a(false, "no such container, or Docker does not answer");
    const [status = "", exit = "", health = ""] = r.stdout.trim().split(/\s+/);
    if (p.oneshot)
      return a(
        status === "exited" && exit === "0",
        status === "exited" ? `exited ${exit} (runs once)` : status,
      );
    if (status !== "running")
      return a(false, status === "exited" ? `exited ${exit}` : status);
    return a(health !== "unhealthy", health ? `running, ${health}` : "running");
  }
  if (p.engine) {
    const r = run(["docker", "info", "--format", "{{.ServerVersion}}"], 15_000);
    return r.code === 0 && r.stdout.trim() !== ""
      ? a(true, `engine ${r.stdout.trim()}`)
      : a(false, "the engine does not answer");
  }
  if (p.machine !== undefined) {
    const r = run(["hc", "machine", "ls"], 10_000);
    try {
      const ms =
        (
          JSON.parse(r.stdout) as {
            machines?: { name: string; state: string }[];
          }
        ).machines ?? [];
      const m = ms.find((x) => x.name === p.machine);
      if (!m) return a(false, "not one of herdr-core's machines");
      return a(m.state === "connected", `herdr-core: ${m.state}`);
    } catch {
      return a(false, "hc machine ls gave no answer");
    }
  }
  if (p.launchd !== undefined) {
    const r = run(["launchctl", "list", p.launchd], 5000);
    if (r.code !== 0) return a(false, "launch agent not loaded");
    const pid = /"PID"\s*=\s*(\d+)/.exec(r.stdout)?.[1];
    return pid
      ? a(true, `running, pid ${pid}`)
      : a(false, "loaded, not running");
  }
  if (p.planHome) {
    const sector = planHomeOf(fleetHomeFor(p));
    return sector === undefined
      ? a(false, "no plan home set (fleetctl plan home <sector>)")
      : a(true, `plan home: ${sector}`);
  }
  if (p.pidfile !== undefined) {
    let pid = 0;
    try {
      const t = readFileSync(
        expandHome(p.pidfile.replace(/^<fleet home>\//, `${fleetHomeFor(p)}/`)),
        "utf8",
      ).trim();
      pid = t.startsWith("{")
        ? Number((JSON.parse(t) as { pid?: unknown }).pid)
        : Number.parseInt(t, 10);
    } catch {
      return a(false, "no pid file");
    }
    if (!(pid > 0)) return a(false, "no pid in its file");
    // Windows has no `kill`: every machine has the list now, so the PC looks at its own watcher here too.
    return run(["kill", "-0", String(pid)], 5000).code === 0 ||
      (process.platform === "win32" && pidRuns(pid))
      ? a(true, `running, pid ${pid}`)
      : a(false, `pid ${pid} is not running`);
  }
  return a(false, "no probe given");
}
function pidRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}
/** The fleet home a pid file under `<fleet home>/` is read from (set by readServices). */
const FLEET_HOME = Symbol("fleetHome");
function fleetHomeFor(p: ServiceProbe): string {
  return (p as { [FLEET_HOME]?: string })[FLEET_HOME] ?? "";
}

export function checkAll(file: ServicesFile, run: Runner = realRun): Answer[] {
  return file.services.map((s) => probe(s, run));
}

export function formatCheck(file: ServicesFile, answers: Answer[]): string[] {
  const w = Math.max(8, ...file.services.map((s) => s.name.length));
  const lines = file.services.map((s, i) => {
    const a = answers[i] as Answer;
    return `${a.ok ? "up  " : "DOWN"}  ${s.name.padEnd(w)}  ${a.saw}${s.keeper ? `  [${s.keeper}]` : ""}`;
  });
  const down = answers.filter((a) => !a.ok).length;
  lines.push(
    down === 0
      ? `all ${answers.length} services answer`
      : `${down} of ${answers.length} services do not answer`,
  );
  return lines;
}

// ------------------------------------------------------------ ensure: what each launch agent runs

interface EnsureState {
  /** Per service: when it was last started by ensure, and since when its probe has failed. */
  [name: string]: { startedAt?: number; downSince?: number };
}
export function statePath(fleetHome: string): string {
  return join(fleetHome, "services", "state.json");
}
function readState(f: string): EnsureState {
  try {
    return JSON.parse(readFileSync(f, "utf8")) as EnsureState;
  } catch {
    return {};
  }
}
function writeState(f: string, s: EnsureState): void {
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, f);
}

export interface EnsureDeps {
  run?: Runner;
  now?: () => number;
  sleep?: (ms: number) => void;
  /** Starts a program and does not wait for it (the default runs it with a two-minute limit). */
  start?: (argv: string[]) => number;
}

const sleepSync = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Start one service whose probe fails. Returns one line saying what it did. Docker Desktop (probe `engine`):
 * opened when its app is not running; quit and opened again when the app runs and its engine has not answered
 * for `restartAfterMs`.
 */
export function ensureService(
  def: ServiceDef,
  fleetHome: string,
  d: EnsureDeps = {},
): string {
  const run = d.run ?? realRun;
  const now = (d.now ?? Date.now)();
  const sf = statePath(fleetHome);
  const state = readState(sf);
  const st = state[def.name] ?? {};
  state[def.name] = st;
  const a = probe(def, run);
  if (a.ok) {
    const was = st.downSince !== undefined;
    delete st.downSince;
    writeState(sf, state);
    return `${def.name}: answers (${a.saw})${was ? ", back" : ""}`;
  }
  st.downSince ??= now;
  const startIt =
    d.start ??
    ((argv: string[]) =>
      run(
        argv.map((x) => expandHome(x)),
        120_000,
      ).code);
  if (def.probe.engine) {
    const appRuns = run(["pgrep", "-x", "com.docker.backend"], 5000).code === 0;
    if (!appRuns) {
      st.startedAt = now;
      st.downSince = now;
      writeState(sf, state);
      const code = startIt(def.start ?? ["open", "-g", "-a", "Docker"]);
      return `${def.name}: Docker Desktop was not running; opened it (exit ${code})`;
    }
    const limit = def.restartAfterMs ?? DOCKER_RESTART_AFTER_MS;
    const since = Math.max(st.downSince, st.startedAt ?? 0);
    if (now - since < limit) {
      writeState(sf, state);
      return `${def.name}: engine not answering for ${Math.round((now - since) / 1000)} s; Docker Desktop runs, waiting up to ${Math.round(limit / 60_000)} min before restarting it`;
    }
    st.startedAt = now;
    writeState(sf, state);
    run(["osascript", "-e", 'quit app "Docker"'], 30_000);
    for (
      let i = 0;
      i < 60 && run(["pgrep", "-x", "com.docker.backend"], 5000).code === 0;
      i++
    )
      (d.sleep ?? sleepSync)(1000);
    const code = startIt(def.start ?? ["open", "-g", "-a", "Docker"]);
    return `${def.name}: engine silent ${Math.round((now - since) / 60_000)} min with Docker Desktop running; quit and opened it again (exit ${code})`;
  }
  if (def.start === undefined) {
    writeState(sf, state);
    return `${def.name}: does not answer (${a.saw}); nothing here starts it`;
  }
  if (st.startedAt !== undefined && now - st.startedAt < START_EVERY_MS) {
    writeState(sf, state);
    return `${def.name}: does not answer (${a.saw}); started ${Math.round((now - st.startedAt) / 1000)} s ago, waiting`;
  }
  st.startedAt = now;
  writeState(sf, state);
  const code = startIt(def.start);
  return `${def.name}: did not answer (${a.saw}); started it (exit ${code})`;
}

// ------------------------------------------------------------ install: one launch agent per started service

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function agentLabel(name: string): string {
  return `${AGENT_PREFIX}${name}`;
}

/**
 * The launch agent that runs `fleetctl services ensure <name>` at login and every minute.
 * Launchd paths are macOS paths, so they are joined with posix.join on every system.
 */
export function agentPlist(name: string, fleetctl: string, h = home()): string {
  const logs = posix.join(h, "Library", "Logs", "FleetCommand");
  const path = [
    posix.join(h, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(agentLabel(name))}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(fleetctl)}</string>
    <string>services</string>
    <string>ensure</string>
    <string>${xml(name)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(path)}</string>
    <key>HOME</key><string>${xml(h)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(posix.join(logs, `svc-${name}.log`))}</string>
  <key>StandardErrorPath</key><string>${xml(posix.join(logs, `svc-${name}.log`))}</string>
</dict>
</plist>
`;
}

export interface InstallDeps {
  run?: Runner;
  home?: string;
  fleetctl?: string;
  uid?: number;
  dryRun?: boolean;
  out: (line: string) => void;
}

export function installAgents(file: ServicesFile, d: InstallDeps): number {
  const run = d.run ?? realRun;
  const h = d.home ?? home();
  const fleetctl = d.fleetctl ?? posix.join(h, ".local", "bin", "fleetctl");
  const uid = d.uid ?? process.getuid?.() ?? 501;
  const dir = posix.join(h, "Library", "LaunchAgents");
  let bad = 0;
  for (const s of file.services) {
    if (s.start === undefined && !s.probe.engine) continue;
    // The program came with a launch agent of its own; two would start it twice.
    if (s.agent !== undefined) continue;
    const label = agentLabel(s.name);
    const f = posix.join(dir, `${label}.plist`);
    if (d.dryRun) {
      d.out(`would write ${f} and load it`);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    mkdirSync(posix.join(h, "Library", "Logs", "FleetCommand"), {
      recursive: true,
    });
    refuseRealWrite(f, "the real fleet home");
    writeFileSync(f, agentPlist(s.name, fleetctl, h));
    run(["launchctl", "bootout", `gui/${uid}/${label}`], 10_000);
    const r = run(["launchctl", "bootstrap", `gui/${uid}`, f], 10_000);
    if (r.code !== 0) bad++;
    d.out(
      r.code === 0
        ? `loaded ${label}`
        : `PROBLEM: launchctl bootstrap ${label} exited ${r.code}`,
    );
  }
  return bad === 0 ? 0 : 1;
}

// ------------------------------------------------------------ the watcher: after a login, then every five minutes

export const SERVICES_FIRST_MS = 5 * 60_000;
export const SERVICES_EVERY_MS = 5 * 60_000;

export interface WatchMemory {
  /** Services down at the last check (name -> how many checks running). */
  down: Record<string, number>;
  /** Whether the check after the login was done. */
  first: boolean;
}

/**
 * What the watcher posts after one check: after the login every service that does not answer; later a service
 * down at two checks running (one bad answer is not posted), and a posted one that answers again.
 */
export function watchLines(
  mem: WatchMemory,
  answers: Answer[],
  where = "Mac",
): string[] {
  const out: string[] = [];
  const downNow = answers.filter((a) => !a.ok);
  if (!mem.first) {
    mem.first = true;
    if (downNow.length)
      out.push(
        `After the ${where}'s login, ${downNow.length} service${downNow.length === 1 ? " does" : "s do"} not answer: ${downNow.map((a) => `${a.name} (${a.saw})`).join(", ")}. Check: fleetctl services check`,
      );
    mem.down = Object.fromEntries(downNow.map((a) => [a.name, 2]));
    return out.map(trimLine);
  }
  const next: Record<string, number> = {};
  for (const a of downNow) next[a.name] = (mem.down[a.name] ?? 0) + 1;
  const newly = downNow.filter((a) => next[a.name] === 2);
  const back = answers.filter((a) => a.ok && (mem.down[a.name] ?? 0) >= 2);
  if (newly.length)
    out.push(
      `On the ${where}, down: ${newly.map((a) => `${a.name} (${a.saw})`).join(", ")}. Check: fleetctl services check`,
    );
  if (back.length)
    out.push(`On the ${where}, back: ${back.map((a) => a.name).join(", ")}`);
  mem.down = next;
  return out.map(trimLine);
}
const trimLine = (l: string) => (l.length > 480 ? `${l.slice(0, 477)}...` : l);

export const SERVICES_USAGE = [
  "Usage: fleetctl services list [--json] [--check]",
  "       fleetctl services migrate",
  "       fleetctl services check [--json] [--post]",
  "       fleetctl services ensure <name>",
  "       fleetctl services install [--dry-run] [--fleetctl <path>]",
  "       fleetctl services move <name> --to <machine> [--dry-run]",
].join("\n");
