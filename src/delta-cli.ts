// fleetctl delta: the delta sync's commands (task P30.SS1.SH1.T15, rebuild stage 3).
// `up` and `down` run the master in Docker on the Mac. `join` makes this machine's password, keeps it in
// `fleetctl secret` here and sends the Mac only its hash. The rest read this machine's copy or hand it a change.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isFleetContainer } from "./container-self.ts";
import { hashText, renameOver } from "./delta-copy.ts";
import { bucketOf, createDeltaSource, PATH } from "./delta-fill.js";
import {
  copyDir,
  type DeltaState,
  handIn,
  readDeltaJoin,
  readDeltaState,
  SECRET_DELTA,
  writeDeltaJoin,
} from "./delta-machine.ts";
import { DELTA_PORT, sha256 } from "./delta-master.ts";
import { getFleetHome, thisSector } from "./fleet-home.ts";
import {
  DEFAULT_HUB,
  defaultRemote,
  defaultRun,
  defaultTailscaleIp,
  type LiveStoreCommandOptions,
  ownFleetName,
  ownPassword,
} from "./live-store-cli.ts";
import { readJoin } from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";
import { MACHINE_NAME } from "./livestore-users.ts";
import type { SecretOptions } from "./secret-store.ts";

export const DELTA_CONTAINER = "fleet-delta-store";

const USAGE = [
  "Usage: fleetctl delta up | down                     the master copy, in Docker on the Mac",
  "       fleetctl delta join [--hub <sector>] [--name <machine>]",
  "       fleetctl delta status [--json]               this machine's copy, what waits, the last check",
  "       fleetctl delta check                         check the whole copy against the master's now",
  "       fleetctl delta get <type> <key> [--json]     one entity from this machine's copy",
  "       fleetctl delta put <type> <key> <field>=<value>... [--unset <field>]... [--owner]",
  "       fleetctl delta conflicts [--json] [--use <id> | --done <id>]",
].join("\n");

export interface DeltaCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Test seams; the defaults are the real machine. */
  platform?: NodeJS.Platform;
  dir?: string;
  run?: LiveStoreCommandOptions["run"];
  tailscaleIp?: () => string | null;
  secrets?: SecretOptions;
  fleetName?: () => string | null;
  remote?: LiveStoreCommandOptions["remote"];
  container?: boolean;
  /** The master's program as one file. */
  bundle?: () => Promise<string>;
}

const storeDir = (fleetHome: string) => join(fleetHome, "delta-store");
const serverDir = (fleetHome: string) => join(storeDir(fleetHome), "server");
const tokensFile = (fleetHome: string) =>
  join(serverDir(fleetHome), "tokens.json");

function writeWhole(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameOver(tmp, file);
}

function readTokens(fleetHome: string): Record<string, string> {
  if (!existsSync(tokensFile(fleetHome))) return {};
  return JSON.parse(readFileSync(tokensFile(fleetHome), "utf8")) as Record<
    string,
    string
  >;
}

async function defaultBundle(): Promise<string> {
  const entry = join(
    dirname(fileURLToPath(import.meta.url)),
    "delta-master-main.ts",
  );
  const r = await Bun.build({ entrypoints: [entry], target: "bun" });
  const first = r.outputs[0];
  if (!r.success || first === undefined)
    throw new Error(`could not build the master: ${r.logs.join("; ")}`);
  return first.text();
}

/** The value of `--name x`, and the arguments without it. */
function flag(
  args: string[],
  name: string,
): { value: string | undefined; rest: string[] } {
  const i = args.indexOf(name);
  if (i < 0) return { value: undefined, rest: args };
  return {
    value: args[i + 1],
    rest: args.filter((_, j) => j !== i && j !== i + 1),
  };
}

