// Task P8.SS1.SH1.T80: StarFleet Command over https with a CA of the fleet's own.
// A CA and a server certificate for 127.0.0.1 are made at run time with openssl
// (no key is stored in the repo); a Bun https server stands in for OmniRoute.
// Skips where openssl is not on PATH. The same command on macOS and Windows:
// bun test test/starfleet-tls.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import { checkHealth, runRouteCommand } from "../src/route.ts";
import {
  CA_BUNDLE_FILE,
  caLaunchEnv,
  certificateProblem,
  fetchWithCa,
  readCa,
} from "../src/starfleet-tls.ts";

const openssl = Bun.which("openssl");
let tmp = "";
let caFile = "";
let server: ReturnType<typeof Bun.serve> | null = null;
let base = "";

function ssl(args: string[]): void {
  const r = spawnSync(openssl as string, args, { cwd: tmp, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`openssl ${args[0]}: ${r.stderr}`);
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "fc-tls-"));
  if (openssl === null) return;
  writeFileSync(
    join(tmp, "leaf.ext"),
    "basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n",
  );
  ssl(["genrsa", "-out", "ca.key", "2048"]);
  ssl([
    "req",
    "-x509",
    "-new",
    "-key",
    "ca.key",
    "-sha256",
    "-days",
    "2",
    "-subj",
    "/CN=fleet test CA",
    "-out",
    "ca.pem",
  ]);
  ssl(["genrsa", "-out", "leaf.key", "2048"]);
  ssl([
    "req",
    "-new",
    "-key",
    "leaf.key",
    "-subj",
    "/CN=127.0.0.1",
    "-out",
    "leaf.csr",
  ]);
  ssl([
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-days",
    "2",
    "-sha256",
    "-extfile",
    "leaf.ext",
    "-out",
    "leaf.pem",
  ]);
  caFile = join(tmp, "ca.pem");
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: {
      cert: readFileSync(join(tmp, "leaf.pem"), "utf8"),
      key: readFileSync(join(tmp, "leaf.key"), "utf8"),
    },
    fetch: (req) =>
      new URL(req.url).pathname === "/api/health"
        ? Response.json({ status: "ok" })
        : new Response("no", { status: 404 }),
  });
  base = `https://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server?.stop(true);
  rmSync(tmp, { recursive: true, force: true });
});

function settings(home: string, extra: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: "mine",
      starfleet_command: null,
      memory_alpha_sector: "windows",
      ...extra,
    }),
  );
}

describe.skipIf(openssl === null)("https with the fleet's own CA", () => {
  test("without the CA the certificate check fails and says how to name the CA", async () => {
    const h = await checkHealth(base, { fetch: globalThis.fetch });
    expect(h.reachable).toBe(false);
    expect(h.detail).toContain("certificate is not trusted");
    expect(h.detail).toContain("--ca");
  });

  test("with the CA the health endpoint answers; checks stay on", async () => {
    const f = fetchWithCa(globalThis.fetch, readCa(caFile));
    expect((await checkHealth(base, { fetch: f })).reachable).toBe(true);
    // A certificate that is not for the address still fails: nothing is turned off.
    const wrongName = base.replace("127.0.0.1", "localhost.invalid");
    expect((await checkHealth(wrongName, { fetch: f })).reachable).toBe(false);
  });

  test("the system's own CAs are still trusted next to the fleet's", async () => {
    let seen: unknown;
    const spy = (async (_u: unknown, init?: { tls?: { ca?: string[] } }) => {
      seen = init?.tls?.ca;
      return new Response("ok");
    }) as unknown as typeof fetch;
    await fetchWithCa(spy, "PEM")("https://example.com/");
    expect(Array.isArray(seen)).toBe(true);
    expect((seen as string[]).length).toBe(rootCertificates.length + 1);
    // An http request and a caller's own CA are passed through as given.
    seen = "untouched";
    await fetchWithCa(spy, "PEM")("http://127.0.0.1:1/");
    expect(seen).toBeUndefined();
    await fetchWithCa(spy, "PEM")("https://example.com/", {
      tls: { ca: ["MINE"] },
    } as RequestInit);
    expect(seen).toEqual(["MINE"]);
  });

  test("route use own --ca keeps the CA, route detect reaches the https service", async () => {
    const home = join(tmp, "home-own");
    settings(home, {});
    const out: string[] = [];
    const err: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      home,
      env: { FLEET_HOME: home, PATH: "" },
    };
    expect(
      await runRouteCommand(
        ["use", "own", "--url", base, "--ca", caFile, "--json"],
        o,
      ),
    ).toBe(0);
    const body = JSON.parse(out[0] as string);
    expect(body.ca).toBe(caFile);
    expect(existsSync(body.ca_bundle)).toBe(true);
    const s = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
    expect(s.starfleet_command).toBe(base);
    expect(s.starfleet_command_ca).toBe(caFile);
    out.length = 0;
    // The command trusts the fleet's CA for its own requests.
    expect(await runRouteCommand(["detect", "--json"], o)).toBe(0);
    expect(JSON.parse(out[0] as string).running).toBe(true);
    // --no-ca removes the setting.
    expect(
      await runRouteCommand(["use", "own", "--url", base, "--no-ca"], o),
    ).toBe(0);
    expect(
      JSON.parse(readFileSync(join(home, "settings.json"), "utf8"))
        .starfleet_command_ca,
    ).toBeUndefined();
  });

  test("route use refuses a CA file that is missing or holds no certificate", async () => {
    const home = join(tmp, "home-bad");
    settings(home, {});
    const err: string[] = [];
    const o = {
      out: () => {},
      err: (l: string) => err.push(l),
      home,
      env: { FLEET_HOME: home },
    };
    expect(
      await runRouteCommand(["use", "own", "--ca", join(tmp, "nope.pem")], o),
    ).toBe(1);
    expect(err.join("\n")).toContain("does not exist");
    writeFileSync(join(tmp, "empty.pem"), "not a cert");
    expect(
      await runRouteCommand(["use", "own", "--ca", join(tmp, "empty.pem")], o),
    ).toBe(1);
    expect(err.join("\n")).toContain("no PEM certificate");
  });

  test("a launched harness gets NODE_EXTRA_CA_CERTS and a full SSL_CERT_FILE bundle", () => {
    const home = join(tmp, "home-env");
    settings(home, { starfleet_command_ca: caFile });
    const env = caLaunchEnv({ env: { FLEET_HOME: home } });
    expect(env.NODE_EXTRA_CA_CERTS).toBe(caFile);
    expect(env.SSL_CERT_FILE).toBe(join(home, CA_BUNDLE_FILE));
    const bundle = readFileSync(env.SSL_CERT_FILE as string, "utf8");
    expect(bundle).toContain(readCa(caFile).trim());
    expect(bundle.split("-----BEGIN CERTIFICATE-----").length - 1).toBe(
      rootCertificates.length + 1,
    );
    // No setting, no environment.
    const none = join(tmp, "home-none");
    settings(none, {});
    expect(caLaunchEnv({ env: { FLEET_HOME: none } })).toEqual({});
  });
});

test("certificateProblem tells a certificate failure from another", () => {
  expect(certificateProblem({ code: "SELF_SIGNED_CERT_IN_CHAIN" })).toBe(
    "SELF_SIGNED_CERT_IN_CHAIN",
  );
  expect(certificateProblem(new Error("connection refused"))).toBeNull();
});
