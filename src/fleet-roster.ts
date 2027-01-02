// Shared fleet membership (task P2.SS1.SH1.T65, decision D27). Each machine's herdr-core keeps its
// own list of machines, so a machine added on the Mac was never seen by the PC. Every machine now
// also keeps the fleet's member list, `fleet-members.json` in its fleet home, and the lists are
// merged whenever two machines talk:
//
//   - A member is keyed by its herdr-core id (the other core's permanent id), so the same machine
//     added under two names or addresses is one member, never two.
//   - Its name and whether it was removed are last-writer-wins on `changed_ms` (a tie goes to the
//     larger `changed_by`, then the larger name), so every machine settles on the same answer.
//     A removal is kept as a mark, so a machine that was offline cannot bring it back.
//   - `reach` holds each machine's own way of reaching the member (its core's target), keyed by
//     that machine's core id. A machine never changes the target its own core already uses. A
//     target only its reporter can use (127.0.0.1 and other loopback hosts, or a `via` command) is
//     never added elsewhere: the others list the member as reached through that machine.
//
// `applyRoster` brings this machine's core in line with the list (machine.add, machine.rename,
// machine.rm) and records what the core holds; `syncFleet` does that and then sends the list to
// every connected machine's own fleetctl (`fleetctl sector merge --json`, which merges, applies
// there and answers with its list; it never sends on, so nothing loops), for up to three rounds so
// that a machine added in one round is reached in the next. `fleetctl sector add|rm|rename` sync
// after their change; the watcher syncs every five minutes, so a machine that was offline catches
// up when it is next reachable.
//
// Bug B42: a machine's recorded address may not work from every machine (the Mac reaches the PC as
// PRINCE-Desktop.local, which the ROG laptop cannot resolve). So each machine also records its own
// network addresses in its member entry (`addresses`, written only by that machine), and a machine
// adding a member tries every address it is known by: each target other machines use, then the
// same user at each of the member's own addresses (those on this machine's network first). The
// first that herdr-core accepts is the one this core keeps and records. Standard library only.
//
// Tailscale (task P10.SS1.SH1.T64): a machine running Tailscale also records its Tailscale name
// and Tailscale address (`tailscale`, written only by that machine). Adding a member tries the
// name, then the address, after every home address. A member this core holds that has become
// unreachable at its home address is moved to the first of them that answers on ssh's port (and
// put back if herdr-core refuses). The address is kept too because a tailnet with MagicDNS turned
// off gives its machines names that do not resolve.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import {
  defaultFleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { HcRpcError } from "./herdr/client.ts";
import type { MachineView } from "./herdr/types.ts";
import {
  acceptHostKey,
  type HostKeyAnswer,
  type HostKeyState,
  hostKeyRefused,
  hostKeyState,
  sameHostKey,
} from "./host-key.ts";
import { readJoin } from "./livestore-health.ts";
import { tailnetPeer } from "./second-address.ts";
import { sshTargetProblem } from "./ssh-target.ts";
import {
  forgetKeyCommand,
  plainText,
  readTailnet,
  shownHost,
  shownName,
  type TailnetPeer,
  whyNotKnown,
  whyNotTrusted,
} from "./tailnet-trust.ts";
import { withTimeLimit } from "./time-limit.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const ROSTER_FILE = "fleet-members.json";

/** How one machine reaches a member: its core's target for it. */
export interface Reach {
  target: string;
  /** The target is a command (`hc machine add --via`), usable only where it was recorded. */
  via?: boolean;
  /** When this machine last recorded it. */
  at_ms: number;
  /** The target that did not answer: `target` is the Tailscale one used in its place, and this one is tried again. */
  instead_of?: string;
}

export interface RosterMember {
  /** The member's herdr-core id. */
  id: string;
  name: string;
  removed: boolean;
  /** When the name or the removal last changed (0: only seen, never changed by a command). */
  changed_ms: number;
  /** The machine (its name then) whose change this is. */
  changed_by: string;
  /** Each machine's own way of reaching it, keyed by that machine's core id. */
  reach: Record<string, Reach>;
  /** The member's own network addresses, as it last recorded them (only it writes them; B42). */
  addresses?: { list: string[]; at_ms: number };
  /** The member's Tailscale name and IPv4 address, as it last recorded them (only it writes them). */
  tailscale?: TailscaleRecord;
  /**
   * Its name in the live store, or null when it has not joined, as it last recorded it (only it writes it; task
   * P30.SS1.SH1.T37). Not there: its fleetctl is older than this record.
   */
  live_store?: { name: string | null; at_ms: number };
}

/** A machine that was away and is back (task P30.SS1.SH1.T37, src/fleet-presence.ts). */
export interface ReturnRecord {
  /** The machine's core id, and its name then. */
  id: string;
  name: string;
  /** Since when it was not connected. */
  since_ms: number;
  /** When it was last heard from; null when never. */
  heard_ms: number | null;
  /** When it was back. */
  at_ms: number;
  /** The machine that saw it. */
  by: string;
}
/** How many returns are kept, the newest. */
export const RETURNS_KEPT = 50;

/** A machine's own Tailscale name (MagicDNS) and Tailscale IPv4 address. */
export interface TailscaleSelf {
  name: string;
  ip?: string;
}
export interface TailscaleRecord extends TailscaleSelf {
  at_ms: number;
}

export interface Roster {
  schema_version: 1;
  members: RosterMember[];
  /**
   * Where every project's one plan lives (task P10.SS1.SH1.T92): the name every machine knows the plan home by, set by
   * `fleetctl plan home <sector>` (empty when cleared), last-writer-wins like a member's name. A real machine with no
   * plan home of its own takes it at its next roster sync, so a new machine gets it by default; a container or sandbox
   * on a machine never does.
   */
  plan_home?: PlanHomeRecord;
  /** The machines that came back, oldest first, each return once (the newest RETURNS_KEPT). */
  returns?: ReturnRecord[];
}

export interface PlanHomeRecord {
  name: string;
  changed_ms: number;
  changed_by: string;
}

/** This machine's core: its permanent id and its own name. */
export interface SelfCore {
  id: string;
  name: string;
}