/** This machine's copy as it is on disk, by the pages' bucket and key. No program has to run. */
async function readCopy(
  fleetHome: string,
): Promise<Map<string, Map<string, unknown>>> {
  const buckets = new Map<string, Map<string, unknown>>();
  await createDeltaSource({
    values: {
      set(b, k, v) {
        const m = buckets.get(b) ?? new Map<string, unknown>();
        buckets.set(b, m);
        if (v === undefined) m.delete(k);
        else m.set(k, v);
      },
    },
    readText: async (name) => {
      const file = join(copyDir(fleetHome), name);
      return existsSync(file) ? readFileSync(file, "utf8") : null;
    },
  }).read();
  return buckets;
}

const parsed = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

const onMac = (o: DeltaCommandOptions) =>
  (o.platform ?? process.platform) === "darwin";

async function up(
  args: string[],
  o: DeltaCommandOptions,
  home: string,
): Promise<number> {
  const down = args[0] === "down";
  // Another name and port run a second master beside the fleet's, with its own volume: for a proof or a test.
  const name = flag(args, "--name").value ?? DELTA_CONTAINER;
  const port = flag(args, "--port").value ?? String(DELTA_PORT);
  if (!onMac(o)) {
    o.err(
      `fleetctl delta ${args[0]}: Docker runs on the Mac only; run it on the Mac.`,
    );
    return 1;
  }
  const run = o.run ?? defaultRun;
  const compose = join(
    o.dir ??
      join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "containers",
        "delta-store",
      ),
    "docker-compose.yml",
  );
  if (!existsSync(compose)) {
    o.err(`fleetctl delta ${args[0]}: ${compose} is missing.`);
    return 1;
  }
  const ip = down ? "127.0.0.1" : (o.tailscaleIp ?? defaultTailscaleIp(run))();
  if (ip === null) {
    o.err(
      "fleetctl delta up: the Mac has no Tailscale address. Start Tailscale; the other machines reach the master there.",
    );
    return 1;
  }
  let build = "-";
  if (!down) {
    const program = await (o.bundle ?? defaultBundle)();
    build = hashText(program);
    writeWhole(join(serverDir(home), "server.js"), program);
    if (!existsSync(tokensFile(home))) writeWhole(tokensFile(home), "{}\n");
  }
  const r = run(
    "docker",
    ["compose", "-p", name, "-f", compose, ...(down ? ["down"] : ["up", "-d"])],
    {
      DELTA_NAME: name,
      DELTA_BUILD: build,
      DELTA_SERVER_DIR: serverDir(home),
      DELTA_HOST_PORT: port,
      DELTA_TS_IP: ip,
    },
  );
  if (r.code !== 0) {
    o.err(
      `fleetctl delta ${args[0]}: docker compose failed: ${r.stderr.trim()}`,
    );
    return 1;
  }
  o.out(
    down
      ? "delta master: down (its volume is kept)"
      : `delta master: started on ${ip}:${port}`,
  );
  return 0;
}

/** On the Mac: let a machine in. Prints one JSON line for `join`. */
function grant(
  args: string[],
  o: DeltaCommandOptions,
  home: string,
): { ok: boolean; host?: string; port?: number; error?: string } {
  const [machine = "", hash = ""] = args;
  if (!onMac(o)) return { ok: false, error: "the master is on the Mac" };
  if (!MACHINE_NAME.test(machine))
    return { ok: false, error: `${machine || "(none)"} is not a machine name` };
  if (!/^[0-9a-f]{64}$/.test(hash))
    return { ok: false, error: "the password's hash is not a SHA-256" };
  const ip = (o.tailscaleIp ?? defaultTailscaleIp(o.run ?? defaultRun))();
  if (ip === null)
    return { ok: false, error: "the Mac has no Tailscale address" };
  writeWhole(
    tokensFile(home),
    `${JSON.stringify({ ...readTokens(home), [machine]: hash }, null, 2)}\n`,
  );
  return { ok: true, host: ip, port: DELTA_PORT };
}

