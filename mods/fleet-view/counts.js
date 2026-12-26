// One way of counting, shared by every screen (no gpui import, so it loads in tests on every platform).
// Open tasks, "Needs you", blocked / in review and agents were each filtered separately in the sidebar,
// the project overview and the dashboard, so the same fleet showed different numbers. Task ids are dotted
// strings such as P1.SS1.SH1.T1 with a separate numeric `ref`, never numbers.

export const isPlanet = (x) => x?.kind === "epic" || x?.level === "epic";
// A decision kept in the plan (its item carries `hold`, or `held` in the live values) is no Task: 630 of them made the
// Plan page say 1389 Tasks where there were 762 (task P30.SS1.SH1.T27).
export const isDecision = (x) => x?.hold != null || Boolean(x?.held);
// A Task closed because it was a second ticket for the same work is not work done, so no "done" count holds it.
export const isClosedDuplicate = (x) => x?.status === "done" && /^Closed as a word-for-word duplicate\b/i.test(String(x?.accepted?.words ?? ""));
// The Tasks of a plan: its Planets are counted on their own.
export const tasksOnly = (tasks) => (Array.isArray(tasks) ? tasks : []).filter((x) => x && !isPlanet(x) && !isDecision(x));

// Open tasks: not done, Planets (epics) are counted on their own.
export function openTaskCount(tasks) {
  return tasksOnly(tasks).filter((x) => x.status !== "done").length;
}
export function openPlanetCount(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter((x) => x && x.status !== "done" && isPlanet(x)).length;
}

// Blocked / in review: tasks (Planets excluded) that are not snoozed or marked done in the mailbox.
// `inactive` is the mailbox's set of ids that do not count right now (loadMailbox().done).
export function blockedReviewCounts(items, inactive) {
  let blocked = 0, review = 0;
  for (const it of Array.isArray(items) ? items : []) {
    if (it?.kind !== "task" || it.auto || inactive?.has?.(it.id)) continue;
    if (it.status === "blocked") blocked++;
    else if (it.status === "review") review++;
  }
  return { blocked, review };
}

// Programs that write notices by themselves: nobody waits for an answer to one, whatever its words.
const AUTOMATIC = new Set(["watcher", "director", "herdr", "fleetctl"]);
export const isAutomatic = (from) => AUTOMATIC.has(String(from ?? "").toLowerCase());
// A message that names a decision ("P1.SS1.SH1.T4.D1") is about that decision, which the Decisions page counts while it is open.
const DECISION_ID = /\b[A-Z][A-Z0-9]*(\.[A-Z]+\d+)*\.D\d+\b/i;
/** Whether an item (or a conversation event) waits for the owner's answer: a question somebody asked, or an approval. */
export function waitsOnYou(it) {
  if (!it) return false;
  if (it.kind === "approval" || it.type === "approval") return !it.hold; // one with a decision is counted as that decision
  if (it.kind !== "ask" && !(it.type === "message" && asksSomething(it))) return false;
  return !isAutomatic(it.from) && !DECISION_ID.test(String(it.text ?? "")) && !ON_DECISIONS_PAGE.test(String(it.text ?? ""));
}
// Task P30.SS1.SH1.T91: a message that says its question "is on the Decisions page" names no decision id, yet it is that
// decision: the Decisions page counts it while it is open, and its answer is given there. On 25 Dec the First Mate's line
// of 17:25 still offered Approve, Reject and Wait after its decision was answered at 17:42, and counted in NEED YOU.
export const ON_DECISIONS_PAGE = /\bon the Decisions page\b/i;
/**
 * What the chat shows under a message about a decision, from the decisions this window knows (`decisions`: each
 * { id, title, open, at, option, words }; `at` when it was answered). Review of 25 Dec: the first decision answered after
 * the message, in any project, was taken for its answer, so with two open it showed the answer to another question.
 *   - the message names a decision (its id, or its title or prompt in the text): that decision's answer once it has one;
 *   - a message that "is on the Decisions page" and names none: the answer only when exactly one decision can have been
 *     open when it was written (the ones open now and the ones answered after it; when a decision was asked is not known,
 *     so both count), and that one is answered;
 *   - any other message "on the Decisions page": { kind: "page" }, no answer here: the chat shows no Approve, Reject or
 *     Wait under it, and a link to the Decisions page.
 * null for a message that is about no decision.
 */
