// fleetctl livestore up | down | status | join: the live store (NATS with JetStream) in Docker on the Mac.
// The files it runs are in containers/live-store/, built into fleetctl. `join` (P26.SS1.SH1.T3) makes a machine's two users on the
// store: it makes the two passwords on that machine, keeps them in `fleetctl secret` there and sends the Mac
// only their bcrypt hashes. A password is never in a file, an argument, a log or a report.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import guardFile from "../containers/live-store/docker-compose.guard.yml" with {
  type: "text",
};
import composeFile from "../containers/live-store/docker-compose.yml" with {
  type: "text",
};
import natsConfFile from "../containers/live-store/nats.conf" with {
  type: "text",
};
import { getFleetHome, thisSector } from "./fleet-home.ts";
import { backupSetup } from "./livestore-backup.ts";
import { BACKUP_COMMANDS, runBackupCommand } from "./livestore-backup-cli.ts";
import {
  CONTAINER_NAME,
  clearStoreStopped,
  markStoreStopped,
  reloadArgs,
} from "./livestore-guard.ts";
import {
  type Connect,
  FLEET_BUCKET,
  feedUser,
  type JoinRecord,
  readJoin,
  SECRET_FEED,
  SECRET_WINDOW,
  selfHealth,
  TCP_PORT,
  tcpUrl,
  WS_PORT,
  windowUser,
  writeJoin,
  wsUrl,
} from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";
import { guardDir, keepGuard } from "./livestore-lease.ts";
import {
  connectNats,
  ensureBucket,
  kvGet,
  kvPut,
  type NatsConn,
  NatsError,
} from "./livestore-nats.ts";
import {
  ensureUsersFile,
  grantMachine,
  isBcrypt,
  MACHINE_NAME,
  readGrants,
  storeDir,
  usersDir,
  writeUsers,
} from "./livestore-users.ts";
import {
  listSecrets,
  readSecret,
  type SecretOptions,
  storeSecret,
} from "./secret-store.ts";
import { selfCommand } from "./self-command.ts";
import { openFleet } from "./services-fleet.ts";

export interface LiveStoreCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Test seams; the defaults are the real machine. */
  platform?: NodeJS.Platform;
  /** Run a program: returns its exit code and output. */
  run?: (
    cmd: string,
    args: string[],
    env?: Record<string, string>,
  ) => { code: number; stdout: string; stderr: string };
  /** The Mac's Tailscale IPv4 address, or null when there is none. */
  tailscaleIp?: () => string | null;
  /** Read JSON from the server's monitoring port; throws when it does not answer. */
  getJson?: (path: string) => Promise<unknown>;
  secrets?: SecretOptions;
  /** `join`: whether this is a Linux container (default: /.dockerenv exists). */
  inContainer?: boolean;
  /** `join`: this machine's name in the store (default: its sector name, as one key token). */
  machineName?: string;
  /** `join`: this machine's fleet name, as the other machines list it (default: `sector ls`'s this_machine row). */
  fleetName?: () => string | null;
  /** `join`: run a fleetctl command on the Mac's sector (default: `fleetctl --fleet <hub> ...`). */
  remote?: (
    hub: string,
    args: string[],
  ) => Promise<{ code: number; out: string[]; err: string[] }>;
  /** Sign in to the store (default: the real connection). */
  connect?: Connect;
  /** The bcrypt hash of a password (default: Bun's). */
  hash?: (password: string) => Promise<string>;
  /** Milliseconds to wait between sign-in tries while the store reloads its users (default 250). */
  retryMs?: number;
  /** `rebuild`: the spacedocks whose records are read (default: this machine's list). */
  spacedocks?: () => { name: string; path: string }[];
}

export const MONITOR_URL = "http://127.0.0.1:8222";
/** The sector the Mac answers to from the other machines, unless `--hub` says otherwise. */
export const DEFAULT_HUB = "macos";
/** How a Linux container reaches the Mac's store: Docker's name for the Mac (compose maps it with host-gateway). */
export const DOCKER_HOST = "host.docker.internal";
const USAGE =
  "Usage: fleetctl livestore <up|down|status [--json]|join [--hub <sector>] [--name <machine>] [--host <address>] [--if-needed]|rebuild [--machine <name>] [--dry-run]|backup <machine>|none>";

