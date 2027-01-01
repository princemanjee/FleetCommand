// Mailbox: everything that waits for you across projects — approvals and questions addressed to "ty",
// blocked tasks and tasks in review, messages, and the daily report ("herdr" → ty, thread "daily-<date>").
// Triage like Linear Inbox / Superhuman: grouped by importance (Approvals → Questions → Blocked → Review →
// Messages → Reports), one key per action (A approve, X reject, R reply, E done, S snooze, Enter open),
// snooze with fixed choices (1 hour / This evening / Tomorrow 9:00 / Next week) after which the item comes back.
// Done ids and snoozes are kept in <fleet home>/mailbox.json (outside the layout folder, also written in demo mode):
//   { "done": [id...], "notify": true, "snooze": { "<id>": "<ISO time it comes back>" } }
// Snoozed items count nowhere (mp.mailboxN, project badges, attention, notifications) until they come back.
import { needsYouItems, waitsOnYou, waitsOnOwner,isPlanet, answeredLater, asksSomething, markIds, replyThread, provedForOwner, decisionsPart } from "./counts.js";
import { oneLine } from "./answershape.js";
import { asksForYes } from "./onechat.js";
import { T } from "./tokens.js";
import { runRefresh, busy, slicer } from "./pagerefresh.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { readTextFile, writeTextFile, setShared, shared } from "herdr";
import {
  fleetHome, primeFleetHome, isLocalFleet, listProjects, loadProject, liveAgent, startAgent, selectProject, showCenter, hp, toast, demo,
  agentAvatar, iconEl, iconButton, card, scrollY, clear, OK, BAD, WARN, INFO, TASK_EN, TASK_COLOR,
  say as sayTo, taskCopies, liveHandle, fleetctlFor, liveProjectsNow, sayArgv, liveListed, liveListReady, pause, openDecisions, needsYouNow, liveNews,
} from "./lib.js";
import { drawRead, drawn, revOf } from "./drawpace.js";
import { openTaskPanel } from "./taskpanel.js";
import { relTime, hoverAction, trackHover, hovered, emptyLine, skeleton, kbd, exactTime } from "./ide.js";
import { selectable } from "./selectable.js";
import { loadConversation, liveConversation, marksFleet } from "./conversation.js";
import { asOfText } from "./chatsaved.js";
import { keepInput, sentOk, sentFailed, sentSuperseded } from "./ownerkeep.js";
import { bindDraft, clearDraft } from "./drafts.js";
import { traceFirstMailbox } from "./chattrace.js";

const file = () => `${fleetHome()}/mailbox.json`;
const REPORT = /^daily-/;
const now = () => Date.now();
const live = (snooze) => Object.fromEntries(Object.entries(snooze ?? {}).filter(([, u]) => new Date(u).getTime() > now()));

export async function readLocalState({ prime = true } = {}) {
  if (prime && !demo()) await primeFleetHome();
  const text = await readTextFile(file()).catch(() => null);
  try {
    const o = text ? JSON.parse(text.replace(/^﻿/, "")) ?? {} : {};
    return { text, done: o.done ?? [], notify: o.notify !== false, snooze: o.snooze && typeof o.snooze === "object" ? o.snooze : {}, unsent: o.unsent && typeof o.unsent === "object" ? o.unsent : {} };
  } catch { return { text, done: [], notify: true, snooze: {}, unsent: {} }; }
}
/**
 * The plan home's marks with this machine's marks it never got on top (`unsent`: { id: { flag, until } }), so a mark made
 * while the home was away is not lost (task P30.SS2.SH3.T1: the owner answered two closed questions again).
 */
export function withUnsent({ done, snooze }, unsent) {
  const d = new Set(done), s = { ...snooze };
  for (const [id, { flag, until }] of Object.entries(unsent ?? {})) {
    if (flag === "--done") d.add(id);
    else if (flag === "--open") d.delete(id);
    else if (flag === "--snooze") s[id] = until;
    else delete s[id];
  }
  return { done: [...d], snooze: s };
}
// Sends the home what it never got; what it takes is no longer kept as unsent.
async function sendUnsent(home, unsent) {
  for (const [id, { flag, until }] of Object.entries(unsent ?? {})) {
    const r = await fleetctlFor(home, ["mailbox", "mark", id, flag, ...(until ? [until] : [])], {}, 20000).catch(() => null);
    if (!r?.ok) return; // still away: tried again at the next read
    await changeFile((o) => { const u = { ...o.unsent }; if (u[id]?.flag === flag) delete u[id]; return { ...o, unsent: u }; });
  }
}
// Task P10.SS1.SH1.T91: one set of done and snoozed marks for the fleet, kept in the plan home's mailbox.json. On
// another machine they are read and written there (`fleetctl --fleet <home> mailbox marks|mark`); the bell stays
// this machine's. When the home cannot be reached, this machine's own file is used, as before.
async function readState() {
  const local = await readLocalState();
  const home = await marksFleet().catch(() => null);
  if (!home) return local;
  const r = await fleetctlFor(home, ["mailbox", "marks"], { json: true }, 20000).catch(() => null);
  const o = r?.ok && r.json && typeof r.json === "object" ? r.json : null;
  if (!o) return local;
  const merged = withUnsent({ done: Array.isArray(o.done) ? o.done : [], snooze: o.snooze && typeof o.snooze === "object" ? o.snooze : {} }, local.unsent);
  sendUnsent(home, local.unsent).catch(() => {});
  return { ...local, ...merged, home };
}
// Task P30.SS1.SH1.T13: the marks for a list read from the local copy: this machine's file, and the plan home's as last read.
// The home is asked beside it, at most once a minute, and never waited for: the list draws with the store or the network gone.
const HOME_MARKS = { at: 0, last: null };
export async function readMarksNow() {
  if (!demo() && Date.now() - HOME_MARKS.at > 60000) {
    HOME_MARKS.at = Date.now();
    readState().then((o) => { if (o?.home) HOME_MARKS.last = { done: o.done, snooze: o.snooze }; }, () => {});
  }
  const local = await readLocalState();
  const h = HOME_MARKS.last;
  return h ? { ...local, ...withUnsent({ done: [...new Set([...h.done, ...local.done])], snooze: { ...local.snooze, ...h.snooze } }, local.unsent) } : local;
}
// A mark made here goes to the plan home's file too (when it is another machine): true when it was kept there.
async function markAtHome(ids, flag, until) {
  const home = await marksFleet().catch(() => null);
  if (!home) return true;
  const kept = HOME_MARKS.last;
  if (kept && (flag === "--open" || flag === "--unsnooze")) { if (flag === "--open") kept.done = kept.done.filter((x) => !ids.includes(x)); else for (const x of ids) delete kept.snooze[x]; }
  const r = await fleetctlFor(home, ["mailbox", "mark", ...ids.map(String), flag, ...(until ? [until] : [])], {}, 20000).catch(() => null);
  // Kept as unsent until the home takes it; a mark it takes now ends an older unsent one of the same id.
  await changeFile((o) => {
    const unsent = { ...o.unsent };
    for (const id of ids.map(String)) { if (r?.ok) delete unsent[id]; else unsent[id] = { flag, ...(until ? { until } : {}) }; }
    return { ...o, unsent };
  });
  return Boolean(r?.ok);
}
// Read-modify-write with the snapshot check writeTextFile gives us (same as clipboard.js).
async function changeFile(fn) {
  for (let i = 0; i < 3; i++) {
    const { text, done, notify, snooze, unsent } = await readLocalState(); // this machine's file; the home's is marked apart
    const next = fn({ done, notify, snooze, unsent });
    const out = { done: [...next.done].slice(-3000), notify: next.notify, snooze: live(next.snooze), ...(Object.keys(next.unsent ?? {}).length ? { unsent: next.unsent } : {}) }; // expired snoozes dropped
    try { await writeTextFile(file(), JSON.stringify(out, null, 2), text ?? null); return true; } catch {}
  }
  return false;
}
const changeDone = (fn) => changeFile((o) => ({ ...o, done: fn(new Set(o.done)) }));
const changeSnooze = (fn) => changeFile((o) => ({ ...o, snooze: fn({ ...o.snooze }) }));
// Notifications on/off (the bell in the Mailbox): shared("mp.mbNotify"), persisted as mailbox.json "notify".
export const notifyOn = () => shared("mp.mbNotify") !== false;
function publishNotify(on) { if (shared("mp.mbNotify") !== on) setShared("mp.mbNotify", on); }
async function setNotify(on) {
  publishNotify(on);
  if (!(await changeFile((o) => ({ ...o, notify: on })))) toast("Could not save", "The mailbox file changed; try again.", "error");
}

