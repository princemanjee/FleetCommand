// fleetctl livestore (P26.SS1.SH1.T2). Nothing here starts Docker: the program runner is a fake, the
// monitoring answer comes from an in-process server, and the one real-server test runs only when a
// nats-server binary is on the PATH (or named by FLEET_NATS_SERVER).
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  bucketsFromJsz,
  readLiveStoreStatus,
  runLiveStoreCommand,
  type LiveStoreCommandOptions,
} from "../src/live-store-cli.ts";
import type { SecretBackend } from "../src/secret-store.ts";

const root = join(import.meta.dir, "..", "containers", "live-store");
const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function memBackend(): SecretBackend {
  const m = new Map<string, string>();
  return {
    set: async (k: unknown, v: string) => void m.set(JSON.stringify(k), v),
    get: async (k: unknown) => m.get(JSON.stringify(k)) ?? null,
    remove: async (k: unknown) => m.delete(JSON.stringify(k)),
  } as unknown as SecretBackend;
}

/** Where up and down keep the compose file they run. */
function keptCompose(o: LiveStoreCommandOptions): string {
  const home = o.secrets?.fleetHome as string;
  return join(home, "live-store", "docker-compose.yml");
}

interface Call {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
}

function rig(over: Partial<LiveStoreCommandOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), "livestore-"));
  homes.push(home);
  const out: string[] = [];
  const err: string[] = [];
  const calls: Call[] = [];
  const o: LiveStoreCommandOptions = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    platform: "darwin",
    run: (cmd, args, env) => {
      calls.push({ cmd, args, env });
      return { code: 0, stdout: "", stderr: "" };
    },
    tailscaleIp: () => "100.64.0.9",
    secrets: { backend: memBackend(), fleetHome: home, platform: "darwin" },
    ...over,
  };
  return { o, out, err, calls };
}

test("up and down are refused on Windows and Linux with a plain reason, and run nothing", async () => {
  for (const platform of ["win32", "linux"] as const)
    for (const sub of ["up", "down", "status"]) {
      const r = rig({ platform });
      expect(await runLiveStoreCommand([sub], r.o)).toBe(1);
      expect(r.err.join("\n")).toContain("Docker runs on the Mac only");
      expect(r.calls).toEqual([]);
    }
});

test("a store that had a backup still starts and stops where it is, once the backup is taken away", async () => {
  const r = rig({ platform: "linux" });
  mkdirSync(join(r.o.secrets?.fleetHome as string, "live-store", "guard"), {
    recursive: true,
  });
  expect(await runLiveStoreCommand(["up"], r.o)).toBe(0);
  expect(await runLiveStoreCommand(["down"], r.o)).toBe(0);
  expect(r.err).toEqual([]);
});

test("up on the Mac runs compose with the Tailscale address and the users folder, and makes no password", async () => {
  const r = rig();
  expect(await runLiveStoreCommand(["up"], r.o)).toBe(0);
  const up = r.calls.find((c) => c.args.includes("up"));
  expect(up?.cmd).toBe("docker");
  expect(up?.args).toEqual(["compose", "-f", keptCompose(r.o), "up", "-d"]);
  expect(up?.env?.LIVESTORE_TS_IP).toBe("100.64.0.9");
  // the users come from the file `join` writes (bcrypt hashes), never from passwords in the environment
  expect(up?.env?.LIVESTORE_USERS_DIR).toMatch(/live-store[\\/]users$/);
  expect(Object.keys(up?.env ?? {}).some((k) => k.includes("PW"))).toBe(false);
  expect(
    existsSync(join(up?.env?.LIVESTORE_USERS_DIR as string, "users.conf")),
  ).toBe(true);
});

test("up writes the store's nats.conf into the fleet home from the shipped one, max_payload kept, and mounts that copy (T224)", async () => {
  const r = rig();
  const home = (r.o.secrets as { fleetHome: string }).fleetHome;
  const kept = join(home, "live-store", "nats.conf");
  // the copy as it was before 21 Dec 2026: no max_payload
  mkdirSync(join(home, "live-store"), { recursive: true });
  writeFileSync(kept, "port: 4222\n");
  expect(await runLiveStoreCommand(["up"], r.o)).toBe(0);
  const shipped = readFileSync(join(root, "nats.conf"), "utf8");
  expect(readFileSync(kept, "utf8")).toBe(shipped);
  expect(readFileSync(kept, "utf8")).toMatch(/^max_payload: 64MB$/m);
  const up = r.calls.find((c) => c.args.includes("up"));
  expect(up?.env?.LIVESTORE_NATS_CONF).toBe(kept);
  const down = rig({ secrets: r.o.secrets });
  expect(await runLiveStoreCommand(["down"], down.o)).toBe(0);
  expect(
    down.calls.find((c) => c.args.includes("down"))?.env?.LIVESTORE_NATS_CONF,
  ).toBe(kept);
  const compose = readFileSync(join(root, "docker-compose.yml"), "utf8");
  expect(compose).toContain(
    '"${LIVESTORE_NATS_CONF:?set by fleetctl livestore up}:/etc/nats/nats.conf:ro"',
  );
});

