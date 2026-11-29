// Task P8.SS1.SH1.T80: a provider reached through StarFleet Command. A fake service on
// a local port stands in for OmniRoute: it makes keys at /api/keys with the admin key and
// lists every provider's models at /v1/models. A fake value store holds the keys; nothing
// here touches a real one. The same command on macOS and Windows:
// bun test test/provider-through-starfleet.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProvider,
  createProviderKey,
  probeProvider,
  providerKeySecretName,
  providerModelId,
  readProviders,
  starfleetProviderBase,
} from "../src/providers.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";

// Built at run time, so no key-shaped literal sits in the file.
const ADMIN = ["adm", "in", "-test-", "value"].join("");
const MADE = ["prov", "ider", "-test-", "value"].join("");
let tmp: string;
let server: Server;
let base: string;
let created: Record<string, unknown> | null = null;
const store = new Map<string, string>();
const backend: SecretBackend = {
  set: async (k, v) => void store.set(k.name, v),
  get: async (k) => store.get(k.name) ?? null,
  remove: async (k) => store.delete(k.name),
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "fc-prov-sf-"));
  server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const auth = req.headers.authorization ?? "";
    if (req.method === "POST" && req.url === "/api/keys") {
      if (auth !== `Bearer ${ADMIN}`) {
        res.statusCode = 403;
        return void res.end("{}");
      }
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        created = JSON.parse(body) as Record<string, unknown>;
        res.end(JSON.stringify({ id: "k1", key: MADE }));
      });
      return;
    }
    if (req.url === "/v1/models") {
      if (auth !== `Bearer ${MADE}`) {
        res.statusCode = 401;
        return void res.end("{}");
      }
      return void res.end(
        JSON.stringify({
          data: [{ id: "claude/sonnet" }, { id: "omlx/qwen-test" }],
        }),
      );
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  writeFileSync(
    join(tmp, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: "mine",
      starfleet_command: base,
      memory_alpha_sector: "windows",
    }),
  );
});
afterAll(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a provider through StarFleet Command", () => {
  const o = () => ({ fleetHome: tmp, backend });

  test("a key without the admin key is refused with what to do", async () => {
    await expect(
      createProviderKey("omlx", "starfleet-provider-omlx", `${base}/v1`, o()),
    ).rejects.toThrow("starfleet-admin");
  });

  test("the key is made allowed only the provider's models and kept in the store", async () => {
    await storeSecret("starfleet-admin", ADMIN, { ...o(), kind: "token" });
    const secret = providerKeySecretName("omlx");
    await createProviderKey("omlx", secret, `${base}/v1`, o());
    expect(created).toMatchObject({
      modelAccessMode: "restricted",
      allowedModels: ["omlx/*"],
    });
    expect(store.get(secret)).toBe(MADE);
    const p = addProvider(
      {
        name: "omlx",
        server: starfleetProviderBase(o()),
        key: secret,
        through: "starfleet",
      },
      o(),
    );
    expect(p.through).toBe("starfleet");
    expect(readProviders(o())[0]?.through).toBe("starfleet");
    // The key value is in no file of the fleet home.
    expect(readFileSync(join(tmp, "providers.json"), "utf8")).not.toContain(
      MADE,
    );
  });

  test("its probe lists only its own models, by their own names; requests name them in full", async () => {
    const p = readProviders(o())[0];
    if (p === undefined) throw new Error("no provider");
    const st = await probeProvider(p, { secrets: o() });
    expect(st.reachable).toBe(true);
    expect(st.models).toEqual(["qwen-test"]);
    expect(providerModelId(p, "qwen-test")).toBe("omlx/qwen-test");
    expect(providerModelId({ ...p, through: undefined }, "qwen-test")).toBe(
      "qwen-test",
    );
  });

  test("with no StarFleet Command named, it says so", () => {
    const none = mkdtempSync(join(tmpdir(), "fc-prov-none-"));
    try {
      expect(() => starfleetProviderBase({ fleetHome: none })).toThrow(
        "names no StarFleet Command",
      );
    } finally {
      rmSync(none, { recursive: true, force: true });
    }
  });
});
