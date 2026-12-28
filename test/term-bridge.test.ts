// The terminal bridge (task P22.SS2.SH1.T1, ticket 24): framed protocol, localhost WebSocket
// server, per-session token, replay buffer, look-only mode and EXIT. The viewer is the real
// WebSocket test viewer in test/fixtures/term-viewer.ts; the terminal behind the bridge is a
// stand-in with the same read/send/keys shape as src/herdr/terminal.ts. No core is touched.
import { afterEach, describe, expect, test } from "bun:test";
import { HcRpcError, HcTimeoutError } from "../src/herdr/client.ts";
import {
  BRIDGE_HOST,
  decodeFrame,
  decodeFrames,
  encodeFrame,
  FRAME,
  FrameError,
  generateBridgeToken,
  MAX_FRAME_BYTES,
  MAX_REPLAY_BYTES,
  requestHasToken,
  startTermBridge,
  type TermBridge,
  type TermBridgeOptions,
} from "../src/term-bridge.ts";
import {
  connectViewer,
  frameJson,
  frameText,
  type TestViewer,
} from "./fixtures/term-viewer.ts";

const bridges: TermBridge[] = [];
const viewers: TestViewer[] = [];

afterEach(async () => {
  for (const v of viewers.splice(0)) v.close();
  for (const b of bridges.splice(0)) await b.stop();
});

function backend(initial = "") {
  let text = initial;
  const sends: string[] = [];
  const keys: string[][] = [];
  const reads: string[] = [];
  let instance = {
    state: "live" as "live" | "finished",
    cwd: "/berth/example",
    foreground: {
      argv: ["/bin/sh"],
      cwd: "/berth/example",
      name: "sh",
      pid: 1,
    },
    argv: ["/bin/sh"],
    exit_code: null as number | null,
    signal: null as number | null,
    reason: null as string | null,
  };
  const ops: TermBridgeOptions["ops"] = {
    read: async (terminal) => {
      reads.push(terminal);
      return { text, complete: true, how: "screen" };
    },
    send: async (_terminal, line) => {
      sends.push(line);
      text += `$ ${line}\r\nGOT[${line}]\r\n`;
      return { terminal: "t1" } as never;
    },
    keys: async (_terminal, names) => {
      keys.push([...names]);
      return { terminal: "t1" } as never;
    },
  };
  return {
    ops,
    sends,
    keys,
    reads,
    info: async () => instance,
    setInfo: (next: Partial<typeof instance>) => {
      instance = { ...instance, ...next };
    },
    append: (more: string) => {
      text += more;
    },
    text: () => text,
  };
}

describe("the frame codec", () => {
  test("kind byte, 4-byte big-endian length, data; frames decode back to back", () => {
    const one = encodeFrame(FRAME.OUTPUT, "hello");
    expect([...one.slice(0, 5)]).toEqual([FRAME.OUTPUT, 0, 0, 0, 5]);
    expect(frameText({ kind: FRAME.OUTPUT, data: one.slice(5) })).toBe("hello");

    const two = encodeFrame(FRAME.INPUT, "world");
    const both = Buffer.concat([one, two]);
    expect(decodeFrames(both).map((f) => [f.kind, frameText(f)])).toEqual([
      [FRAME.OUTPUT, "hello"],
      [FRAME.INPUT, "world"],
    ]);

    // A short buffer is not an error: the caller waits for more bytes.
    expect(decodeFrame(both.slice(0, 4))).toBeNull();
    expect(decodeFrame(both.slice(0, 7))).toBeNull();
    const first = decodeFrame(both);
    expect(first?.rest.length).toBe(two.length);
  });

  test("a frame over the size limit is refused", () => {
    expect(() =>
      encodeFrame(FRAME.OUTPUT, new Uint8Array(MAX_FRAME_BYTES + 1)),
    ).toThrow(FrameError);
    const declared = new Uint8Array(5);
    declared[0] = FRAME.OUTPUT;
    new DataView(declared.buffer).setUint32(1, MAX_FRAME_BYTES + 1, false);
    expect(() => decodeFrame(declared)).toThrow(FrameError);
    expect(() => encodeFrame(-1)).toThrow(FrameError);
    expect(() => encodeFrame(256)).toThrow(FrameError);
  });
});