test("up and down run the compose file kept in the fleet home, written from the built-in one, so a built fleetctl needs no repo (P30.SS1.SH1.T18)", async () => {
  const shipped = readFileSync(join(root, "docker-compose.yml"), "utf8");
  for (const sub of ["down", "up"]) {
    const r = rig();
    const kept = keptCompose(r.o);
    expect(await runLiveStoreCommand([sub], r.o)).toBe(0);
    const call = r.calls.find((c) => c.args.includes(sub));
    expect(call?.args.slice(0, 3)).toEqual(["compose", "-f", kept]);
    expect(readFileSync(kept, "utf8")).toBe(shipped);
  }
});

test("up refuses when Docker is not running or there is no Tailscale address", async () => {
  const noDocker = rig({
    run: () => ({ code: 1, stdout: "", stderr: "cannot connect" }),
  });
  expect(await runLiveStoreCommand(["up"], noDocker.o)).toBe(1);
  expect(noDocker.err.join("\n")).toContain("Docker is not running");
  const noTs = rig({ tailscaleIp: () => null });
  expect(await runLiveStoreCommand(["up"], noTs.o)).toBe(1);
  expect(noTs.err.join("\n")).toContain("Tailscale");
  expect(noTs.calls.some((c) => c.args.includes("up"))).toBe(false);
});

test("down stops the container and keeps the volume", async () => {
  const r = rig();
  expect(await runLiveStoreCommand(["down"], r.o)).toBe(0);
  const down = r.calls.find((c) => c.args.includes("down"));
  expect(down?.args).not.toContain("-v");
  expect(down?.args).not.toContain("--volumes");
});

test("an unknown subcommand prints the usage and exits 2", async () => {
  const r = rig();
  expect(await runLiveStoreCommand(["nope"], r.o)).toBe(2);
  expect(r.err[0]).toContain("Usage: fleetctl livestore");
});

const JSZ = {
  account_details: [
    {
      stream_detail: [
        { name: "KV_zeta", state: { num_subjects: 3, messages: 9 } },
        { name: "KV_alpha", state: { num_subjects: 0, messages: 0 } },
        { name: "orders", state: { num_subjects: 5, messages: 5 } },
      ],
    },
  ],
};

test("buckets are the KV_ streams, sorted, counted by distinct keys", () => {
  expect(bucketsFromJsz(JSZ)).toEqual([
    { bucket: "alpha", keys: 0 },
    { bucket: "zeta", keys: 3 },
  ]);
  expect(bucketsFromJsz({})).toEqual([]);
});

// /connz?auth=true: two windows and the PC's feed (not a window), task P26.SS3.SH1.T1.
const CONNZ = {
  connections: [
    {
      authorized_user: "pc-window",
      ip: "100.70.1.2",
      start: "2026-12-20T17:01:00Z",
    },
    { authorized_user: "pc-feed", ip: "100.70.1.2", start: "x" },
    {
      authorized_user: "macos-window",
      ip: "100.66.11.52",
      start: "2026-12-20T17:00:00Z",
    },
  ],
};

