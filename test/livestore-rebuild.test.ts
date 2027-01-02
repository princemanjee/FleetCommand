// fleetctl livestore rebuild (P26.SS2.SH1.T3): throw the store away and fill it again from the records.
// Most tests run against a store held in memory that keeps delete markers and lists subjects as JetStream does.
// The last test runs against a real NATS server when asked: `FLEET_LIVESTORE_TEST_DOCKER=1 bun test
// test/livestore-rebuild.test.ts` starts a throwaway container on a random port (never the live store).
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLiveStoreCommand } from "../src/live-store-cli.ts";
import {
  createFeed,
  PLAN_HASHES_FILE,
  POSITIONS_FILE,
} from "../src/livestore-feed.ts";
import { type JoinRecord, writeJoin } from "../src/livestore-health.ts";
import {
  connectNats,
  kvGet,
  type NatsConn,
  NatsError,
  type NatsMessage,
} from "../src/livestore-nats.ts";
import { desiredState, rebuild } from "../src/livestore-rebuild.ts";
import { storeDir } from "../src/livestore-users.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";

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
  docks: () => { name: string; path: string }[];
  secrets: { backend: SecretBackend; fleetHome: string; platform: "linux" };
  join: (port?: number) => void;
}

async function rig(): Promise<Rig> {
  const root = mkdtempSync(join(tmpdir(), "livestore-rebuild-"));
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
    docks: () => [{ name: "dock", path: dock }],
    secrets,
    join: (port = 4222) => {
      const j: JoinRecord = {
        machine: "pc",
        hub: "mac",
        host: "127.0.0.1",
        tcpPort: port,
        wsPort: 8080,
        joinedAt: "2026-12-20T00:00:00.000Z",
      };
      writeJoin(home, j);
    },
  };
}

let seq = 0;
function line(kind: string, data: Record<string, unknown> = {}): string {
  seq += 1;
  return `${JSON.stringify({
    v: 1,
    id: `rec-${seq}`,
    ts: new Date(Date.UTC(2026, 11, 19, 10, 0, seq)).toISOString(),
    kind,
    actor: "cmd-P1.T1",
    data,
  })}\n`;
}

/** A ledger with an agent's life, an ask and an answer, talk, and some spend. */
function fillLedger(r: Rig): void {
  const f = join(r.dock, ".fleet", "ledger", "events.jsonl");
  appendFileSync(f, line("ship.dispatch", { task: "P1.T1", model: "opus" }));
  appendFileSync(f, line("ship.report", { state: "working", line: "on it" }));
  appendFileSync(
    f,
    line("approval.ask", { id: "P1.T1.D1", question: "which?", options: [] }),
  );
  appendFileSync(f, line("message.say", { from: "a", to: "b", text: "hi" }));
  appendFileSync(
    f,
    line("usage.tokens", { model: "opus", input: 10, output: 5 }),
  );
}

function writePlan(r: Rig, tasks: string[]): void {
  writeFileSync(
    join(r.dock, ".fleet", "ledger", "plan.json"),
    JSON.stringify({
      title: "Dock",
      project: "dock",
      items: tasks.map((id) => ({
        id,
        type: "task",
        level: "task",
        title: `task ${id}`,
        status: "todo",
      })),
    }),
  );
}

/**
 * A store in memory that answers like JetStream for the calls the feed and the rebuild make: a delete leaves a
 * marker (the subject stays, as in the real server), STREAM.INFO lists subjects, MSG.GET returns the marker's
 * headers.
 */