/** `fleetctl livestore rebuild [--machine <name>] [--dry-run]`: this machine's keys from its records, or another's through --fleet. */
async function runRebuild(
  args: string[],
  o: LiveStoreCommandOptions,
): Promise<number> {
  const at = args.indexOf("--machine");
  const named = at < 0 ? undefined : args[at + 1];
  const rest = at < 0 ? args : args.filter((_a, i) => i !== at && i !== at + 1);
  if (
    rest.some((a) => a !== "--dry-run") ||
    (at >= 0 && (named === undefined || named.startsWith("--")))
  ) {
    o.err(USAGE);
    return 2;
  }
  const dryRun = rest.includes("--dry-run");
  const so = o.secrets ?? {};
  const fleetHome = getFleetHome(so);
  const own = readJoin(fleetHome)?.machine;
  if (named !== undefined && nameToken(named) !== own) {
    // Another machine's keys are written by that machine's own feed user: run it there.
    const r = await (o.remote ?? defaultRemote)(named, [
      "livestore",
      "rebuild",
      ...(dryRun ? ["--dry-run"] : []),
    ]);
    for (const l of r.out) o.out(l);
    for (const l of r.err) o.err(l);
    return r.code;
  }
  const { rebuild, rebuildLines } = await import("./livestore-rebuild.ts");
  try {
    const res = await rebuild({
      fleetHome,
      dryRun,
      secrets: so,
      ...(o.connect !== undefined ? { connect: o.connect } : {}),
      ...(o.spacedocks !== undefined ? { spacedocks: o.spacedocks } : {}),
    });
    for (const l of rebuildLines(res)) o.out(l);
    return 0;
  } catch (e) {
    o.err(
      `fleetctl livestore rebuild: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
}

export function defaultRun(
  cmd: string,
  args: string[],
  env?: Record<string, string>,
): { code: number; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    windowsHide: true,
  });
  return {
    code: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.error ? String(r.error.message) : (r.stderr ?? ""),
  };
}

export function defaultTailscaleIp(
  run: NonNullable<LiveStoreCommandOptions["run"]>,
) {
  return (): string | null => {
    for (const cmd of [
      "tailscale",
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    ]) {
      const r = run(cmd, ["ip", "-4"]);
      const ip = r.stdout.trim().split("\n")[0] ?? "";
      if (r.code === 0 && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
    }
    return null;
  };
}

async function defaultGetJson(path: string): Promise<unknown> {
  const res = await fetch(`${MONITOR_URL}${path}`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`monitoring answered ${res.status}`);
  return res.json();
}

/** This machine's password for one of its two users: made on first use and kept in `fleetctl secret` here only. */
export async function ownPassword(
  name: string,
  so: SecretOptions,
): Promise<string> {
  const known = new Set(listSecrets(so).map((r) => r.name));
  if (!known.has(name))
    await storeSecret(name, randomBytes(24).toString("base64url"), {
      ...so,
      kind: "password",
    });
  return readSecret(name, so);
}

const defaultHash = (password: string): Promise<string> =>
  Bun.password.hash(password, { algorithm: "bcrypt", cost: 10 });

/** What the Mac says back to a grant: where the store is. */
interface GrantAnswer {
  ok: boolean;
  host?: string;
  tcpPort?: number;
  wsPort?: number;
  reloaded?: boolean;
  error?: string;
}

/**
 * Mac only: add a machine's two users to the store (their bcrypt hashes go in users.conf), then tell the running
 * server to re-read its users. `join` calls this on the Mac itself, or through `--fleet` from another machine.
 */
function grant(
  args: string[],
  o: LiveStoreCommandOptions,
  fleetHome: string,
): GrantAnswer {
  const machine = args[0] ?? "";
  const flag = (n: string): string => {
    const i = args.indexOf(n);
    return i < 0 ? "" : (args[i + 1] ?? "");
  };
  const feedHash = flag("--feed-hash");
  const windowHash = flag("--window-hash");
  if (!MACHINE_NAME.test(machine))
    return { ok: false, error: `${machine || "(none)"} is not a machine name` };
  if (!isBcrypt(feedHash) || !isBcrypt(windowHash))
    return { ok: false, error: "the password hashes must be bcrypt hashes" };
  const ip = (o.tailscaleIp ?? defaultTailscaleIp(o.run ?? defaultRun))();
  if (ip === null)
    return { ok: false, error: "the Mac has no Tailscale address" };
  grantMachine(fleetHome, { machine, feedHash, windowHash });
  const r = (o.run ?? defaultRun)("docker", reloadArgs(CONTAINER_NAME));
  return {
    ok: true,
    host: ip,
    tcpPort: TCP_PORT,
    wsPort: WS_PORT,
    reloaded: r.code === 0,
  };
}

export async function defaultRemote(
  hub: string,
  args: string[],
): Promise<{ code: number; out: string[]; err: string[] }> {
  const { runInFleet } = await import("./fleets.ts");
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInFleet(hub, args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    // The remote's own answer comes through these (bytes), not through `out`: keep it, never print it
    // (a machine's grant answer was printed and lost, so join said the Mac had not granted).
    writeOut: (b) => {
      out.push(...Buffer.from(b).toString("utf8").split(/\r?\n/));
    },
    writeErr: (b) => {
      err.push(...Buffer.from(b).toString("utf8").split(/\r?\n/));
    },
  });
  return { code, out, err };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sign in, trying again while the store is still loading the new users (it re-reads them a moment after a join). */
async function signIn(
  connect: Connect,
  url: string,
  user: string,
  pass: string,
  waitMs: number,
): Promise<NatsConn> {
  let last: unknown;
  for (let i = 0; i < 12; i++) {
    try {
      return await connect(url, { user, pass });
    } catch (e) {
      last = e;
      await sleep(waitMs);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Whether an attempt was refused by the store for this user (not a failure of the network). */
async function refused(attempt: () => Promise<unknown>): Promise<boolean> {
  try {
    await attempt();
    return false;
  } catch (e) {
    return e instanceof NatsError && e.refused;
  }
}

/**
 * This machine's fleet name: the one name every other machine and FleetView call it by (the `this_machine` row of
 * `sector ls`: `macstudios-mac-studio`, `prince-desktop`), not its sector name (`macos`, `windows`). The store's keys
 * start with it, so a page reads the same name from the store as from today's reads (task P26.SS3.SH1.T2).
 */
export function ownFleetName(): string | null {
  try {
    const [cmd = "fleetctl", ...lead] = selfCommand();
    const r = spawnSync(cmd, [...lead, "sector", "ls", "--json"], {
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
    });
    const j = JSON.parse(String(r.stdout).replace(/^\uFEFF/, "")) as {
      members?: Array<{ name?: string; how?: string }>;
    };
    const m = j.members?.find((x) => x.how === "this_machine");
    return typeof m?.name === "string" && m.name ? m.name : null;
  } catch {
    return null;
  }
}

/** `fleetctl livestore join [--hub <sector>] [--name <machine>]` */
async function runJoin(
  args: string[],
  o: LiveStoreCommandOptions,
): Promise<number> {
  const value = (n: string): string | undefined => {
    const i = args.indexOf(n);
    return i < 0 ? undefined : args[i + 1];
  };
  if (
    args.some(
      (a) =>
        a.startsWith("--") &&
        !["--hub", "--name", "--host", "--if-needed"].includes(a),
    )
  ) {
    o.err(USAGE);
    return 2;
  }
  const so = o.secrets ?? {};
  const fleetHome = getFleetHome(so);
  const platform = o.platform ?? process.platform;
  // In a Linux container the store is the Mac's, reached over Docker's own network (task P30.SS1.SH1.T23), never
  // by the Tailscale address the Mac's answer names: a container has no Tailscale.
  const inContainer = o.inContainer ?? existsSync("/.dockerenv");
  const hostFlag = value("--host");
  if (
    args.includes("--host") &&
    (hostFlag === undefined || hostFlag.startsWith("--"))
  ) {
    o.err("fleetctl livestore join: --host needs an address");
    return 2;
  }
  const wantHost = hostFlag ?? (inContainer ? DOCKER_HOST : undefined);
  if (args.includes("--if-needed")) {
    // What the container's keeper runs every pass: nothing to do while this machine is joined by the right
    // address and the store answers; otherwise the whole join again (an upgrade or a lost record).
    const have = readJoin(fleetHome);
    if (have !== null && (wantHost === undefined || have.host === wantHost)) {
      const h = await selfHealth({
        fleetHome,
        secrets: so,
        ...(o.connect ? { connect: o.connect } : {}),
      });
      if (h.joined && h.reachable) return 0;
    }
  }
  const hubFlag = value("--hub");
  if (
    args.includes("--hub") &&
    (hubFlag === undefined || hubFlag.startsWith("--"))
  ) {
    o.err("fleetctl livestore join: --hub needs a sector name");
    return 2;
  }
  const machine = nameToken(
    o.machineName ??
      value("--name") ??
      (o.fleetName ?? ownFleetName)() ??
      thisSector({ ...so, fleetHome }),
  );
  if (!MACHINE_NAME.test(machine)) {
    o.err(
      `fleetctl livestore join: ${machine} is not a usable machine name; pass --name`,
    );
    return 2;
  }
  // The Mac grants itself; any other machine asks the Mac through --fleet.
  const own = nameToken(thisSector({ ...so, fleetHome }));
  const onMac =
    hubFlag === "local" ||
    hubFlag === own ||
    (hubFlag === undefined && platform === "darwin");
  const hub = onMac ? "local" : (hubFlag ?? DEFAULT_HUB);

  let feedPw: string;
  let windowPw: string;
  try {
    feedPw = await ownPassword(SECRET_FEED, so);
    windowPw = await ownPassword(SECRET_WINDOW, so);
  } catch (e) {
    o.err(
      `fleetctl livestore join: could not keep the passwords in fleetctl secret: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
  const hash = o.hash ?? defaultHash;
  const feedHash = await hash(feedPw);
  const windowHash = await hash(windowPw);
  const grantArgs = [
    "grant",
    machine,
    "--feed-hash",
    feedHash,
    "--window-hash",
    windowHash,
  ];

  let answer: GrantAnswer;
  if (onMac) {
    if (refuseOffMac(o, "join")) return 1;
    answer = grant(grantArgs.slice(1), o, fleetHome);
  } else {
    const r = await (o.remote ?? defaultRemote)(hub, [
      "livestore",
      ...grantArgs,
    ]);
    const line = [...r.out].reverse().find((l) => l.trim().startsWith("{"));
    if (r.code !== 0 || line === undefined) {
      o.err(
        `fleetctl livestore join: the Mac (${hub}) did not grant the users: ${(r.err[0] ?? r.out[0] ?? `exit ${r.code}`).replaceAll(feedPw, "***").replaceAll(windowPw, "***")}`,
      );
      return 1;
    }
    answer = JSON.parse(line) as GrantAnswer;
  }
  if (!answer.ok || answer.host === undefined) {
    o.err(`fleetctl livestore join: ${answer.error ?? "the Mac refused"}`);
    return 1;
  }
  const rec: JoinRecord = {
    machine,
    hub,
    host: wantHost ?? answer.host,
    tcpPort: answer.tcpPort ?? TCP_PORT,
    wsPort: answer.wsPort ?? WS_PORT,
    joinedAt: new Date().toISOString(),
  };
  writeJoin(fleetHome, rec);
  o.out(
    `live store: joined as ${machine} (users ${feedUser(machine)} and ${windowUser(machine)})`,
  );
  if (answer.reloaded === false)
    o.out(
      "  the store is not running yet; the users load when it starts (fleetctl livestore up on the Mac)",
    );

  // The checks: each says what it did, so a failure names itself.
  const connect = o.connect ?? connectNats;
  const wait = o.retryMs ?? 250;
  let bad = 0;
  const check = (ok: boolean, text: string): void => {
    o.out(`  ${ok ? "ok" : "FAILED"}: ${text}`);
    if (!ok) bad++;
  };
  const probe = `${machine}._.joined`;
  const stamp = JSON.stringify({ machine, at: rec.joinedAt });
  let feed: NatsConn | undefined;
  try {
    feed = await signIn(connect, tcpUrl(rec), feedUser(machine), feedPw, wait);
    await ensureBucket(feed, FLEET_BUCKET);
    await kvPut(feed, FLEET_BUCKET, probe, stamp);
    const back = await kvGet(feed, FLEET_BUCKET, probe);
    check(
      back?.value === stamp,
      `${feedUser(machine)} wrote and read its own key over TCP (${rec.host}:${rec.tcpPort})`,
    );
    check(
      await refused(() =>
        kvPut(feed as NatsConn, FLEET_BUCKET, `not-${machine}._.probe`, "x"),
      ),
      `${feedUser(machine)} was refused a key under another machine's name`,
    );
  } catch (e) {
    check(
      false,
      `${feedUser(machine)} over TCP (${rec.host}:${rec.tcpPort}): ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    feed?.close();
  }
  let win: NatsConn | undefined;
  try {
    win = await signIn(
      connect,
      wsUrl(rec),
      windowUser(machine),
      windowPw,
      wait,
    );
    const seen = await kvGet(win, FLEET_BUCKET, probe);
    check(
      seen?.value === stamp,
      `${windowUser(machine)} read it over the WebSocket (${rec.host}:${rec.wsPort})`,
    );
    check(
      await refused(() => kvPut(win as NatsConn, FLEET_BUCKET, probe, "x")),
      `${windowUser(machine)} was refused a write`,
    );
  } catch (e) {
    check(
      false,
      `${windowUser(machine)} over the WebSocket (${rec.host}:${rec.wsPort}): ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    win?.close();
  }
  return bad === 0 ? 0 : 1;
}

export interface BucketInfo {
  bucket: string;
  keys: number;
}

export interface LiveStoreStatus {
  state: "up" | "down";
  version: string | null;
  buckets: BucketInfo[];
  /** FleetView windows connected now (task P26.SS3.SH1.T1). */
  windows: WindowConn[];
  /** Machines whose feed is connected now (task P30.SS1.SH1.T23). */
  feeds: FeedConn[];
}

interface JszStream {
  name?: string;
  state?: { num_subjects?: number; messages?: number };
}

/** The key buckets in a /jsz?accounts=true&streams=true answer: a bucket is the stream KV_<name>. */
export function bucketsFromJsz(jsz: unknown): BucketInfo[] {
  const accounts =
    (jsz as { account_details?: { stream_detail?: JszStream[] }[] })
      ?.account_details ?? [];
  const out: BucketInfo[] = [];
  for (const a of accounts)
    for (const s of a.stream_detail ?? []) {
      if (typeof s.name !== "string" || !s.name.startsWith("KV_")) continue;
      out.push({
        bucket: s.name.slice(3),
        keys: s.state?.num_subjects ?? s.state?.messages ?? 0,
      });
    }
  return out.sort((x, y) => x.bucket.localeCompare(y.bucket));
}

/** A FleetView window connected to the store (task P26.SS3.SH1.T1): its machine's window user. */
export interface WindowConn {
  machine: string;
  user: string;
  ip: string | null;
  since: string | null;
}

interface ConnzConn {
  authorized_user?: string;
  ip?: string;
  start?: string;
}

/** The windows in a /connz?auth=true answer: every connection signed in as a `<machine>-window` user. */
export function windowsFromConnz(connz: unknown): WindowConn[] {
  const list = (connz as { connections?: ConnzConn[] })?.connections ?? [];
  const out: WindowConn[] = [];
  for (const c of list) {
    const user = c.authorized_user ?? "";
    if (!user.endsWith("-window")) continue;
    out.push({
      machine: user.slice(0, -"-window".length),
      user,
      ip: c.ip ?? null,
      since: c.start ?? null,
    });
  }
  return out.sort(
    (x, y) =>
      x.machine.localeCompare(y.machine) ||
      String(x.since).localeCompare(String(y.since)),
  );
}

/** A machine whose feed is connected (task P30.SS1.SH1.T23). */
export interface FeedConn {
  machine: string;
  ip: string | null;
  since: string | null;
}

/** The machines in a /connz?auth=true answer with a `<machine>-feed` connection open, once each (the oldest connection). */
export function feedsFromConnz(connz: unknown): FeedConn[] {
  const list = (connz as { connections?: ConnzConn[] })?.connections ?? [];
  const by = new Map<string, FeedConn>();
  for (const c of list) {
    const user = c.authorized_user ?? "";
    if (!user.endsWith("-feed")) continue;
    const machine = user.slice(0, -"-feed".length);
    const since = c.start ?? null;
    const had = by.get(machine);
    if (had === undefined || String(since) < String(had.since))
      by.set(machine, { machine, ip: c.ip ?? null, since });
  }
  return [...by.values()].sort((x, y) => x.machine.localeCompare(y.machine));
}

export async function readLiveStoreStatus(
  getJson: (path: string) => Promise<unknown>,
): Promise<LiveStoreStatus> {
  try {
    const varz = (await getJson("/varz")) as { version?: string };
    const jsz = await getJson("/jsz?accounts=true&streams=true");
    let windows: WindowConn[] = [];
    let feeds: FeedConn[] = [];
    try {
      const connz = await getJson("/connz?auth=true&limit=1024");
      windows = windowsFromConnz(connz);
      feeds = feedsFromConnz(connz);
    } catch {
      /* a store without the connections page still says it is up */
    }
    return {
      state: "up",
      version: varz.version ?? null,
      buckets: bucketsFromJsz(jsz),
      windows,
      feeds,
    };
  } catch {
    return {
      state: "down",
      version: null,
      buckets: [],
      windows: [],
      feeds: [],
    };
  }
}

function refuseOffMac(o: LiveStoreCommandOptions, sub: string): boolean {
  const p = o.platform ?? process.platform;
  if (p === "darwin") return false;
  const name = p === "win32" ? "Windows" : p === "linux" ? "Linux" : p;
  o.err(
    `fleetctl livestore ${sub}: Docker runs on the Mac only. This machine is ${name}; run it on the Mac.`,
  );
  return true;
}

/**
 * A shipped file as Docker reads it: `<fleet home>/live-store/<name>`, written from the built-in text whenever it
 * differs, so a built fleetctl needs no repo (task P30.SS1.SH1.T18). For nats.conf (task P10.SS1.SH1.T224) the
 * docker-restore compose mounts the same copy, so a store started either way has the shipped settings, and a berth
 * deleted after its Task takes nothing with it. Returns the copy's path.
 */
function keepShipped(fleetHome: string, name: string, shipped: string): string {
  const kept = join(storeDir(fleetHome), name);
  let now: string | null = null;
  try {
    now = readFileSync(kept, "utf8");
  } catch {
    /* not written yet */
  }
  if (now !== shipped) {
    mkdirSync(storeDir(fleetHome), { recursive: true });
    writeFileSync(kept, shipped);
  }
  return kept;
}

export async function runLiveStoreCommand(
  args: string[],
  o: LiveStoreCommandOptions,
): Promise<number> {
  const sub = args[0];
  if (sub === "join") return runJoin(args.slice(1), o);
  if (sub === "rebuild") return runRebuild(args.slice(1), o);
  if (sub === "grant") {
    // Plumbing for `join`, run on the Mac through --fleet. Prints one JSON line.
    if (refuseOffMac(o, sub)) return 1;
    const a = grant(args.slice(1), o, getFleetHome(o.secrets ?? {}));
    o.out(JSON.stringify(a));
    return a.ok ? 0 : 1;
  }
  const run = o.run ?? defaultRun;
  const fleetHome = getFleetHome(o.secrets ?? {});
  if (sub !== undefined && BACKUP_COMMANDS.includes(sub))
    return runBackupCommand(args, {
      out: o.out,
      err: o.err,
      fleetHome,
      fleet: () => openFleet(fleetHome),
      run,
      tailscaleIp: o.tailscaleIp ?? defaultTailscaleIp(run),
      password: (name) => ownPassword(name, o.secrets ?? {}),
      hash: o.hash ?? defaultHash,
      up: () => runLiveStoreCommand(["up"], o),
      ...(o.connect ? { connect: o.connect } : {}),
    });
  if (sub !== "up" && sub !== "down" && sub !== "status") {
    o.err(USAGE);
    return 2;
  }
  // A store with a backup (task P27.SS1.SH2.T2) runs on two machines, each under a guard. `down` is allowed wherever one
  // was started, so a backup that was taken away can still be stopped.
  const setup = backupSetup(fleetHome);
  const me = readJoin(fleetHome)?.machine;
  const guarded =
    setup !== null && (me === setup.primary || me === setup.backup);
  if (
    !guarded &&
    // One that had a backup, or was one, keeps its store when the backup is taken away.
    !((sub === "up" || sub === "down") && existsSync(guardDir(fleetHome))) &&
    refuseOffMac(o, sub)
  )
    return 1;
  const json = args.includes("--json");

  if (sub === "status") {
    const s = await readLiveStoreStatus(o.getJson ?? defaultGetJson);
    if (json) o.out(JSON.stringify(s, null, 2));
    else {
      o.out(`live store: ${s.state}`);
      if (s.state === "up") {
        o.out(`version: ${s.version ?? "unknown"}`);
        if (s.buckets.length === 0) o.out("buckets: none yet");
        else {
          o.out("buckets:");
          for (const b of s.buckets) o.out(`  ${b.bucket}: ${b.keys} keys`);
        }
        if (s.feeds.length === 0) o.out("machines connected: none");
        else {
          o.out(`machines connected (${s.feeds.length}):`);
          for (const f of s.feeds)
            o.out(
              `  ${f.machine} (${f.ip ?? "?"}, since ${f.since ?? "unknown"})`,
            );
        }
        if (s.windows.length === 0) o.out("windows: none connected");
        else {
          o.out("windows connected:");
          for (const w of s.windows)
            o.out(
              `  ${w.machine} (${w.ip ?? "?"}, since ${w.since ?? "unknown"})`,
            );
        }
      }
    }
    return 0;
  }

  const docker = run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (docker.code !== 0) {
    o.err(
      `fleetctl livestore ${sub}: Docker is not running. Start Docker Desktop and try again.`,
    );
    return 1;
  }

  const compose = keepShipped(fleetHome, "docker-compose.yml", composeFile);
  const natsConf = keepShipped(fleetHome, "nats.conf", natsConfFile);
  if (sub === "down") {
    ensureUsersFile(fleetHome);
    // The mark first: the watcher must not start a container that is just being stopped (task P30.SS1.SH1.T54).
    markStoreStopped(fleetHome);
    const r = run("docker", ["compose", "-f", compose, "down"], {
      LIVESTORE_TS_IP: "127.0.0.1",
      LIVESTORE_USERS_DIR: usersDir(fleetHome),
      LIVESTORE_NATS_CONF: natsConf,
    });
    if (r.code !== 0) {
      clearStoreStopped(fleetHome);
      o.err(
        `fleetctl livestore down: docker compose failed: ${r.stderr.trim()}`,
      );
      return 1;
    }
    o.out(
      "live store: down (the data volume is kept); it stays down until fleetctl livestore up",
    );
    return 0;
  }

  // Rewritten from the grants every time: a change to what a user may do (feedPublish) reaches a running store at its next up.
  writeUsers(fleetHome, readGrants(fleetHome));
  const ip = (o.tailscaleIp ?? defaultTailscaleIp(run))();
  if (ip === null) {
    o.err(
      "fleetctl livestore up: the Mac has no Tailscale address. Start Tailscale; the windows listener binds to that address only.",
    );
    return 1;
  }
  clearStoreStopped(fleetHome);
  const files = guarded
    ? [compose, keepShipped(fleetHome, "docker-compose.guard.yml", guardFile)]
    : [compose];
  const r = run(
    "docker",
    ["compose", ...files.flatMap((f) => ["-f", f]), "up", "-d"],
    {
      LIVESTORE_TS_IP: ip,
      LIVESTORE_USERS_DIR: usersDir(fleetHome),
      LIVESTORE_NATS_CONF: natsConf,
      ...(guarded ? { LIVESTORE_GUARD_DIR: keepGuard(fleetHome) } : {}),
    },
  );
  if (r.code !== 0) {
    o.err(`fleetctl livestore up: docker compose failed: ${r.stderr.trim()}`);
    return 1;
  }
  o.out(`live store: started (TCP and WebSocket on ${ip})`);
  return 0;
}
