// One team chat and one Mailbox for a project on every machine (task P10.SS1.SH1.T91): reads the records of every
// real machine's copy of the project and merges them (onechat.js says how, and where a line goes).
// This machine's copies are read from their chat-only file (lib.js loadChatEvents, task P10.SS1.SH1.T176), never
// through fleetctl.
import { listProjects, loadChatEvents as loadEvents, isLocalFleet, fleetData, fleetctlFor, mapLedgerEvents, demo, arr, liveConversationNow, liveHomeInfo, livePaged, liveUsable, livePollNow, later, firstMateHomeCopy, readChatFile, parseSpacedockSlug, unreadCopy } from "./lib.js";
import { withKept } from "./chatkept.js";
import { loadFleetChoices, fleetChoicesNow } from "./fleetsel.js";
import { conversationCopies, mergeConversation, CONVERSATION_TAIL } from "./onechat.js";

/** Matches src/screen-snapshot.ts SNAPSHOT_OLDER_DAYS: every older message comes whole with the last records. */
const OLDER_DAYS = 31;
// Another machine's records read straight from it (`screen events`) while the chat is open, kept this long, so a line
// written there shows here without waiting for the fleet-wide snapshot (every 30 s or more, slower when that read is
// slow). At most one such read per machine every FRESH_MS: FleetView runs two fleetctl programs at once, and an open
// chat must not hold them. After a send the kept answer is dropped and read again at once.
const FRESH_MS = 20000;
const FRESH = (globalThis.__fvConvFresh ??= new Map());

async function freshEvents(sd) {
  const k = `${sd.fleet}|${sd.path}`;
  const kept = FRESH.get(k);
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.events;
  const r = await fleetctlFor(sd.fleet, ["screen", "events", "--limit", String(CONVERSATION_TAIL), "--older-days", String(OLDER_DAYS)], { json: true, root: sd.path }, 20000).catch(() => null);
  if (!r?.ok || !Array.isArray(r.json)) return null;
  const events = mapLedgerEvents(r.json).filter((e) => !e.brief);
  FRESH.set(k, { at: Date.now(), events });
  return events;
}
/** Forget another machine's kept records (after a line was written there). */
export function forgetConversation() {
  FRESH.clear();
  // The line just written reaches the store a second or two after it: ask for it then, not at the next five-minute poll.
  if (livePaged() && liveUsable()) later(4000, () => livePollNow());
}

/** The copies of the spacedock `slug`'s project and where a new line goes (onechat.conversationCopies), or null. */
export async function conversationOf(slug) {
  if (!slug || demo()) return null;
  const [sds, choices, f] = await Promise.all([
    listProjects().catch(() => []),
    loadFleetChoices().catch(() => fleetChoicesNow()),
    fleetData().catch(() => null),
  ]);
  return conversationCopies(sds, slug, { choices, home: f?.planHome ?? null });
}

/**
 * The conversation of the spacedock `slug`: { events, send, copies, many }. `events` merges every real copy's records
 * (each with `src`, the copy holding it); `send` is the slug a new line goes to. `fresh`: read the other machines'
 * copies straight from them instead of their last snapshot. A slug that is no listed spacedock (a loose agent, a
 * Herdr space, demo mode) is its own log, as before.
 */
export async function loadConversation(slug, { fresh = false, keep = null } = {}) {
  const one = await conversationOf(slug);
  if (!one) return { events: (await loadEvents(slug)).map((e) => ({ ...e, src: slug })), send: slug, copies: [slug], many: false, key: null };
  const read = await Promise.all(one.copies.map(async (sd) => {
    const local = isLocalFleet(sd.fleet);
    // With the local copy, another machine's lines come from it (lib.js loadEvents); no program runs there (message 29).
    const events = !local && fresh && !(livePaged() && liveUsable()) ? ((await freshEvents(sd)) ?? (await loadEvents(sd.slug))) : await loadEvents(sd.slug);
    return { slug: sd.slug, events };
  }));
  // Task P30.SS1.SH1.T96: with the lines read before of each copy, also of one whose machine is not listed now.
  const parts = await withKept(keep ?? one.key, read);
  const more = parts.filter((p) => p.kept).map((p) => p.slug);
  if (more.length) {
    const fleets = arr((await fleetData().catch(() => null))?.fleets);
    // A machine that answers and lists no such project has none any more: its lines stand, and nothing is wrong.
    for (const s of more) if (!fleets.some((f) => f?.name === parseSpacedockSlug(s).fleet && f.reachable)) unreadCopy(s);
  }
  // The send copy first: a record both hold is listed as the plan home's.
  parts.sort((a, b) => (a.slug === one.send.slug ? -1 : b.slug === one.send.slug ? 1 : 0));
  return { events: mergeConversation(parts), send: one.send.slug, copies: [...one.copies.map((sd) => sd.slug), ...more], many: one.many, key: one.key, kept: keep ?? one.key };
}