function fakeStore() {
  // subject -> { data, del }
  const streams = new Map<
    string,
    Map<string, { data: string; del: boolean }>
  >();
  let n = 0;
  const streamOf = (subject: string): string | null => {
    if (subject.startsWith("$KV.")) return `KV_${subject.split(".")[1]}`;
    if (subject.startsWith("log.")) return "LOG";
    return null;
  };
  const get = (s: string) => {
    let m = streams.get(s);
    if (m === undefined) {
      m = new Map();
      streams.set(s, m);
    }
    return m;
  };
  const writes: string[] = [];
  const match = (filter: string, subject: string): boolean => {
    const f = filter.split(".");
    const s = subject.split(".");
    for (let i = 0; i < f.length; i++) {
      if (f[i] === ">") return s.length > i;
      if (i >= s.length) return false;
      if (f[i] !== "*" && f[i] !== s[i]) return false;
    }
    return f.length === s.length;
  };
  const connect = async (): Promise<NatsConn> => ({
    errors: [],
    close() {},
    async request(subject, payload, _ms, headers): Promise<NatsMessage> {
      const ok = (j: unknown): NatsMessage => ({
        subject: "r",
        data: JSON.stringify(j),
      });
      if (subject.startsWith("$JS.API.STREAM.CREATE.")) {
        get(subject.slice("$JS.API.STREAM.CREATE.".length));
        return ok({});
      }
      if (subject.startsWith("$JS.API.STREAM.INFO.")) {
        const s = get(subject.slice("$JS.API.STREAM.INFO.".length));
        const req = (payload === "" ? {} : JSON.parse(payload)) as {
          subjects_filter?: string;
          offset?: number;
        };
        const all = [...s.keys()].filter(
          (k) =>
            req.subjects_filter === undefined || match(req.subjects_filter, k),
        );
        const offset = req.offset ?? 0;
        const limit = 3; // small pages, so paging is exercised
        const page = all.slice(offset, offset + limit);
        return ok({
          state: {
            messages: s.size,
            num_subjects: s.size,
            subjects: Object.fromEntries(page.map((k) => [k, 1])),
          },
          total: all.length,
          offset,
          limit,
        });
      }
      if (subject.startsWith("$JS.API.STREAM.MSG.GET.")) {
        const s = get(subject.slice("$JS.API.STREAM.MSG.GET.".length));
        const want = (JSON.parse(payload) as { last_by_subj: string })
          .last_by_subj;
        const v = s.get(want);
        if (v === undefined)
          return ok({ error: { code: 404, err_code: 10037 } });
        return ok({
          message: {
            subject: want,
            data: Buffer.from(v.data).toString("base64"),
            ...(v.del
              ? {
                  hdrs: Buffer.from(
                    "NATS/1.0\r\nKV-Operation: DEL\r\n\r\n",
                  ).toString("base64"),
                }
              : {}),
            time: "2026-12-20T00:00:00Z",
          },
        });
      }
      const st = streamOf(subject);
      if (st !== null) {
        if (!streams.has(st)) return { subject: "r", data: "", status: 503 };
        n += 1;
        writes.push(subject);
        const del = (headers ?? []).some((h) => /KV-Operation:\s*DEL/.test(h));
        get(st).set(subject, { data: payload, del });
        return ok({ seq: n });
      }
      throw new NatsError(`unexpected ${subject}`);
    },
  });
  /** Live keys of a bucket (delete markers left out). */
  const keys = (bucket: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [k, v] of streams.get(`KV_${bucket}`) ?? [])
      if (!v.del) out.set(k.slice(`$KV.${bucket}.`.length), v.data);
    return out;
  };
  return {
    connect,
    keys,
    streams,
    writes,
    put: (bucket: string, key: string, value: unknown) =>
      get(`KV_${bucket}`).set(`$KV.${bucket}.${key}`, {
        data: JSON.stringify(value),
        del: false,
      }),
    wipe: () => streams.clear(),
  };
}

const opts = (r: Rig, store: ReturnType<typeof fakeStore>) => ({
  fleetHome: r.home,
  secrets: r.secrets,
  connect: store.connect,
  spacedocks: r.docks,
});

test("not joined: a plain sentence, nothing read or written", async () => {
  const r = await rig();
  await expect(
    rebuild({
      fleetHome: r.home,
      secrets: r.secrets,
      spacedocks: r.docks,
      connect: async () => {
        throw new Error("must not connect");
      },
    }),
  ).rejects.toThrow(/has not joined the live store/);
});

test("rebuild puts every key the ledger and the plan make; run again, it changes nothing", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1", "P1.T1", "P1.T2"]);
  const store = fakeStore();

  const first = await rebuild(opts(r, store));
  expect(first.changed).toBeGreaterThan(0);
  expect(first.deleted).toBe(0);
  // the plan's tasks and its head, the ask, the agent, the spend day, the dock's values, the log lines
  expect([...store.keys("tasks").keys()].sort()).toEqual([
    "pc.dock.P1",
    "pc.dock.P1.T1",
    "pc.dock.P1.T2",
    "pc.dock.plan",
  ]);
  expect(store.keys("agents").has("pc.dock.P1.T1")).toBe(true);
  expect(
    [...store.keys("decisions").keys()].some((k) =>
      k.startsWith("pc.dock.approval-"),
    ),
  ).toBe(true);
  expect(store.keys("spacedocks").has("pc.dock.activity")).toBe(true);
  expect(store.keys("spacedocks").has("pc.dock.listing")).toBe(true);
  expect(store.keys("spend").size).toBeGreaterThan(0);
  expect(first.logAdded).toBeGreaterThan(0);
  expect(first.held.tasks).toBe(4);

  const writes = store.writes.length;
  const second = await rebuild(opts(r, store));
  expect(second.changed).toBe(0);
  expect(second.put).toBe(0);
  expect(second.deleted).toBe(0);
  expect(second.logAdded).toBe(0);
  expect(store.writes.length).toBe(writes);
  expect(second.held).toEqual(first.held);
});

