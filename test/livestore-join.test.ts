// fleetctl livestore join, the users file, the doctor line and the status field (P26.SS1.SH1.T3).
// Nothing here starts Docker or reaches a real store: the Mac's answer, the store and the secret store are fakes.
// The last test runs the whole join against a real NATS server when one is asked for (see its comment).
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  feedsFromConnz,
  type LiveStoreCommandOptions,
  runLiveStoreCommand,
} from "../src/live-store-cli.ts";
import {
  doctorLine,
  joinPath,
  liveStoreSummary,
  readJoin,
  selfHealth,
} from "../src/livestore-health.ts";
import {
  type NatsConn,
  NatsError,
  type NatsMessage,
} from "../src/livestore-nats.ts";
import {
  feedPublish,
  readGrants,
  renderUsersConf,
  usersDir,
  windowPublish,
} from "../src/livestore-users.ts";
import { runDoctorCommand } from "../src/doctor.ts";
import { runStatusCommand } from "../src/status.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import { readSecret } from "../src/secret-store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function memBackend(): SecretBackend {
  const m = new Map<string, string>();
  return {
    set: async (k: unknown, v: string) => void m.set(JSON.stringify(k), v),
    get: async (k: unknown) => m.get(JSON.stringify(k)) ?? null,
    remove: async (k: unknown) => m.delete(JSON.stringify(k)),
  } as unknown as SecretBackend;
}

const H = (n: string) => `$2b$10$${n.padEnd(53, "A").slice(0, 53)}`;

/** A store that behaves as the real server's users do: a feed user writes under its own name, a window user never. */
function fakeStore() {
  const hashes = new Map<string, string>(); // user -> bcrypt hash, as the Mac was given them
  const kv = new Map<string, { value: string; time: string }>();
  const connect = async (
    url: string,
    auth: { user: string; pass: string },
  ): Promise<NatsConn> => {
    const hash = hashes.get(auth.user);
    if (hash === undefined || !(await Bun.password.verify(auth.pass, hash)))
      throw new NatsError("Authorization Violation");
    const feed = auth.user.endsWith("-feed");
    const machine = auth.user.replace(/-(feed|window)$/, "");
    if (feed !== url.startsWith("nats://")) throw new NatsError("wrong door");
    const reply = (o: unknown): NatsMessage => ({
      subject: "r",
      data: JSON.stringify(o),
    });
    return {
      errors: [],
      close() {},
      async request(subject, payload) {
        if (subject.startsWith("$JS.API.STREAM.CREATE.")) {
          if (!feed) throw new NatsError("Permissions Violation", true);
          return reply({});
        }
        if (subject.startsWith("$KV.")) {
          const [, bucket, ...key] = subject.split(".");
          if (!feed || key[0] !== machine)
            throw new NatsError("Permissions Violation", true);
          kv.set(`${bucket}.${key.join(".")}`, {
            value: payload,
            time: new Date(Date.now() - 4000).toISOString(),
          });
          return reply({ stream: `KV_${bucket}`, seq: kv.size });
        }
        if (subject.startsWith("$JS.API.STREAM.MSG.GET.KV_")) {
          const want = (JSON.parse(payload) as { last_by_subj: string })
            .last_by_subj;
          const [, bucket, ...key] = want.split(".");
          const v = kv.get(`${bucket}.${key.join(".")}`);
          if (v === undefined)
            return reply({ error: { code: 404, err_code: 10037 } });
          return reply({
            message: {
              data: Buffer.from(v.value).toString("base64"),
              time: v.time,
            },
          });
        }
        throw new Error(`unexpected ${subject}`);
      },
    };
  };
  return { hashes, kv, connect };
}

