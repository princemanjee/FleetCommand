// Replicating the fleet's secret store (task P10.SS1.SH1.T65). A secret set or removed on one machine
// reaches every other fleet machine, so every machine lists the same secrets. The way is the one the
// member list takes (src/fleet-roster.ts): the machine runs `fleetctl secret merge --json` on each
// connected machine through herdr-core (its ssh links), the store goes in on standard input and the
// other machine's merged store comes back on standard output, so one exchange settles both. A value
// is never an argument, never logged, never printed and never written to a plain file: it goes from
// one OS secret store to the other through those two pipes.
//
//   - A machine that is offline is not queued per machine: the exchange is a full reconcile, so it
//     catches up the next time it is reachable (on every `secret set|remove|share|unshare`, every
//     `fleetctl sector sync` and `sector add`, every watcher tick, and `fleetctl secret sync`).
//   - A secret has two clocks: `set_ms` for its value (with kind and owning agent) and `shared_ms`
//     for its sharing. The newest of each wins, so a share made on one machine and a new value set on
//     another both survive. Two machines holding different values for one name settle on the newest
//     set; the name (never a value) is reported as a conflict.
//   - A removal leaves a mark (name and time, in `secrets-sync.json`); a machine that was offline is
//     told of it, and a set made after it brings the name back.
//   - A name listed with no value on a machine is never filled in by a reconcile of an older set; it
//     is for `fleetctl secret pull` and `fleetctl doctor` (offered there) to settle, or to remove.
//   - Agent-scoped secrets keep their sharing: the sharing travels with the record.
//
// `secret merge` never sends on, so two machines syncing at once cannot loop. Standard library only.

import { getFleetHome } from "./fleet-home.ts";
import { readRoster, selfCore } from "./fleet-roster.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { runRequestVerb } from "./secret-request.ts";
import {
  backendFor,
  checkSecretName,
  isTestFleet,
  readSecretRegistry,
  readSecretsSync,
  runSecretCommand,
  type SecretCommandOptions,
  type SecretOptions,
  type SecretRecord,
  secretKey,
  setMsOf,
  writeSecretRegistry,
  writeSecretsSync,
} from "./secret-store.ts";
import { execOnSector, listSectors } from "./sector.ts";

/** One secret as it travels: its record, and its value when this machine holds one. */
export interface SecretEntry {
  record: SecretRecord;
  value?: string;
}

/** What a machine sends: every secret, and the names it removed with when. */
export interface SecretPayload {
  entries: SecretEntry[];
  removed: Record<string, number>;
  /** The sender is a test fleet: nothing it holds is taken. */
  test?: boolean;
}

export interface MergeOutcome {
  /** Names whose value, kind, owner or sharing changed here. */
  changed: string[];
  /** Names held with a different value on both machines; the newest set was kept. */
  conflicts: string[];
  /** Names with two values under one record: a value changed without it. Each machine keeps its own. */
  unrecorded: string[];
  /** Names that could not be stored here, with no value in the reason. */
  failed: string[];
}

/**
 * Whether this machine's own store belongs to a test fleet. A backend handed in stands for a real
 * store; only with the product's own does the fleet home say what the fleet is.
 */
const ownTestFleet = (o: SecretOptions) =>
  o.backend === undefined && isTestFleet(getFleetHome(o));

function backendOf(o: SecretOptions) {
  return backendFor(o, getFleetHome(o));
}

/** This machine's whole store as a payload; a value that cannot be read is simply left out. */
export async function collectPayload(
  o: SecretOptions = {},
): Promise<SecretPayload> {
  const homeDir = getFleetHome(o);
  const entries: SecretEntry[] = [];
  for (const record of readSecretRegistry(homeDir)) {
    let value: string | undefined;
    try {
      value = (await backendOf(o).get(secretKey(record.name))) ?? undefined;
    } catch {}
    entries.push(value === undefined ? { record } : { record, value });
  }
  const test = ownTestFleet(o);
  return {
    entries,
    removed: readSecretsSync(homeDir).removed ?? {},
    ...(test ? { test } : {}),
  };
}

