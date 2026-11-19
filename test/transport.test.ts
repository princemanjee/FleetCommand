// Plan task 29: reaching the core. Unit tests run against a fake JSON-RPC server
// on a temporary named pipe (Windows) or Unix socket, so they need no running
// core; the one test that asks the real core skips itself when none is running.
// The same command on macOS and Windows: bun test test/transport.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHcCommand } from "../src/hc-cli.ts";
import { HcError } from "../src/herdr/client.ts";
import { resolveEndpoint } from "../src/herdr/endpoint.ts";
import {
  connectHc,
  HcCoreNotRunningError,
  HcSocketUnusableError,
  openSocketSession,
} from "../src/herdr/transport.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-transport-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const isWindows = process.platform === "win32";
let counter = 0;
const unique = (): string =>
  `fleetctl-t29-${process.pid}-${Date.now()}-${++counter}`;

/** A fake core on a temporary pipe or socket: answers hello and server.status. */
function fakeCore(): Promise<{
  path: string;
  requests: string[];
  close(): Promise<void>;
}> {
  const path = isWindows
    ? `\\\\.\\pipe\\${unique()}`
    : join(base, `${++counter}.sock`);
  const requests: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        at = buffer.indexOf("\n");
        const req = JSON.parse(line) as { id: number; method: string };
        requests.push(req.method);
        const result =
          req.method === "hello"
            ? {
                generation: 1,
                version: "9.9.9",
                core: { id: "c1", name: "fake" },
                framed: false,
                methods: [],
                features: [],
              }
            : {
                version: "9.9.9",
                core: { id: "c1", name: "fake" },
                live: 3,
                finished: 1,
                holders: [],
              };
        socket.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: req.id, result })}\n`,
        );
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(path, () =>
      resolve({
        path,
        requests,
        close: () => new Promise((r) => server.close(() => r())),
      }),
    );
  });
}

describe("endpoint resolution (no hc involved)", () => {
  test("macOS: <state>/herdr-core/<session>/<session>.sock, session default", () => {
    const e = resolveEndpoint({
      platform: "darwin",
      env: {},
      home: "/HOME",
    });
    expect(e.session).toBe("default");
    expect(e.path.replaceAll("\\", "/")).toBe(
      "/HOME/.local/state/herdr-core/default/default.sock",
    );
  });

  test("HC_SESSION names the session and XDG_STATE_HOME moves the state", () => {
    const e = resolveEndpoint({
      platform: "darwin",
      env: { HC_SESSION: "lab", XDG_STATE_HOME: "/s" },
      home: "/HOME",
    });
    expect(e.session).toBe("lab");
    expect(e.path.replaceAll("\\", "/")).toBe("/s/herdr-core/lab/lab.sock");
    expect(e.env).toEqual({ HC_SESSION: "lab" });
  });

  test("Windows: the named pipe herdr-core-<user>-<session>.sock", () => {
    const e = resolveEndpoint({
      platform: "win32",
      env: { HC_SESSION: "lab" },
      user: "me",
    });
    expect(e.path).toBe("\\\\.\\pipe\\herdr-core-me-lab.sock");
  });

  test("HC_SOCKET wins; HC_TERMINAL_SOCKET only when no session is named", () => {
    expect(
      resolveEndpoint({ platform: "linux", env: { HC_SOCKET: "/a.sock" } })
        .path,
    ).toBe("/a.sock");
    expect(
      resolveEndpoint({
        platform: "linux",
        env: { HC_TERMINAL_SOCKET: "/t.sock" },
      }).path,
    ).toBe("/t.sock");
    expect(
      resolveEndpoint({
        platform: "linux",
        env: { HC_TERMINAL_SOCKET: "/t.sock", HC_SESSION: "lab" },
        home: "/H",
      }).path.replaceAll("\\", "/"),
    ).toBe("/H/.local/state/herdr-core/lab/lab.sock");
  });
});

describe("the direct route against a fake core", () => {
  test("openSocketSession answers a request", async () => {
    const core = await fakeCore();
    try {
      const session = await openSocketSession(core.path, { timeoutMs: 3000 });
      const status = (await session.request("server.status", {})) as {
        version: string;
      };
      expect(status.version).toBe("9.9.9");
      session.close();
    } finally {
      await core.close();
    }
  });

  test("fleetctl hc status --json returns the core version", async () => {
    const core = await fakeCore();
    const out: string[] = [];
    const err: string[] = [];
    try {
      const code = await runHcCommand(["status", "--json"], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        connectOptions: { env: { HC_SOCKET: core.path }, timeoutMs: 3000 },
      });
      expect(err).toEqual([]);
      expect(code).toBe(0);
      expect((JSON.parse(out.join("\n")) as { version: string }).version).toBe(
        "9.9.9",
      );
      expect(core.requests).toEqual(["hello", "server.status"]);
    } finally {
      await core.close();
    }
  });

  test("without --json it prints a one-line summary", async () => {
    const core = await fakeCore();
    const out: string[] = [];
    try {
      const code = await runHcCommand(["status"], {
        out: (l) => out.push(l),
        err: () => {},
        connectOptions: { env: { HC_SOCKET: core.path }, timeoutMs: 3000 },
      });
      expect(code).toBe(0);
      expect(out[0]).toContain("9.9.9");
    } finally {
      await core.close();
    }
  });
});

describe("no core running", () => {
  test("an unused HC_SESSION gives core_not_running and starts nothing", async () => {
    const state = join(base, "state");
    const marker = join(base, "hc-was-run");
    // A fake hc that would leave a marker if the fallback ever ran it.
    const fake = join(base, "fake-hc.js");
    writeFileSync(
      fake,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`,
    );
    const out: string[] = [];
    const err: string[] = [];
    const code = await runHcCommand(["status", "--json"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connectOptions: {
        env: { HC_SESSION: unique(), XDG_STATE_HOME: state },
        timeoutMs: 3000,
        hc: { program: process.execPath, args: [fake] },
      },
    });
    expect(code).toBe(1);
    expect(out).toEqual([]);
    const body = JSON.parse(err.join("\n")) as { error: { kind: string } };
    expect(body.error.kind).toBe("core_not_running");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(state)).toBe(false);
  });

  test("connectHc throws HcCoreNotRunningError, not a fallback", async () => {
    await expect(
      connectHc({
        env: { HC_SESSION: unique(), XDG_STATE_HOME: join(base, "none") },
        timeoutMs: 3000,
      }),
    ).rejects.toBeInstanceOf(HcCoreNotRunningError);
  });

  test("a stale socket file with nobody listening is also core_not_running", async () => {
    if (isWindows) return; // a pipe has no stale file
    const stale = join(base, "stale.sock");
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(stale, () => r()));
    // Closing may leave the file behind; either way nobody listens.
    await new Promise<void>((r) => server.close(() => r()));
    await expect(
      connectHc({ env: { HC_SOCKET: stale }, timeoutMs: 3000 }),
    ).rejects.toBeInstanceOf(HcCoreNotRunningError);
  });
});