// Demo mode: an approval request and today's daily report, so triage can be tried (nothing is sent).
function demoExtras(projects) {
  const p = projects.find((x) => x.slug === "demo-ecommerce") ?? projects.find((x) => !x.loose) ?? projects[0];
  if (!p) return [];
  const day = new Date().toISOString().slice(0, 10);
  const at = (m) => new Date(now() - m * 60000).toISOString();
  return [
    { id: `${p.slug}:demo-approval-7`, slug: p.slug, proj: p, kind: "approval", approvalId: "7", from: "deploy-agent", ts: at(4), task: 1,
      text: "Approval #7: run migration 0042 on db-primary (adds an index, ~2 min table lock)", auto: false },
    { id: `${p.slug}:demo-epic-plan-8`, slug: p.slug, proj: p, kind: "approval", approvalId: "8", epicPlan: true, from: "deploy-agent", ts: at(2), task: 18,
      text: "Approval #8: Epic plan #18 Move billing to the EU region: 3 tasks - #19 Provision billing DB in eu-central-1 (deploy-agent); #20 Copy billing data and verify checksums (research-agent, after #19); #21 Point billing workers at the EU database (comm-agent, after #20)", auto: false },
    { id: `${p.slug}:demo-report-${day}`, slug: p.slug, proj: p, kind: "report", thread: `daily-${day}`, from: "herdr", ts: at(9), auto: false,
      text: `Daily report ${day}: 3 tasks done, 2 in review, 1 blocked. deploy-agent shipped the API to staging (smoke tests 78%).\n`
        + "research-agent found a CPU spike on the API at peak hours; task #5 (optimize DB queries) is queued, urgent.\n"
        + "comm-agent is blocked on #4 (share results with the team) waiting for your answer.\n"
        + "Tokens: 514k today (Codex month 100%). Machines: 5/6 online, monitor-01 offline since 06:10." },
  ];
}

// Newest timestamp first; undated items sort after dated ones (never as "undefined" above "2026-...").
export const compareMailboxItems = (a, b) => String(b?.ts ?? "").localeCompare(String(a?.ts ?? ""));
// Name the machine when an item belongs to another fleet so Mac and PC copies of one project stay distinct.
// One project held on several machines is one conversation (task P10.SS1.SH1.T91): named once, the same everywhere.
export function mailboxProjectLabel(proj, slug) {
  const base = proj?.loose ? "loose" : proj?.name ?? slug;
  if (proj?.conversation) return base;
  const remote = proj && (proj.local === false || (proj.fleet && !isLocalFleet(proj.fleet)))
    ? proj.fleetLabel || proj.fleetName || proj.fleet
    : null;
  return remote ? `${base} · ${remote}` : base;
}

/**
 * The Mailbox items of one conversation (task P10.SS1.SH1.T91): `events` as onechat.mergeConversation gives them (each
 * with `src`, the copy holding it), `key` the conversation's id (the project's key when several machines hold it, else
 * the slug), `projOf` the projects by slug, `fallback` the project when a record names no copy. Pure.
 */