export function parsePayload(raw: unknown): SecretPayload {
  const j = (raw ?? {}) as {
    entries?: unknown;
    removed?: unknown;
    test?: unknown;
  };
  const entries: SecretEntry[] = [];
  if (Array.isArray(j.entries))
    for (const e of j.entries as SecretEntry[]) {
      const r = e?.record;
      if (r === undefined || typeof r.name !== "string") continue;
      try {
        checkSecretName(r.name);
      } catch {
        continue;
      }
      entries.push({
        record: {
          name: r.name,
          kind: typeof r.kind === "string" ? r.kind : "token",
          owned_by: typeof r.owned_by === "string" ? r.owned_by : "fleet",
          shared_with: Array.isArray(r.shared_with) ? r.shared_with : [],
          ...(Array.isArray(r.shared_spacedocks)
            ? { shared_spacedocks: r.shared_spacedocks }
            : {}),
          created_at:
            typeof r.created_at === "string"
              ? r.created_at
              : new Date(0).toISOString(),
          ...(typeof r.set_ms === "number" ? { set_ms: r.set_ms } : {}),
          ...(typeof r.shared_ms === "number"
            ? { shared_ms: r.shared_ms }
            : {}),
        },
        ...(typeof e.value === "string" && e.value !== ""
          ? { value: e.value }
          : {}),
      });
    }
  const removed: Record<string, number> = {};
  if (j.removed && typeof j.removed === "object")
    for (const [n, ms] of Object.entries(j.removed as Record<string, unknown>))
      if (typeof ms === "number") removed[n] = ms;
  return { entries, removed, ...(j.test === true ? { test: true } : {}) };
}

/**
 * Merge what another machine sent into this machine's store. The newest set of a name wins, the
 * newest sharing wins, a removal newer than a set removes it. Touches this OS store and this fleet
 * home only; sends nothing on.
 */
export async function mergePayload(
  incoming: SecretPayload,
  o: SecretOptions = {},
): Promise<MergeOutcome> {
  const homeDir = getFleetHome(o);
  const backend = backendOf(o);
  const records = readSecretRegistry(homeDir);
  const sync = readSecretsSync(homeDir);
  const removed: Record<string, number> = { ...sync.removed };
  const changed = new Set<string>();
  const conflicts = new Set<string>();
  const failed: string[] = [];
  const unrecorded = new Set<string>();
  // Two test fleets (a check's two made-up machines) still share between themselves.
  if (incoming.test === true && !ownTestFleet(o))
    return { changed: [], conflicts: [], unrecorded: [], failed };

  for (const [name, ms] of Object.entries(incoming.removed)) {
    if ((removed[name] ?? -1) < ms) removed[name] = ms;
    const i = records.findIndex((r) => r.name === name);
    if (i !== -1 && setMsOf(records[i] as SecretRecord) <= ms) {
      try {
        await backend.remove(secretKey(name));
      } catch {}
      records.splice(i, 1);
      changed.add(name);
    }
  }

  for (const e of incoming.entries) {
    const r = e.record;
    const name = r.name;
    const theirs = setMsOf(r);
    if ((removed[name] ?? -1) >= theirs) continue;
    const local = records.find((x) => x.name === name);
    try {
      if (local === undefined) {
        if (e.value === undefined) continue;
        await backend.set(secretKey(name), e.value);
        records.push({ ...r, set_ms: theirs });
        changed.add(name);
        continue;
      }
      const mine = setMsOf(local);
      if (e.value !== undefined) {
        const have = await backend.get(secretKey(name)).catch(() => null);
        const differs = have !== null && have !== e.value;
        // One record, two values: neither is the newer set, so neither replaces the other.
        if (differs) (theirs === mine ? unrecorded : conflicts).add(name);
        if (theirs > mine) {
          if (have === null || differs)
            await backend.set(secretKey(name), e.value);
          local.kind = r.kind;
          local.owned_by = r.owned_by;
          local.set_ms = theirs;
          changed.add(name);
        }
      }
      if ((r.shared_ms ?? 0) > (local.shared_ms ?? 0)) {
        local.shared_with = r.shared_with;
        if (r.shared_spacedocks === undefined) delete local.shared_spacedocks;
        else local.shared_spacedocks = r.shared_spacedocks;
        local.shared_ms = r.shared_ms;
        changed.add(name);
      }
    } catch {
      failed.push(name);
    }
  }

  // A removal mark older than the secret's own set is spent.
  for (const [name, ms] of Object.entries(removed)) {
    const rec = records.find((x) => x.name === name);
    if (rec !== undefined && setMsOf(rec) > ms) delete removed[name];
  }
  writeSecretRegistry(homeDir, records);
  writeSecretsSync(homeDir, { ...readSecretsSync(homeDir), removed });
  return {
    changed: [...changed].sort(),
    conflicts: [...conflicts].sort(),
    unrecorded: [...unrecorded].sort(),
    failed,
  };
}

