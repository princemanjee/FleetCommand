// Plan task 31: event subscription. The unit tests run against a fake core that
// hands out scripted connections. The ordering test starts a private herdr-core
// (test/private-core.ts), runs a program that reports its status the way a
// harness does (OSC 7501), subscribes, and from a second process changes a label
// and makes the program report `blocked`; both changes must arrive in that order.
// It skips where there is no `hc` program, unless FLEET_EVENTS_REQUIRE=1, which
// makes a missing `hc` a failure (the phase 1 gate uses that). The same command on
// macOS and Windows:   bun test test/events.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import net from "node:net";
import { join } from "node:path";
import { runEventsCommand } from "../src/events-cli.ts";
import { createHcClient, HcError } from "../src/herdr/client.ts";
import { type HcEventItem, subscribeEvents } from "../src/herdr/events.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import {
  type HcStreamSession,
  type NotificationHandler,
  openSocketSession,
} from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

function term(address: string, over: Partial<Terminal> = {}): Terminal {
  return {
    address,
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/w",
    labels: {},
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  } as Terminal;
}

/** One scripted connection: answers hello and events.subscribe, then pushes what the test says. */
class FakeConn {
  closed = false;
  private handlers = new Set<NotificationHandler>();
  private closeHandlers: Array<(e: Error) => void> = [];
  constructor(
    readonly snapshot: { seq: number; terminals: Terminal[] },
    readonly requests: string[] = [],
  ) {}
  session(): HcStreamSession {
    return {
      request: async (method: string) => {
        this.requests.push(method);
        if (method === "hello") return { generation: 1 };
        if (method === "events.subscribe")
          return { channel: null, ...this.snapshot };
        throw new Error(`unexpected ${method}`);
      },
      onNotification: (h) => {
        this.handlers.add(h);
        return () => void this.handlers.delete(h);
      },
      onClose: (h) => void this.closeHandlers.push(h),
      close: () => {
        if (this.closed) return;
        this.closed = true;
        for (const h of this.closeHandlers) h(new Error("closed"));
      },
    };
  }
  emit(method: string, params: unknown = {}): void {
    for (const h of this.handlers) h(method, params);
  }
  event(seq: number, terminal: string, type: string, data: unknown): void {
    this.emit("event", { seq, terminal, type, data });
  }
  /** The connection drops from the core's side. */
  drop(): void {
    this.closed = true;
    for (const h of this.closeHandlers) h(new Error("connection lost"));
  }
}

/** Hand out the scripted connections in turn; a connect with none left fails like a core that is down. */
function connector(conns: Array<FakeConn | Error>) {
  let i = 0;
  const calls = { n: 0 };
  return {
    calls,
    connect: async () => {
      calls.n += 1;
      const c = conns[Math.min(i++, conns.length - 1)] as FakeConn | Error;
      if (c instanceof Error) throw c;
      return c.session();
    },
  };
}

/** Take the next `n` items of a stream. */
async function take(
  gen: AsyncGenerator<HcEventItem, void, undefined>,
  n: number,
): Promise<HcEventItem[]> {
  const out: HcEventItem[] = [];
  while (out.length < n) {
    const r = await gen.next();
    if (r.done) break;
    out.push(r.value);
  }
  return out;
}

