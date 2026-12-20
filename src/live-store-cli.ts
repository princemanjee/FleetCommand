// fleetctl livestore up | down | status: the live store (NATS with JetStream) in Docker on the Mac.
// The files it runs are in containers/live-store/. Passwords for the two machines are made on the
// first `up`, kept in the OS secret store and handed to Docker through the environment only.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listSecrets,
  readSecret,
  storeSecret,
  type SecretOptions,
} from "./secret-store.ts";

export interface LiveStoreCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Test seams; the defaults are the real machine. */
  platform?: NodeJS.Platform;
  /** Folder holding docker-compose.yml and nats.conf. */
  dir?: string;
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
}

export const CONTAINER_NAME = "fleet-live-store";
export const MONITOR_URL = "http://127.0.0.1:8222";
const SECRET_MAC = "livestore-mac";
const SECRET_PC = "livestore-pc";
const USAGE = "Usage: fleetctl livestore <up|down|status> [--json]";

function defaultDir(): string {
  return join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "containers",
    "live-store",
  );
}

function defaultRun(
  cmd: string,
  args: string[],
  env?: Record<string, string>,
): { code: number; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return {
    code: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.error ? String(r.error.message) : (r.stderr ?? ""),
  };
}

function defaultTailscaleIp(run: NonNullable<LiveStoreCommandOptions["run"]>) {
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

/** The passwords for the two machines, made on first use and kept in the OS secret store. */
async function machinePasswords(
  so: SecretOptions,
): Promise<{ mac: string; pc: string }> {
  const known = new Set(listSecrets(so).map((r) => r.name));
  const get = async (name: string): Promise<string> => {
    if (!known.has(name))
      await storeSecret(name, randomBytes(24).toString("base64url"), {
        ...so,
        kind: "password",
      });
    return readSecret(name, so);
  };
  return { mac: await get(SECRET_MAC), pc: await get(SECRET_PC) };
}

export interface BucketInfo {
  bucket: string;
  keys: number;
}

export interface LiveStoreStatus {
  state: "up" | "down";
  version: string | null;
  buckets: BucketInfo[];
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

export async function readLiveStoreStatus(
  getJson: (path: string) => Promise<unknown>,
): Promise<LiveStoreStatus> {
  try {
    const varz = (await getJson("/varz")) as { version?: string };
    const jsz = await getJson("/jsz?accounts=true&streams=true");
    return {
      state: "up",
      version: varz.version ?? null,
      buckets: bucketsFromJsz(jsz),
    };
  } catch {
    return { state: "down", version: null, buckets: [] };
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

export async function runLiveStoreCommand(
  args: string[],
  o: LiveStoreCommandOptions,
): Promise<number> {
  const sub = args[0];
  if (sub !== "up" && sub !== "down" && sub !== "status") {
    o.err(USAGE);
    return 2;
  }
  if (refuseOffMac(o, sub)) return 1;
  const json = args.includes("--json");
  const run = o.run ?? defaultRun;
  const dir = o.dir ?? defaultDir();
  const compose = join(dir, "docker-compose.yml");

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
      }
    }
    return 0;
  }

  if (!existsSync(compose)) {
    o.err(`fleetctl livestore ${sub}: ${compose} is missing.`);
    return 1;
  }
  const docker = run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (docker.code !== 0) {
    o.err(
      `fleetctl livestore ${sub}: Docker is not running. Start Docker Desktop and try again.`,
    );
    return 1;
  }

  if (sub === "down") {
    const r = run("docker", ["compose", "-f", compose, "down"], {
      LIVESTORE_TS_IP: "127.0.0.1",
    });
    if (r.code !== 0) {
      o.err(
        `fleetctl livestore down: docker compose failed: ${r.stderr.trim()}`,
      );
      return 1;
    }
    o.out("live store: down (the data volume is kept)");
    return 0;
  }

  const ip = (o.tailscaleIp ?? defaultTailscaleIp(run))();
  if (ip === null) {
    o.err(
      "fleetctl livestore up: the Mac has no Tailscale address. Start Tailscale; the windows listener binds to that address only.",
    );
    return 1;
  }
  let pw: { mac: string; pc: string };
  try {
    pw = await machinePasswords(o.secrets ?? {});
  } catch (e) {
    o.err(
      `fleetctl livestore up: could not get the machine passwords: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
  const r = run("docker", ["compose", "-f", compose, "up", "-d"], {
    LIVESTORE_TS_IP: ip,
    LIVESTORE_PW_MAC: pw.mac,
    LIVESTORE_PW_PC: pw.pc,
  });
  if (r.code !== 0) {
    o.err(
      `fleetctl livestore up: docker compose failed: ${r.stderr.trim().replaceAll(pw.mac, "***").replaceAll(pw.pc, "***")}`,
    );
    return 1;
  }
  o.out(`live store: started (TCP and WebSocket on ${ip})`);
  return 0;
}