// ---------------------------------------------------------------------------
// Sending

/** One machine's answer to a store: its own store after merging, and what it found in conflict. */
export type SecretSender = (
  machine: string,
  payload: SecretPayload,
) => Promise<
  | { payload: SecretPayload; conflicts: string[]; unrecorded?: string[] }
  | { reason: string }
>;

/** How long another machine's merge may take. */
const MERGE_SECONDS = 120;

function firstLine(bytes: Uint8Array): string {
  return (
    Buffer.from(bytes).toString("utf8").trim().split(/\r?\n/)[0] ?? ""
  ).trim();
}

/** Sends the store to another machine's own fleetctl (`secret merge --json`) through herdr-core. */
export function execSecretSender(
  client: HcClient,
  env: Record<string, string | undefined> = process.env,
): SecretSender {
  return async (machine, payload) => {
    const program = await fleetctlOn(client, machine, remoteProgram(env));
    const r = await execOnSector(
      client,
      [program, "secret", "merge", "--json"],
      {
        on: machine,
        input: new Uint8Array(Buffer.from(JSON.stringify(payload), "utf8")),
        timeout: MERGE_SECONDS,
      },
    );
    if (r.timedOut) return { reason: "timed out" };
    if (r.code !== 0)
      return {
        reason:
          firstLine(r.stderr) || `fleetctl exited ${r.code ?? "abnormally"}`,
      };
    try {
      const j = JSON.parse(Buffer.from(r.stdout).toString("utf8")) as {
        payload?: unknown;
        conflicts?: unknown;
        unrecorded?: unknown;
      };
      return {
        payload: parsePayload(j.payload),
        conflicts: Array.isArray(j.conflicts) ? (j.conflicts as string[]) : [],
        unrecorded: Array.isArray(j.unrecorded)
          ? (j.unrecorded as string[])
          : [],
      };
    } catch {
      return { reason: "its fleetctl did not answer with a secret store" };
    }
  };
}

export interface ReplicateOptions extends SecretOptions {
  env?: Record<string, string | undefined>;
  /** How the store reaches other machines; default: their fleetctl through herdr-core. */
  send?: (client: HcClient) => SecretSender;
}

export interface ReplicateResult {
  /** The machines that took the store and answered with theirs. */
  shared: string[];
  unreached: { name: string; reason: string }[];
  /** Names held with different values somewhere; the newest set was kept. */
  conflicts: string[];
  /** Names that changed on this machine from what the others held. */
  changed: string[];
  /** `<name> on <machine>`: two values under one record, so nothing was replaced. */
  unrecorded: string[];
}

/**
 * Reconcile this machine's secret store with every connected machine: send it, merge each answer,
 * and send again to those that lack what was learned (two rounds at most). A machine that is not
 * connected is listed as unreached and catches up at the next reconcile.
 */
