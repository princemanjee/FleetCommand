// The delta sync (task P30.SS1.SH1.T15): a real master and real machine copies over real sockets on this computer, each
// in its own temporary folder. No Docker, no live store and no other machine is touched.
import { afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeltaCopy, type DeltaEvent } from "../src/delta-copy.ts";
import {
  bucketOf,
  compose,
  createDeltaSource,
  flatten,
  typeOf,
} from "../src/delta-fill.js";
import {
  copyDir,
  DeltaMachine,
  handIn,
  type MachineOptions,
} from "../src/delta-machine.ts";
import { DeltaMaster, sha256 } from "../src/delta-master.ts";
import { createFeed } from "../src/livestore-feed.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanups.splice(0).reverse()) await f();
});

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), "fleetctl-delta-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

const TOKENS = { pc: sha256("pc-pw"), mac: sha256("mac-pw") };

function startMaster(dir: string, port = 0): { m: DeltaMaster; port: number } {
  const m = new DeltaMaster({
    dir,
    port,
    hostname: "127.0.0.1",
    tokens: () => TOKENS,
  });
  const at = m.listen();
  cleanups.push(() => m.stop());
  return { m, port: at };
}

function startMachine(
  name: string,
  home: string,
  port: number,
  o: Partial<MachineOptions> = {},
): DeltaMachine {
  const m = new DeltaMachine({
    fleetHome: home,
    join: { machine: name, host: "127.0.0.1", port, joinedAt: "" },
    password: async () => `${name}-pw`,
    retryMs: 50,
    retryMaxMs: 200,
    ...o,
  }).start();
  cleanups.push(() => m.stop());
  return m;
}

