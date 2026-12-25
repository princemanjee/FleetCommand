// Task P10.SS1.SH1.T65: the fleet's secret store is replicated to every fleet machine, and a machine that
// was offline catches up when it is next reachable. A fake fleet of three machines (PC, Mac, ROG), each
// with its own fleet home and its own value store, talks through fake cores; `machine.exec` runs the real
// `fleetctl secret merge --json` of the machine asked, in this process, on its own home and store. No
// real machine, core, ssh or secret store is touched.
import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SecretKey } from "../spikes/secret-store/secret-store.ts";
import {
  checkEssentials,
  type EssentialsProbe,
} from "../src/doctor-essentials.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { MachineView } from "../src/herdr/types.ts";
import {
  namesWithoutValue,
  readSecretRegistry,
  type SecretBackend,
} from "../src/secret-store.ts";
import { runSecretCli, type SecretCliOptions } from "../src/secret-sync.ts";
import { runSectorCommand } from "../src/sector.ts";

const tmp = mkdtempSync(join(tmpdir(), "fc-secret-repl-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

class Store implements SecretBackend {
  values = new Map<string, string>();
  async set(key: SecretKey, value: string) {
    this.values.set(key.name, value);
  }
  async get(key: SecretKey) {
    return this.values.get(key.name) ?? null;
  }
  async remove(key: SecretKey) {
    return this.values.delete(key.name);
  }
}

interface Machine {
  id: string;
  name: string;
  home: string;
  store: Store;
  online: boolean;
  clock: number;
}

interface Fleet {
  all: Map<string, Machine>;
  pc: Machine;
  mac: Machine;
  rog: Machine;
  /** Everything every machine printed or was sent back, to prove no value ever shows. */
  log: string[];
}

function view(m: Machine, online: boolean): MachineView {
  return {
    id: m.id,
    name: m.name,
    host: m.name,
    target: `${m.name}@host`,
    state: online ? "connected" : "unreachable",
    version: "0.1.23",
  };
}

function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}

function newFleet(tag: string, names = ["pc", "mac", "rog"]): Fleet {
  const all = new Map<string, Machine>();
  for (const n of names)
    all.set(n, {
      id: n.toUpperCase(),
      name: n,
      home: join(tmp, tag, n),
      store: new Store(),
      online: true,
      clock: 1000,
    });
  const f = {
    all,
    pc: all.get("pc") as Machine,
    mac: all.get("mac") as Machine,
    rog: all.get("rog") as Machine,
    log: [] as string[],
  };
  return f;
}

/** One machine's fleetctl, as the others run it through their core. */
async function secret(
  f: Fleet,
  x: Machine,
  args: string[],
  input = "",
  /** False for what another machine runs through its core: that is a pipe, not a log. */
  logged = true,
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  x.clock += 10;
  const o: SecretCliOptions = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    backend: x.store,
    fleetHome: x.home,
    platform: "linux",
    now: () => x.clock,
    stdin: async () => input,
    connect: async () => session(f, x),
    env: {},
  };
  const code = await runSecretCli(args, o);
  if (logged) f.log.push(...out, ...err);
  return { code, out, err };
}

function session(f: Fleet, x: Machine): HcSession {
  const request = async (method: string, raw?: unknown): Promise<unknown> => {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (method === "hello")
      return { generation: 1, core: { id: x.id, name: x.name } };
    if (method === "server.status") return { core: { id: x.id, name: x.name } };
    if (method === "machine.list")
      return {
        machines: [...f.all.values()]
          .filter((m) => m.id !== x.id)
          .map((m) => view(m, m.online)),
      };
    if (method === "machine.exec") {
      const there = [...f.all.values()].find((m) => m.name === p.on);
      if (there === undefined || !there.online)
        throw new Error(`${String(p.on)} is not connected`);
      const argv = p.argv as string[];
      const reply = (code: number, out: string, err = "") => ({
        code,
        stdout: b64(out),
        stderr: b64(err),
        ms: 1,
        timed_out: false,
        truncated: false,
      });
      if (argv[1] === "--version") return reply(0, "0.1.0 (test)\n");
      if (argv[1] !== "secret")
        return reply(1, "", "not supported by this fake");
      const input =
        typeof p.input === "string"
          ? Buffer.from(p.input, "base64").toString("utf8")
          : "";
      const r = await secret(f, there, argv.slice(2), input, false);
      return reply(
        r.code,
        r.out.map((l) => `${l}\n`).join(""),
        r.err.join("\n"),
      );
    }
    throw new Error(`fake core: unexpected ${method}`);
  };
  return { request: (m, p) => request(m, p), close: () => {} } as HcSession;
}

