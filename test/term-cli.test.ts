// `fleetctl term open <task> [--shell]` and `fleetctl term serve` (task P22.SS2.SH1.T1, ticket 24).
// The core is a fake session with the same request/result shape as herdr-core; the local serve runs
// the real bridge and the viewer in test/fixtures/term-viewer.ts. The `--on` forward uses the real
// detached fake-ssh fixture (test/fixtures/fake-ssh-forward.ts) in front of a local HTTP server.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HcSession } from "../src/herdr/transport.ts";
import { previewSshArgv, spawnDetachedForward } from "../src/preview.ts";
import { processAlive, processTreeEnd } from "../src/proc.ts";
import {
  runTermCommand,
  runTermOpenCommand,
  runTermServeCommand,
  TERM_USAGE,
  type TermDeps,
} from "../src/term-cli.ts";
import { connectViewer, type TestViewer } from "./fixtures/term-viewer.ts";

const tmp = mkdtempSync(join(tmpdir(), "fleet-term-"));
const FAKE_SSH = join(import.meta.dir, "fixtures", "fake-ssh-forward.ts");
const started: number[] = [];
const viewers: TestViewer[] = [];

afterEach(() => {
  for (const v of viewers.splice(0)) v.close();
  for (const pid of started.splice(0))
    if (processAlive(pid)) processTreeEnd(pid);
});

// Remove the temp folder after all tests in this file finish.
afterAll(() => {
  for (const pid of started) if (processAlive(pid)) processTreeEnd(pid);
  rmSync(tmp, { recursive: true, force: true });
});

interface FakeCall {
  method: string;
  params: Record<string, unknown>;
}

function fakeSession(
  handler: (method: string, params: Record<string, unknown>) => unknown,
): { session: HcSession; calls: FakeCall[]; closed: () => boolean } {
  const calls: FakeCall[] = [];
  let isClosed = false;
  return {
    calls,
    closed: () => isClosed,
    session: {
      request: async (method, params = {}) => {
        calls.push({ method, params: params as Record<string, unknown> });
        return handler(method, params as Record<string, unknown>);
      },
      close: () => {
        isClosed = true;
      },
    },
  };
}