async function joinIt(
  args: string[],
  o: DeltaCommandOptions,
  home: string,
): Promise<number> {
  const so = o.secrets ?? {};
  const machine = nameToken(
    flag(args, "--name").value ??
      readJoin(home)?.machine ??
      (o.fleetName ?? ownFleetName)() ??
      thisSector({ ...so, fleetHome: home }),
  );
  const hash = sha256(await ownPassword(SECRET_DELTA, so));
  let a: ReturnType<typeof grant>;
  if (onMac(o)) a = grant([machine, hash], o, home);
  else {
    const hub =
      flag(args, "--hub").value ?? (readJoin(home)?.hub || DEFAULT_HUB);
    const r = await (o.remote ?? defaultRemote)(hub, [
      "delta",
      "grant",
      machine,
      hash,
    ]);
    const line = [...r.out].reverse().find((l) => l.trim().startsWith("{"));
    if (line === undefined) {
      o.err(
        `fleetctl delta join: the Mac (${hub}) did not answer: ${r.err[0] ?? r.out[0] ?? `exit ${r.code}`}`,
      );
      return 1;
    }
    a = JSON.parse(line) as ReturnType<typeof grant>;
  }
  if (!a.ok || a.host === undefined) {
    o.err(`fleetctl delta join: ${a.error ?? "the Mac refused"}`);
    return 1;
  }
  // The owner's Q3: a container reads from the machine it runs on, over Docker's own network. The Mac itself needs no
  // network at all.
  const host =
    (o.container ?? isFleetContainer())
      ? "host.docker.internal"
      : onMac(o)
        ? "127.0.0.1"
        : a.host;
  writeDeltaJoin(home, {
    machine,
    host,
    port: a.port ?? DELTA_PORT,
    joinedAt: new Date().toISOString(),
  });
  o.out(
    `delta sync: ${machine} joined; the watcher keeps its copy in step with ${host}:${a.port ?? DELTA_PORT}`,
  );
  return 0;
}

export function statusLines(s: DeltaState, now: number): string[] {
  const old = Math.round((now - Date.parse(s.at)) / 1000);
  const total = Object.values(s.entities).reduce((a, b) => a + b, 0);
  return [
    ...(old > 30
      ? [
          `the watcher last wrote this ${old} s ago: it is not running, and changes wait`,
        ]
      : []),
    `delta sync: ${s.connected ? "connected to" : "not connected to"} ${s.master}${s.error ? ` (${s.error})` : ""}`,
    `copy: ${total.toLocaleString("en-US")} entities at change ${s.seq}`,
    `waiting to go: ${s.waiting}`,
    `owner inputs kept from a conflict: ${s.kept}${s.kept > 0 ? " (fleetctl delta conflicts)" : ""}`,
    s.lastCheck
      ? `last whole check: ${s.lastCheck.at}, ${s.lastCheck.differed.length === 0 ? "the same as the master" : `mended ${s.lastCheck.differed.join(", ")}`}`
      : "last whole check: none yet",
  ];
}

async function conflicts(
  args: string[],
  o: DeltaCommandOptions,
  home: string,
): Promise<number> {
  const inputs = (await readCopy(home)).get("ownerinput") ?? new Map();
  const list = [...inputs]
    .map(([key, v]) => ({ key, ...(v as Record<string, unknown>) }))
    .filter((v) => (v as { kind?: string }).kind === "conflict") as {
    key: string;
    id: string;
    status: string;
    text: string;
    error: string;
    conflict: { type: string; key: string; field: string; value: unknown };
  }[];
  const use = flag(args, "--use").value;
  const id = use ?? flag(args, "--done").value;
  if (id !== undefined) {
    const c = list.find((x) => x.id === id);
    if (c === undefined) {
      o.err(`fleetctl delta conflicts: no kept input ${id}`);
      return 1;
    }
    if (use !== undefined)
      handIn(home, {
        do: "put",
        type: c.conflict.type,
        key: c.conflict.key,
        set: { [c.conflict.field]: c.conflict.value },
        owner: true,
      });
    handIn(home, {
      do: "put",
      type: "ownerinput",
      key: c.key,
      set: { status: "sent" },
      owner: true,
    });
    o.out(
      use !== undefined
        ? `${c.conflict.key}: the owner's ${c.conflict.field.split(PATH).join(".")} is put back`
        : `${id}: marked as dealt with; the words stay kept`,
    );
    return 0;
  }
  const open = list.filter((c) => c.status !== "sent");
  if (args.includes("--json")) o.out(JSON.stringify(open, null, 2));
  else if (open.length === 0) o.out("no owner input is waiting on a conflict");
  else
    for (const c of open) {
      o.out(`${c.id}  ${c.conflict.key}`);
      o.out(`  ${c.text}`);
      o.out(`  ${c.error}`);
    }
  return 0;
}