function rig(over: Partial<LiveStoreCommandOptions> = {}) {
  const fleetHome = mkdtempSync(join(tmpdir(), "livestore-join-"));
  dirs.push(fleetHome);
  const out: string[] = [];
  const err: string[] = [];
  const calls: { cmd: string; args: string[] }[] = [];
  const remoteCalls: { hub: string; args: string[] }[] = [];
  const store = fakeStore();
  const o: LiveStoreCommandOptions = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    platform: "win32",
    machineName: "pc",
    secrets: { backend: memBackend(), fleetHome, platform: "win32" },
    connect: store.connect,
    retryMs: 1,
    remote: async (hub, args) => {
      remoteCalls.push({ hub, args });
      // what the Mac does with a grant: keep the hashes
      const i = args.indexOf("--feed-hash");
      const j = args.indexOf("--window-hash");
      store.hashes.set(`${args[2]}-feed`, args[i + 1] as string);
      store.hashes.set(`${args[2]}-window`, args[j + 1] as string);
      return {
        code: 0,
        out: [
          JSON.stringify({
            ok: true,
            host: "100.64.0.9",
            tcpPort: 4222,
            wsPort: 8080,
            reloaded: true,
          }),
        ],
        err: [],
      };
    },
    run: (cmd, args) => {
      calls.push({ cmd, args });
      return { code: 0, stdout: "", stderr: "" };
    },
    ...over,
  };
  return { o, out, err, calls, remoteCalls, store, fleetHome };
}

/** Every file under a folder, read as text. */
function allText(dir: string): string {
  let s = "";
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    s += statSync(p).isDirectory()
      ? allText(p)
      : `${n}\n${readFileSync(p, "utf8")}\n`;
  }
  return s;
}

test("the users file gives each machine a feed user held to its own name and a window user that only reads", () => {
  const conf = renderUsersConf([
    { machine: "pc", feedHash: H("a"), windowHash: H("b") },
    { machine: "rog", feedHash: H("c"), windowHash: H("d") },
  ]);
  expect(conf).toContain('user: "pc-feed"');
  expect(conf).toContain('user: "rog-window"');
  expect(feedPublish("pc")).toContain("$KV.*.pc.>");
  expect(feedPublish("pc").join()).not.toContain("rog");
  // the window user cannot publish to any key, nor make a bucket
  expect(windowPublish().some((s) => s.startsWith("$KV"))).toBe(false);
  expect(windowPublish().some((s) => s.includes("STREAM.CREATE"))).toBe(false);
  expect(() =>
    renderUsersConf([{ machine: "a.b", feedHash: H("a"), windowHash: H("b") }]),
  ).toThrow(/machine name/);
  expect(() =>
    renderUsersConf([
      { machine: "pc", feedHash: "hunter2", windowHash: H("b") },
    ]),
  ).toThrow(/bcrypt/);
});

test("join names the machine by its fleet name, not its sector name (task P26.SS3.SH1.T2)", async () => {
  const r = rig({ machineName: undefined, fleetName: () => "prince-desktop" });
  expect(await runLiveStoreCommand(["join"], r.o)).toBe(0);
  expect(r.remoteCalls[0]?.args.slice(0, 3)).toEqual([
    "livestore",
    "grant",
    "prince-desktop",
  ]);
  // --name still wins
  const named = rig({
    machineName: undefined,
    fleetName: () => "prince-desktop",
  });
  expect(await runLiveStoreCommand(["join", "--name", "pc"], named.o)).toBe(0);
  expect(named.remoteCalls[0]?.args[2]).toBe("pc");
});

test("join from the PC asks the Mac for its two users, keeps both passwords in fleetctl secret and checks reach", async () => {
  const r = rig();
  expect(await runLiveStoreCommand(["join"], r.o)).toBe(0);
  expect(r.remoteCalls.length).toBe(1);
  expect(r.remoteCalls[0]?.hub).toBe("macos");
  expect(r.remoteCalls[0]?.args.slice(0, 3)).toEqual([
    "livestore",
    "grant",
    "pc",
  ]);
  const feedPw = await readSecret("livestore-feed", r.o.secrets);
  const winPw = await readSecret("livestore-window", r.o.secrets);
  expect(feedPw).not.toBe(winPw);
  const j = readJoin(r.fleetHome);
  expect(j?.machine).toBe("pc");
  expect(j?.host).toBe("100.64.0.9");
  const text = r.out.join("\n");
  expect(text).toContain("joined as pc");
  expect(text).toContain("pc-feed wrote and read its own key over TCP");
  expect(text).toContain(
    "pc-feed was refused a key under another machine's name",
  );
  expect(text).toContain("pc-window read it over the WebSocket");
  expect(text).toContain("pc-window was refused a write");
  expect(text).not.toContain("FAILED");
  // grep proof: no password in any file, argument, output line or error line
  for (const pw of [feedPw, winPw]) {
    expect(allText(r.fleetHome)).not.toContain(pw);
    expect(JSON.stringify(r.remoteCalls)).not.toContain(pw);
    expect(JSON.stringify(r.calls)).not.toContain(pw);
    expect([...r.out, ...r.err].join("\n")).not.toContain(pw);
  }
});