const flat = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
export function decisionsPageAnswer(e, decisions) {
  if (!e) return null;
  const text = String(e.text ?? ""), onPage = ON_DECISIONS_PAGE.test(text);
  const list = Array.isArray(decisions) ? decisions : [];
  const id = DECISION_ID.exec(text)?.[0]?.toLowerCase() ?? null;
  const words = flat(text);
  const named = list.filter((d) => (id && String(d?.id ?? "").toLowerCase() === id) || (flat(d?.title).length >= 12 && words.includes(flat(d.title))));
  const answer = (d) => ({ kind: "hold", text: formatHoldAnswer(d), at: d.at, decision: d.id ?? null });
  if (named.length === 1) return named[0].at && !named[0].open ? answer(named[0]) : onPage ? { kind: "page" } : null;
  if (!onPage) return null;
  if (named.length > 1) return { kind: "page" };
  const from = Date.parse(String(e.ts ?? ""));
  if (!Number.isFinite(from)) return { kind: "page" };
  const then = list.filter((d) => d?.open || Date.parse(String(d?.at ?? "")) > from);
  return then.length === 1 && !then[0].open && then[0].at ? answer(then[0]) : { kind: "page" };
}
// Needs you, the Mailbox's part: questions and approvals not answered, done or snoozed. Task P30.SS1.SH1.T27: it said 72 with
// no question open, for it held the watcher's notices and the Tasks in review (the First Mate's to look at).
const itemDoneKeys = (it) => [it?.slug, it?.proj?.slug, it?.proj?.name, it?.src].filter(Boolean);
export function needsYouItems(items, inactive) {
  return (Array.isArray(items) ? items : []).filter((it) => it && !it.auto && !isMarkedDone(it, inactive, itemDoneKeys(it)) && waitsOnYou(it));
}
export const needsYouCount = (items, inactive) => needsYouItems(items, inactive).length;
/** Needs you: the Mailbox's part and the Decisions page's number, the one sum every badge shows.
 * Null while a part is unread and nothing was found yet: "0" is said only when both parts were read. */
export function needsYouTotal(mail, decisions) {
  const known = [mail, decisions].filter(Number.isFinite);
  const sum = known.reduce((s, n) => s + n, 0);
  return sum > 0 || known.length === 2 ? sum : null;
}

// Whether events[i] (a screen event addressed to you, events oldest first) has been answered by a later one.
// An approval request is answered only by its decision (a ledger approval.decide naming it, or "Approved #N" /
// "Rejected #N" from you); anything else by your next message to its sender or in its thread. The Mailbox and a
// spacedock's Overview both use this, so "Today" never says an answered ask needs you (task P8.SS1.SH1.T10).
const approvalIdOf = (e) => /^Approval #(\d+)/.exec(e?.text ?? "")?.[1] ?? e?.approvalId ?? null;
const formatHoldAnswer = (a) => {
  const opt = String(a?.option ?? "").trim();
  const words = String(a?.words ?? "").trim();
  if (!opt || opt === "custom") return words || "Answered";
  if (words && words.toLowerCase() !== opt.toLowerCase()) return `${opt}: ${words}`;
  return opt;
};
const findAnsweredHold = (e, holds) => {
  if (!holds) return null;
  const list = Array.isArray(holds) ? holds : [];
  if (!list.length) return null;
  const apId = e.type === "approval" ? approvalIdOf(e) : null;
  const decMatch = DECISION_ID.exec(String(e.text ?? ""))?.[0]?.toLowerCase() ?? null;
  const holdId = e.hold ? String(e.hold).toLowerCase() : null;
  const msgId = e.id ? String(e.id) : null;
  for (const item of list) {
    const h = item?.hold ?? item;
    if (!h || h.state !== "answered" || !h.answer) continue;
    const id = String(item?.id ?? "").toLowerCase();
    const src = String(h.source ?? "");
    const match = (holdId && id === holdId)
      || (decMatch && id === decMatch)
      || (apId != null && src === `approval:${apId}`)
      || (msgId != null && src === `message:${msgId}`);
    if (match) return h;
  }
  return null;
};

const isOpenAsk = (q) => Boolean(q) && q.from !== "ty" && !q.fm && q.to === "ty" && asksSomething(q);
const isUnthreaded = (x) => !x?.thread || x.thread === x.id;

