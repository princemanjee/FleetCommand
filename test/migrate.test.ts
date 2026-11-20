// Plan task 118: moving StarFleet Command to another Sector. Two stand-in Sectors, "pc"
// and "mac", each with its own fleet home, data folder, secret store and a fake service on
// a local port (test/fixtures/fake-starfleet.ts) that reads the data folder's `.env`. Their
// own steps run in this process (agentOp), and one test sends the same steps through a fake
// core's machine exec to the Sector's own fleetctl entry point. Nothing real is touched. The
// same command on macOS and Windows: bun test test/migrate.test.ts
import { Database } from "bun:sqlite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNet } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { readLedger, ledgerPath } from "../src/ledger.ts";
import {
  type AgentEnv,
  agentOp,
  compareVersions,
  type Endpoint,
  localEndpoint,
  readMigration,
  remoteEndpoint,
  runMigrate,
} from "../src/migrate.ts";
import { addItem } from "../src/plan-store.ts";
import { ENV, hardenDataFolder, readServiceEnv } from "../src/route-access.ts";
import { checkHealth, runRouteCommand } from "../src/route.ts";
import { readRouteWatch } from "../src/route-hold.ts";
import {
  type SecretBackend,
  readSecret,
  storeSecret,
} from "../src/secret-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const FAKE = join(import.meta.dir, "fixtures", "fake-starfleet.ts");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-mg-")));
const kids: ChildProcess[] = [];
afterAll(() => {
  for (const k of kids) k.kill();
  rmSync(base, { recursive: true, force: true });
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

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A commissioned repository with a launched Ship `s1` whose Task `t1` has a berth. */
async function sampleRepo(home: string, name: string): Promise<string> {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome: home } as never);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  await addItem(dir, { level: "task", id: "t1", parent: "s1", title: "T1" });
  await launchShip(dir, "s1", { shipClass: "codex" });
  getBerth(dir, "t1", { ship: "s1" });
  return dir;
}

interface Sector {
  name: string;
  home: string;
  data: string;
  port: number;
  agent: AgentEnv;
  ep: Endpoint;
  procs: ChildProcess[];
  secrets: SecretBackend;
  version: string | null;
  program: boolean;
}

let seq = 0;
async function sector(
  name: string,
  settings: Record<string, unknown>,
  o: { version?: string | null; free?: number } = {},
): Promise<Sector> {
  const root = join(base, `sector${++seq}`);
  const home = join(root, `${name}-home`);
  const data = join(root, `${name}-data`);
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: name,
      memory_alpha_sector: "pc",
      starfleet_command: null,
      ...settings,
    }),
  );
  const port = await freePort();
  const s: Sector = {
    name,
    home,
    data,
    port,
    procs: [],
    secrets: memoryBackend(),
    version: o.version === undefined ? "3.8.0" : o.version,
    program: o.version !== null,
    agent: {} as AgentEnv,
    ep: {} as Endpoint,
  };
  s.agent = {
    home: base,
    env: { FLEET_HOME: home, PATH: "" },
    fleetHome: home,
    dataDir: data,
    names: [name],
    secrets: { backend: s.secrets },
    program: () => ({
      path: s.program ? `${name}-omniroute` : null,
      version: s.program ? s.version : null,
    }),
    freeBytes: () => o.free ?? 10 * 1024 ** 3,
    health: async () =>
      (await checkHealth(`http://127.0.0.1:${port}`, { timeoutMs: 400 }))
        .reachable,
    service: {
      start: async () => {
        const kid = spawn(process.execPath, [FAKE, String(port)], {
          env: { ...process.env, DATA_DIR: data },
          stdio: "ignore",
        });
        kids.push(kid);
        s.procs.push(kid);
      },
      stop: async () => {
        for (const k of s.procs) k.kill();
        s.procs.length = 0;
        for (let i = 0; i < 50; i++) {
          if (!(await (s.agent.health as () => Promise<boolean>)())) return;
          await new Promise((r) => setTimeout(r, 100));
        }
      },
    },
    startWaitSeconds: 20,
  };
  s.ep = localEndpoint(name, s.agent);
  return s;
}

