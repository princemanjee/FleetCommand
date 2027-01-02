// The watcher's feed into the live store (P26.SS2.SH1.T2).
// Most tests run against a fake store held in memory. The last group runs against a real NATS server with
// JetStream when one is asked for: `FLEET_LIVESTORE_TEST_DOCKER=1 bun test test/livestore-feed.test.ts` starts a
// throwaway container on a random port (never the live store), stops it and starts it again.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { applyDirectorEdit } from "../src/director-set.ts";
import { appendEvent } from "../src/ledger.ts";
import { noteCharge } from "../src/livestore-backup.ts";
import {
  coalesce,
  createFeed,
  endedAgentChanges,
  POSITIONS_FILE,
  storedLiveAgents,
} from "../src/livestore-feed.ts";
import { type JoinRecord, writeJoin } from "../src/livestore-health.ts";
import type { MachinePass } from "../src/livestore-keys.ts";
import {
  connectNats,
  kvGet,
  type NatsConn,
  NatsError,
  type NatsMessage,
} from "../src/livestore-nats.ts";
import { storeDir } from "../src/livestore-users.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";
import { runWatcher } from "../src/watcher.ts";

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

interface Rig {
  home: string;
  dock: string;
  secrets: { backend: SecretBackend; fleetHome: string; platform: "linux" };
  join: (port?: number) => void;
}

async function rig(): Promise<Rig> {
  const root = mkdtempSync(join(tmpdir(), "livestore-feed-"));
  dirs.push(root);
  const home = join(root, "home");
  const dock = join(root, "dock");
  mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
  mkdirSync(home, { recursive: true });
  const secrets = {
    backend: memBackend(),
    fleetHome: home,
    platform: "linux" as const,
  };
  await storeSecret("livestore-feed", "pw", { ...secrets, kind: "password" });
  return {
    home,
    dock,
    secrets,
    join: (port = 4222) => {
      const j: JoinRecord = {
        machine: "pc",
        hub: "mac",
        host: "127.0.0.1",
        tcpPort: port,
        wsPort: 8080,
        joinedAt: new Date().toISOString(),
      };
      writeJoin(home, j);
    },
  };
}

let seq = 0;
function record(kind: string, data: Record<string, unknown> = {}): string {
  seq += 1;
  return `${JSON.stringify({
    v: 1,
    id: `rec-${seq}`,
    ts: new Date().toISOString(),
    kind,
    actor: "cmd-P1.T1",
    data,
  })}\n`;
}

function appendRecords(r: Rig, n: number, kind = "message.say"): void {
  for (let i = 0; i < n; i++)
    appendFileSync(
      join(r.dock, ".fleet", "ledger", "events.jsonl"),
      record(kind, { from: "a", to: "b", text: `hello ${i}` }),
    );
}

/** A store in memory that answers like the real one for the calls the feed makes. */
function fakeStore() {
  const kv = new Map<string, string>();
  const logs = new Map<string, string>();
  const deleted: string[] = [];
  let up = true;
  let putCount = 0;
  const connect = async (): Promise<NatsConn> => {
    if (!up) throw new NatsError("cannot reach the store");
    let dead = false;
    const conn: NatsConn = {
      errors: [],
      close() {},
      async request(subject, payload): Promise<NatsMessage> {
        if (!up || dead) throw new NatsError("the store went away");
        // As the real server does over its max_payload (64MB, containers/live-store/nats.conf): refuse and drop the connection.
        if (Buffer.byteLength(payload) > 64 * 1024 * 1024) {
          dead = true;
          throw new NatsError("maximum payload exceeded");
        }
        const ok = (j: unknown): NatsMessage => ({
          subject: "r",
          data: JSON.stringify(j),
        });
        if (subject.startsWith("$JS.API.STREAM.CREATE")) return ok({});
        if (subject.startsWith("$JS.API.STREAM.INFO.KV_")) {
          // The subjects a key bucket holds that match the filter (`$KV.<bucket>.<machine>.>`).
          const filter = String(
            (JSON.parse(payload || "{}") as { subjects_filter?: string })
              .subjects_filter ?? "",
          );
          const prefix = filter.endsWith(">") ? filter.slice(0, -1) : filter;
          const subjects = Object.fromEntries(
            [...kv.keys()]
              .filter((s) => s.startsWith(prefix))
              .map((s) => [s, 1]),
          );
          return ok({
            state: { subjects },
            total: Object.keys(subjects).length,
          });
        }
        if (subject.startsWith("$JS.API.STREAM.MSG.GET.KV_")) {
          const bucket = subject.slice("$JS.API.STREAM.MSG.GET.KV_".length);
          const want = (JSON.parse(payload) as { last_by_subj: string })
            .last_by_subj;
          const v = kv.get(want);
          void bucket;
          return v === undefined
            ? ok({ error: { code: 404, err_code: 10037 } })
            : ok({
                message: {
                  data: Buffer.from(v).toString("base64"),
                  time: new Date().toISOString(),
                },
              });
        }
        if (subject.startsWith("$KV.")) {
          putCount += 1;
          if (payload === "") {
            kv.delete(subject);
            deleted.push(subject);
          } else kv.set(subject, payload);
          return ok({ seq: putCount });
        }
        if (subject.startsWith("log.")) {
          putCount += 1;
          logs.set(subject, payload);
          return ok({ seq: putCount });
        }
        throw new NatsError(`unexpected ${subject}`);
      },
    };
    return conn;
  };
  return {
    connect,
    kv,
    logs,
    deleted,
    setUp: (v: boolean) => {
      up = v;
    },
    puts: () => putCount,
  };
}