/** Whether a mailbox done Set marks event `e` done (by bare id, legacy id, thread, approvalId, hold, or `<key>:<id>`). */
export function isMarkedDone(e, done, keys = []) {
  if (!e || !done || !done.size) return false;
  const ids = [e.id, e.legacy, e.msgId, e.thread, e.approvalId, e.hold].filter((x) => x != null && String(x) !== "").map(String);
  for (const id of ids) {
    if (done.has(id)) return true;
    for (const k of keys) {
      if (k && done.has(`${k}:${id}`)) return true;
    }
  }
  return false;
}

/**
 * The answer to a question `events[i]` (oldest first), or null while it is still open.
 * Checks: approval decision / "Approved|Rejected #N", in-chat reply from "ty" (explicit thread match, or an
 * unthreaded message answering only the newest open question before it), answered hold/decision (`opts.holds`,
 * from Decisions page or `fleetctl hold answer`), and mailbox done marks (`opts.done` Set, `opts.keys` prefix list).
 */
export function questionAnswer(events, i, opts = {}) {
  const list = Array.isArray(events) ? events : [];
  const e = list[i];
  if (!e) return null;
  const later = list.slice(i + 1);
  if (e.type === "approval") {
    const apId = approvalIdOf(e);
    const re = apId != null ? new RegExp(`^(Approved|Rejected) #${apId}\\b`) : null;
    const hit = later.find((x) => (apId != null && x.answers === apId)
      || (re && x.from === "ty" && x.to === e.from && re.test(x.text ?? "")));
    if (hit) return { kind: "approval", text: String(hit.text ?? "").trim() || "Decided", at: hit.ts ?? null, event: hit };
  } else {
    const th = replyThread(e);
    const answerer = opts.answerer ? String(opts.answerer) : null;
    const hit = later.find((x, off) => {
      if (x.from !== "ty") return false;
      // 1) Explicit reply in this question's thread: always answers this question.
      if (th != null && replyThread(x) === th && !isUnthreaded(x)) return true;
      if (e.id != null && x.thread === e.id && x.id !== e.id) return true;
      // 2) An unthreaded line from ty answers only the newest open question before it.
      if (!isUnthreaded(x)) return false;
      const toMe = x.to === e.from;
      const toTeam = Boolean(answerer && e.from === answerer && (!x.to || x.to === "all"));
      if (!toMe && !toTeam) return false;
      const end = i + 1 + off;
      const between = list.slice(i + 1, end);
      const hasNewer = between.some((q) => isOpenAsk(q) && (toTeam || q.from === e.from));
      return !hasNewer;
    });
    if (hit) return { kind: "reply", text: String(hit.text ?? "").trim() || "Answered", at: hit.ts ?? null, event: hit };
  }
  const hold = findAnsweredHold(e, opts.holds);
  if (hold) return { kind: "hold", text: formatHoldAnswer(hold.answer), at: hold.answer.at ?? null };
  if (isMarkedDone(e, opts.done, opts.keys)) return { kind: "done", text: "Marked done", at: null };
  return null;
}

/** Short label shown in place of Approve / Reject / Wait once a question is answered or marked done. */
export function formatAnswerLabel(ans) {
  if (!ans) return "";
  if (ans.kind === "done") return "Marked done";
  if (ans.kind === "approval") return ans.text || "Decided";
  return `Answered: ${ans.text}`;
}

/** Whether `events[i]` is an older question in its thread replaced by a newer question to "ty" in the same thread. */
export function supersededInThread(events, i) {
  const list = Array.isArray(events) ? events : [];
  const e = list[i];
  const th = replyThread(e);
  if (!e || !th) return false;
  return list.slice(i + 1).some((x) => isOpenAsk(x) && replyThread(x) === th);
}

export function answeredLater(events, i, opts = {}) {
  const ans = questionAnswer(events, i, { answerer: "first-mate", ...opts });
  if (ans && (ans.kind === "approval" || ans.kind === "reply" || ans.kind === "hold")) return true;
  return supersededInThread(events, i);
}

