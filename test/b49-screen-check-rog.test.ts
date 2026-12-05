// Bug B49: `fleetctl screen check` could not check the ROG laptop. It runs
// `fleetctl --fleet rog screen check --here` there through herdr-core's machine.exec, which answers
// only when that program ends (it may run up to its own `timeout`, 600 s for `--fleet`). But every
// request on a core session waited at most 10 s for its reply, so a render slower than 10 s (the ROG
// is Windows over ssh) failed with "timed out after 10000 ms waiting for a reply to machine.exec".
// A request that names its own time limit now waits that long plus a margin, and a reply that still
// never comes names the machine it was for. No real machine or core is touched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSocketSession, replyWaitMs } from "../src/herdr/transport.ts";
import { type MachineRender, runScreenCheck } from "../src/screen-check.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-b49-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const isWindows = process.platform === "win32";
let n = 0;

/** A fake core that answers every request after `delayMs`. */
function slowCore(
  delayMs: number,
): Promise<{ path: string; close(): Promise<void> }> {
  const path = isWindows
    ? `\\\\.\\pipe\\fc-b49-${process.pid}-${Date.now()}-${++n}`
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
              `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } })}\n`,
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

describe("B49: a request that runs a program waits as long as the program may run", () => {
  test("machine.exec waits for its own timeout plus a margin, not the session's 10 s", () => {
    expect(replyWaitMs("machine.exec", { timeout: 600 }, 10_000)).toBe(630_000);
    // No timeout given: the core's own default for machine.exec is 60 s.
    expect(replyWaitMs("machine.exec", {}, 10_000)).toBe(90_000);
    expect(replyWaitMs("machine.exec", { timeout: null }, 10_000)).toBe(90_000);
    // A request that names no time limit keeps the session's.
    expect(replyWaitMs("machine.list", {}, 10_000)).toBe(10_000);
    // Never shorter than the session's.
    expect(replyWaitMs("terminal.interrupt", { timeout: 1 }, 60_000)).toBe(
      60_000,
    );
  });

  test("a machine.exec slower than the session's limit still gets its answer", async () => {
    const core = await slowCore(400);
    try {
      const session = await openSocketSession(core.path, { timeoutMs: 150 });
      try {
        // machine.list names no limit: it times out at the session's 150 ms.
        await expect(session.request("machine.list", {})).rejects.toThrow(
          /timed out after 150 ms/,
        );
        // machine.exec with timeout 1 s: it waits, and the 400 ms answer arrives.
        await expect(
          session.request("machine.exec", {
            argv: ["fleetctl"],
            on: "rog",
            timeout: 1,
          }),
        ).resolves.toEqual({ ok: true });
      } finally {
        session.close();
      }
    } finally {
      await core.close();
    }
  });

  test("a reply that never comes names the machine it was for", async () => {
    const core = await slowCore(60_000);
    try {
      const session = await openSocketSession(core.path, { timeoutMs: 100 });
      try {
        await expect(
          session.request("machine.list", { on: "rog" }),
        ).rejects.toThrow(
          "timed out after 100 ms waiting for a reply to machine.list on rog",
        );
      } finally {
        session.close();
      }
    } finally {
      await core.close();
    }
  });
});

describe("B49: screen check names the machine that was too slow", () => {
  test("a timed-out machine is reported as too slow, by name, and not redrawn here", async () => {
    const home = join(base, "home");
    const lines: string[] = [];
    const asked: string[][] = [];
    const pc: MachineRender = {
      modDir: "x",
      choices: [],
      pages: [],
      refused: [],
      here: { name: "windows", host: "PRINCE-Desktop" },
      sectors: { rog: "laptop-1" },
      version: "t",
    };
    const code = await runScreenCheck([], {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
      fleetHome: home,
      fleetctl: async (a) => {
        asked.push(a);
        if (a[0] === "sector")
          return {
            code: 0,
            stdout: JSON.stringify({
              machines: [{ name: "rog", host: "laptop-1", state: "connected" }],
            }),
            stderr: "",
          };
        if (a[0] === "--fleet")
          return {
            code: 1,
            stdout: "",
            stderr:
              "fleetctl --fleet rog: hc_error: timed out after 630000 ms waiting for a reply to machine.exec on rog",
          };
        return { code: 0, stdout: JSON.stringify(pc), stderr: "" };
      },
    });
    expect(code).toBe(1);
    expect(
      lines.some((l) =>
        /rog could not be checked: too slow: its pages were not drawn within the time limit \(.*machine\.exec on rog\)/.test(
          l,
        ),
      ),
    ).toBe(true);
    // A slow machine is not drawn again here with its data (that would only be slower).
    expect(asked.some((a) => a.includes("--via"))).toBe(false);
  });
});
