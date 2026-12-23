// Task P30.SS1.SH1.T13, the owner's order of 23 Dec 12:16: a page loads only its own data, only when it is opened, only
// for the project in view, and on the next visit only what changed. The store here is a small in-memory one that speaks
// the NATS protocol the client uses (stream info and batched direct gets), and counts what it was asked for.
import { describe, expect, test } from "bun:test";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const reads: any = await import("../mods/fleet-view/pagereads.js");

const enc = new TextEncoder();

interface Msg {
  seq: number;
  subject: string;
  data: string;
  del: boolean;
}

/** Buckets as streams of one message per subject, each with its own sequence. */
class FakeStore {
  streams = new Map<string, { created: string; last: number; msgs: Msg[] }>();
  sent: string[] = [];
  asked: { stream: string; filter: string; from: number }[] = [];
  stream(b: string) {
    const name = `KV_${b}`;
    let s = this.streams.get(name);
    if (!s) {
      s = { created: "2026-12-01T00:00:00Z", last: 0, msgs: [] };
      this.streams.set(name, s);
    }
    return s;
  }
  put(b: string, key: string, value: unknown, del = false) {
    const s = this.stream(b);
    const subject = `$KV.${b}.${key}`;
    s.msgs = s.msgs.filter((m) => m.subject !== subject);
    s.msgs.push({
      seq: ++s.last,
      subject,
      data: del ? "" : JSON.stringify(value),
      del,
    });
  }
  del(b: string, key: string) {
    this.put(b, key, null, true);
  }
  private static matches(filter: string, subject: string) {
    const f = filter.split(".");
    const s = subject.split(".");
    for (let i = 0; i < f.length; i++) {
      if (f[i] === ">") return s.length > i;
      if (s[i] === undefined || (f[i] !== "*" && f[i] !== s[i])) return false;
    }
    return f.length === s.length;
  }
  connect() {
    const out: Uint8Array[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    const push = (text: string) => {
      out.push(enc.encode(text));
      wake?.();
    };
    push('INFO {"headers":true}\r\n');
    const reply = (subject: string, head: string, data = "") => {
      const h = enc.encode(`${head}\r\n\r\n`).length;
      const n = enc.encode(data).length;
      push(`HMSG ${subject} 1 ${h} ${h + n}\r\n${head}\r\n\r\n${data}\r\n`);
    };
    return {
      read: async () => {
        while (!out.length && !closed)
          await new Promise<void>((r) => {
            wake = r;
          });
        return out.shift() ?? null;
      },
      write: async (text: string) => {
        if (text === "PING\r\n") return push("PONG\r\n");
        const m = /^PUB (\S+) (\S+) \d+\r\n([\s\S]*)\r\n$/.exec(text);
        if (!m) return;
        const [, subject, to, body] = m as unknown as string[];
        const info = /^\$JS\.API\.STREAM\.INFO\.(.+)$/.exec(subject as string);
        if (info) {
          const s = this.streams.get(info[1] as string);
          const j = s
            ? { created: s.created, state: { last_seq: s.last } }
            : { error: { code: 404 } };
          const d = JSON.stringify(j);
          push(`MSG ${to} 1 ${enc.encode(d).length}\r\n${d}\r\n`);
          return;
        }
        const get = /^\$JS\.API\.DIRECT\.GET\.(.+)$/.exec(subject as string);
        if (!get) return;
        const q = JSON.parse(body as string);
        const filter = q.next_by_subj as string;
        this.asked.push({ stream: get[1] as string, filter, from: q.seq });
        const all = (this.streams.get(get[1] as string)?.msgs ?? []).filter(
          (x) => x.seq >= q.seq && FakeStore.matches(filter, x.subject),
        );
        if (!all.length) return reply(to as string, "NATS/1.0 404 No Results");
        const now = all.slice(0, q.batch);
        for (const x of now) {
          this.sent.push(x.subject);
          reply(
            to as string,
            `NATS/1.0\r\nNats-Subject: ${x.subject}\r\nNats-Sequence: ${x.seq}${x.del ? "\r\nKV-Operation: DEL" : ""}`,
            x.data,
          );
        }
        reply(
          to as string,
          `NATS/1.0 204 EOB\r\nNats-Num-Pending: ${all.length - now.length}`,
        );
      },
      close: () => {
        closed = true;
        wake?.();
      },
    };
  }
}

function clientOf(s: FakeStore, values: any, cursors = new Map()) {
  return store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors,
    pageBatch: 3,
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    answerMs: 1000,
    pollLimitMs: 5000,
  });
}

function filled() {
  const s = new FakeStore();
  for (let i = 0; i < 8; i++) {
    s.put("tasks", `mac.Alpha.T${i}`, { id: `T${i}`, status: "todo" });
    s.put("tasks", `pc.Alpha.T${i}`, { id: `T${i}`, status: "todo" });
    s.put("tasks", `mac.Beta.T${i}`, { id: `T${i}`, status: "todo" });
  }
  s.put("spacedocks", "mac.Alpha.listing", { name: "Alpha" });
  s.put("spacedocks", "mac.Alpha.activity", { days: {} });
  return s;
}

