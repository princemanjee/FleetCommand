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
  return !isAutomatic(it.from) && !DECISION_ID.test(String(it.text ?? ""));
}
// Needs you, the Mailbox's part: questions and approvals not answered, done or snoozed. Task P30.SS1.SH1.T27: it said 72 with
// no question open, for it held the watcher's notices and the Tasks in review (the First Mate's to look at).
export function needsYouItems(items, inactive) {
  return (Array.isArray(items) ? items : []).filter((it) => it && !it.auto && !inactive?.has?.(it.id) && waitsOnYou(it));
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
// "Rejected #N" from you); anything else by your next message to its sender. The Mailbox and a spacedock's
// Overview both use this, so "Today" never says an answered ask needs you (task P8.SS1.SH1.T10).
export function answeredLater(events, i) {
  const list = Array.isArray(events) ? events : [];
  const e = list[i];
  if (!e) return false;
  const later = list.slice(i + 1);
  if (e.type === "approval") {
    const apId = /^Approval #(\d+)/.exec(e.text ?? "")?.[1] ?? e.approvalId ?? null;
    return later.some((x) => (apId != null && x.answers === apId)
      || (x.from === "ty" && x.to === e.from && new RegExp(`^(Approved|Rejected) #${apId}\\b`).test(x.text ?? "")));
  }
  return later.some((x) => x.from === "ty" && x.to === e.from);
}

// Whether a message asks you something: an approval request, or text with a question or a request for your
// go-ahead. Only such a message is offered Approve / Reject / Wait; a plain statement ("received ...") gets
// Done / Reply only (task P8.SS1.SH1.T40: Approve on the First Mate's "received" lines sent a bare
// "Approved. Go ahead." it could not place). Words that also end a statement ("approved", "confirmed",
// "go ahead with") do not count.
export const ASK_RE = /\?|\b(please (approve|confirm|decide|advise)|approve (this|the|it|my)|need your|your (approval|go.?ahead|ok|sign.?off|decision|call)|permission|ok to|okay to|may i|can i|shall i|should i|do you want|waiting for (you|your))\b/i;
export const asksSomething = (e) => Boolean(e) && (e.type === "approval" || e.kind === "approval" || ASK_RE.test(String(e.text ?? "")));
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
