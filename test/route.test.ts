// Plan task 82: the StarFleet Command service check. A fake server on a local
// port stands in for OmniRoute; nothing here touches a real one. The live test
// starts a private herdr-core and skips where there is no `hc`. The same
// command on macOS and Windows: bun test test/route.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createNet } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import {
  checkHealth,
  detectProgram,
  resolveTarget,
  runRouteCommand,
} from "../src/route.ts";
import { ADMIN_SECRET } from "../src/route-sync.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";
import { NOT_AUTHORIZED_MESSAGE } from "../src/spend.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);

const FAKE = join(import.meta.dir, "fixtures", "fake-starfleet.ts");
let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "fc-route-"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function listen(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.statusCode = req.url === "/api/health" ? 200 : 404;
      res.end('{"status":"ok"}');
    });
    server.listen(0, "127.0.0.1", () =>
      resolve({
        server,
        port: (server.address() as { port: number }).port,
      }),
    );
  });
}

// A fake that also serves the usage record: 200 with an empty history, or `authStatus` without the key.
function listenUsage(
  authStatus: number,
  token: string,
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const u = req.url ?? "/";
      res.setHeader("content-type", "application/json");
      if (u === "/api/health") {
        res.end('{"status":"ok"}');
        return;
      }
      if (u.startsWith("/api/usage/")) {
        if (req.headers.authorization !== `Bearer ${token}`) {
          res.statusCode = authStatus;
          res.end('{"error":"unauthorized"}');
          return;
        }
        res.end('{"history":[]}');
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
    server.listen(0, "127.0.0.1", () =>
      resolve({
        server,
        port: (server.address() as { port: number }).port,
      }),
    );
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createNet();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

async function status(args: string[], home: string) {
  const out: string[] = [];
  const code = await runRouteCommand(["status", "--json", ...args], {
    out: (l) => out.push(l),
    err: () => {},
    home,
  });
  return { code, body: JSON.parse(out[0] as string) };
}

describe("route status", () => {
  test("reports reachable with the server running and unreachable once it stops", async () => {
    const { server, port } = await listen();
    const url = `http://127.0.0.1:${port}`;
    const up = await status(["--url", url], tmp);
    expect(up.code).toBe(0);
    expect(up.body.reachable).toBe(true);
    expect(up.body.http_status).toBe(200);
    expect(up.body.health_url).toBe(`${url}/api/health`);
    await new Promise((r) => server.close(r));
    const down = await status(["--url", url], tmp);
    expect(down.code).toBe(1);
    expect(down.body.reachable).toBe(false);
    expect(down.body.detail.length).toBeGreaterThan(0);
  });

  test("says whether the usage record can be read: refused without the key, readable with it", async () => {
    const token = "route-status-usage-key";
    const { server, port } = await listenUsage(401, token);
    const url = `http://127.0.0.1:${port}`;
    const home = mkdtempSync(join(tmp, "usage-"));
    const stored = new Map<string, string>();
    const backend: SecretBackend = {
      set: async (k, v) => void stored.set(k.name, v),
      get: async (k) => stored.get(k.name) ?? null,
      remove: async (k) => stored.delete(k.name),
    };
    const opts = {
      home,
      secrets: { home, fleetHome: home, backend, env: {} },
    };
    try {
      const out: string[] = [];
      const code = await runRouteCommand(["status", "--url", url, "--json"], {
        out: (l) => out.push(l),
        err: () => {},
        ...opts,
      });
      expect(code).toBe(0);
      const refused = JSON.parse(out[0] as string);
      expect(refused.reachable).toBe(true);
      expect(refused.usage).toEqual({
        readable: false,
        status: 401,
        detail: NOT_AUTHORIZED_MESSAGE,
      });

      const text: string[] = [];
      await runRouteCommand(["status", "--url", url], {
        out: (l) => text.push(l),
        err: () => {},
        ...opts,
      });
      expect(text.join("\n")).toContain(
        `usage: not readable: ${NOT_AUTHORIZED_MESSAGE}`,
      );

      await storeSecret(ADMIN_SECRET, token, opts.secrets);
      const out2: string[] = [];
      await runRouteCommand(["status", "--url", url, "--json"], {
        out: (l) => out2.push(l),
        err: () => {},
        ...opts,
      });
      expect(JSON.parse(out2[0] as string).usage).toMatchObject({
        readable: true,
        status: 200,
      });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  test("an error answer is unreachable and a bad address does not throw", async () => {
    const h = await checkHealth("http://127.0.0.1:1", { timeoutMs: 500 });
    expect(h.reachable).toBe(false);
    const bad = await checkHealth("not an address");
    expect(bad.reachable).toBe(false);
    const notOk = await checkHealth("http://x", {
      fetch: (async () => new Response("no", { status: 503 })) as never,
    });
    expect(notOk).toMatchObject({ reachable: false, http_status: 503 });
  });

  test("the address and Sector come from the settings of the fleet home", () => {
    const home = mkdtempSync(join(tmp, "home-"));
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({
        fleet_name: "f",
        starfleet_command: "http://mac.example:20128",
        starfleet_command_sector: "macos",
      }),
    );
    const t = resolveTarget({ env: { FLEET_HOME: home } });
    expect(t).toEqual({
      url: "http://mac.example:20128",
      source: "settings",
      sector: "macos",
    });
    const flag = resolveTarget({
      env: { FLEET_HOME: home },
      url: "http://x:1",
    });
    expect(flag.source).toBe("flag");
    const none = resolveTarget({
      env: { FLEET_HOME: mkdtempSync(join(tmp, "empty-")) },
    });
    expect(none.source).toBe("default");
  });

  test("the command is reachable through the main command table", async () => {
    const out: string[] = [];
    const code = await main(
      ["route", "status", "--url", "http://127.0.0.1:1", "--json"],
      (l) => out.push(l),
      () => {},
    );
    expect(code).toBe(1);
    expect(JSON.parse(out[0] as string).reachable).toBe(false);
  });
});

describe("route detect", () => {
  test("finds the data folder and prints install steps when absent", async () => {
    const home = mkdtempSync(join(tmp, "dhome-"));
    const none = detectProgram({ env: { PATH: "" }, home });
    expect(none).toEqual({ program: null, data_folder: null });
    mkdirSync(join(home, ".omniroute"));
    expect(detectProgram({ env: { PATH: "" }, home }).data_folder).toBe(
      join(home, ".omniroute"),
    );
    const out: string[] = [];
    const code = await runRouteCommand(
      ["detect", "--url", "http://127.0.0.1:1"],
      {
        out: (l) => out.push(l),
        err: () => {},
        home,
        env: { PATH: "", FLEET_HOME: home },
      },
    );
    // The check reads the real home for the data folder only through `home`
    // above, so this run may find one; it must never print steps when it did.
    expect(out.join("\n").includes("npm install -g omniroute")).toBe(
      code === 1,
    );
  });
});

describe("route start and stop with a scripted core", () => {
  test("start runs one kept terminal with the role label; stop ends it", async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    let live = false;
    const connect = async () =>
      ({
        request: async (method: string, params: object) => {
          calls.push({ method, params: params as Record<string, unknown> });
          if (method === "hello") return { generation: 1 };
          if (method === "terminal.list")
            return {
              terminals: live
                ? [
                    {
                      address: "t1",
                      labels: { "fleet.role": "starfleet-command" },
                    },
                  ]
                : [],
            };
          if (method === "terminal.run") {
            live = true;
            return { address: "t1" };
          }
          if (method === "terminal.kill")
            return { address: "t1", state: "finished" };
          if (method === "terminal.rm") return { address: "t1" };
          throw new Error(`unexpected ${method}`);
        },
        close() {},
      }) as never;
    const out: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: () => {},
      connect,
      home: tmp,
      startWaitMs: 0,
    };
    expect(
      await runRouteCommand(["start", "--program", "omni-x", "--", "serve"], o),
    ).toBe(0);
    const run = calls.find((c) => c.method === "terminal.run");
    expect(run?.params).toMatchObject({
      argv: ["omni-x", "serve"],
      keep: true,
      outlive_parent: true,
      labels: { "fleet.role": "starfleet-command" },
      // A loopback route binds to the loopback address, whatever HOSTNAME the core has.
      env: { HOSTNAME: "127.0.0.1" },
    });
    expect(await runRouteCommand(["start", "--program", "omni-x"], o)).toBe(1);
    expect(await runRouteCommand(["stop"], o)).toBe(0);
    expect(calls.some((c) => c.method === "terminal.rm")).toBe(true);
  });

  test("start with no program anywhere prints the install steps", async () => {
    const err: string[] = [];
    const code = await runRouteCommand(["start"], {
      out: () => {},
      err: (l) => err.push(l),
      home: tmp,
      env: { PATH: "" },
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("npm install -g omniroute");
  });
});

describe.skipIf(findHc() === undefined)("route in a private core", () => {
  let core: PrivateCore;
  beforeAll(() => {
    // Fedora and Rocky export HOSTNAME=<machine name> from /etc/profile, so the
    // core and every terminal it starts carry it (Linux parity gap G4). A name
    // that is not the loopback address must not move the server off loopback.
    core = startPrivateCore(findHc() as string, {
      HOSTNAME: "fc-not-loopback.invalid",
    });
  });
  afterAll(() => core?.stop());

  test("a kept terminal runs the server: reachable, then unreachable once stopped", async () => {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const o = (out: string[]) => ({
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(l),
      connect: () => core.connect(60_000),
      home: tmp,
      startWaitMs: 20_000,
    });
    const out: string[] = [];
    const started = await runRouteCommand(
      [
        "start",
        "--url",
        url,
        "--program",
        process.execPath,
        "--",
        FAKE,
        String(port),
      ],
      o(out),
    );
    expect(started).toBe(0);
    expect((await status(["--url", url], tmp)).body.reachable).toBe(true);
    expect(await runRouteCommand(["stop"], o(out))).toBe(0);
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) {
      gone = !(await status(["--url", url], tmp)).body.reachable;
      if (!gone) await new Promise((r) => setTimeout(r, 250));
    }
    expect(gone).toBe(true);
  });
});