export function emptyRoster(): Roster {
  return { schema_version: 1, members: [] };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** A roster from JSON, keeping only well-formed members; anything else is an empty roster. */
export function parseRoster(raw: unknown): Roster {
  const out = emptyRoster();
  if (!isObject(raw) || !Array.isArray(raw.members)) return out;
  for (const m of raw.members) {
    if (!isObject(m)) continue;
    if (typeof m.id !== "string" || m.id === "") continue;
    if (typeof m.name !== "string" || m.name === "") continue;
    const reach: Record<string, Reach> = {};
    if (isObject(m.reach))
      for (const [k, r] of Object.entries(m.reach))
        if (isObject(r) && typeof r.target === "string" && r.target !== "")
          reach[k] = {
            target: r.target,
            ...(r.via === true ? { via: true } : {}),
            at_ms: typeof r.at_ms === "number" ? r.at_ms : 0,
            ...(typeof r.instead_of === "string" && r.instead_of !== ""
              ? { instead_of: r.instead_of }
              : {}),
          };
    const a = m.addresses;
    const list =
      isObject(a) && Array.isArray(a.list)
        ? a.list.filter((x): x is string => typeof x === "string" && x !== "")
        : [];
    const ts = m.tailscale;
    const tsName =
      isObject(ts) && typeof ts.name === "string" ? ts.name.trim() : "";
    const ls = m.live_store;
    out.members.push({
      id: m.id,
      name: m.name,
      removed: m.removed === true,
      changed_ms: typeof m.changed_ms === "number" ? m.changed_ms : 0,
      changed_by: typeof m.changed_by === "string" ? m.changed_by : "",
      reach,
      ...(isObject(a) && list.length > 0
        ? {
            addresses: {
              list,
              at_ms: typeof a.at_ms === "number" ? a.at_ms : 0,
            },
          }
        : {}),
      ...(isObject(ts) && tsName !== ""
        ? {
            tailscale: {
              name: tsName,
              ...(typeof ts.ip === "string" && ts.ip !== ""
                ? { ip: ts.ip }
                : {}),
              at_ms: typeof ts.at_ms === "number" ? ts.at_ms : 0,
            },
          }
        : {}),
      ...(isObject(ls) && (ls.name === null || typeof ls.name === "string")
        ? {
            live_store: {
              name: ls.name,
              at_ms: typeof ls.at_ms === "number" ? ls.at_ms : 0,
            },
          }
        : {}),
    });
  }
  if (Array.isArray(raw.returns))
    out.returns = raw.returns.flatMap((x): ReturnRecord[] =>
      isObject(x) &&
      typeof x.id === "string" &&
      typeof x.name === "string" &&
      typeof x.since_ms === "number" &&
      typeof x.at_ms === "number"
        ? [
            {
              id: x.id,
              name: x.name,
              since_ms: x.since_ms,
              heard_ms: typeof x.heard_ms === "number" ? x.heard_ms : null,
              at_ms: x.at_ms,
              by: typeof x.by === "string" ? x.by : "",
            },
          ]
        : [],
    );
  const ph = raw.plan_home;
  if (isObject(ph) && typeof ph.name === "string")
    out.plan_home = {
      name: ph.name,
      changed_ms: typeof ph.changed_ms === "number" ? ph.changed_ms : 0,
      changed_by: typeof ph.changed_by === "string" ? ph.changed_by : "",
    };
  return mergeRosters(emptyRoster(), out);
}

/** The newer of two plan home records: later `changed_ms`, then the larger `changed_by`, then the larger name. */
function newerPlanHome(
  a: PlanHomeRecord | undefined,
  b: PlanHomeRecord | undefined,
): PlanHomeRecord | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (a.changed_ms !== b.changed_ms) return a.changed_ms > b.changed_ms ? a : b;
  if (a.changed_by !== b.changed_by) return a.changed_by > b.changed_by ? a : b;
  return a.name >= b.name ? a : b;
}

/** Whether `a`'s name and removal win over `b`'s. */
function newer(a: RosterMember, b: RosterMember): boolean {
  if (a.changed_ms !== b.changed_ms) return a.changed_ms > b.changed_ms;
  if (a.changed_by !== b.changed_by) return a.changed_by > b.changed_by;
  if (a.removed !== b.removed) return a.removed;
  return a.name > b.name;
}

export function mergeMember(a: RosterMember, b: RosterMember): RosterMember {
  const win = newer(b, a) ? b : a;
  const reach: Record<string, Reach> = { ...a.reach };
  for (const [k, r] of Object.entries(b.reach)) {
    const have = reach[k];
    if (have === undefined || r.at_ms > have.at_ms) reach[k] = r;
  }
  const addresses =
    b.addresses !== undefined &&
    (a.addresses === undefined || b.addresses.at_ms > a.addresses.at_ms)
      ? b.addresses
      : a.addresses;
  const tailscale =
    b.tailscale !== undefined &&
    (a.tailscale === undefined || b.tailscale.at_ms > a.tailscale.at_ms)
      ? b.tailscale
      : a.tailscale;
  const live_store =
    b.live_store !== undefined &&
    (a.live_store === undefined || b.live_store.at_ms > a.live_store.at_ms)
      ? b.live_store
      : a.live_store;
  return {
    id: a.id,
    name: win.name,
    removed: win.removed,
    changed_ms: win.changed_ms,
    changed_by: win.changed_by,
    reach,
    ...(addresses === undefined ? {} : { addresses }),
    ...(tailscale === undefined ? {} : { tailscale }),
    ...(live_store === undefined ? {} : { live_store }),
  };
}

/**
 * The returns of both lists, each once. Several machines see one return, each at its own moment: a record that says the
 * machine was away since before it was back in an earlier record is that same return, and the earlier one stays.
 */
export function mergeReturns(
  a: readonly ReturnRecord[] = [],
  b: readonly ReturnRecord[] = [],
): ReturnRecord[] {
  const out: ReturnRecord[] = [];
  const tie = (x: ReturnRecord) => `${x.id} ${x.by} ${x.since_ms}`;
  for (const r of [...a, ...b].sort(
    (x, y) => x.at_ms - y.at_ms || (tie(x) < tie(y) ? -1 : 1),
  ))
    if (!out.some((k) => k.id === r.id && r.since_ms <= k.at_ms)) out.push(r);
  return out.slice(-RETURNS_KEPT);
}

/** Record this machine's name in the live store, null when it has not joined; only a change is written. */
export function noteLiveStore(
  roster: Roster,
  self: SelfCore,
  name: string | null,
  now: number,
): Roster {
  const me = roster.members.find((m) => m.id === self.id);
  if (me === undefined || me.live_store?.name === name) return roster;
  return {
    ...roster,
    members: roster.members.map((m) =>
      m === me ? { ...m, live_store: { name, at_ms: now } } : m,
    ),
  };
}

/** Both lists in one: the same answer whichever order they come in. */
export function mergeRosters(a: Roster, b: Roster): Roster {
  const byId = new Map<string, RosterMember>();
  for (const m of [...a.members, ...b.members]) {
    const have = byId.get(m.id);
    byId.set(m.id, have === undefined ? m : mergeMember(have, m));
  }
  const members = [...byId.values()].sort((x, y) =>
    x.name === y.name ? (x.id < y.id ? -1 : 1) : x.name < y.name ? -1 : 1,
  );
  const plan_home = newerPlanHome(a.plan_home, b.plan_home);
  const returns = mergeReturns(a.returns, b.returns);
  return {
    schema_version: 1,
    members,
    ...(plan_home === undefined ? {} : { plan_home }),
    ...(returns.length === 0 ? {} : { returns }),
  };
}

/**
 * Whether this machine is a container or sandbox on another machine (task P10.SS1.SH1.T92): every other machine that
 * reaches it does so through a loopback address or a `via` command (the fc-* boxes on the Mac). Unknown (nobody
 * reaches it yet) counts as hosted, so a plan home is only taken once a real machine reaches this one.
 */
export function hostedSelf(roster: Roster, selfId: string): boolean {
  const me = roster.members.find((m) => m.id === selfId);
  const others = Object.entries(me?.reach ?? {}).filter(([k]) => k !== selfId);
  return others.length === 0 || others.every(([, r]) => onlyFromReporter(r));
}

/**
 * Take the fleet's plan home when this machine has none of its own (task P10.SS1.SH1.T92). Returns the name taken, or
 * undefined when nothing changed: a home already set here, none in the roster, a cleared one, or a hosted machine.
 */
export function adoptPlanHome(
  roster: Roster,
  selfId: string,
  fleetHome?: string,
): string | undefined {
  const name = roster.plan_home?.name ?? "";
  if (name === "" || hostedSelf(roster, selfId)) return undefined;
  const home = getFleetHome({ fleetHome });
  const settings = readFleetSettings(home) ?? defaultFleetSettings();
  if (settings.plan_home_sector !== undefined) return undefined;
  settings.plan_home_sector = name;
  writeFleetSettings(home, settings);
  return name;
}

