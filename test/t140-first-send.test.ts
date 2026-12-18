// Task P10.SS1.SH1.T140: on 18 Dec 15:20-15:45 on the PC, `fleetctl dispatch --class claude-code`
// failed 5 times in 7 with "timed out after 10000 ms waiting for a reply to terminal.send". The core
// pastes only into a quiet screen, and a Claude Code just started keeps redrawing while its MCP
// servers connect: terminal t18v reported idle 0.9 s after start, the send went out then, and its
// turn started 12.6 s later, 2.6 s after the client had given up and closed the terminal.
// terminal.send now waits SEND_DEFAULT_SECONDS plus the margin, and a send that still times out is
// checked for a late turn before it is sent once more. No real core or harness is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AdapterError,
  CLASS_LABEL,
  findShipClass,
  launchAgent,
  SEND_LAND_CHECKS,
} from "../src/adapters.ts";
import { HcRpcError, HcTimeoutError } from "../src/herdr/client.ts";
import {
  openSocketSession,
  REPLY_MARGIN_MS,
  replyWaitMs,
  SEND_DEFAULT_SECONDS,
} from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t140-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const isWindows = process.platform === "win32";
let n = 0;

/** A fake core that answers every request after `delayMs`. */
function slowCore(
  delayMs: number,
): Promise<{ path: string; close(): Promise<void> }> {
  const path = isWindows
    ? `\\\\.\\pipe\\fc-t140-${process.pid}-${Date.now()}-${++n}`
    : join(base, `${++n}.sock`);
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        const req = JSON.parse(buffer.slice(0, at)) as { id: number };
        buffer = buffer.slice(at + 1);
        at = buffer.indexOf("\n");
        setTimeout(
          () =>
            socket.write(
              `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { started: true, turn: 0 } })}\n`,
            ),
          delayMs,
        );
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(path, () =>
      resolve({
        path,
        close: () => new Promise<void>((r) => server.close(() => r())),
      }),
    ),
  );
}

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t9",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: { [CLASS_LABEL]: "claude-code" },
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

/**
 * A fake core for one launch: idle at turn 0 until the brief goes in. `sends` says what each
 * terminal.send does in turn; `lands` says whether a timed-out send's turn starts afterwards.
 */
function core(sends: ("ok" | "timeout" | "error")[], lands: boolean) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let sent = 0;
  let landed = false;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "terminal.run") return term();
      if (method === "terminal.get")
        return landed
          ? term({ status: { state: "working" }, turn: 1 })
          : term({ status: { state: "idle" }, turn: 0 });
      if (method === "terminal.send") {
        const what = sends[Math.min(sent++, sends.length - 1)];
        if (what === "timeout") {
          if (lands) landed = true;
          throw new HcTimeoutError(
            "timed out after 90000 ms waiting for a reply to terminal.send",
          );
        }
        if (what === "error")
          throw new HcRpcError({
            code: -32000,
            message: "not found",
            data: { kind: "not_found" },
          });
        landed = true;
        return { started: true, turn: 0 };
      }
      return {};
    }) as never,
  };
  const sendCount = () =>
    calls.filter((c) => c.method === "terminal.send").length;
  return { client, calls, sendCount };
}

describe("T140: terminal.send waits as long as the core may take to paste", () => {
  test("a send waits SEND_DEFAULT_SECONDS plus the margin, not the session's 10 s", () => {
    expect(SEND_DEFAULT_SECONDS).toBeGreaterThanOrEqual(30);
    expect(replyWaitMs("terminal.send", {}, 10_000)).toBe(
      SEND_DEFAULT_SECONDS * 1000 + REPLY_MARGIN_MS,
    );
    // With `wait`: its own wait on top, else the core's 180 s.
    expect(
      replyWaitMs("terminal.send", { wait: true, timeout: 20 }, 10_000),
    ).toBe((SEND_DEFAULT_SECONDS + 20) * 1000 + REPLY_MARGIN_MS);
    expect(replyWaitMs("terminal.send", { wait: true }, 10_000)).toBe(
      (SEND_DEFAULT_SECONDS + 180) * 1000 + REPLY_MARGIN_MS,
    );
    // Other requests are unchanged.
    expect(replyWaitMs("terminal.get", {}, 10_000)).toBe(10_000);
  });

  test("a send slower than the session's limit still gets its answer; a timeout is an HcTimeoutError", async () => {
    const c = await slowCore(400);
    try {
      const session = await openSocketSession(c.path, { timeoutMs: 150 });
      try {
        const other = await session
          .request("terminal.get", { terminal: "t9" })
          .catch((e: unknown) => e);
        expect(other).toBeInstanceOf(HcTimeoutError);
        await expect(
          session.request("terminal.send", { terminal: "t9", text: "brief" }),
        ).resolves.toEqual({ started: true, turn: 0 });
      } finally {
        session.close();
      }
    } finally {
      await c.close();
    }
  });
});

describe("T140: a first message whose send timed out", () => {
  test("a send that landed late is not sent again", async () => {
    const f = core(["timeout"], true);
    const r = await launchAgent(
      f.client,
      findShipClass("claude-code"),
      { message: "the brief" },
      noSleep,
    );
    expect(f.sendCount()).toBe(1);
    expect(r.message).toEqual({ started: true, landedLate: true });
  });

  test("a send that never landed is sent once more", async () => {
    const f = core(["timeout", "ok"], false);
    const r = await launchAgent(
      f.client,
      findShipClass("claude-code"),
      { message: "the brief" },
      noSleep,
    );
    expect(f.sendCount()).toBe(2);
    // It looked for the late turn first, SEND_LAND_CHECKS times.
    const sendAt = f.calls.findIndex((c) => c.method === "terminal.send");
    const resendAt = f.calls.findIndex(
      (c, i) => i > sendAt && c.method === "terminal.send",
    );
    expect(
      f.calls.slice(sendAt, resendAt).filter((c) => c.method === "terminal.get")
        .length,
    ).toBe(SEND_LAND_CHECKS);
    expect(r.message).toEqual({ started: true, resent: true });
  });

  test("a second timeout fails the launch: one retry only", async () => {
    const f = core(["timeout", "timeout"], false);
    await expect(
      launchAgent(
        f.client,
        findShipClass("claude-code"),
        { message: "the brief" },
        noSleep,
      ),
    ).rejects.toBeInstanceOf(HcTimeoutError);
    expect(f.sendCount()).toBe(2);
  });

  test("another error is not retried", async () => {
    const f = core(["error"], false);
    await expect(
      launchAgent(
        f.client,
        findShipClass("claude-code"),
        { message: "the brief" },
        noSleep,
      ),
    ).rejects.toBeInstanceOf(HcRpcError);
    expect(f.sendCount()).toBe(1);
  });

  test("a program that ends after the timeout is reported, not sent to again", async () => {
    let sent = false;
    const client = {
      // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
      call: (async (method: string, _params: any) => {
        if (method === "terminal.run") return term();
        if (method === "terminal.get")
          return sent
            ? term({ state: "finished", exit_code: 1, turn: 0 })
            : term({ status: { state: "idle" }, turn: 0 });
        if (method === "terminal.send") {
          if (sent) throw new Error("sent twice");
          sent = true;
          throw new HcTimeoutError("timed out");
        }
        return {};
      }) as never,
    };
    await expect(
      launchAgent(
        client,
        findShipClass("claude-code"),
        { message: "the brief" },
        noSleep,
      ),
    ).rejects.toBeInstanceOf(AdapterError);
  });
});