describe("the stream", () => {
  test("the snapshot comes first, then each change in the order the core sent it", async () => {
    const c = new FakeConn({ seq: 3, terminals: [term("t1")] });
    const gen = subscribeEvents({ connect: connector([c]).connect });
    const first = await take(gen, 1);
    expect(first[0]).toMatchObject({ type: "snapshot", seq: 3 });
    c.event(4, "t1", "labels", { labels: { k: "v" } });
    c.event(5, "t1", "status", {
      status: { state: "blocked" },
      reported: true,
    });
    const rest = await take(gen, 2);
    expect(
      rest.map((x) => (x.type === "change" ? [x.seq, x.event] : x.type)),
    ).toEqual([
      [4, "labels"],
      [5, "status"],
    ]);
    await gen.return(undefined);
    expect(c.closed).toBe(true);
  });

  test("the filter goes to the core in the subscribe request", async () => {
    const c = new FakeConn({ seq: 1, terminals: [] });
    let seen: unknown;
    const session = c.session();
    const original = session.request;
    session.request = async (m: string, p?: object) => {
      if (m === "events.subscribe") seen = p;
      return original(m, p);
    };
    const gen = subscribeEvents({
      connect: async () => session,
      filter: { labels: { a: "b" }, terminal: "t9" },
    });
    await take(gen, 1);
    await gen.return(undefined);
    expect(seen).toEqual({ labels: { a: "b" }, terminal: "t9" });
  });

  test("an event the snapshot already holds (sequence not above it) is dropped", async () => {
    const c = new FakeConn({ seq: 10, terminals: [] });
    const gen = subscribeEvents({ connect: connector([c]).connect });
    await take(gen, 1);
    c.event(9, "t1", "labels", { labels: { old: "1" } });
    c.event(10, "t1", "labels", { labels: { old: "2" } });
    c.event(11, "t1", "labels", { labels: { new: "3" } });
    const [x] = await take(gen, 1);
    expect(x).toMatchObject({ type: "change", seq: 11 });
    await gen.return(undefined);
  });

  test("when the connection drops it reconnects and yields only the differences", async () => {
    const a = new FakeConn({
      seq: 1,
      terminals: [term("t1"), term("t2"), term("t3")],
    });
    const b = new FakeConn({
      seq: 20,
      terminals: [
        // t1 was relabelled while the stream was watching, then unchanged: no difference
        term("t1", { labels: { seen: "yes" } }),
        // t2 gone; t3 changed while the stream was away; t4 is new
        term("t3", { labels: { while: "away" } }),
        term("t4"),
      ],
    });
    const gen = subscribeEvents({
      connect: connector([a, b]).connect,
      retryMs: 1,
    });
    await take(gen, 1);
    a.event(2, "t1", "labels", { labels: { seen: "yes" } });
    expect((await take(gen, 1))[0]).toMatchObject({ type: "change", seq: 2 });
    a.drop();
    const [d] = await take(gen, 1);
    expect(d).toMatchObject({ type: "diff", seq: 20 });
    if (d?.type !== "diff") throw new Error("not a diff");
    expect(d.added.map((t) => t.address)).toEqual(["t4"]);
    expect(d.changed.map((t) => t.address)).toEqual(["t3"]);
    expect(d.removed).toEqual(["t2"]);
    // and changes carry on, on the new connection
    b.event(21, "t4", "labels", { labels: { x: "y" } });
    expect((await take(gen, 1))[0]).toMatchObject({ type: "change", seq: 21 });
    await gen.return(undefined);
  });

  test("a reconnect that finds nothing different yields no diff", async () => {
    const t = term("t1", { labels: { a: "1" } });
    const a = new FakeConn({ seq: 1, terminals: [t] });
    const b = new FakeConn({
      seq: 5,
      terminals: [{ ...t, status_ms: 999 } as Terminal],
    });
    const gen = subscribeEvents({
      connect: connector([a, b]).connect,
      retryMs: 1,
    });
    await take(gen, 1);
    a.drop();
    // the next thing yielded is a change on the new connection, not a diff
    const next = take(gen, 1);
    await new Promise((r) => setTimeout(r, 30));
    b.event(6, "t1", "turn", { turn: 1, state: "done" });
    expect((await next)[0]).toMatchObject({ type: "change", seq: 6 });
    await gen.return(undefined);
  });

  test("changes that finished, removed or created terminals keep the known state right", async () => {
    const a = new FakeConn({ seq: 1, terminals: [term("t1"), term("t2")] });
    const created = term("t3");
    const b = new FakeConn({
      seq: 9,
      terminals: [
        {
          ...term("t1"),
          state: "finished",
          exit_code: 1,
          finished_ms: 5,
          reason: "killed",
          signal: null,
        } as Terminal,
        created,
      ],
    });
    const gen = subscribeEvents({
      connect: connector([a, b]).connect,
      retryMs: 1,
    });
    await take(gen, 1);
    a.event(2, "t1", "finished", {
      exit_code: 1,
      finished_ms: 5,
      reason: "killed",
      signal: null,
    });
    a.event(3, "t2", "removed", {});
    a.event(4, "t3", "created", created);
    await take(gen, 3);
    a.drop();
    const next = take(gen, 1);
    await new Promise((r) => setTimeout(r, 30));
    b.event(10, "t3", "turn", { turn: 1, state: "done" });
    // everything the stream saw matches the new snapshot: no diff before this change
    expect((await next)[0]).toMatchObject({ type: "change", seq: 10 });
    await gen.return(undefined);
  });

  test("an event the stream does not understand makes the next diff report that terminal", async () => {
    const a = new FakeConn({ seq: 1, terminals: [term("t1")] });
    const b = new FakeConn({ seq: 9, terminals: [term("t1")] });
    const gen = subscribeEvents({
      connect: connector([a, b]).connect,
      retryMs: 1,
    });
    await take(gen, 1);
    a.event(2, "t1", "restarted", {});
    await take(gen, 1);
    a.drop();
    const [d] = await take(gen, 1);
    expect(d).toMatchObject({ type: "diff" });
    expect(d?.type === "diff" && d.changed.map((t) => t.address)).toEqual([
      "t1",
    ]);
    await gen.return(undefined);
  });

  test("a `missed` notice means reconnect and diff", async () => {
    const a = new FakeConn({ seq: 1, terminals: [term("t1")] });
    const b = new FakeConn({ seq: 8, terminals: [term("t1"), term("t2")] });
    const gen = subscribeEvents({
      connect: connector([a, b]).connect,
      retryMs: 1,
    });
    await take(gen, 1);
    a.emit("missed", {});
    const [d] = await take(gen, 1);
    expect(d).toMatchObject({ type: "diff", seq: 8 });
    expect(a.closed).toBe(true);
    await gen.return(undefined);
  });

  test("a connection that goes quiet past the window is dead; heartbeats keep it alive", async () => {
    const a = new FakeConn({ seq: 1, terminals: [] });
    const b = new FakeConn({ seq: 5, terminals: [term("t1")] });
    const gen = subscribeEvents({
      connect: connector([a, b]).connect,
      staleMs: 1000,
      retryMs: 1,
    });
    await take(gen, 1);
    const next = take(gen, 1);
    // heartbeats for longer than the window: still alive. The window is 700 ms longer than the time between two, because a
    // busy machine holds a timer back, and 60 ms was less than that.
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 300));
      a.emit("heartbeat", {});
    }
    expect(a.closed).toBe(false);
    // then silence: the window runs out and it reconnects
    const [d] = await next;
    expect(d).toMatchObject({ type: "diff", seq: 5 });
    expect(a.closed).toBe(true);
    await gen.return(undefined);
  });

  test("the first connection failing is thrown; later ones are retried", async () => {
    const down = new HcError("no core");
    const g1 = subscribeEvents({ connect: connector([down]).connect });
    await expect(g1.next()).rejects.toThrow("no core");

    const a = new FakeConn({ seq: 1, terminals: [] });
    const b = new FakeConn({ seq: 4, terminals: [term("t1")] });
    const k = connector([a, down, down, b]);
    const gen = subscribeEvents({ connect: k.connect, retryMs: 1 });
    await take(gen, 1);
    a.drop();
    const [d] = await take(gen, 1);
    expect(d).toMatchObject({ type: "diff", seq: 4 });
    expect(k.calls.n).toBe(4);
    await gen.return(undefined);
  });

  test("aborting ends the stream at once, also while it waits for an event", async () => {
    const a = new FakeConn({ seq: 1, terminals: [] });
    const ctl = new AbortController();
    const gen = subscribeEvents({
      connect: connector([a]).connect,
      signal: ctl.signal,
      staleMs: 60_000,
    });
    await take(gen, 1);
    const pending = gen.next();
    setTimeout(() => ctl.abort(), 20);
    const t0 = Date.now();
    expect((await pending).done).toBe(true);
    // At once means it did not wait out the 60 s staleness timer.
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(a.closed).toBe(true);
  });
});