describe("the token", () => {
  test("a fresh per-session token is long and URL-safe", () => {
    const a = generateBridgeToken();
    const b = generateBridgeToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  test("accepted in the query, x-fleet-token or Authorization: Bearer; missing or wrong refused", () => {
    const expected = "token-abc";
    const req = (url: string, headers: Record<string, string> = {}) =>
      new Request(url, { headers });
    expect(
      requestHasToken(req("http://127.0.0.1:1/?token=token-abc"), expected),
    ).toBe(true);
    expect(
      requestHasToken(
        req("http://127.0.0.1:1/", { "x-fleet-token": "token-abc" }),
        expected,
      ),
    ).toBe(true);
    expect(
      requestHasToken(
        req("http://127.0.0.1:1/", { authorization: "Bearer token-abc" }),
        expected,
      ),
    ).toBe(true);
    expect(requestHasToken(req("http://127.0.0.1:1/"), expected)).toBe(false);
    expect(
      requestHasToken(req("http://127.0.0.1:1/?token=wrong"), expected),
    ).toBe(false);
    expect(
      requestHasToken(req("http://127.0.0.1:1/?token=token-ab"), expected),
    ).toBe(false);
    expect(
      requestHasToken(
        req("http://127.0.0.1:1/", { authorization: "Basic token-abc" }),
        expected,
      ),
    ).toBe(false);
  });
});

describe("the bridge server", () => {
  test("listens on localhost only and refuses a non-loopback address", async () => {
    const b = backend();
    await expect(
      startTermBridge({
        terminal: "t1",
        ops: b.ops,
        token: "tok",
        hostname: "0.0.0.0",
        pollMs: 0,
      }),
    ).rejects.toThrow("localhost only");
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 0,
      info: b.info,
    });
    bridges.push(bridge);
    expect(bridge.hostname).toBe(BRIDGE_HOST);
    expect(bridge.hostname).toBe("127.0.0.1");
    expect(bridge.url).toBe(`ws://127.0.0.1:${bridge.port}/`);
  });

  test("refuses a missing or wrong token before upgrading", async () => {
    const b = backend("READY\r\n");
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "secret",
      pollMs: 0,
      info: b.info,
    });
    bridges.push(bridge);

    for (const query of ["", "?token=wrong", "?token="]) {
      const res = await fetch(`http://127.0.0.1:${bridge.port}/${query}`);
      expect(res.status).toBe(401);
    }
    await expect(
      connectViewer(`ws://127.0.0.1:${bridge.port}/`),
    ).rejects.toThrow();
    await expect(
      connectViewer(`ws://127.0.0.1:${bridge.port}/?token=wrong`),
    ).rejects.toThrow();

    const ok = await fetch(`http://127.0.0.1:${bridge.port}/?token=secret`);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      ok: boolean;
      terminal: string;
      lookOnly: boolean;
    };
    expect(body).toMatchObject({ ok: true, terminal: "t1", lookOnly: false });

    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=secret`,
    );
    viewers.push(viewer);
    expect(bridge.clients()).toBe(1);
  });

  test("a viewer connects, types a command and reads its output", async () => {
    const b = backend("READY\r\n");
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 15,
      info: b.info,
    });
    bridges.push(bridge);

    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    const hello = await viewer.hello();
    expect(hello).toEqual({
      offset: 0,
      folder: "/berth/example",
      shell: ["/bin/sh"],
      answers: true,
    });
    await viewer.waitOutput("READY");

    viewer.sendInput("echo hi\n");
    const out = await viewer.waitOutput("GOT[echo hi]");
    expect(out).toContain("$ echo hi");
    expect(b.sends).toEqual(["echo hi"]);
    expect(b.keys).toEqual([]);
    expect(b.reads.every((t) => t === "t1")).toBe(true);

    // An empty line and control keys map to named keys, not send.
    viewer.sendInput("\n");
    viewer.sendInput("\x03");
    const until = Date.now() + 2000;
    while (b.keys.length < 2 && Date.now() < until)
      await new Promise((r) => setTimeout(r, 10));
    expect(b.keys).toEqual([["enter"], ["ctrl+c"]]);
    expect(b.sends).toEqual(["echo hi"]);
  });

  test("other Ctrl keys are pressed at once and keep the line; pasted lines each go on their Enter (P10.SS1.SH1.T213)", async () => {
    const b = backend("READY\r\n");
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 15,
      info: b.info,
    });
    bridges.push(bridge);
    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    await viewer.hello();
    // Ctrl+L mid-line, then the rest of the line and Enter: the key goes at once, the line is whole.
    viewer.sendInput("ec\x0cho one\r");
    // Ctrl+D on an empty line; then a pasted block of two lines.
    viewer.sendInput("\x04");
    viewer.sendInput("echo two\recho three\r");
    await viewer.waitOutput("GOT[echo three]");
    expect(b.sends).toEqual(["echo one", "echo two", "echo three"]);
    expect(b.keys).toEqual([["ctrl+l"], ["ctrl+d"]]);
  });

  test("says for each line whether the terminal took it: refused, unknown or sent (P30.SS2.SH4.T13)", async () => {
    const b = backend("READY\r\n");
    const errors: unknown[] = [];
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: {
        ...b.ops,
        send: async (terminal, line) => {
          if (line === "refused")
            throw new HcRpcError({
              code: -32000,
              message: "blocked",
              data: { kind: "blocked" },
            });
          if (line === "lost") throw new HcTimeoutError("timed out");
          return b.ops.send(terminal, line);
        },
      },
      token: "tok",
      pollMs: 0,
      info: b.info,
      onError: (e) => errors.push(e),
    });
    bridges.push(bridge);
    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    await viewer.hello();
    viewer.sendInput("ref"); // INPUT frame 1: no Enter yet, so no answer
    viewer.sendInput("used\r");
    viewer.sendInput("lost\r");
    viewer.sendInput("fine\r");
    viewer.sendInput("\x03");
    await viewer.waitFor(
      (f) => f.kind === FRAME.SENT && frameJson<{ n: number }>(f).n === 5,
    );
    const said = viewer.frames
      .filter((f) => f.kind === FRAME.SENT)
      .map((f) => frameJson<Record<string, unknown>>(f));
    expect(said).toMatchObject([
      { n: 2, ok: false, sure: true, kind: "blocked" },
      { n: 3, ok: false, sure: false, kind: "timeout" },
      { n: 4, ok: true },
      { n: 5, ok: true },
    ]);
    expect(b.sends).toEqual(["fine"]);
    expect(errors).toHaveLength(2);
  });

  test("PING from the viewer is echoed; PING from the server reaches the viewer", async () => {
    const b = backend();
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 0,
      info: b.info,
    });
    bridges.push(bridge);
    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    await viewer.hello();
    viewer.sendPing("abc");
    const echoed = await viewer.waitKind(FRAME.PING);
    expect(frameText(echoed)).toBe("abc");

    bridge.ping("srv");
    const until = Date.now() + 2000;
    while (
      viewer.frames.filter((f) => f.kind === FRAME.PING).length < 2 &&
      Date.now() < until
    )
      await new Promise((r) => setTimeout(r, 10));
    const pings = viewer.frames
      .filter((f) => f.kind === FRAME.PING)
      .map(frameText);
    expect(pings).toEqual(["abc", "srv"]);
  });

  test("RESIZE calls the resize hook; INPUT types; look-only never calls send, keys or resize", async () => {
    const resizes: [number, number][] = [];
    const b = backend();
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 0,
      info: b.info,
      resize: (cols, rows) => {
        resizes.push([cols, rows]);
      },
    });
    bridges.push(bridge);
    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    await viewer.hello();
    viewer.sendInput("date\n");
    viewer.sendResize(120, 40);
    // Wait for the queued input and the resize hook to run.
    const until = Date.now() + 2000;
    while ((b.sends.length < 1 || resizes.length < 1) && Date.now() < until)
      await new Promise((r) => setTimeout(r, 10));
    expect(b.sends).toEqual(["date"]);
    expect(resizes).toEqual([[120, 40]]);

    const look = backend("LOOK\r\n");
    const lookResizes: [number, number][] = [];
    const lookBridge = await startTermBridge({
      terminal: "t2",
      ops: look.ops,
      token: "look",
      lookOnly: true,
      pollMs: 0,
      info: look.info,
      resize: (cols, rows) => {
        lookResizes.push([cols, rows]);
      },
    });
    bridges.push(lookBridge);
    expect(lookBridge.lookOnly).toBe(true);
    const lookViewer = await connectViewer(
      `ws://127.0.0.1:${lookBridge.port}/?token=look`,
    );
    viewers.push(lookViewer);
    await lookViewer.hello();
    await lookViewer.waitOutput("LOOK");

    lookViewer.sendInput("rm -rf /\n");
    lookViewer.sendInput("\x03");
    lookViewer.sendResize(200, 60);
    lookViewer.sendPing("still-here");
    await lookViewer.waitKind(FRAME.PING);
    // Let any wrongly queued work reach the stand-in.
    await new Promise((r) => setTimeout(r, 80));
    expect(look.sends).toEqual([]);
    expect(look.keys).toEqual([]);
    expect(lookResizes).toEqual([]);
    expect(lookBridge.clients()).toBe(1);

    // Output still flows, and the next poll notices it.
    look.append("MORE\r\n");
    await lookBridge.poll();
    await lookViewer.waitOutput("MORE");
  });

  test("after a drop and reconnect the viewer gets the output it missed", async () => {
    const b = backend("first\r\n");
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 0,
      info: b.info,
    });
    bridges.push(bridge);
    const viewer1 = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer1);
    await viewer1.hello();
    await viewer1.waitOutput("first");
    const gotFirst = viewer1.streamOffset;
    expect(gotFirst).toBe("first\r\n".length);

    viewer1.close();
    const until = Date.now() + 2000;
    while (bridge.clients() !== 0 && Date.now() < until)
      await new Promise((r) => setTimeout(r, 10));
    expect(bridge.clients()).toBe(0);

    b.append("missed-1\r\n");
    await bridge.poll();
    b.append("missed-2\r\n");
    await bridge.poll();

    const viewer2 = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok&offset=${gotFirst}`,
    );
    viewers.push(viewer2);
    const hello = await viewer2.hello();
    expect(hello.offset).toBe(gotFirst);
    const out = await viewer2.waitOutput("missed-1");
    expect(out).toBe("missed-1\r\nmissed-2\r\n");
    expect(out).not.toContain("first");
  });

  test("up to 1 MiB of output is replayed, and an old offset is clamped to the oldest kept byte", async () => {
    expect(MAX_REPLAY_BYTES).toBe(1024 * 1024);
    const big = `${"a".repeat(1024 * 1024 - 4)}ENDX`;
    const b = backend(big);
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 0,
      info: b.info,
    });
    bridges.push(bridge);

    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok&offset=0`,
    );
    viewers.push(viewer);
    const hello = await viewer.hello();
    expect(hello.offset).toBe(big.length - MAX_REPLAY_BYTES);
    await new Promise((r) => setTimeout(r, 80));
    expect(viewer.output().length).toBe(MAX_REPLAY_BYTES);
    expect(viewer.output().endsWith("ENDX")).toBe(true);
    expect(viewer.output().startsWith("a")).toBe(true);

    // A viewer that asks past the end gets a HELLO pinned to the end and no old bytes.
    const ahead = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok&offset=99999999`,
    );
    viewers.push(ahead);
    const aheadHello = await ahead.hello();
    expect(aheadHello.offset).toBe(big.length);
    await new Promise((r) => setTimeout(r, 30));
    expect(ahead.output()).toBe("");
  });

  test("EXIT is sent when the terminal finishes, including to a viewer joining after the end", async () => {
    const b = backend("bye\r\n");
    const bridge = await startTermBridge({
      terminal: "t1",
      ops: b.ops,
      token: "tok",
      pollMs: 0,
      infoEveryMs: 0,
      info: b.info,
    });
    bridges.push(bridge);
    const viewer = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(viewer);
    await viewer.hello();
    await viewer.waitOutput("bye");

    b.setInfo({ state: "finished", exit_code: 7, reason: "exit" });
    await bridge.poll();
    const exit = frameJson<{
      code: number | null;
      signal: number | null;
      reason: string | null;
    }>(await viewer.waitKind(FRAME.EXIT));
    expect(exit).toEqual({ code: 7, signal: null, reason: "exit" });

    const late = await connectViewer(
      `ws://127.0.0.1:${bridge.port}/?token=tok`,
    );
    viewers.push(late);
    await late.hello();
    const lateExit = frameJson<{ code: number | null }>(
      await late.waitKind(FRAME.EXIT),
    );
    expect(lateExit.code).toBe(7);
    expect(await late.waitOutput("bye")).toContain("bye");
  });
});
