// Services that are a program and no container, on any system (task P27.SS1.SH2.T3). On a Mac launchd keeps them, through
// FleetCommand's own launch agent or the one the program came with (`agent`). On Windows and Linux the program is
// started on its own, with its output in `<fleet home>/services/logs/<name>.log`, and the watcher starts it again when it
// does not answer (`services check --start`).
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { join, posix } from "node:path";
import {
  agentLabel,
  ensureService,
  expandHome,
  installAgents,
  probe,
  type Runner,
  type ServiceDef,
} from "./mac-services.ts";
import { fsIsFile, type Platform, resolveProgram } from "./paths.ts";
import { processTreeEnd } from "./proc.ts";
import { pathWithDocker } from "./services-facts.ts";

/** Where this machine has the program `name`, a name or a path; undefined: it has none. */
export function programHere(
  name: string,
  platform: Platform = process.platform as Platform,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const find = (n: string) =>
    resolveProgram(n, {
      platform,
      pathEnv: env === process.env ? pathWithDocker() : (env.PATH ?? ""),
      pathExt: env.PATHEXT,
      isFile: fsIsFile(platform),
    });
  if (!/[\\/]/.test(name)) return find(name);
  const path = expandHome(name);
  if (existsSync(path)) return path;
  // Windows has no /bin/sh; Git for Windows brings one, which need not be on the PATH.
  if (platform !== "win32" || !/^\/bin\/(?:ba)?sh$/.test(name))
    return undefined;
  const git = join(
    env.ProgramFiles ?? "C:\\Program Files",
    "Git",
    "bin",
    "sh.exe",
  );
  return existsSync(git) ? git : find("sh");
}

export interface ProgramDeps {
  run: Runner;
  platform?: NodeJS.Platform;
  uid?: number;
  /** Start a program on its own and give its number; tests give another. */
  detach?: (argv: string[], log: string) => number | undefined;
  /** End a program with the ones it started on Windows; tests give another. */
  end?: (pid: number) => void;
}

const system = (d: ProgramDeps) => d.platform ?? process.platform;
const user = (d: ProgramDeps) => `gui/${d.uid ?? process.getuid?.() ?? 501}`;

function detached(argv: string[], log: string): number | undefined {
  mkdirSync(join(log, ".."), { recursive: true });
  const fd = openSync(log, "a");
  try {
    const child = spawn(argv[0] as string, argv.slice(1), {
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
}

/** Start a service here through what keeps it here, when it does not answer. Says what was done. */
export function startService(
  def: ServiceDef,
  fleetHome: string,
  d: ProgramDeps,
): string {
  const { run } = d;
  if (def.start === undefined) return ensureService(def, fleetHome, { run });
  if (system(d) !== "darwin")
    return ensureService(def, fleetHome, {
      run,
      start: (argv) => {
        const program = programHere(argv[0] as string);
        if (program === undefined) return 127;
        const pid = (d.detach ?? detached)(
          [program, ...argv.slice(1).map((x) => expandHome(x))],
          join(fleetHome, "services", "logs", `${def.name}.log`),
        );
        return pid === undefined ? 127 : 0;
      },
    });
  const plist =
    def.agent &&
    expandHome(posix.join("~/Library/LaunchAgents", `${def.agent}.plist`));
  if (plist && existsSync(plist)) {
    // Loading one that is loaded is an error that changes nothing; the kick then starts it.
    run(["launchctl", "bootstrap", user(d), plist], 30_000);
    return ensureService(def, fleetHome, {
      run,
      start: () =>
        run(["launchctl", "kickstart", `${user(d)}/${def.agent}`], 30_000).code,
    });
  }
  const said = ensureService(def, fleetHome, { run });
  const { agent: _none, ...own } = def;
  installAgents({ services: [own] }, { run, out: () => {} });
  return said;
}

/** The programs that listen on a port of this machine. */
function listeners(port: number, d: ProgramDeps): number[] {
  if (system(d) !== "win32")
    return d
      .run(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], 10_000)
      .stdout.split(/\s+/)
      .map(Number)
      .filter((n) => n > 0);
  const found = d
    .run(["netstat", "-ano", "-p", "TCP"], 10_000)
    .stdout.split(/\r?\n/)
    .map((l) => l.trim().split(/\s+/))
    // The other end of a listening port is `0.0.0.0:0`; the word for the state is in the system's language.
    .filter((w) => w[1]?.endsWith(`:${port}`) && /:0$/.test(w[2] ?? ""))
    .map((w) => Number(w.at(-1)));
  return [...new Set(found)].filter((n) => n > 4);
}

/** Stop a service here, so that nothing starts it again by itself. Throws when it goes on answering. */
export function stopService(def: ServiceDef, d: ProgramDeps): string {
  if (def.start === undefined)
    throw new Error(`${def.name} has no start command, so nothing to stop`);
  const mac = system(d) === "darwin";
  if (mac) {
    const label = def.agent ?? agentLabel(def.name);
    const r = d.run(["launchctl", "bootout", `${user(d)}/${label}`], 30_000);
    // 3 and 113: the agent was not loaded, which is already stopped.
    if (r.code !== 0 && r.code !== 3 && r.code !== 113)
      throw new Error(
        `launchctl bootout failed (exit ${r.code}): ${r.stdout.trim()}`,
      );
  }
  // The agent only starts the program: the program itself goes on without it.
  const url = def.probe.http;
  if (url === undefined || !probe(def, d.run).ok) return "stopped";
  const u = new URL(url);
  const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  const pids = listeners(port, d);
  if (!pids.length)
    throw new Error(
      `${def.name} still answers, and which program listens on port ${port} could not be seen; stop it by hand`,
    );
  // Windows: each process of the tree alone (processTreeEnd), never `taskkill /T`, which follows parent numbers only.
  for (const pid of pids)
    if (system(d) === "win32") (d.end ?? processTreeEnd)(pid);
    else d.run(["kill", String(pid)], 15_000);
  for (let i = 0; i < 20 && probe(def, d.run).ok; i++)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  if (probe(def, d.run).ok)
    throw new Error(`${def.name} still answers on port ${port}`);
  return "stopped";
}