describe("the connection delivers notifications", () => {
  test("a message with a method and no id goes to the handlers, in order, and the end is reported once", async () => {
    const path =
      process.platform === "win32"
        ? ["", "", ".", "pipe", `fc-ev-${process.pid}-${Date.now()}`].join("\\")
        : join("/tmp", `fc-ev-${process.pid}.sock`);
    const line = (m: object) => `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`;
    const server = net.createServer((sock) => {
      sock.on("data", (d) => {
        const id = JSON.parse(d.toString().split("\n")[0] as string).id;
        sock.write(line({ id, result: { ok: 1 } }));
        sock.write(line({ method: "event", params: { seq: 1 } }));
        sock.write(line({ method: "heartbeat", params: {} }));
        setTimeout(() => sock.destroy(), 30);
      });
    });
    await new Promise<void>((r) => server.listen(path, r));
    try {
      const s = await openSocketSession(path);
      const seen: string[] = [];
      let closes = 0;
      s.onNotification((m, p) => seen.push(`${m}:${JSON.stringify(p)}`));
      s.onClose(() => closes++);
      expect(await s.request("x", {})).toEqual({ ok: 1 });
      await new Promise((r) => setTimeout(r, 200));
      expect(seen).toEqual(['event:{"seq":1}', "heartbeat:{}"]);
      expect(closes).toBe(1);
    } finally {
      server.close();
    }
  });
});