/**
 * Task P30.SS1.SH1.T91: the one conversation with the First Mate, which FleetCommand's copies keep (chat.js firstMateSlug
 * writes it there). The chat shows it with the First Mate's own space open, or no project: { events, send, copies, many,
 * home (the slug read), name, path, fleet, why }. `why` says why there is no line to read: "none" (FleetCommand is no
 * project here), "unread" (its copy could not be read), else null. Before the window knows its spacedocks, this machine's
 * copy is read straight from its chat file, with no fleetctl call.
 */
export async function loadFirstMateConversation({ fresh = false } = {}) {
  const none = { events: [], send: null, copies: [], many: false, key: null, home: null, name: "FleetCommand", path: null, fleet: null };
  if (demo()) return { ...none, why: "none" };
  const sds = (await listProjects().catch(() => [])).filter((sd) => !sd.loose && sd.path && String(sd.name).toLowerCase() === "fleetcommand");
  const fc = sds.find((sd) => isLocalFleet(sd.fleet)) ?? sds[0];
  if (fc) {
    const c = await loadConversation(fc.slug, { fresh, keep: MATE_KEEP });
    return { ...c, home: fc.slug, name: fc.name, path: fc.path, fleet: fc.fleet ?? null, why: null };
  }
  const copy = await firstMateHomeCopy().catch(() => null);
  if (!copy) return { ...none, why: "none" };
  const events = await readChatFile(copy.path).catch(() => null);
  // The other machines are not known yet: their lines read before stand (task P30.SS1.SH1.T96).
  const own = { slug: `local:${copy.name}`, events: events ?? [] };
  // Found by a guess at the fleet home (before fleetctl named it), it may be another FleetCommand's: shown, never kept.
  const parts = copy.sure ? await withKept(MATE_KEEP, [own]) : [own];
  return { ...none, kept: copy.sure ? MATE_KEEP : null, events: mergeConversation(parts), name: copy.name, path: copy.path, fleet: "local", why: events ? null : "unread" };
}
/** The name the First Mate conversation's lines are kept under: known before any project is. */
const MATE_KEEP = "first-mate-chat";

/**
 * Task P26.SS4.SH1.T1: `loadConversation` from the live values: the copies of the project of `slug` among `projects` (the
 * live list), each one's open questions and approvals from the store, joined as the records of every real copy are. No
 * program and no file is read.
 */
export function liveConversation(projects, slug) {
  const mine = arr(projects).find((p) => p.slug === slug);
  const one = conversationCopies(projects, slug, { choices: fleetChoicesNow(), home: liveHomeInfo() });
  if (!one || one.copies.length < 2) {
    return { ...liveConversationNow(mine ?? { slug, name: slug }), copies: one?.copies?.map((sd) => sd.slug) ?? [slug], send: one?.send?.slug ?? slug, key: one?.key ?? null, many: false };
  }
  const parts = one.copies.map((sd) => ({ slug: sd.slug, events: liveConversationNow(sd).events }));
  return { events: mergeConversation(parts), send: one.send.slug, copies: one.copies.map((sd) => sd.slug), many: one.many, key: one.key };
}

/**
 * The fleet (as this machine names it) whose fleet home keeps the Mailbox's done and snoozed marks: the plan home,
 * when that is another machine; null when this machine is the home, or no home is set (its own file, as before).
 */
export async function marksFleet() {
  if (demo()) return null;
  const [f, choices] = await Promise.all([fleetData().catch(() => null), loadFleetChoices().catch(() => fleetChoicesNow())]);
  const home = f?.planHome;
  const want = String(home?.home ?? "").trim().toLowerCase().replace(/\.local$/, "");
  if (!want || home?.here) return null;
  const canon = (s) => String(s ?? "").trim().toLowerCase().replace(/\.local$/, "");
  const c = (choices ?? []).find((x) => !x?.local && (canon(x?.value) === want || canon(x?.host) === want));
  return c ? String(c.value) : null;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./conversation.js";
import { registerMod } from "./modreg.js";
registerMod("conversation", SELF_MOD);