export async function replicateSecrets(
  client: HcClient,
  o: ReplicateOptions = {},
): Promise<ReplicateResult> {
  const homeDir = getFleetHome(o);
  const send = (o.send ?? ((c) => execSecretSender(c, o.env ?? process.env)))(
    client,
  );
  const self = await selfCore(client).catch(() => null);
  const { machines } = await listSectors(client);
  let removedIds = new Set<string>();
  try {
    removedIds = new Set(
      readRoster(o.fleetHome)
        .members.filter((m) => m.removed)
        .map((m) => m.id),
    );
  } catch {}
  const others = machines.filter(
    (m) => m.temporary !== true && !removedIds.has(m.id) && m.id !== self?.id,
  );
  const reachable = others.filter((m) => m.state === "connected");
  const unreached = others
    .filter((m) => m.state !== "connected")
    .map((m) => ({ name: m.name, reason: `it is ${m.state}` }));
  const shared = new Set<string>();
  const changed = new Set<string>();
  const conflicts = new Set<string>();
  const unrecorded = new Set<string>();
  const held = new Map<string, Record<string, number>>();
  let targets = reachable;
  for (let round = 0; round < 2 && targets.length > 0; round++) {
    const payload = await collectPayload(o);
    const answers = await Promise.all(
      targets.map((m) =>
        send(m.name, payload).catch((e) => ({
          reason: e instanceof Error ? e.message : String(e),
        })),
      ),
    );
    const next: typeof targets = [];
    let learned = false;
    for (let i = 0; i < targets.length; i++) {
      const m = targets[i] as (typeof targets)[number];
      const a = answers[i] as Awaited<ReturnType<SecretSender>>;
      if ("reason" in a) {
        if (!unreached.some((u) => u.name === m.name))
          unreached.push({ name: m.name, reason: a.reason });
        continue;
      }
      if (a.payload.test === true && !ownTestFleet(o)) {
        if (!unreached.some((u) => u.name === m.name))
          unreached.push({ name: m.name, reason: "it is a test fleet" });
        continue;
      }
      shared.add(m.name);
      for (const c of a.conflicts) conflicts.add(c);
      const out = await mergePayload(a.payload, o);
      for (const c of out.conflicts) conflicts.add(c);
      for (const c of [...out.unrecorded, ...(a.unrecorded ?? [])])
        unrecorded.add(`${c} on ${m.name}`);
      for (const c of out.changed) changed.add(c);
      if (out.changed.length > 0) learned = true;
      const names: Record<string, number> = {};
      for (const e of a.payload.entries)
        if (e.value !== undefined) names[e.record.name] = setMsOf(e.record);
      held.set(m.id, names);
      next.push(m);
    }
    targets = learned ? next : [];
  }
  const sync = readSecretsSync(homeDir);
  const peers = { ...sync.peers };
  const now = (o.clock ?? Date.now)();
  for (const m of others) {
    const names = held.get(m.id);
    const was = peers[m.id];
    // A machine not reached keeps what it last held; one never reached holds nothing yet. `at_ms` is
    // when what it holds last changed, so a sync that learns nothing new leaves the file as it was
    // (task P10.SS1.SH1.T236: the watcher's every-few-minutes sync rewrote the real fleet home).
    peers[m.id] =
      names === undefined
        ? { name: m.name, at_ms: was?.at_ms ?? 0, names: was?.names ?? {} }
        : {
            name: m.name,
            at_ms:
              was !== undefined &&
              JSON.stringify(was.names) === JSON.stringify(names)
                ? was.at_ms
                : now,
            names,
          };
  }
  const next = {
    ...sync,
    peers,
    ...(self === null ? {} : { self_id: self.id }),
  };
  if (JSON.stringify(next) !== JSON.stringify(sync))
    writeSecretsSync(homeDir, next);
  // What the other machines hold now may be newer than our last round told them: the last answers
  // already merged into this store, so the record is by what they sent; a second look at this store
  // against each is what `secret list` does.
  return {
    shared: [...shared].sort(),
    unreached,
    conflicts: [...conflicts].sort(),
    changed: [...changed].sort(),
    unrecorded: [...unrecorded].sort(),
  };
}