export function conversationItems(events, { key, many = false, fallback = null, projOf = new Map() } = {}) {
  const items = [];
  const projAt = (src) => {
    const x = projOf.get(src) ?? fallback;
    return many && x ? { ...x, conversation: true } : x;
  };
  (events ?? []).forEach((e, i) => {
    const slug = e.src ?? fallback?.slug;
    const proj = projAt(slug);
    const rid = e.id ?? e.ts;
    const at = { id: `${key ?? slug}:${rid}`, legacy: `${slug}:${rid}`, slug, proj };
    // Daily report: a direct message from "herdr" in thread daily-<date> (written by the report agent).
    if (e.from === "herdr" && REPORT.test(String(e.thread ?? "")) && e.type === "message" && (!e.to || e.to === "ty" || e.to === "all")) {
      items.push({ ...at, kind: "report", thread: e.thread, from: "herdr", text: e.text ?? "", ts: e.ts, auto: false });
      return;
    }
    if (e.to !== "ty" || e.from === "ty" || (e.type !== "message" && e.type !== "task" && e.type !== "approval")) return;
    // Approval request (hp ask / --ask): answered only by "Approved #N" / "Rejected #N" (hp approve|reject).
    // A fleetctl request (ledger approval.ask) has no "Approval #N" text: its id is the record's (approvalId),
    // and its answer is a ledger approval.decide that names it (answers).
    if (e.type === "approval") {
      const apId = /^Approval #(\d+)/.exec(e.text ?? "")?.[1] ?? e.approvalId ?? null;
      items.push({ ...at, kind: "approval", approvalId: apId, from: e.from, text: e.text ?? "", ts: e.ts, task: e.task, hold: e.hold || undefined, thread: replyThread(e), auto: answeredLater(events, i),
        epicPlan: /^Approval #\d+: Epic plan #/.test(e.text ?? "") });
      return;
    }
    // Already answered: you wrote to that agent afterwards.
    items.push({ ...at, kind: asksSomething(e) ? "ask" : "msg", from: e.from, text: e.text ?? "", ts: e.ts, task: e.task, thread: replyThread(e), auto: answeredLater(events, i) });
  });
  return items;
}

// All items for every project (loose agents included), newest first.
// done: ids that do not count right now (done or snoozed) — what dashboard, attention and the notifier skip.
// doneIds: only the ones marked done. snooze: { id: ISO time } still in the future.
// Task P26.SS4.SH1.T1: `{ live: true }` reads the live values (the store's open questions, approvals and plans) in place of
// the spacedock list, each plan and each conversation: no fleetctl program and no other machine. The done and snoozed
// marks are this machine's own file then, and the plan home's as last read (readMarksNow).
// Task P30.SS1.SH1.T13: in a window that loads page by page every caller reads the local copy, so the badge, the Mailbox, the
// notices and the Dashboard give one number (the badge said 27 and the Dashboard 72).
export async function loadMailbox({ live: fromLive = liveListed(), wait = 5000 } = {}) {
  // An empty list read too early would be kept as the last one, and all of the next would be news to the notifier.
  if (fromLive && liveListed() && !(await liveListReady(wait))) throw new Error("the local copy is not read yet");
  const [projects, { done, notify: notifyPref, snooze: snoozeAll }] = await Promise.all([fromLive ? liveProjectsNow() : listProjects(), fromLive ? readMarksNow() : readState()]);
  publishNotify(notifyPref);
  const doneSet = new Set(done);
  const snooze = live(snoozeAll);
  const items = [];
  const projs = [];
  for (const p0 of projects) {
    const full = fromLive ? p0 : await loadProject(p0.slug);
    projs.push({ ...p0, tasks: full?.tasks ?? [], planAt: full?.planAt ?? null, proofs: full?.proofs ?? {} });
  }
  // Task P10.SS1.SH1.T91: a project held on several machines is one conversation, read from every real copy, so every
  // machine lists the same items under the same ids (the project's key, not the slug this machine calls a copy by).
  // An item still names the copy that holds its record (`slug`): a reply or a decision is written there, where its
  // agent reads. `legacy` is the id the item had before, so a mark made then still holds.
  const projOf = new Map(projs.map((x) => [x.slug, x]));
  const keyOf = new Map();
  const slice = slicer(() => pause(1));
  for (const proj0 of projs) {
    await slice();
    if (keyOf.has(proj0.slug)) continue;
    const local = fromLive && isLocalFleet(proj0.fleet) ? await loadConversation(proj0.slug).catch(() => null) : null;
    const conv = fromLive ? (local?.events?.length ? local : liveConversation(projects, proj0.slug)) : await loadConversation(proj0.slug);
    const key = conv.many && conv.key ? conv.key : proj0.slug;
    for (const s of conv.copies) keyOf.set(s, key);
    keyOf.set(proj0.slug, key);
    items.push(...conversationItems(conv.events, { key, many: conv.many, fallback: proj0, projOf }));
  }
  // Plan task 159: a task of one project held by clones on several machines is one item. Bug B19: the copy that
  // counts is the same on every machine (lib.taskCopies), not the first one this machine lists; a task blocked in
  // the Mac's older copy and done in the PC's was an item on both machines while the PC's tiles counted it done.
  for (const { x, p: proj } of taskCopies(projs).values()) {
    if (x.status !== "blocked" && x.status !== "review") continue;
    if (x.status === "review" && !demo() && !provedForOwner(proj.proofs?.[x.id])) continue; // the First Mate's (task P29.SS2.SH1.T1)
    if (isPlanet(x)) continue; // a Planet is not a task: its blocked Task is the item (plan task 156)
    const slug = proj.slug;
    const last = x.history?.length ? x.history[x.history.length - 1].ts : x.started ?? x.created;
    const key = keyOf.get(slug) ?? slug;
    items.push({ id: `${key}:task:${x.id}:${x.status}`, legacy: `${slug}:task:${x.id}:${x.status}`, slug, proj: key === slug ? proj : { ...proj, conversation: true }, kind: "task", from: x.agent ?? "unassigned", taskId: x.id, status: x.status,
      owner: waitsOnOwner(x, proj.planItems ?? proj.tasks), // the notice says so; the Decisions page counts it
      text: `#${x.id} ${x.title}${x.status === "blocked" && x.blocked_reason ? " — " + x.blocked_reason : ""}`, ts: last, auto: false });
  }
  if (demo()) items.push(...demoExtras(projs));
  items.sort(compareMailboxItems);
  // A mark made under an item's earlier id (the slug this machine used) still holds under its new one.
  for (const it of items) {
    if (!it.legacy || it.legacy === it.id) continue;
    if (doneSet.has(it.legacy)) doneSet.add(it.id);
    if (snooze[it.legacy] && !snooze[it.id]) snooze[it.id] = snooze[it.legacy];
  }
  const inactive = new Set([...doneSet, ...Object.keys(snooze)]);
  const openItems = needsYouItems(items, inactive);
  const open = openItems.length;
  const bySlug = {};
  for (const it of openItems) bySlug[it.slug] = (bySlug[it.slug] ?? 0) + 1;
  if (JSON.stringify(shared("mp.mailboxBySlug") ?? {}) !== JSON.stringify(bySlug)) setShared("mp.mailboxBySlug", bySlug);
  const doneList = [...doneSet].slice(-500);
  if (JSON.stringify(shared("mp.mailboxDone") ?? []) !== JSON.stringify(doneList)) setShared("mp.mailboxDone", doneList);
  const res = { items, done: inactive, doneIds: doneSet, snooze, open };
  saveMailbox(res);
  return res;
}
export function publishCount(n) { if (shared("mp.mailboxN") !== n) setShared("mp.mailboxN", n); }

const EMPTY = () => ({ items: [], done: new Set(), snooze: {}, filter: "needs", replyId: null, input: null, openId: null, snoozeId: null, loading: false, at: 0 });
const S = EMPTY();
/** The page as before its first read. For tests: on Windows the next test file gets this same page. */
export function forgetMailbox() { for (const k of Object.keys(S)) delete S[k]; Object.assign(S, EMPTY()); }
const itemKeys = (it) => [it?.slug, it?.proj?.slug, it?.proj?.name, it?.src].filter(Boolean);
// One set of all marks, made again only when a mark changed (task P30.SS2.SH2.T1): it was made for every item, several times a
// draw, and with 771 marks Herdr cut the page off. Herdr hands out a new copy of a shared value at each read, so it is read
// once a turn (`marksDue` ends that at the page's draw) and its words are compared.
const MARKS = { own: null, words: null, set: null, fresh: false, made: 0 };
const marksDue = () => { MARKS.fresh = false; };
/** How often the set of marks was made (the test of its cost). */
export const marksMade = () => MARKS.made;
const doneSetNow = () => {
  if (MARKS.fresh && MARKS.own === S.done) return MARKS.set;
  const s = shared("mp.mailboxDone");
  const words = Array.isArray(s) ? s.join("\n") : "";
  if (MARKS.own !== S.done || MARKS.words !== words) {
    MARKS.own = S.done; MARKS.words = words; MARKS.made++;
    MARKS.set = words ? new Set([...S.done, ...s]) : S.done;
  }
  MARKS.fresh = true;
  Promise.resolve().then(marksDue);
  return MARKS.set;
};
// What an item says by itself: the marks that would close it and whether it waits on the owner. Worked out once per item, by the
// load and in slices (factsFor); in the draw it cost 28 ms of the 50 for 1000 items (task P30.SS2.SH2.T1).
const FACTS = new WeakMap();
const factsOf = (it) => {
  let f = FACTS.get(it);
  if (!f) FACTS.set(it, (f = { marks: [...new Set(markIds(it, itemKeys(it)))], asks: waitsOnYou(it) }));
  return f;
};
async function factsFor(items) {
  const slice = slicer(() => pause(1));
  for (const it of items) { await slice(); factsOf(it); }
}
const isDone = (it) => { if (it.auto) return true; const set = doneSetNow(); return factsOf(it).marks.some((id) => set.has(id)); };
const snoozedUntil = (it) => { const u = S.snooze[it.id]; return u && new Date(u).getTime() > now() ? u : null; };
const isOpen = (it) => !isDone(it) && !snoozedUntil(it);
export const stateForTest = () => S;
const isNeeded = (it) => isOpen(it) && factsOf(it).asks; // counts.js needsYouItems, on this page's own marks
const countNeeds = () => S.items.filter(isNeeded).length;
// Importance order (Linear groups / Superhuman split inbox): what blocks an agent first, FYI last.
const GROUPS = [
  ["approval", "Approvals", WARN], ["ask", "Questions", WARN], ["blocked", "Blocked", BAD],
  ["review", "Review", INFO], ["msg", "Messages", null], ["report", "Reports", null],
];
const groupOf = (it) => (it.kind === "task" ? it.status : it.kind);

// The Mailbox's last list, saved (task P10.SS1.SH1.T176; the supervisor's message 0001, the owner 19 Dec 16:21:
// "mailbox is not working"). The full load reads every project through fleetctl, which on the busy PC never finished,
// so the page stayed on its loading placeholder. Now each load that worked is kept in the shared store (written to
// disk by the app, read before the first frame) and a window just started draws it at once, marked "as of <time>",
// until a load works again. Kept small: the newest SAVED_ITEMS items, texts cut, each project named only.
export const MAILBOX_SAVED_KEY = "mp.mailboxLast";
const SAVED_ITEMS = 200;
const SAVED_TEXT = 2000;
const slimProj = (p) => p && {
  slug: p.slug, name: p.name, loose: Boolean(p.loose), fleet: p.fleet ?? null, local: p.local, fleetLabel: p.fleetLabel, fleetName: p.fleetName,
  conversation: Boolean(p.conversation), agents: p.loose ? (p.agents ?? []).map((a) => ({ name: a?.name })) : [],
};
/** The saved form of a load's result (pure): { at, items, done, snooze }. */
export function compactMailbox(r, at = new Date()) {
  const items = (r?.items ?? []).slice(0, SAVED_ITEMS).map((it) => ({ ...it, text: String(it.text ?? "").slice(0, SAVED_TEXT), proj: slimProj(it.proj) }));
  // Every mark that would say an item is done, once: each mark was held against each item, 600,000 looks for 3000 marks.
  const saying = new Set(items.flatMap((it) => markIds(it, itemKeys(it))));
  const done = [...(r?.doneIds ?? [])].filter((id) => saying.has(id));
  return { at: at.toISOString(), items, done, snooze: r?.snooze ?? {} };
}
/** The saved list as the page's state, or null. */
export function savedMailbox(saved = shared(MAILBOX_SAVED_KEY)) {
  if (!saved || !Array.isArray(saved.items) || typeof saved.at !== "string") return null;
  return { items: saved.items, doneIds: new Set(Array.isArray(saved.done) ? saved.done : []), snooze: saved.snooze && typeof saved.snooze === "object" ? saved.snooze : {}, at: saved.at };
}
const savedSig = (c) => JSON.stringify([c.items.map((it) => [it.id, it.ts, it.auto]), c.done, c.snooze]);
function saveMailbox(r) {
  try {
    const c = compactMailbox(r);
    const sig = savedSig(c);
    if (sig === S.savedSig) return;
    S.savedSig = sig;
    setShared(MAILBOX_SAVED_KEY, c);
  } catch {}
}
// Before the first load of this window: the saved list, at once (no file read, no fleetctl call).
export function restoreMailbox(st = S) {
  if (st.restored || st.at || st.items.length) return false;
  st.restored = true;
  const s = savedMailbox();
  if (!s || !s.items.length) return false;
  st.items = s.items; st.done = s.doneIds; st.snooze = s.snooze; st.asOf = s.at;
  return true;
}

// Task P32.SS1.SH2.T41: all the page shows of its read. The items are held against the last read's once a read (`S.rev`), a
// project by its name; the other part of "Needs you" is a shared value, whose write draws by itself.
const itemsRev = () => revOf(S, "items", JSON.stringify([S.items, [...S.done], S.snooze], (k, v) => (k === "proj" ? v?.name : v)));
const pageNews = () => liveNews(Boolean(S.at), Boolean(S.failed), S.asOf ?? null, S.failed ? S.okAt ?? 0 : 0, S.itemsRev ?? 0);
export const mailboxDraw = (cx) => drawRead(S, cx, pageNews());
/** The view's own read came back: the list is read again, and drawn where it changed. */
export function mailboxRead(cx) {
  if (busy(S)) S.again = true;
  else refresh(cx);
}

function refresh(cx) {
  runRefresh(S, cx, async (cx) => {
    try {
      const r = await loadMailbox();
      await factsFor(r.items);
      S.items = r.items; S.done = r.doneIds; S.snooze = r.snooze; publishCount(r.open); S.failed = false; S.asOf = null;
      S.okAt = now();
      saveMailbox(r);
    } catch {
      S.failed = true;
      if (!countNeeds()) publishCount(undefined); // nothing on the list, and it could not be read: not "0" (task P30.SS2.SH4.T6)
    }
    S.at = now();
    S.itemsRev = itemsRev();
    mailboxDraw(cx);
    // Asked for while this one ran, which may have read what was there before the change.
    if (S.again) { S.again = false; cx.timer.after(1, (c) => mailboxRead(c ?? cx)); }
  });
}
function setDone(cx, it, on) {
  S.done = new Set(S.done); // a new one: doneSetNow knows by it that a mark changed
  if (on) S.done.add(it.id); else S.done.delete(it.id);
  if (S.replyId === it.id) S.replyId = null;
  if (S.snoozeId === it.id) S.snoozeId = null;
  publishCount(countNeeds());
  cx.notify();
  cx.spawn(async () => {
    if (!(await changeDone((set) => { if (on) set.add(it.id); else set.delete(it.id); return set; }))) toast("Could not save", "The mailbox file changed; try again.", "error");
    if (!(await markAtHome([it.id], on ? "--done" : "--open"))) toast("Kept on this machine only", "The plan home could not be reached, so the other machines do not see this mark.", "info");
  });
}

// Snooze choices (Linear: an hour, tomorrow, next week; Superhuman: later today, this evening).
const pad = (n) => String(n).padStart(2, "0");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hm = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
const whenLabel = (iso) => {
  const d = new Date(iso), t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - t0) / 86400000);
  return days === 0 ? `today ${hm(d)}` : days === 1 ? `tomorrow ${hm(d)}` : `${DAYS[d.getDay()]} ${hm(d)}`;
};
function snoozeChoices() {
  const d = new Date();
  const at = (days, h) => { const x = new Date(d); x.setDate(x.getDate() + days); x.setHours(h, 0, 0, 0); return x; };
  const evening = d.getHours() < 17 ? at(0, 18) : d.getHours() < 20 ? at(0, 21) : null;
  const monday = at(((8 - d.getDay()) % 7) || 7, 9);
  return [
    ["1h", "1 hour", new Date(d.getTime() + 3600000)],
    evening && ["eve", "This evening", evening],
    ["tom", "Tomorrow 9:00", at(1, 9)],
    ["week", "Next week", monday],
  ].filter(Boolean).map(([k, label, date]) => ({ k, label, until: date.toISOString() }));
}
function setSnooze(cx, it, until) {
  if (until) S.snooze[it.id] = until; else delete S.snooze[it.id];
  S.snoozeId = null;
  if (S.replyId === it.id) S.replyId = null;
  publishCount(countNeeds());
  if (until) toast("Snoozed", `Back ${whenLabel(until)}`, "info");
  cx.notify();
  cx.spawn(async () => {
    if (!(await changeSnooze((m) => { if (until) m[it.id] = until; else delete m[it.id]; return m; }))) toast("Could not save", "The mailbox file changed; try again.", "error");
    if (!(await markAtHome([it.id], until ? "--snooze" : "--unsnooze", until))) toast("Kept on this machine only", "The plan home could not be reached, so the other machines do not see this snooze.", "info");
  });
}
function toggleSnoozeMenu(cx, it) {
  if (isDone(it)) return;
  if (snoozedUntil(it)) { setSnooze(cx, it, null); toast("Unsnoozed", "Back in Open", "info"); return; }
  S.snoozeId = S.snoozeId === it.id ? null : it.id;
  S.replyId = null;
  cx.notify();
}