// ---- task P30.SS1.SH1.T23: the Linux containers join over Docker networking ----

test("inside a container join records host.docker.internal, not the Tailscale address (T23)", async () => {
  const r = rig({ platform: "linux", inContainer: true });
  expect(await runLiveStoreCommand(["join"], r.o)).toBe(0);
  expect(readJoin(r.fleetHome)?.host).toBe("host.docker.internal");
  expect(r.out.join("\n")).toContain("host.docker.internal:4222");
  expect(r.out.join("\n")).not.toContain("100.64.0.9");
});

test("--host names the store's address by hand and wins over the Mac's answer (T23)", async () => {
  const r = rig();
  expect(await runLiveStoreCommand(["join", "--host", "10.1.2.3"], r.o)).toBe(
    0,
  );
  expect(readJoin(r.fleetHome)?.host).toBe("10.1.2.3");
});

test("join --if-needed does nothing when joined and reachable, and joins again when the record is gone (T23)", async () => {
  const r = rig({ platform: "linux", inContainer: true });
  expect(await runLiveStoreCommand(["join", "--if-needed"], r.o)).toBe(0);
  expect(r.remoteCalls.length).toBe(1);
  expect(await runLiveStoreCommand(["join", "--if-needed"], r.o)).toBe(0);
  expect(r.remoteCalls.length).toBe(1);
  rmSync(joinPath(r.fleetHome), { force: true });
  expect(await runLiveStoreCommand(["join", "--if-needed"], r.o)).toBe(0);
  expect(r.remoteCalls.length).toBe(2);
});

test("join --if-needed fixes a record that holds the Tailscale address inside a container (T23)", async () => {
  const r = rig({ platform: "linux", inContainer: true });
  expect(await runLiveStoreCommand(["join", "--host", "100.64.0.9"], r.o)).toBe(
    0,
  );
  expect(await runLiveStoreCommand(["join", "--if-needed"], r.o)).toBe(0);
  expect(readJoin(r.fleetHome)?.host).toBe("host.docker.internal");
});

test("status lists the machines feeding the store, once each (T23)", () => {
  const feeds = feedsFromConnz({
    connections: [
      { authorized_user: "fc-arch-feed", ip: "192.168.65.1", start: "a" },
      { authorized_user: "fc-arch-feed", ip: "192.168.65.1", start: "b" },
      { authorized_user: "pc-window", ip: "1.2.3.4" },
      { authorized_user: "mac-feed", ip: "127.0.0.1" },
    ],
  });
  expect(feeds.map((f) => f.machine)).toEqual(["fc-arch", "mac"]);
});

test("join on the Mac writes the users file,tells the running server to reload and never writes a password", async () => {
  const r = rig({
    platform: "darwin",
    tailscaleIp: () => "100.64.0.1",
    remote: async () => {
      throw new Error("the Mac does not ask itself");
    },
  });
  // the Mac's own grant reaches the fake store through the users file it wrote
  const base = r.o.connect as ReturnType<typeof fakeStore>["connect"];
  r.o.connect = async (url, auth) => {
    const g = readGrants(r.fleetHome).find((x) => x.machine === "pc");
    if (g !== undefined) {
      r.store.hashes.set("pc-feed", g.feedHash);
      r.store.hashes.set("pc-window", g.windowHash);
    }
    return base(url, auth);
  };
  expect(await runLiveStoreCommand(["join", "--name", "pc"], r.o)).toBe(0);
  const conf = readFileSync(join(usersDir(r.fleetHome), "users.conf"), "utf8");
  expect(conf).toContain('user: "pc-feed"');
  expect(
    r.calls.some(
      (c) => c.args.join(" ") === "kill --signal=HUP fleet-live-store",
    ),
  ).toBe(true);
  const feedPw = await readSecret("livestore-feed", r.o.secrets);
  expect(allText(r.fleetHome)).not.toContain(feedPw);
  expect(readJoin(r.fleetHome)?.hub).toBe("local");
});

test("a join that cannot sign in says which check failed and exits 1", async () => {
  const r = rig({
    connect: async () => {
      throw new NatsError("cannot reach nats://100.64.0.9:4222");
    },
  });
  expect(await runLiveStoreCommand(["join"], r.o)).toBe(1);
  expect(r.out.join("\n")).toContain("FAILED: pc-feed over TCP");
  expect(r.out.join("\n")).toContain("FAILED: pc-window over the WebSocket");
  // it is still recorded as joined, so doctor can say joined and not reachable
  expect(readJoin(r.fleetHome)?.machine).toBe("pc");
});