test("status prints up with the version and buckets, or none yet, and --json", async () => {
  const getJson = async (p: string) =>
    p.startsWith("/varz")
      ? { version: "2.15.4" }
      : p.startsWith("/connz")
        ? CONNZ
        : JSZ;
  const r = rig({ getJson });
  expect(await runLiveStoreCommand(["status"], r.o)).toBe(0);
  expect(r.out).toEqual([
    "live store: up",
    "version: 2.15.4",
    "buckets:",
    "  alpha: 0 keys",
    "  zeta: 3 keys",
    "machines connected (1):",
    "  pc (100.70.1.2, since x)",
    "windows connected:",
    "  macos (100.66.11.52, since 2026-12-20T17:00:00Z)",
    "  pc (100.70.1.2, since 2026-12-20T17:01:00Z)",
  ]);
  const j = rig({ getJson });
  await runLiveStoreCommand(["status", "--json"], j.o);
  expect(JSON.parse(j.out.join("\n"))).toEqual({
    state: "up",
    version: "2.15.4",
    buckets: [
      { bucket: "alpha", keys: 0 },
      { bucket: "zeta", keys: 3 },
    ],
    windows: [
      {
        machine: "macos",
        user: "macos-window",
        ip: "100.66.11.52",
        since: "2026-12-20T17:00:00Z",
      },
      {
        machine: "pc",
        user: "pc-window",
        ip: "100.70.1.2",
        since: "2026-12-20T17:01:00Z",
      },
    ],
    feeds: [{ machine: "pc", ip: "100.70.1.2", since: "x" }],
  });
  const empty = rig({
    getJson: async (p) => (p.startsWith("/varz") ? { version: "2.15.4" } : {}),
  });
  await runLiveStoreCommand(["status"], empty.o);
  expect(empty.out).toEqual([
    "live store: up",
    "version: 2.15.4",
    "buckets: none yet",
    "machines connected: none",
    "windows: none connected",
  ]);
  const down = rig({
    getJson: async () => {
      throw new Error("refused");
    },
  });
  expect(await runLiveStoreCommand(["status"], down.o)).toBe(0);
  expect(down.out).toEqual(["live store: down"]);
});

test("the compose file pins the image, keeps a volume, restarts, and binds the windows listener to Tailscale only", () => {
  const c = readFileSync(join(root, "docker-compose.yml"), "utf8");
  expect(c).toMatch(/image: nats:\d+\.\d+\.\d+-alpine/);
  expect(c).toContain("restart: unless-stopped");
  expect(c).toMatch(/live-store-data:\/data/);
  expect(c).toContain(
    '"${LIVESTORE_TS_IP:?set by fleetctl livestore up}:8080:8080"',
  );
  // every published port names an address: none is open on all interfaces
  const ports = [...c.matchAll(/^\s+- "([^"]+:\d+:\d+)"/gm)].map(
    (m) => m[1] as string,
  );
  expect(ports.length).toBe(5); // T23: the WebSocket is also open on 127.0.0.1 for the containers (host.docker.internal)
  for (const p of ports)
    expect(p).toMatch(/^(127\.0\.0\.1|\$\{LIVESTORE_TS_IP[^}]*\}):/);
  const conf = readFileSync(join(root, "nats.conf"), "utf8");
  expect(conf).toContain("no_tls: true");
  expect(conf).toContain('include "users/users.conf"');
  expect(conf).not.toMatch(/password\s*:/);
});

// A real server, when one is installed. Never Docker.
const natsBin = process.env.FLEET_NATS_SERVER ?? "nats-server";
const haveNats = spawnSync(natsBin, ["--version"]).status === 0;

test.skipIf(!haveNats)(
  "status reads a real nats-server started from the shipped config",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "livestore-nats-"));
    homes.push(dir);
    const port = 18000 + Math.floor(Math.random() * 1000);
    const conf = readFileSync(join(root, "nats.conf"), "utf8")
      .replace('store_dir: "/data"', `store_dir: "${dir}"`)
      .replace(/^port: 4222/m, `port: ${port}`)
      .replace(/^http: 8222/m, `http: 127.0.0.1:${port + 1}`)
      .replace(/(websocket \{\s+)port: 8080/, `$1port: ${port + 2}`);
    mkdirSync(join(dir, "users"));
    writeFileSync(join(dir, "users", "users.conf"), "users: []\n");
    const confPath = join(dir, "nats.conf");
    await Bun.write(confPath, conf);
    const proc = spawn(natsBin, ["-c", confPath], {
      env: { ...process.env },
      stdio: "ignore",
    });
    try {
      const getJson = async (p: string) => {
        for (let i = 0; i < 50; i++) {
          try {
            const res = await fetch(`http://127.0.0.1:${port + 1}${p}`);
            if (res.ok) return await res.json();
          } catch {
            /* not up yet */
          }
          await Bun.sleep(100);
        }
        throw new Error("nats-server did not answer");
      };
      const s = await readLiveStoreStatus(getJson);
      expect(s.state).toBe("up");
      expect(s.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(s.buckets).toEqual([]);
    } finally {
      proc.kill();
    }
  },
);