test("keys no record backs are deleted; another machine's keys and the watcher's own are left alone", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1"]);
  const store = fakeStore();
  await rebuild(opts(r, store));
  // a task gone from the plan, a stale agent, a dock that is no longer listed
  store.put("tasks", "pc.dock.P9", { id: "P9" });
  store.put("agents", "pc.dock.P8.T1", { task: "P8.T1", at: "x" });
  store.put("spacedocks", "pc.gone.listing", { name: "gone" });
  // another machine's, the machine's own state, session spend, a suggestion, an agent the watcher sees live
  store.put("tasks", "mac.dock.P9", { id: "P9" });
  store.put("fleet", "pc._.machine", { reachable: true });
  store.put("spend", "pc._.sessions.2026-12-19", { n: 1 });
  store.put("decisions", "pc.dock.suggest.P1.D1", { options: [] });
  store.put("agents", "pc.dock.first-mate", {
    task: "first-mate",
    live: { status: "idle", at: "x" },
    at: "x",
  });

  const res = await rebuild(opts(r, store));
  expect(res.deleted).toBe(3);
  expect(res.put).toBe(2); // the spacedock's summary and head: the First Mate the watcher sees live is in them
  expect(store.keys("tasks").has("pc.dock.P9")).toBe(false);
  expect(store.keys("agents").has("pc.dock.P8.T1")).toBe(false);
  expect(store.keys("spacedocks").has("pc.gone.listing")).toBe(false);
  expect(store.keys("tasks").has("mac.dock.P9")).toBe(true);
  expect(store.keys("fleet").has("pc._.machine")).toBe(true);
  expect(store.keys("spend").has("pc._.sessions.2026-12-19")).toBe(true);
  expect(store.keys("decisions").has("pc.dock.suggest.P1.D1")).toBe(true);
  expect(store.keys("agents").has("pc.dock.first-mate")).toBe(true);

  // the deleted keys stay deleted: a third run changes nothing
  const again = await rebuild(opts(r, store));
  expect(again.changed).toBe(0);
});

test("the watcher's spend reads (panel, history, usage, waste and their parts) survive a rebuild untouched", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1"]);
  const store = fakeStore();
  await rebuild(opts(r, store));
  const kept = [
    "pc._.panel",
    "pc._.history",
    "pc._.usage",
    "pc._.waste",
    "pc._.waste.part.0",
    "pc._.waste.part.1",
  ];
  for (const k of kept) store.put("spend", k, { k });
  // a stale spend day no record backs is still deleted
  store.put("spend", "pc.dock.2001-01-01", { n: 1 });
  const before = Object.fromEntries(store.keys("spend"));
  const res = await rebuild(opts(r, store));
  expect(res.deleted).toBe(1);
  for (const k of kept) expect(store.keys("spend").get(k)).toBe(before[k]);
  expect(store.keys("spend").has("pc.dock.2001-01-01")).toBe(false);
  expect((await rebuild(opts(r, store))).changed).toBe(0);
});

test("a changed value is put back; an agent's live status from the watcher is kept in it", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1"]);
  const store = fakeStore();
  await rebuild(opts(r, store));
  const agent = JSON.parse(
    store.keys("agents").get("pc.dock.P1.T1") as string,
  ) as Record<string, unknown>;
  // the watcher adds the live status; a bad write spoils a task
  store.put("agents", "pc.dock.P1.T1", {
    live: { status: "busy", at: "y" },
    ...agent,
  });
  store.put("tasks", "pc.dock.P1", { title: "wrong" });
  const res = await rebuild(opts(r, store));
  expect(res.put).toBe(3); // the task, and the spacedock's summary and head with the agent live in them
  expect(
    JSON.parse(store.keys("tasks").get("pc.dock.P1") as string).title,
  ).toBe("task P1");
  expect(
    JSON.parse(store.keys("agents").get("pc.dock.P1.T1") as string).live,
  ).toEqual({ status: "busy", at: "y" });
});

test("--dry-run says what would change and changes nothing", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1"]);
  const store = fakeStore();
  const dry = await rebuild({ ...opts(r, store), dryRun: true });
  expect(dry.changed).toBeGreaterThan(0);
  expect(store.writes.length).toBe(0);
  const real = await rebuild(opts(r, store));
  expect(real.put).toBe(dry.put);
  expect(real.logAdded).toBe(dry.logAdded);
});