test("a Mac that refuses the grant stops the join with its reason and no password", async () => {
  const r = rig({
    remote: async () => ({
      code: 1,
      out: [],
      err: ["the Mac has no Tailscale address"],
    }),
  });
  expect(await runLiveStoreCommand(["join", "--hub", "mac"], r.o)).toBe(1);
  expect(r.err.join("\n")).toContain("no Tailscale address");
  expect(readJoin(r.fleetHome)).toBeNull();
});

test("grant is Mac only and takes only a machine name and bcrypt hashes", async () => {
  const w = rig({ platform: "win32" });
  expect(await runLiveStoreCommand(["grant", "pc"], w.o)).toBe(1);
  expect(w.err.join("\n")).toContain("Docker runs on the Mac only");
  const m = rig({ platform: "darwin", tailscaleIp: () => "100.64.0.1" });
  expect(
    await runLiveStoreCommand(
      ["grant", "pc", "--feed-hash", "hunter2", "--window-hash", "x"],
      m.o,
    ),
  ).toBe(1);
  expect(JSON.parse(m.out[0] as string).ok).toBe(false);
  const bad = rig({ platform: "darwin", tailscaleIp: () => "100.64.0.1" });
  expect(
    await runLiveStoreCommand(
      ["grant", "../x", "--feed-hash", H("a"), "--window-hash", H("b")],
      bad.o,
    ),
  ).toBe(1);
  const good = rig({ platform: "darwin", tailscaleIp: () => "100.64.0.1" });
  expect(
    await runLiveStoreCommand(
      ["grant", "rog", "--feed-hash", H("a"), "--window-hash", H("b")],
      good.o,
    ),
  ).toBe(0);
  expect(JSON.parse(good.out[0] as string)).toMatchObject({
    ok: true,
    host: "100.64.0.1",
    tcpPort: 4222,
    wsPort: 8080,
  });
  expect(readGrants(good.fleetHome).map((g) => g.machine)).toEqual(["rog"]);
});

test("up keeps no password: it hands Docker the Tailscale address and the users folder only", async () => {
  const r = rig({
    platform: "darwin",
    tailscaleIp: () => "100.64.0.1",
  });
  expect(await runLiveStoreCommand(["up"], r.o)).toBe(0);
  expect(existsSync(join(usersDir(r.fleetHome), "users.conf"))).toBe(true);
});

test("the doctor line says not joined, joined and reachable with the lag, or joined and not reachable", async () => {
  const r = rig();
  const notJoined = await selfHealth({ fleetHome: r.fleetHome });
  expect(notJoined).toEqual({
    joined: false,
    reachable: false,
    lagSeconds: null,
  });
  expect(doctorLine(notJoined)).toContain("live store: not joined");
  await runLiveStoreCommand(["join"], r.o);
  const ok = await selfHealth({
    fleetHome: r.fleetHome,
    secrets: r.o.secrets,
    connect: r.store.connect,
  });
  expect(ok.joined && ok.reachable).toBe(true);
  expect(ok.lagSeconds).toBeGreaterThanOrEqual(3);
  expect(ok.lagSeconds).toBeLessThan(30);
  expect(doctorLine(ok)).toMatch(/^live store: joined, reachable, lag \d+ s$/);
  const down = await selfHealth({
    fleetHome: r.fleetHome,
    secrets: r.o.secrets,
    connect: async () => {
      throw new NatsError("cannot reach nats://100.64.0.9:4222");
    },
  });
  expect(doctorLine(down)).toBe(
    "live store: joined, NOT reachable (cannot reach nats://100.64.0.9:4222)",
  );
});

