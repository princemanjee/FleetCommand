// Access checks for a StarFleet Command that another Sector can reach (plan task
// 114). Before a shared StarFleet Command is reachable beyond its own machine four
// checks are on: an API key is required for every request, the dashboard password
// is not the default one, the signing secrets are set, and MCP scope enforcement
// is on. They are settings of the service itself, kept in the `.env` file of its
// own data folder (`DATA_DIR`); `harden` writes that file on the machine that runs
// the service and `status` reads it back by name only. Secret values are never
// returned, printed, or kept in the fleet's secret store, which holds only the Ship
// keys the agents use. The variable names are in one table so a change in the
// service is a one-line change here. Standard library only.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { networkInterfaces, userInfo } from "node:os";
import { joinPath, type Platform } from "./paths.ts";

/** The dashboard password a fresh install ships with. */
export const DEFAULT_DASHBOARD_PASSWORD = "123456";
export const ENV_FILE = ".env";
export const ENV = {
  requireKey: "REQUIRE_API_KEY",
  password: "INITIAL_PASSWORD",
  jwtSecret: "JWT_SECRET",
  apiKeySecret: "API_KEY_SECRET",
  mcpScopes: "OMNIROUTE_MCP_ENFORCE_SCOPES",
  bind: "HOSTNAME",
} as const;
/** Where the service answers an unauthenticated request, and a login attempt. */
export const API_PROBE_PATH = "/v1/models";
export const LOGIN_PATH = "/api/auth/login";
export const LOOPBACK_BIND = "127.0.0.1";

export type CheckName =
  | "api_key"
  | "dashboard_password"
  | "signing_secrets"
  | "mcp_scopes";
