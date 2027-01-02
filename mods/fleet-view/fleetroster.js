// Every machine of the fleet is listed, on every page that lists machines (task P30.SS1.SH1.T37).
//
// The owner, 24 Dec 2026: "i want the interface to show all machines that are on the fleet regardless of online status". The
// PC listed nine and the ROG ten: with a live store joined the rows were the machines that had put a value into it, and the
// ROG had not joined. The fleet's member list (`fleet-members.json`, src/fleet-roster.ts) says which machines there are; the
// store only adds values to a row. A member that is not connected stays, with when it was last heard from
// (`fleet-presence.json`, kept by the watcher, src/fleet-presence.ts), until `fleetctl sector rm` takes it off.
//
// Pure functions of the two files and what the window knows. No imports but the module registry: they run under Bun too.

const arr = (x) => (Array.isArray(x) ? x : []);
const obj = (x) => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
/** A machine's name as the store's keys write it, in lower case: how the names of the two are compared. */
export const nameKey = (s) => String(s ?? "").replace(/\.local$/i, "").replace(/[^A-Za-z0-9_-]/g, "_").toLowerCase();

/** The watcher writes its look twice a minute; an older one says nothing of who is connected now. */
export const PRESENCE_FRESH_MS = 90000;
/** A return older than this is in the Ship's Log and raises no notice (a window opened the day after). */
export const NEWS_MS = 10 * 60 * 1000;
export const NOT_JOINED = "not joined to the live store";
export const BY_TAILSCALE = "reached by Tailscale";

const loopback = (target) => {
  let t = String(target ?? "").trim().replace(/^ssh:\/\//i, "");
  t = t.slice(t.lastIndexOf("@") + 1);
  return /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)(:\d+)?$/i.test(t);
};
const parse = (text) => { try { return obj(JSON.parse(text)); } catch { return {}; } };

/**
 * The files as one: { members: [{ name, key, joined, hosted, via, trouble }], gone, presence, returns, stamp }, or null when there
 * is no member list. `joined`: whether it said it is in the live store (null: it did not say). `hosted`: only the machine it
 * runs on reaches it (a container), named by `via`. `trouble`: why this machine does not trust it, or that its ssh key
 * changed, and what to do (`say` in `fleet-member-failures.json`, src/fleet-roster.ts; task P30.SS1.SH1.T78). `gone`: the names `sector rm` took off. A machine set up anew under its
 * old name is in the list twice and is one member here.
 */
export function readFleet(membersText, presenceText, failuresText = null) {
  const list = arr(parse(membersText).members).filter((m) => m && typeof m.name === "string" && m.name);
  if (!list.length) return null;
  const nameOf = new Map(list.map((m) => [m.id, m.name]));
  const failures = parse(failuresText);
  // This machine's own entry in each member's reach says whether it goes there by Tailscale (task P32.SS1.SH2.T72).
  const selfName = parse(presenceText).self?.name;
  const selfIds = list.filter((m) => selfName && nameKey(m.name) === nameKey(selfName)).map((m) => m.id);
  const by = new Map();
  const gone = new Set();
  for (const m of list) {
    const key = nameKey(m.name);
    if (m.removed === true) { gone.add(key); continue; }
    const reach = Object.entries(obj(m.reach)).filter(([k]) => k !== m.id);
    const only = ([, r]) => r?.via === true || loopback(r?.target);
    const hosted = reach.length > 0 && reach.every(only);
    const said = m.live_store ? { at: num(m.live_store.at_ms) ?? 0, joined: m.live_store.name != null } : null;
    const had = by.get(key);
    const row = had ?? { name: m.name, key, ids: [], joined: null, saidAt: -1, hosted, via: null };
    row.ids.push(m.id);
    if (selfIds.some((id) => m.reach?.[id]?.instead_of)) row.byTailscale = true;
    const say = obj(failures[m.id]).say;
    if (typeof say === "string" && say) row.trouble = say;
    row.hosted = row.hosted && hosted;
    if (hosted) row.via ??= nameOf.get((reach.find(([, r]) => r?.via !== true) ?? reach[0])[0]) ?? null;
    if (said && said.at > row.saidAt) { row.joined = said.joined; row.saidAt = said.at; }
    by.set(key, row);
  }
  for (const key of by.keys()) gone.delete(key);
  const p = parse(presenceText);
  const peers = new Map();
  for (const x of Object.values(obj(p.members))) {
    const key = nameKey(x?.name), had = peers.get(key);
    peers.set(key, { connected: Boolean(x?.connected || had?.connected), heard: Math.max(num(x?.heard_ms) ?? 0, had?.heard ?? 0) || null });
  }
  const returns = arr(parse(membersText).returns).filter((r) => r && r.id && r.name && num(r.at_ms) && num(r.since_ms) != null);
  const members = [...by.values()].map(({ saidAt, ...m }) => m);
  const presence = num(p.at_ms) ? { at: p.at_ms, self: p.self?.name ? nameKey(p.self.name) : null, peers } : null;
  // What a page draws of it: the time of each look is left out, or an idle window would draw twice a minute.
  const stamp = JSON.stringify([members, [...gone], [...peers].map(([k, x]) => [k, x.connected, x.connected ? 0 : x.heard]), presence?.self ?? null, returns]);
  return { members, gone, presence, returns, stamp };
}