describe("term open", () => {
  test("starts a kept shell in the Task's Berth with fleet.role=shell", async () => {
    const core = fakeSession((method) => {
      if (method === "hello") return { generation: 1 };
      if (method === "terminal.run")
        return {
          address: "t7",
          argv: ["/bin/zsh", "-l"],
          labels: { "fleet.role": "shell", "fleet.task": "T1" },
          state: "live",
          cwd: "/work/dock/.fleet/spacedock/cmd-T1",
        };
      throw new Error(`unexpected method ${method}`);
    });
    const out: string[] = [];
    const err: string[] = [];
    const seen: { repo?: string; task?: string } = {};
    const code = await runTermOpenCommand(
      ["T1", "--shell", "--repo", "/work/repo", "--json"],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        connect: async () => core.session,
        berth: (repo, task) => {
          seen.repo = repo;
          seen.task = task;
          return { task, path: "/work/dock/.fleet/spacedock/cmd-T1" };
        },
      },
    );
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(seen).toEqual({ repo: "/work/repo", task: "T1" });
    expect(core.closed()).toBe(true);
    expect(core.calls.map((c) => c.method)).toEqual(["hello", "terminal.run"]);

    const run = core.calls[1]?.params as Record<string, unknown>;
    expect(run).toEqual({
      cwd: "/work/dock/.fleet/spacedock/cmd-T1",
      keep: true,
      labels: { "fleet.role": "shell", "fleet.task": "T1" },
      no_parent: true,
      outlive_parent: true,
      no_notify: true,
    });
    // The core starts the machine's own shell: an argv list or a shell line would be wrong.
    expect("argv" in run).toBe(false);
    expect("line" in run).toBe(false);

    expect(JSON.parse(out.join("\n"))).toEqual({
      task: "T1",
      berth: "/work/dock/.fleet/spacedock/cmd-T1",
      terminal: "t7",
      argv: ["/bin/zsh", "-l"],
      labels: { "fleet.role": "shell", "fleet.task": "T1" },
      keep: true,
    });
  });

  test("prints a readable line and points usage at the command", async () => {
    const core = fakeSession((method) =>
      method === "hello"
        ? { generation: 1 }
        : {
            address: "t8",
            argv: ["/bin/sh"],
            labels: { "fleet.role": "shell", "fleet.task": "T2" },
            state: "live",
            cwd: "/berth/T2",
          },
    );
    const out: string[] = [];
    const code = await runTermOpenCommand(["T2"], {
      out: (l) => out.push(l),
      err: () => {},
      connect: async () => core.session,
      berth: (_repo, task) => ({ task, path: "/berth/T2" }),
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("opened kept shell t8");
    expect(out.join("\n")).toContain("fleet.role=shell");

    const usageErr: string[] = [];
    expect(
      await runTermOpenCommand([], {
        out: () => {},
        err: (l) => usageErr.push(l),
      }),
    ).toBe(2);
    expect(usageErr.join("\n")).toContain("Usage: fleetctl term open");
  });
});

function serveFakeCore() {
  let text = "READY\r\n";
  const sends: string[] = [];
  const keys: string[][] = [];
  const terminals = [
    {
      address: "t1",
      name: "agent",
      state: "live",
      created_ms: 300,
      cwd: "/berth/T1",
      foreground: { cwd: "/berth/T1" },
      argv: ["/bin/sh"],
      labels: { "fleet.role": "commander", "fleet.task": "T1" },
    },
    {
      address: "t5",
      name: "shell-old",
      state: "live",
      created_ms: 100,
      cwd: "/berth/T0",
      foreground: { cwd: "/berth/T0" },
      argv: ["/bin/sh"],
      labels: { "fleet.role": "shell", "fleet.task": "T0" },
    },
    {
      address: "t9",
      name: "shell-new",
      state: "live",
      created_ms: 200,
      cwd: "/berth/T2",
      foreground: { cwd: "/berth/T2" },
      argv: ["/bin/zsh", "-l"],
      labels: { "fleet.role": "shell", "fleet.task": "T2" },
    },
  ];
  const core = fakeSession((method, params) => {
    if (method === "hello") return { generation: 1 };
    if (method === "terminal.list") {
      const labels = (params.labels ?? {}) as Record<string, string>;
      const want = Object.entries(labels);
      return {
        terminals: terminals.filter((t) =>
          want.every(([k, v]) => (t.labels as Record<string, string>)[k] === v),
        ),
      };
    }
    if (method === "terminal.get") {
      const t = terminals.find((x) => x.address === params.terminal);
      if (t === undefined)
        throw new Error(`no terminal ${String(params.terminal)}`);
      return t;
    }
    if (method === "terminal.read")
      return { text, complete: true, how: "screen" };
    if (method === "terminal.send") {
      sends.push(String(params.text));
      text += `$ ${String(params.text)}\r\nGOT[${String(params.text)}]\r\n`;
      return { terminal: params.terminal };
    }
    if (method === "terminal.keys") {
      keys.push([...(params.keys as string[])]);
      return { terminal: params.terminal };
    }
    throw new Error(`unexpected method ${method}`);
  });
  return { ...core, sends, keys, terminals };
}

async function waitForLine(lines: string[], timeoutMs = 5000): Promise<string> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const found = lines.find((l) => l.trim() !== "");
    if (found !== undefined) return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`no output within ${timeoutMs} ms`);
}

