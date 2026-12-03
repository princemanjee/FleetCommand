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
// up when it is next reachable. Standard library only.

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { getFleetHome } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { HcRpcError } from "./herdr/client.ts";
import type { MachineView } from "./herdr/types.ts";

export const ROSTER_FILE = "fleet-members.json";

/** How one machine reaches a member: its core's target for it. */
export interface Reach {
  target: string;
  /** The target is a command (`hc machine add --via`), usable only where it was recorded. */
  via?: boolean;
  /** When this machine last recorded it. */
  at_ms: number;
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
}

export interface Roster {
  schema_version: 1;
  members: RosterMember[];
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
          };
    out.members.push({
      id: m.id,
      name: m.name,
      removed: m.removed === true,
      changed_ms: typeof m.changed_ms === "number" ? m.changed_ms : 0,
      changed_by: typeof m.changed_by === "string" ? m.changed_by : "",
      reach,
    });
  }
  return mergeRosters(emptyRoster(), out);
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
  return {
    id: a.id,
    name: win.name,
    removed: win.removed,
    changed_ms: win.changed_ms,
    changed_by: win.changed_by,
    reach,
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
  return { schema_version: 1, members };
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
  | { kind: "add"; id: string; name: string; target: string }
  | { kind: "rename"; id: string; from: string; to: string }
  | { kind: "rm"; id: string; name: string };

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
      continue;
    }
    if (names.has(m.name)) continue;
    const target = usableTargets(m, self.id)[0];
    if (target === undefined) continue;
    actions.push({ kind: "add", id: m.id, name: m.name, target });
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
  /** Why a waiting member is not added here. */
  why?: string;
}

export function memberRows(
  roster: Roster,
  self: SelfCore,
  machines: MachineView[],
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
    if (local !== undefined) {
      rows.push({
        name: m.name,
        id: m.id,
        how: "direct",
        state: local.state,
        target: local.target,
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
export async function applyRoster(
  client: HcClient,
  self: SelfCore,
  o: { fleetHome?: string; incoming?: Roster; now?: () => number } = {},
): Promise<ApplyResult> {
  const now = o.now ?? Date.now;
  const list = async () => (await client.call("machine.list", {})).machines;
  let machines = await list();
  let roster = observeCore(
    mergeRosters(readRoster(o.fleetHome), o.incoming ?? emptyRoster()),
    self,
    machines,
    now(),
  );
  const done: string[] = [];
  const failed: string[] = [];
  const actions = planActions(roster, self, machines);
  for (const a of actions) {
    try {
      if (a.kind === "add") {
        await client.call("machine.add", { name: a.name, target: a.target });
        done.push(`added ${a.name} (${a.target})`);
      } else if (a.kind === "rename") {
        await client.call("machine.rename", {
          machine: a.from,
          new_name: a.to,
        });
        done.push(`renamed ${a.from} to ${a.to}`);
      } else {
        await client.call("machine.rm", { machine: a.name });
        done.push(`removed ${a.name}`);
      }
    } catch (e) {
      if (
        a.kind === "add" &&
        e instanceof HcRpcError &&
        e.kind === "already_added"
      )
        continue;
      const what =
        a.kind === "add"
          ? `add ${a.name} (${a.target})`
          : a.kind === "rename"
            ? `rename ${a.from} to ${a.to}`
            : `remove ${a.name}`;
      failed.push(`could not ${what}: ${message(e)}`);
    }
  }
  if (actions.length > 0) {
    machines = await list();
    roster = observeCore(roster, self, machines, now());
  }
  roster = writeRoster(roster, o.fleetHome);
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
  o: { fleetHome?: string; now?: () => number; rounds?: number } = {},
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