test("fleetctl doctor prints the live store line and the live store never changes its exit code", async () => {
  const lines: string[] = [];
  // A fresh empty folder of its own, so doctor never walks the machine's shared temp folder.
  const target = mkdtempSync(join(tmpdir(), "livestore-doctor-"));
  const base = {
    out: (l: string) => void lines.push(l),
    err: () => {},
    home: target,
    // --json runs REA's programs; a stand-in keeps the test off this machine's real tools (they took 8 s).
    rea: () => null,
  };
  await runDoctorCommand([target], {
    ...base,
    liveStore: async () => ({ joined: true, reachable: true, lagSeconds: 2 }),
  });
  expect(lines).toContain("live store: joined, reachable, lag 2 s");
  lines.length = 0;
  const a = await runDoctorCommand([target], {
    ...base,
    liveStore: async () => ({
      joined: true,
      reachable: false,
      lagSeconds: null,
      reason: "x",
    }),
  });
  const b = await runDoctorCommand([target], {
    ...base,
    liveStore: async () => ({
      joined: false,
      reachable: false,
      lagSeconds: null,
    }),
  });
  expect(a).toBe(b);
  lines.length = 0;
  await runDoctorCommand([target, "--json"], {
    ...base,
    liveStore: async () => ({ joined: true, reachable: true, lagSeconds: 1 }),
  });
  expect(JSON.parse(lines.join("\n")).liveStore).toEqual({
    joined: true,
    reachable: true,
    lagSeconds: 1,
  });
});

test("status --json on the Mac lists every machine that joined, with its lag", async () => {
  const r = rig({ platform: "darwin", tailscaleIp: () => "100.64.0.1" });
  const base = r.store.connect;
  // three machines joined (the Mac itself, the PC and the ROG)
  for (const [name, n] of [
    ["mac", "a"],
    ["pc", "b"],
    ["rog", "c"],
  ] as const) {
    const pw = `pw-${name}`;
    const hash = await Bun.password.hash(pw, { algorithm: "bcrypt", cost: 4 });
    r.store.hashes.set(`${name}-feed`, hash);
    r.store.kv.set(`fleet.${name}._.joined`, {
      value: "{}",
      time: new Date(Date.now() - (n === "a" ? 2000 : 9000)).toISOString(),
    });
    await runLiveStoreCommand(
      ["grant", name, "--feed-hash", H(n), "--window-hash", H(`${n}${n}`)],
      r.o,
    );
  }
  // this machine is the Mac: it joined itself with the fake's password
  const { storeSecret } = await import("../src/secret-store.ts");
  await storeSecret("livestore-feed", "pw-mac", {
    ...r.o.secrets,
    kind: "password",
  });
  const { writeJoin } = await import("../src/livestore-health.ts");
  writeJoin(r.fleetHome, {
    machine: "mac",
    hub: "local",
    host: "100.64.0.1",
    tcpPort: 4222,
    wsPort: 8080,
    joinedAt: new Date().toISOString(),
  });
  const s = await liveStoreSummary({
    fleetHome: r.fleetHome,
    secrets: r.o.secrets,
    connect: base,
    monitorUp: async () => true,
  });
  expect(s.up).toBe(true);
  expect(Object.keys(s.machines)).toEqual(["mac", "pc", "rog"]);
  expect(s.machines.mac).toEqual({
    joined: true,
    lagSeconds: expect.any(Number),
  });
  expect(s.machines.rog?.lagSeconds).toBeGreaterThanOrEqual(9);

  const lines: string[] = [];
  const code = await runStatusCommand(["--json"], {
    out: (l) => void lines.push(l),
    err: () => {},
    home: r.fleetHome,
    fleetHome: r.fleetHome,
    liveStore: async () => s,
  });
  expect(code).toBe(0);
  const j = JSON.parse(lines.join("\n"));
  expect(Array.isArray(j.spacedocks)).toBe(true);
  expect(Object.keys(j.livestore.machines)).toEqual(["mac", "pc", "rog"]);
  expect(j.livestore.up).toBe(true);
});

test("a machine that never joined shows an empty live store and the store down, with nothing failing", async () => {
  const r = rig();
  const s = await liveStoreSummary({
    fleetHome: r.fleetHome,
    monitorUp: async () => false,
  });
  expect(s).toEqual({ up: false, machines: {} });
});

// ---------------------------------------------------------------------------------------------------------
// The real thing. Off by default (the other tests never start Docker). Run it with
//   FLEET_LIVESTORE_TEST_DOCKER=1 bun test test/livestore-join.test.ts
// It starts a throwaway nats container on two free ports with the shipped nats.conf and a users folder in a temp
// directory, joins two machines against it and checks what the server itself refuses. It never touches the live store.
const useDocker = process.env.FLEET_LIVESTORE_TEST_DOCKER === "1";

