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
import { asksSomething } from "./counts.js";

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

// Task P30.SS2.SH4.T4: which lines have Approve, Reject and Wait. counts.asksSomething says whether a line asks the owner
// anything, and NEED YOU counts those. A press on Approve sends "Approved. Go ahead.", so the buttons belong only under a line
// that this answers: one that asks for a yes. On 27 Dec 2026 a status line that said what to type in an agent's terminal had
// them, and the press settled nothing.
// The rule: one of its sentences is a yes-or-no question, or asks for a word of the owner and names no choice to make. A
// question that starts with what, which, where... needs words, not a yes. A request, not put as a question, is void when the
// line says what to do by hand in a terminal: the yes is given there.
const WORDS_WANTED = /^(?:(?:and|so|but|or|then|also|now|ok|okay)\b,? )*(?:(?:in|on|at|for|to|from|with|by) )?(?:what|which|who|whom|whose|when|where|why|how)\b/i;
// "How about merging it?", "Why not merge it?" and "When it is through, shall I merge it?" are answered by a yes.
const YES_ALL_THE_SAME = /^(?:\w+,? )?(?:how about|why not|what if (?:i|we))\b|, (?:shall|should|may|can|could|do|does|is|are|will|would|ok|okay) /i;
const CHOICE = /\b(?:choose|pick|which|whether you)\b/i;
const BY_HAND = /(?:^|[:;.!\n]\s*|\b(?:please|then|and|so|it,|yes,|you (?:must|have to|need to|should|can)) )(?:type|enter|paste|press|run|log ?in|sign ?in)\b/im;
const IN_TERMINAL = /\b(?:terminal|prompt)\b/i;
/** Whether a line asks the owner for a yes, so that Approve, Reject or Wait answers it. */
export function asksForYes(e) {
  if (!asksSomething(e)) return false;
  if (e.type === "approval" || e.kind === "approval") return true;
  const said = String(e.text ?? "");
  // Kept by the text: every draw of the chat asks it of every question on show.
  if (!FOR_YES.has(said)) {
    if (FOR_YES.size >= 500) FOR_YES.clear();
    FOR_YES.set(said, yesIn(said));
  }
  return FOR_YES.get(said);
}
const FOR_YES = new Map();
function yesIn(said) {
  const text = said.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, "").replace(/`[^`\n]*`/g, "x");
  const there = BY_HAND.test(text) && IN_TERMINAL.test(text);
  const all = text.split("\n").flatMap((l) => l.split(/(?<=[.!?][)\]*_]*)\s+/)).map((s) => s.trim()).filter(Boolean);
  return all.some((s, i) => {
    // Read alone, with a word after it unless it is the last: a question told again ("You asked why?") is one only at the end.
    if (!asksSomething({ type: "message", text: i === all.length - 1 ? s : `${s}\nSo it is.` })) return false;
    if (!/\?[!)\]*_]*$/.test(s)) return !there && !CHOICE.test(s);
    // What stands before a colon says whom or what it is about: "Open question, Fleet Admiral: where do I put it?"
    const q = s.replace(/^[\s#>*_-]+/, "").replace(/^[^?]*:\s+/, "");
    return !WORDS_WANTED.test(q) || YES_ALL_THE_SAME.test(q);
  });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./onechat.js";
import { registerMod } from "./modreg.js";
registerMod("onechat", SELF_MOD);