/** The lines a reconcile says; a clean one says nothing beyond who took the store. */
export function replicateLines(r: ReplicateResult): string[] {
  const lines: string[] = [];
  if (r.shared.length > 0)
    lines.push(`secrets: shared with ${r.shared.join(", ")}`);
  for (const n of r.conflicts)
    lines.push(
      `secrets: ${n} differed between machines; the newest set was kept`,
    );
  for (const n of r.unrecorded)
    lines.push(
      `secrets: ${n} holds another value: it changed without its record, so neither was replaced; set it again with: fleetctl secret set ${n.split(" ")[0]} -`,
    );
  for (const u of r.unreached)
    lines.push(
      `secrets: not reached: ${u.name}: ${u.reason} (it catches up when it is next reachable)`,
    );
  return lines;
}

// ---------------------------------------------------------------------------
// Pulling a missing value

/**
 * Fetch one value from a machine that has it (`secret merge` there, through herdr-core) and keep it
 * in this machine's store. Returns the machine it came from.
 */
export async function pullSecret(
  client: HcClient,
  name: string,
  o: ReplicateOptions & { from?: string } = {},
): Promise<string> {
  checkSecretName(name);
  const homeDir = getFleetHome(o);
  if (!readSecretRegistry(homeDir).some((r) => r.name === name))
    throw new Error(`no secret ${name} is listed here`);
  const { machines } = await listSectors(client);
  const candidates = machines.filter(
    (m) =>
      m.state === "connected" &&
      m.temporary !== true &&
      (o.from === undefined || m.name === o.from),
  );
  if (candidates.length === 0)
    throw new Error(
      o.from === undefined
        ? "no machine is connected"
        : `${o.from} is not a connected machine`,
    );
  // Asked as a sync asks, with nothing to merge: the answer says when the sender is a test fleet.
  const send = (o.send ?? ((c) => execSecretSender(c, o.env ?? process.env)))(
    client,
  );
  for (const m of candidates) {
    const a = await send(m.name, { entries: [], removed: {} }).catch(
      () => undefined,
    );
    if (a === undefined || "reason" in a) continue;
    if (a.payload.test === true && !ownTestFleet(o)) continue;
    const value = a.payload.entries.find((e) => e.record.name === name)?.value;
    if (value === undefined) continue;
    await backendOf(o).set(secretKey(name), value);
    return m.name;
  }
  throw new Error(
    `no connected machine has a value for ${name}${o.from === undefined ? "" : ` (asked ${o.from})`}`,
  );
}

// ---------------------------------------------------------------------------
// The command

export interface SecretCliOptions extends SecretCommandOptions {
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  env?: Record<string, string | undefined>;
  send?: (client: HcClient) => SecretSender;
  /** Never replicate after a change (the watcher and `sector sync` still do). */
  noSync?: boolean;
}

/** Run a reconcile against the core; a core that is not running is not an error: the watcher does it later. */
export async function replicateViaCore(
  o: SecretCliOptions,
): Promise<{ lines: string[]; ok: boolean }> {
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)({
      timeoutMs: 5000,
      ...o.connectOptions,
    });
    const client = createHcClient(session);
    await client.hello();
    const r = await replicateSecrets(client, {
      platform: o.platform,
      home: o.home,
      backend: o.backend,
      fleetHome: o.fleetHome,
      clock: o.now,
      env: o.env,
      send: o.send,
    });
    return { lines: replicateLines(r), ok: true };
  } catch (e) {
    if (e instanceof HcCoreNotRunningError)
      return {
        lines: [
          "secrets: saved here; the other machines get it when the watcher next syncs",
        ],
        ok: false,
      };
    return {
      lines: [
        `secrets: saved here but not shared yet (${e instanceof Error ? e.message : String(e)}); the watcher shares it at its next sync`,
      ],
      ok: false,
    };
  } finally {
    session?.close();
  }
}