test("after the store is thrown away, rebuild brings back the same keys and values", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1", "P1.T1"]);
  const store = fakeStore();
  const first = await rebuild(opts(r, store));
  const before = Object.fromEntries(
    ["tasks", "agents", "decisions", "spacedocks", "spend"].map((b) => [
      b,
      Object.fromEntries(store.keys(b)),
    ]),
  );
  store.wipe();
  const again = await rebuild(opts(r, store));
  expect(again.held).toEqual(first.held);
  const after = Object.fromEntries(
    ["tasks", "agents", "decisions", "spacedocks", "spend"].map((b) => [
      b,
      Object.fromEntries(store.keys(b)),
    ]),
  );
  expect(after).toEqual(before);
});

test("rebuild and the watcher's feed agree: after the feed, rebuild changes nothing, and the feed then sends nothing new", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1", "P1.T1"]);
  const store = fakeStore();
  const feed = createFeed({ ...opts(r, store), now: () => Date.now() });
  await feed?.pass();
  const res = await rebuild(opts(r, store));
  expect(res.put).toBe(0);
  expect(res.deleted).toBe(0);
  expect(res.logAdded).toBe(0);
  // Both put a Task's number of comments in its row (task P21.SS2.SH1.T2): the dispatch and the report here.
  expect(
    desiredState("pc", r.docks()).values.get("tasks/pc.dock.P1.T1"),
  ).toMatchObject({ comments: 2 });

  // On a fresh store: rebuild first, then the feed has nothing to resend (its position and plan hashes are set).
  const r2 = await rig();
  r2.join();
  fillLedger(r2);
  writePlan(r2, ["P1"]);
  const s2 = fakeStore();
  await rebuild(opts(r2, s2));
  const pos = JSON.parse(
    readFileSync(join(storeDir(r2.home), POSITIONS_FILE), "utf8"),
  ) as Record<string, number>;
  expect(Object.values(pos)).toEqual([
    readFileSync(join(r2.dock, ".fleet", "ledger", "events.jsonl")).length,
  ]);
  const hashes = JSON.parse(
    readFileSync(join(storeDir(r2.home), PLAN_HASHES_FILE), "utf8"),
  ) as Record<string, unknown>;
  expect(Object.keys(hashes)).toHaveLength(1);
  // The machine's state and each dock's listing are the watcher's pass, put once whenever its feed starts; no
  // ledger record or plan key is sent again.
  const records = () =>
    s2.writes.filter(
      (w) => !w.startsWith("$KV.fleet.") && !w.endsWith(".listing"),
    );
  const writes = records();
  const feed2 = createFeed({ ...opts(r2, s2), now: () => Date.now() });
  await feed2?.pass();
  expect(records()).toEqual(writes);
});

test("a feed position ahead of what rebuild read is moved back, so a record the feed put meanwhile is sent again", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  const store = fakeStore();
  const file = join(storeDir(r.home), POSITIONS_FILE);
  const ledger = join(r.dock, ".fleet", "ledger", "events.jsonl");
  mkdirSync(storeDir(r.home), { recursive: true });
  writeFileSync(file, JSON.stringify({ [ledger]: 10_000_000 }));
  await rebuild(opts(r, store));
  const pos = JSON.parse(readFileSync(file, "utf8")) as Record<string, number>;
  expect(pos[ledger]).toBe(readFileSync(ledger).length);
});

// ------------------------------------------------------------------ the command

function cliRun(r: Rig, store: ReturnType<typeof fakeStore>) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    o: {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      platform: "linux" as const,
      secrets: r.secrets,
      connect: store.connect,
      spacedocks: r.docks,
    },
  };
}

test("fleetctl livestore rebuild: twice in a row, the second says 0 keys changed", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  writePlan(r, ["P1"]);
  const store = fakeStore();
  const a = cliRun(r, store);
  expect(await runLiveStoreCommand(["rebuild"], a.o)).toBe(0);
  expect(a.out.join("\n")).toMatch(/^live store: rebuilt pc from 1 spacedock/m);
  expect(a.out.join("\n")).not.toMatch(/\b0 keys changed/);
  const b = cliRun(r, store);
  expect(await runLiveStoreCommand(["rebuild"], b.o)).toBe(0);
  expect(b.out[1]).toMatch(
    /^0 keys changed \(0 put, 0 deleted, 0 log lines added\)/,
  );
});

