// Plan task 116: Memory Alpha from another Sector. A fake hub on a local port speaks MemPalace's
// `/mcp` JSON-RPC with a bearer token; an in-process forwarder stands in for the ssh connection;
// nothing here touches the real archive, hub or ssh. The same command in PowerShell and zsh:
// bun test test/memory-remote.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { connect, createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { designate, localSector } from "../src/memory-alpha.ts";
import { runMemoryCommand } from "../src/memory-cli.ts";
import {
  DEFAULT_ROUTE_MODE,
  fileEntry,
  flushQueue,
  HubRefused,
  type OpenTunnel,
  queuePath,
  readQueue,
  readRoute,
  searchMemory,
  setRoute,
  sshTunnelArgv,
  subspaceSitrep,
} from "../src/memory-remote.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-mr-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const here = localSector();
const other = here === "windows" ? "macos" : "windows";
const TOKEN = "test-token-not-a-secret";

function newHome(): { fleetHome: string; home: string } {
  const root = mkdtempSync(join(base, "h-"));
  const fleetHome = join(root, "fleet-home");
  mkdirSync(fleetHome, { recursive: true });
  // The hub lives on the other Sector, so this fleet reaches it by the route.
  designate(other, { fleetHome, home: root });
  return { fleetHome, home: root };
}

interface FakeHub {
  port: number;
  drawers: { wing: string; room: string; content: string }[];
  stop(): Promise<void>;
  start(): Promise<void>;
}

/** A hub with MemPalace's `/healthz` and `/mcp` shape: bearer token, JSON-RPC tools/call. */
function fakeHub(tls?: { key: string; cert: string }): Promise<FakeHub> {
  const drawers: FakeHub["drawers"] = [];
  const handler = (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => {
    if (req.url === "/healthz") {
      res.end("ok\n");
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end("{}");
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const { name, arguments: a } = msg.params;
      const reply = (r: unknown) =>
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: JSON.stringify(r) }] },
          }),
        );
      if (name === "mempalace_status")
        reply({ total_drawers: drawers.length, palace_path: "sample" });
      else if (name === "mempalace_add_drawer") {
        if (String(a.content).includes("BAD")) {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32602, message: "invalid content" },
            }),
          );
          return;
        }
        drawers.push({ wing: a.wing, room: a.room, content: a.content });
        reply({ success: true });
      } else if (name === "mempalace_search")
        reply({
          results: drawers
            .filter((d) =>
              d.content.toLowerCase().includes(String(a.query).toLowerCase()),
            )
            .map((d) => ({ wing: d.wing, room: d.room, text: d.content })),
        });
      else
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: "Unknown tool" },
          }),
        );
    });
  };
  let server: Server;
  let port = 0;
  const make = () =>
    tls
      ? createHttps({ key: tls.key, cert: tls.cert }, handler)
      : createHttp(handler);
  const hub: FakeHub = {
    drawers,
    get port() {
      return port;
    },
    stop: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections?.();
      }),
    start: () =>
      new Promise((r) => {
        server = make();
        server.listen(port, "127.0.0.1", () => {
          port = (server.address() as { port: number }).port;
          r();
        });
      }),
  };
  return hub.start().then(() => hub);
}