describe("fleetctl events", () => {
  async function run(
    args: string[],
    conns: Array<FakeConn | Error>,
    extra: object = {},
  ) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runEventsCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: connector(conns).connect,
      retryMs: 1,
      ...extra,
    });
    return { code, out, err };
  }

  test("prints the snapshot and the changes, and stops with 0 after --count changes", async () => {
    const c = new FakeConn({ seq: 1, terminals: [term("t1")] });
    const p = run(["--count", "2"], [c]);
    await new Promise((r) => setTimeout(r, 30));
    c.event(2, "t1", "labels", { labels: { a: "b" } });
    c.event(3, "t1", "status", { status: { state: "blocked" } });
    const r = await p;
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe("snapshot seq=1 terminals=1 t1");
    expect(r.out[1]).toContain("change seq=2 t1 labels");
    expect(r.out[2]).toContain("blocked");
  });

  test("--json prints one JSON object per line", async () => {
    const c = new FakeConn({ seq: 1, terminals: [] });
    const p = run(["--json", "--count", "1"], [c]);
    await new Promise((r) => setTimeout(r, 30));
    c.event(2, "t1", "removed", {});
    const r = await p;
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out[0] as string)).toMatchObject({ type: "snapshot" });
    expect(JSON.parse(r.out[1] as string)).toMatchObject({
      type: "change",
      event: "removed",
    });
  });

  test("--timeout without --count ends with 0; with fewer changes than --count it is 1", async () => {
    const a = new FakeConn({ seq: 1, terminals: [] });
    expect((await run(["--timeout", "0.1"], [a])).code).toBe(0);
    const b = new FakeConn({ seq: 1, terminals: [] });
    const r = await run(["--timeout", "0.1", "--count", "1"], [b]);
    expect(r.code).toBe(1);
    expect(r.err.join(" ")).toMatch(/timed out after 0 of 1/);
  });

  test("no core running is exit 1 with its kind", async () => {
    const r = await run([], [new HcError("nothing here")]);
    expect(r.code).toBe(1);
    expect(r.err[0]).toMatch(/hc_error: nothing here/);
  });

  test("bad usage is exit 2", async () => {
    for (const args of [
      ["--bogus"],
      ["--label", "nokv"],
      ["--count", "0"],
      ["--count"],
      ["--timeout", "x"],
    ]) {
      const r = await run(args, []);
      expect(r.code).toBe(2);
      expect(r.err.join("\n")).toContain("Usage: fleetctl events");
    }
  });

  test("--label and --terminal become the subscribe filter", async () => {
    const c = new FakeConn({ seq: 1, terminals: [] });
    const reqs: unknown[] = [];
    const session = c.session();
    const orig = session.request;
    session.request = async (m: string, p?: object) => {
      if (m === "events.subscribe") reqs.push(p);
      return orig(m, p);
    };
    const out: string[] = [];
    await runEventsCommand(
      [
        "--label",
        "a=b",
        "--label",
        "c=d",
        "--terminal",
        "t2",
        "--timeout",
        "0.1",
      ],
      {
        out: (l) => out.push(l),
        err: () => {},
        connect: async () => session,
      },
    );
    expect(reqs[0]).toEqual({ labels: { a: "b", c: "d" }, terminal: "t2" });
  });
});

