// Ticket P9.SS1.SH2.T16: a provider's key is optional (oMLX needs none), the suggester reaches
// a provider on another machine through the stored ssh destination, and setup adds an omlx provider
// when oMLX answers. A fake OpenAI-compatible server stands in for oMLX.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suggestOptions } from "../src/decision-options.ts";
import {
  addProvider,
  probeProvider,
  readProviders,
  runProviderCommand,
  setupLocalProvider,
} from "../src/providers.ts";

const REPLY = JSON.stringify([
  { text: "Do A", recommended: true, reason: "cheapest" },
  { text: "Do B", recommended: false, reason: "slower" },
]);
let tmp: string;
let server: Server;
let port: number;
const seen: (string | undefined)[] = [];

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "fc-keyless-"));
  server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models")
      return void res.end(JSON.stringify({ data: [{ id: "free-model" }] }));
    if (req.url === "/v1/chat/completions")
      return void res.end(
        JSON.stringify({ choices: [{ message: { content: REPLY } }] }),
      );
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
afterAll(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

const fakeFetch = (f: () => Promise<Response>) => f as unknown as typeof fetch;
const url = () => `http://127.0.0.1:${port}/v1`;

describe("a provider with no key", () => {
  test("route provider add needs no --key, and ls shows it", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runProviderCommand(
      "provider",
      ["add", "omlx", "--server", url()],
      {
        home: join(tmp, "a"),
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
      } as never,
      () => "",
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const p = readProviders({ home: join(tmp, "a") });
    expect(p).toHaveLength(1);
    expect(p[0]?.key).toBeUndefined();
  });

  test("probe and suggester send no Authorization header", async () => {
    const o = { fleetHome: join(tmp, "b") };
    addProvider({ name: "omlx", server: url() }, o);
    seen.length = 0;
    const st = await probeProvider(readProviders(o)[0] as never, {});
    expect(st.reachable).toBe(true);
    const got = await suggestOptions("pick one", o);
    expect(got?.length).toBe(2);
    expect(got?.filter((x) => x.recommended)).toHaveLength(1);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((h) => h === undefined)).toBe(true);
  });

  test("a provider on another machine is reached through the stored ssh destination", async () => {
    const o = { fleetHome: join(tmp, "c") };
    addProvider(
      {
        name: "omlx",
        server: `http://localhost:${port}/v1`,
        on: "macos",
        host: "mac@mac.local",
      },
      o,
    );
    let tunnelled = "";
    const got = await suggestOptions("pick one", {
      ...o,
      localSector: "windows",
      openTunnel: async (host) => {
        tunnelled = host;
        return { baseUrl: `127.0.0.1:${port}`, close() {} };
      },
    });
    expect(tunnelled).toBe("mac@mac.local");
    expect(got?.length).toBe(2);
  });
});

describe("setupLocalProvider", () => {
  test("on the machine that runs oMLX, adds omlx at localhost", async () => {
    const o = { fleetHome: join(tmp, "d") };
    const r = await setupLocalProvider(o, {
      localSector: "macos",
      fetch: fakeFetch(
        async () => new Response(JSON.stringify({ data: [{ id: "m" }] })),
      ),
    });
    expect(r.added).toBe(true);
    expect(readProviders(o)[0]).toMatchObject({
      name: "omlx",
      server: "http://localhost:8000/v1",
    });
    expect(readProviders(o)[0]?.on).toBeUndefined();
  });

  test("does not add when oMLX does not answer, or one exists", async () => {
    const o = { fleetHome: join(tmp, "e") };
    const none = await setupLocalProvider(o, {
      localSector: "macos",
      fetch: fakeFetch(async () => {
        throw new Error("down");
      }),
    });
    expect(none.added).toBe(false);
    expect(readProviders(o)).toEqual([]);
    addProvider({ name: "omlx", server: url() }, o);
    const again = await setupLocalProvider(o, { localSector: "macos" });
    expect(again.added).toBe(false);
    expect(readProviders(o)).toHaveLength(1);
  });

  test("on the PC, finds the Mac through the fleet's machines and stores its destination, not an address", async () => {
    const o = { fleetHome: join(tmp, "f") };
    const r = await setupLocalProvider(o, {
      localSector: "windows",
      machines: async () => [{ name: "mac-studio", target: "mac@Mac.local" }],
      openTunnel: async () => ({ baseUrl: `127.0.0.1:${port}`, close() {} }),
    });
    expect(r.added).toBe(true);
    expect(readProviders(o)[0]).toMatchObject({
      name: "omlx",
      server: "http://localhost:8000/v1",
      on: "macos",
      host: "mac@Mac.local",
    });
  });
});