/**
 * Whether this machine is connected to a member now: { connected: true | false | null (not known yet), heard }.
 * `core`: what the window's own read of the terminal core says, a Map of nameKey -> { connected, at }, or null when not read.
 */
export function linkOf(member, fleet, { core = null, now }) {
  const peer = fleet.presence?.peers.get(member.key), mine = core?.get(member.key);
  const heard = Math.max(peer?.heard ?? 0, mine?.at ?? 0) || null;
  if (mine) return { connected: mine.connected, heard };
  if (peer && now - fleet.presence.at < PRESENCE_FRESH_MS) return { connected: peer.connected, heard };
  // Neither lists it: this machine does not reach it (a container behind another machine, or one not added here yet).
  return { connected: core || (fleet.presence && now - fleet.presence.at < PRESENCE_FRESH_MS) ? false : null, heard };
}

/**
 * The machine rows with every member of the fleet among them, and without the ones taken off. `rows`: what the live store or
 * this machine's own reads gave, whose word on a row stays. ctx: { here (names of this machine), core, now, heardText(ms),
 * store: a Set of the nameKeys the live store has a value of, or null where no store is in use or that is not known,
 * joined: whether this machine joined it }.
 */
export function completeRows(rows, fleet, ctx) {
  if (!fleet) return rows;
  const here = hereKeys(fleet, ctx);
  const isHere = (m) => m.here || here.has(nameKey(m.name)) || (m.label && here.has(nameKey(m.label)));
  const out = rows.filter((m) => isHere(m) || !fleet.gone.has(nameKey(m.name)));
  const have = new Map();
  for (const m of out) for (const n of [m.name, m.label]) if (n) have.set(nameKey(n), m);
  const hereRow = out.find(isHere);
  for (const mb of fleet.members) {
    const mine = here.has(mb.key);
    const at = out.indexOf(mine ? hereRow : have.get(mb.key));
    const outside = mine ? Boolean(ctx.store) && ctx.joined === false : notInStore(mb, ctx);
    const note = { ...(outside ? { unjoined: true } : {}), ...(!mine && mb.byTailscale ? { byTailscale: true } : {}), ...(!mine && mb.trouble && linkOf(mb, fleet, ctx).connected !== true ? { trouble: mb.trouble } : {}) };
    if (at >= 0) {
      const m = out[at];
      // The store's own row says whether it was heard from (`online`); a row of this machine's own reads does not say it.
      const link = mine || typeof m.online === "boolean" || m.via ? null : linkOf(mb, fleet, ctx);
      out[at] = { ...m, ...note, ...(link?.connected === false ? { ...away(link, ctx), desc: `Not connected · ${ctx.heardText(link.heard)}` } : {}) };
      if (mine) out[at].here = true;
      continue;
    }
    const base = { name: mb.name, host: mb.name, user: "", port: 0, sudo: false, os: "", herdr: true, label: mb.name, hostedBox: mb.hosted, ...note };
    if (mine) { out.push({ ...base, desc: "This machine: you are on it", local: true, here: true, state: "here", online: true }); continue; }
    const link = linkOf(mb, fleet, ctx);
    const row = { ...base, local: false, here: false };
    if (link.connected === false) out.push({ ...row, ...away(link, ctx), desc: `Not connected · ${ctx.heardText(link.heard)}` });
    else if (link.connected) out.push({ ...row, state: "connected", online: true, desc: `Terminal core machine · connected${outside ? ` · ${NOT_JOINED}` : ""}` });
    else out.push({ ...row, state: "unknown", desc: "Terminal core machine · checking" });
  }
  return out;
}
const away = (link, ctx) => ({ online: false, unheard: true, state: ctx.heardText(link.heard) });
const hereKeys = (fleet, ctx) => new Set([...arr(ctx.here).filter(Boolean).map(nameKey), ...(fleet.presence?.self ? [fleet.presence.self] : [])]);
/** Said of a member only where a live store is in use: it said so itself, or the store has nothing of it. */
const notInStore = (mb, ctx) => Boolean(ctx.store) && (mb.joined === false || (mb.joined === null && !ctx.store.has(mb.key)));