test("a machine that has not joined does nothing: no feed, no files", async () => {
  const r = await rig();
  appendRecords(r, 3);
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    spacedocks: () => [{ name: "dock", path: r.dock }],
    connect: async () => {
      throw new Error("must not connect");
    },
  });
  expect(feed).toBeNull();
  expect(existsSync(storeDir(r.home))).toBe(false);
});

// Task P27.SS1.SH2.T2: the backup's copy may lack the last of what the old store took.
test("another machine takes the store over: the feed goes there at once and on from the position that store holds", async () => {
  const r = await rig();
  r.join(1);
  const [old, next] = [fakeStore(), fakeStore()];
  let now = Date.now();
  appendRecords(r, 2);
  const ledger = join(r.dock, ".fleet", "ledger", "events.jsonl");
  const copied = readFileSync(ledger).length;
  appendRecords(r, 1);
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    spacedocks: () => [{ name: "dock", path: r.dock }],
    connect: (url) => (url.endsWith(":2") ? next : old).connect(),
    backoffMs: 60_000,
    backoffMaxMs: 60_000,
    now: () => now,
  });
  await feed?.pass();
  expect(old.logs.size).toBe(3);
  old.setUp(false);
  now += 10_000; // its state is put again
  await feed?.pass();
  expect(feed?.status().connected).toBe(false);

  // The new one: a copy that holds the first two records, and says so; its holder counts its lease on.
  for (const [k, v] of [...old.logs].slice(0, 2)) next.logs.set(k, v);
  const setup = {
    ...{ primary: "mac", backup: "rog", voters: ["mac", "pc", "rog"] },
    leaseMs: 30_000,
    stores: {
      mac: { host: "127.0.0.1", tcpPort: 1, wsPort: 1 },
      rog: { host: "127.0.0.1", tcpPort: 2, wsPort: 1 },
    },
  };
  const charge = { holder: "rog", term: 2, since_ms: 1, reason: "mac went" };
  const put = (k: string, v: unknown) =>
    next.kv.set(`$KV.charge.${k}`, JSON.stringify(v));
  put("_.term", { ...charge, setup });
  const key = Object.keys(
    JSON.parse(readFileSync(join(storeDir(r.home), POSITIONS_FILE), "utf8")),
  )[0] as string;
  put("pc.cursor", { ledgers: { [key]: copied }, plans: {} });
  let n = 1;
  const beat = setInterval(
    () => put("_.lease", { n: ++n, ok: n - 1, term: 2 }),
    20,
  );
  noteCharge(r.home, {
    ...charge,
    ...{ host: "127.0.0.1", tcpPort: 2, wsPort: 1, notice: null, setup },
  });
  const before = next.puts();
  await feed?.pass(); // the back-off of a minute is not waited for
  expect(next.logs.size).toBe(3);
  expect([...next.logs.keys()].sort()).toEqual([...old.logs.keys()].sort());
  expect(next.puts()).toBeGreaterThan(before);
  // And it keeps its position in that store for the next one.
  expect(
    JSON.parse(next.kv.get("$KV.charge.pc.cursor") ?? "").ledgers[key],
  ).toBe(readFileSync(ledger).length);

  // The holder stands still: what is sent does not count, so the position stays and it is sent again.
  clearInterval(beat);
  feed?.close();
  appendRecords(r, 1);
  const at = readFileSync(join(storeDir(r.home), POSITIONS_FILE), "utf8");
  setup.leaseMs = 300;
  put("_.term", { ...charge, setup });
  await feed?.pass();
  expect(feed?.status().lastError).toContain("not confirmed");
  expect(readFileSync(join(storeDir(r.home), POSITIONS_FILE), "utf8")).toBe(at);
}, 20_000);