export interface AccessCheck {
  name: CheckName;
  /** true on, false off, null when it cannot be told from here. */
  on: boolean | null;
  detail: string;
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    let v = line.slice(eq + 1).trim();
    if (
      v.length >= 2 &&
      ((v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'")))
    )
      v = v.slice(1, -1);
    out[line.slice(0, eq).trim()] = v;
  }
  return out;
}

export function envFilePath(dataFolder: string): string {
  return joinPath(
    { platform: process.platform as Platform },
    dataFolder,
    ENV_FILE,
  );
}

export function readServiceEnv(dataFolder: string): Record<string, string> {
  const file = envFilePath(dataFolder);
  if (!existsSync(file)) return {};
  return parseEnv(readFileSync(file, "utf8"));
}

/** The four checks read from the service's own settings. */
export function checksFromEnv(env: Record<string, string>): AccessCheck[] {
  const pw = env[ENV.password];
  const jwt = env[ENV.jwtSecret];
  const sig = env[ENV.apiKeySecret];
  return [
    {
      name: "api_key",
      on: env[ENV.requireKey] === "true",
      detail:
        env[ENV.requireKey] === "true"
          ? `${ENV.requireKey}=true`
          : `${ENV.requireKey} is not true`,
    },
    {
      name: "dashboard_password",
      on: pw !== undefined && pw !== "" && pw !== DEFAULT_DASHBOARD_PASSWORD,
      detail:
        pw === undefined || pw === ""
          ? `${ENV.password} is not set, so the default password applies`
          : pw === DEFAULT_DASHBOARD_PASSWORD
            ? "the dashboard password is the default one"
            : "a new dashboard password is set",
    },
    {
      name: "signing_secrets",
      on:
        jwt !== undefined &&
        sig !== undefined &&
        jwt.length >= 32 &&
        sig.length >= 32 &&
        jwt !== sig,
      detail:
        jwt !== undefined &&
        sig !== undefined &&
        jwt.length >= 32 &&
        sig.length >= 32 &&
        jwt !== sig
          ? "both signing secrets are set and differ"
          : `${ENV.jwtSecret} and ${ENV.apiKeySecret} must both be set (32 characters or more) and differ`,
    },
    {
      name: "mcp_scopes",
      on: env[ENV.mcpScopes] === "true",
      detail:
        env[ENV.mcpScopes] === "true"
          ? `${ENV.mcpScopes}=true`
          : `${ENV.mcpScopes} is not true`,
    },
  ];
}

export function allOn(checks: readonly AccessCheck[]): boolean {
  return checks.every((c) => c.on === true);
}

const strong = (n = 24): string => randomBytes(n).toString("base64url");

export interface HardenOptions {
  /** The address to bind; default the loopback address only. */
  listen?: string;
  /** Replace secrets that are already strong. */
  rotate?: boolean;
  random?: () => string;
  platform?: Platform;
  /** Runs a program with an argument list (for `icacls`); defaults to a real run. */
  run?: (program: string, args: string[]) => void;
  /** This user's SID on Windows; defaults to what `whoami /user` says on a real run. */
  sid?: string;
}

/** Make `file` readable by its owner only: mode 0600, or on Windows one entry, a grant to the current user. */
export function restrictToOwner(
  file: string,
  o: Pick<HardenOptions, "platform" | "run" | "sid"> = {},
): void {
  const platform = o.platform ?? (process.platform as Platform);
  if (platform !== "win32") {
    chmodSync(file, 0o600);
    return;
  }
  const user = o.sid ?? (o.run === undefined ? currentUserSid() : undefined);
  const who =
    user !== undefined
      ? `*${user}`
      : process.env.USERDOMAIN
        ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
        : (process.env.USERNAME ?? userInfo().username);
  const run =
    o.run ??
    ((program, args) => {
      const r = spawnSync(program, args, {
        encoding: "utf8",
        windowsHide: true,
      });
      if (r.error || r.status !== 0)
        throw new Error(
          `icacls failed: ${r.error?.message ?? (r.stderr || r.stdout || `exit ${r.status}`).trim()}`,
        );
    });
  run("icacls", [file, "/inheritance:r", "/grant:r", `${who}:(F)`]);
  // SYSTEM and Administrators can stay as the file's own entries after that (seen on the ROG, task
  // P32.SS1.SH2.T43), so they are taken out by name; one that is this user stays.
  const others = ["S-1-5-18", "S-1-5-32-544"].filter((s) => s !== user);
  run("icacls", [file, "/remove:g", ...others.map((s) => `*${s}`)]);
}

/**
 * The SID of the user this process runs as, from `whoami /user`; undefined when it cannot be read. The
 * name from USERDOMAIN and USERNAME is not used when the SID is known: over OpenSSH on Windows a local
 * account gets USERDOMAIN=WORKGROUP, and `WORKGROUP\<name>` names no account (task P30.SS1.SH1.T79).
 */
function currentUserSid(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const r = spawnSync(windowsWhoami(), ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return r.status === 0 ? r.stdout.match(/S-1-[\d-]+/)?.[0] : undefined;
}

/** Windows' own whoami.exe; in Git Bash a bare `whoami` finds MSYS's, which knows no `/user`. */
export function windowsWhoami(): string {
  return joinPath(
    { platform: "win32" },
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "whoami.exe",
  );
}
export interface HardenResult {
  file: string;
  set: string[];
  kept: string[];
  bind: string;
}

/**
 * Turn the access checks on in the service's own `.env`: every other line is kept,
 * secrets that are already strong are kept unless `rotate`, and the file is for its
 * owner only. Returns the names changed, never a value.
 */
export function hardenDataFolder(
  dataFolder: string,
  o: HardenOptions = {},
): HardenResult {
  mkdirSync(dataFolder, { recursive: true });
  const file = envFilePath(dataFolder);
  const old = readServiceEnv(dataFolder);
  const rand = o.random ?? strong;
  const next: Record<string, string> = {};
  const set: string[] = [];
  const kept: string[] = [];
  const decide = (name: string, ok: boolean, make: () => string) => {
    if (ok && o.rotate !== true) {
      kept.push(name);
      return;
    }
    next[name] = make();
    set.push(name);
  };
  const pw = old[ENV.password];
  decide(
    ENV.password,
    pw !== undefined && pw !== DEFAULT_DASHBOARD_PASSWORD && pw.length >= 12,
    rand,
  );
  const jwt = old[ENV.jwtSecret];
  decide(
    ENV.jwtSecret,
    jwt !== undefined && jwt.length >= 32,
    () => rand() + rand(),
  );
  const sig = old[ENV.apiKeySecret];
  // A secret equal to the other one is replaced, so the two always differ.
  decide(
    ENV.apiKeySecret,
    sig !== undefined &&
      sig.length >= 32 &&
      sig !== (next[ENV.jwtSecret] ?? jwt),
    () => rand() + rand(),
  );
  const flag = (name: string) => {
    if (old[name] === "true") kept.push(name);
    else {
      next[name] = "true";
      set.push(name);
    }
  };
  flag(ENV.requireKey);
  flag(ENV.mcpScopes);
  const bind = o.listen ?? LOOPBACK_BIND;
  if (old[ENV.bind] === bind) kept.push(ENV.bind);
  else {
    next[ENV.bind] = bind;
    set.push(ENV.bind);
  }
  const lines = existsSync(file)
    ? readFileSync(file, "utf8").split(/\r?\n/)
    : [];
  const done = new Set<string>();
  const merged = lines.map((l) => {
    const eq = l.indexOf("=");
    const k = eq > 0 && !l.trim().startsWith("#") ? l.slice(0, eq).trim() : "";
    if (k !== "" && k in next) {
      done.add(k);
      return `${k}=${next[k]}`;
    }
    return l;
  });
  while (merged.length > 0 && merged[merged.length - 1] === "") merged.pop();
  for (const [k, v] of Object.entries(next))
    if (!done.has(k)) merged.push(`${k}=${v}`);
  writeFileSync(file, `${merged.join("\n")}\n`, { mode: 0o600 });
  restrictToOwner(file, o);
  return { file, set, kept, bind };
}

// ---------------------------------------------------------------------------
// Probes: what the running service does, asked from here.

export type Fetch = typeof fetch;

async function statusOf(
  url: string,
  init: RequestInit,
  f: Fetch,
): Promise<number | null> {
  try {
    const res = await f(url, { ...init, signal: AbortSignal.timeout(3000) });
    await res.text().catch(() => "");
    return res.status;
  } catch {
    return null;
  }
}

function judge(status: number | null): boolean | null {
  if (status === null) return null;
  if (status === 401 || status === 403) return true;
  if (status >= 200 && status < 300) return false;
  return null;
}

export interface Probes {
  /** The API refuses a request with no key: true; answers it: false. */
  api_refuses_no_key: boolean | null;
  /** The dashboard refuses the default password: true; accepts it: false. */
  dashboard_refuses_default: boolean | null;
  /** A request with the fleet's Ship key succeeds: true; is refused: false. */
  key_accepted: boolean | null;
}

export async function probeAccess(
  base: string,
  o: { key?: string; fetch?: Fetch } = {},
): Promise<Probes> {
  const f = o.fetch ?? fetch;
  const api = await statusOf(new URL(API_PROBE_PATH, base).toString(), {}, f);
  const login = await statusOf(
    new URL(LOGIN_PATH, base).toString(),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: DEFAULT_DASHBOARD_PASSWORD }),
    },
    f,
  );
  let key_accepted: boolean | null = null;
  if (o.key !== undefined) {
    const s = await statusOf(
      new URL(API_PROBE_PATH, base).toString(),
      { headers: { authorization: `Bearer ${o.key}` } },
      f,
    );
    key_accepted = s === null ? null : s >= 200 && s < 300;
  }
  return {
    api_refuses_no_key: judge(api),
    dashboard_refuses_default: judge(login),
    key_accepted,
  };
}

