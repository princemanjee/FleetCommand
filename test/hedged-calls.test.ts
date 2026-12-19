// Ticket 29 (cloudroom integration): hedged read-only calls to remote Sectors. Calls marked
// idempotent in the herdr RPC client get one duplicate on a fresh connection after 4 seconds
// without an answer; the first answer wins and the other is dropped. Writing calls are never
// duplicated. These tests use test transports and a fake core on a temporary socket or pipe, so
// they need no running core. Run: bun test test/hedged-calls.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHcClient,
  HEDGE_AFTER_MS,
  type HcTransport,
  IDEMPOTENT_METHODS,
  isIdempotentMethod,
} from "../src/herdr/client.ts";
import { isReadOnlyRemoteRun } from "../src/screen-fleet.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { HC_METHOD_NAMES, type HcMethodName } from "../src/herdr/types.ts";
import {
  execHedged,
  execOnSector,
  HEDGED_EXEC_MAX_SECONDS,
} from "../src/sector.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-hedged-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

// A transport that stalls every request until the test settles it, and a fresh transport that
// answers what the second call should return.
function stalledMain(answer: (method: string, params: object) => unknown) {
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const pending: ReturnType<typeof deferred<unknown>>[] = [];
  let freshOpened = 0;
  let freshClosed = 0;
  const freshRequests: { method: string; params: Record<string, unknown> }[] =
    [];
  const fresh: HcTransport = {
    request: async (method, params) => {
      freshRequests.push({ method, params: params as Record<string, unknown> });
      return answer(method, params);
    },
    close: () => {
      freshClosed++;
    },
  };
  const main: HcTransport = {
    request: (method, params) => {
      requests.push({ method, params: params as Record<string, unknown> });
      const d = deferred<unknown>();
      pending.push(d);
      return d.promise;
    },
    fresh: async () => {
      freshOpened++;
      return fresh;
    },
  };
  return {
    main,
    requests,
    pending,
    fresh,
    freshRequests,
    freshOpened: () => freshOpened,
    freshClosed: () => freshClosed,
  };
}

describe("idempotent marks", () => {
  test("the hedge delay is 4 seconds", () => {
    expect(HEDGE_AFTER_MS).toBe(4_000);
  });

  test("every read-only method is marked; writing and stateful methods are not", () => {
    for (const method of [
      "hello",
      "server.status",
      "templates.list",
      "terminal.list",
      "terminal.get",
      "terminal.read",
      "file.read",
      "doc.get",
      "machine.list",
      "rpc.discover",
    ])
      expect(isIdempotentMethod(method), method).toBe(true);

    for (const method of [
      "server.stop",
      "server.restart",
      "terminal.run",
      "terminal.kill",
      "terminal.rm",
      "terminal.keep",
      "terminal.label",
      "terminal.attach",
      "terminal.send",
      "terminal.wait",
      "terminal.keys",
      "terminal.interrupt",
      "terminal.put",
      "machine.exec",
      "file.write",
      "file.edit",
      "doc.set",
      "events.subscribe",
      "machine.add",
      "machine.connect",
      "machine.rename",
      "machine.rm",
    ])
      expect(isIdempotentMethod(method), method).toBe(false);

    expect(new Set(IDEMPOTENT_METHODS).size).toBe(IDEMPOTENT_METHODS.length);
    for (const method of IDEMPOTENT_METHODS)
      expect(HC_METHOD_NAMES as readonly string[]).toContain(method);
  });

  test("only read-only remote fleetctl commands are marked idempotent", () => {
    for (const args of [
      ["spacedock", "ls", "--json"],
      ["agent", "list", "--json"],
      ["bearings", "--json"],
      ["plan", "home", "--json"],
      ["plan", "home", "--json", "--root", "/srv"],
      ["screen", "assimilations", "--here", "--json"],
      ["topology", "--local", "--json"],
      ["--version"],
    ])
      expect(isReadOnlyRemoteRun(args), args.join(" ")).toBe(true);

    for (const args of [
      ["plan", "home", "mac", "--json"],
      ["plan", "home", "--clear", "--json"],
      ["secret", "set", "NAME"],
      ["secret", "remove", "NAME"],
      ["assimilation", "run", "x"],
      ["assimilation", "new", "x"],
      ["dispatch", "P1.SS1.SH1.T1"],
      ["screen", "new-assimilation"],
      ["screen", "check", "--here"],
      ["status", "--write"],
      ["chat", "attach", "-"],
      ["sector", "add", "user@host"],
    ])
      expect(isReadOnlyRemoteRun(args), args.join(" ")).toBe(false);
  });
});