// ---------------------------------------------------------------------------
// The acceptance test: a second process changes a label and reports a 7501
// blocked status in a private core; the subscription gets both, in order.

const hc = findHc();
const required = process.env.FLEET_EVENTS_REQUIRE === "1";
if (required && hc === undefined)
  test("FLEET_EVENTS_REQUIRE=1 needs an hc program on PATH", () => {
    throw new Error("no hc program on PATH");
  });

describe.skipIf(hc === undefined)(
  "two processes, one core (private session)",
  () => {
    let core: PrivateCore;
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    const harness = join(import.meta.dir, "fixtures", "fake-harness.mjs");
    const actor = join(import.meta.dir, "fixtures", "events-actor.ts");

    async function startTerminal(name: string): Promise<string> {
      const s = await core.connect(60_000);
      try {
        const ops = createTerminalOps(createHcClient(s));
        const r = await ops.run([process.execPath, harness], {
          name,
          no_parent: true,
          no_notify: true,
        });
        return r.address;
      } finally {
        s.close();
      }
    }

    test("a label change and a 7501 blocked status from another process arrive in that order", async () => {
      const address = await startTerminal("ev1");
      const ctl = new AbortController();
      const gen = subscribeEvents({
        connect: () => core.connect(60_000),
        filter: { terminal: address },
        signal: ctl.signal,
      });
      const snap = await gen.next();
      expect(snap.value).toMatchObject({ type: "snapshot" });
      // The program must have reported its first status before the change, or its
      // first 7501 report (idle) would be mixed in with what is being asserted.
      const got: HcEventItem[] = [];
      const reader = (async () => {
        for await (const item of gen) {
          got.push(item);
          const blocked =
            item.type === "change" &&
            item.event === "status" &&
            JSON.stringify(item.data).includes('"blocked"');
          if (blocked) break;
        }
      })();
      // Wait for the harness's own idle report to pass, then act from a second process.
      await new Promise((r) => setTimeout(r, 1500));
      const r = spawnSync(process.execPath, [actor, address], {
        env: { ...core.env } as NodeJS.ProcessEnv,
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(r.status).toBe(0);
      await Promise.race([
        reader,
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error("no blocked status arrived")), 30_000),
        ),
      ]);
      ctl.abort();
      await gen.return(undefined);

      const changes = got.filter((x) => x.type === "change");
      const label = changes.findIndex(
        (x) =>
          x.type === "change" &&
          x.event === "labels" &&
          JSON.stringify(x.data).includes('"phase":"one"'),
      );
      const blocked = changes.findIndex(
        (x) =>
          x.type === "change" &&
          x.event === "status" &&
          JSON.stringify(x.data).includes('"blocked"'),
      );
      expect(label).toBeGreaterThanOrEqual(0);
      expect(blocked).toBeGreaterThan(label);
      // the core's own order: strictly rising sequence numbers
      const seqs = changes.map((x) => (x.type === "change" ? x.seq : 0));
      expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    }, 90_000);

    test("after the core restarts, the stream reconnects and says what changed", async () => {
      const ctl = new AbortController();
      const gen = subscribeEvents({
        connect: () => core.connect(60_000),
        signal: ctl.signal,
        retryMs: 300,
      });
      const snap = await gen.next();
      expect(snap.value).toMatchObject({ type: "snapshot" });
      const before = (snap.value as { terminals: Terminal[] }).terminals.map(
        (t) => t.address,
      );
      expect(before.length).toBeGreaterThan(0);
      core.restart();
      const seen: HcEventItem[] = [];
      const end = Date.now() + 60_000;
      for await (const item of gen) {
        seen.push(item);
        if (item.type === "diff" || Date.now() > end) break;
      }
      ctl.abort();
      await gen.return(undefined);
      expect(seen.some((x) => x.type === "diff")).toBe(true);
    }, 120_000);
  },
);
