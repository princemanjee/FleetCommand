// Tests for the window WebSocket proof's NATS ping (task P26.SS1.SH1.T1).
// Run: bun test ./.scratch/live-store/probe/natsping.test.ts
// The live part runs against a nats-server WebSocket listener when NATS_PROBE_URL names
// one (e.g. wss://127.0.0.1:4443, with NODE_EXTRA_CA_CERTS set to the fleet CA for wss);
// without it only the stand-in socket runs. How it was used: ../measurements.md.
import { describe, expect, it } from "bun:test";
import { pingRounds, summarise } from "./natsping.js";

/** A stand-in for Herdr's WebSocket: answers like nats-server, in frames it chooses. */
function standIn(opts: { split?: boolean; info?: string } = {}) {
  const sent: string[] = [];
  const queue: (string | Uint8Array)[] = [];
  const enc = new TextEncoder();
  const info = opts.info ?? 'INFO {"server_id":"X","version":"2.10.0"}\r\n';
  queue.push(enc.encode(info));
  let waiting: ((v: string | Uint8Array) => void) | null = null;
  const push = (v: string | Uint8Array) => {
    if (waiting) {
      const w = waiting;
      waiting = null;
      w(v);
    } else queue.push(v);
  };
  return {
    sent,
    socket: {
      read(): Promise<string | Uint8Array> {
        const next = queue.shift();
        if (next !== undefined) return Promise.resolve(next);
        return new Promise((r) => {
          waiting = r;
        });
      },
      async write(data: string | Uint8Array) {
        const text =
          typeof data === "string" ? data : new TextDecoder().decode(data);
        sent.push(text);
        if (text.includes("PING\r\n")) {
          if (opts.split) {
            push(enc.encode("PO"));
            push(enc.encode("NG\r\n"));
          } else push(enc.encode("PONG\r\n"));
        }
      },
      async close() {},
    },
  };
}

describe("pingRounds", () => {
  it("reads INFO, sends CONNECT then PING, and times every PONG", async () => {
    const s = standIn();
    let t = 0;
    const r = await pingRounds(s.socket, { rounds: 5, now: () => (t += 2) });
    expect(r.info.server_id).toBe("X");
    expect(s.sent[0]?.startsWith("CONNECT {")).toBe(true);
    expect(JSON.parse(s.sent[0]?.slice(8) ?? "{}").verbose).toBe(false);
    expect(s.sent.filter((x) => x === "PING\r\n").length).toBe(6); // first + 5 timed
    expect(r.samples).toEqual([2, 2, 2, 2, 2]);
  });

  it("joins a PONG split across frames", async () => {
    const s = standIn({ split: true });
    const r = await pingRounds(s.socket, { rounds: 3 });
    expect(r.samples.length).toBe(3);
  });

  it("refuses an -ERR with the server's words", async () => {
    const s = standIn();
    s.socket.write = async () => {};
    const enc = new TextEncoder();
    const read = s.socket.read.bind(s.socket);
    let n = 0;
    s.socket.read = () =>
      n++ === 0
        ? read()
        : Promise.resolve(enc.encode("-ERR 'Authorization Violation'\r\n"));
    await expect(pingRounds(s.socket, { rounds: 1 })).rejects.toThrow(
      "Authorization Violation",
    );
  });

  it("stops on a frame that is not INFO first", async () => {
    const s = standIn({ info: "HELLO\r\n" });
    await expect(pingRounds(s.socket, { rounds: 1 })).rejects.toThrow(
      /expected INFO/,
    );
  });
});

describe("summarise", () => {
  it("gives median and worst", () => {
    expect(summarise([5, 1, 3])).toEqual({ n: 3, median: 3, worst: 5 });
    expect(summarise([4, 1, 3, 2])).toEqual({ n: 4, median: 2.5, worst: 4 });
  });
});

const url = process.env.NATS_PROBE_URL;
describe.skipIf(!url)("against a real nats-server WebSocket", () => {
  it("gets PONG over wss", async () => {
    const ws = new WebSocket(url as string);
    ws.binaryType = "arraybuffer";
    const inbox: (string | Uint8Array)[] = [];
    let wake: (() => void) | null = null;
    ws.onmessage = (e) => {
      inbox.push(
        typeof e.data === "string" ? e.data : new Uint8Array(e.data),
      );
      wake?.();
    };
    await new Promise((r, j) => {
      ws.onopen = r;
      ws.onerror = j;
    });
    const socket = {
      async read() {
        while (inbox.length === 0)
          await new Promise<void>((r) => {
            wake = r;
          });
        return inbox.shift() as string | Uint8Array;
      },
      async write(d: string | Uint8Array) {
        ws.send(d);
      },
      async close() {
        ws.close();
      },
    };
    const r = await pingRounds(socket, { rounds: 10 });
    await socket.close();
    expect(r.samples.length).toBe(10);
    expect(typeof r.info.version).toBe("string");
  });
});