// `input`: the owner input it carries (task P10.SS1.SH1.T234); a failed reply is kept and sent again until it lands.
function say(cx, it, text, input = null) {
  if (demo()) toast(`Sent to ${it.from}`, "Demo mode: nothing was sent.", "success");
  else cx.spawn(async (cx) => {
    const p = it.proj;
    const to = replyTo(it);
    // In the asked message's thread, so the asker sees what this answers (P8.SS1.SH1.T40).
    const r = await sayTo(it.slug, to, text, it.task, undefined, undefined, it.thread, input);
    if (r.ok && p.loose && p.agents[0] && !liveAgent(p, p.agents[0].name)) startAgent(p, p.agents[0], text);
    if (r.ok && input) sentOk(input);
    if (!r.ok) {
      if (input) { sentFailed(input, r.err); toast("Reply not delivered yet", `${r.err}. It is kept and sent again until it lands.`, "error"); }
      else toast("Message not sent", r.err, "error");
      if (it.kind !== "approval") setDone(cx, it, false);
    }
  });
  // A reply answers a question, but an approval request waits for Approve or Reject: it stays open (task
  // P8.SS1.SH1.T10: a reply moved a pending fleetctl ask to Done while the agent still waited on it).
  if (it.kind === "approval") { S.replyId = null; toast(`Sent to ${it.from}`, "The request still waits for Approve or Reject.", "info"); cx.notify(); return; }
  setDone(cx, it, true);
}
// Approval requests: hp approve|reject <id> records the answer (the agent then re-runs with --approved <id>)
// and sends "Approved #N" / "Rejected #N" to the agent.
// Epic plans (hp epic submit): Approve moves the epic's tasks to To Do; Revise asks for a note (the reply line)
// and sends it back to the lead (hp reject --note).
function decide(cx, it, verb, note, input = null) {
  if (demo()) toast(verb === "approve" ? `Approved #${it.approvalId}` : it.epicPlan ? `Plan #${it.approvalId} sent back` : `Rejected #${it.approvalId}`, "Demo mode: nothing was sent.", "success");
  else cx.spawn(async (cx) => {
    const r = await hp([verb, String(it.approvalId)], { p: it.slug, as: "ty", note: note || undefined });
    if (input) { if (r.ok) sentOk(input); else sentSuperseded(input, `not sent (${r.err}); your note is kept`); }
    if (!r.ok) { toast(verb === "approve" ? "Not approved" : "Not rejected", r.err, "error"); setDone(cx, it, false); }
  });
  setDone(cx, it, true);
}
// A / X: approve or reject an approval request, or answer a question with a yes / no.
// The chat's own rule for a question (onechat.js asksForYes): "Which host?" has no yes to give (task P30.SS2.SH4.T6).
const canDecide = (it) => isOpen(it) && ((it.kind === "approval" && it.approvalId) || (it.kind === "ask" && asksForYes(it)));
function approve(cx, it) { if (!canDecide(it)) return; if (it.kind === "approval") decide(cx, it, "approve"); else say(cx, it, "Approved. Go ahead."); }
function reject(cx, it) {
  if (!canDecide(it)) return;
  if (it.epicPlan) { reply(it); S.reviseId = it.id; return; } // Revise: type what to change, Enter sends it
  if (it.kind === "approval") decide(cx, it, "reject"); else say(cx, it, "Rejected. Do not do it; tell me the alternative.");
}
const canReply = (it) => !isDone(it) && it.kind !== "task" && it.kind !== "report";
function reply(it) {
  if (!canReply(it)) return;
  S.reviseId = null;
  S.replyId = it.id; S.snoozeId = null;
  const inp = replyInput(); inp.set_value(""); inp.focus();
}
// Task P10.SS1.SH1.T78: a row is one cut-off line, so every item opens under its row in full: wrapped, selectable,
// with its sender, project and time, scrolling when long. A click on the row or Enter opens and closes it; opening a
// question or message also opens its reply field, as Enter did before. Enter on a task still opens its task panel.
export function toggleOpen(it, st = S) {
  if (st.openId === it.id) { st.openId = null; if (st.replyId === it.id) st.replyId = null; return false; }
  st.openId = it.id;
  if (canReply(it)) reply(it);
  return true;
}
function openItem(it) {
  if (it.kind === "task") { selectProject(it.slug, "tasks"); openTaskPanel(it.slug, it.taskId); showCenter("mp-view"); }
  else toggleOpen(it);
}
// The palette's "mailbox-open:<words>" opens the first listed item whose text holds the words, as a click on its row
// does, so a check can drive the real window. It acts once, here; nothing is left in shared state to replay (T76/T77).
export function openMailboxItem(words) {
  const want = String(words ?? "").trim().toLowerCase();
  const it = S.items.find((x) => want && String(x.text ?? "").toLowerCase().includes(want));
  if (!it) return false;
  if (!isOpen(it)) S.filter = isDone(it) ? "done" : "snoozed";
  else if (S.filter !== "needs" || !isNeeded(it)) S.filter = "open";
  if (S.openId !== it.id) toggleOpen(it);
  S.pageOf = S.filter; S.turnTo = it.id; // the page of rows it is on
  return true;
}
// The whole message under its row. Its height is capped so a long one scrolls instead of pushing the list away.
export const OPEN_MAX_H = 320;
const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_");
export function fullText(t, it, pname) {
  const sid = safeId(it.id);
  const from = it.kind === "report" ? "Daily report" : it.kind === "task" ? `${it.from} · ${TASK_EN[it.status] ?? it.status}` : it.from;
  const when = exactTime(it.ts);
  const meta = [`From ${from}`, pname, when].filter(Boolean).join(" · ");
  const body = div().max_h(OPEN_MAX_H).pr(T.sp.lg).whitespace_normal()
    .child(selectable(t, `mp-sel-mb-${sid}`, it.text, { line: T.lh.base }));
  return v_flex().id(`mp-mb-full-${sid}`).pl(38).pr(T.pad.card).pb(T.sp.lg).gap(T.sp.sm).min_w(0)
    .child(selectable(t, `mp-sel-mb-${sid}-meta`, meta, { size: T.text.xs, color: t.dim }))
    .child(scrollY(`mp-mb-scroll-${sid}`, body, { grow: false }));
}
// B31 (task P2.SS1.SH1.T54): kept in module state, so it can outlive the view that made it; a released one is made again.
function replyInput() {
  S.input = liveHandle(S.input);
  if (!S.input) {
    S.input = InputState.new({ placeholder: "Reply…" });
    S.input.on("submit", (_e, cx) => sendReply(cx));
    bindDraft(S.input, "mailbox-reply"); // task P10.SS1.SH1.T234
  }
  return S.input;
}
// Task P10.SS1.SH1.T234: the reply is kept in the owner-input backup before anything is sent, and the box clears only
// then; a reply that cannot be kept stays in the box.
function sendReply(cx) {
  const it = S.items.find((x) => x.id === S.replyId);
  const text = S.input?.value().trim();
  if (!it || !text) return;
  const revise = S.reviseId === it.id;
  if (demo()) { S.input.set_value(""); if (revise) { S.reviseId = null; S.replyId = null; decide(cx, it, "reject", text); } else say(cx, it, text); return; }
  cx.spawn(async (cx) => {
    const to = replyTo(it);
    let input = null;
    try {
      input = await keepInput({ kind: "mailbox", where: it.slug, to: revise ? `revise #${it.approvalId}` : to, task: it.task ?? null, thread: it.thread ?? null, text, ...(revise ? {} : { act: { type: "fleetctl", argv: sayArgv(it.slug, to, text, it.task, undefined, it.thread) } }) });
      clearDraft("mailbox-reply", text);
    } catch (e) {
      toast("Not kept, so not sent", `Your reply could not be saved on this computer (${String(e?.message ?? e)}); it is still in the box.`, "error");
      cx.notify();
      return;
    }
    if (S.input?.value().trim() === text) S.input.set_value("");
    if (revise) { S.reviseId = null; S.replyId = null; decide(cx, it, "reject", text, input); } else say(cx, it, text, input);
    cx.notify();
  });
}
const replyTo = (it) => (it.proj?.loose ? it.proj.agents[0]?.name ?? it.from : it.from);

