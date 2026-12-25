// Secret requests from Commanders (task P18.SS5.SH1.T1). A Commander in a Berth runs
// `fleetctl secret request <name>`; that records a request (a name and a Berth, never a value) in
// the fleet home's `secret-requests/` folder, where FleetView lists it as a card. The owner answers
// by picking a stored secret or entering one (`fleetctl secret answer <id> --use <stored>` or
// `--value-file <path>`); the value is written to the Berth's `.env` and nowhere else: not to a
// transcript, report, ledger or the request file. The Berth's git ignores `.env` (the request adds
// it to the worktree's own exclude list when the repository does not already ignore it).
// Standard library only.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { defaultEnvName } from "./secret-run.ts";
import {
  checkSecretName,
  readSecret,
  SecretError,
  type SecretOptions,
} from "./secret-store.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const REQUESTS_DIR = "secret-requests";
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface SecretRequest {
  id: string;
  /** The secret's name, as the Commander asked for it. */
  name: string;
  /** The variable written to `.env`. */
  env: string;
  /** The Berth's folder (its git top level). */
  berth: string;
  /** The Berth's folder name, i.e. the task. */
  task: string;
  state: "open" | "answered";
  requested_ms: number;
  answered_ms?: number;
  /** How it was answered; never the value. */
  via?: "stored" | "entered";
}

function dirOf(o: SecretOptions): string {
  return join(getFleetHome(o), REQUESTS_DIR);
}

function fileOf(o: SecretOptions, id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new SecretError(`bad request id ${id}`);
  return join(dirOf(o), `${id}.json`);
}

function save(o: SecretOptions, r: SecretRequest): void {
  mkdirSync(dirOf(o), { recursive: true });
  refuseRealWrite(fileOf(o, r.id), "the real fleet home");
  writeFileSync(fileOf(o, r.id), `${JSON.stringify(r, null, 2)}\n`);
}

export function listRequests(o: SecretOptions = {}): SecretRequest[] {
  const dir = dirOf(o);
  if (!existsSync(dir)) return [];
  const out: SecretRequest[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json")) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), "utf8")) as SecretRequest);
    } catch {}
  }
  return out.sort((a, b) => a.requested_ms - b.requested_ms);
}

/** Make sure git in the Berth ignores `.env`; adds it to the worktree's exclude list if not. */
export function ensureEnvIgnored(berth: string): void {
  if (runGitHidden(berth, ["check-ignore", "-q", ".env"]).code === 0) return;
  const p = runGitHidden(berth, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "info/exclude",
  ]);
  const file = p.out.trim();
  if (p.code !== 0 || !file)
    throw new SecretError("cannot find the Berth's git exclude file");
  mkdirSync(join(file, ".."), { recursive: true });
  const cur = existsSync(file) ? readFileSync(file, "utf8") : "";
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(
    file,
    `${cur}${cur === "" || cur.endsWith("\n") ? "" : "\n"}.env\n`,
  );
  if (runGitHidden(berth, ["check-ignore", "-q", ".env"]).code !== 0)
    throw new SecretError(".env is not ignored by git in this Berth");
}

export function requestSecret(
  name: string,
  o: SecretOptions & { cwd: string; envName?: string },
): SecretRequest {
  checkSecretName(name, o.platform);
  const env = o.envName ?? defaultEnvName(name);
  if (!ENV_RE.test(env)) throw new SecretError(`bad variable name ${env}`);
  const top = runGitHidden(o.cwd, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0)
    throw new SecretError(
      "not inside a git repository (run it from your Berth)",
    );
  const berth = top.out.trim();
  ensureEnvIgnored(berth);
  const now = (o.clock ?? Date.now)();
  const open = listRequests(o).find(
    (r) =>
      r.state === "open" &&
      r.berth === berth &&
      r.name === name &&
      r.env === env,
  );
  if (open) return open;
  const task = berth.replaceAll("\\", "/").split("/").pop() as string;
  const r: SecretRequest = {
    id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    env,
    berth,
    task,
    state: "open",
    requested_ms: now,
  };
  save(o, r);
  return r;
}