// Task P30.SS1.SH1.T13: a restarted watcher kept the live status of agents whose terminals ended before the restart, so
// the windows counted 8 agents running where `fleetctl agent ls` had 4 (Mac T230, T231, T234 "working" since 21 Dec).
test("after a start, an agent of this machine with a live status but no terminal any more loses its status", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  store.kv.set(
    "$KV.agents.pc.dock.T1",
    JSON.stringify({ task: "T1", name: "cmd-t1", live: { status: "working" } }),
  );
  store.kv.set(
    "$KV.agents.pc.dock.T2",
    JSON.stringify({ task: "T2", name: "cmd-t2", live: { status: "working" } }),
  );
  store.kv.set(
    "$KV.agents.mac.dock.T9",
    JSON.stringify({ task: "T9", live: { status: "working" } }),
  );
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    spacedocks: () => [{ name: "dock", path: r.dock }],
    agentPass: async () => [
      { spacedock: "dock", agents: [{ task: "T2", status: "working" }] },
    ],
  });
  await feed?.pass();
  const v = (k: string) => JSON.parse(store.kv.get(k) ?? "null");
  expect(v("$KV.agents.pc.dock.T1").live).toBeUndefined();
  expect(v("$KV.agents.pc.dock.T1").name).toBe("cmd-t1");
  expect(v("$KV.agents.pc.dock.T2").live.status).toBe("working");
  expect(v("$KV.agents.mac.dock.T9").live.status).toBe("working"); // another machine's: never touched
});

test("the one-off clear: this machine's stored live agents, and the puts that take the status off the ended ones", async () => {
  const store = fakeStore();
  store.kv.set(
    "$KV.agents.pc.dock.T1",
    JSON.stringify({ task: "T1", name: "cmd-t1", live: { status: "working" } }),
  );
  store.kv.set(
    "$KV.agents.pc.dock.T2",
    JSON.stringify({ task: "T2", live: { status: "working" } }),
  );
  store.kv.set("$KV.agents.pc.dock.T3", JSON.stringify({ task: "T3" }));
  store.kv.set(
    "$KV.agents.mac.dock.T9",
    JSON.stringify({ task: "T9", live: { status: "working" } }),
  );
  const c = await store.connect();
  const stored = await storedLiveAgents(c, "pc");
  expect([...stored.keys()].sort()).toEqual([
    "agents/pc.dock.T1",
    "agents/pc.dock.T2",
  ]);
  expect(endedAgentChanges(stored, new Set(["agents/pc.dock.T2"]))).toEqual([
    {
      bucket: "agents",
      key: "pc.dock.T1",
      op: "put",
      value: { task: "T1", name: "cmd-t1" },
    },
  ]);
});

test("a pass that could not read the terminals (null) takes no status off", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  store.kv.set(
    "$KV.agents.pc.dock.T1",
    JSON.stringify({ task: "T1", live: { status: "working" } }),
  );
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    spacedocks: () => [{ name: "dock", path: r.dock }],
    agentPass: async () => null,
  });
  await feed?.pass();
  expect(
    JSON.parse(store.kv.get("$KV.agents.pc.dock.T1") ?? "null").live.status,
  ).toBe("working");
});

test("a ledger record is put, and the position moves only after the put is confirmed", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    spacedocks: () => [{ name: "dock", path: r.dock }],
  });
  expect(feed).not.toBeNull();
  appendRecords(r, 1);
  await feed?.pass();
  // the record is in the log and counted in the dock's activity
  expect([...store.logs.keys()].some((k) => k.startsWith("log.pc.dock."))).toBe(
    true,
  );
  expect(store.kv.has("$KV.spacedocks.pc.dock.activity")).toBe(true);
  const pos = JSON.parse(
    readFileSync(join(storeDir(r.home), POSITIONS_FILE), "utf8"),
  ) as Record<string, number>;
  const size = readFileSync(
    join(r.dock, ".fleet", "ledger", "events.jsonl"),
  ).length;
  expect(Object.values(pos)).toEqual([size]);
});

test("store down: the position stays, the feed backs off, and once back every record arrives once in effect", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  let clock = 1_000_000;
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    now: () => clock,
    backoffMs: 1000,
    backoffMaxMs: 8000,
    spacedocks: () => [{ name: "dock", path: r.dock }],
  });
  appendRecords(r, 5);
  await feed?.pass();
  expect(store.logs.size).toBe(5);

  store.setUp(false);
  appendRecords(r, 50);
  await feed?.pass();
  expect(feed?.status().failures).toBe(1);
  // inside the back-off nothing is tried
  clock += 500;
  await feed?.pass();
  expect(feed?.status().failures).toBe(1);
  // the wait doubles: 1 s, 2 s, 4 s, then stays at the longest
  clock += 600;
  await feed?.pass();
  expect(feed?.status().failures).toBe(2);
  clock += 1500;
  await feed?.pass();
  expect(feed?.status().failures).toBe(2);
  clock += 600;
  await feed?.pass();
  expect(feed?.status().failures).toBe(3);
  expect(store.logs.size).toBe(5);

  store.setUp(true);
  clock += 10_000;
  await feed?.pass();
  expect(feed?.status().failures).toBe(0);
  expect(store.logs.size).toBe(55);
  // counted once each in the activity value
  const act = JSON.parse(
    store.kv.get("$KV.spacedocks.pc.dock.activity") as string,
  ) as { days: Record<string, Record<string, number>> };
  const total = Object.values(act.days).reduce(
    (n, d) => n + Object.values(d).reduce((a, b) => a + b, 0),
    0,
  );
  expect(total).toBe(55);
});

