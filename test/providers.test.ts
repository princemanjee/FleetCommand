// Plan task 121: oMLX as an inference provider behind StarFleet Command. A fake
// OpenAI-compatible server and a fake gateway stand in for the real ones, and a
// fake value store holds the key; nothing here touches the real ones. The same
// command on macOS and Windows: bun test test/providers.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProvider,
  probeProvider,
  readProviders,
  recordProviderHealth,
} from "../src/providers.ts";
import { runRouteCommand } from "../src/route.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";

const KEY = "sk-omlx-test-value-0123456789";
let tmp: string;
let server: Server;
let port: number;
const store = new Map<string, string>();
const backend: SecretBackend = {
  set: async (k, v) => void store.set(k.name, v),
  get: async (k) => store.get(k.name) ?? null,
  remove: async (k) => store.delete(k.name),
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "fc-prov-"));
  server = createServer((req, res) => {
    const authed = req.headers.authorization === `Bearer ${KEY}`;
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/health") return void res.end("{}");
    if (req.url === "/v1/chat/completions") {
      res.end(
        JSON.stringify({
          model: "omlx/qwen-test",
          choices: [{ message: { content: "ready" } }],
        }),
      );
      return;
    }
    if (!authed) {
      res.statusCode = 401;
      return void res.end("{}");
    }
    if (req.url === "/v1/models")
      return void res.end(JSON.stringify({ data: [{ id: "qwen-test" }] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  await storeSecret("omlx-key", KEY, { home: tmp, fleetHome: tmp, backend });
  addProvider(
    { name: "omlx", server: `http://127.0.0.1:${port}/v1`, key: "omlx-key" },
    { fleetHome: tmp },
  );
});
afterAll(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

function walk(dir: string, hits: string[]): void {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, hits);
    else if (readFileSync(p, "utf8").includes(KEY)) hits.push(p);
  }
}

describe("oMLX provider", () => {
  test("lists its models and reads reachable", async () => {
    const st = await probeProvider(readProviders({ fleetHome: tmp })[0]!, {
      secrets: { fleetHome: tmp, backend },
    });
    expect(st.reachable).toBe(true);
    expect(st.models).toEqual(["qwen-test"]);
  });

  test("route status --json lists the provider; a wrong key reads unreachable", async () => {
    const out: string[] = [];
    await runRouteCommand(
      ["status", "--json", "--url", `http://127.0.0.1:${port}`],
      {
        out: (l) => out.push(l),
        err: () => {},
        home: tmp,
        env: { FLEET_HOME: tmp },
        probe: { secrets: { fleetHome: tmp, backend } },
      },
    );
    const body = JSON.parse(out[0] as string);
    expect(body.providers[0]).toMatchObject({
      name: "omlx",
      reachable: true,
      models: ["qwen-test"],
      via: "direct",
    });
    store.set("omlx-key", "wrong");
    const bad = await probeProvider(readProviders({ fleetHome: tmp })[0]!, {
      secrets: { fleetHome: tmp, backend },
    });
    store.set("omlx-key", KEY);
    expect(bad.reachable).toBe(false);
    expect(bad.detail).toContain("refused");
  });

  test("from another machine it goes through a tunnel to the Mac's name", async () => {
    const opened: string[] = [];
    const p = {
      ...readProviders({ fleetHome: tmp })[0]!,
      on: "macos",
      host: "mac-studio",
    };
    const st = await probeProvider(p, {
      secrets: { fleetHome: tmp, backend },
      localSector: "windows",
      openTunnel: async (host) => {
        opened.push(host);
        return { baseUrl: `127.0.0.1:${port}`, close: () => {} };
      },
    });
    expect(opened).toEqual(["mac-studio"]);
    expect(st.via).toBe("tunnel");
    expect(st.reachable).toBe(true);
  });

  test("a stopped server is unreachable and the change is recorded once", async () => {
    const dead = {
      ...readProviders({ fleetHome: tmp })[0]!,
      server: "http://127.0.0.1:1/v1",
    };
    const st = await probeProvider(dead, {
      secrets: { fleetHome: tmp, backend },
      timeoutMs: 1000,
    });
    expect(st.reachable).toBe(false);
    expect(recordProviderHealth(tmp, [st])).toHaveLength(1);
    expect(recordProviderHealth(tmp, [st])).toHaveLength(0);
  });

  test("a test completion goes through StarFleet Command and the key is nowhere on disk", async () => {
    const out: string[] = [];
    const code = await runRouteCommand(
      [
        "complete",
        "--json",
        "--url",
        `http://127.0.0.1:${port}`,
        "--model",
        "qwen-test",
      ],
      {
        out: (l) => out.push(l),
        err: () => {},
        home: tmp,
        env: { FLEET_HOME: tmp },
      },
    );
    expect(code).toBe(0);
    expect(JSON.parse(out[0] as string)).toMatchObject({
      ok: true,
      answer: "ready",
    });
    const hits: string[] = [];
    walk(tmp, hits);
    expect(hits).toEqual([]);
  });
});