const missing = (names, fleet, ctx) => {
  const here = hereKeys(fleet, ctx), have = new Set(names.map(nameKey));
  return fleet.members.filter((m) => !here.has(m.key) && !have.has(m.key));
};
const isGone = (name, fleet) => name !== "local" && fleet.gone.has(nameKey(name));

/** The fleet listing (`fleet ls`'s shape) with every member: one with no values here is named with why. */
export function completeListing(listing, fleet, ctx) {
  if (!fleet) return listing;
  const fleets = arr(listing?.fleets).filter((f) => !isGone(f?.name, fleet));
  const unreachable = arr(listing?.unreachable).filter((f) => !isGone(f?.name, fleet));
  for (const m of missing([...fleets, ...unreachable].map((f) => f.name), fleet, ctx)) {
    const link = linkOf(m, fleet, ctx);
    unreachable.push({ name: m.name, ...(m.hosted ? { hosted: true } : {}), reason: link.connected ? NOT_JOINED : ctx.heardText(link.heard) });
  }
  return { ...listing, fleets, unreachable };
}

/** The topology's fleets with every member: one with no values here is a line of its own that says why. */
export function completeTopology(fleets, fleet, ctx) {
  if (!fleet) return fleets;
  const out = arr(fleets).filter((f) => !isGone(f?.name, fleet));
  for (const m of missing(out.map((f) => f.name), fleet, ctx)) {
    const link = linkOf(m, fleet, ctx);
    const counts = { spacedocks: 0, ships: 0, captains: 0, commanders: 0, fighters: 0 };
    out.push({ name: m.name, reachable: Boolean(link.connected), spacedocks: [], counts,
      ...(link.connected ? { note: notInStore(m, ctx) ? `connected · ${NOT_JOINED}, so its spacedocks are not known here` : "connected · its spacedocks are not known here" }
        : { unheard: true, reason: ctx.heardText(link.heard) }) });
  }
  return out;
}

// ------------------------------------------------------------------------------------------- a machine that is back

/** How long a machine was away: "3 min", "2 h 5 min", "3 days 4 h". */
export function spanText(ms) {
  const min = Math.max(1, Math.round(ms / 60000)), h = Math.floor(min / 60), d = Math.floor(h / 24);
  if (d) return `${d} day${d === 1 ? "" : "s"}${h % 24 ? ` ${h % 24} h` : ""}`;
  return h ? `${h} h${min % 60 ? ` ${min % 60} min` : ""}` : `${min} min`;
}
const awayFor = (r) => spanText(r.at_ms - (r.heard_ms ?? r.since_ms));

/**
 * The returns to tell now, and what was told: { news, seen }. `seen`: { <machine id>: when it was back }, kept with the
 * window, or null in a window that never looked (it tells nothing of before). Each machine that saw a return has its own
 * moment for it: one that says the machine was away since before the return already told is that return.
 */
export function returnNews(returns, seen, now) {
  const next = { ...(seen ?? {}) };
  const news = [];
  for (const r of arr(returns)) {
    if (r.since_ms <= (next[r.id] ?? -Infinity)) continue;
    next[r.id] = r.at_ms;
    if (seen && now - r.at_ms < NEWS_MS) news.push(r);
  }
  return { news, seen: next };
}

/** The notice of the machines that are back. It asks nothing of the owner. */
export function returnNotice(news) {
  if (news.length === 1) return { title: `${news[0].name} is online again`, body: `It was away for ${awayFor(news[0])}.` };
  return { title: `${news.length} machines are online again`, body: news.map((r) => `${r.name} (away for ${awayFor(r)})`).join(", ") };
}

/** The returns as lines of the Ship's Log. `shows(name)`: whether the fleet chosen there shows that machine. */
export function returnLines(returns, shows = () => true) {
  return arr(returns).filter((r) => shows(r.name)).map((r) => ({
    id: `return:${r.id}:${r.since_ms}`, ts: new Date(r.at_ms).toISOString(), kind: "beacon", from: r.name, to: "fleet",
    text: `Online again. It was away for ${awayFor(r)}.`,
  }));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./fleetroster.js";
import { registerMod } from "./modreg.js";
registerMod("fleetroster", SELF_MOD);