// Whether a message asks you something: an approval request, or text with a question or a request for your
// go-ahead. Only such a message is offered Approve / Reject / Wait; a plain statement ("received ...") gets
// Done / Reply only (task P8.SS1.SH1.T40: Approve on the First Mate's "received" lines sent a bare
// "Approved. Go ahead." it could not place). Words that also end a statement ("approved", "confirmed",
// "go ahead with") do not count.
export const ASK_RE = /\?|\b(please (approve|confirm|decide|advise)|approve (this|the|it|my)|need your|your (approval|go.?ahead|ok|sign.?off|decision|call(?! apps?\b))|your permission|permission to\b[^.!?]*\?|ok to|okay to|may i|can i|shall i|should i|do you want|waiting for (you|your))\b/i;
// Task P30.SS1.SH1.T91 (review, 25 Dec): the bare word "permission" made a statement a question. "You need to choose nothing.
// The 1 was a DeskCam agent's permission request." got an Approve button at 18:30, and the owner pressed it. Only asking
// for it counts ("your permission", "permission to ...?"), and a line that says nothing is needed, with no question mark,
// asks nothing whatever its other words.
export const NOTHING_NEEDED = /\b(you need to (do|choose|decide|answer|pick) nothing|nothing (is|was) (needed|required|wanted) (from|of) you|no (action|answer|choice) (is )?(needed|required))\b/i;
export const asksSomething = (e) => {
  if (!e) return false;
  if (e.type === "approval" || e.kind === "approval") return true;
  const text = String(e.text ?? "");
  if (NOTHING_NEEDED.test(text) && !text.includes("?")) return false;
  return ASK_RE.test(text);
};
// The thread a quick answer goes in, so the asker sees which message it answers (`fleetctl say --thread`
// takes a message id or a thread id).
export const replyThread = (e) => (e && (e.thread ?? e.msgId ?? e.id)) || undefined;

// The fleet watcher (`fleetctl watch`, fleet.role=watcher) is the fleet's own background process, not an agent (bugs B7, B11).
export const isWatcher = (a) => a?.role === "watcher" || a?.term?.role === "watcher" || a?.labels?.["fleet.role"] === "watcher";

// Agents are fleet-wide, so a spacedock list repeats the same agents: count each (fleet, name) once.
export function agentCount(projects) {
  const seen = new Set();
  for (const p of Array.isArray(projects) ? projects : []) {
    for (const a of Array.isArray(p?.agents) ? p.agents : []) {
      if (isWatcher(a)) continue;
      seen.add(`${a?.fleet ?? "local"}\t${a?.name ?? ""}`);
    }
  }
  return seen.size;
}

// Task ids: compare as strings, by their numeric parts so T2 comes before T10, then by `ref`.
export function compareIds(a, b) {
  const pa = String(a ?? "").split(/(\d+)/), pb = String(b ?? "").split(/(\d+)/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "", y = pb[i] ?? "";
    if (x === y) continue;
    if (i % 2 === 1) return Number(x) - Number(y);
    return x < y ? -1 : 1;
  }
  return 0;
}
export function compareTasks(a, b) {
  const ra = Number(a?.ref), rb = Number(b?.ref);
  if (Number.isFinite(ra) && Number.isFinite(rb) && ra !== rb) return ra - rb;
  return compareIds(a?.id, b?.id);
}

const PICK_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
/** Tasks in the order the Director picks them (task P30.SS1.SH1.T62): the priority that counts, then the place in their own plan. */
export const comparePicks = (a, b) => (PICK_RANK[a?.priority] ?? 2) - (PICK_RANK[b?.priority] ?? 2) || (a?.pick ?? 1e9) - (b?.pick ?? 1e9);

// The task search: "#P1.SS1.SH1.T1", "P1.SS1.SH1.T1" or the short number ("12" or "#12", the `ref`) finds the task.
export function idQuery(q) {
  const s = String(q ?? "").trim().replace(/^#/, "");
  return /^\d+$/.test(s) || /^[A-Za-z]+\d+(\.[A-Za-z]+\d+)*$/.test(s) ? s : null;
}
export function matchesId(x, qId) {
  const s = String(qId).toLowerCase();
  return String(x?.id ?? "").toLowerCase() === s || (x?.ref != null && String(x.ref) === s);
}

// A Commander's first message is its brief, which the terminal receives as pasted text:
// `<pasted_content id="x"> Commander's brief: <task> (<kind>) ...</pasted_content>`.
// The Activity screen shows it as a session start for that Task, and names the agent after the Task.
const PASTE_OPEN = /^\s*<pasted_content\b[^>]*>\s*/;
export function stripPasted(text) {
  return String(text ?? "").replace(PASTE_OPEN, "").replace(/\s*<\/pasted_content>\s*$/, "");
}
export function briefOf(text) {
  const m = /^Commander's brief:\s*(\S+)\s*\((build|scout)\)/.exec(stripPasted(text));
  return m ? { task: m[1], kind: m[2], agent: `cmd-${m[1].toLowerCase()}` } : null;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./counts.js";
import { registerMod } from "./modreg.js";
registerMod("counts", SELF_MOD);