test("a break in the middle of a batch resends the whole batch and nothing counts twice", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  let clock = 0;
  let failAfter = 3;
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    now: () => clock,
    backoffMs: 1,
    spacedocks: () => [{ name: "dock", path: r.dock }],
    connect: async () => {
      const c = await store.connect();
      const inner = c.request.bind(c);
      c.request = async (s, p, ms, h) => {
        if (s.startsWith("$KV.") || s.startsWith("log.")) {
          if (failAfter-- === 0) throw new NatsError("broken");
        }
        return inner(s, p, ms, h);
      };
      return c;
    },
  });
  appendRecords(r, 10, "usage.tokens");
  await feed?.pass();
  expect(feed?.status().failures).toBe(1);
  clock += 10;
  await feed?.pass();
  expect(feed?.status().failures).toBe(0);
  const day = [...store.kv.keys()].filter((k) => k.includes(".day."));
  expect(day.length).toBe(1);
  // positions say everything was sent
  const pos = JSON.parse(
    readFileSync(join(storeDir(r.home), POSITIONS_FILE), "utf8"),
  ) as Record<string, number>;
  expect(Object.values(pos)[0]).toBe(
    readFileSync(join(r.dock, ".fleet", "ledger", "events.jsonl")).length,
  );
});

test("a plan task that changed is one put, not the whole plan; a task gone is deleted", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const plan = join(r.dock, ".fleet", "ledger", "plan.json");
  const items = (title: string) => [
    { id: "P1.T1", level: "task", title, status: "todo" },
    { id: "P1.T2", level: "task", title: "two", status: "todo" },
    { id: "P1.T3", level: "task", title: "three", status: "todo" },
  ];
  const write = (its: unknown[]) =>
    writeFileSync(plan, JSON.stringify({ title: "plan", items: its }));
  mkdirSync(join(r.dock, ".fleet"), { recursive: true });
  write(items("one"));
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    spacedocks: () => [{ name: "dock", path: r.dock }],
  });
  await feed?.pass();
  expect(store.kv.has("$KV.tasks.pc.dock.P1.T2")).toBe(true);
  const before = store.puts();
  await Bun.sleep(20); // a new write time
  write(items("one, changed"));
  await feed?.pass();
  const taskPuts = store.puts() - before;
  // the changed task, the spacedock's summary under its three keys and the machine's own beat at most; never the
  // three tasks
  expect(
    JSON.parse(store.kv.get("$KV.tasks.pc.dock.P1.T1") as string).title,
  ).toBe("one, changed");
  expect(taskPuts).toBeLessThanOrEqual(5);
  const before2 = store.puts();
  await Bun.sleep(20);
  write(items("one, changed").slice(0, 2));
  await feed?.pass();
  expect(store.deleted).toContain("$KV.tasks.pc.dock.P1.T3");
  expect(store.puts() - before2).toBeLessThanOrEqual(5);
});

// Task P21.SS2.SH1.T2: a card's number of comments travels with its row.
test("a task's row carries its number of comments: a report in the ledger alone changes it, another record does not", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const ledger = join(r.dock, ".fleet", "ledger");
  const key = "$KV.tasks.pc.dock.P1.T1";
  const row = () => JSON.parse(store.kv.get(key) as string);
  writeFileSync(
    join(ledger, "plan.json"),
    JSON.stringify({
      title: "plan",
      items: [
        { id: "P1", level: "epic", title: "P", status: "todo" },
        { id: "P1.T1", level: "task", title: "one", status: "todo" },
      ],
    }),
  );
  const make = () =>
    createFeed({
      fleetHome: r.home,
      secrets: r.secrets,
      connect: store.connect,
      spacedocks: () => [{ name: "dock", path: r.dock }],
    });
  const feed = make();
  await feed?.pass();
  expect(row().comments).toBe(0);
  // Only a Task has a card.
  expect(store.kv.get("$KV.tasks.pc.dock.P1")).not.toContain("comments");
  appendRecords(r, 1, "ship.report");
  await feed?.push();
  expect(row().comments).toBe(1);
  // A record no card shows puts no row again (the space added after it is still there).
  store.kv.set(key, `${store.kv.get(key)} `);
  appendRecords(r, 1);
  await feed?.push();
  expect(store.kv.get(key)?.endsWith(" ")).toBe(true);
  // Rows an older watcher put have no number: the first pass after the update gives them one, the plan unchanged.
  const hashes = join(storeDir(r.home), "plan-hashes.json");
  const kept = JSON.parse(readFileSync(hashes, "utf8"));
  for (const p of Object.values(kept) as { keys: Record<string, string> }[])
    p.keys["tasks/pc.dock.P1.T1"] = "an older row";
  writeFileSync(hashes, JSON.stringify(kept));
  store.kv.set(key, JSON.stringify({ id: "P1.T1" }));
  await make()?.pass();
  expect(row().comments).toBe(1);
});

