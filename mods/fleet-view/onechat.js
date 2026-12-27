// One team chat and one Mailbox for a project, whichever machine shows it (task P10.SS1.SH1.T91).
//
// The owner, 16 Dec 2026: "I should be able to see the chat window on every machine ... the experience should be the
// same and consistent from every machine in the fleet." Each machine that holds a copy of a project (the PC, the
// Mac, the ROG) keeps its own ledger, and the chat and the Mailbox read the copy of the machine they ran on: the PC
// showed the PC's ledger, the Mac the Mac's, and a line sent from the Mac went into the Mac's ledger, which the PC's
// First Mate never reads.
//
// Now the conversation of a project is every real machine's copy of it, merged (a hosted test container's copy
// stays on its own, as on the plans page, task P10.SS1.SH1.T83):
//   - reading: every copy's records, each cut to the same window (every message, approval and its answer whole; the
//     other records only from that copy's last CONVERSATION_TAIL, which is what another machine's snapshot carries),
//     one record once (ledger ids are UUIDs), in time order. So every machine lists the same lines.
//   - sending: a new line goes to the plan home's copy (`fleetctl plan home`), where the fleet's First Mate and its
//     watcher read it; with no plan home known, to the copy that is open. A reply, an approval's answer and a line
//     to one agent go to the copy that holds what they answer or where that agent last spoke, because an agent reads
//     its own machine's ledger.
// Pure: no fleetctl, no screen. lib.js reads the copies' records (loadConversation).
import { projectKey } from "./planmodel.js";
import { joinPieces } from "./answershape.js";

/** lib.FIRST_MATE: the fleet's supervisor, whose lines go to the plan home. */
export const FIRST_MATE_NAME = "first-mate";
/** The records a copy contributes beyond its messages: the last this many (src/screen-snapshot.ts SNAPSHOT_EVENTS). */
export const CONVERSATION_TAIL = 300;
/** The record kinds kept whole however old (src/screen-helpers.ts MAIL_KINDS). */
export const MAIL_KINDS = new Set(["message.say", "approval.ask", "approval.decide"]);

const arr = (v) => (Array.isArray(v) ? v : []);
const canon = (s) => String(s ?? "").trim().toLowerCase().replace(/\.local$/, "");
const isLocalCopy = (fleet, choice) => fleet == null || fleet === "" || fleet === "local" || Boolean(choice?.local);
const nameOf = (sd) => String(sd?.name ?? "").trim().toLowerCase();
const hasRemote = (sd) => String(sd?.remote ?? "").trim() !== "";

/**
 * The copies that make one conversation with the spacedock `slug`, and the one a new line goes to.
 * `sds`: every spacedock FleetView lists (each machine's); `choices`: the fleet selector's entries; `home`:
 * `fleetctl plan home --json` ({ home, here }) or null. Returns null for a slug that is not a listed spacedock
 * (a loose agent, a Herdr space): those keep their own log.
 * { copies: [sd...] (the open one first), send: sd, key, many: more than one real machine holds it }.
 */
export function conversationCopies(sds, slug, { choices = [], home = null } = {}) {
  const list = arr(sds).filter((sd) => sd && typeof sd === "object" && !sd.loose && sd.path);
  const me = list.find((sd) => sd.slug === slug);
  if (!me) return null;
  const choiceOf = (fleet) => arr(choices).find((c) => c?.value === String(fleet));
  const hosted = (sd) => {
    const c = choiceOf(sd.fleet);
    return !isLocalCopy(sd.fleet, c) && Boolean(c?.via || c?.hosted);
  };
  // A test container's copy (reached through another machine) is a conversation of its own.
  if (hosted(me)) return { copies: [me], send: me, key: `${projectKey(me)}@${me.fleet}`, many: false };
  // What makes copies one project: the remote, else (a copy listed with none) the one project of its name.
  const byName = new Map();
  for (const sd of list) if (hasRemote(sd)) {
    const k = projectKey(sd);
    byName.set(nameOf(sd), byName.has(nameOf(sd)) && byName.get(nameOf(sd)) !== k ? null : k);
  }
  const keyOf = (sd) => (hasRemote(sd) ? projectKey(sd) : (byName.get(nameOf(sd)) ?? projectKey(sd)));
  const key = keyOf(me);
  const real = list.filter((sd) => keyOf(sd) === key && !hosted(sd) && (sd === me || !sd.missing));
  const copies = [me, ...real.filter((sd) => sd !== me)];
  const want = canon(home?.home);
  const atHome = want
    ? copies.find((sd) => (home?.here ? isLocalCopy(sd.fleet, choiceOf(sd.fleet)) : false))
      ?? copies.find((sd) => !isLocalCopy(sd.fleet, choiceOf(sd.fleet)) && (canon(sd.fleet) === want || canon(choiceOf(sd.fleet)?.host) === want))
    : undefined;
  const machines = new Set(copies.map((sd) => (isLocalCopy(sd.fleet, choiceOf(sd.fleet)) ? "local" : String(sd.fleet))));
  return { copies, send: atHome ?? me, key, many: machines.size > 1 };
}

/** A copy's records cut to the window every machine sees: messages and approvals whole, the rest its last `tail`. */
export function windowed(events, tail = CONVERSATION_TAIL) {
  const list = arr(events).filter((e) => e && !e.brief);
  const cut = Math.max(0, list.length - tail);
  return list.filter((e, i) => i >= cut || MAIL_KINDS.has(e.kind) || e.type === "message" || e.type === "approval");
}

/**
 * One conversation from the copies' records: [{ slug, events }] (screen events, as lib.mapLedgerEvent gives them).
 * Each record says which copy holds it (`src`); a record two copies both hold (the same id) is listed once, from
 * the first copy given. Sorted by time; records of one time keep their order. The pieces an older
 * fleetctl cut one answer into are one message (answershape.js joinPieces, task P30.SS2.SH4.T10).
 */
export function mergeConversation(parts) {
  const seen = new Set();
  const out = [];
  let n = 0;
  for (const { slug, events } of arr(parts)) {
    for (const e of windowed(events)) {
      const id = e.id != null ? `id:${e.id}` : `at:${e.ts}|${e.kind ?? e.type}|${e.from}|${e.to}|${e.text}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ e: { ...e, src: slug }, n: n++ });
    }
  }
  out.sort((a, b) => String(a.e.ts ?? "").localeCompare(String(b.e.ts ?? "")) || a.n - b.n);
  return joinPieces(out.map((x) => x.e));
}

/**
 * The copy a line from the owner goes to: the copy holding the message it answers (`thread`: that message's id or
 * thread), else, for a line to one agent, the copy where that agent last spoke, else the send copy (the plan home's).
 */
export function routeSlug(events, to, sendSlug, thread = null) {
  const list = arr(events);
  if (thread != null && thread !== "") {
    const t = String(thread);
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e?.src && (String(e.id) === t || String(e.thread ?? "") === t)) return e.src;
    }
  }
  const who = String(to ?? "all");
  // The First Mate is the plan home's: a line to it goes there, wherever another machine's First Mate last spoke.
  if (who && who !== "all" && who !== "ty" && who !== FIRST_MATE_NAME) {
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e?.src && e.from === who && (e.type === "message" || e.type === "approval" || e.type === "task")) return e.src;
    }
  }
  return sendSlug;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./onechat.js";
import { registerMod } from "./modreg.js";
registerMod("onechat", SELF_MOD);