describe("term serve on localhost", () => {
  test("serves the newest live shell with a per-session token; a viewer types and reads output", async () => {
    const core = serveFakeCore();
    const out: string[] = [];
    const err: string[] = [];
    const stop = new AbortController();
    const finished = runTermServeCommand(["--json"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: async () => core.session,
      pollMs: 15,
      infoEveryMs: 0,
      signal: stop.signal,
    });
    const info = JSON.parse(await waitForLine(out)) as {
      terminal: string;
      hostname: string;
      port: number;
      url: string;
      token: string;
      lookOnly: boolean;
    };
    expect(err).toEqual([]);
    expect(info.terminal).toBe("t9");
    expect(info.hostname).toBe("127.0.0.1");
    expect(info.url).toBe(`ws://127.0.0.1:${info.port}/`);
    expect(info.token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(info.lookOnly).toBe(false);

    const viewer = await connectViewer(`${info.url}?token=${info.token}`);
    viewers.push(viewer);
    expect(await viewer.hello()).toEqual({
      offset: 0,
      folder: "/berth/T2",
      shell: ["/bin/zsh", "-l"],
      answers: true,
    });
    await viewer.waitOutput("READY");
    viewer.sendInput("echo from-viewer\n");
    expect(await viewer.waitOutput("GOT[echo from-viewer]")).toContain(
      "GOT[echo from-viewer]",
    );
    expect(core.sends).toEqual(["echo from-viewer"]);

    stop.abort();
    expect(await finished).toBe(0);
    expect(core.closed()).toBe(true);
  });

  test("look-only mode refuses typing and resizing while output still arrives", async () => {
    const core = serveFakeCore();
    const out: string[] = [];
    const stop = new AbortController();
    const finished = runTermServeCommand(
      ["--look-only", "--terminal", "t5", "--json"],
      {
        out: (l) => out.push(l),
        err: () => {},
        connect: async () => core.session,
        pollMs: 15,
        infoEveryMs: 0,
        signal: stop.signal,
      },
    );
    const info = JSON.parse(await waitForLine(out)) as {
      terminal: string;
      url: string;
      token: string;
      lookOnly: boolean;
    };
    expect(info.terminal).toBe("t5");
    expect(info.lookOnly).toBe(true);

    const viewer = await connectViewer(`${info.url}?token=${info.token}`);
    viewers.push(viewer);
    await viewer.hello();
    await viewer.waitOutput("READY");
    viewer.sendInput("should-not-run\n");
    viewer.sendInput("\x03");
    viewer.sendResize(123, 45);
    viewer.sendPing("ping");
    await viewer.waitKind(4);
    await new Promise((r) => setTimeout(r, 100));
    expect(core.sends).toEqual([]);
    expect(core.keys).toEqual([]);

    stop.abort();
    expect(await finished).toBe(0);
  });

  test("a bridge that loses the core says so, drops its viewers and ends (P30.SS2.SH4.T13)", async () => {
    const core = serveFakeCore();
    let end: (e: Error) => void = () => {};
    const out: string[] = [];
    const err: string[] = [];
    const finished = runTermServeCommand(["--json"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: async () => ({
        ...core.session,
        onClose: (h: (e: Error) => void) => {
          end = h;
        },
      }),
      pollMs: 15,
      infoEveryMs: 0,
      signal: new AbortController().signal,
    });
    const info = JSON.parse(await waitForLine(out)) as {
      url: string;
      token: string;
    };
    const viewer = await connectViewer(`${info.url}?token=${info.token}`);
    viewers.push(viewer);
    end(new Error("the connection closed"));
    await viewer.closed;
    expect(await finished).toBe(0);
    expect(err).toEqual([
      "fleetctl term serve: lost the core: the connection closed",
    ]);
  });

  test("a wrong token is refused by the running command; usage errors return 2", async () => {
    const core = serveFakeCore();
    const out: string[] = [];
    const stop = new AbortController();
    const finished = runTermServeCommand(["--json"], {
      out: (l) => out.push(l),
      err: () => {},
      connect: async () => core.session,
      pollMs: 15,
      infoEveryMs: 0,
      signal: stop.signal,
    });
    const info = JSON.parse(await waitForLine(out)) as { url: string };
    await expect(connectViewer(`${info.url}?token=wrong`)).rejects.toThrow();
    stop.abort();
    expect(await finished).toBe(0);

    const err: string[] = [];
    expect(
      await runTermServeCommand([], {
        out: () => {},
        err: (l) => err.push(l),
        connect: async () => {
          throw new Error("core down");
        },
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain("fleetctl term serve: core down");

    const usage: string[] = [];
    expect(
      await runTermServeCommand(["--on", "pc"], {
        out: () => {},
        err: (l) => usage.push(l),
      }),
    ).toBe(2);
    expect(usage.join("\n")).toContain(
      TERM_USAGE.trim().split("\n")[0] ?? "Usage:",
    );
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

describe("term serve --on another Sector", () => {
  test("forwards through the preview ssh command and reaches the remote bridge", async () => {
    const remote = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("remote-term-bridge"),
    });
    const remotePort = remote.port as number;
    const localPort = await freePort();
    const out: string[] = [];
    const err: string[] = [];
    const spawned: string[][] = [];
    const stop = new AbortController();
    const deps: TermDeps = {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome: tmp,
      sshHost: async () => "pc",
      spawnForward: (argv, log) => {
        spawned.push(argv);
        const child = spawnDetachedForward(
          [process.execPath, FAKE_SSH, ...argv.slice(1)],
          log,
        );
        started.push(child.pid);
        return child;
      },
      signal: stop.signal,
    };
    const finished = runTermServeCommand(
      [
        "--on",
        "pc",
        "--remote-port",
        String(remotePort),
        "--token",
        "sector-token",
        "--port",
        String(localPort),
        "--json",
      ],
      deps,
    );
    try {
      const info = JSON.parse(await waitForLine(out)) as {
        sector: string;
        target: string;
        hostname: string;
        localPort: number;
        remotePort: number;
        url: string;
        token: string;
        pid: number;
      };
      expect(info).toMatchObject({
        sector: "pc",
        target: "pc",
        hostname: "127.0.0.1",
        localPort,
        remotePort: remotePort,
        url: `ws://127.0.0.1:${localPort}/`,
        token: "sector-token",
      });
      expect(spawned[0]).toEqual(
        previewSshArgv("pc", localPort, remotePort, "ssh"),
      );
      expect(spawned[0]).toContain(
        `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      );
      expect(info.pid).toBeGreaterThan(0);

      const res = await fetch(`http://127.0.0.1:${localPort}/`);
      expect(await res.text()).toBe("remote-term-bridge");

      stop.abort();
      expect(await finished).toBe(0);
    } finally {
      stop.abort();
      await finished.catch(() => 1);
      remote.stop(true);
    }
  });

  test("--on refuses a named terminal here and requires the remote port and token", async () => {
    const err: string[] = [];
    expect(
      await runTermServeCommand(
        ["--on", "pc", "--remote-port", "1234", "--token", "t", "t1"],
        { out: () => {}, err: (l) => err.push(l) },
      ),
    ).toBe(2);
    expect(err.join("\n")).toContain("choose the terminal there");

    const err2: string[] = [];
    expect(
      await runTermServeCommand(["--on", "pc"], {
        out: () => {},
        err: (l) => err2.push(l),
      }),
    ).toBe(2);
    expect(err2.join("\n")).toContain("--remote-port");
  });
});

test("the command dispatcher routes open, serve and help", async () => {
  const out: string[] = [];
  expect(
    await runTermCommand(["--help"], {
      out: (l) => out.push(l),
      err: () => {},
    }),
  ).toBe(0);
  expect(out.join("\n")).toBe(TERM_USAGE);
  const err: string[] = [];
  expect(
    await runTermCommand(["bogus"], { out: () => {}, err: (l) => err.push(l) }),
  ).toBe(2);
  expect(err.join("\n")).toContain("unknown command bogus");
});