// Task P30.SS1.SH1.T27: the windows counted landing records with no recorded end, 171 with nothing in any queue.
test("a project's listing carries its landing queue, without the landed ones, and [] when nothing waits", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    spacedocks: () => [{ name: "dock", path: r.dock }],
  });
  const landing = () =>
    [...store.kv]
      .filter(([k]) => k.endsWith("listing"))
      .map(([, v]) => JSON.parse(v).landing);
  await feed?.pass();
  expect(landing()).toEqual([[]]);
  const entry = (task: string, state: string) => ({
    task,
    state,
    accepted_at: "2026-12-24T08:00:00Z",
    updated_at: "2026-12-24T08:00:00Z",
    steps: [],
    catchups: 0,
    warnings: [],
  });
  mkdirSync(join(r.dock, ".fleet", "land"), { recursive: true });
  writeFileSync(
    join(r.dock, ".fleet", "land", "queue.json"),
    JSON.stringify({
      schema_version: 1,
      entries: [entry("T1", "landed"), entry("T2", "queued")],
    }),
  );
  await feed?.pass();
  expect(landing()).toEqual([
    [{ task: "T2", state: "queued", accepted_at: "2026-12-24T08:00:00Z" }],
  ]);
});

// Task P30.SS1.SH1.T13: the Changes tab said "No berth yet" of a task that has one.
test("the listing of the project whose charter has the Director carries its limits, read again when the charter changes", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const file = join(r.dock, ".fleet", "ops.toml");
  mkdirSync(join(r.dock, ".fleet"), { recursive: true });
  const example = readFileSync(
    join(import.meta.dir, "..", "examples", "ops.toml"),
    "utf8",
  );
  const charter = (n: number) =>
    writeFileSync(
      file,
      applyDirectorEdit(example, {
        kind: "cap",
        target: "claude-code",
        value: n,
      }),
    );
  charter(20);
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    spacedocks: () => [{ name: "dock", path: r.dock }],
  });
  const caps = () =>
    [...store.kv]
      .filter(([k]) => k.endsWith("listing"))
      .map(([, v]) => JSON.parse(v).director?.caps["claude-code"]);
  await feed?.pass();
  expect(caps()).toEqual([20]);
  charter(19);
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  await feed?.pass();
  expect(caps()).toEqual([19]);
});

test("a project's listing carries its berths, read once a minute, and keeps the last ones when git fails", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  let now = Date.parse("2026-12-23T10:00:00Z");
  let reads = 0;
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    now: () => now,
    spacedocks: () => [{ name: "dock", path: r.dock }],
    berths: () => {
      reads += 1;
      if (reads > 1) throw new Error("git did not answer");
      return [{ task: "P1.SS1.SH1.T1", branch: "fleet/x", path: "/b" }];
    },
  });
  const berths = () =>
    [...store.kv]
      .filter(([k]) => k.endsWith("listing"))
      .map(([, v]) => JSON.parse(v).berths);
  await feed?.pass();
  expect(berths()).toEqual([
    [{ task: "P1.SS1.SH1.T1", branch: "fleet/x", path: "/b" }],
  ]);
  now += 10_000;
  await feed?.pass();
  expect(reads).toBe(1);
  now += 60_000;
  await feed?.pass();
  expect(reads).toBe(2);
  expect(berths()[0]).toHaveLength(1);
});

test("the summary follows the plan, and a feed started again puts it only when it changed", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const plan = join(r.dock, ".fleet", "ledger", "plan.json");
  const write = (status: string) =>
    writeFileSync(
      plan,
      JSON.stringify({
        title: "plan",
        items: [
          { id: "P1.T1", level: "task", title: "one", status },
          { id: "P1.T2", level: "task", title: "two", status: "todo" },
        ],
      }),
    );
  mkdirSync(join(r.dock, ".fleet"), { recursive: true });
  write("todo");
  const make = () =>
    createFeed({
      fleetHome: r.home,
      secrets: r.secrets,
      connect: store.connect,
      spacedocks: () => [{ name: "dock", path: r.dock }],
    });
  const key = "$KV.spacedocks.pc.dock.summary";
  const counts = () => JSON.parse(store.kv.get(key) as string).counts;
  await make()?.pass();
  expect(counts()).toEqual({ "task:todo": 2 });
  // Started again with nothing new: the summary it works out is the one the store holds, so it is not put (the space
  // added after it is still there).
  store.kv.set(key, `${store.kv.get(key)} `);
  const again = make();
  await again?.pass();
  expect(store.kv.get(key)?.endsWith(" ")).toBe(true);
  await Bun.sleep(20);
  write("doing");
  await again?.pass();
  expect(counts()).toEqual({ "task:doing": 1, "task:todo": 1 });
  // The connection is lost and the store's summary with it: the next connection reads the values again and puts it.
  store.setUp(false);
  write("todo");
  await again?.pass();
  store.kv.delete(key);
  store.setUp(true);
  await Bun.sleep(1100); // past the feed's first back-off
  await again?.pass();
  expect(counts()).toEqual({ "task:todo": 2 });
});