async function until(what: string, ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}`);
    await Bun.sleep(5);
  }
}

const KEY = "pc.Dock.P1.SS1.SH1.T1";
const conflicts = (m: DeltaMachine) =>
  [...(m.copy.entities.get("ownerinput")?.values() ?? [])].map(
    (e) => m.copy.fields("ownerinput", e.key) as Record<string, unknown>,
  );
const settled = (...ms: DeltaMachine[]) =>
  ms.every((m) => m.connected && m.copy.waiting.length === 0);

async function pair() {
  const { m: master, port } = startMaster(folder());
  const pc = startMachine("pc", folder(), port);
  const mac = startMachine("mac", folder(), port);
  await until("both connected", () => settled(pc, mac));
  return { master, port, pc, mac };
}

test("try it 1: a changed field reaches the other machine's copy at once, as a delta of bytes", async () => {
  const { pc, mac, port } = await pair();
  pc.put("task", KEY, {
    title: "A task",
    desc: "x".repeat(4000),
    status: "todo",
  });
  await until("the task", () => mac.copy.fields("task", KEY) !== undefined);
  await mac.stop();
  const seen: { ev: DeltaEvent[]; bytes: number }[] = [];
  const home = folder();
  const mac2 = startMachine("mac", home, port, {
    onEvents: (ev, bytes) => seen.push({ ev, bytes }),
  });
  await until("caught up", () => settled(mac2) && seen.length > 0);
  seen.length = 0;
  const from = Date.now();
  pc.put("task", KEY, { status: "review" });
  await until(
    "the change",
    () => mac2.copy.fields("task", KEY)?.status === "review",
  );
  expect(Date.now() - from).toBeLessThan(5000);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.ev[0]).toMatchObject({
    type: "task.put",
    key: KEY,
    set: { status: "review" },
  });
  expect(seen[0]?.bytes).toBeLessThan(300);
});

test("try it 2: changes made while cut off, over a restart too, all arrive on reconnect", async () => {
  const dir = folder();
  const first = startMaster(dir);
  const pcHome = folder();
  let pc = startMachine("pc", pcHome, first.port);
  const mac = startMachine("mac", folder(), first.port);
  await until("both connected", () => settled(pc, mac));
  pc.put("task", KEY, { status: "todo", title: "one" });
  await until("the task", () => mac.copy.fields("task", KEY)?.title === "one");
  await first.m.stop();
  await until("cut off", () => !pc.connected);
  pc.put("task", KEY, { status: "doing" });
  pc.put(
    "task",
    "pc.Dock.P1.SS1.SH1.T2",
    { title: "made while away" },
    { owner: true },
  );
  expect(pc.copy.fields("task", KEY)?.status).toBe("doing");
  // The program ends while it is still cut off, and another takes over.
  await pc.stop();
  pc = startMachine("pc", pcHome, first.port);
  expect(pc.copy.waiting).toHaveLength(2);
  startMaster(dir, first.port);
  await until(
    "both changes",
    () =>
      mac.copy.fields("task", KEY)?.status === "doing" &&
      mac.copy.fields("task", "pc.Dock.P1.SS1.SH1.T2")?.title ===
        "made while away",
  );
  await until("nothing waits", () => settled(pc));
  expect(conflicts(mac)).toHaveLength(0);
});

test("try it 3: one field changed on both sides while apart: the newest wins, the owner's is kept and flagged", async () => {
  const dir = folder();
  const first = startMaster(dir);
  const pc = startMachine("pc", folder(), first.port);
  const mac = startMachine("mac", folder(), first.port);
  await until("both connected", () => settled(pc, mac));
  pc.put("task", KEY, { priority: "normal", title: "t" });
  await until("the task", () => mac.copy.fields("task", KEY) !== undefined);
  await first.m.stop();
  await until("cut off", () => !pc.connected && !mac.connected);
  pc.put("task", KEY, { priority: "urgent" }, { owner: true });
  await Bun.sleep(5);
  mac.put("task", KEY, { priority: "low" });
  pc.put("task", KEY, { title: "only here" });
  startMaster(dir, first.port);
  await until(
    "one value on both, and the flag",
    () =>
      settled(pc, mac) &&
      [pc, mac].every(
        (m) =>
          m.copy.fields("task", KEY)?.priority === "low" &&
          m.copy.fields("task", KEY)?.title === "only here" &&
          conflicts(m).length === 1,
      ),
  );
  const kept = conflicts(mac)[0];
  expect(kept).toMatchObject({
    kind: "conflict",
    status: "failed",
    text: "urgent",
    conflict: {
      type: "task",
      key: KEY,
      field: "priority",
      value: "urgent",
      won: "low",
      wonBy: "mac",
    },
  });
  await until("counted", () => mac.state().kept === 1);
  // It can never be removed.
  expect(() => mac.remove("ownerinput", `_._.input.${kept?.id}`)).toThrow(
    "never removed",
  );
});

test("the owner's value wins without a flag when it is the newest, and a later change that saw it is no conflict", async () => {
  const { pc, mac, master } = await pair();
  pc.put("task", KEY, { priority: "urgent" }, { owner: true });
  await until(
    "on the mac",
    () => mac.copy.fields("task", KEY)?.priority === "urgent",
  );
  mac.put("task", KEY, { priority: "low" });
  await until(
    "back on the pc",
    () => pc.copy.fields("task", KEY)?.priority === "low",
  );
  expect(master.copy.entities.get("ownerinput")).toBeUndefined();
});

test("an owner's input inside something another machine removed while apart is kept and flagged", async () => {
  const dir = folder();
  const first = startMaster(dir);
  const pc = startMachine("pc", folder(), first.port);
  const mac = startMachine("mac", folder(), first.port);
  await until("both connected", () => settled(pc, mac));
  pc.put("hold", KEY, { prompt: "Which?" });
  await until("the hold", () => mac.copy.fields("hold", KEY) !== undefined);
  await first.m.stop();
  await until("cut off", () => !pc.connected && !mac.connected);
  pc.put(
    "hold",
    KEY,
    { answer: { chosen: ["A"], words: "go" } },
    { owner: true },
  );
  await Bun.sleep(5);
  mac.remove("hold", KEY);
  startMaster(dir, first.port);
  await until("removed, and kept", () =>
    [pc, mac].every(
      (m) =>
        m.copy.fields("hold", KEY) === undefined && conflicts(m).length === 1,
    ),
  );
  expect((conflicts(pc)[0]?.conflict as { value: unknown }).value).toEqual({
    chosen: ["A"],
    words: "go",
  });
});

test("a clock an hour ahead does not win: what waited gets the master's time on reconnect", async () => {
  const dir = folder();
  const first = startMaster(dir);
  const mac = startMachine("mac", folder(), first.port);
  await until("connected", () => settled(mac));
  await first.m.stop();
  await until("cut off", () => !mac.connected);
  // The PC has never met the master, so it cannot know that its clock is wrong.
  const pc = startMachine("pc", folder(), first.port, {
    now: () => Date.now() + 3_600_000,
  });
  pc.put("task", KEY, { status: "from the fast clock" });
  await Bun.sleep(10);
  mac.put("task", KEY, { status: "really later" });
  startMaster(dir, first.port);
  await until(
    "the later one on both",
    () =>
      settled(pc, mac) &&
      [pc, mac].every(
        (m) => m.copy.fields("task", KEY)?.status === "really later",
      ),
  );
});

test("the check finds and mends a copy that differs, both ways, and says nothing when they are the same", async () => {
  const { pc, mac, master } = await pair();
  for (let i = 0; i < 50; i++)
    pc.put("task", `pc.Dock.P1.T${i}`, { title: `t${i}` });
  await until(
    "all there",
    () => settled(pc) && mac.copy.entities.get("task")?.size === 50,
  );
  await mac.check();
  expect(mac.state().lastCheck).toMatchObject({
    differed: [],
    got: 0,
    sent: 0,
  });
  // Damage behind the sync's back: one entity gone from the Mac's copy, one gone from the master's.
  mac.copy.entities.get("task")?.delete("pc.Dock.P1.T7");
  master.copy.entities.get("task")?.delete("pc.Dock.P1.T9");
  await mac.check();
  expect(mac.state().lastCheck?.differed).toEqual(["task"]);
  expect(mac.copy.fields("task", "pc.Dock.P1.T7")).toEqual({ title: "t7" });
  await until(
    "the master has it back",
    () => master.copy.fields("task", "pc.Dock.P1.T9")?.title === "t9",
  );
  await mac.check();
  expect(mac.state().lastCheck?.differed).toEqual([]);
});

test("a check asked for while one is running is answered by the next one, not by the older one", async () => {
  const { mac } = await pair();
  await until("the check after connecting", () => !!mac.state().lastCheck);
  // Each check's question is held back here, so that one is running for as long as the test needs.
  const held: (() => void)[] = [];
  const inner = mac as unknown as { send: (m: { t: string }) => void };
  const send = inner.send.bind(mac);
  inner.send = (m) => {
    if (m.t === "check") held.push(() => send(m));
    else send(m);
  };
  const first = mac.check();
  await until("the first check runs", () => held.length === 1);
  let answered = false;
  const second = mac.check().then(() => {
    answered = true;
  });
  held[0]?.();
  await first;
  await until("the second check runs", () => held.length === 2);
  expect(answered).toBe(false);
  held[1]?.();
  await second;
});

test("a master that lost its volume is filled again from the machines, with no false flags", async () => {
  const first = startMaster(folder());
  const pc = startMachine("pc", folder(), first.port);
  const mac = startMachine("mac", folder(), first.port);
  await until("both connected", () => settled(pc, mac));
  pc.put("task", KEY, { title: "kept" }, { owner: true });
  mac.put("machine", "mac._.machine", { os: "darwin" });
  await until(
    "both have both",
    () =>
      mac.copy.fields("task", KEY) !== undefined &&
      pc.copy.fields("machine", "mac._.machine") !== undefined,
  );
  await first.m.stop();
  await until("cut off", () => !pc.connected && !mac.connected);
  const second = startMaster(folder(), first.port);
  await until(
    "the new master has everything",
    () =>
      second.m.copy.fields("task", KEY)?.title === "kept" &&
      second.m.copy.fields("machine", "mac._.machine")?.os === "darwin",
  );
  await until("settled", () => settled(pc, mac));
  expect(second.m.copy.entities.get("ownerinput")).toBeUndefined();
});

test("a wrong password is refused in plain words, and the changes wait", async () => {
  const { port } = startMaster(folder());
  const pc = startMachine("pc", folder(), port, {
    password: async () => "wrong",
  });
  pc.put("task", KEY, { title: "waits" });
  await until("refused", () =>
    (pc.state().error ?? "").includes("refused this machine's password"),
  );
  expect(pc.copy.waiting).toHaveLength(1);
});

test("a change handed in by another program is taken, and one handed in with no program running waits", async () => {
  const home = folder();
  handIn(home, {
    do: "put",
    type: "task",
    key: KEY,
    set: { status: "doing" },
    owner: true,
  });
  const { m: master, port } = startMaster(folder());
  const pc = startMachine("pc", home, port);
  await until(
    "at the master",
    () => master.copy.fields("task", KEY)?.status === "doing",
  );
  await until(
    "intake empty",
    () => readdirSync(join(home, "delta", "intake")).length === 0,
  );
  expect(master.copy.entity("task", KEY)?.f.get("status")?.owner).toBe(true);
  await pc.stop();
});

test("a second program cannot take a copy a live one holds", () => {
  const home = folder();
  mkdirSync(join(home, "delta"), { recursive: true });
  writeFileSync(
    join(home, "delta", "lock.json"),
    JSON.stringify({ pid: process.ppid, host: require("node:os").hostname() }),
  );
  expect(() => startMachine("pc", home, 1)).toThrow("held by another program");
});

// ------------------------------------------------------------------ the copy on disk

test("the copy on disk survives a restart, a fold and a line cut off by a stop", () => {
  const dir = folder();
  const a = new DeltaCopy({ dir, machine: "pc" });
  const now = Date.now();
  a.local(
    "task",
    KEY,
    { set: { title: "one", big: "y".repeat(300_000) } },
    { now },
  );
  a.fold();
  a.local(
    "task",
    KEY,
    { set: { status: "doing" } },
    { now: now + 1, owner: true },
  );
  a.local("task", "pc.Dock.gone", { set: { x: 1 } }, { now });
  a.local("task", "pc.Dock.gone", { remove: true }, { now: now + 1 });
  a.confirm(1, 5);
  const before = {
    f: a.fields("task", KEY),
    d: a.digests(),
    w: a.waiting.length,
    meta: { ...a.meta },
  };
  a.close();
  const seg = readdirSync(dir)
    .filter((n) => n.startsWith("log."))
    .sort()
    .at(-1) as string;
  appendFileSync(join(dir, seg), '{"e":{"type":"task.put","key":"half');
  const b = new DeltaCopy({ dir, machine: "pc" });
  expect({
    f: b.fields("task", KEY),
    d: b.digests(),
    w: b.waiting.length,
    meta: { ...b.meta },
  }).toEqual(before);
  expect(b.entity("task", KEY)?.f.get("status")?.owner).toBe(true);
  expect(b.fields("task", "pc.Dock.gone")).toBeUndefined();
  b.local("task", KEY, { set: { status: "done" } }, { now: now + 9 });
  b.close();
  const c = new DeltaCopy({ dir, machine: "pc" });
  expect(c.fields("task", KEY)?.status).toBe("done");
  c.close();
});

test("copies end the same whatever order the events come in", () => {
  const ev: DeltaEvent[] = [
    { type: "task.put", key: KEY, set: { a: 1, b: 1 }, at: 10, id: "pc~a:1" },
    { type: "task.put", key: KEY, set: { a: 2 }, at: 20, id: "mac~b:1" },
    { type: "task.removed", key: KEY, at: 15, id: "mac~b:2" },
    {
      type: "task.put",
      key: KEY,
      set: { c: 3 },
      unset: ["a"],
      at: 20,
      id: "pc~a:2",
    },
    { type: "task.put", key: KEY, set: { b: 9 }, at: 12, id: "rog~c:1" },
  ];
  const ends = new Set<string>();
  const perms = (xs: DeltaEvent[]): DeltaEvent[][] =>
    xs.length < 2
      ? [xs]
      : xs.flatMap((x, i) =>
          perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]),
        );
  const some = perms(ev).filter((_, i) => i % 5 === 0);
  for (const order of some) {
    const c = new DeltaCopy({ dir: folder(), machine: "x" });
    for (const e of order) c.apply(e);
    ends.add(
      JSON.stringify([
        Object.entries(c.fields("task", KEY) ?? {}).sort(),
        c.digests(),
      ]),
    );
    c.close();
  }
  expect([...ends]).toHaveLength(1);
  expect([...ends][0]).toContain('[["c",3]]');
});

// ------------------------------------------------------------------ the shape the pages read

test("every pages' key has a type and comes back to its bucket", () => {
  for (const [bucket, key, type] of [
    ["tasks", "m.D.P1.T1", "task"],
    ["tasks", "m.D.plan", "project"],
    ["decisions", "m.D.P1.T1.D1", "hold"],
    ["decisions", "m.D.approval-1", "approval"],
    ["decisions", "m.D.asks-x", "asks"],
    ["agents", "m.D.first-mate", "agent"],
    ["fleet", "m._.machine", "machine"],
    ["spacedocks", "m.D.activity", "project"],
    ["spend", "m.D.day.2026-12-23", "spendday"],
    ["spend", "m._.usage", "spendsource"],
    ["log", "m.D.rec-1", "logentry"],
    ["usagelimit", "m._.x", "usagelimit"],
  ] as const) {
    expect(typeOf(bucket, key)).toBe(type);
    expect(bucketOf(type, key)).toBe(bucket);
  }
});

test("a value travels as its parts and comes back whole", () => {
  const v = {
    ok: true,
    json: {
      total: 5,
      none: {},
      "a/b": { c: null },
      entries: [
        { id: "z", n: 1 },
        { id: "a", n: 2 },
      ],
      list: [1, 2],
    },
  };
  const f = flatten("spendsource", v);
  expect(compose(f)).toEqual(v);
  const w = structuredClone(v);
  (w.json.entries[1] as { n: number }).n = 3;
  const g = flatten("spendsource", w);
  expect(
    Object.keys(g).filter((k) => JSON.stringify(g[k]) !== JSON.stringify(f[k])),
  ).toHaveLength(1);
  // An answer is one thing: never mixed from two.
  expect(
    Object.keys(flatten("hold", { answer: { chosen: ["A"], words: "w" } })),
  ).toEqual(["answer"]);
});

/** Stage 2's LiveValues, as far as a source uses it. */
function liveValues() {
  const buckets = new Map<string, Map<string, unknown>>();
  let sets = 0;
  return {
    complete: false,
    set(b: string, k: string, v: unknown) {
      sets++;
      const m = buckets.get(b) ?? new Map();
      buckets.set(b, m);
      if (v === undefined) m.delete(k);
      else m.set(k, v);
    },
    get: (b: string, k: string) => buckets.get(b)?.get(k),
    sets: () => sets,
  };
}

test("the window's fill draws the whole copy, then only what moved, across folds, with nothing running", async () => {
  const dir = folder();
  const c = new DeltaCopy({ dir, machine: "pc" });
  const now = Date.now();
  c.local("task", KEY, { set: { title: "one", status: "todo" } }, { now });
  c.local(
    "project",
    "pc.Dock.activity",
    { set: flatten("project", { days: { a: { x: 1 } } }) },
    { now },
  );
  const values = liveValues();
  const src = createDeltaSource({
    values,
    readText: async (n) =>
      existsSync(join(dir, n)) ? readFileSync(join(dir, n), "utf8") : null,
  });
  expect(await src.read()).toBe(true);
  expect(values.complete).toBe(true);
  expect(values.get("tasks", KEY)).toEqual({ title: "one", status: "todo" });
  expect(values.get("spacedocks", "pc.Dock.activity")).toEqual({
    days: { a: { x: 1 } },
  });
  expect(await src.read()).toBe(false);
  const n = values.sets();
  c.local("task", KEY, { set: { status: "doing" } }, { now: now + 1 });
  // More than one log file, then a fold: the reader follows through both without reading the copy again.
  for (let i = 0; i < 4; i++)
    c.local(
      "task",
      `pc.Dock.big${i}`,
      { set: { t: "z".repeat(150_000) } },
      { now },
    );
  c.fold();
  c.local("task", "pc.Dock.big0", { remove: true }, { now: now + 2 });
  expect(await src.read()).toBe(true);
  expect(values.sets() - n).toBe(5);
  expect(values.get("tasks", KEY)).toEqual({ title: "one", status: "doing" });
  expect(values.get("tasks", "pc.Dock.big0")).toBeUndefined();
  expect(values.get("tasks", "pc.Dock.big3")).toBeDefined();
  c.close();
});

// ------------------------------------------------------------------ the watcher's feed

test("the feed puts plan and ledger changes into the copy with no master, field by field, and keeps a change made elsewhere", async () => {
  const home = folder();
  const dock = folder();
  mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
  const plan = join(dock, ".fleet", "ledger", "plan.json");
  const item = {
    id: "P1",
    level: "epic",
    title: "E",
    status: "todo",
    priority: "normal",
  };
  const write = (it: Record<string, unknown>[]) =>
    writeFileSync(plan, JSON.stringify({ version: 1, items: it }));
  write([
    item,
    {
      ...item,
      id: "P2",
      hold: { prompt: "?", answer: { words: "yes", by: "fleet-admiral" } },
    },
  ]);
  appendFileSync(
    join(dock, ".fleet", "ledger", "events.jsonl"),
    `${JSON.stringify({ v: 1, id: "r1", ts: new Date().toISOString(), kind: "message.say", actor: "ty", data: { from: "ty", to: "first-mate", text: "hello" } })}\n`,
  );
  const pc = startMachine("pc", home, 1);
  const feed = createFeed({
    fleetHome: home,
    spacedocks: () => [{ name: "Dock", path: dock }],
    to: {
      machine: "pc",
      dir: join(home, "delta", "feed"),
      open: async () => pc.feedStore(),
    },
  });
  await feed?.pass();
  expect(feed?.status().lastError).toBeUndefined();
  expect(pc.copy.fields("task", "pc.Dock.P1")).toMatchObject({
    title: "E",
    status: "todo",
  });
  expect(pc.copy.fields("logentry", "pc.Dock.r1")?.text).toBe("hello");
  expect(pc.copy.entity("logentry", "pc.Dock.r1")?.f.get("text")?.owner).toBe(
    true,
  );
  expect(pc.copy.entity("hold", "pc.Dock.P2")?.f.get("answer")?.owner).toBe(
    true,
  );
  expect(
    pc.copy.entity("hold", "pc.Dock.P2")?.f.get("prompt")?.owner,
  ).toBeUndefined();

  // Somebody on the Mac changes the priority; then this machine's plan changes the status only.
  pc.copy.apply({
    type: "task.put",
    key: "pc.Dock.P1",
    set: { priority: "urgent" },
    at: Date.now() + 5,
    id: "mac~z:1",
    seq: 1,
  });
  const waiting = pc.copy.waiting.length;
  await Bun.sleep(15);
  write([{ ...item, status: "doing" }]);
  await feed?.pass();
  expect(pc.copy.fields("task", "pc.Dock.P1")).toMatchObject({
    status: "doing",
    priority: "urgent",
  });
  const sent = pc.copy.waiting.slice(waiting).map((w) => w.e);
  expect(sent.find((e) => e.key === "pc.Dock.P1")).toMatchObject({
    type: "task.put",
    set: { status: "doing" },
  });
  expect(pc.copy.fields("task", "pc.Dock.P2")).toBeUndefined();
  // The plan itself moves the priority: now that is the newest change.
  await Bun.sleep(15);
  write([{ ...item, status: "doing", priority: "low" }]);
  await feed?.pass();
  expect(pc.copy.fields("task", "pc.Dock.P1")?.priority).toBe("low");
  feed?.close();
});

test("the feed keeps each project's summary in the copy, sends one task's row of it, and after a start ends the agents that went", async () => {
  const home = folder();
  const dock = folder();
  mkdirSync(join(dock, ".fleet", "ledger"), { recursive: true });
  const task = (id: string, status: string) => ({
    id,
    level: "task",
    title: `Task ${id}`,
    status,
  });
  const write = (it: unknown[]) =>
    writeFileSync(
      join(dock, ".fleet", "ledger", "plan.json"),
      JSON.stringify({ version: 1, items: it }),
    );
  write([task("T1", "todo"), task("T2", "todo"), task("T3", "todo")]);
  const pc = startMachine("pc", home, 1);
  let running = [{ task: "T1", status: "working" }];
  const start = () =>
    createFeed({
      fleetHome: home,
      spacedocks: () => [{ name: "Dock", path: dock }],
      berths: () => [],
      agentPass: async () => [{ spacedock: "Dock", agents: running as never }],
      to: {
        machine: "pc",
        dir: join(home, "delta", "feed"),
        open: async () => pc.feedStore(),
      },
    });
  let feed = start();
  await feed?.pass();
  expect(feed?.status().lastError).toBeUndefined();
  const summary = () =>
    compose(pc.copy.fields("project", "pc.Dock.summary") ?? {}) as {
      counts: Record<string, number>;
      tasks: { id: string; status: string }[];
      agents: Record<string, unknown>;
    };
  expect(summary().counts).toEqual({ "task:todo": 3 });
  expect(summary().tasks.map((t) => t.id)).toEqual(["T1", "T2", "T3"]);
  expect(Object.keys(summary().agents)).toEqual(["T1"]);

  const waiting = pc.copy.waiting.length;
  await Bun.sleep(15);
  write([task("T1", "todo"), task("T2", "doing"), task("T3", "todo")]);
  await feed?.pass();
  const sent = pc.copy.waiting
    .slice(waiting)
    .map((w) => w.e)
    .filter((e) => e.key === "pc.Dock.summary");
  expect(sent.flatMap((e) => Object.keys(e.set ?? {})).sort()).toEqual([
    "counts",
    "tasks\tT2",
  ]);
  feed?.close();

  // A new feed on the same copy (the watcher started again), and the agent's terminal is gone.
  running = [];
  feed = start();
  await feed?.pass();
  expect(feed?.status().lastError).toBeUndefined();
  expect(pc.copy.fields("agent", "pc.Dock.T1")?.live).toBeUndefined();
  expect(summary().agents).toEqual({});
  feed?.close();
});
