// Plan task 114: StarFleet Command in any Sector, access checks and transport. A
// fake service (test/fixtures/fake-starfleet.ts) obeys the same settings file the
// real one reads; the forwarded port is carried by a small forwarder that a
// scripted core starts where it is asked for `ssh -L`, so no sshd is needed. The
// same command on macOS and Windows: bun test test/route-access.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer as createNet, type Server } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { checkHealth, resolveRoute, runRouteCommand } from "../src/route.ts";
import {
  ENV,
  hardenDataFolder,
  parseEnv,
  restrictToOwner,
  windowsWhoami,
} from "../src/route-access.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import { storeSecret } from "../src/secret-store.ts";

setDefaultTimeout(60_000);
const FAKE = join(import.meta.dir, "fixtures", "fake-starfleet.ts");
const SHIP_KEY = "sk-test-ship-key-0001";
let tmp: string;
const kids: ChildProcess[] = [];
const servers: Server[] = [];
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "fc-ra-"));
});
afterAll(() => {
  for (const k of kids) k.kill();
  for (const s of servers) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createNet();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function startFake(env: Record<string, string>): Promise<number> {
  const port = await freePort();
  // Fedora and Rocky login shells export HOSTNAME (the machine name); a service
  // started by `route start` never inherits it, so neither does the stand-in.
  const { HOSTNAME: _inherited, ...inherited } = process.env;
  const kid = spawn(process.execPath, [FAKE, String(port)], {
    env: { ...inherited, ...env },
    stdio: "ignore",
  });
  kids.push(kid);
  for (let i = 0; i < 100; i++) {
    if (
      (await checkHealth(`http://127.0.0.1:${port}`, { timeoutMs: 300 }))
        .reachable
    )
      return port;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the fake service did not start");
}

function settings(home: string, s: Record<string, unknown>) {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ fleet_name: "mine", ...s }),
  );
}

function memoryBackend(): SecretBackend {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(JSON.stringify(k)) ?? null,
    set: async (k, v) => {
      m.set(JSON.stringify(k), v);
    },
    remove: async (k) => m.delete(JSON.stringify(k)),
  };
}

/** A scripted core: `ssh -L a:host:b target` starts a forwarder from a to b. */
function scriptedCore() {
  const terminals: {
    address: string;
    labels: Record<string, string>;
    state: string;
  }[] = [];
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const connectCore = async () =>
    ({
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "hello") return { generation: 1 };
        if (method === "machine.list")
          return {
            machines: [{ name: "other", target: "admin@other.example" }],
          };
        if (method === "terminal.list") return { terminals: [...terminals] };
        if (method === "terminal.get") return terminals[0];
        if (method === "terminal.run") {
          const argv = params.argv as string[];
          const spec = argv[argv.indexOf("-L") + 1] as string;
          const [, lport, , rport] = spec.split(":");
          const srv = createNet((c) => {
            const up = connect({ host: "127.0.0.1", port: Number(rport) });
            c.pipe(up);
            up.pipe(c);
            c.on("error", () => up.destroy());
            up.on("error", () => c.destroy());
          });
          await new Promise<void>((r) =>
            srv.listen(Number(lport), "127.0.0.1", r),
          );
          servers.push(srv);
          const t = {
            address: `t${terminals.length + 1}`,
            labels: params.labels as Record<string, string>,
            state: "running",
          };
          terminals.push(t);
          return { address: t.address };
        }
        throw new Error(`unexpected ${method}`);
      },
      close() {},
    }) as never;
  return { connectCore, calls, terminals };
}

async function route(
  args: string[],
  home: string,
  extra: Record<string, unknown> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRouteCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    home,
    env: { FLEET_HOME: home, PATH: "" },
    ...extra,
  });
  return { code, out, err };
}