// Decision buttons (approve / reject) stay visible: outlined, colored text, no tinted fill; key chip on hover.
const small = (t, id, label, color, onClick, key) => h_flex().id(id).flex_none().h(22).pl(8).pr(key ? 4 : 8).gap(6).rounded(T.r.ctrl).items_center().cursor_pointer()
  .border_1().border_color(t.border).text_color(color).text_size(T.text.xs).font_medium().hover((s) => s.bg(t.hover).border_color(t.input))
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { onClick(cx); cx.notify(); }).child(label).when(Boolean(key), (e) => e.child(kbd(t, key)));

/** The sender's column. A letter of the row's size is about 7.2 wide. */
export const FROM_W = 180;
/** How many rows one draw makes: Herdr ends a draw after about 50 ms. */
export const PAGE_ROWS = 50;
function row(t, it, key) {
  const done = isDone(it);
  const until = snoozedUntil(it);
  const liveA = it.kind === "report" ? null : liveAgent(it.proj, it.from);
  const k = `mp-mb-${key}`;
  const hot = hovered("mb", k);
  const actions = h_flex().flex_none().gap(4).items_center();
  if (canDecide(it)) actions
    .child(small(t, `${k}-ok`, "Approve", OK, (cx) => approve(cx, it), hot ? "A" : null))
    .child(small(t, `${k}-no`, it.epicPlan ? "Revise" : "Reject", it.epicPlan ? WARN : BAD, (cx) => reject(cx, it), hot ? "X" : null));
  // Secondary actions appear on hover, with their key (Linear inbox / Raycast action hints).
  if (hot && canReply(it)) actions.child(hoverAction(t, `${k}-re`, "Reply", () => { if (S.replyId === it.id) S.replyId = null; else reply(it); }, "R"));
  if (hot) actions.child(hoverAction(t, `${k}-open`, S.openId === it.id ? "Close" : "Open", () => toggleOpen(it), "↵"));
  if (hot && !done) actions.child(hoverAction(t, `${k}-sz`, until ? "Unsnooze" : "Snooze", (cx) => toggleSnoozeMenu(cx, it), "S"));
  const check = it.auto
    ? h_flex().id(`${k}-chk`).flex_none().size(20).items_center().justify_center().tooltip("Answered").child(iconEl("check", t.dim, 12))
    : h_flex().id(`${k}-chk`).flex_none().size(20).rounded_full().items_center().justify_center().cursor_pointer()
      .border_1().border_color(done ? OK : t.border).bg(done ? `${OK}26` : clear).hover((s) => s.border_color(OK))
      .tooltip(done ? "Mark open (E)" : "Mark done (E)")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => setDone(cx, it, !isDone(it))) // as it is now, not as it was drawn (task P30.SS2.SH1.T14)
      .child(iconEl("check", done ? OK : t.dim, 12));
  const avatar = it.kind === "report"
    ? h_flex().flex_none().size(18).rounded_full().items_center().justify_center().bg(t.raised).child(iconEl("file-text", t.muted, 11))
    : agentAvatar(t, it.from, liveA, 18);
  const pname = mailboxProjectLabel(it.proj, it.slug);
  // One 32px line per item (Linear Inbox): avatar, sender, text (full text on hover), project, actions, time, done.
  const text = it.kind === "task" ? `${TASK_EN[it.status]} · ${it.text}` : it.kind === "report" ? String(it.text).split("\n")[0] : oneLine(it.text);
  const main = trackHover(h_flex().id(k).h(T.h.row).px(12).gap(8).items_center().cursor_pointer()
    .on_click((_e, cx) => { toggleOpen(it); cx.notify(); }), "mb", k)
    .child(avatar)
    // Room for a Commander's whole name ("cmd-p30.ss2.sh10.t12"): at 120 it lost its Task's number (task P30.SS2.SH2.T1).
    .child(div().id(`${k}-from`).w(FROM_W).flex_none().min_w(0).truncate().text_size(T.text.sm).font_medium().text_color(done ? t.muted : t.foreground).tooltip(String(it.from ?? "")).child(it.kind === "report" ? "Daily report" : it.from))
    .child(div().id(`${k}-txt`).flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(done ? t.dim : t.muted).tooltip(it.text).child(text))
    .when(!hot, (e) => e.child(div().id(`${k}-proj`).flex_none().max_w(220).truncate().text_size(T.text.xs).text_color(t.dim).tooltip(pname).child(pname)))
    .child(actions)
    .child(until ? relTime(t, `${k}-ts`, until, { text: whenLabel(until), color: INFO }).text_right() : relTime(t, `${k}-ts`, it.ts).w(40).text_right())
    .child(check);
  const replying = S.replyId === it.id && !done;
  const snoozing = S.snoozeId === it.id && !done;
  const expanded = S.openId === it.id;
  return v_flex().id(`${k}-w`).border_t_1().border_color(t.border)
    .child(main)
    .when(expanded, (el) => el.child(fullText(t, it, pname)))
    .when(snoozing, (el) => el.child(h_flex().h(36).pl(38).pr(12).pb(T.sp.sm).gap(6).items_center()
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child("Snooze until"))
      .children(snoozeChoices().map((c, n) => h_flex().id(`${k}-sz-${c.k}`).flex_none().h(24).pl(T.sp.md).pr(T.sp.xs).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
        .border_1().border_color(t.border).text_size(T.text.xs).font_medium().text_color(t.foreground).hover((s) => s.bg(t.hover))
        .tooltip(`Back ${whenLabel(c.until)}`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => setSnooze(cx, it, c.until))
        .child(c.label).child(kbd(t, String(n + 1)))))
      .child(div().flex_1())
      .child(iconButton(t, `${k}-szx`, "x", (_e, cx) => { S.snoozeId = null; cx.notify(); }, "Cancel (S)", { size: T.h.btnSm }))))
    .when(replying, (el) => el.child(h_flex().h(36).pl(38).pr(12).pb(T.sp.sm).gap(6).items_center()
      .when(S.reviseId === it.id, (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(WARN).child("What to change")))
      .child(h_flex().id(`${k}-in`).flex_1().h(T.h.input).px(T.sp.md).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
        // A field whose view was closed is drawn empty; the click makes a new one (B31).
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); if (!liveHandle(S.input)) { try { replyInput().focus(); } catch {} cx.notify(); } })
        .child(liveHandle(S.input) ? Input.new(S.input).flex_1().h(26).text_size(T.text.sm).text_color(t.foreground) : div().flex_1()))
      .child(iconButton(t, `${k}-send`, "send", (_e, cx) => sendReply(cx), "Send (Enter)", { size: T.h.btn, color: t.accent }))
      .child(iconButton(t, `${k}-x`, "x", (_e, cx) => { S.replyId = null; cx.notify(); }, "Cancel (Esc)", { size: T.h.btn }))));
}