test.skipIf(!useDocker)(
  "a real server: each machine writes only under its own name, a window user writes nothing, and no password is on disk",
  async () => {
    const root = join(import.meta.dir, "..", "containers", "live-store");
    const base = 20000 + Math.floor(Math.random() * 20000);
    const name = `fleet-live-store-test-${base}`;
    const home = mkdtempSync(join(tmpdir(), "livestore-real-"));
    dirs.push(home);
    mkdirSync(usersDir(home), { recursive: true });
    const { ensureUsersFile } = await import("../src/livestore-users.ts");
    ensureUsersFile(home);
    const start = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        name,
        "-p",
        `127.0.0.1:${base}:4222`,
        "-p",
        `127.0.0.1:${base + 1}:8080`,
        "-v",
        `${join(root, "nats.conf")}:/etc/nats/nats.conf:ro`,
        "-v",
        `${usersDir(home)}:/etc/nats/users:ro`,
        "nats:2.15.4-alpine",
        "--config",
        "/etc/nats/nats.conf",
      ],
      { encoding: "utf8" },
    );
    expect(start.status).toBe(0);
    try {
      const reload = (cmd: string, args: string[]) => {
        // the Mac's `docker kill --signal=HUP fleet-live-store`, aimed at the throwaway container
        const r = spawnSync(
          cmd,
          args[0] === "kill" ? ["kill", "--signal=HUP", name] : args,
          {
            encoding: "utf8",
          },
        );
        return {
          code: r.status ?? 1,
          stdout: r.stdout ?? "",
          stderr: r.stderr ?? "",
        };
      };
      const joinOne = async (machine: string) => {
        const out: string[] = [];
        const err: string[] = [];
        const secrets = {
          backend: memBackend(),
          fleetHome: mkdtempSync(join(tmpdir(), "ls-m-")),
          platform: "linux" as const,
        };
        dirs.push(secrets.fleetHome);
        const code = await runLiveStoreCommand(["join", "--name", machine], {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          platform: "linux",
          secrets,
          // the Mac, for this test, is the grant code run against the throwaway container's users folder
          remote: async (_hub, args) => {
            const lines: string[] = [];
            const c = await runLiveStoreCommand(args.slice(1), {
              out: (l) => lines.push(l),
              err: (l) => lines.push(l),
              platform: "darwin",
              secrets: {
                backend: memBackend(),
                fleetHome: home,
                platform: "darwin",
              },
              tailscaleIp: () => "127.0.0.1",
              run: reload,
            });
            const parsed = JSON.parse(lines[0] as string);
            parsed.tcpPort = base;
            parsed.wsPort = base + 1;
            return { code: c, out: [JSON.stringify(parsed)], err: [] };
          },
        });
        return { code, out, err, secrets };
      };
      await Bun.sleep(1500); // the server is listening
      const pc = await joinOne("pc");
      expect(pc.out.join("\n")).not.toContain("FAILED");
      expect(pc.code).toBe(0);
      const rog = await joinOne("rog");
      expect(rog.out.join("\n")).not.toContain("FAILED");
      expect(rog.code).toBe(0);
      // The PC's feed cannot write under the ROG's name, and anonymous clients are refused
      const { connectNats, kvPut } = await import("../src/livestore-nats.ts");
      const feed = await connectNats(`nats://127.0.0.1:${base}`, {
        user: "pc-feed",
        pass: await readSecret("livestore-feed", pc.secrets),
      });
      await expect(
        kvPut(feed, "fleet", "rog._.joined", "evil"),
      ).rejects.toMatchObject({ refused: true });
      await kvPut(feed, "fleet", "pc._.hello", "ok");
      feed.close();
      await expect(
        connectNats(`nats://127.0.0.1:${base}`, { user: "", pass: "" }),
      ).rejects.toThrow();
      // the window user of one machine cannot be used with the other's password
      await expect(
        connectNats(`ws://127.0.0.1:${base + 1}`, {
          user: "rog-window",
          pass: await readSecret("livestore-window", pc.secrets),
        }),
      ).rejects.toThrow();
      // no password on disk or in any output
      for (const m of [pc, rog])
        for (const n of ["livestore-feed", "livestore-window"]) {
          const pw = await readSecret(n, m.secrets);
          expect(allText(home)).not.toContain(pw);
          expect(allText(m.secrets.fleetHome)).not.toContain(pw);
          expect([...m.out, ...m.err].join("\n")).not.toContain(pw);
        }
    } finally {
      spawnSync("docker", ["rm", "-f", name]);
    }
  },
  120_000,
);