/** A forwarder from a free local port to the hub's port, as `ssh -L` is. */
function forwarder(
  hubPort: () => number,
  log: { sector: string; remote: { host: string; port: number } }[],
): OpenTunnel {
  return async (sector, remote) => {
    log.push({ sector, remote });
    const server = createTcp((c) => {
      const up = connect({ host: "127.0.0.1", port: hubPort() });
      up.on("error", () => c.destroy());
      c.on("error", () => up.destroy());
      c.pipe(up);
      up.pipe(c);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    return {
      base: `http://127.0.0.1:${port}`,
      close: () => {
        server.close();
      },
    };
  };
}

describe.skipIf(here === null)("Memory Alpha from another Sector", () => {
  test("the default route is the loopback hub behind the ssh connection", () => {
    const { fleetHome, home } = newHome();
    expect(DEFAULT_ROUTE_MODE).toBe("tunnel");
    const r = readRoute({ fleetHome, home });
    expect(r).toMatchObject({
      mode: "tunnel",
      address: "http://127.0.0.1:8765",
      default: true,
    });
    expect(() =>
      setRoute({ mode: "tls", address: "http://x:1" }, { fleetHome, home }),
    ).toThrow("https");
    expect(() =>
      setRoute({ mode: "tunnel", address: "https://x:1" }, { fleetHome, home }),
    ).toThrow("loopback");
    expect(
      sshTunnelArgv("macos", 5555, { host: "127.0.0.1", port: 8765 }),
    ).toEqual([
      "ssh",
      "-N",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "BatchMode=yes",
      "-o",
      "ServerAliveInterval=15",
      "-L",
      "127.0.0.1:5555:127.0.0.1:8765",
      "--",
      "macos",
    ]);
  });

  test("through the tunnel: a Sitrep is returned and a filed entry is found by search", async () => {
    const { fleetHome, home } = newHome();
    const hub = await fakeHub();
    const log: Parameters<typeof forwarder>[1] = [];
    const o = {
      fleetHome,
      home,
      token: TOKEN,
      openTunnel: forwarder(() => hub.port, log),
    };
    try {
      setRoute({ mode: "tunnel", address: `http://127.0.0.1:${hub.port}` }, o);
      expect(readRoute(o).default).toBe(false);
      const sitrep = (await subspaceSitrep(o)) as { total_drawers: number };
      expect(sitrep.total_drawers).toBe(0);
      const r = await fileEntry(
        {
          wing: "fleetcommand",
          room: "decisions",
          content: "The tunnel route works",
        },
        o,
      );
      expect(r.filed).toBe(true);
      const found = (await searchMemory("tunnel route", o)) as {
        results: { text: string }[];
      };
      expect(found.results.map((x) => x.text)).toEqual([
        "The tunnel route works",
      ]);
      // The forward went to the designated Sector's loopback hub.
      expect(log[0]).toEqual({
        sector: other,
        remote: { host: "127.0.0.1", port: hub.port },
      });
      // A wrong token is refused, not queued as "away".
      await expect(
        subspaceSitrep({ ...o, token: "wrong" }),
      ).rejects.toBeInstanceOf(HubRefused);
      // No stored token: the command says how to store it.
      await expect(
        subspaceSitrep({
          ...o,
          token: undefined,
          backend: {
            get: async () => null,
            set: async () => {},
            remove: async () => false,
          },
        }),
      ).rejects.toThrow("fleetctl secret set");
    } finally {
      await hub.stop();
    }
  });

  test("while the hub is stopped an entry is queued in the ledger folder, then sent in order", async () => {
    const { fleetHome, home } = newHome();
    const hub = await fakeHub();
    const o = {
      fleetHome,
      home,
      token: TOKEN,
      openTunnel: forwarder(() => hub.port, []),
    };
    setRoute({ mode: "tunnel", address: `http://127.0.0.1:${hub.port}` }, o);
    await hub.stop();
    const a = await fileEntry(
      { wing: "w", room: "r", content: "first while away" },
      o,
    );
    const b = await fileEntry(
      { wing: "w", room: "r", content: "second while away" },
      o,
    );
    expect(a.filed).toBe(false);
    expect(b).toMatchObject({ filed: false, waiting: 2 });
    expect(queuePath(o).startsWith(join(fleetHome, "ledger"))).toBe(true);
    expect(existsSync(queuePath(o))).toBe(true);
    expect(readQueue(o).map((e) => e.args.content)).toEqual([
      "first while away",
      "second while away",
    ]);
    await hub.start();
    try {
      const r = await flushQueue(o);
      expect(r.sent).toEqual([a.id, b.id]);
      expect(r.waiting).toBe(0);
      expect(hub.drawers.map((d) => d.content)).toEqual([
        "first while away",
        "second while away",
      ]);
      expect(readQueue(o)).toEqual([]);
      const found = (await searchMemory("while away", o)) as {
        results: unknown[];
      };
      expect(found.results.length).toBe(2);
    } finally {
      await hub.stop();
    }
  });

  test("an entry the hub rejects is set aside and does not block the ones behind it", async () => {
    const { fleetHome, home } = newHome();
    const hub = await fakeHub();
    const o = {
      fleetHome,
      home,
      token: TOKEN,
      openTunnel: forwarder(() => hub.port, []),
    };
    setRoute({ mode: "tunnel", address: `http://127.0.0.1:${hub.port}` }, o);
    try {
      await hub.stop();
      await fileEntry({ wing: "w", room: "r", content: "BAD one" }, o);
      await fileEntry({ wing: "w", room: "r", content: "good one" }, o);
      await hub.start();
      const r = await flushQueue(o);
      expect(r.rejected.length).toBe(1);
      expect(r.sent.length).toBe(1);
      expect(hub.drawers.map((d) => d.content)).toEqual(["good one"]);
      expect(
        readFileSync(
          join(fleetHome, "ledger", "memory-queue-rejected.jsonl"),
          "utf8",
        ),
      ).toContain("BAD one");
    } finally {
      await hub.stop();
    }
  });

  test("the command line: route, sitrep, file, queue, search", async () => {
    const { fleetHome, home } = newHome();
    const hub = await fakeHub();
    const out: string[] = [];
    const err: string[] = [];
    const remote = {
      token: TOKEN,
      openTunnel: forwarder(() => hub.port, []),
    };
    const run = (...args: string[]) =>
      runMemoryCommand(args, {
        fleetHome,
        home,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        remote,
      });
    try {
      expect(
        await run(
          "route",
          "set",
          "tunnel",
          "--address",
          `http://127.0.0.1:${hub.port}`,
        ),
      ).toBe(0);
      expect(await run("sitrep", "--json")).toBe(0);
      expect(JSON.parse(out.pop() as string).total_drawers).toBe(0);
      expect(
        await run(
          "file",
          "--wing",
          "w",
          "--room",
          "r",
          "from the command line",
        ),
      ).toBe(0);
      expect(out.pop()).toMatch(/^filed /);
      await hub.stop();
      expect(
        await run("file", "--wing", "w", "--room", "r", "queued line"),
      ).toBe(0);
      expect(out.pop()).toMatch(/^queued .*1 waiting/);
      expect(await run("queue", "--json")).toBe(0);
      expect(JSON.parse(out.pop() as string).waiting).toBe(1);
      await hub.start();
      expect(await run("flush", "--json")).toBe(0);
      expect(JSON.parse(out.pop() as string).sent.length).toBe(1);
      expect(await run("search", "queued", "--json")).toBe(0);
      expect(JSON.parse(out.pop() as string).results.length).toBe(1);
      expect(err).toEqual([]);
    } finally {
      await hub.stop();
    }
  });

  const hasOpenssl =
    spawnSync("openssl", ["version"], { encoding: "utf8" }).status === 0;
  test.skipIf(!hasOpenssl)(
    "on a network address with TLS: the same Sitrep, filing and search, and an untrusted certificate is refused",
    async () => {
      const { fleetHome, home } = newHome();
      const key = join(base, "tls-key.pem");
      const cert = join(base, "tls-cert.pem");
      const made = spawnSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          key,
          "-out",
          cert,
          "-days",
          "1",
          "-subj",
          "/CN=127.0.0.1",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
        ],
        { encoding: "utf8" },
      );
      if (made.status !== 0 || !existsSync(cert)) return; // this openssl cannot make one: skip quietly
      const hub = await fakeHub({
        key: readFileSync(key, "utf8"),
        cert: readFileSync(cert, "utf8"),
      });
      const o = { fleetHome, home, token: TOKEN };
      try {
        setRoute(
          {
            mode: "tls",
            address: `https://127.0.0.1:${hub.port}`,
            ca_file: cert,
          },
          o,
        );
        expect(readRoute(o).mode).toBe("tls");
        expect(
          ((await subspaceSitrep(o)) as { total_drawers: number })
            .total_drawers,
        ).toBe(0);
        expect(
          (await fileEntry({ wing: "w", room: "r", content: "over tls" }, o))
            .filed,
        ).toBe(true);
        const found = (await searchMemory("over tls", o)) as {
          results: unknown[];
        };
        expect(found.results.length).toBe(1);
        setRoute({ mode: "tls", address: `https://127.0.0.1:${hub.port}` }, o);
        await expect(subspaceSitrep(o)).rejects.toBeInstanceOf(HubRefused);
      } finally {
        await hub.stop();
      }
    },
  );

  test("writing the queue file by hand is safe: a half-written last line is not an entry", async () => {
    const { fleetHome, home } = newHome();
    mkdirSync(join(fleetHome, "ledger"), { recursive: true });
    writeFileSync(
      queuePath({ fleetHome, home }),
      '{"v":1,"id":"x","ts":"t","tool":"mempalace_add_drawer","args":{"wing":"w","room":"r","content":"c"}}\n{"v":1,"id":"y"',
    );
    expect(readQueue({ fleetHome, home }).map((e) => e.id)).toEqual(["x"]);
  });
});
