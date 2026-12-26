// A change reaches the live store within a second (task P10.SS1.SH1.T225): the feed is woken by the write itself, sends
// only what is new, and runs in its own thread, so a watcher that is busy does not hold it up.
import { afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyDir, writeDeltaJoin } from "../src/delta-machine.ts";
import { DeltaMaster, sha256 } from "../src/delta-master.ts";
import { watchRecords } from "../src/feed-watch.ts";
import { startFeeds } from "../src/feeds.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { createFeed, type FeedStore } from "../src/livestore-feed.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function dockIn(root: string, name = "dock"): string {
  const dock = join(root, name);
  mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
  return dock;
}

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "feed-events-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

let seq = 0;
const write = (dock: string, text = "hello") => {
  seq += 1;
  appendFileSync(
    join(dock, ".fleet", "ledger", "events.jsonl"),
    `${JSON.stringify({ v: 1, id: `ev-${seq}`, ts: new Date().toISOString(), kind: "message.say", actor: "a", data: { from: "a", to: "b", text } })}\n`,
  );
};
const plan = (dock: string, title: string) => {
  const file = join(dock, ".fleet", "ledger", "plan.json");
  writeFileSync(
    `${file}.tmp`,
    JSON.stringify({ version: 1, items: [{ id: "P1", title }] }),
  );
  renameSync(`${file}.tmp`, file);
};

/** Only ends a wait for what never comes: no test here reads a speed from it, since a busy machine sets that. */
const HANG_MS = 30_000;

async function until(ok: () => boolean): Promise<void> {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > HANG_MS)
      throw new Error(`waited ${HANG_MS} ms: ${ok}`);
    await Bun.sleep(5);
  }
}

function memStore() {
  const kv = new Map<string, unknown>();
  const log: string[] = [];
  const store: FeedStore = {
    get: async (b, k) => kv.get(`${b}/${k}`) ?? null,
    values: async () => new Map(),
    put: async (b, k, v) => void kv.set(`${b}/${k}`, v),
    delete: async (b, k) => void kv.delete(`${b}/${k}`),
    append: async (k) => void log.push(k),
    confirm: async () => {},
    close: () => {},
  };
  return { kv, log, store };
}

test("the watch tells of a ledger line and of a plan renamed into place, and follows a folder made later", async () => {
  const root = tempRoot();
  const a = dockIn(root, "a");
  const b = join(root, "b");
  let told = 0;
  const w = watchRecords(() => {
    told += 1;
  });
  cleanups.push(() => w.close());
  w.follow([{ path: a }, { path: b }]);
  await Bun.sleep(100);
  told = 0;
  write(a);
  await until(() => told > 0);
  told = 0;
  plan(a, "E");
  await until(() => told > 0);
  dockIn(root, "b");
  w.follow([{ path: a }, { path: b }]);
  await Bun.sleep(100);
  told = 0;
  write(b);
  await until(() => told > 0);
  // A project taken off the list is not watched any more.
  w.follow([{ path: a }]);
  await Bun.sleep(100);
  told = 0;
  write(b);
  await Bun.sleep(300);
  expect(told).toBe(0);
});

test("push sends new records and plan changes while a pass still waits for the terminals", async () => {
  const root = tempRoot();
  const dock = dockIn(root);
  const m = memStore();
  let answer: (v: null) => void = () => {};
  const feed = createFeed({
    fleetHome: join(root, "home"),
    to: {
      machine: "pc",
      dir: join(root, "pos"),
      open: async () => m.store,
    },
    spacedocks: () => [{ name: "dock", path: dock }],
    berths: () => [],
    agentPass: () =>
      new Promise((r) => {
        answer = r;
      }),
  });
  const pass = feed?.pass();
  await Bun.sleep(50); // the pass now waits for a core that does not answer
  write(dock);
  plan(dock, "E");
  await feed?.push();
  expect(m.log.length).toBe(1);
  expect(m.kv.get("tasks/pc.dock.P1")).toMatchObject({ title: "E" });
  answer(null);
  await pass;
  expect(m.log.length).toBe(1); // sent once
});

test("a push of one record puts only what that record changed", async () => {
  const root = tempRoot();
  const dock = dockIn(root);
  const m = memStore();
  const feed = createFeed({
    fleetHome: join(root, "home"),
    to: { machine: "pc", dir: join(root, "pos"), open: async () => m.store },
    spacedocks: () => [{ name: "dock", path: dock }],
    berths: () => [],
  });
  plan(dock, "E");
  await feed?.pass();
  const before = feed?.status().puts ?? 0;
  write(dock);
  await feed?.push();
  // The Ship's Log line and the project's activity.
  expect((feed?.status().puts ?? 0) - before).toBe(2);
  await feed?.push();
  expect((feed?.status().puts ?? 0) - before).toBe(2);
});