// Keyboard row (workspace.js navMark): j/k move, Enter opens (task panel, report text, or the reply field),
// → the sender's actions; A approve, X reject, R reply, E done / open, S snooze (then 1-4), Superhuman style.
function navItem(it) {
  const p = it.proj;
  const ref = it.kind === "task" ? { kind: "task", slug: it.slug, id: it.taskId }
    : it.kind === "report" ? null
    : p?.loose ? { kind: "loose", slug: it.slug, label: it.from } : it.from && it.from !== "ty" ? { kind: "agent", slug: it.slug, name: it.from } : null;
  const keys = {
    a: (cx) => approve(cx, it),
    x: (cx) => reject(cx, it),
    r: () => reply(it),
    e: (cx) => { if (!it.auto) setDone(cx, it, !isDone(it)); },
    s: (cx) => toggleSnoozeMenu(cx, it),
  };
  if (S.snoozeId === it.id) snoozeChoices().forEach((c, n) => { keys[String(n + 1)] = (cx) => setSnooze(cx, it, c.until); });
  return { key: `mb:${it.id}`, open: () => openItem(it), ref, keys };
}

// "go:mailbox@done" (and @open, @snoozed) opens that list, once per command (P8.SS1.SH1.T48: the tab was ignored).
export function takeTab(v, st = S) {
  if (["needs", "open", "snoozed", "done"].includes(v?.tab) && v.at !== st.tabAt) { st.tabAt = v.at; st.filter = v.tab; }
  return st.filter;
}
export function mailboxView(ws, t, cx) {
  takeTab(shared("mp.view"));
  restoreMailbox();
  drawn(S, pageNews());
  if (!busy(S) && now() - S.at > 3000) refresh(cx);
  // Where each item stands, looked up once a draw: five counts each asked it again (task P30.SS2.SH2.T1).
  marksDue();
  const at = new Map(S.items.map((it) => {
    const done = isDone(it), snoozed = !done && Boolean(snoozedUntil(it));
    return [it, { done, snoozed, open: !done && !snoozed, needs: !done && !snoozed && factsOf(it).asks }];
  }));
  const countOf = (k) => S.items.filter((it) => at.get(it)[k]).length;
  const openN = countOf("open"), needsN = countOf("needs");
  // The header and the sidebar badge say what this list says: one count, from the list that is shown.
  if (S.at > 0 && !S.failed) publishCount(needsN);
  const decN = decisionsPart(shared("mp.decisions")) ?? 0; // the other part of "Needs you": answered on the Decisions page
  const snoozedN = countOf("snoozed"), doneN = countOf("done");
  // A nought is said only of what was read: until then, and when the read failed, a dash and no "nothing" (task P30.SS2.SH4.T6).
  const read = S.at > 0 && !S.failed, count = (n) => (read || n ? n : "–");
  const orNone = (n) => n || (read && needsYouNow() !== null ? 0 : "–");
  // A decision that waits is open too: "All open" said 2 beside "Needs you" 4 (task P30.SS2.SH2.T1).
  const needsAll = orNone(needsN + decN), openAll = orNone(openN + decN);
  const withDecisions = (S.filter === "needs" || S.filter === "open") && decN > 0;
  const unread = S.failed ? `The mailbox could not be read, so what waits for you is not known. ${S.okAt ? `The last good read is ${asOfText(S.okAt)}.` : "No read has worked since this window opened."} The page tries again by itself.`
    : (S.filter === "needs" && needsAll === "–") || (S.filter === "open" && openAll === "–") ? "Nothing in the Mailbox waits for you. The decisions are not read yet." : "";
  const match = (x) => at.get(x)[["needs", "open", "snoozed"].includes(S.filter) ? S.filter : "done"];
  // A page of rows at a time, in the order of the groups (task P30.SS2.SH2.T1): 1000 rows in one draw were cut off by Herdr, and
  // of the done ones only the first 150 could be reached. A group's number stays that of all its items.
  const listed = GROUPS.map(([g, label, color]) => ({ g, label, color, all: S.items.filter((it) => match(it) && groupOf(it) === g) }));
  const order = listed.flatMap((x) => x.all), last = Math.max(0, Math.ceil(order.length / PAGE_ROWS) - 1);
  if (S.pageOf !== S.filter) { S.pageOf = S.filter; S.page = 0; }
  if (S.turnTo) { const i = order.findIndex((it) => it.id === S.turnTo); if (i >= 0) S.page = Math.floor(i / PAGE_ROWS); S.turnTo = null; }
  S.page = Math.min(S.page ?? 0, last);
  const from = S.page * PAGE_ROWS, shown = order.slice(from, from + PAGE_ROWS), onPage = new Set(shown);
  const groups = listed.map((x) => ({ ...x, items: x.all.filter((it) => onPage.has(it)) })).filter((x) => x.items.length);
  const turn = (id, label, by) => small(t, id, label, t.muted, (cx) => { S.page += by; cx.notify(); });
  if (groups.length) traceFirstMailbox(shown.length, S.asOf ? "saved" : "load");
  const chip = (k, label, n) => h_flex().id(`mp-mb-f-${k}`).h(22).px(T.sp.md).gap(6).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
    .bg(S.filter === k ? t.surface : clear).text_color(S.filter === k ? t.foreground : t.muted)
    .on_click((_e, cx) => { S.filter = k; S.replyId = null; S.snoozeId = null; cx.notify(); })
    .child(label).child(div().text_size(T.text.xs).text_color(t.dim).child(String(n)));
  const empty = { needs: ["Nothing here waits for you.", openN ? `Show the ${openN} open` : "Show done", openN ? "open" : "done"], open: ["All clear. Nothing waits for you.", "Show done", "done"], snoozed: ["Nothing snoozed.", "Show open", "open"], done: ["Nothing done yet.", "Show open", "open"] }[S.filter];
  return v_flex().gap(12)
    .child(h_flex().gap(8).items_center().child(h_flex().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
      .child(chip("needs", "Needs you", needsAll)).child(chip("open", "All open", openAll)).child(chip("snoozed", "Snoozed", count(snoozedN))).child(chip("done", "Done", count(doneN))))
      .child(div().id("mp-mb-keys").flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim)
        .tooltip("j/k move · Enter open · A approve · X reject · R reply · E done · S snooze (1-4 picks the time)")
        .child("A approve · X reject · R reply · E done · S snooze"))
      // The saved list, until a load works (task P10.SS1.SH1.T176).
      .when(Boolean(S.asOf), (el) => el.child(div().id("mp-mb-asof").flex_none().h(22).px(8).rounded(T.r.ctrl).flex().items_center()
        .bg(`${t.dim}1f`).text_size(T.text.xs).text_color(t.dim).tooltip("The list this window saved last; it is replaced as soon as a read works.")
        .child(asOfText(S.asOf))))
      .child(iconButton(t, "mp-mb-bell", notifyOn() ? "bell" : "bell-off", () => setNotify(!notifyOn()),
        notifyOn() ? "Notifications on: new questions, blocked agents and tasks. Click to mute." : "Notifications off. Click to turn on.",
        { size: T.h.btnSm, color: notifyOn() ? t.accent : t.dim })))
    .when(withDecisions, (el) => el.child(card(t, "mp-mb-dec").overflow_hidden()
      .child(h_flex().id("mp-mb-dec-open").h(T.h.row).px(12).gap(8).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => { openDecisions(); showCenter("mp-view"); })
        .child(div().flex_none().size(T.dot).rounded_full().bg(WARN))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(`${decN} decision${decN === 1 ? " waits" : "s wait"} for your answer on the Decisions page`))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.accent).child("Open Decisions")))))
    .when(groups.length === 0 && !S.at, (el) => el.child(skeleton(t, 6)))
    .when(groups.length === 0 && Boolean(S.at) && !withDecisions, (el) => el.child(unread ? div().id("mp-mb-unread").px(T.sp.md).py(T.sp.sm).whitespace_normal().text_size(T.text.sm).text_color(S.failed ? WARN : t.dim).child(unread) : emptyLine(t, "mp-mb-empty", empty[0], [empty[1], () => { S.filter = empty[2]; }])))
    .when(last > 0, (el) => el.child(h_flex().id("mp-mb-pages").gap(8).items_center()
      .child(div().text_size(T.text.xs).text_color(t.dim).child(`${from + 1} to ${from + shown.length} of ${order.length}`))
      .when(S.page > 0, (e) => e.child(turn("mp-mb-prev", "Previous", -1)))
      .when(S.page < last, (e) => e.child(turn("mp-mb-next", "Next", 1)))))
    .children(groups.map(({ g, label, color, items, all }) => card(t, `mp-mb-g-${g}`).overflow_hidden()
      .child(h_flex().h(T.h.rowDense).px(12).gap(8).items_center()
        .child(div().flex_none().size(T.dot).rounded_full().bg(color ?? (g === "review" ? TASK_COLOR.review : t.dim)))
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(label))
        .child(div().flex_1().text_size(T.text.xs).text_color(t.dim).child(String(all.length))))
      .children(items.map((it, i) => ws.navMark(row(t, it, `${g}-${i}`), navItem(it))))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./mailbox.js";
import { registerMod } from "./modreg.js";
registerMod("mailbox", SELF_MOD);