/** Merge what the service does with what its settings say, probes first. */
export function mergeChecks(
  fromEnv: AccessCheck[] | null,
  p: Probes | null,
): AccessCheck[] {
  const byName = new Map(fromEnv?.map((c) => [c.name, c]) ?? []);
  const unknown = (name: CheckName): AccessCheck =>
    byName.get(name) ?? {
      name,
      on: null,
      detail:
        "the service's settings are on another machine; ask its own fleet",
    };
  const api = p?.api_refuses_no_key;
  const pw = p?.dashboard_refuses_default;
  return [
    api == null
      ? unknown("api_key")
      : {
          name: "api_key",
          on: api,
          detail: api
            ? "a request with no key was refused"
            : "a request with no key was answered",
        },
    pw == null
      ? unknown("dashboard_password")
      : {
          name: "dashboard_password",
          on: pw,
          detail: pw
            ? "the default dashboard password was refused"
            : "the default dashboard password was accepted",
        },
    unknown("signing_secrets"),
    unknown("mcp_scopes"),
  ];
}

/**
 * Whether the service answers on this machine's other addresses, not just the
 * loopback one. null when the machine has no other address to try.
 */
export async function listensBeyondLoopback(
  port: number,
  o: {
    addresses?: string[];
    accepts?: (host: string, port: number) => Promise<boolean>;
  } = {},
): Promise<{ listening: boolean | null; tried: string[] }> {
  const addresses =
    o.addresses ??
    Object.values(networkInterfaces())
      .flatMap((l) => l ?? [])
      .filter((a) => !a.internal && a.family === "IPv4")
      .map((a) => a.address);
  const accepts =
    o.accepts ??
    ((host: string, p: number) =>
      new Promise<boolean>((resolve) => {
        const c = connect({ host, port: p });
        const done = (v: boolean) => {
          c.destroy();
          resolve(v);
        };
        c.setTimeout(700, () => done(false));
        c.once("connect", () => done(true));
        c.once("error", () => done(false));
      }));
  if (addresses.length === 0) return { listening: null, tried: [] };
  for (const a of addresses)
    if (await accepts(a, port)) return { listening: true, tried: addresses };
  return { listening: false, tried: addresses };
}