export function sameRoster(a: Roster, b: Roster): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The host part of an ssh target: `ssh://u@h:p`, `u@h:p`, `u@[::1]:p`, `h`. */
export function targetHost(target: string): string {
  let t = target.trim().replace(/^ssh:\/\//i, "");
  const at = t.lastIndexOf("@");
  if (at >= 0) t = t.slice(at + 1);
  if (t.startsWith("["))
    return t.slice(1, t.indexOf("]") < 0 ? undefined : t.indexOf("]"));
  const colons = t.split(":").length - 1;
  if (colons === 1) t = t.slice(0, t.indexOf(":"));
  return t.toLowerCase();
}

/** A target only the machine that recorded it can use: a loopback host or a `via` command. */
export function onlyFromReporter(r: Pick<Reach, "target" | "via">): boolean {
  if (r.via === true) return true;
  const h = targetHost(r.target);
  return (
    h === "localhost" ||
    h === "::1" ||
    h === "0:0:0:0:0:0:0:1" ||
    /^127\.\d+\.\d+\.\d+$/.test(h)
  );
}

function member(r: Roster, id: string): RosterMember | undefined {
  return r.members.find((m) => m.id === id);
}

/**
 * The roster with what this core holds recorded: each machine it lists (temporary sandboxes left
 * out) becomes a member if it is not one, and this machine's way of reaching it is noted. This
 * machine is a member too. A member is only seen here (`changed_ms` 0, this machine's own entry
 * -1), so a name a command gave, or a removal, is never undone by it.
 */
export function observeCore(
  roster: Roster,
  self: SelfCore,
  machines: MachineView[],
  now: number,
): Roster {
  const seen: RosterMember[] = [
    {
      id: self.id,
      name: self.name,
      removed: false,
      changed_ms: -1,
      changed_by: self.name,
      reach: {},
    },
  ];
  for (const m of machines) {
    if (m.temporary === true || m.id === "" || m.id === self.id) continue;
    const have = member(roster, m.id)?.reach[self.id];
    const via = m.via === true;
    const same =
      have !== undefined &&
      have.target === m.target &&
      (have.via === true) === via;
    seen.push({
      id: m.id,
      name: m.name,
      removed: false,
      changed_ms: 0,
      changed_by: self.name,
      reach: {
        [self.id]: same
          ? have
          : { target: m.target, ...(via ? { via: true } : {}), at_ms: now },
      },
    });
  }
  return mergeRosters(roster, { schema_version: 1, members: seen });
}

/** A change a command made: a machine added (or added again), renamed or removed. */
export function recordChange(
  roster: Roster,
  change: { id: string; name: string; removed: boolean },
  by: string,
  now: number,
): Roster {
  const have = member(roster, change.id);
  const changed: RosterMember = {
    id: change.id,
    name: change.name,
    removed: change.removed,
    changed_ms: Math.max(now, (have?.changed_ms ?? 0) + 1),
    changed_by: by,
    reach: {},
  };
  return mergeRosters(roster, { schema_version: 1, members: [changed] });
}

export type RosterAction =
  | { kind: "add"; id: string; name: string; targets: string[] }
  | { kind: "rename"; id: string; from: string; to: string }
  | { kind: "rm"; id: string; name: string }
  /** An unreachable member moved to the first of `to` that answers (`from` is put back if refused). */
  | { kind: "move"; id: string; name: string; from: string; to: string[] }
  /** A member reached by Tailscale goes back to `to`, its first target, once that answers. */
  | { kind: "back"; id: string; name: string; from: string; to: string };

/** The targets other machines recorded that this one can use too, best first. */
export function usableTargets(m: RosterMember, selfId: string): string[] {
  return Object.entries(m.reach)
    .filter(([k, r]) => k !== selfId && !onlyFromReporter(r))
    .map(([, r]) => r)
    .sort((a, b) => {
      // A full user@host is a better guess than a Host alias from another machine's ssh config.
      const ua = a.target.includes("@") ? 1 : 0;
      const ub = b.target.includes("@") ? 1 : 0;
      return ua !== ub ? ub - ua : b.at_ms - a.at_ms;
    })
    .map((r) => r.target)
    .filter((t, i, all) => all.indexOf(t) === i);
}

/** `target` with its host replaced by `host`, keeping `ssh://`, the user and the port. */
export function withHost(target: string, host: string): string | undefined {
  const t = target.trim();
  const scheme = /^ssh:\/\//i.exec(t)?.[0] ?? "";
  let rest = t.slice(scheme.length);
  const at = rest.lastIndexOf("@");
  if (at < 0) return undefined;
  const user = rest.slice(0, at + 1);
  rest = rest.slice(at + 1);
  let tail = "";
  if (rest.startsWith("[")) {
    const close = rest.indexOf("]");
    tail = close < 0 ? "" : rest.slice(close + 1);
  } else {
    const colons = rest.split(":").length - 1;
    if (colons > 1) return undefined;
    if (colons === 1) tail = rest.slice(rest.indexOf(":"));
  }
  const h = host.includes(":") ? `[${host}]` : host;
  return `${scheme}${user}${h}${tail}`;
}

/** Whether two IPv4 addresses share their first three parts (the usual home network). */
function sameNetwork(a: string, b: string): boolean {
  const pa = a.split(".");
  const pb = b.split(".");
  return (
    pa.length === 4 &&
    pb.length === 4 &&
    pa.slice(0, 3).join(".") === pb.slice(0, 3).join(".")
  );
}

/** At most this many guesses built from a member's own addresses. */
const MAX_ADDRESS_GUESSES = 4;

/**
 * Every address to try for a member from this machine, best first (B42): the targets other
 * machines use, then each of those users at the member's own addresses, the addresses on this
 * machine's network (`own`) first. A target already tried is not repeated.
 */
export function candidateTargets(
  m: RosterMember,
  selfId: string,
  own: string[] = [],
): string[] {
  const usable = usableTargets(m, selfId);
  const addrs = (m.addresses?.list ?? []).filter(
    (a) => !onlyFromReporter({ target: a }),
  );
  const near = (a: string) => own.some((o) => sameNetwork(a, o));
  const ordered = [
    ...addrs.filter((a) => near(a)),
    ...addrs.filter((a) => !near(a)),
  ];
  const guesses: string[] = [];
  for (const a of ordered)
    for (const t of usable) {
      const g = withHost(t, a);
      if (g !== undefined) guesses.push(g);
    }
  // Its Tailscale name and address last: the fallback when no home address answers.
  const tailnet = tailscaleHosts(m).flatMap((h) =>
    usable
      .map((t) => withHost(t, h))
      .filter((g): g is string => g !== undefined),
  );
  return [
    ...usable,
    ...guesses.slice(0, MAX_ADDRESS_GUESSES),
    ...tailnet,
  ].filter((t, i, all) => all.indexOf(t) === i);
}

/** A member's Tailscale name, then its Tailscale address. */
function tailscaleHosts(m: RosterMember): string[] {
  const t = m.tailscale;
  if (t === undefined) return [];
  return t.ip === undefined ? [t.name] : [t.name, t.ip];
}

/**
 * Where a member this core holds may be moved, best first: its Tailscale name and address, when
 * the core says it is unreachable where it is and it is not already reached by one of them.
 */
export function tailscaleTargets(
  m: RosterMember,
  local: MachineView,
): string[] {
  if (local.via === true || !notAnswering(local)) return [];
  const hosts = tailscaleHosts(m);
  const now = targetHost(local.target);
  if (hosts.some((h) => h.toLowerCase() === now)) return [];
  return hosts
    .map((h) => withHost(local.target, h))
    .filter((t): t is string => t !== undefined);
}

/** herdr-core gave up on it, or has been dialling it for a minute. */
function notAnswering(m: MachineView): boolean {
  return (
    m.state === "unreachable" ||
    (m.state === "connecting" &&
      typeof m.since_ms === "number" &&
      Date.now() - m.since_ms > 60_000)
  );
}

/** The port an ssh target dials: its `:port`, else 22. */
export function targetPort(target: string): number {
  const t = target.trim().replace(/^ssh:\/\//i, "");
  const rest = t.slice(t.lastIndexOf("@") + 1);
  const m = rest.startsWith("[")
    ? /^\[[^\]]*\]:(\d+)$/.exec(rest)
    : /^[^:]*:(\d+)$/.exec(rest);
  return m ? Number(m[1]) : 22;
}

/** The `tailscale` program: through PATH, then where its installers put it. */
function tailscaleProgram(): string | undefined {
  const known =
    process.platform === "win32"
      ? ["C:\\Program Files\\Tailscale\\tailscale.exe"]
      : process.platform === "darwin"
        ? [
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/usr/local/bin/tailscale",
            "/opt/homebrew/bin/tailscale",
          ]
        : ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  for (const dir of (process.env.PATH ?? "").split(
    process.platform === "win32" ? ";" : ":",
  )) {
    if (dir === "") continue;
    for (const name of process.platform === "win32"
      ? ["tailscale.exe"]
      : ["tailscale"]) {
      const f = join(dir, name);
      if (existsSync(f)) return f;
    }
  }
  return known.find((f) => existsSync(f));
}

/**
 * This machine's Tailscale name and IPv4 address from `tailscale status --json` output (Self.DNSName
 * without its dot, the first IPv4 of Self.TailscaleIPs), when Tailscale is running.
 */
export function parseTailscaleSelf(stdout: string): TailscaleSelf | undefined {
  try {
    const s = JSON.parse(stdout) as {
      BackendState?: string;
      Self?: { DNSName?: string; TailscaleIPs?: unknown };
    };
    if (s.BackendState !== "Running") return undefined;
    const name = String(s.Self?.DNSName ?? "")
      .trim()
      .replace(/\.$/, "")
      .toLowerCase();
    if (name === "") return undefined;
    const ips: unknown[] = Array.isArray(s.Self?.TailscaleIPs)
      ? s.Self.TailscaleIPs
      : [];
    const ip = ips.find(
      (x): x is string =>
        typeof x === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(x),
    );
    return ip === undefined ? { name } : { name, ip };
  } catch {
    return undefined;
  }
}

/** `tailscale status --json` of this machine, or undefined when Tailscale is not installed or does not answer. */
function tailscaleStatus(): string | undefined {
  const program = tailscaleProgram();
  if (program === undefined) return undefined;
  try {
    const r = spawnSync(program, ["status", "--json"], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    return r.status === 0 ? r.stdout : undefined;
  } catch {
    return undefined;
  }
}

/** This account's own plain machines, as this machine's Tailscale lists them now. */
export function localPeers(): TailscalePeer[] {
  return parseTailscalePeers(tailscaleStatus() ?? "");
}

/**
 * The list with, for a member that recorded no Tailscale address, the one of the peer with its name: for planning
 * only, since only a member writes its own record.
 */
function withPeers(
  roster: Roster,
  machines: MachineView[],
  selfId: string,
  peers: () => TailscalePeer[],
): Roster {
  return {
    ...roster,
    members: roster.members.map((m) => {
      if (m.id === selfId || m.removed || m.tailscale !== undefined) return m;
      const local = machines.find((x) => x.id === m.id);
      if (local !== undefined && !notAnswering(local)) return m;
      const p = tailnetPeer([m.name, local?.host ?? ""], peers());
      if (p === undefined || p.name === "") return m;
      const ip = p.ips.find((x) => !x.includes(":"));
      return {
        ...m,
        tailscale: {
          name: p.name,
          ...(ip === undefined ? {} : { ip }),
          at_ms: 0,
        },
      };
    }),
  };
}

/** This machine's Tailscale name and address, or undefined when Tailscale is not installed or not running. */
export function localTailscale(): TailscaleSelf | undefined {
  const status = tailscaleStatus();
  return status === undefined ? undefined : parseTailscaleSelf(status);
}

/** Another machine of the tailnet as this machine's own Tailscale lists it: its name and its addresses, lower case. */
export interface TailscalePeer {
  name: string;
  ips: string[];
}

/**
 * This account's own plain machines in `tailscale status --json` output; none when Tailscale is not running. A machine
 * of another account, one shared in, a tagged one or an exit node is on the tailnet but is not a fleet member's (third
 * review of task P30.SS1.SH1.T69): the rules, and their words, are in src/tailnet-trust.ts.
 */
export function parseTailscalePeers(stdout: string): TailscalePeer[] {
  return ownPeers(readTailnet(stdout));
}

function ownPeers(peers: TailnetPeer[] | undefined): TailscalePeer[] {
  return (peers ?? [])
    .filter((p) => p.stops.length === 0)
    .map(({ name, ips }) => ({ name, ips }));
}

/**
 * Whether `host` has the form of a Tailscale name or address: a name under `.ts.net`, an IPv4 address in
 * 100.64.0.0/10, or an IPv6 address in fd7a:115c:a1e0::/48. Nothing else is one, whatever a member list calls it.
 */
export function tailscaleHost(host: string): boolean {
  const h = host.toLowerCase();
  if (/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+ts\.net$/.test(h)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4 !== null) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
    ];
    return a === 100 && b >= 64 && b <= 127 && c <= 255 && d <= 255;
  }
  return /^fd7a:115c:a1e0:[0-9a-f:]*$/.test(h) && net.isIPv6(h);
}