describe("hedged read-only calls", () => {
  test("a test transport that stalls the first call returns the second call's answer", async () => {
    const t = stalledMain(() => ({
      text: "from the fresh connection\n",
      lines: 1,
      first: 1,
      last: 1,
    }));
    const client = createHcClient(t.main, { hedgeAfterMs: 10 });
    const result = await client.call("file.read", {
      path: "/tmp/file.txt",
      on: "pc",
    });
    expect(result.text).toBe("from the fresh connection\n");
    expect(t.requests).toEqual([
      { method: "file.read", params: { path: "/tmp/file.txt", on: "pc" } },
    ]);
    expect(t.freshOpened()).toBe(1);
    expect(t.freshRequests).toEqual([
      { method: "file.read", params: { path: "/tmp/file.txt", on: "pc" } },
    ]);
    expect(t.freshClosed()).toBe(1);
  });

  test("the duplicate's answer wins and the other is dropped", async () => {
    const t = stalledMain(() => ({
      text: "duplicate\n",
      lines: 1,
      first: 1,
      last: 1,
    }));
    const client = createHcClient(t.main, { hedgeAfterMs: 10 });
    const call = client.call("file.read", { path: "/tmp/file.txt" });
    await sleep(30); // the duplicate has been sent and answered
    expect(t.freshOpened()).toBe(1);
    expect(t.freshClosed()).toBe(1);
    expect(await call).toEqual({
      text: "duplicate\n",
      lines: 1,
      first: 1,
      last: 1,
    });
    // The original answer arrives late and is dropped.
    t.pending[0]?.resolve({ text: "original\n", lines: 1, first: 1, last: 1 });
    await sleep(5);
    expect(t.freshClosed()).toBe(1);
  });

  test("an original answer after the duplicate was sent wins when the duplicate has not answered", async () => {
    const t = stalledMain(
      () => new Promise(() => {}), // the duplicate never answers
    );
    const client = createHcClient(t.main, { hedgeAfterMs: 10 });
    const call = client.call("file.read", { path: "/tmp/file.txt" });
    await sleep(25); // the duplicate is now in flight
    expect(t.freshOpened()).toBe(1);
    expect(t.freshClosed()).toBe(0);
    t.pending[0]?.resolve({ text: "original\n", lines: 1, first: 1, last: 1 });
    expect(await call).toEqual({
      text: "original\n",
      lines: 1,
      first: 1,
      last: 1,
    });
    expect(t.freshClosed()).toBe(1);
  });

  test("a duplicate that fails leaves the original to answer", async () => {
    const t = stalledMain(() => Promise.reject(new Error("fresh refused")));
    const client = createHcClient(t.main, { hedgeAfterMs: 10 });
    const call = client.call("file.read", { path: "/tmp/file.txt" });
    await sleep(30);
    expect(t.freshOpened()).toBe(1);
    t.pending[0]?.resolve({ text: "original\n", lines: 1, first: 1, last: 1 });
    expect(await call).toEqual({
      text: "original\n",
      lines: 1,
      first: 1,
      last: 1,
    });
    expect(t.freshClosed()).toBe(1);
  });

  test("a fresh connection that cannot open leaves the original to answer", async () => {
    const t = stalledMain(() => ({}));
    t.main.fresh = async () => {
      throw new Error("no fresh connection");
    };
    const client = createHcClient(t.main, { hedgeAfterMs: 10 });
    const call = client.call("file.read", { path: "/tmp/file.txt" });
    await sleep(30);
    t.pending[0]?.resolve({ text: "original\n", lines: 1, first: 1, last: 1 });
    expect(await call).toEqual({
      text: "original\n",
      lines: 1,
      first: 1,
      last: 1,
    });
  });
});