const CHANGING = new Set(["set", "remove", "share", "unshare"]);

async function readAllStdin(): Promise<string> {
  return await Bun.stdin.text();
}

/**
 * `fleetctl secret ...`: the store's own commands, and after a change the replication of it to
 * every connected machine; plus `merge` (what another machine's reconcile runs here), `sync` and
 * `pull`.
 */
export async function runSecretCli(
  args: string[],
  o: SecretCliOptions,
): Promise<number> {
  const verb = args[0];
  const opts: SecretOptions = {
    platform: o.platform,
    home: o.home,
    backend: o.backend,
    fleetHome: o.fleetHome,
    clock: o.now,
  };
  if (verb === "merge") {
    if (args.length !== 2 || args[1] !== "--json") {
      o.err(
        "Usage: fleetctl secret merge --json  (reads a store on standard input)",
      );
      return 1;
    }
    let incoming: SecretPayload;
    try {
      incoming = parsePayload(JSON.parse(await (o.stdin ?? readAllStdin)()));
    } catch {
      o.err("fleetctl secret merge: standard input is not a secret store");
      return 1;
    }
    const outcome = await mergePayload(incoming, opts);
    o.out(
      JSON.stringify({
        payload: await collectPayload(opts),
        conflicts: outcome.conflicts,
        unrecorded: outcome.unrecorded,
        failed: outcome.failed,
      }),
    );
    return 0;
  }
  if (verb === "sync") {
    const json = args.includes("--json");
    if (args.slice(1).some((a) => a !== "--json")) {
      o.err("Usage: fleetctl secret sync [--json]");
      return 1;
    }
    const r = await replicateViaCore({ ...o, noSync: false });
    if (json) o.out(JSON.stringify({ lines: r.lines, ok: r.ok }));
    else
      for (const l of r.lines.length ? r.lines : ["secrets: nothing to share"])
        o.out(l);
    return r.ok ? 0 : 1;
  }
  if (verb === "pull") {
    const rest = args.slice(1);
    let from: string | undefined;
    const names: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--from") from = rest[++i];
      else if (a.startsWith("--from=")) from = a.slice(7);
      else names.push(a);
    }
    if (names.length !== 1 || (rest.includes("--from") && !from)) {
      o.err("Usage: fleetctl secret pull <name> [--from <machine>]");
      return 1;
    }
    let session: HcSession | undefined;
    try {
      session = await (o.connect ?? connectHc)({
        timeoutMs: 5000,
        ...o.connectOptions,
      });
      const client = createHcClient(session);
      await client.hello();
      const got = await pullSecret(client, names[0] as string, {
        ...opts,
        env: o.env,
        from,
        send: o.send,
      });
      o.out(`pulled ${names[0]} from ${got}`);
      return 0;
    } catch (e) {
      o.err(
        `fleetctl secret pull: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    } finally {
      session?.close();
    }
  }
  const reqCode = await runRequestVerb(args, opts, o);
  if (reqCode !== undefined) return reqCode;
  const code = await runSecretCommand(args, o);
  if (
    code === 0 &&
    verb !== undefined &&
    CHANGING.has(verb) &&
    o.noSync !== true &&
    // A test that hands in its own core opts in; the variable only keeps real cores out of tests.
    (o.connect !== undefined || process.env.FLEETCTL_NO_SECRET_SYNC !== "1")
  ) {
    const r = await replicateViaCore(o);
    for (const l of r.lines) o.out(l);
  }
  return code;
}

/** The names the fleet home lists with no value here: the line doctor prints for them. */
export function missingValuesLine(names: string[]): string | undefined {
  if (names.length === 0) return undefined;
  return `secrets: ${names.length} listed with no value on this machine (${names.join(", ")}); remove each with: fleetctl secret remove <name>, or pull its value from a machine that has it with: fleetctl secret pull <name>`;
}
