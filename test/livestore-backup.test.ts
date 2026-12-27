// The live store with a backup (task P27.SS1.SH2.T2). The first group needs no server. The second runs the feeds and the
// keepers of three machines against two real guarded servers in throwaway containers on random ports, never the live
// store: `FLEET_LIVESTORE_TEST_DOCKER=1 bun test test/livestore-backup.test.ts`. Three separate fleetctl programs on three
// machines are in dev/p27-sh2-t2-three-machines.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupSetup,
  copyRound,
  LeaseFence,
  noteCharge,
  type StoreTerm,
  staleStore,
} from "../src/livestore-backup.ts";
import { createFeed } from "../src/livestore-feed.ts";
import { readCharge, storeNow } from "../src/livestore-health.ts";
import { startKeeper } from "../src/livestore-keeper.ts";
import { grantStore, guardDir } from "../src/livestore-lease.ts";
import {
  connectNats,
  ensureBucket,
  ensureLogStream,
  kvDelete,
  kvGet,
  kvPut,
  logAppend,
  type NatsConn,
  streamStates,
  streamSubjects,
} from "../src/livestore-nats.ts";
import { renderUsersConf } from "../src/livestore-users.ts";
import { listRows } from "../src/services.ts";
import { usableMsOf } from "../src/services-backup.ts";
import { readList, writeList } from "../src/services-store.ts";
import {
  docker,
  freePort,
  MACHINES,
  makeMachine,
  PASSWORD,
  type Ports,
  startStore as startBox,
  startKeepers,
} from "./two-stores.ts";

const dirs: string[] = [];
const names: string[] = [];
afterEach(() => {
  for (const n of names.splice(0)) spawnSync("docker", ["rm", "-f", n]);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), "livestore-backup-"));
  dirs.push(d);
  return d;
};

const machine = (name: string, ports: Ports, backup = true) =>
  makeMachine(folder(), name, ports, backup);

describe("without a server", () => {
  const ports = { mac: 1, rog: 2 };

  test("the fence opens for what a majority answered after it looked, and shuts by itself", async () => {
    let now = 0;
    let lease = { n: 5, ok: 5, term: 2 };
    const f = new LeaseFence(
      async () => lease,
      30_000,
      2,
      () => now,
    );
    // One look says nothing: the store may have stood still for an hour with these numbers in it.
    await expect(f.check()).rejects.toThrow("not confirmed");
    now = 10_000;
    lease = { n: 6, ok: 5, term: 2 };
    await expect(f.check()).rejects.toThrow("not confirmed");
    now = 13_000;
    lease = { n: 7, ok: 6, term: 2 };
    await f.check();
    // 6 was given out after the look at 0 that still showed 5.
    now = usableMsOf(30_000) - 1;
    expect(f.valid()).toBe(true);
    now += 1;
    expect(f.valid()).toBe(false);
    // A store that was frozen shows the same numbers when it wakes.
    await expect(f.check()).rejects.toThrow("not confirmed");
    // The numbers of another term count for nothing.
    lease = { n: 9, ok: 9, term: 3 };
    now += 2_000;
    await expect(f.check()).rejects.toThrow("not confirmed");
  });

  test("a store of an older term is not used", () => {
    const t = (term: number) => ({ term }) as StoreTerm;
    expect(staleStore(t(3), 3)).toBeNull();
    expect(staleStore(t(2), 3)).toContain("not used");
    expect(staleStore(null, 1)).toContain("not used");
    expect(staleStore(null, 0)).toBeNull();
  });

  test("feeds and windows take the address of the one in charge; without a backup, the join's own", () => {
    const home = machine("pc", ports);
    expect(storeNow(home)?.tcpPort).toBe(1);
    const setup = backupSetup(home);
    if (setup === null) throw new Error("no setup");
    noteCharge(home, {
      ...{ holder: "rog", term: 2, since_ms: 1, reason: "mac went" },
      ...{ host: "10.0.0.2", tcpPort: 2, wsPort: 3, notice: null, setup },
    });
    expect(storeNow(home)).toMatchObject({ host: "10.0.0.2", tcpPort: 2 });
  });

  test("no backup in the list: the loop does nothing and writes nothing", async () => {
    const home = machine("mac", ports, false);
    expect(backupSetup(home)).toBeNull();
    const before = readFileSync(join(home, "services.json"), "utf8");
    const said: string[] = [];
    const k = startKeeper({
      fleetHome: home,
      log: (l) => said.push(l),
      password: async () => {
        throw new Error("asked for a password");
      },
    });
    await Bun.sleep(1_500);
    await k.stop();
    expect(said).toEqual([]);
    expect(readCharge(home)).toBeNull();
    expect(existsSync(join(home, "services"))).toBe(false);
    expect(readFileSync(join(home, "services.json"), "utf8")).toBe(before);
    const list = readList(home);
    if (list === undefined) throw new Error("no list");
    for (const r of listRows(list, home)) expect(r.active ?? null).toBeNull();
  });

  test("fewer than three voters set nothing up", () => {
    const home = machine("mac", ports);
    const list = readList(home);
    if (list === undefined) throw new Error("no list");
    for (const s of list.services)
      if (s.voting) s.voting = { ...s.voting, voters: ["mac", "rog"] };
    writeList(home, list);
    expect(backupSetup(home)).toBeNull();
  });

  test("in standby only the keepers may sign in, and a keeper writes only its own machine's store", () => {
    const h = `$2b$04$${"a".repeat(53)}`;
    const grants = MACHINES.map((m) => ({
      ...{ machine: m, feedHash: h, windowHash: h },
      ...(m === "pc" ? {} : { keeperHash: h }),
    }));
    const standby = renderUsersConf(grants, "rog", true);
    expect(standby.match(/user: "[^"]+"/g)).toEqual([
      'user: "mac-keeper"',
      'user: "rog-keeper"',
    ]);
    const [mac = "", rog = ""] = standby.split('user: "rog-keeper"');
    expect(mac).not.toContain('"$KV.>", "log.>"] }\n      subscribe'); // reads only
    expect(rog).toContain(
      'publish: { allow: ["$JS.API.>", "$KV.>", "log.>"] }',
    );
    // A store without a backup has the same users as before.
    expect(
      renderUsersConf(grants.map(({ keeperHash: _k, ...g }) => g)),
    ).not.toContain("keeper");
  });
});