describe("writing calls are never duplicated", () => {
  const PARAMS: Partial<Record<HcMethodName, object>> = {
    "terminal.run": { argv: ["sh"] },
    "terminal.kill": { terminal: "t1" },
    "terminal.rm": { terminal: "t1" },
    "terminal.keep": { keep: true, terminal: "t1" },
    "terminal.label": { labels: { task: "t1" }, terminal: "t1" },
    "terminal.attach": { cols: 80, rows: 24, terminal: "t1" },
    "terminal.send": { terminal: "t1", text: "hi" },
    "terminal.keys": { keys: ["enter"], terminal: "t1" },
    "terminal.interrupt": { terminal: "t1" },
    "terminal.put": { data: "x", name: "f", terminal: "t1" },
    "machine.exec": { argv: ["rm", "-rf", "/tmp/x"] },
    "file.write": { data: "aGk=", path: "/tmp/x" },
    "file.edit": {
      edits: [{ old: "a", new: "b" }],
      path: "/tmp/x",
    },
    "doc.set": { name: "doc", value: { a: 1 }, version: 0 },
    "machine.add": { name: "pc", target: "pc.local" },
    "machine.connect": { machine: "pc" },
    "machine.rename": { machine: "pc", new_name: "pc2" },
    "machine.rm": { machine: "pc" },
  };

  test("none of the writing methods hedge a stalled call", async () => {
    const writes = Object.entries(PARAMS) as [HcMethodName, object][];
    let freshOpened = 0;
    const fresh: HcTransport = {
      request: async () => {
        throw new Error("a writing call reached the fresh connection");
      },
    };
    const started = writes.map(([method, params]) => {
      const calls: string[] = [];
      const pending = deferred<unknown>();
      const main: HcTransport = {
        request: (m) => {
          calls.push(m);
          return pending.promise;
        },
        fresh: async () => {
          freshOpened++;
          return fresh;
        },
      };
      const client = createHcClient(main, { hedgeAfterMs: 5 });
      const call = client.call(method, params as never);
      return { method, calls, pending, call };
    });
    // Wait past the hedge delay: every call is still only its one original request.
    await sleep(40);
    expect(freshOpened).toBe(0);
    for (const s of started) {
      expect(s.calls, s.method).toEqual([s.method]);
      s.pending.resolve({ ok: s.method });
    }
    const results = await Promise.all(started.map((s) => s.call));
    for (const [i, s] of started.entries())
      expect(results[i], s.method).toEqual({ ok: s.method });
  });

  test("a read-only machine.exec is hedged only when marked idempotent", async () => {
    const t = stalledMain(() => ({
      code: 0,
      ms: 5,
      stdout: Buffer.from("ok\n").toString("base64"),
      stderr: "",
      timed_out: false,
      truncated: false,
    }));
    const client = createHcClient(t.main, { hedgeAfterMs: 10 });
    const out = await execOnSector(client, ["fleetctl", "--version"], {
      on: "pc",
      timeout: 20,
      idempotent: true,
    });
    expect(Buffer.from(out.stdout).toString("utf8")).toBe("ok\n");
    expect(t.freshOpened()).toBe(1);
    expect(t.freshRequests[0]?.method).toBe("machine.exec");

    const w = stalledMain(() => ({
      code: 0,
      ms: 5,
      stdout: Buffer.from("never\n").toString("base64"),
      stderr: "",
      timed_out: false,
      truncated: false,
    }));
    const writeClient = createHcClient(w.main, { hedgeAfterMs: 10 });
    const call = execOnSector(writeClient, ["touch", "/tmp/x"], {
      on: "pc",
    });
    await sleep(30);
    expect(w.freshOpened()).toBe(0);
    expect(w.requests).toHaveLength(1);
    w.pending[0]?.resolve({
      code: 0,
      ms: 5,
      stdout: "",
      stderr: "",
      timed_out: false,
      truncated: false,
    });
    await call;
  });

  // Task P10.SS1.SH1.T157: a whole fleetctl command sent twice held two of the Mac's 16 exec slots until both ended.
  test("a read-only exec longer than a quick probe is never sent twice", async () => {
    expect(HEDGED_EXEC_MAX_SECONDS).toBe(20);
    expect(execHedged({ idempotent: true, timeout: 20 })).toBe(true);
    expect(execHedged({ idempotent: true, timeout: 21 })).toBe(false);
    expect(execHedged({ idempotent: true })).toBe(false); // the core's default is 60 s
    expect(execHedged({ idempotent: false, timeout: 5 })).toBe(false);
    for (const timeout of [60, 120, 600, undefined]) {
      const t = stalledMain(() => ({
        code: 0,
        ms: 5,
        stdout: "",
        stderr: "",
        timed_out: false,
        truncated: false,
      }));
      const client = createHcClient(t.main, { hedgeAfterMs: 10 });
      const call = execOnSector(
        client,
        ["fleetctl", "--fleet", "fc-fedora", "hold", "list", "--json"],
        { on: "mac", idempotent: true, timeout },
      );
      await sleep(30);
      expect(t.freshOpened(), String(timeout)).toBe(0);
      expect(t.requests, String(timeout)).toHaveLength(1);
      t.pending[0]?.resolve({
        code: 0,
        ms: 5,
        stdout: "",
        stderr: "",
        timed_out: false,
        truncated: false,
      });
      await call;
    }
  });
});

describe("a real connection hedges on a fresh socket or pipe", () => {
  test("a stalled first connection is answered on a second connection", async () => {
    const isWindows = process.platform === "win32";
    const path = isWindows
      ? `\\\\.\\pipe\\fleetctl-hedged-${process.pid}-${Date.now()}`
      : join(base, "core.sock");
    const sockets = new Set<net.Socket>();
    let connections = 0;
    const server = net.createServer((socket) => {
      sockets.add(socket);
      const index = ++connections;
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let at = buffer.indexOf("\n");
        while (at >= 0) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          at = buffer.indexOf("\n");
          if (line === "") continue;
          const req = JSON.parse(line) as { id: number };
          if (index === 1) continue; // the first connection stalls
          socket.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                text: "answered on the fresh connection\n",
                lines: 1,
                first: 1,
                last: 1,
              },
            })}\n`,
          );
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => resolve());
    });
    try {
      const session = await connectHc({
        env: { HC_SOCKET: path },
        timeoutMs: 2000,
      });
      const client = createHcClient(session, { hedgeAfterMs: 20 });
      const result = await client.call("file.read", {
        path: "/tmp/remote.txt",
        on: "pc",
      });
      expect(result.text).toBe("answered on the fresh connection\n");
      expect(connections).toBe(2);
      session.close();
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