describe("the fleet's own StarFleet Command", () => {
  test("requests succeed, the transport is loopback and nothing listens beyond it", async () => {
    const home = join(tmp, "own");
    settings(home, {});
    const port = await startFake({});
    const r = await route(
      ["status", "--json", "--url", `http://127.0.0.1:${port}`],
      home,
      {
        dataDir: join(tmp, "no-data"),
      },
    );
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out[0] as string);
    expect(body.transport).toBe("loopback");
    expect(["macos", "windows", "mine"]).toContain(body.sector);
    expect(body.listens_beyond_loopback).not.toBe(true);
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`);
    expect(res.status).toBe(200);
    // Without access checks the service says so.
    expect(body.access.api_key.on).toBe(false);
    expect(body.access.dashboard_password.on).toBe(false);
  });

  test("route use own writes the setting and clears a shared one", async () => {
    const home = join(tmp, "use-own");
    settings(home, {
      starfleet_command_sector: "other",
      starfleet_command_transport: "listen",
      starfleet_command: "http://other.example:20128",
    });
    const r = await route(["use", "own", "--json"], home);
    expect(r.code).toBe(0);
    const s = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
    expect(s.starfleet_command).toBeNull();
    expect(s.starfleet_command_sector).toBeUndefined();
    expect(resolveRoute({ env: { FLEET_HOME: home } }).transport).toBe(
      "loopback",
    );
  });
});

describe("a shared StarFleet Command", () => {
  test("the default transport is the ssh forward; listen is chosen explicitly", async () => {
    const home = join(tmp, "use-shared");
    settings(home, {});
    expect((await route(["use", "other", "--json"], home)).code).toBe(0);
    expect(resolveRoute({ env: { FLEET_HOME: home } })).toMatchObject({
      transport: "ssh",
      sector: "other",
    });
    const bad = await route(["use", "other", "--transport", "listen"], home);
    expect(bad.code).toBe(1);
    const loop = await route(
      ["use", "other", "--transport", "listen", "--url", "http://127.0.0.1:1"],
      home,
    );
    expect(loop.code).toBe(1);
    const ok = await route(
      [
        "use",
        "other",
        "--transport",
        "listen",
        "--url",
        "http://10.0.0.5:20128",
      ],
      home,
    );
    expect(ok.code).toBe(0);
    expect(resolveRoute({ env: { FLEET_HOME: home } }).transport).toBe(
      "listen",
    );
    const wrong = await route(
      ["use", "other", "--url", "http://10.0.0.5:20128"],
      home,
    );
    expect(wrong.code).toBe(1);
  });

  test("harden turns the four checks on, keeps strong secrets and holds no value in its output", async () => {
    const data = join(tmp, "data-h");
    mkdirSync(data);
    writeFileSync(join(data, ".env"), "OTHER=keep\nINITIAL_PASSWORD=123456\n");
    const r = await route(["harden", "--data-dir", data, "--json"], tmp);
    expect(r.code).toBe(0);
    const env = parseEnv(readFileSync(join(data, ".env"), "utf8"));
    expect(env.OTHER).toBe("keep");
    expect(env[ENV.requireKey]).toBe("true");
    expect(env[ENV.mcpScopes]).toBe("true");
    expect(env[ENV.password]).not.toBe("123456");
    expect(env[ENV.jwtSecret]).not.toBe(env[ENV.apiKeySecret]);
    expect(env[ENV.bind]).toBe("127.0.0.1");
    for (const v of [ENV.password, ENV.jwtSecret, ENV.apiKeySecret])
      expect(r.out.join("\n")).not.toContain(env[v] as string);
    // A second run keeps what is strong.
    const again = hardenDataFolder(data);
    expect(again.set).toEqual([]);
    const rotated = hardenDataFolder(data, { rotate: true });
    expect(rotated.set).toContain(ENV.jwtSecret);
    expect(
      parseEnv(readFileSync(join(data, ".env"), "utf8"))[ENV.jwtSecret],
    ).not.toBe(env[ENV.jwtSecret]);
  });

  test("start for other Sectors refuses until the checks are on", async () => {
    const data = join(tmp, "data-s");
    mkdirSync(data);
    const refused = await route(["start", "--shared"], tmp, { dataDir: data });
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("route harden");
    const on = await route(["start", "--on", "other", "--shared"], tmp, {
      dataDir: data,
    });
    expect(on.code).toBe(1);
  });

  test("a shared start binds where route harden wrote it, not the core's HOSTNAME", async () => {
    const data = join(tmp, "data-b");
    mkdirSync(data);
    hardenDataFolder(data, { listen: "0.0.0.0" });
    const runs: Record<string, unknown>[] = [];
    const connect = async () =>
      ({
        request: async (method: string, params: Record<string, unknown>) => {
          if (method === "hello") return { generation: 1 };
          if (method === "terminal.list") return { terminals: [] };
          if (method === "terminal.run") {
            runs.push(params);
            return { address: `t${runs.length}` };
          }
          throw new Error(`unexpected ${method}`);
        },
        close() {},
      }) as never;
    const o = { dataDir: data, connect, startWaitMs: 0 };
    const shared = await route(
      ["start", "--shared", "--program", "omni-x"],
      tmp,
      o,
    );
    expect(shared.code).toBe(0);
    expect(runs[0]?.env).toEqual({ HOSTNAME: "0.0.0.0" });
    // --listen names the address for this start.
    await route(
      ["start", "--listen", "10.0.0.5", "--program", "omni-x"],
      tmp,
      o,
    );
    expect(runs[1]?.env).toEqual({ HOSTNAME: "10.0.0.5" });
  });

  test("through the ssh forward a valid key succeeds, no key is refused, the default password is refused", async () => {
    const data = join(tmp, "data-f");
    mkdirSync(data);
    hardenDataFolder(data, {});
    const port = await startFake({ DATA_DIR: data, API_KEYS: SHIP_KEY });
    const home = join(tmp, "fwd");
    settings(home, {
      starfleet_command: `http://127.0.0.1:${port}`,
      starfleet_command_sector: "other",
      starfleet_command_transport: "ssh",
    });
    const backend = memoryBackend();
    await storeSecret("starfleet-ship-key", SHIP_KEY, {
      home,
      env: { FLEET_HOME: home },
      backend,
      agent: "fleet",
    });
    const core = scriptedCore();
    const o = { connect: core.connectCore };
    // No forwarded port yet: status says so and does not guess.
    const none = await route(["status", "--json"], home, o);
    expect(none.code).toBe(1);
    expect(JSON.parse(none.out[0] as string).transport).toBe("ssh");
    // Open it: an ssh forward to the Sector's own destination, kept in the core.
    const t = await route(["tunnel", "--json"], home, o);
    expect(t.code).toBe(0);
    const run = core.calls.find((c) => c.method === "terminal.run");
    const argv = run?.params.argv as string[];
    expect(argv[0]).toBe("ssh");
    expect(argv).toContain("admin@other.example");
    expect(argv.join(" ")).not.toContain(SHIP_KEY);
    const again = await route(["tunnel", "--json"], home, o);
    expect(JSON.parse(again.out[0] as string).reused).toBe(true);
    const r = await route(["status", "--json"], home, {
      ...o,
      secrets: { backend },
    });
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out[0] as string);
    expect(body).toMatchObject({
      reachable: true,
      sector: "other",
      transport: "ssh",
      key_accepted: true,
      listens_beyond_loopback: null,
    });
    expect(body.url).not.toBe(`http://127.0.0.1:${port}`);
    expect(body.access.api_key.on).toBe(true);
    expect(body.access.dashboard_password.on).toBe(true);
    expect(body.access_checks_on).toBe(false); // the other two are the Sector's own to report
    expect(r.out.join("\n")).not.toContain(SHIP_KEY);
    // The same requests by hand, through the forward.
    const nokey = await fetch(`${body.url}/v1/models`);
    expect(nokey.status).toBe(401);
    const good = await fetch(`${body.url}/v1/models`, {
      headers: { authorization: `Bearer ${SHIP_KEY}` },
    });
    expect(good.status).toBe(200);
    const login = await fetch(`${body.url}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({ password: "123456" }),
    });
    expect(login.status).toBe(401);
    // Closing the forward.
    const stop = await route(["tunnel", "stop"], home, {
      connect: async () =>
        ({
          request: async (m: string) =>
            m === "hello"
              ? { generation: 1 }
              : m === "terminal.list"
                ? { terminals: [] }
                : {},
          close() {},
        }) as never,
    });
    expect(stop.code).toBe(0);
  });

  test("through a listening address the same checks hold with no core involved", async () => {
    const data = join(tmp, "data-l");
    mkdirSync(data);
    hardenDataFolder(data, { listen: "127.0.0.1" });
    const port = await startFake({ DATA_DIR: data, API_KEYS: SHIP_KEY });
    const home = join(tmp, "listen");
    settings(home, {
      starfleet_command: `http://127.0.0.1:${port}`,
      starfleet_command_sector: "other",
      starfleet_command_transport: "listen",
    });
    const r = await route(["status", "--json"], home);
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out[0] as string);
    expect(body).toMatchObject({
      transport: "listen",
      sector: "other",
      tunnel: null,
    });
    expect(body.access.api_key.on).toBe(true);
    expect(body.access.dashboard_password.on).toBe(true);
  });

  test("a service with the checks off is reported as off", async () => {
    const port = await startFake({});
    const home = join(tmp, "listen-off");
    settings(home, {
      starfleet_command: `http://127.0.0.1:${port}`,
      starfleet_command_sector: "other",
      starfleet_command_transport: "listen",
    });
    const body = JSON.parse(
      (await route(["status", "--json"], home)).out[0] as string,
    );
    expect(body.access.api_key.on).toBe(false);
    expect(body.access.dashboard_password.on).toBe(false);
    expect(body.access_checks_on).toBe(false);
  });
});