/** Whether `host` takes a connection on `port` within `ms`. */
export function canDial(
  host: string,
  port: number,
  ms: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), ms);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** The roster with this machine's Tailscale name and address recorded; unchanged when the same or unknown. */
export function noteTailscale(
  roster: Roster,
  self: SelfCore,
  ts: TailscaleSelf | undefined,
  now: number,
): Roster {
  if (ts === undefined || ts.name === "") return roster;
  const have = member(roster, self.id)?.tailscale;
  if (have !== undefined && have.name === ts.name && have.ip === ts.ip)
    return roster;
  return mergeRosters(roster, {
    schema_version: 1,
    members: [
      {
        id: self.id,
        name: self.name,
        removed: false,
        changed_ms: -1,
        changed_by: self.name,
        reach: {},
        tailscale: {
          name: ts.name,
          ...(ts.ip === undefined ? {} : { ip: ts.ip }),
          at_ms: Math.max(now, (have?.at_ms ?? 0) + 1),
        },
      },
    ],
  });
}

/** This machine's own network addresses that others may dial: IPv4, not loopback or link-local. */
export function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces()))
    for (const n of list ?? [])
      if (
        n.family === "IPv4" &&
        !n.internal &&
        !n.address.startsWith("169.254.")
      )
        out.push(n.address);
  return [...new Set(out)].sort();
}

/** The roster with this machine's own addresses recorded; unchanged when they are the same. */
export function noteAddresses(
  roster: Roster,
  self: SelfCore,
  addresses: string[],
  now: number,
): Roster {
  const list = [...new Set(addresses)].sort();
  if (list.length === 0) return roster;
  const have = member(roster, self.id)?.addresses;
  if (have !== undefined && have.list.join(",") === list.join(","))
    return roster;
  return mergeRosters(roster, {
    schema_version: 1,
    members: [
      {
        id: self.id,
        name: self.name,
        removed: false,
        changed_ms: -1,
        changed_by: self.name,
        reach: {},
        addresses: {
          list,
          at_ms: Math.max(now, (have?.at_ms ?? 0) + 1),
        },
      },
    ],
  });
}

/** The machines that reach a member by a target only they can use, by name. */
export function relaysFor(
  roster: Roster,
  m: RosterMember,
  selfId: string,
): string[] {
  const out: string[] = [];
  for (const [k, r] of Object.entries(m.reach)) {
    if (k === selfId || !onlyFromReporter(r)) continue;
    const relay = member(roster, k);
    if (relay !== undefined && !relay.removed) out.push(relay.name);
  }
  return out.sort();
}