describe("the hc connect fallback", () => {
  test("any other direct failure is thrown and hc is never run", async () => {
    const marker = join(base, "hc-was-run-2");
    const fake = join(base, "fake-hc-2.js");
    writeFileSync(
      fake,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`,
    );
    await expect(
      connectHc({
        env: { HC_SESSION: "lab" },
        timeoutMs: 3000,
        openSocket: () => Promise.reject(new HcError("something else")),
        hc: { program: process.execPath, args: [fake] },
      }),
    ).rejects.toThrow("something else");
    expect(existsSync(marker)).toBe(false);
  });

  test("a socket path too long to exist is core_not_running, not a fallback", async () => {
    if (isWindows) return;
    const long = join(base, "x".repeat(120));
    await expect(
      connectHc({
        env: { HC_SOCKET: join(long, "a.sock") },
        timeoutMs: 3000,
        hc: { program: process.execPath, args: ["-e", ""] },
      }),
    ).rejects.toBeInstanceOf(HcCoreNotRunningError);
  });

  test("a direct route that fails for another reason falls back to hc connect", async () => {
    const fake = join(base, "fake-fallback.js");
    writeFileSync(
      fake,
      [
        'let b = "";',
        'process.stdin.on("data", (c) => {',
        "  b += c;",
        "  let i;",
        '  while ((i = b.indexOf("\\n")) >= 0) {',
        "    const r = JSON.parse(b.slice(0, i));",
        "    b = b.slice(i + 1);",
        "    const result = { via: 'hc', session: process.env.HC_SESSION ?? null };",
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: r.id, result }) + "\\n");',
        "  }",
        "});",
      ].join("\n"),
    );
    const session = await connectHc({
      env: { HC_SESSION: "lab" },
      timeoutMs: 3000,
      openSocket: () =>
        Promise.reject(new HcSocketUnusableError("permission denied")),
      hc: { program: process.execPath, args: [fake] },
    });
    try {
      const reply = (await session.request("anything", {})) as {
        via: string;
        session: string;
      };
      expect(reply).toEqual({ via: "hc", session: "lab" });
    } finally {
      session.close();
    }
  });
});

test("the temporary directory holds no state a started core would leave", () => {
  const names = readdirSync(base);
  expect(names.some((n) => n.includes("herdr-core"))).toBe(false);
});

describe("the real core (read-only; skipped when none is running)", () => {
  test("hc status --json returns a version", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runHcCommand(["status", "--json"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connectOptions: { timeoutMs: 5000 },
    });
    if (code !== 0) {
      const kind = (JSON.parse(err.join("\n")) as { error: { kind: string } })
        .error.kind;
      expect(kind).toBe("core_not_running"); // anything else is a real failure
      return; // no core here: skip cleanly
    }
    expect(
      typeof (JSON.parse(out.join("\n")) as { version: string }).version,
    ).toBe("string");
  });
});