/** Sample data: keys, combos and spend in a SQLite file, a large binary file and a hardened `.env`. */
async function fill(s: Sector, withStorageKey: boolean): Promise<void> {
  mkdirSync(s.data, { recursive: true });
  const db = new Database(join(s.data, "storage.sqlite"));
  db.run("CREATE TABLE api_keys (id TEXT, name TEXT)");
  db.run("CREATE TABLE combos (id TEXT, name TEXT)");
  db.run("CREATE TABLE usage (id INTEGER PRIMARY KEY, key_id TEXT, cost REAL)");
  for (let i = 0; i < 3; i++)
    db.run(`INSERT INTO api_keys VALUES ('k${i}', 'fleet-s1-rank${i}')`);
  for (let i = 0; i < 2; i++)
    db.run(`INSERT INTO combos VALUES ('c${i}', 'fleet-rank${i}')`);
  for (let i = 0; i < 40; i++)
    db.run(`INSERT INTO usage (key_id, cost) VALUES ('k${i % 3}', ${i / 100})`);
  db.close();
  mkdirSync(join(s.data, "logs"));
  writeFileSync(join(s.data, "logs", "big.bin"), randomBytes(1_300_000));
  writeFileSync(join(s.data, "logs", "empty.log"), "");
  hardenDataFolder(s.data);
  if (withStorageKey)
    await storeSecret("STORAGE_ENCRYPTION_KEY", "storage-key-value-0001", {
      backend: s.secrets,
      home: base,
      env: { FLEET_HOME: s.home },
    });
  await s.agent.service?.start();
  for (let i = 0; i < 100; i++) {
    if (await (s.agent.health as () => Promise<boolean>)()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the fake service did not start");
}

function totals(dir: string): {
  keys: string[];
  combos: string[];
  spend: number;
  rows: number;
} {
  const db = new Database(join(dir, "storage.sqlite"), { readonly: true });
  const keys = (
    db.query("SELECT name FROM api_keys ORDER BY id").all() as {
      name: string;
    }[]
  ).map((r) => r.name);
  const combos = (
    db.query("SELECT name FROM combos ORDER BY id").all() as { name: string }[]
  ).map((r) => r.name);
  const spend = (
    db.query("SELECT ROUND(SUM(cost), 4) AS s FROM usage").get() as {
      s: number;
    }
  ).s;
  const rows = (
    db.query("SELECT COUNT(*) AS n FROM usage").get() as { n: number }
  ).n;
  db.close();
  return { keys, combos, spend, rows };
}

function opts(
  from: Sector,
  others: Sector[],
  extra: Partial<Parameters<typeof runMigrate>[1]> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: {
      out: (l: string) => void out.push(l),
      err: (l: string) => void err.push(l),
      home: base,
      env: { FLEET_HOME: from.home, PATH: "" },
      self: { name: from.name, agent: from.agent },
      endpoint: async (n: string) =>
        others.find((s) => s.name === n)?.ep ?? null,
      fleetNames: others.map((s) => s.name),
      ...extra,
    } as Parameters<typeof runMigrate>[1],
  };
}

/** The StarFleet Command settings of a fleet. */
function settingsOf(s: Sector): Record<string, unknown> {
  const all = JSON.parse(readFileSync(join(s.home, "settings.json"), "utf8"));
  return {
    starfleet_command: all.starfleet_command ?? null,
    starfleet_command_sector: all.starfleet_command_sector,
    starfleet_command_transport: all.starfleet_command_transport,
  };
}

async function status(s: Sector, url?: string) {
  // With an address, the fleet reads the service's own settings from its data folder, as it does where it runs.
  const out: string[] = [];
  const code = await runRouteCommand(
    ["status", "--json", ...(url ? ["--url", url] : [])],
    {
      out: (l) => void out.push(l),
      err: () => {},
      home: base,
      env: { FLEET_HOME: s.home, PATH: "" },
      dataDir: url ? s.data : join(base, "nowhere"),
      connect: async () =>
        ({
          request: async (m: string) => {
            if (m === "hello") return { generation: 1 };
            if (m === "machine.list") return { machines: [] };
            if (m === "terminal.list") return { terminals: [] };
            throw new Error(`unexpected ${m}`);
          },
          close() {},
        }) as never,
    },
  );
  return { code, body: JSON.parse(out[0] as string) };
}

describe("versions", () => {
  test("compares dotted versions", () => {
    expect(compareVersions("3.7.9", "3.8.0")).toBeLessThan(0);
    expect(compareVersions("v3.8.0", "3.8.0")).toBe(0);
    expect(compareVersions("4.0.0", "3.9.9")).toBeGreaterThan(0);
  });
});

describe("the check before a move", () => {
  let win: Sector;
  let mac: Sector;
  beforeAll(async () => {
    win = await sector("pc", {});
    await fill(win, true);
    mac = await sector("mac", {
      starfleet_command_sector: "pc",
      starfleet_command_transport: "ssh",
    });
  });

  test("--dry-run prints each step and changes nothing", async () => {
    const before = readdirSync(base).sort();
    const r = opts(win, [mac]);
    const code = await runMigrate(
      ["starfleet-command", "--to", "mac", "--dry-run"],
      r.o,
    );
    expect(code).toBe(0);
    const text = r.out.join("\n");
    expect(text).toContain("nothing is changed");
    expect(text).toContain("hold the Ships");
    expect(text).toContain("compare the file checksums");
    expect(text).toContain("--undo goes back");
    expect(readdirSync(base).sort()).toEqual(before);
    expect(existsSync(mac.data)).toBe(false);
    expect(readMigration(win.home)).toBeNull();
    expect(await (win.agent.health as () => Promise<boolean>)()).toBe(true);
  });

  test("refuses a destination without the program, with an older one, or with too little disk", async () => {
    const none = await sector("nopro", {}, { version: null });
    let r = opts(win, [none]);
    expect(await runMigrate(["starfleet-command", "--to", "nopro"], r.o)).toBe(
      1,
    );
    expect(r.err.join("\n")).toContain("does not have the omniroute program");

    const old = await sector("old", {}, { version: "3.7.0" });
    r = opts(win, [old]);
    expect(
      await runMigrate(["starfleet-command", "--to", "old", "--dry-run"], r.o),
    ).toBe(1);
    expect(r.err.join("\n")).toContain("older than");

    const small = await sector("small", {}, { free: 1000 });
    r = opts(win, [small]);
    expect(await runMigrate(["starfleet-command", "--to", "small"], r.o)).toBe(
      1,
    );
    expect(r.err.join("\n")).toContain("free");
    expect(existsSync(small.data)).toBe(false);
    expect(await (win.agent.health as () => Promise<boolean>)()).toBe(true);
  });

  test("refuses a destination that cannot be reached", async () => {
    const r = opts(win, []);
    expect(await runMigrate(["starfleet-command", "--to", "gone"], r.o)).toBe(
      1,
    );
    expect(r.err.join("\n")).toContain("cannot be reached");
  });

  test("refuses a source whose access checks are off", async () => {
    const open = await sector("open", {});
    mkdirSync(open.data, { recursive: true });
    writeFileSync(join(open.data, "storage.sqlite"), "");
    const dest = await sector("dest-open", {});
    const r = opts(open, [dest]);
    expect(
      await runMigrate(
        ["starfleet-command", "--to", "dest-open", "--dry-run"],
        r.o,
      ),
    ).toBe(1);
    expect(r.err.join("\n")).toContain("access checks off");
  });
});

describe("a move there, a move back, undo and finish", () => {
  let win: Sector;
  let mac: Sector;
  let repo: string;
  let original: Record<string, unknown>;
  let before: ReturnType<typeof totals>;

  beforeAll(async () => {
    win = await sector("pc", {});
    await fill(win, true);
    mac = await sector("mac", {
      starfleet_command_sector: "pc",
      starfleet_command_transport: "ssh",
    });
    repo = await sampleRepo(win.home, "repo-move");
    original = settingsOf(win);
    before = totals(win.data);
  });

  test("Windows to macOS: same data, both fleets name mac, the Ship is held then resumed", async () => {
    const r = opts(win, [mac]);
    const code = await runMigrate(
      ["starfleet-command", "--to", "mac", "--json"],
      r.o,
    );
    expect(r.err).toEqual([]);
    expect(code).toBe(0);
    const body = JSON.parse(r.out[r.out.length - 1] as string);
    expect(body.switched.sort()).toEqual(["mac", "pc"]);

    // Same keys, combos and spend totals; a checksum of every file matches.
    expect(totals(mac.data)).toEqual(before);
    expect(
      readFileSync(join(mac.data, "logs", "big.bin")).equals(
        readFileSync(join(win.data, "logs", "big.bin")),
      ),
    ).toBe(true);
    expect(existsSync(join(mac.data, "logs", "empty.log"))).toBe(true);

    // The secrets moved: into mac' store and its .env, never in a settings or ledger file.
    expect(
      await readSecret("API_KEY_SECRET", {
        backend: mac.secrets,
        home: base,
        env: { FLEET_HOME: mac.home },
      }),
    ).toBe(readServiceEnv(win.data)[ENV.apiKeySecret] as string);
    expect(
      await readSecret("STORAGE_ENCRYPTION_KEY", {
        backend: mac.secrets,
        home: base,
        env: { FLEET_HOME: mac.home },
      }),
    ).toBe("storage-key-value-0001");
    expect(readServiceEnv(mac.data).STORAGE_ENCRYPTION_KEY).toBe(
      "storage-key-value-0001",
    );
    for (const f of [
      join(win.home, "settings.json"),
      join(mac.home, "settings.json"),
      join(win.home, "migrate.json"),
      ledgerPath(repo),
    ])
      expect(readFileSync(f, "utf8")).not.toContain("storage-key-value-0001");
    expect(r.out.join("\n")).not.toContain("storage-key-value-0001");

    // The service runs in mac, is stopped in windows with its folder untouched.
    expect(await (mac.agent.health as () => Promise<boolean>)()).toBe(true);
    expect(await (win.agent.health as () => Promise<boolean>)()).toBe(false);
    expect(totals(win.data)).toEqual(before);

    // route status names mac in both fleets.
    const w = await status(win);
    expect(w.body.sector).toBe("mac");
    expect(w.body.transport).toBe("ssh");
    const m = await status(mac, `http://127.0.0.1:${mac.port}`);
    expect(m.body.sector).toBe("mac");
    expect(m.body.transport).toBe("loopback");
    expect(m.body.reachable).toBe(true);
    expect(m.body.access_checks_on).toBe(true);

    // The Ship was held and is resumed.
    const kinds = readLedger(ledgerPath(repo)).records.map((x) => x.kind);
    expect(kinds).toContain("ship.held");
    expect(kinds).toContain("ship.resumed");
    expect(readRouteWatch(win.home)?.state).toBe("ok");
    expect(readRouteWatch(win.home)?.held).toEqual([]);
    expect(readMigration(win.home)?.phase).toBe("switched");
  });

  test("--undo restores the first Sector and its settings", async () => {
    const r = opts(win, [mac]);
    expect(await runMigrate(["--undo"], r.o)).toBe(0);
    expect(settingsOf(win)).toEqual(original);
    expect(settingsOf(mac).starfleet_command_sector).toBe("pc");
    expect(await (win.agent.health as () => Promise<boolean>)()).toBe(true);
    expect(await (mac.agent.health as () => Promise<boolean>)()).toBe(false);
    expect(totals(win.data)).toEqual(before);
    expect(readMigration(win.home)?.phase).toBe("undone");
    expect(
      (await status(win, `http://127.0.0.1:${win.port}`)).body.reachable,
    ).toBe(true);
    const again = opts(win, [mac]);
    expect(await runMigrate(["--undo"], again.o)).toBe(1);
  });

  test("a move to macOS and a move back to Windows each name the new Sector, with the same totals", async () => {
    const there = opts(win, [mac]);
    expect(
      await runMigrate(["starfleet-command", "--to", "mac"], there.o),
    ).toBe(0);
    expect(existsSync(`${mac.data}.migrate-incoming`)).toBe(false);
    // The destination's earlier folder (left by the undone move) was set aside, not deleted.
    expect(
      readdirSync(dirname(mac.data)).filter((n) =>
        n.startsWith("mac-data.pre-migrate-"),
      ).length,
    ).toBe(1);
    expect(totals(mac.data)).toEqual(before);

    // Back: now this fleet's service is in mac (a shared one over ssh) and the move goes to windows.
    const back = opts(win, [mac]);
    const rc = await runMigrate(["starfleet-command", "--to", "pc"], back.o);
    expect(back.err).toEqual([]);
    expect(rc).toBe(0);
    expect(back.err).toEqual([]);
    expect(totals(win.data)).toEqual(before);
    expect(
      readdirSync(dirname(win.data)).filter((n) =>
        n.startsWith("pc-data.pre-migrate-"),
      ).length,
    ).toBe(1);
    const w = await status(win, `http://127.0.0.1:${win.port}`);
    expect(w.body.sector).toBe("pc");
    expect(w.body.reachable).toBe(true);
    const m = await status(mac);
    expect(m.body.sector).toBe("pc");
    expect(m.body.transport).toBe("ssh");
    expect(await (mac.agent.health as () => Promise<boolean>)()).toBe(false);
    const kinds = readLedger(ledgerPath(repo)).records.map((x) => x.kind);
    // Held and resumed in each of the four runs that held this fleet's Ship (two moves, the undo, the move back).
    expect(kinds.filter((k) => k === "ship.held").length).toBe(4);
    expect(kinds.filter((k) => k === "ship.resumed").length).toBe(4);
    expect(readRouteWatch(win.home)?.state).toBe("ok");
  });

  test("--finish asks first and removes only the source copy", async () => {
    // The last move went from mac to windows.
    const no = opts(win, [mac], { confirm: async () => false });
    expect(await runMigrate(["--finish"], no.o)).toBe(1);
    expect(existsSync(join(mac.data, "storage.sqlite"))).toBe(true);
    const yes = opts(win, [mac], { confirm: async () => true });
    expect(await runMigrate(["--finish"], yes.o)).toBe(0);
    expect(existsSync(mac.data)).toBe(false);
    expect(totals(win.data)).toEqual(before);
    expect(readMigration(win.home)?.phase).toBe("finished");
    expect(await runMigrate(["--undo"], opts(win, [mac]).o)).toBe(1);
  });
});

describe("a fleet that cannot be reached and a copy that does not match", () => {
  test("names the fleet it could not reach and goes on", async () => {
    const win = await sector("pc", {});
    await fill(win, false);
    const mac = await sector("mac", {});
    const r = opts(win, [mac], {
      endpoint: async (n) => (n === "mac" ? mac.ep : null),
      fleetNames: ["mac", "linux-box"],
    });
    expect(await runMigrate(["starfleet-command", "--to", "mac"], r.o)).toBe(0);
    expect(r.err.join("\n")).toContain("linux-box");
    expect(readMigration(win.home)?.unreachable.map((u) => u.name)).toEqual([
      "linux-box",
    ]);
    // No storage key was set, so only API_KEY_SECRET moved.
    expect(readServiceEnv(mac.data).STORAGE_ENCRYPTION_KEY).toBeUndefined();
  });

  test("a damaged copy stops the move, puts everything back and switches nothing", async () => {
    const win = await sector("pc", {});
    await fill(win, true);
    const mac = await sector("mac", {
      starfleet_command_sector: "pc",
      starfleet_command_transport: "ssh",
    });
    const repo = await sampleRepo(win.home, "repo-bad");
    const damaged = localEndpoint("mac", mac.agent);
    const bad: Endpoint = {
      ...damaged,
      call: async (op, args, input) => {
        // One byte of the large file is flipped on its way in.
        if (
          op === "recv-chunk" &&
          args?.rel === "logs/big.bin" &&
          args.offset === "0" &&
          input !== undefined
        ) {
          const b = Buffer.from(input);
          b[0] = (b[0] as number) ^ 0xff;
          return damaged.call(op, args, b);
        }
        return damaged.call(op, args, input);
      },
    };
    const original = settingsOf(win);
    const r = opts(win, [], { endpoint: async () => bad, fleetNames: ["mac"] });
    expect(await runMigrate(["starfleet-command", "--to", "mac"], r.o)).toBe(1);
    expect(r.err.join("\n")).toContain("does not match");
    expect(settingsOf(win)).toEqual(original);
    expect(settingsOf(mac).starfleet_command_sector).toBe("pc");
    expect(existsSync(mac.data)).toBe(false);
    expect(existsSync(`${mac.data}.migrate-incoming`)).toBe(false);
    expect(await (win.agent.health as () => Promise<boolean>)()).toBe(true);
    expect(readMigration(win.home)).toBeNull();
    const kinds = readLedger(ledgerPath(repo)).records.map((x) => x.kind);
    expect(kinds).toContain("ship.held");
    expect(kinds).toContain("ship.resumed");
    expect(readRouteWatch(win.home)?.held).toEqual([]);
  });
});

describe("--copy", () => {
  test("sets up a second StarFleet Command and leaves both running", async () => {
    const win = await sector("pc", {});
    await fill(win, true);
    const mac = await sector("mac", {
      starfleet_command_sector: "pc",
      starfleet_command_transport: "ssh",
    });
    const before = totals(win.data);
    const r = opts(win, [mac]);
    expect(
      await runMigrate(["starfleet-command", "--copy", "--to", "mac"], r.o),
    ).toBe(0);
    expect(await (win.agent.health as () => Promise<boolean>)()).toBe(true);
    expect(await (mac.agent.health as () => Promise<boolean>)()).toBe(true);
    expect(totals(mac.data)).toEqual(before);
    // The first fleet keeps its own; the second's fleet has its own too.
    expect(settingsOf(win).starfleet_command_sector).toBeUndefined();
    expect(settingsOf(mac).starfleet_command_sector).toBe("mac");
    expect(settingsOf(mac).starfleet_command_transport).toBeUndefined();
    expect(await runMigrate(["--undo"], opts(win, [mac]).o)).toBe(1);
  });
});

describe("the steps run on another Sector through herdr-core", () => {
  test("the same steps, sent as exec of that Sector's own fleetctl, move the data", async () => {
    const win = await sector("pc", {});
    await fill(win, true);
    const mac = await sector("mac", {});
    const calls: string[][] = [];
    // A fake core: machine.exec runs `fleetctl migrate agent ...` against the mac Sector.
    const client = {
      call: async (method: string, p: Record<string, unknown>) => {
        if (method !== "machine.exec") throw new Error(`unexpected ${method}`);
        const argv = p.argv as string[];
        calls.push(argv);
        const out: string[] = [];
        const err: string[] = [];
        const input =
          p.input === undefined
            ? Buffer.alloc(0)
            : Buffer.from(p.input as string, "base64");
        // runMigrate's agent entry takes the Sector's environment from process-like options.
        const { runMigrate: run } = await import("../src/migrate.ts");
        const code = await runAgentAs(mac, argv.slice(3), input, out, err, run);
        const b64 = (s: string) => Buffer.from(s).toString("base64");
        return {
          code,
          signal: null,
          ms: 1,
          stdout: b64(out.join("\n")),
          stderr: b64(err.join("\n")),
          timed_out: false,
          truncated: false,
        };
      },
    };
    const remote = remoteEndpoint(client as never, "mac");
    const probe = await remote.call("probe");
    expect(probe.program).toBe(`${mac.name}-omniroute`);
    expect(probe.version).toBe("3.8.0");

    const r = opts(win, [], {
      endpoint: async () => remote,
      fleetNames: ["mac"],
    });
    expect(await runMigrate(["starfleet-command", "--to", "mac"], r.o)).toBe(0);
    expect(r.err).toEqual([]);
    expect(totals(mac.data)).toEqual(totals(win.data));
    expect(
      calls.every((c) => c.slice(0, 3).join(" ") === "fleetctl migrate agent"),
    ).toBe(true);
    // No secret value in any argument list.
    expect(JSON.stringify(calls)).not.toContain("storage-key-value-0001");
    expect(JSON.stringify(calls)).not.toContain(
      readServiceEnv(win.data)[ENV.apiKeySecret] as string,
    );
    expect(await (mac.agent.health as () => Promise<boolean>)()).toBe(true);
  });
});

/** What a Sector's own `fleetctl migrate agent <op>` does: the agent of that Sector answers. */
async function runAgentAs(
  s: Sector,
  args: string[],
  input: Buffer,
  out: string[],
  err: string[],
  _run: typeof runMigrate,
): Promise<number> {
  const op = args[0] as string;
  const a: Record<string, string> = {};
  for (let i = 1; i < args.length; i += 2)
    a[(args[i] as string).slice(2)] = args[i + 1] as string;
  try {
    out.push(JSON.stringify(await agentOp(s.agent, op, a, input)));
    return 0;
  } catch (e) {
    err.push(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

describe("the command line", () => {
  test("the agent entry answers one JSON line and reads a chunk from standard input", async () => {
    const dir = join(base, "agent-data");
    mkdirSync(dir, { recursive: true });
    const run = async (args: string[], input = "") => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runMigrate(["agent", ...args], {
        out: (l) => void out.push(l),
        err: (l) => void err.push(l),
        home: base,
        env: { DATA_DIR: dir, FLEET_HOME: join(base, "agent-home"), PATH: "" },
        stdin: async () => Buffer.from(input),
      });
      return { code, out, err };
    };
    expect((await run(["recv-begin"])).code).toBe(0);
    const w = await run(
      ["recv-chunk", "--rel", "a/b.txt", "--offset", "0"],
      "hello",
    );
    expect(JSON.parse(w.out[0] as string).size).toBe(5);
    const bad = await run(
      ["recv-chunk", "--rel", "../x", "--offset", "0"],
      "x",
    );
    expect(bad.code).toBe(1);
    expect((await run(["nonsense"])).code).toBe(1);
  });

  test("a wrong command line prints the usage and changes nothing", async () => {
    for (const args of [
      [],
      ["starfleet-command"],
      ["--undo", "--finish"],
      ["omniroute", "--to", "x"],
      ["--undo", "--to", "x"],
    ]) {
      const err: string[] = [];
      const code = await runMigrate(args, {
        out: () => {},
        err: (l) => void err.push(l),
        home: base,
        env: { FLEET_HOME: join(base, "none"), PATH: "" },
      });
      expect(code).toBe(1);
      expect(err.join("\n")).toContain("Usage: fleetctl migrate");
    }
  });
});