export async function runDeltaCommand(
  args: string[],
  o: DeltaCommandOptions,
): Promise<number> {
  const sub = args[0];
  const home = getFleetHome(o.secrets ?? {});
  if (sub === "up" || sub === "down") return up(args, o, home);
  if (sub === "grant") {
    const a = grant(args.slice(1), o, home);
    o.out(JSON.stringify(a));
    return a.ok ? 0 : 1;
  }
  if (sub === "join") return joinIt(args.slice(1), o, home);
  if (
    sub === undefined ||
    !["status", "check", "get", "put", "conflicts"].includes(sub)
  ) {
    o.err(USAGE);
    return 2;
  }
  if (readDeltaJoin(home) === null) {
    o.err(
      `fleetctl delta ${sub}: this machine has not joined the delta sync (fleetctl delta join)`,
    );
    return 1;
  }
  const json = args.includes("--json");
  if (sub === "conflicts") return conflicts(args.slice(1), o, home);
  if (sub === "status") {
    const s = readDeltaState(home);
    if (s === null) {
      o.err("fleetctl delta status: the watcher has not opened the copy yet");
      return 1;
    }
    if (json) o.out(JSON.stringify(s, null, 2));
    else for (const l of statusLines(s, Date.now())) o.out(l);
    return 0;
  }
  if (sub === "check") {
    const before = readDeltaState(home)?.lastCheck?.at;
    handIn(home, { do: "check" });
    for (let i = 0; i < 100; i++) {
      await Bun.sleep(200);
      const s = readDeltaState(home);
      if (s?.lastCheck !== undefined && s.lastCheck.at !== before) {
        o.out(statusLines(s, Date.now()).at(-1) as string);
        return 0;
      }
    }
    o.err(
      "fleetctl delta check: no answer in 20 s; it runs when the master is back (fleetctl delta status)",
    );
    return 1;
  }
  const [type, key, ...rest] = args.slice(1).filter((a) => a !== "--json");
  if (type === undefined || key === undefined) {
    o.err(USAGE);
    return 2;
  }
  if (sub === "get") {
    const v = (await readCopy(home)).get(bucketOf(type, key))?.get(key);
    if (v === undefined) {
      o.err(`fleetctl delta get: no ${type} ${key} in this machine's copy`);
      return 1;
    }
    o.out(JSON.stringify(v, null, json ? undefined : 2));
    return 0;
  }
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  let owner = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    const eq = a.indexOf("=");
    if (a === "--owner") owner = true;
    else if (a === "--unset" && rest[i + 1] !== undefined)
      unset.push(rest[++i] as string);
    else if (eq > 0) set[a.slice(0, eq)] = parsed(a.slice(eq + 1));
    else {
      o.err(USAGE);
      return 2;
    }
  }
  if (Object.keys(set).length + unset.length === 0) {
    o.err(USAGE);
    return 2;
  }
  handIn(home, { do: "put", type, key, set, unset, owner });
  o.out(`${type} ${key}: kept on this machine and on its way`);
  return 0;
}