// ------------------------------------------------------------ real servers

const useDocker = process.env.FLEET_LIVESTORE_TEST_DOCKER === "1";
async function startStore(home: string, name: string, port: number) {
  const box = await startBox(home, name, port);
  names.push(box);
  return box;
}

const signIn = (port: number, user: string) =>
  connectNats(`nats://127.0.0.1:${port}`, { user, pass: PASSWORD }, 2_000);
async function until<T>(
  what: string,
  f: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  ms = 30_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve()
      .then(f)
      .catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
    await Bun.sleep(100);
  }
}
const contents = async (c: NatsConn) => {
  const out: Record<string, string | undefined> = {};
  for (const s of await streamStates(c)) {
    if (!s.name.startsWith("KV_") || s.name === "KV_charge") continue;
    const b = s.name.slice(3);
    for (const x of await streamSubjects(c, s.name, `$KV.${b}.>`)) {
      const v = await kvGet(c, b, x.slice(`$KV.${b}.`.length));
      if (v !== null) out[x] = v.value;
    }
  }
  return out;
};
const logOf = async (c: NatsConn) => {
  const out: string[] = [];
  for (const x of await streamSubjects(c, "LOG", "log.>")) out.push(x);
  return out.sort();
};

describe.skipIf(!useDocker)("two real stores", () => {
  test("the copy brings what is new, removes what the source no longer has, and starts anew for another holder", async () => {
    const [p, q] = [await freePort(), await freePort()];
    const a = folder();
    const b = folder();
    await Promise.all([startStore(a, "mac", p), startStore(b, "rog", q)]);
    const from = await until("mac's store", () => signIn(p, "mac-keeper"));
    const to = await until("rog's store", () => signIn(q, "rog-keeper"));
    for (const c of [from, to]) {
      await ensureBucket(c, "tasks");
      await ensureBucket(c, "charge");
      await ensureLogStream(c);
    }
    for (let i = 0; i < 150; i++)
      await kvPut(from, "tasks", `pc.d.${i}`, `${i}`);
    for (let i = 0; i < 20; i++) await logAppend(from, `pc.d.l${i}`, `${i}`);
    await kvPut(from, "charge", "pc.cursor", '{"ledgers":{"l":9}}');
    await kvPut(to, "tasks", "pc.d.old", "only here");
    await logAppend(to, "pc.d.oldline", "only here");
    const read = await until("rog reading", () => signIn(p, "rog-keeper"));

    await copyRound(read, to, "mac", 1);
    expect(await contents(to)).toEqual(await contents(from));
    expect(await logOf(to)).toEqual(await logOf(from));
    expect((await kvGet(to, "charge", "pc.cursor"))?.value).toContain("9");

    // The next round brings the difference only, a deletion too.
    await kvPut(from, "tasks", "pc.d.3", "changed");
    await kvDelete(from, "tasks", "pc.d.4");
    await logAppend(from, "pc.d.l20", "20");
    expect((await copyRound(read, to, "mac", 1)).moved).toBe(3);
    expect(await contents(to)).toEqual(await contents(from));
    expect(await logOf(to)).toEqual(await logOf(from));
    expect((await copyRound(read, to, "mac", 1)).moved).toBe(0);

    // The reader may not write there.
    await expect(kvPut(read, "tasks", "pc.d.x", "x")).rejects.toThrow();
    // What this store took on its own is gone after a round from the next holder.
    await kvPut(to, "tasks", "pc.d.mine", "never copied");
    await copyRound(read, to, "mac", 3);
    expect(await contents(to)).toEqual(await contents(from));
    for (const c of [from, to, read]) c.close();
  }, 60_000);

  test("the server is active only while its lease runs, and ending it cuts who is connected", async () => {
    const p = await freePort();
    const home = folder();
    await startStore(home, "mac", p);
    const tick = await until("a tick", () => {
      const t = readFileSync(join(guardDir(home), "tick"), "utf8").split(" ");
      return {
        boot: t[0] ?? "",
        now: Number(t[1]),
        mode: "standby" as const,
        term: 0,
      };
    });
    await until("the keeper", () => signIn(p, "mac-keeper"));
    await expect(signIn(p, "pc-feed")).rejects.toThrow();
    grantStore(home, tick, 6_000, 1);
    const c = await until("a feed", () => signIn(p, "pc-feed"), 5_000);
    // Nobody renews: no program has to run for the store to stop.
    await until("the end of the connection", () => c.closed === true, 9_000);
    await expect(signIn(p, "pc-feed")).rejects.toThrow();
  }, 40_000);

  test("the primary stops: the backup has every record and goes on; the primary comes back, takes them and leads", async () => {
    const ports = { mac: await freePort(), rog: await freePort() };
    const homes = Object.fromEntries(
      MACHINES.map((m) => [m, machine(m, ports)]),
    ) as Record<string, string>;
    const home = (m: string) => homes[m] as string;
    const [macBox] = await Promise.all([
      startStore(home("mac"), "mac", ports.mac),
      startStore(home("rog"), "rog", ports.rog),
    ]);
    const keepers = startKeepers(home);
    // pc's feed, and records that never stop coming.
    const dock = join(folder(), "dock");
    mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
    const feed = createFeed({
      fleetHome: home("pc"),
      password: async () => PASSWORD,
      spacedocks: () => [{ name: "dock", path: dock }],
      backoffMs: 200,
      backoffMaxMs: 500,
    });
    if (feed === null) throw new Error("no feed");
    let running = true;
    let written = 0;
    const writer = (async () => {
      while (running) {
        written++;
        appendFileSync(
          join(dock, ".fleet", "ledger", "events.jsonl"),
          `${JSON.stringify({ v: 1, id: `r${written}`, ts: new Date().toISOString(), kind: "message.say", actor: "x", data: { from: "a", to: "b", text: `${written}` } })}\n`,
        );
        await Bun.sleep(50);
      }
    })();
    const feeder = (async () => {
      while (running) {
        await feed.pass();
        await Bun.sleep(100);
      }
    })();
    // Who lets a feed in, five times a second: never both.
    let both = 0;
    const watch = (async () => {
      while (running) {
        const on = await Promise.all(
          [ports.mac, ports.rog].map((p) =>
            signIn(p, "pc-feed").then(
              (c) => {
                c.close();
                return true;
              },
              () => false,
            ),
          ),
        );
        if (on[0] && on[1]) both++;
        await Bun.sleep(200);
      }
    })();
    const inCharge = (holder: string, over: number) =>
      until(
        `${holder} in charge above term ${over}`,
        () =>
          MACHINES.every((m) => {
            const c = readCharge(home(m));
            return c?.holder === holder && c.term > over;
          }) && (readCharge(home("pc"))?.term as number),
        40_000,
      );
    try {
      const first = await inCharge("mac", 0);
      await until("records in mac's store", () => feed.status().connected);
      await Bun.sleep(2_000);
      docker("kill", macBox);
      const at = written;
      const second = await inCharge("rog", first);
      expect(readCharge(home("pc"))?.reason).toContain("mac stopped answering");
      const all = (n: number) => async () => {
        const c = await signIn(
          readCharge(home("pc"))?.holder === "rog" ? ports.rog : ports.mac,
          "pc-feed",
        );
        const log = new Set(await logOf(c));
        c.close();
        return Array.from({ length: n }, (_, i) => i + 1).every((i) =>
          [...log].some((x) => x.endsWith(`.r${i}`)),
        );
      };
      // Everything up to the moment of the kill, the last second included, and what came after.
      await until("every record in rog's store", all(at + 20));
      docker("start", macBox);
      const third = await inCharge("mac", second);
      const end = written;
      await until("every record in mac's store", all(end));
      expect(third).toBeGreaterThan(second);
      expect(both).toBe(0);
      const list = readList(home("pc"));
      if (list === undefined) throw new Error("no list");
      const shown = listRows(list, home("pc"));
      expect(shown.find((r) => r.name === "live-store")?.active).toMatchObject({
        holder: "mac",
        role: "primary",
        notice: null,
      });
      expect(shown.find((r) => r.name === "solo")?.active ?? null).toBeNull();
    } finally {
      running = false;
      await Promise.all([writer, feeder, watch]);
      feed.close();
      await Promise.all(keepers.map((k) => k.stop()));
    }
  }, 150_000);
});