test("fleetctl livestore rebuild --dry-run says would change", async () => {
  const r = await rig();
  r.join();
  fillLedger(r);
  const store = fakeStore();
  const a = cliRun(r, store);
  expect(await runLiveStoreCommand(["rebuild", "--dry-run"], a.o)).toBe(0);
  expect(a.out[0]).toMatch(/^live store: compared pc from 1 spacedock/);
  expect(a.out[1]).toMatch(/^dry run: \d+ keys would change/);
  expect(store.writes).toHaveLength(0);
});

test("fleetctl livestore rebuild --machine <other> runs it on that machine through --fleet", async () => {
  const r = await rig();
  r.join();
  const store = fakeStore();
  const a = cliRun(r, store);
  const calls: { hub: string; args: string[] }[] = [];
  const code = await runLiveStoreCommand(
    ["rebuild", "--machine", "rog", "--dry-run"],
    {
      ...a.o,
      remote: async (hub, args) => {
        calls.push({ hub, args });
        return {
          code: 0,
          out: ["live store: rebuilt rog", "0 keys changed"],
          err: [],
        };
      },
    },
  );
  expect(code).toBe(0);
  expect(calls).toEqual([
    { hub: "rog", args: ["livestore", "rebuild", "--dry-run"] },
  ]);
  expect(a.out).toEqual(["live store: rebuilt rog", "0 keys changed"]);
});

test("fleetctl livestore rebuild: not joined, or the store down, says so plainly", async () => {
  const r = await rig();
  const a = cliRun(r, fakeStore());
  expect(await runLiveStoreCommand(["rebuild"], a.o)).toBe(1);
  expect(a.err[0]).toMatch(/has not joined the live store/);
  r.join();
  const b = cliRun(r, fakeStore());
  b.o.connect = async () => {
    throw new NatsError("cannot reach nats://127.0.0.1:4222");
  };
  expect(await runLiveStoreCommand(["rebuild"], b.o)).toBe(1);
  expect(b.err[0]).toMatch(/cannot reach/);
  const c = cliRun(r, fakeStore());
  expect(await runLiveStoreCommand(["rebuild", "--bogus"], c.o)).toBe(2);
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

function startNats(port: number): string {
  const name = `fleet-live-store-rebuild-test-${port}-${Date.now()}`;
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
  if (started.status !== 0) throw new Error(started.stderr);
  return name;
}

async function connectWhenUp(port: number): Promise<NatsConn> {
  const end = Date.now() + 15_000;
  for (;;) {
    try {
      return await connectNats(`nats://127.0.0.1:${port}`, {
        user: "pc-feed",
        pass: "pw",
      });
    } catch (e) {
      if (Date.now() > end) throw e;
      await Bun.sleep(100);
    }
  }
}

/** Subjects per key bucket, as `fleetctl livestore status` counts them. */
async function bucketCounts(c: NatsConn): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const b of ["agents", "decisions", "tasks", "spacedocks", "spend"]) {
    const j = JSON.parse(
      (await c.request(`$JS.API.STREAM.INFO.KV_${b}`, "")).data,
    ) as { state: { num_subjects: number } };
    out[b] = j.state.num_subjects;
  }
  return out;
}

test.skipIf(!useDocker)(
  "a real server: rebuild twice, the second changes nothing; a fresh store (volume gone) gets the same key counts back",
  async () => {
    const r = await rig();
    fillLedger(r);
    writePlan(r, ["P1", "P1.T1", "P1.T2"]);
    const port = await freePort();
    let name = startNats(port);
    r.join(port);
    try {
      (await connectWhenUp(port)).close();
      const o = { fleetHome: r.home, secrets: r.secrets, spacedocks: r.docks };
      const first = await rebuild(o);
      expect(first.changed).toBeGreaterThan(0);
      const second = await rebuild(o);
      expect(second.changed).toBe(0);
      let c = await connectWhenUp(port);
      const before = await bucketCounts(c);
      const v = await kvGet(c, "tasks", "pc.dock.P1.T1");
      expect(JSON.parse(v?.value ?? "{}").title).toBe("task P1.T1");
      c.close();
      expect(before.tasks).toBe(4);

      // throw the store away: a new container has no volume of the old one
      spawnSync("docker", ["rm", "-f", name]);
      name = startNats(port);
      (await connectWhenUp(port)).close();
      const third = await rebuild(o);
      expect(third.held).toEqual(first.held);
      c = await connectWhenUp(port);
      expect(await bucketCounts(c)).toEqual(before);
      c.close();
    } finally {
      spawnSync("docker", ["rm", "-f", name]);
    }
  },
  120_000,
);
