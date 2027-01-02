// Commands that run with a named secret (plan task 73): `fleetctl run` runs any
// program, `fleetctl api` makes an HTTP call and `fleetctl git` runs git. The value
// is read from the secret store (src/secret-store.ts) at the moment of the call
// and handed over in the environment of the child process, or through an askpass
// helper for git and SSH, so it is never on a command line, in a file or in the
// output. Standard library only.
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import {
  fsIsFile,
  joinPath,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";
import { publicPushProblem } from "./repo-visibility.ts";
import {
  readSecret,
  type SecretBackend,
  SecretError,
  type SecretOptions,
} from "./secret-store.ts";

export const RUN_USAGE =
  "Usage: fleetctl run --secret <name>[=<VAR>] [--secret ...] [--cwd <dir>] -- <program> [args...]  (the value reaches the program as the environment variable VAR, default FLEET_SECRET_<NAME>)";
export const API_USAGE =
  "Usage: fleetctl api <url> --secret <name> [--method <M>] [--header 'Name: value'] [--data <text>|-] [--auth bearer|basic|header:<Name>] [--user <name>]";
export const GIT_USAGE =
  "Usage: fleetctl git --secret <name> [--user <name>] [--cwd <dir>] -- <git arguments...>  (git and SSH read the value through an askpass helper)";

export interface SecretRunOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  platform?: Platform;
  backend?: SecretBackend;
  stdin?: () => Promise<string>;
  /** Raw output writers for a child's own output; default to the process's. */
  writeOut?: (chunk: string) => void;
  writeErr?: (chunk: string) => void;
  /** The HTTP client for `api`; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** The environment variable a secret is supplied as when none is named. */
export function defaultEnvName(secret: string): string {
  return `FLEET_SECRET_${secret.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface Parsed {
  secrets: { name: string; env: string }[];
  cwd?: string;
  method?: string;
  headers: string[];
  data?: string;
  auth?: string;
  user?: string;
  /** Everything after `--`, or after the first word that is not an option. */
  rest: string[];
}

/** Options come first; the first word that is not one, or `--`, starts the rest. */
function parse(args: string[], valued: string[]): Parsed {
  const p: Parsed = { secrets: [], headers: [], rest: [] };
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--") {
      i++;
      break;
    }
    if (!a.startsWith("--")) break;
    const eq = a.indexOf("=");
    const flag = eq < 0 ? a : a.slice(0, eq);
    if (!valued.includes(flag)) throw new SecretError(`unknown option ${a}`);
    const v = eq < 0 ? args[++i] : a.slice(eq + 1);
    if (v === undefined) throw new SecretError(`${flag} needs a value`);
    if (flag === "--secret") {
      const at = v.indexOf("=");
      const name = at < 0 ? v : v.slice(0, at);
      const env = at < 0 ? defaultEnvName(name) : v.slice(at + 1);
      if (!ENV_RE.test(env))
        throw new SecretError(`invalid environment variable name "${env}"`);
      p.secrets.push({ name, env });
    } else if (flag === "--cwd") p.cwd = v;
    else if (flag === "--method") p.method = v;
    else if (flag === "--header") p.headers.push(v);
    else if (flag === "--data") p.data = v;
    else if (flag === "--auth") p.auth = v;
    else if (flag === "--user") p.user = v;
  }
  p.rest = args.slice(i);
  return p;
}

function opts(o: SecretRunOptions): SecretOptions {
  return { home: o.home, platform: o.platform, backend: o.backend };
}

/**
 * Masks secret values in a stream of chunks. A value can arrive in two pieces, so the
 * tail of the text that could still be the start of a value is held back until the
 * next chunk (or `flush`) shows whether it is one.
 */
export class StreamMasker {
  private held = "";
  constructor(private readonly secrets: string[]) {}

  private replace(s: string): string {
    let r = s;
    for (const v of this.secrets) if (v !== "") r = r.split(v).join("***");
    return r;
  }

  push(chunk: string): string {
    const text = this.replace(this.held + chunk);
    let keep = 0;
    for (const v of this.secrets) {
      const max = Math.min(v.length - 1, text.length);
      for (let n = max; n > keep; n--) {
        if (text.endsWith(v.slice(0, n))) {
          keep = n;
          break;
        }
      }
    }
    this.held = text.slice(text.length - keep);
    return text.slice(0, text.length - keep);
  }

  flush(): string {
    const r = this.replace(this.held);
    this.held = "";
    return r;
  }
}

/** How to start a program given on the command line: a name is looked up on PATH, a .cmd/.bat shim goes through cmd.exe. */
export function childInvocation(
  command: string,
  args: string[],
  platform: Platform,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  const resolved =
    resolveProgram(command, {
      platform,
      pathEnv: env.PATH ?? env.Path ?? "",
      pathExt: env.PATHEXT,
      isFile: fsIsFile(platform),
    }) ?? command;
  return programInvocation(resolved, args, platform);
}

/** Run a child, forwarding its output with every secret value masked. */
function runChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string | undefined,
  secrets: string[],
  o: SecretRunOptions,
): Promise<number> {
  const writeOut = o.writeOut ?? ((c) => void process.stdout.write(c));
  const writeErr = o.writeErr ?? ((c) => void process.stderr.write(c));
  const platform = o.platform ?? (process.platform as Platform);
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const inv = childInvocation(command, args, platform, env);
      child = spawn(inv.command, inv.args, {
        env,
        cwd,
        stdio: ["inherit", "pipe", "pipe"],
        windowsVerbatimArguments: inv.windowsVerbatimArguments,
        windowsHide: true,
      });
    } catch (e) {
      o.err(`${command}: ${e instanceof Error ? e.message : String(e)}`);
      resolve(127);
      return;
    }
    const forward = (
      stream: NodeJS.ReadableStream | null,
      write: (c: string) => void,
    ) => {
      if (stream === null) return;
      const m = new StreamMasker(secrets);
      stream.setEncoding("utf8");
      stream.on("data", (c: string) => {
        const t = m.push(c);
        if (t !== "") write(t);
      });
      stream.on("end", () => {
        const t = m.flush();
        if (t !== "") write(t);
      });
    };
    forward(child.stdout, writeOut);
    forward(child.stderr, writeErr);
    child.on("error", (e) => {
      o.err(`${command}: ${e.message}`);
      resolve(127);
    });
    child.on("close", (code, signal) =>
      resolve(code ?? (signal !== null ? 128 : 1)),
    );
  });
}

async function resolveSecrets(
  p: Parsed,
  usage: string,
  o: SecretRunOptions,
): Promise<{ name: string; env: string; value: string }[]> {
  if (p.secrets.length === 0) throw new SecretError(usage);
  const out = [];
  for (const s of p.secrets)
    out.push({ ...s, value: await readSecret(s.name, opts(o)) });
  return out;
}

/** `fleetctl run --secret <name> -- <program> ...` */
export async function runWithSecrets(
  args: string[],
  o: SecretRunOptions,
): Promise<number> {
  try {
    const p = parse(args, ["--secret", "--cwd"]);
    if (p.rest.length === 0) throw new SecretError(RUN_USAGE);
    const secrets = await resolveSecrets(p, RUN_USAGE, o);
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const s of secrets) env[s.env] = s.value;
    return await runChild(
      p.rest[0] as string,
      p.rest.slice(1),
      env,
      p.cwd,
      secrets.map((s) => s.value),
      o,
    );
  } catch (e) {
    if (e instanceof SecretError) {
      o.err(`fleetctl run: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// The askpass helper

const POSIX_ASKPASS = `#!/bin/sh
# Prints the secret fleetctl put in this process's environment; no value is stored here.
case "$1" in
  Username*|username*) printf '%s\\n' "$FLEET_ASKPASS_USER" ;;
  *) printf '%s\\n' "$FLEET_ASKPASS_VALUE" ;;
esac
`;

const WINDOWS_ASKPASS = `@echo off\r
setlocal EnableDelayedExpansion\r
set "p=%~1"\r
if /i "!p:~0,8!"=="Username" (echo !FLEET_ASKPASS_USER!) else (echo !FLEET_ASKPASS_VALUE!)\r
`;

export interface Askpass {
  /** The helper program git and SSH are pointed at. */
  path: string;
  cleanup(): void;
}

/**
 * Write the askpass helper into a private temporary folder in the fleet home (`tmp/`, never the
 * system temp folder: nothing FleetCommand writes lives outside the repos folder). The helper holds no
 * secret: it prints what is in the `FLEET_ASKPASS_VALUE` and `FLEET_ASKPASS_USER`
 * variables of the process that runs it.
 */
export function createAskpass(
  platform: Platform = process.platform as Platform,
): Askpass {
  const parent = joinPath({ platform }, getFleetHome(), "tmp");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(joinPath({ platform }, parent, "fleetctl-askpass-"));
  const win = platform === "win32";
  const path = joinPath({ platform }, dir, win ? "askpass.cmd" : "askpass.sh");
  writeFileSync(path, win ? WINDOWS_ASKPASS : POSIX_ASKPASS);
  if (!win) chmodSync(path, 0o700);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** The environment that points git and SSH at the helper and hands it the value. */
export function askpassEnv(
  helper: string,
  value: string,
  user: string,
  platform: Platform = process.platform as Platform,
): Record<string, string> {
  // git runs the helper through a POSIX shell even on Windows.
  const path = platform === "win32" ? helper.replace(/\\/g, "/") : helper;
  return {
    GIT_ASKPASS: path,
    SSH_ASKPASS: path,
    SSH_ASKPASS_REQUIRE: "force",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    FLEET_ASKPASS_VALUE: value,
    FLEET_ASKPASS_USER: user,
  };
}

/** Git arguments that cannot be answered by a stored credential instead of the secret. */
export const GIT_PREFIX_ARGS = ["-c", "credential.helper="];

/** Options of `git push` whose value is the next argument. */
const PUSH_VALUE_OPTIONS = new Set([
  "-o",
  "--push-option",
  "--receive-pack",
  "--exec",
  "--repo",
]);

/** Why `git <args>` run in `cwd` is a push that is refused (`publicPushProblem`), else undefined. */
function pushRefusal(args: string[], cwd: string): string | undefined {
  let dir = cwd;
  let i = 0;
  // git's own options, before the command.
  for (; args[i]?.startsWith("-"); i++) {
    if (args[i] === "-C") dir = resolve(dir, args[++i] ?? "");
    else if (args[i] === "-c") i++;
  }
  if (args[i] !== "push") return undefined;
  const words: string[] = [];
  const flags = new Set<string>();
  for (i++; i < args.length; i++) {
    const a = args[i] as string;
    if (PUSH_VALUE_OPTIONS.has(a)) i++;
    else if (a.startsWith("-")) flags.add(a);
    else words.push(a);
  }
  // Nothing is sent by a deletion.
  if (flags.has("--delete") || flags.has("-d")) return undefined;
  const [remote = "origin", ...specs] = words;
  const heads = (...under: string[]) =>
    runGitHidden(dir, ["for-each-ref", "--format=%(refname)", ...under])
      .out.split("\n")
      .filter(Boolean);
  let refs = specs
    .map((x) => x.replace(/^\+/, "").split(":")[0] as string)
    .filter(Boolean)
    .flatMap((x) => (x.includes("*") ? heads("refs/heads/") : [x]));
  if (flags.has("--mirror")) refs = heads();
  else if (flags.has("--all") || flags.has("--branches"))
    refs = heads("refs/heads/");
  else if (specs.length === 0) refs = ["HEAD"];
  if (flags.has("--tags")) refs = [...refs, ...heads("refs/tags/")];
  return publicPushProblem(dir, refs, remote);
}

/** `fleetctl git --secret <name> -- <git arguments...>` */
export async function runGitWithSecret(
  args: string[],
  o: SecretRunOptions,
): Promise<number> {
  let helper: Askpass | undefined;
  try {
    const p = parse(args, ["--secret", "--cwd", "--user"]);
    if (p.rest.length === 0 || p.secrets.length !== 1)
      throw new SecretError(GIT_USAGE);
    // Never the owner's private files to a repository that is not private, whoever typed the push.
    const refused = pushRefusal(p.rest, p.cwd ?? process.cwd());
    if (refused !== undefined) throw new SecretError(refused);
    const [secret] = await resolveSecrets(p, GIT_USAGE, o);
    const s = secret as { value: string };
    const platform = o.platform ?? (process.platform as Platform);
    helper = createAskpass(platform);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...askpassEnv(helper.path, s.value, p.user ?? "x-access-token", platform),
    };
    // SSH only calls the helper when it has no terminal and DISPLAY is set.
    if (env.DISPLAY === undefined) env.DISPLAY = ":0";
    return await runChild(
      "git",
      [...GIT_PREFIX_ARGS, ...p.rest],
      env,
      p.cwd,
      [s.value],
      o,
    );
  } catch (e) {
    if (e instanceof SecretError) {
      o.err(`fleetctl git: ${e.message}`);
      return 1;
    }
    throw e;
  } finally {
    helper?.cleanup();
  }
}

// ---------------------------------------------------------------------------
// api

/** `fleetctl api <url> --secret <name> ...` */
export async function runApiWithSecret(
  args: string[],
  o: SecretRunOptions,
): Promise<number> {
  try {
    // The URL may come before or after the options.
    const first = args[0]?.startsWith("--") === false ? args[0] : undefined;
    const p = parse(first === undefined ? args : args.slice(1), [
      "--secret",
      "--method",
      "--header",
      "--data",
      "--auth",
      "--user",
    ]);
    if (first !== undefined) p.rest.unshift(first);
    if (p.rest.length !== 1 || p.secrets.length !== 1)
      throw new SecretError(API_USAGE);
    const url = p.rest[0] as string;
    if (!/^https?:\/\//i.test(url)) throw new SecretError(API_USAGE);
    const [secret] = await resolveSecrets(p, API_USAGE, o);
    const value = (secret as { value: string }).value;
    const headers: Record<string, string> = {};
    for (const h of p.headers) {
      const c = h.indexOf(":");
      if (c <= 0) throw new SecretError(`invalid header "${h}"`);
      headers[h.slice(0, c).trim()] = h.slice(c + 1).trim();
    }
    const auth = p.auth ?? "bearer";
    if (auth === "bearer") headers.Authorization = `Bearer ${value}`;
    else if (auth === "basic")
      headers.Authorization = `Basic ${Buffer.from(`${p.user ?? "x-access-token"}:${value}`).toString("base64")}`;
    else if (auth.startsWith("header:") && auth.length > 7)
      headers[auth.slice(7)] = value;
    else throw new SecretError(`unknown --auth ${auth}`);
    let body = p.data;
    if (body === "-")
      body = (await (o.stdin ?? readStdin)()).replace(/\r?\n$/, "");
    const method = (
      p.method ?? (body === undefined ? "GET" : "POST")
    ).toUpperCase();
    const res = await (o.fetch ?? fetch)(url, { method, headers, body });
    const text = (await res.text()).split(value).join("***");
    (o.writeOut ?? ((c) => void process.stdout.write(c)))(
      text.endsWith("\n") || text === "" ? text : `${text}\n`,
    );
    if (!res.ok) {
      o.err(`fleetctl api: ${method} ${url} answered ${res.status}`);
      return 1;
    }
    return 0;
  } catch (e) {
    if (e instanceof SecretError) {
      o.err(`fleetctl api: ${e.message}`);
      return 1;
    }
    if (e instanceof Error && !(e instanceof SecretError)) {
      o.err(`fleetctl api: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