/** `.env` text with `env` set to `value` (replacing an existing line), the value quoted when needed. */
export function withEnvLine(text: string, env: string, value: string): string {
  if (/[\r\n]/.test(value))
    throw new SecretError("a value with a line break cannot go in .env");
  const quoted = /^[A-Za-z0-9_@%+=:,./-]*$/.test(value)
    ? value
    : `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const line = `${env}=${quoted}`;
  const at = lines.findIndex((l) => l.startsWith(`${env}=`));
  if (at >= 0) lines[at] = line;
  else lines.push(line);
  return `${lines.join("\n")}\n`;
}

export async function answerRequest(
  id: string,
  source: { use: string } | { value: string },
  o: SecretOptions,
): Promise<SecretRequest> {
  const r = listRequests(o).find((x) => x.id === id);
  if (!r) throw new SecretError(`no request ${id}`);
  if (r.state !== "open")
    throw new SecretError(`request ${id} is already answered`);
  const value =
    "use" in source ? await readSecret(source.use, o) : source.value;
  ensureEnvIgnored(r.berth);
  const envFile = join(r.berth, ".env");
  const cur = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  writeFileSync(envFile, withEnvLine(cur, r.env, value));
  try {
    chmodSync(envFile, 0o600);
  } catch {}
  const done: SecretRequest = {
    ...r,
    state: "answered",
    answered_ms: (o.clock ?? Date.now)(),
    via: "use" in source ? "stored" : "entered",
  };
  save(o, done);
  return done;
}

export const REQUEST_USAGE = [
  "Usage: fleetctl secret request <name> [--env <VAR>]  (from a Berth: asks the owner for a secret; FleetView shows a card)",
  "       fleetctl secret requests [--json]",
  "       fleetctl secret answer <id> <--use <stored name>|--value-file <path>|->  (writes the Berth's .env; never prints the value)",
];

export interface RequestCliOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  stdin?: () => Promise<string>;
}

async function stdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** The `request`, `requests` and `answer` verbs; undefined when the verb is not one of them. */
export async function runRequestVerb(
  args: string[],
  opts: SecretOptions,
  o: RequestCliOptions,
): Promise<number | undefined> {
  const verb = args[0];
  if (verb !== "request" && verb !== "requests" && verb !== "answer")
    return undefined;
  const pos: string[] = [];
  let env: string | undefined;
  let use: string | undefined;
  let valueFile: string | undefined;
  let json = false;
  const rest = args.slice(1);
  try {
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      const need = () => {
        const v = rest[++i];
        if (v === undefined || (v.startsWith("--") && v !== "-"))
          throw new SecretError(`${a} needs a value`);
        return v;
      };
      if (a === "--env") env = need();
      else if (a === "--use") use = need();
      else if (a === "--value-file") valueFile = need();
      else if (a === "--json") json = true;
      else if (a.startsWith("--")) throw new SecretError(`unknown option ${a}`);
      else pos.push(a);
    }
    if (verb === "request") {
      if (pos.length !== 1) throw new SecretError(REQUEST_USAGE[0] as string);
      const r = requestSecret(pos[0] as string, {
        ...opts,
        cwd: o.cwd ?? process.cwd(),
        envName: env,
      });
      o.out(
        `requested ${r.name} as ${r.env} (request ${r.id}); the owner answers it in FleetView, then ${r.env} is in ${join(r.berth, ".env")}`,
      );
      return 0;
    }
    if (verb === "requests") {
      const all = listRequests(opts);
      if (json) o.out(JSON.stringify(all, null, 2));
      else if (all.length === 0) o.out("no secret requests");
      else
        for (const r of all)
          o.out(`${r.id}  ${r.state}  ${r.name} -> ${r.env}  ${r.task}`);
      return 0;
    }
    const id = pos[0];
    const choices =
      (use ? 1 : 0) + (valueFile ? 1 : 0) + (pos[1] === "-" ? 1 : 0);
    if (
      !id ||
      choices !== 1 ||
      pos.length > 2 ||
      (pos.length === 2 && pos[1] !== "-")
    )
      throw new SecretError(REQUEST_USAGE[2] as string);
    let source: { use: string } | { value: string };
    if (use) source = { use };
    else if (valueFile) {
      try {
        source = {
          value: readFileSync(valueFile, "utf8").replace(/\r?\n$/, ""),
        };
      } catch {
        throw new SecretError(`cannot read --value-file ${valueFile}`);
      } finally {
        try {
          rmSync(valueFile, { force: true });
        } catch {}
      }
    } else
      source = {
        value: (await (o.stdin ?? stdinText)()).replace(/\r?\n$/, ""),
      };
    const r = await answerRequest(id, source, opts);
    o.out(`answered ${r.name}: ${r.env} written to ${join(r.berth, ".env")}`);
    return 0;
  } catch (e) {
    o.err(
      `fleetctl secret ${verb}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
}