const ALPHA = [
  { bucket: "tasks", filter: "*.Alpha.>" },
  { bucket: "spacedocks", filter: "*.*.listing" },
];

describe("a page's reads", () => {
  test("only what the page names is fetched: one project's tasks, on every machine", async () => {
    const s = filled();
    const v = new store.LiveValues();
    const r = await clientOf(s, v).pollOne(ALPHA);
    expect(r.ok).toBe(true);
    expect(v.keys("tasks").length).toBe(16);
    expect(v.keys("tasks").some((k: string) => k.includes("Beta"))).toBe(false);
    expect(v.keys("spacedocks")).toEqual(["mac.Alpha.listing"]);
    expect(s.sent.some((x) => x.includes("Beta"))).toBe(false);
    expect(s.sent.some((x) => x.endsWith(".activity"))).toBe(false);
  });

  test("the next read asks for changes only; a quiet store sends nothing", async () => {
    const s = filled();
    const v = new store.LiveValues();
    const c = clientOf(s, v);
    await c.pollOne(ALPHA);
    s.sent = [];
    s.asked = [];
    expect((await c.pollOne(ALPHA)).changed).toBe(false);
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]); // the stream's last sequence says there is nothing newer
    s.put("tasks", "pc.Alpha.T3", { id: "T3", status: "done" });
    s.put("tasks", "mac.Beta.T3", { id: "T3", status: "done" });
    expect((await c.pollOne(ALPHA)).changed).toBe(true);
    expect(s.sent).toEqual(["$KV.tasks.pc.Alpha.T3"]);
    expect(v.get("tasks", "pc.Alpha.T3").status).toBe("done");
    expect(v.keys("tasks").length).toBe(16);
  });

  test("a deleted key arrives as a change", async () => {
    const s = filled();
    const v = new store.LiveValues();
    const c = clientOf(s, v);
    await c.pollOne(ALPHA);
    s.del("tasks", "mac.Alpha.T1");
    await c.pollOne(ALPHA);
    expect(v.has("tasks", "mac.Alpha.T1")).toBe(false);
    expect(v.keys("tasks").length).toBe(15);
  });

  test("the cursors can be saved: a new window reads only what changed since", async () => {
    const s = filled();
    const v = new store.LiveValues();
    const cursors = new Map();
    await clientOf(s, v, cursors).pollOne(ALPHA);
    const kept = new Map(JSON.parse(JSON.stringify([...cursors])));
    s.sent = [];
    s.put("tasks", "mac.Alpha.T9", { id: "T9", status: "todo" });
    await clientOf(s, v, kept as Map<string, unknown>).pollOne(ALPHA);
    expect(s.sent).toEqual(["$KV.tasks.mac.Alpha.T9"]);
  });

  test("a store made again is read whole, and keys it lacks go, only inside the page's patterns", async () => {
    const s = filled();
    const v = new store.LiveValues();
    const c = clientOf(s, v);
    await c.pollOne(ALPHA);
    v.set("tasks", "mac.Beta.T0", { id: "T0" }); // another page's value
    s.streams.delete("KV_tasks");
    s.put("tasks", "mac.Alpha.T5", { id: "T5", status: "doing" });
    s.stream("tasks").created = "2026-12-23T00:00:00Z";
    await c.pollOne(ALPHA);
    expect(v.keys("tasks").sort()).toEqual(["mac.Alpha.T5", "mac.Beta.T0"]);
  });
});

describe("which reads a page has", () => {
  const tokens = (r: { bucket: string; filter: string }[]) =>
    r.map((x) => `${x.bucket}/${x.filter}`);
  test("Tasks: the tasks of the project in view and nothing of another's", () => {
    const r = reads.readsOf({ kind: "tasks-page" }, { project: "My App" });
    expect(tokens(r)).toContain("tasks/*.My_App.>");
    expect(tokens(r)).not.toContain("tasks/>");
  });
  test("with no project in view the Tasks page asks for no task", () => {
    const r = reads.readsOf({ kind: "tasks-page" }, { project: null });
    expect(r.some((x: { bucket: string }) => x.bucket === "tasks")).toBe(false);
  });
  test("no page asks for every task, every answered decision or the whole store", () => {
    for (const kind of reads.PAGES)
      for (const x of reads.readsOf(
        { kind, slug: "local:A" },
        { project: "A" },
      ))
        if (x.bucket === "tasks" || x.bucket === "decisions")
          expect(x.filter).not.toBe(">");
  });
  test("a page and its project name one cache", () => {
    const a = reads.cacheName({ kind: "tasks-page" }, { project: "A" });
    const b = reads.cacheName({ kind: "tasks-page" }, { project: "B" });
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-z0-9_-]+$/i);
  });
  test("a key belongs to a read by its pattern", () => {
    expect(reads.keyMatches("*.Alpha.>", "mac.Alpha.T1.x")).toBe(true);
    expect(reads.keyMatches("*.Alpha.>", "mac.Beta.T1")).toBe(false);
    expect(reads.keyMatches("*.*.listing", "mac.Alpha.listing")).toBe(true);
    expect(reads.keyMatches("*.*.listing", "mac.Alpha.dock")).toBe(false);
    expect(reads.keyMatches(">", "a.b.c")).toBe(true);
  });
});