/** What this core must do to match the roster. */
export function planActions(
  roster: Roster,
  self: SelfCore,
  machines: MachineView[],
  own: string[] = [],
): RosterAction[] {
  const actions: RosterAction[] = [];
  const names = new Set(machines.map((m) => m.name));
  for (const m of roster.members) {
    if (m.id === self.id) continue;
    const local = machines.find((x) => x.id === m.id);
    if (m.removed) {
      if (local !== undefined)
        actions.push({ kind: "rm", id: m.id, name: local.name });
      continue;
    }
    if (local !== undefined) {
      if (local.name !== m.name && !names.has(m.name)) {
        actions.push({
          kind: "rename",
          id: m.id,
          from: local.name,
          to: m.name,
        });
        names.delete(local.name);
        names.add(m.name);
      }
      const to = tailscaleTargets(m, local);
      if (to.length > 0)
        actions.push({
          kind: "move",
          id: m.id,
          name: local.name,
          from: local.target,
          to,
        });
      const first = m.reach[self.id]?.instead_of;
      if (to.length === 0 && first !== undefined)
        actions.push({
          kind: "back",
          id: m.id,
          name: local.name,
          from: local.target,
          to: first,
        });
      continue;
    }
    if (names.has(m.name)) continue;
    const targets = candidateTargets(m, self.id, own);
    if (targets.length === 0) continue;
    actions.push({ kind: "add", id: m.id, name: m.name, targets });
    names.add(m.name);
  }
  return actions;
}

/** One member as `fleetctl sector ls` shows it. */
export interface MemberRow {
  name: string;
  id: string;
  /** this_machine, direct (in this core), through (reached through another machine), waiting (not added here yet). */
  how: "this_machine" | "direct" | "through" | "waiting";
  /** The core's state for a direct member. */
  state?: string;
  /** This core's target (direct), or the relay's (through), or the target to try (waiting). */
  target?: string;
  /** The machine it is reached through. */
  through?: string;
  /** This core reaches it at its Tailscale address, because its own did not answer. */
  by_tailscale?: true;
  /** Why a waiting member is not added here, or a direct one that is not connected was not reached another way. */
  why?: string;
}