/** The value of a secret on a machine, straight from its store. */
async function valueOn(x: Machine, name: string): Promise<string | null> {
  return x.store.get({ service: "fleetctl", name });
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

describe("a secret set on one machine reaches every other", () => {
  test("set on the PC lands on the Mac and the ROG, and no value is ever printed or written to a file", async () => {
    const f = newFleet("set");
    const value = "tok-PC-9f3a7c1e5b2d4a60";
    const r = await secret(
      f,
      f.pc,
      ["set", "gh-token", "-", "--kind", "token"],
      `${value}\n`,
    );
    expect(r.code).toBe(0);
    expect(await valueOn(f.mac, "gh-token")).toBe(value);
    expect(await valueOn(f.rog, "gh-token")).toBe(value);
    expect(r.out).toContain("set gh-token");
    expect(r.out.join("\n")).toContain("secrets: shared with mac, rog");
    // The list says each machine holds it.
    const l = await secret(f, f.pc, ["list"]);
    expect(l.out[0]).toContain("sync: mac ok, rog ok");
    // The value is in no output and in no file under any fleet home.
    expect(f.log.join("\n")).not.toContain(value);
    for (const m of f.all.values())
      for (const file of filesUnder(m.home))
        expect(readFileSync(file, "utf8")).not.toContain(value);
  });

  test("a machine that was offline catches up the next time it is reachable", async () => {
    const f = newFleet("offline");
    f.rog.online = false;
    const r = await secret(f, f.pc, ["set", "starfleet-a", "-"], "v-one\n");
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).toContain("not reached: rog");
    expect(await valueOn(f.mac, "starfleet-a")).toBe("v-one");
    expect(await valueOn(f.rog, "starfleet-a")).toBeNull();
    // The list shows it pending on the ROG.
    expect((await secret(f, f.pc, ["list"])).out[0]).toContain(
      "sync: mac ok, rog pending",
    );
    // While it is away: a second change and a removal on the Mac.
    await secret(f, f.mac, ["set", "second", "-"], "v-two\n");
    await secret(f, f.pc, ["remove", "starfleet-a"]);
    expect(await valueOn(f.mac, "starfleet-a")).toBeNull();
    // It comes back; the watcher's tick (here `secret sync` on it) brings it level.
    f.rog.online = true;
    const s = await secret(f, f.rog, ["sync"]);
    expect(s.code).toBe(0);
    expect(await valueOn(f.rog, "second")).toBe("v-two");
    expect(await valueOn(f.rog, "starfleet-a")).toBeNull();
    // And the others see the ROG as level.
    await secret(f, f.pc, ["sync"]);
    const names = (m: Machine) => readSecretRegistry(m.home).map((r) => r.name);
    expect(names(f.pc)).toEqual(["second"]);
    expect(names(f.mac)).toEqual(["second"]);
    expect(names(f.rog)).toEqual(["second"]);
  });

  test("a sync that learns nothing new leaves secrets-sync.json as it was (task P10.SS1.SH1.T236)", async () => {
    // The watcher syncs every few minutes; rewriting the file each time only for a new time changed
    // the real fleet home during every test run.
    const f = newFleet("quiet");
    await secret(f, f.pc, ["set", "steady", "-"], "v\n");
    expect((await secret(f, f.pc, ["sync"])).code).toBe(0);
    const file = join(f.pc.home, "secrets-sync.json");
    const before = readFileSync(file, "utf8");
    expect(before).toContain('"mac"');
    f.pc.clock += 60_000;
    expect((await secret(f, f.pc, ["sync"])).code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
    // Something new is still recorded.
    await secret(f, f.mac, ["set", "fresh", "-"], "w\n");
    expect((await secret(f, f.pc, ["sync"])).code).toBe(0);
    expect(readFileSync(file, "utf8")).not.toBe(before);
    expect(readFileSync(file, "utf8")).toContain('"fresh"');
  });

  test("a removal on one machine is told to a machine that was offline, and its old copy never comes back", async () => {
    const f = newFleet("remove");
    await secret(f, f.pc, ["set", "gone", "-"], "old\n");
    f.rog.online = false;
    await secret(f, f.pc, ["remove", "gone"]);
    f.rog.online = true;
    // The ROG still holds it, and syncing from the ROG must not resurrect it on the others.
    expect(await valueOn(f.rog, "gone")).toBe("old");
    await secret(f, f.rog, ["sync"]);
    expect(await valueOn(f.rog, "gone")).toBeNull();
    expect(await valueOn(f.pc, "gone")).toBeNull();
    expect(await valueOn(f.mac, "gone")).toBeNull();
    // Setting the name again later brings it back everywhere.
    await secret(f, f.mac, ["set", "gone", "-"], "again\n");
    expect(await valueOn(f.pc, "gone")).toBe("again");
    expect(await valueOn(f.rog, "gone")).toBe("again");
  });

  test("two machines with different values settle on the newest set and report the name only", async () => {
    const f = newFleet("conflict");
    f.rog.online = false;
    f.mac.online = false;
    await secret(f, f.pc, ["set", "shared-key", "-"], "pc-value-old\n");
    f.pc.online = false;
    f.mac.online = true;
    f.mac.clock = 5000; // set later
    await secret(f, f.mac, ["set", "shared-key", "-"], "mac-value-new\n");
    f.pc.online = true;
    f.rog.online = true;
    const r = await secret(f, f.pc, ["sync"]);
    expect(r.out.join("\n")).toContain("shared-key differed between machines");
    expect(await valueOn(f.pc, "shared-key")).toBe("mac-value-new");
    expect(await valueOn(f.rog, "shared-key")).toBe("mac-value-new");
    expect(f.log.join("\n")).not.toContain("pc-value-old");
    expect(f.log.join("\n")).not.toContain("mac-value-new");
  });

  test("an agent-scoped secret keeps its sharing on every machine", async () => {
    const f = newFleet("share");
    await secret(
      f,
      f.pc,
      ["set", "agent-key", "-", "--agent", "cmd-1"],
      "k1\n",
    );
    await secret(f, f.mac, ["share", "agent-key", "--with", "cmd-2"]);
    for (const m of [f.pc, f.mac, f.rog]) {
      const rec = readSecretRegistry(m.home).find(
        (r) => r.name === "agent-key",
      );
      expect(rec?.owned_by).toBe("cmd-1");
      expect(rec?.shared_with).toEqual(["cmd-2"]);
    }
    await secret(f, f.rog, ["unshare", "agent-key", "--with", "cmd-2"]);
    for (const m of [f.pc, f.mac, f.rog])
      expect(
        readSecretRegistry(m.home).find((r) => r.name === "agent-key")
          ?.shared_with,
      ).toEqual([]);
  });
});

describe("a machine that joins gets the whole store", () => {
  test("`sector sync` on a store-holding machine fills a new, empty one", async () => {
    const f = newFleet("join", ["pc", "mac", "new"]);
    f.all.get("new")!.online = false;
    await secret(f, f.pc, ["set", "a-key", "-"], "va\n");
    await secret(f, f.pc, ["set", "b-key", "-"], "vb\n");
    const fresh = f.all.get("new") as Machine;
    expect(await valueOn(fresh, "a-key")).toBeNull();
    fresh.online = true;
    const out: string[] = [];
    const code = await runSectorCommand(["sync"], {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      fleetHome: f.pc.home,
      connect: async () => session(f, f.pc),
      env: {},
      interactive: false,
      addresses: () => [],
      secrets: { backend: f.pc.store, platform: "linux" },
    } as never);
    expect([0, 1]).toContain(code);
    expect(await valueOn(fresh, "a-key")).toBe("va");
    expect(await valueOn(fresh, "b-key")).toBe("vb");
    expect(out.join("\n")).not.toContain("va");
  });
});

describe("a name listed with no value", () => {
  test("is found, pulled from a machine that has it, or removed", async () => {
    const f = newFleet("missing");
    await secret(f, f.mac, ["set", "local-key", "-"], "from-mac\n");
    // The PC lists the name but its store lost the value (as on 6 Dec).
    f.pc.store.values.delete("local-key");
    expect(
      await namesWithoutValue({ backend: f.pc.store, fleetHome: f.pc.home }),
    ).toEqual(["local-key"]);
    const probe: EssentialsProbe = {
      core: async () => ({ running: true, line: "running" }),
      hcProgram: () => "hc",
      herdrApp: () => "app",
      which: (p) => (p === "claude" ? "claude" : undefined),
      version: () => "git version 2.45.0",
      watcher: () => undefined,
      secretsWithoutValue: () =>
        namesWithoutValue({ backend: f.pc.store, fleetHome: f.pc.home }),
    };
    const e = await checkEssentials(probe);
    const line = e.lines.find((l) => l.name === "secrets")?.line ?? "";
    expect(line).toContain("local-key");
    expect(line).toContain("fleetctl secret remove");
    expect(line).toContain("fleetctl secret pull");
    expect(e.fatal.join("\n")).not.toContain("secrets");
    // A reconcile does not fill it in by itself; pull does.
    await secret(f, f.pc, ["sync"]);
    expect(await valueOn(f.pc, "local-key")).toBeNull();
    const p = await secret(f, f.pc, ["pull", "local-key", "--from", "mac"]);
    expect(p.out).toEqual(["pulled local-key from mac"]);
    expect(await valueOn(f.pc, "local-key")).toBe("from-mac");
    expect(f.log.join("\n")).not.toContain("from-mac");
    // Nothing is left to report.
    expect(
      await namesWithoutValue({ backend: f.pc.store, fleetHome: f.pc.home }),
    ).toEqual([]);
  });
});