test("a burst of changes sends each change at once and the project's large summary once in half a second", async () => {
  const root = tempRoot();
  const dock = dockIn(root);
  const m = memStore();
  const titles: string[] = [];
  let summaries = 0;
  let now = 1_000_000;
  const feed = createFeed({
    fleetHome: join(root, "home"),
    now: () => now,
    to: {
      machine: "pc",
      dir: join(root, "pos"),
      open: async () => ({
        ...m.store,
        put: async (_b, k, v) => {
          if (k === "pc.dock.summary") summaries += 1;
          if (k === "pc.dock.P1") titles.push((v as { title: string }).title);
        },
      }),
    },
    spacedocks: () => [{ name: "dock", path: dock }],
    berths: () => [],
  });
  const left: (number | undefined)[] = [];
  for (const t of ["a", "b", "c"]) {
    plan(dock, t);
    left.push(await feed?.push());
    now += 100;
    await Bun.sleep(5); // the plan's next time of change differs
  }
  expect(titles).toEqual(["a", "b", "c"]);
  expect(summaries).toBe(1);
  expect(left).toEqual([0, 400, 300]);
  now += 200;
  expect(await feed?.push()).toBe(0);
  expect(summaries).toBe(2);
});

test("in its own thread the feed sends a write while the watcher's thread is still blocked", async () => {
  const root = tempRoot();
  const home = join(root, "home");
  const dock = dockIn(root);
  mkdirSync(home, { recursive: true });
  // The projects of a fleet home, as the watcher's thread and the feed's both read them.
  registerSpacedock({
    spacedock: { name: "dock", path: dock },
    fleetHome: home,
  });
  const master = new DeltaMaster({
    dir: join(root, "master"),
    port: 0,
    hostname: "127.0.0.1",
    tokens: () => ({ pc: sha256("pw") }),
  });
  const port = master.listen();
  cleanups.push(() => master.stop());
  writeDeltaJoin(home, {
    machine: "pc",
    host: "127.0.0.1",
    port,
    joinedAt: "",
  });
  const lines: string[] = [];
  const feeds = startFeeds({
    fleetHome: home,
    connect: null,
    passMs: 60_000, // only the first pass: what follows comes from the write
    password: "pw",
    log: (l) => lines.push(l),
  });
  cleanups.push(() => feeds.stop());
  plan(dock, "before");
  await until(
    () => master.copy.fields("task", "pc.dock.P1")?.title === "before",
  );
  expect(feeds.threaded()).toBe(true);
  const copy = copyDir(home);
  const sent = () =>
    readdirSync(copy)
      .filter((f) => f.startsWith("log."))
      .filter((f) =>
        readFileSync(join(copy, f), "utf8").includes(
          "written while the watcher is busy",
        ),
      ).length;
  plan(dock, "written while the watcher is busy");
  // This thread now stands still, as the watcher's does while it runs git: nothing below lets another task of it run. It is
  // free again only once the write is seen in this machine's copy, so what is seen was sent while it was blocked, however
  // slow the machine is. A feed in this thread could never send it, and the timed pass is not due for a minute.
  const blockedAt = Date.now();
  while (sent() === 0 && Date.now() - blockedAt < HANG_MS) Bun.sleepSync(20);
  expect(sent()).toBe(1);
  await feeds.stop();
  expect(feeds.threaded()).toBe(false);
  expect(lines.filter((l) => l.includes("the thread ended"))).toEqual([]);
});

test("a feeds' thread that ends is said and started again; before a join none starts", async () => {
  const root = tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const entry = join(root, "ends.ts");
  writeFileSync(entry, 'throw new Error("broken on purpose");\n');
  const lines: string[] = [];
  const feeds = startFeeds({
    fleetHome: home,
    connect: null,
    entry,
    log: (l) => lines.push(l),
  });
  cleanups.push(() => feeds.stop());
  await Bun.sleep(300);
  expect(feeds.threaded()).toBe(false);
  expect(lines).toEqual([]);
  writeDeltaJoin(home, {
    machine: "pc",
    host: "127.0.0.1",
    port: 1,
    joinedAt: "",
  });
  await until(
    () => lines.filter((l) => l.includes("starting again")).length >= 2,
  );
  expect(lines[0]).toContain("broken on purpose");
});