test("a feed started again on the same positions does not resend, and reads values it needs from the store", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const make = () =>
    createFeed({
      fleetHome: r.home,
      secrets: r.secrets,
      connect: store.connect,
      spacedocks: () => [{ name: "dock", path: r.dock }],
    });
  appendRecords(r, 4, "usage.tokens");
  await make()?.pass();
  const after = store.puts();
  appendRecords(r, 1, "usage.tokens");
  const second = make();
  await second?.pass();
  const day = [...store.kv.entries()].find(([k]) => k.includes(".day."));
  const v = JSON.parse((day as [string, string])[1]) as { seen?: unknown };
  expect(v.seen).toBeDefined();
  expect(store.puts()).toBeGreaterThan(after);
  // five records counted: the new one added to what the store held, not to nothing
  const act = JSON.parse(
    store.kv.get("$KV.spacedocks.pc.dock.activity") as string,
  ) as { days: Record<string, Record<string, number>> };
  expect(
    Object.values(act.days).reduce(
      (n, d) => n + Object.values(d).reduce((a, b) => a + b, 0),
      0,
    ),
  ).toBe(5);
});

test("a value over the store's limit is not sent: the feed logs it once and keeps feeding (T224)", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const lines: string[] = [];
  let clock = 1_000_000;
  const huge = "x".repeat(65 * 1024 * 1024);
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    now: () => clock,
    log: (l) => lines.push(l),
    spacedocks: () => [{ name: "dock", path: r.dock }],
    machinePass: () =>
      ({ reachable: true, supervisor: huge }) as unknown as MachinePass,
  });
  appendRecords(r, 2);
  await feed?.pass();
  expect(feed?.status().failures).toBe(0);
  expect(feed?.status().connected).toBe(true);
  expect(store.logs.size).toBe(2);
  expect(store.kv.has("$KV.fleet.pc._.machine")).toBe(false);
  const said = lines.filter((l) => l.includes("fleet/pc._.machine"));
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("over the store's");
  // the next passes go on: a new record arrives; the same refusal is not said again every pass
  clock += 10_000;
  appendRecords(r, 1);
  await feed?.pass();
  clock += 10_000;
  await feed?.pass();
  expect(store.logs.size).toBe(3);
  expect(feed?.status().failures).toBe(0);
  expect(lines.filter((l) => l.includes("fleet/pc._.machine"))).toHaveLength(1);
});

test("the PC's 1.24 MB failure-log report reaches the store in parts and the feed keeps going (T224)", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const lines: string[] = [];
  const entries = Array.from({ length: 450 }, (_, i) => ({
    id: `F${i}`,
    what_happened: "the agent said done before it ran the test. ".repeat(60),
  }));
  const waste = { ok: true, json: { count: 450, entries, file: "W:/log.md" } };
  const feed = createFeed({
    fleetHome: r.home,
    secrets: r.secrets,
    connect: store.connect,
    log: (l) => lines.push(l),
    spacedocks: () => [{ name: "dock", path: r.dock }],
    spendPass: async () => ({
      panel: { ok: true, json: {} },
      history: { ok: true, json: {} },
      usage: { ok: true, json: {} },
      waste,
    }),
  });
  await feed?.pass(); // starts the spend read
  await Bun.sleep(10);
  appendRecords(r, 1);
  await feed?.pass(); // puts it
  expect(feed?.status().failures).toBe(0);
  expect(lines.filter((l) => l.includes("over the store's"))).toEqual([]);
  const parts = [...store.kv.keys()].filter((k) =>
    k.startsWith("$KV.spend.pc._.waste.part."),
  );
  expect(parts.length).toBeGreaterThan(10);
  const head = JSON.parse(store.kv.get("$KV.spend.pc._.waste") as string);
  expect(head.parts).toBe(parts.length);
  expect(store.logs.size).toBe(1);
});

test("coalesce keeps the last put of a key and every log line", () => {
  const out = coalesce([
    { bucket: "tasks", key: "a", op: "put", value: 1 },
    { bucket: "tasks", key: "a", op: "put", value: 2 },
    { bucket: "tasks", key: "b", op: "delete" },
  ]);
  expect(out).toEqual([
    { bucket: "tasks", key: "a", op: "put", value: 2 },
    { bucket: "tasks", key: "b", op: "delete" },
  ]);
});

// ------------------------------------------------------------------ inside the watcher

async function watcherRig(joined: boolean) {
  const root = mkdtempSync(join(tmpdir(), "livestore-feed-w-"));
  dirs.push(root);
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo });
  process.env.FLEET_HOME = home;
  commission(repo);
  const secrets = {
    backend: memBackend(),
    fleetHome: home,
    platform: "linux" as const,
  };
  await storeSecret("livestore-feed", "pw", { ...secrets, kind: "password" });
  if (joined)
    writeJoin(home, {
      machine: "pc",
      hub: "mac",
      host: "127.0.0.1",
      tcpPort: 4222,
      wsPort: 8080,
      joinedAt: new Date().toISOString(),
    });
  return { repo, home, secrets };
}