/** The user's SID and the file's entries as `sid|inherited|rights`, read from Windows. */
function realRights(file: string): { sid: string; entries: string[] } {
  const sid = spawnSync(windowsWhoami(), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
  }).stdout.match(/S-1-[\d-]+/)?.[0];
  if (sid === undefined) throw new Error("this user's number is not known");
  // Started from PowerShell 7, the run's PSModulePath names that one's modules, and Windows PowerShell then cannot
  // load Get-Acl (task P30.SS1.SH1.T97). Without the variable it makes its own.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => k.toLowerCase() !== "psmodulepath",
    ),
  );
  const acl = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      "(Get-Acl -LiteralPath $env:F).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value + '|' + $_.IsInherited + '|' + $_.FileSystemRights }",
    ],
    { encoding: "utf8", env: { ...env, F: file } },
  );
  return { sid, entries: acl.stdout.trim().split(/\r?\n/) };
}

describe("owner-only file (B16)", () => {
  test("on Windows the inherited permissions are removed with icacls", () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-acl-"));
    const calls: [string, string[]][] = [];
    const r = hardenDataFolder(dir, {
      platform: "win32",
      run: (p, a) => void calls.push([p, a]),
    });
    expect(calls.length).toBe(2);
    expect(calls[0]?.[0]).toBe("icacls");
    expect(calls[0]?.[1][0]).toBe(r.file);
    expect(calls[0]?.[1]).toContain("/inheritance:r");
    expect(calls[0]?.[1]).toContain("/grant:r");
    // SYSTEM and Administrators can stay as the file's own entries after that (task P32.SS1.SH2.T43).
    expect(calls[1]).toEqual([
      "icacls",
      [r.file, "/remove:g", "*S-1-5-18", "*S-1-5-32-544"],
    ]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("on Windows an entry that is this user is not taken out", () => {
    const calls: string[][] = [];
    restrictToOwner("f", {
      platform: "win32",
      sid: "S-1-5-18",
      run: (_p, a) => void calls.push(a),
    });
    expect(calls).toEqual([
      ["f", "/inheritance:r", "/grant:r", "*S-1-5-18:(F)"],
      ["f", "/remove:g", "*S-1-5-32-544"],
    ]);
  });

  test.skipIf(process.platform !== "win32")(
    "on Windows a file with its own SYSTEM and Administrators entries ends up its owner's only",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "fc-acl-own-"));
      try {
        const file = join(dir, "made-here.txt");
        writeFileSync(file, "nothing secret\n");
        const g = spawnSync("icacls", [
          file,
          "/grant",
          "*S-1-5-18:(F)",
          "*S-1-5-32-544:(F)",
        ]);
        expect(g.status).toBe(0);
        const before = realRights(file).entries;
        expect(before).toContain("S-1-5-18|False|FullControl");
        expect(before).toContain("S-1-5-32-544|False|FullControl");
        restrictToOwner(file);
        const { sid, entries } = realRights(file);
        expect(entries).toEqual([`${sid}|False|FullControl`]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // Task P30.SS1.SH1.T79: over OpenSSH on the ROG, USERDOMAIN is WORKGROUP, and WORKGROUP\prince names no
  // account, so icacls refused and `route harden` (and every move) failed. The grant names the user's SID.
  test.skipIf(process.platform !== "win32")(
    "on Windows the grant holds when USERDOMAIN names a workgroup, as over ssh",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "fc-acl-ssh-"));
      const was = {
        USERDOMAIN: process.env.USERDOMAIN,
        USERNAME: process.env.USERNAME,
      };
      process.env.USERDOMAIN = "WORKGROUP";
      process.env.USERNAME = userInfo().username.toLowerCase();
      try {
        const r = hardenDataFolder(dir);
        const { sid, entries } = realRights(r.file);
        expect(entries).toEqual([`${sid}|False|FullControl`]);
      } finally {
        for (const [k, v] of Object.entries(was))
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