export function memberRows(
  roster: Roster,
  self: SelfCore,
  machines: MachineView[],
  failures: AddFailures = {},
): MemberRow[] {
  const rows: MemberRow[] = [];
  const names = new Set(machines.map((m) => m.name));
  for (const m of roster.members) {
    if (m.removed) continue;
    if (m.id === self.id) {
      rows.push({ name: m.name, id: m.id, how: "this_machine" });
      continue;
    }
    const local = machines.find((x) => x.id === m.id);
    const said = failures[m.id];
    if (local !== undefined) {
      rows.push({
        name: m.name,
        id: m.id,
        how: "direct",
        state: local.state,
        target: local.target,
        ...(m.reach[self.id]?.instead_of === undefined
          ? {}
          : { by_tailscale: true as const }),
        ...(local.state === "connected" || said?.say === undefined
          ? {}
          : { why: said.say }),
      });
      continue;
    }
    const relays = relaysFor(roster, m, self.id);
    const relay = relays.find((r) => names.has(r)) ?? relays[0];
    if (relay !== undefined && usableTargets(m, self.id).length === 0) {
      const relayMember = roster.members.find((x) => x.name === relay);
      rows.push({
        name: m.name,
        id: m.id,
        how: "through",
        through: relay,
        target:
          relayMember === undefined
            ? undefined
            : m.reach[relayMember.id]?.target,
      });
      continue;
    }
    const target = usableTargets(m, self.id)[0];
    rows.push({
      name: m.name,
      id: m.id,
      how: "waiting",
      ...(target === undefined ? {} : { target }),
      why: names.has(m.name)
        ? `another machine here is already called ${m.name}`
        : target === undefined
          ? "no machine has recorded a way to reach it"
          : said !== undefined
            ? `${said.say === undefined ? "" : `${said.say} What was tried: `}could not add it here: ${said.why} (${new Date(said.at_ms).toISOString()}); the next sync tries again`
            : "not added here yet: the next sync tries again",
    });
  }
  // A machine this core holds that the roster has not caught up with yet still shows.
  for (const x of machines)
    if (
      x.temporary !== true &&
      x.id !== self.id &&
      !roster.members.some((m) => m.id === x.id)
    )
      rows.push({
        name: x.name,
        id: x.id,
        how: "direct",
        state: x.state,
        target: x.target,
      });
  // One row per member name (B43): a machine shared through D30 can show up as a roster entry
  // reached through another machine and as this core's own direct machine. Keep the best-placed row.
  const rank: Record<MemberRow["how"], number> = {
    this_machine: 0,
    direct: 1,
    through: 2,
    waiting: 3,
  };
  const best = new Map<string, MemberRow>();
  for (const r of rows) {
    const cur = best.get(r.name);
    if (cur === undefined || rank[r.how] < rank[cur.how]) best.set(r.name, r);
  }
  return [...best.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

export function rosterPath(fleetHome?: string): string {
  return join(getFleetHome({ fleetHome }), ROSTER_FILE);
}

/** This machine's roster; empty when there is none or it cannot be read. */
export function readRoster(fleetHome?: string): Roster {
  try {
    return parseRoster(JSON.parse(readFileSync(rosterPath(fleetHome), "utf8")));
  } catch {
    return emptyRoster();
  }
}

/**
 * Save the roster merged with what is on disk now, so two syncs at once lose nothing; replaced by
 * an atomic rename. Returns what was written.
 */
export function writeRoster(roster: Roster, fleetHome?: string): Roster {
  const file = rosterPath(fleetHome);
  mkdirSync(getFleetHome({ fleetHome }), { recursive: true });
  const merged = mergeRosters(readRoster(fleetHome), roster);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, `${JSON.stringify(merged, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  return merged;
}

/** Why this core could not add a member, kept so `fleet ls` says it instead of a guess. */
export const ADD_FAILURES_FILE = "fleet-member-failures.json";
/** `why`: what each address said. `say`: in plain words, which rule or changed key stopped it and what to do. */
export type AddFailures = Record<
  string,
  { why: string; at_ms: number; say?: string }
>;

export function addFailuresPath(fleetHome?: string): string {
  return join(getFleetHome({ fleetHome }), ADD_FAILURES_FILE);
}

/** The last reason each member could not be added here; empty when none or unreadable. */
export function readAddFailures(fleetHome?: string): AddFailures {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(addFailuresPath(fleetHome), "utf8"),
    );
    const out: AddFailures = {};
    if (isObject(raw))
      for (const [id, v] of Object.entries(raw))
        if (isObject(v) && typeof v.why === "string")
          out[id] = {
            why: v.why,
            at_ms: typeof v.at_ms === "number" ? v.at_ms : 0,
            ...(typeof v.say === "string" ? { say: v.say } : {}),
          };
    return out;
  } catch {
    return {};
  }
}

/** Save the failures (a file that would be empty is removed). Best effort: a failed write loses only the note. */
export function writeAddFailures(
  failures: AddFailures,
  fleetHome?: string,
): void {
  try {
    const file = addFailuresPath(fleetHome);
    if (Object.keys(failures).length === 0) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(getFleetHome({ fleetHome }), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    refuseRealWrite(tmp, "the real fleet home");
    writeFileSync(tmp, `${JSON.stringify(failures, null, 2)}\n`);
    renameSync(tmp, file);
  } catch {}
}

/** This core's id and name, or null when the core does not say (an old core or a test's fake). */
export async function selfCore(client: HcClient): Promise<SelfCore | null> {
  try {
    const s = await client.call("server.status", {});
    const core = s?.core;
    if (core && typeof core.id === "string" && core.id !== "")
      return { id: core.id, name: core.name || core.id };
  } catch {}
  return null;
}

export interface ApplyResult {
  roster: Roster;
  machines: MachineView[];
  /** What was changed in this core, as lines. */
  done: string[];
  /** What could not be changed, as lines. */
  failed: string[];
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Merge `incoming` into this machine's roster, bring this core in line with it, record what the
 * core then holds, and save. Touches only this core and this fleet home.
 */
export interface ApplyOptions {
  fleetHome?: string;
  incoming?: Roster;
  now?: () => number;
  /** This machine's own network addresses (default: read from its network interfaces). */
  addresses?: () => string[];
  /** How long one machine.add may take before the next address is tried (default 60 s). */
  addTimeoutMs?: number;
  /** This machine's Tailscale name and address (default: asked of `tailscale status`). */
  tailscale?: () => TailscaleSelf | undefined;
  /** Whether a host answers on a port (default: a TCP connect, 3 s). */
  dial?: (host: string, port: number) => Promise<boolean>;
  /** This machine's name in the live store, null when it has not joined (default: its join record). */
  liveStore?: () => string | null;
  /**
   * Record the ssh host key of a member's Tailscale target that herdr-core refused for its key (task
   * P10.SS1.SH1.T186); true when it was recorded (default: ssh with accept-new).
   */
  learnHostKey?: (target: string) => Promise<HostKeyAnswer>;
  /**
   * Look at the key held for a target, recording nothing (default: ssh with strict checking). Asked of every
   * trusted Tailscale address of a member before a key is recorded at one: a changed one stops them all.
   */
  checkHostKey?: (target: string) => Promise<HostKeyState>;
  /**
   * The peers this machine's own Tailscale lists (default: asked of `tailscale status`, only when an add is
   * refused for its host key): a key is recorded only at a name or address listed here for that member.
   */
  tailscalePeers?: () => TailscalePeer[];
  /**
   * Whether the key that answers at a Tailscale target is the one already held for the member's first address
   * (default: ssh with strict checking under that address's entry).
   */
  sameHostKey?: typeof sameHostKey;
  /** What `tailscale status --json` prints here (default: asked of it, at the same moment and once a sync). */
  tailscaleStatus?: () => string | undefined;
}

/** How long one machine.add may take: herdr-core dials the machine over ssh before it answers. */
export const ADD_TIMEOUT_MS = 60_000;

/** Which targets may have their host key recorded, and how (task P10.SS1.SH1.T186). */
interface HostKeys {
  trusted: (target: string) => boolean;
  learn: (target: string) => Promise<HostKeyAnswer>;
  /** The member's trusted Tailscale hosts, and a look at the key held for one that records nothing. */
  hosts: () => string[];
  check: (target: string) => Promise<HostKeyState>;
  /** The trusted target whose recorded key has changed, once one was found: no other address is tried after it. */
  changed?: string;
  /** The other targets (a home address) whose recorded key has changed: said, and the next address is tried. */
  changedAt: string[];
  /** Why the member is not trusted at a Tailscale target that was refused for its key; undefined for any other. */
  untrusted: (target: string) => string | undefined;
  /** Whether Tailscale here is off or cannot be read, so that no rule can be named. */
  noReason: () => boolean;
  /** The first target that was refused for its key and is not trusted. */
  refusedAt?: string;
  /** The plain words for the member's page and fleetctl. */
  say: string[];
  /** Whether the key that answers at a target is one already known for the member at an address of its own. */
  vouched?: (target: string) => Promise<"same" | "differs" | "unknown">;
  /** A Tailscale host found only by the member's name: nothing is recorded there unless the key is vouched for. */
  byName?: (target: string) => boolean;
}

/** The key that answers at `target`, compared with those held for `homes`; one that matches settles it. */
async function vouch(
  target: string,
  homes: string[],
  same: typeof sameHostKey,
): Promise<"same" | "differs" | "unknown"> {
  let differs = false;
  for (const home of homes) {
    const port = targetPort(home);
    const host = targetHost(home);
    const key = await same(target, port === 22 ? host : `[${host}]:${port}`);
    if (key === "same") return "same";
    differs ||= key === "differs";
  }
  return differs ? "differs" : "unknown";
}

/** The member's targets that are not Tailscale ones: the addresses its key is already known at. */
function homeTargets(m: RosterMember | undefined): string[] {
  if (m === undefined) return [];
  const targets = Object.values(m.reach)
    .filter((r) => !onlyFromReporter(r))
    .flatMap((r) => [r.target, r.instead_of ?? r.target]);
  return [...new Set([...targets, ...(m.addresses?.list ?? [])])].filter(
    (t) => !tailscaleHost(targetHost(t)),
  );
}

/**
 * The hosts of a member whose key may be recorded, while this machine is on the tailnet. The member list is
 * shared, so what it calls the member's Tailscale name and address is another machine's word (review of task
 * P30.SS1.SH1.T69): a host counts only when it has the form of a Tailscale name or address and this machine's own
 * Tailscale lists it for the one peer the record names (by its name, else by its address).
 */
export function trustedTailscaleHosts(
  m: RosterMember | undefined,
  peers: TailscalePeer[],
): string[] {
  if (m === undefined) return [];
  const said = tailscaleHosts(m).map((h) => h.toLowerCase());
  const [name, ip] = said;
  const peer =
    peers.find((p) => p.name !== "" && p.name === name) ??
    (ip === undefined ? undefined : peers.find((p) => p.ips.includes(ip)));
  if (peer === undefined) return [];
  const listed = [peer.name, ...peer.ips];
  return said.filter((h) => tailscaleHost(h) && listed.includes(h));
}

function hostKeysFor(
  m: RosterMember | undefined,
  onTailnet: boolean,
  peers: () => TailscalePeer[],
  tailnet: () => TailnetPeer[] | undefined,
  learn: (target: string) => Promise<HostKeyAnswer>,
  check: (target: string) => Promise<HostKeyState>,
): HostKeys {
  // Asked only when an add is refused for its host key, and then once.
  let found: string[] | undefined;
  const hosts = () => {
    if (!onTailnet) return [];
    found ??= trustedTailscaleHosts(m, peers());
    return found;
  };
  return {
    trusted: (t) => hosts().includes(targetHost(t)),
    hosts,
    learn,
    check,
    changedAt: [],
    untrusted: (t) => {
      if (m === undefined || !onTailnet || hosts().length > 0) return undefined;
      const said = tailscaleHosts(m).map((h) => h.toLowerCase());
      const host = targetHost(t);
      if (!said.includes(host) || !tailscaleHost(host)) return undefined;
      const all = tailnet();
      return all === undefined
        ? undefined
        : whyNotTrusted(m.name, said, all, t);
    },
    noReason: () => !onTailnet || tailnet() === undefined,
    say: [],
  };
}

/** With no rule and no changed key to name, a refusal while Tailscale here is off or unreadable says just that. */
function sayNotKnown(name: string, keys: HostKeys): void {
  if (keys.refusedAt !== undefined && keys.say.length === 0 && keys.noReason())
    keys.say.push(whyNotKnown(name, keys.refusedAt));
}

/** What to do about a key that changed at `target`. */
function changedKeyWords(name: string, target: string): string {
  const forget = forgetKeyCommand(target);
  return `if ${shownName(name)} was set up again, take the old key off with ${forget ?? "ssh-keygen -R and its address"} and run fleetctl sector sync`;
}

/**
 * One machine.add. Refused only for its host key at a trusted (Tailscale) target, the key is
 * recorded and the add tried once more. Refused for it anywhere else, nothing is recorded, and why goes into `keys`:
 * the rule that stopped a Tailscale address, or that the key held for the address has changed.
 */
async function addAt(
  client: HcClient,
  name: string,
  target: string,
  ms: number,
  keys: HostKeys,
): Promise<void> {
  // The list is shared: herdr-core's ssh is never given an address it could read as an option.
  const problem = sshTargetProblem(target);
  if (problem !== undefined)
    throw new Error(`cannot be used as an ssh destination: ${problem}`);
  const add = () =>
    withTimeLimit(
      client.call("machine.add", { name, target }),
      ms,
      `herdr-core adding ${shownName(name)} at ${target}`,
    );
  try {
    await add();
  } catch (e) {
    if (
      (e instanceof HcRpcError && e.kind === "already_added") ||
      !hostKeyRefused(message(e))
    )
      throw e;
    if (!keys.trusted(target) && keys.byName?.(target)) {
      if (
        (await keys.vouched?.(target)) === "same" &&
        (await keys.learn(target)) === true
      ) {
        await add();
        return;
      }
      throw e;
    }
    if (!keys.trusted(target)) {
      keys.refusedAt ??= target;
      const rule = keys.untrusted(target);
      if (rule !== undefined && keys.say.length === 0) keys.say.push(rule);
      if ((await keys.check(target)) !== "changed") throw e;
      keys.changedAt.push(target);
      throw new Error(
        `${message(e)} (the host key recorded for ${shownHost(targetHost(target))} has changed)`,
      );
    } else {
      // A key held for this machine at any of its Tailscale addresses that differs from the one that answers
      // stops them all: recording a fresh one here would pass over that in silence. Looked at before anything is
      // recorded, at every such address; the member is then given up for this sync, with the reason.
      const stop = (host: string): never => {
        keys.changed = withHost(target, host) ?? host;
        throw new Error(
          `${message(e)} (the host key recorded for ${shownHost(host)} has changed)`,
        );
      };
      let held = false;
      for (const host of keys.hosts()) {
        const at = withHost(target, host);
        const key = at === undefined ? "unreached" : await keys.check(at);
        if (key === "changed") stop(host);
        if (key === "held" && host === targetHost(target)) held = true;
      }
      // The key that answers is held already (another sync recorded it a moment ago): there is nothing to record, so
      // ssh is not run to log in there.
      if (!held && (await keys.vouched?.(target)) === "differs")
        stop(targetHost(target));
      const answer = held || (await keys.learn(target));
      if (answer === true) {
        await add();
        return;
      }
      if (answer === "changed") stop(targetHost(target));
    }
    throw e;
  }
}

/**
 * Add a member by the first of its addresses herdr-core accepts (B42). Returns the target that
 * worked, `null` when it was already added, or throws with what each address said.
 */
async function addByFirstThatWorks(
  client: HcClient,
  name: string,
  targets: string[],
  ms: number,
  keys: HostKeys,
): Promise<string | null> {
  const tried: string[] = [];
  for (const target of targets) {
    try {
      await addAt(client, name, target, ms, keys);
      return target;
    } catch (e) {
      if (e instanceof HcRpcError && e.kind === "already_added") return null;
      tried.push(`${target}: ${message(e)}`);
      if (keys.changed !== undefined) {
        keys.say = [
          `The ssh key recorded here for ${shownName(name)} at ${shownHost(targetHost(keys.changed))} is not the one that answers there now, so no other address of ${shownName(name)} was tried: ${changedKeyWords(name, keys.changed)}.`,
        ];
        break;
      }
    }
  }
  keys.say.unshift(
    ...keys.changedAt.map(
      (t) =>
        `The ssh key recorded here for ${shownHost(targetHost(t))} is not the one that answers there now: ${changedKeyWords(name, t)}. If it was not, another machine has that address here, and the key is right as it is.`,
    ),
  );
  sayNotKnown(name, keys);
  throw new Error(
    tried.length === 1 ? (tried[0] as string) : `tried ${tried.join("; ")}`,
  );
}

/** Said after an add that worked elsewhere: a home address of the member answers with another key than the one held. */
function changedNote(keys: HostKeys): string {
  if (keys.changedAt.length === 0) return "";
  const hosts = keys.changedAt
    .map((t) => shownHost(targetHost(t)))
    .join(" and ");
  return `; the host key recorded for ${hosts} has changed: another machine may have that address here`;
}

export async function applyRoster(
  client: HcClient,
  self: SelfCore,
  o: ApplyOptions = {},
): Promise<ApplyResult> {
  const now = o.now ?? Date.now;
  const own = (o.addresses ?? localAddresses)();
  const list = async () => (await client.call("machine.list", {})).machines;
  let machines = await list();
  let roster = noteAddresses(
    observeCore(
      mergeRosters(readRoster(o.fleetHome), o.incoming ?? emptyRoster()),
      self,
      machines,
      now(),
    ),
    self,
    own,
    now(),
  );
  const tailnet = (o.tailscale ?? localTailscale)();
  roster = noteTailscale(roster, self, tailnet, now());
  const joined = () => readJoin(getFleetHome({ fleetHome: o.fleetHome }));
  roster = noteLiveStore(
    roster,
    self,
    (o.liveStore ?? (() => joined()?.machine ?? null))(),
    now(),
  );
  const learn = o.learnHostKey ?? ((t: string) => acceptHostKey(t));
  let listed: TailscalePeer[] | undefined;
  let read: { peers: TailnetPeer[] | undefined } | undefined;
  const tailnetPeers = () => {
    // Stand-in peers without a stand-in status: this machine's real Tailscale is not asked.
    if (o.tailscaleStatus === undefined && o.tailscalePeers !== undefined)
      return undefined;
    read ??= {
      peers: readTailnet((o.tailscaleStatus ?? tailscaleStatus)() ?? ""),
    };
    return read.peers;
  };
  const peers = () => {
    listed ??= o.tailscalePeers?.() ?? ownPeers(tailnetPeers());
    return listed;
  };
  const planning =
    tailnet === undefined
      ? roster
      : withPeers(roster, machines, self.id, peers);
  // Stand-in ssh for the key check or the recording means this machine's own is not asked here either.
  const same: typeof sameHostKey =
    o.sameHostKey ??
    (o.checkHostKey === undefined && o.learnHostKey === undefined
      ? sameHostKey
      : async () => "unknown");
  const keysOf = (id: string): HostKeys => {
    const recorded = member(roster, id);
    const named = member(planning, id);
    return {
      ...hostKeysFor(
        recorded,
        tailnet !== undefined,
        peers,
        tailnetPeers,
        learn,
        o.checkHostKey ?? ((t: string) => hostKeyState(t)),
      ),
      vouched: (t) => vouch(t, homeTargets(recorded), same),
      byName: (t) =>
        recorded?.tailscale === undefined &&
        named !== undefined &&
        tailscaleHosts(named).includes(targetHost(t)),
    };
  };
  const done: string[] = [];
  const failed: string[] = [];
  const actions = planActions(planning, self, machines, own);
  const dial = o.dial ?? ((h: string, p: number) => canDial(h, p, 3000));
  /** The first target each member's Tailscale one stands in for, noted once the core holds it. */
  const standing = new Map<string, string>();
  const noted = readAddFailures(o.fleetHome);
  const failures: AddFailures = { ...noted };
  for (const a of actions) {
    const keys = keysOf(a.id);
    try {
      if (a.kind === "add") {
        const used = await addByFirstThatWorks(
          client,
          a.name,
          a.targets,
          o.addTimeoutMs ?? ADD_TIMEOUT_MS,
          keys,
        );
        delete failures[a.id];
        const mine = member(roster, a.id);
        const first =
          mine === undefined ? undefined : usableTargets(mine, self.id)[0];
        if (
          used !== null &&
          first !== undefined &&
          keys.hosts().includes(targetHost(used)) &&
          !keys.hosts().includes(targetHost(first))
        )
          standing.set(a.id, first);
        if (used !== null)
          done.push(`added ${plainText(a.name)} (${used})${changedNote(keys)}`);
      } else if (a.kind === "move") {
        delete failures[a.id];
        // Only to a Tailscale name or address that answers: a machine that is off stays as it is.
        let to: string | undefined;
        for (const t of a.to)
          if (await dial(targetHost(t), targetPort(t))) {
            to = t;
            break;
          }
        if (to === undefined) continue;
        // Looked at before the member is taken out of the core: only a key already known for it is gone to.
        // Elsewhere nothing is recorded: herdr-core's own ssh goes only where it already holds the key.
        let key: "same" | "differs" | "unknown" = "same";
        let held = true;
        if (keys.trusted(to) || keys.byName?.(to)) {
          key = await vouch(to, [a.from], same);
          held = (await keys.check(to)) === "held";
          if (key === "unknown" && held) key = "same";
        }
        if (key === "same" && !held && (await keys.learn(to)) !== true)
          key = "unknown";
        if (key !== "same") {
          keys.say.push(
            key === "differs"
              ? `The ssh key that answers at ${shownHost(targetHost(to))} is not the one recorded here for ${shownName(a.name)}, so it was not gone to.`
              : `No ssh key already known for ${shownName(a.name)} could be compared with the one at ${shownHost(targetHost(to))}, so it was not gone to.`,
          );
          throw new Error(`${to}: its host key was not accepted`);
        }
        const ms = o.addTimeoutMs ?? ADD_TIMEOUT_MS;
        await client.call("machine.rm", { machine: a.name });
        try {
          await addAt(client, a.name, to, ms, keys);
          standing.set(a.id, a.from);
          done.push(
            `${plainText(a.name)} did not answer at ${a.from}: reached by Tailscale (${to})`,
          );
        } catch (e) {
          await withTimeLimit(
            client.call("machine.add", { name: a.name, target: a.from }),
            ms,
            `herdr-core adding ${a.name} back at ${a.from}`,
          ).catch(() => {});
          const changed = keys.changed ?? keys.changedAt[0];
          if (changed !== undefined)
            keys.say.unshift(
              `The ssh key recorded here for ${shownName(a.name)} at ${shownHost(targetHost(changed))} is not the one that answers there now: ${changedKeyWords(a.name, changed)}.`,
            );
          sayNotKnown(a.name, keys);
          throw new Error(`${to}: ${message(e)} (kept ${a.from})`);
        }
      } else if (a.kind === "back") {
        if (!(await dial(targetHost(a.to), targetPort(a.to)))) continue;
        if ((await keys.check(a.to)) !== "held") continue;
        const add = (target: string) =>
          withTimeLimit(
            client.call("machine.add", { name: a.name, target }),
            o.addTimeoutMs ?? ADD_TIMEOUT_MS,
            `herdr-core adding ${shownName(a.name)} at ${target}`,
          );
        await client.call("machine.rm", { machine: a.name });
        try {
          await add(a.to);
        } catch (e) {
          await add(a.from).catch(() => {});
          throw e;
        }
        done.push(`${plainText(a.name)} answers at ${a.to} again`);
      } else if (a.kind === "rename") {
        await client.call("machine.rename", {
          machine: a.from,
          new_name: a.to,
        });
        done.push(`renamed ${plainText(a.from)} to ${plainText(a.to)}`);
      } else {
        await client.call("machine.rm", { machine: a.name });
        done.push(`removed ${plainText(a.name)}`);
      }
    } catch (e) {
      const what =
        a.kind === "add"
          ? `add ${shownName(a.name)}`
          : a.kind === "rename"
            ? `rename ${a.from} to ${a.to}`
            : a.kind === "move"
              ? `reach ${shownName(a.name)} through Tailscale`
              : a.kind === "back"
                ? `move ${shownName(a.name)} back to its first address`
                : `remove ${a.name}`;
      const say = keys.say.join(" ");
      // What an address said holds the address, which is another machine's word.
      const why = plainText(message(e));
      failed.push(
        `could not ${what}: ${say === "" ? why : `${why.replace(/\.+$/, "")}. ${say}`}`,
      );
      if (a.kind === "add" || (a.kind === "move" && say !== ""))
        failures[a.id] = {
          why,
          at_ms: now(),
          ...(say === "" ? {} : { say }),
        };
    }
  }
  // A member the roster no longer lists, or one this core is connected to, has nothing left to explain.
  for (const id of Object.keys(failures))
    if (
      !roster.members.some((m) => m.id === id && !m.removed) ||
      machines.some((m) => m.id === id && m.state === "connected")
    )
      delete failures[id];
  if (JSON.stringify(failures) !== JSON.stringify(noted))
    writeAddFailures(failures, o.fleetHome);
  if (actions.length > 0) {
    machines = await list();
    roster = observeCore(roster, self, machines, now());
    for (const [id, first] of standing) {
      const r = member(roster, id)?.reach[self.id];
      if (r !== undefined && r.target !== first) r.instead_of = first;
    }
  }
  roster = writeRoster(roster, o.fleetHome);
  try {
    const took = adoptPlanHome(roster, self.id, o.fleetHome);
    if (took !== undefined) done.push(`plan home set to ${took} (the fleet's)`);
  } catch (e) {
    failed.push(`could not set the plan home: ${message(e)}`);
  }
  return { roster, machines, done, failed };
}

/** How the roster reaches another machine's fleetctl; tests pass a stand-in. */
export type RosterSender = (
  machine: string,
  roster: Roster,
) => Promise<{ roster: Roster } | { reason: string }>;

export interface SyncResult {
  roster: Roster;
  machines: MachineView[];
  done: string[];
  failed: string[];
  /** The machines that took the roster and answered with theirs. */
  shared: string[];
  /** The machines that could not be reached, with why. */
  unreached: { name: string; reason: string }[];
}

/**
 * Apply the roster here, then send it to every connected machine and merge what each answers,
 * up to three rounds (a machine added in one round is reached in the next), stopping as soon as
 * a round brings nothing new.
 */
export async function syncFleet(
  client: HcClient,
  self: SelfCore,
  send: RosterSender,
  o: Omit<ApplyOptions, "incoming"> & { rounds?: number } = {},
): Promise<SyncResult> {
  const done: string[] = [];
  const failed: string[] = [];
  const shared = new Set<string>();
  let unreached: { name: string; reason: string }[] = [];
  let incoming: Roster | undefined;
  let applied = await applyRoster(client, self, { ...o, incoming });
  done.push(...applied.done);
  failed.push(...applied.failed);
  for (let round = 0; round < (o.rounds ?? 3); round++) {
    const removed = new Set(
      applied.roster.members.filter((m) => m.removed).map((m) => m.id),
    );
    const targets = applied.machines.filter(
      (m) =>
        m.state === "connected" && m.temporary !== true && !removed.has(m.id),
    );
    const answers = await Promise.all(
      targets.map((m) =>
        send(m.name, applied.roster).catch((e) => ({ reason: message(e) })),
      ),
    );
    unreached = applied.machines
      .filter(
        (m) =>
          m.state !== "connected" && m.temporary !== true && !removed.has(m.id),
      )
      .map((m) => ({ name: m.name, reason: `it is ${m.state}` }));
    incoming = emptyRoster();
    targets.forEach((m, i) => {
      const a = answers[i] as Awaited<ReturnType<RosterSender>>;
      if ("roster" in a) {
        shared.add(m.name);
        incoming = mergeRosters(incoming as Roster, a.roster);
      } else unreached.push({ name: m.name, reason: a.reason });
    });
    const before = applied.roster;
    const beforeNames = applied.machines.map((m) => m.id).join(",");
    applied = await applyRoster(client, self, { ...o, incoming });
    done.push(...applied.done);
    failed.push(...applied.failed);
    if (
      sameRoster(before, applied.roster) &&
      beforeNames === applied.machines.map((m) => m.id).join(",")
    )
      break;
  }
  return {
    roster: applied.roster,
    machines: applied.machines,
    done,
    failed,
    shared: [...shared].sort(),
    unreached,
  };
}