const quiet = {
  connect: null,
  pollMs: 50,
  verifyMs: null,
  monitorMs: null,
  providerMs: null,
  routeMs: null,
  memoryMs: null,
  budgetCheckMs: null,
} as const;

/** Only ends a wait for what never comes; how long it takes is the machine's doing, so nothing is read from it. */
const HANG_MS = 30_000;

test("the watcher feeds a record written while it runs into the store", async () => {
  const w = await watcherRig(true);
  const store = fakeStore();
  const stop = new AbortController();
  const done = runWatcher({
    ...quiet,
    fleetHome: w.home,
    signal: stop.signal,
    liveFeed: { connect: store.connect, secrets: w.secrets },
  });
  try {
    await Bun.sleep(300);
    await appendEvent(w.repo, {
      kind: "message.say",
      actor: "a",
      data: { from: "a", to: "b", text: "live store test" },
    });
    // That the write itself wakes the feed, and not its timed pass, is shown in test/feed-events.test.ts.
    await waitFor(async () => store.logs.size > 0, HANG_MS);
    expect(store.logs.size).toBe(1);
  } finally {
    stop.abort();
    await done;
  }
});

test("the watcher on a machine that has not joined writes nothing for the store and never connects", async () => {
  const w = await watcherRig(false);
  const stop = new AbortController();
  let passes = 0;
  const done = runWatcher({
    ...quiet,
    fleetHome: w.home,
    signal: stop.signal,
    onPass: () => {
      passes++;
    },
    liveFeed: {
      connect: async () => {
        throw new Error("must not connect");
      },
    },
  });
  await appendEvent(w.repo, { kind: "message.say", actor: "a", data: {} });
  while (passes < 5) await Bun.sleep(20);
  stop.abort();
  await done;
  expect(existsSync(join(w.home, "live-store"))).toBe(false);
});

test("a watcher that started before the join starts feeding after it, with no restart (T216)", async () => {
  const w = await watcherRig(false);
  const store = fakeStore();
  const stop = new AbortController();
  const done = runWatcher({
    ...quiet,
    fleetHome: w.home,
    signal: stop.signal,
    liveFeed: { connect: store.connect, secrets: w.secrets },
  });
  try {
    await Bun.sleep(300);
    await appendEvent(w.repo, { kind: "message.say", actor: "a", data: {} });
    await Bun.sleep(300);
    expect(store.logs.size).toBe(0);
    // `fleetctl livestore join` writes the join file while the watcher runs.
    writeJoin(w.home, {
      machine: "pc",
      hub: "mac",
      host: "127.0.0.1",
      tcpPort: 4222,
      wsPort: 8080,
      joinedAt: new Date().toISOString(),
    });
    await waitFor(async () => store.logs.size > 0, HANG_MS);
    expect(store.logs.size).toBeGreaterThan(0);
  } finally {
    stop.abort();
    await done;
  }
});

// ------------------------------------------------------------------ a real server

const useDocker = process.env.FLEET_LIVESTORE_TEST_DOCKER === "1";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

async function waitFor<T>(
  f: () => Promise<T | null | undefined | false>,
  ms: number,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await f();
      if (v) return v;
    } catch {
      /* not yet */
    }
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(25);
  }
}

test.skipIf(!useDocker)(
  "a real server: a record is in the store within 1 s; 50 records appended while it is stopped all arrive, once each",
  async () => {
    const port = await freePort();
    const name = `fleet-live-store-feed-test-${port}`;
    const started = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:4222`,
        "nats:2.15.4-alpine",
        "-js",
      ],
      { encoding: "utf8" },
    );
    expect(started.status).toBe(0);
    const r = await rig();
    r.join(port);
    try {
      let probe: NatsConn | undefined;
      await waitFor(async () => {
        probe = await connectNats(`nats://127.0.0.1:${port}`, {
          user: "pc-feed",
          pass: "pw",
        });
        return true;
      }, 15_000);
      const feed = createFeed({
        fleetHome: r.home,
        secrets: r.secrets,
        spacedocks: () => [{ name: "dock", path: r.dock }],
        backoffMs: 200,
        backoffMaxMs: 500,
      });
      let stop = false;
      const loop = (async () => {
        while (!stop) {
          await feed?.pass();
          await Bun.sleep(100);
        }
      })();
      try {
        // one record, in the store within 1 s
        const t0 = Date.now();
        appendRecords(r, 1);
        const got = await waitFor(
          async () =>
            probe !== undefined &&
            (await kvGet(probe, "spacedocks", "pc.dock.activity")),
          3000,
        );
        expect(got).toBeTruthy();
        expect(Date.now() - t0).toBeLessThan(1000);

        // stop the store, append 50, start it again
        spawnSync("docker", ["stop", name]);
        probe?.close();
        appendRecords(r, 50);
        await Bun.sleep(1200);
        spawnSync("docker", ["start", name]);
        await waitFor(async () => {
          probe = await connectNats(`nats://127.0.0.1:${port}`, {
            user: "pc-feed",
            pass: "pw",
          });
          return true;
        }, 15_000);
        const total = async (): Promise<number> => {
          const v = await kvGet(
            probe as NatsConn,
            "spacedocks",
            "pc.dock.activity",
          );
          if (v === null) return 0;
          const a = JSON.parse(v.value) as {
            days: Record<string, Record<string, number>>;
          };
          return Object.values(a.days).reduce(
            (n, d) => n + Object.values(d).reduce((x, y) => x + y, 0),
            0,
          );
        };
        await waitFor(async () => (await total()) === 51, 20_000);
        expect(await total()).toBe(51);
        const info = await (probe as NatsConn).request(
          "$JS.API.STREAM.INFO.LOG",
          "",
        );
        expect(
          (JSON.parse(info.data) as { state: { messages: number } }).state
            .messages,
        ).toBe(51);
      } finally {
        stop = true;
        await loop;
        probe?.close();
        feed?.close();
      }
    } finally {
      spawnSync("docker", ["rm", "-f", name]);
    }
  },
  120_000,
);

