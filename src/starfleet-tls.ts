// StarFleet Command over https with a CA of the fleet's own (task P8.SS1.SH1.T80).
// OmniRoute on the Mac serves https only, with a certificate signed by a local CA
// (mkcert) that no system trusts by itself. The fleet setting `starfleet_command_ca`
// names that CA's PEM file. fleetctl trusts it, together with the system's own CAs,
// for every request it makes (`installFleetCa`), and hands it to every harness it
// launches: NODE_EXTRA_CA_CERTS (added to Node's own CAs) and SSL_CERT_FILE, which
// points at a bundle of the system's CAs plus this one, so a harness that reads
// SSL_CERT_FILE still trusts every other site. Certificate checks are never turned
// off. Standard library only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { rootCertificates } from "node:tls";
import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";

/** The file in the fleet home that holds the system's CAs and the fleet's own. */
export const CA_BUNDLE_FILE = "starfleet-ca-bundle.pem";

/** The CA file the fleet's settings name, or null. */
export function fleetCaPath(o: FleetHomeOptions = {}): string | null {
  const s = readFleetSettings(getFleetHome(o));
  const p = s?.starfleet_command_ca;
  return p === undefined || p.trim() === "" ? null : p;
}

/** The PEM text of a CA file; throws a plain message when it is missing or not a certificate. */
export function readCa(path: string): string {
  if (!existsSync(path)) throw new Error(`the CA file ${path} does not exist`);
  const pem = readFileSync(path, "utf8");
  if (!pem.includes("-----BEGIN CERTIFICATE-----"))
    throw new Error(`the CA file ${path} holds no PEM certificate`);
  return pem;
}

/** A fetch that trusts the system's CAs and `pem` for https; a caller's own `tls.ca` wins. */
export function fetchWithCa(base: typeof fetch, pem: string): typeof fetch {
  const ca = [...rootCertificates, pem];
  const wrapped = ((input: unknown, init?: Record<string, unknown>) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : ((input as { url?: string } | null)?.url ?? "");
    if (!url.startsWith("https:"))
      return base(input as Request, init as RequestInit);
    const tls = (init?.tls ?? {}) as Record<string, unknown>;
    if (tls.ca !== undefined)
      return base(input as Request, init as RequestInit);
    return base(
      input as Request,
      {
        ...init,
        tls: { ...tls, ca },
      } as RequestInit,
    );
  }) as typeof fetch;
  return Object.assign(wrapped, { preconnect: base.preconnect });
}

let installed: string | null = null;

/**
 * Make this process trust the fleet's CA for its own requests: the global fetch is
 * wrapped once. Returns the CA file in use, or null when the settings name none or
 * it cannot be read (requests then fail the certificate check, as they should).
 */
export function installFleetCa(o: FleetHomeOptions = {}): string | null {
  const path = fleetCaPath(o);
  if (path === null) return null;
  if (installed === path) return path;
  let pem: string;
  try {
    pem = readCa(path);
  } catch {
    return null;
  }
  globalThis.fetch = fetchWithCa(globalThis.fetch, pem);
  installed = path;
  return path;
}

/** Write the bundle (system CAs plus the fleet's) in the fleet home when it differs; returns its path. */
export function writeCaBundle(o: FleetHomeOptions, pem: string): string {
  const p = { platform: (o.platform ?? process.platform) as Platform };
  const file = joinPath(p, getFleetHome(o), CA_BUNDLE_FILE);
  const text = `${[...rootCertificates, pem.trim()].join("\n")}\n`;
  let old = "";
  try {
    old = readFileSync(file, "utf8");
  } catch {
    old = "";
  }
  if (old !== text) writeFileSync(file, text);
  return file;
}

/** The environment that makes a launched harness trust the fleet's CA; empty when none is set. */
export function caLaunchEnv(o: FleetHomeOptions = {}): Record<string, string> {
  const path = fleetCaPath(o);
  if (path === null) return {};
  let pem: string;
  try {
    pem = readCa(path);
  } catch {
    return {};
  }
  return {
    NODE_EXTRA_CA_CERTS: path,
    SSL_CERT_FILE: writeCaBundle(o, pem),
  };
}

const CERT_CODES = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_UNTRUSTED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "HOSTNAME_MISMATCH",
]);

/** The certificate problem a failed request had, or null when it failed for another reason. */
export function certificateProblem(e: unknown): string | null {
  const code =
    e !== null && typeof e === "object" && "code" in e
      ? String((e as { code: unknown }).code)
      : "";
  if (CERT_CODES.has(code)) return code;
  const msg = e instanceof Error ? e.message : "";
  return /certificate|self.signed|altname/i.test(msg) ? msg : null;
}