test.skipIf(!useDocker)(
  "a real server at the shipped 64MB limit (T231): a 1.3 MB report arrives in parts, a 1.3 MB value arrives whole, and the feed keeps going (T224)",
  async () => {
    const port = await freePort();
    const name = `fleet-live-store-feed-test-${port}`;
    const conf = mkdtempSync(join(tmpdir(), "feed-nats-"));
    writeFileSync(join(conf, "nats.conf"), "max_payload: 64MB\njetstream {}\n");
    const started = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        name,
        "-p",
        `127.0.0.1:${port}:4222`,
        "-v",
        `${conf}:/etc/natsx:ro`,
        "nats:2.15.4-alpine",
        "--config",
        "/etc/natsx/nats.conf",
      ],
      { encoding: "utf8" },
    );
    expect(started.status).toBe(0);
    const r = await rig();
    r.join(port);
    const lines: string[] = [];
    try {
      let probe: NatsConn | undefined;
      await waitFor(async () => {
        probe = await connectNats(`nats://127.0.0.1:${port}`, {
          user: "pc-feed",
          pass: "pw",
        });
        return true;
      }, 15_000);
      const entries = Array.from({ length: 450 }, (_, i) => ({
        id: `F${i}`,
        what_happened: "the agent said done before it ran the test. ".repeat(
          65,
        ),
      }));
      const waste = {
        ok: true,
        json: { count: 450, entries, file: "W:/log.md" },
      };
      expect(Buffer.byteLength(JSON.stringify(waste))).toBeGreaterThan(
        1_240_000,
      );
      const feed = createFeed({
        fleetHome: r.home,
        secrets: r.secrets,
        spacedocks: () => [{ name: "dock", path: r.dock }],
        log: (l) => lines.push(l),
        backoffMs: 200,
        backoffMaxMs: 500,
        machinePass: () =>
          ({
            reachable: true,
            supervisor: "x".repeat(1_300_000),
          }) as unknown as MachinePass,
        spendPass: async () => ({
          panel: { ok: true, json: {} },
          history: { ok: true, json: {} },
          usage: { ok: true, json: {} },
          waste,
        }),
      });
      try {
        await feed?.pass();
        await Bun.sleep(20);
        appendRecords(r, 1);
        await feed?.pass();
        appendRecords(r, 1);
        await feed?.pass();
        expect(feed?.status().failures).toBe(0);
        expect(feed?.status().lastError).toBeUndefined();
        const head = await kvGet(probe as NatsConn, "spend", "pc._.waste");
        const h = JSON.parse(head?.value ?? "{}") as { parts: number };
        let text = "";
        for (let i = 0; i < h.parts; i++) {
          const p = await kvGet(
            probe as NatsConn,
            "spend",
            `pc._.waste.part.${i}`,
          );
          text += (JSON.parse(p?.value ?? "{}") as { text: string }).text;
        }
        expect(JSON.parse(text)).toEqual(waste);
        expect(
          await kvGet(probe as NatsConn, "fleet", "pc._.machine"),
        ).not.toBeNull();
        expect(
          lines.filter((l) => l.includes("over the store's")),
        ).toHaveLength(0);
        const info = await (probe as NatsConn).request(
          "$JS.API.STREAM.INFO.LOG",
          "",
        );
        expect(
          (JSON.parse(info.data) as { state: { messages: number } }).state
            .messages,
        ).toBe(2);
      } finally {
        probe?.close();
        feed?.close();
      }
    } finally {
      spawnSync("docker", ["rm", "-f", name]);
    }
  },
  120_000,
);
