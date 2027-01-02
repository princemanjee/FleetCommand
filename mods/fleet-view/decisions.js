// Decisions: what waits on the Fleet Admiral, by spacedock, from `fleetctl bearings --json`
// (`decisions` and `answered`) plus any uncovered blocked plan tasks from `lib.taskSets` ("From the plan").
// Answering opens the "decision" dialog (form.js) which calls `saveDecision` -> `fleetctl answer <id>`
// with the chosen option and/or custom words.
// Alert (shared "mp.decisions", drawn on the activity bar icon): yellow = decisions wait and the spacedock
// still has an agent working; red = decisions wait and nothing in that spacedock is working.
// Bug B46: `decisionsWaiting` is the one definition of the number; the badge, the page header, the page's rows,
// the Dashboard tile and the Mailbox header all come from it, and `publishShared` is its only publisher.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared, shared, notify, appHome } from "herdr";
import { temporaryFolder } from "./livestore.js";
import {
  demo, arr, showAgentTerminal, planHomeFleetNow, fleetctlFor, fleetctlUrgent, freeTask, isLocalFleet, button, card, empty, iconEl,
  listProjects, loadProject, liveAgent, projectBase, spacedockLabel, taskSets, taskCacheGen, selectProject, showCenter,
  OK, WARN, BAD, INFO,
  fleetLabel, liveUsable, liveStale, liveDown, agedText, oldText, liveHere, liveRevNow, livePaged, warmPages, liveBearingsNow, liveFleetListingNow, liveProjectsNow, liveValues, spacedockRootOf, noRootError, later, pause, livePollNow, liveProjectsReady, everyPageRead, taskStamp, liveListed, liveListReady, liveNews, projectsNews } from "./lib.js";
import { RECENT_STEP, recentLimit, setRecentLimit, resetRecentLimit, moreRecentCount } from "./reads-decisions.js";
import { afterDraw } from "./pagerefresh.js";
import { drawRead, drawn, revOf } from "./drawpace.js";
import { NOT_JOINED } from "./fleetroster.js";
import { asOfText } from "./chatsaved.js";
import { skeleton } from "./ide.js";
import { readState, stateText } from "./readstate.js";
import { waitingInputs, inputState,onInputs, RETRYING } from "./ownerkeep.js";
import { noSecondMachine } from "./ownerinputs.js";
import { selectable, refLinks } from "./selectable.js";
import { grillingSection, grillingHolds } from "./assimilationsview.js";
import { normalizeOptions, optionLabel, optionReason, decisionFormSpec, fallbackOptions, withFallback, filledDecision, FALLBACK_NOTE, routedHold, holderName, holderNote, untoldAt, waitsOnMe } from "./decisionspec.js";
import { waitsOnOwner } from "./counts.js";
export { normalizeOptions, optionLabel, optionReason, decisionFormSpec, fallbackOptions, withFallback, filledDecision, FALLBACK_NOTE };
import { selectedFleet, setSelectedFleet, selectedBearings, mergeBearings, useLiveChoices, filterByFleet, showsFleet, fleetBar, fleetChoicesNow, ALL as ALL_FLEETS } from "./fleetsel.js";

// ------------------------------------------------------------ pure logic (tested without the UI)

// The open/deferred decisions of a bearings document, by spacedock: every hold with its prompt,
// recommendation, reasons and options (recommended first), spacedocks with nothing open left out.
const optTexts = (raw) => (raw ?? []).map((o) => (o && typeof o === "object" ? String(o.text ?? "") : String(o)));
// Task P28.SS5.SH1.T1: which level holds a question, since when, and whether it was told (decisionspec.js waitsOnMe).
const heldBy = (h) => ({ with: h.with ?? null, holder: h.holder ?? null, category: h.category ?? null, heldSince: h.heldSince ?? h.since ?? null, woken: h.woken ?? null });
const asHeld = (d) => ({ ...d, since: d.heldSince });
const mine = (d, now) => waitsOnMe(asHeld(d), now);
export function decisionGroups(bearings) {
  return (bearings?.decisions ?? [])
    .map((d) => ({
      fleet: d.fleet ?? "local",
      spacedock: d.spacedock,
      path: d.path,
      holds: (d.holds ?? []).map((h) => ({
        id: h.id,
        prompt: h.prompt,
        recommendation: h.recommendation ?? optTexts(h.options)[0] ?? "",
        reasons: h.reasons ?? "",
        options: optTexts(h.options),
        // Each option with its own reason (bearings `choices`); `options` alone is plain text.
        details: normalizeOptions(Array.isArray(h.choices) && h.choices.length ? h.choices : h.options, h.reasons ?? ""),
        multi: Boolean(h.multi),
        state: h.state,
        until: h.until ?? null,
        gates: h.gates ?? null,
        source: h.source ?? null,
        // Task P21.SS1.SH1.T2: a permission prompt (the Prompts tab); absent reads as a decision.
        kind: h.kind === "permission" ? "permission" : "decision",
        expires: h.expires ?? null,
        ...heldBy(h),
      })),
    }))
    .filter((d) => d.holds.length > 0);
}
export function answeredGroups(bearings) {
  return (bearings?.answered ?? []).filter((d) => (d.holds ?? []).length > 0);
}
// Task P21.SS1.SH1.T2: the Prompts tab. A permission prompt is a hold of kind permission; absent reads as a decision.
export const PROMPT_ANSWERS = ["Allow once", "Allow for the session", "Deny"];
export const isPrompt = (d) => d?.kind === "permission";
// Task P30.SS1.SH1.T91: a prompt past its `expires` was denied by itself: it is open nowhere (no tab, no count).
export const promptExpired = (d, now = Date.now()) => { const at = Date.parse(String(d?.expires ?? "")); return isPrompt(d) && Number.isFinite(at) && at <= now; };
export const promptOpen = (d, now = Date.now()) => isPrompt(d) && !d.answer && d.state !== "deferred" && !promptExpired(d, now);
/**
 * Task P30.SS1.SH1.T91: what a group counts (the owner, 25 Dec 18:29: "decisions show 1 for deskcam.. but there is no listing
 * in qhich a choice needs ot be selected": the 1 was a permission prompt, listed only under Prompts). `open`: what waits;
 * `aged`: of it, what only a machine not heard from lists; `waiting`: what waits now, on either tab; `prompts`: the
 * permission prompts among `waiting`, which the Prompts tab lists and the Decisions tab does not. `others`: the questions a
 * level below the owner holds (task P28.SS5.SH1.T1), which are in none of the numbers before.
 */
export function groupCounts(items, plan = 0, planAged = 0, now = Date.now()) {
  const all = (items ?? []).filter((x) => !x.answer && x.state !== "deferred" && !promptExpired(x, now));
  const open = all.filter((x) => mine(x, now));
  const aged = open.filter((x) => x.aged).length + planAged;
  return { open, aged, waiting: open.length + plan - aged, prompts: open.filter((x) => isPrompt(x) && !x.aged).length, others: all.length - open.length };
}
/** What each tab says waits in the group `g` (or in all `groups`): only what that tab lists. */
export const tabWaiting = (g, tab) => (tab === "prompts" ? g?.prompts ?? 0 : Math.max(0, (g?.waiting ?? 0) - (g?.prompts ?? 0)));
export const tabTotal = (groups, tab) => (groups ?? []).reduce((n, g) => n + tabWaiting(g, tab), 0);
/** The Decisions tab with nothing of its own open while prompts are: said in words, with the way to them; else "". */
export function onlyPromptsNote(groups) {
  const p = tabTotal(groups, "prompts");
  return !tabTotal(groups, "decisions") && p ? `No decision waits on you. ${p} permission prompt${p === 1 ? " waits" : "s wait"} on you: open Prompts.` : "";
}
// "Denied automatically in 12 minutes if nobody answers", from the hold's expiry time.
export function expiresNote(expires, now = Date.now()) {
  const at = Date.parse(String(expires ?? ""));
  if (!Number.isFinite(at)) return "";
  const m = Math.ceil((at - now) / 60000);
  return m <= 0 ? "Denied automatically if nobody answers (the time has passed)" : `Denied automatically in ${m} minute${m === 1 ? "" : "s"} if nobody answers`;
}
export const openCount = (groups) => groups.reduce((n, g) => n + g.holds.filter((h) => h.state === "open").length, 0);

// Task P30.SS1.SH1.T21: who an answer from this window is by. A proof or test window (its Herdr home is a temporary
// folder) never speaks for the Fleet Admiral.
export const answerBy = () => (temporaryFolder(appHome()) ? "proof" : "fleet-admiral");

// The arguments of `fleetctl answer`: the chosen option's number (1-based) and/or the typed words, as a list.
// `mode` "option" sends the option (the words are optional extra instructions); "custom" sends the words alone.
export function answerArgs(group, hold, { mode, index = 0, indexes, words = "" }) {
  const text = String(words ?? "");
  const args = ["answer", hold.id, "--by", answerBy()];
  if (group?.path) args.push("--root", group.path);
  if (mode === "custom") {
    if (text.trim() === "") return null;
    return [...args, "--words", text];
  }
  // One box or several: `indexes` (multi) sends an --option per chosen option.
  const picks = Array.isArray(indexes) ? indexes : [index];
  if (picks.length === 0 || !picks.every((i) => i >= 0 && i < hold.options.length)) return null;
  const out = [...args, ...picks.flatMap((i) => ["--option", String(i + 1)])];
  if (text.trim() !== "") out.push("--words", text);
  return out;
}

// A blocked plan task that no recorded decision covers has no options on file, so its dialog shows the task's
// question and everything the plan says about it, and takes the decision in the Fleet Admiral's own words.
export const PLAN_OPTION = "Decide in my own words";
// The fleet that owns a spacedock or a decision ("local" for this one). Bug B28: this PC's FleetCommand and the
// Mac's share one group on the page (`projectBase` is the name), so the group's fleet is whichever came first;
// a task or decision of the other fleet keeps its own, and its answer goes there, never to this machine.
const fleetName = (f) => (isLocalFleet(f) ? "local" : String(f));
export const itemFleet = (own, g) => (own != null ? fleetName(own) : fleetName(g?.fleet));
export function planDecision(g, it, sug) {
  const { x, p } = it;
  // Plan task P8.SS1.SH1.T52: the suggested options, else the fixed blocked-task fallback; never none.
  const model = sug?.options?.length >= 2;
  const fixed = !model || Boolean(sug?.fallback);
  const options = model ? sug.options.map(optionDetail) : fallbackOptions("task", x.title);
  const own = [x.blocked_reason, x.desc].map((s) => String(s ?? "").trim()).filter(Boolean).join("\n\n");
  const why = fixed ? [own, FALLBACK_NOTE].filter(Boolean).join("\n\n") : own;
  return {
    project: g?.project ?? p?.name ?? "",
    spacedock: p?.name ?? g?.project ?? "",
    path: p?.path ?? g?.path ?? "",
    fleet: itemFleet(p?.fleet, g),
    task: String(x.id),
    key: String(x.id),
    title: x.title,
    options,
    recommended: options.some((o) => o.recommended),
    blocking: true,
    note: "",
    why,
    whyLabel: "What the plan says",
    answer: null,
  };
}
// The arguments of `fleetctl hold` that put such a task's question on record, so the words can be its answer.
// `--no-suggest`: this hold is answered at once in the Fleet Admiral's own words, so no model is asked.
export function planHoldArgs(d) {
  const args = ["hold", String(d.task)];
  if (d.path) args.push("--root", d.path);
  return [...args, "--prompt", String(d.title ?? d.task), "--option", PLAN_OPTION, "--reasons", String(d.why ?? "").trim() || "Blocked in the plan with no options on record.", "--no-suggest", "--no-auto"];
}
// The same with the suggested options: each with its reason, the recommended one marked.
export function planOptionHoldArgs(d, opts) {
  const args = ["hold", String(d.task)];
  if (d.path) args.push("--root", d.path);
  args.push("--prompt", String(d.title ?? d.task));
  opts.forEach((o) => args.push("--option", o.text, "--reason", o.reason || "Suggested option."));
  const rec = opts.map((o, i) => (o.recommended ? i + 1 : 0)).filter(Boolean);
  (rec.length ? rec : [1]).forEach((n) => args.push("--recommend", String(n)));
  // The owner's own choice answers it next, so the standing order must not answer it first (task P8.SS1.SH1.T84).
  args.push("--no-auto");
  return args;
}
// The task a decision was asked about: its `origin` (bearings since task P8.SS1.SH1.T70), else its id less
// its ".D<n>" (a decision's id is always <task>.D<n>; an older fleetctl on the other machine sends no origin).
export const originOf = (h) => String(h?.origin ?? "") || (/^(.+)\.D\d+$/.exec(String(h?.id ?? ""))?.[1] ?? "");
// The id `fleetctl hold` gave the new decision ("held <id>: ...").
export const heldId = (out) => /^held (\S+):/m.exec(String(out ?? ""))?.[1] ?? null;

// Task P31.SS1.SH1.T19: the supervisor's question about a refused step (source "held-back:<agent>:<terminal>:<mark>",
// its reasons end "It says: <the refused lines>"). Says what the agent wanted, the lines, and which terminal to open.
export function refusedView(h) {
  const m = /^held-back:([^:]+):(.+):[0-9a-f]+$/.exec(String(h?.source ?? ""));
  if (!m || !/refused the last step/.test(String(h?.prompt ?? ""))) return null;
  const [, agent, address] = m;
  const said = /It says: ([\s\S]*)$/.exec(String(h?.reasons ?? ""))?.[1]?.trim() ?? "";
  const step = /^Wanted: (.*)$/m.exec(String(h?.reasons ?? ""))?.[1]?.trim() ?? "";
  const known = step !== "" && !/^\(not readable/.test(step);
  const wanted = known ? `${agent} wanted to: ${step}` : `${agent} wanted to take a step, but which one could not be read from its screen`;
  return { agent, address, remote: address.includes("/"), lines: said, step: known ? step : "", wanted: `${wanted}. The safety check refused it. Nothing is typed to it, so it waits for you.` };
}

// Converts a `fleetctl bearings --json` document into the spacedock groups `build()` renders.
// Each group carries the fleet that owns it (`fleet` on a group of a merged document, "local" otherwise), so a
// same-named spacedock of two fleets stays two groups and an answer goes to the fleet the decision came from.
export function bearingsToRaw(bearings) {
  const byKey = new Map();
  const group = (spacedock, path, fleet) => {
    const f = isLocalFleet(fleet) ? "local" : String(fleet);
    const k = `${f}\0${path || spacedock}`;
    if (!byKey.has(k)) byKey.set(k, { fleet: f, project: spacedock, path: path ?? "", tasks: [], items: [] });
    return byKey.get(k);
  };
  for (const d of decisionGroups(bearings)) {
    const g = group(d.spacedock, d.path, d.fleet);
    for (const h of d.holds) {
      const refused = refusedView(h);
      // Task P31.SS1.SH1.T27: another machine's watcher names its own terminal bare; here it is "<machine>/<terminal>".
      if (refused && g.fleet !== "local" && !refused.remote) Object.assign(refused, { address: `${g.fleet}/${refused.address}`, remote: true });
      const note = h.gates ? `Waiting on ${h.gates.id}${h.gates.title ? `: ${h.gates.title}` : ""}` : "";
      g.items.push({
        project: d.spacedock,
        fleet: g.fleet,
        path: d.path,
        key: String(h.id),
        title: h.prompt,
        options: [...h.options],
        details: h.details,
        multi: h.multi,
        recommended: h.details.some((o) => o.recommended),
        recommendation: h.recommendation,
        blocking: h.state !== "deferred",
        kind: h.kind,
        expires: h.expires,
        state: h.state,
        until: h.until,
        gates: h.gates,
        ...heldBy(h),
        note,
        why: refused ? refused.wanted : h.reasons,
        refused,
        answer: null,
        // Task P10.SS1.SH1.T74: its recommended route is taken by fleetctl, so build() leaves it out while open.
        routed: routedHold({ ...h, options: h.details }),
        links: [...new Set([h.gates?.id ? String(h.gates.id) : "", originOf(h)].filter(Boolean))],
      });
    }
  }
  for (const d of answeredGroups(bearings)) {
    const g = group(d.spacedock, d.path, d.fleet);
    for (const a of d.holds ?? []) {
      const choice = a.option === "custom" ? "" : Array.isArray(a.option) ? a.option.join(", ") : String(a.option ?? "");
      const text = a.words && a.words !== choice ? String(a.words) : "";
      g.items.push({
        project: d.spacedock,
        fleet: g.fleet,
        path: d.path,
        key: String(a.id),
        title: a.prompt,
        options: [],
        recommended: false,
        recommendation: "",
        blocking: false,
        state: "answered",
        until: null,
        gates: null,
        note: "",
        why: "",
        answer: { key: String(a.id), choice, text, option: a.option, words: a.words, at: a.at, by: a.by, ...(a.with ? { with: a.with, holder: a.holder ?? null } : {}) },
        // The docs update decision: how the publish its answer started went (task P2.SS1.SH1.T42).
        publish: a.publish ?? null,
        // The task it was asked about, so that task's row is covered by it and not offered again (task
        // P8.SS1.SH1.T70: a Review row or a not yet refreshed blocked row was decided again and again).
        links: [originOf(a)].filter(Boolean),
      });
    }
  }
  return [...byKey.values()].filter((g) => g.items.length > 0);
}

// What an answered docs update decision says about its publish (task P2.SS1.SH1.T42): on 3 Dec "Publish" was
// recorded and nothing was published, and the page never said so. Null when there is no publish to tell of.
export function publishNote(p) {
  if (!p || typeof p !== "object" || !p.line) return null;
  const when = String(p.at ?? "").slice(0, 16).replace("T", " ");
  if (p.state === "running") return { tone: "info", icon: "clock", text: `${p.line} (since ${when})` };
  if (p.state === "published") return { tone: "ok", icon: "check-circle", text: `${p.line} (${when})` };
  return { tone: "bad", icon: "alert", text: `${p.line} (${when})` };
}

// Task P4.SS1.SH1.T1: an answer the standing order gave (fleetctl's AUTO_WORDS, or a review accepted automatically)
// says so on its row, which never carries a Decide button.
export const autoAnswer = (a) => /^((Approved|Accepted) automatically\b|auto-approved:)/.test(String(a?.words ?? a?.text ?? ""));

// Task P10.SS1.SH1.T134: who answered, as recorded (`first-mate` or `fleet-admiral`); an older answer says only "Decided".
// A level below them that held the question is named (task P28.SS5.SH1.T1).
export const decidedBy = (a) => (a?.by === "first-mate" && a.with && !["owner", "orchestrator"].includes(a.with) ? `Decided by ${holderName(a)}` : a?.by === "first-mate" ? "Decided by the First Mate" : a?.by === "fleet-admiral" ? "Decided by the Fleet Admiral" : "Decided");

// Task P30.SS2.SH5.T20: what the row of a question says while its answer has not been delivered. On 30 Dec the owner
// answered three times and saw only the question open again. `err` is the line the send failed with (ownerkeep.js).
// A machine that is slow or away is not a refusal. { waits, title, why, kept, next }
const REFUSED = /\brefused:/i;
const AWAY = /herdr-core does not answer|is not reachable|did not answer|timed out|took longer than|execs are running already|live store is not answering|whether this machine uses the live store|connection (refused|reset|closed)|unreachable|cannot reach|^Not confirmed:/i;
// The program's words for a window that carries an agent's identity (src/hold.ts answerRights, src/agent-guard.ts).
const AGENT_WINDOW = /agent's terminal|First Mate's terminal|agent's isolated copy|refused: an agent \(|which only the owner answers/i;
export function answerNotice(err, fleet) {
  const e = String(err ?? "").trim();
  const where = isLocalFleet(fleet) ? "this computer" : fleetLabel(fleet);
  const kept = "It is kept on this computer and sent again until it is delivered.";
  if ((!REFUSED.test(e) && AWAY.test(e)) || /herdr-core does not answer/i.test(e))
    return { waits: true, title: `Your answer waits for ${where}`, why: `${where[0].toUpperCase()}${where.slice(1)} is slow or away and has not taken it yet.`, kept, next: "Nothing to do: it goes by itself once that machine answers." };
  const title = "Your answer was not accepted";
  if (AGENT_WINDOW.test(e))
    return { waits: false, title, why: "This window was started from an agent's terminal, so the program counts your answer as that agent's.", kept, next: "Close this window and open FleetCommand from your own terminal or its app icon." };
  const holder = /is held by (.+?), and/.exec(e)?.[1];
  if (holder)
    return { waits: false, title, why: `${holder[0].toUpperCase()}${holder.slice(1)} holds this question now, and only that level answers it.`, kept, next: "Nothing to do: it goes once the question reaches you." };
  const said = e.replace(/^fleetctl [a-z -]+: /, "").replace(/^refused: /, "").split(/;|\. /)[0].replace(/[.\s]+$/, "");
  return { waits: false, title, why: `The program said: ${said || "no reason"}.`, kept, next: "Press Decide to answer another way, or write your answer in words." };
}
// The newest answer kept for this question that failed and is not delivered; null when there is none.
function noticeFor(keys, project, fleet) {
  const s = waitingInputs((x) => x.kind === "decision" && keys.includes(String(x.where)) && (!x.project || x.project === project) && fleetName(x.fleet) === fleetName(fleet))
    .filter((x) => !x.delivered && x.err).pop();
  return s ? answerNotice(s.err, fleet) : null;
}
const noticeBox = (rid, n, sel) => {
  const color = n.waits ? INFO : BAD;
  return v_flex().id(`mp-dec-notice-${rid}`).px(T.sp.md).py(T.sp.sm).gap(T.sp.xxs).rounded(T.r.panel).bg(`${color}22`).border_1().border_color(color)
    .child(sel("notice", n.title, { color, weight: 600 }))
    .child(sel("notice-why", `${n.why} ${n.kept} ${n.next}`));
};

// A machine that is away may have its rows dropped from the page (no live store to keep them). An answer that waits for
// it still gets a row, from what was kept with the answer: else the page read "Nothing waits on you".
function unlistedAnswers(groups) {
  const listed = (x) => {
    const w = String(x.where), f = fleetName(x.fleet);
    return (G.raw ?? []).some((r) => (r.items ?? []).some((m) => fleetName(m.fleet ?? r.fleet) === f && (String(m.key) === w || m.links?.includes(w)) && (!x.project || (m.project ?? r.project) === x.project)))
      || groups.some((g) => g.plan.some((it) => String(it.x.id) === w));
  };
  const by = new Map();
  for (const s of waitingInputs((x) => x.kind === "decision")) if (!s.delivered && s.err && !listed(s.input)) by.set(`${fleetName(s.input.fleet)}|${s.input.project}|${s.input.where}`, s);
  return [...by.values()];
}
const unlistedCard = (t, rows) => card(t, "mp-dec-unlisted").children(rows.map((s, i) => {
  const x = s.input;
  const sel = (part, text, look = {}) => selectable(t, `mp-sel-unlisted-${i}-${part}`, text, look);
  return v_flex().px(T.pad.card).py(T.sp.md).gap(T.sp.xs)
    .child(sel("title", String(x.title ?? x.where), { size: T.text.base, weight: 500 }))
    .child(sel("where", `${x.project ?? x.where} · ${fleetLabel(x.fleet)} · your answer: ${x.choice ?? x.text}`, { color: t.muted }))
    .child(noticeBox(`unlisted-${i}`, answerNotice(s.err, x.fleet), sel));
}));

// ------------------------------------------------------------ state & data (from fleetctl only)
const G = (globalThis.__fvDec3 ??= { at: 0, busy: 0, raw: [], projects: [], filter: null, lastSlug: undefined, error: null, sel: null });
// Suggested options by decision (fleet, root and id): {options, at}, options null when no model answered. They come
// from `fleetctl hold suggest`, which asks the cheap model once and keeps the answer on disk.
G.sug ??= {};
// Decisions this page put on record whose answer then failed (task P8.SS1.SH1.T81), by "<fleet>|<task>": {id, path}.
// Deciding the task again answers that decision, never holds a second, without waiting for the page's reload.
G.halfway ??= new Map();
const sugKey = (fleet, path, id) => `${fleet ?? "local"}|${normPath(path)}|${id}`;
// Answers recorded from this page and confirmed on their spacedock (task P2.SS1.SH1.T41), by sugKey: the answer.
// A reload that read the bearings before the answer (one already running when it was made) cannot show the
// decision open again; an entry goes once the bearings list it answered, or after DONE_MS.
G.done ??= new Map();
// Task P4.SS1.SH1.T13: counts every change to what build() reads besides the projects (G.raw, G.sug, G.done), so
// the groups it built are kept until one of those changes (builtFor).
G.ver ??= 0;
const changed = () => { G.ver++; };
// An input that fails or lands changes only ownerkeep's memory: this makes the page draw its rows again.
G.offInputs?.();
G.offInputs = onInputs(() => {
  const failed = waitingInputs((x) => x.kind === "decision").filter((x) => !x.delivered && x.err).map((x) => `${x.input.id} ${x.err}`).join("\n");
  try { if ((shared("mp.decNotice") ?? "") !== failed) setShared("mp.decNotice", failed); } catch {}
});
export const DONE_MS = 10 * 60 * 1000;
const doneAnswer = (fleet, path, id) => {
  const e = G.done.get(sugKey(fleet, path, id));
  return e && (liveStale() || Date.now() - e.at < DONE_MS) ? e.answer : null;
};
// A model that did not answer (or only the fixed fallback came back) is never final: asked again after this long.
// The fallback drop-down shows meanwhile (P8.SS1.SH1.T52; it was 10 minutes of a text box only).
export const RETRY_MS = 60 * 1000;
const optionDetail = (o) => ({ text: String(o.text ?? ""), recommended: Boolean(o.recommended), reason: String(o.reason ?? "") });
const EVERY = 15000;
const safe = (s) => String(s ?? "").replace(/[^A-Za-z0-9._-]/g, "");
const normPath = (s) => String(s ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
// A decision's id at the row's left: its task's last part and its number ("T34·D1"). The number alone read
// "D1" on two different decisions of one spacedock (P8.SS1.SH1.T34.D1 and P8.SS1.SH1.T19.D1; task P1.SS2.SH1.T13).
export const shortKey = (k) => {
  const s = String(k ?? "");
  if (s.length <= 4) return s;
  const m = /(?:^|\.)([^.]+)\.(D\d+)$/.exec(s);
  return m ? `${m[1]}·${m[2]}` : "";
};
// A plan task's id at the row's left: short ids as they are, long ones as their first and last parts
// ("E4.SS1.SH1.T1" reads "E4·T1"); the column was blank for every plan task (task P1.SS2.SH1.T13).
export const shortPlanId = (id) => {
  const s = String(id ?? "");
  if (s.length <= 6) return s;
  const parts = s.split(".");
  return parts.length > 1 ? `${parts[0]}·${parts[parts.length - 1]}` : "";
};

// Does a plan task ask the same thing as a decision? Explicit links win; otherwise the task's
// own words (minus filler and the project's name) must mostly appear in the decision's title and options.
const FILLER = new Set("the and for with your you our are was not yet now this that what which where when how from into about choice choose call calls captain decision decisions decide owner waiting".split(" "));
const words = (s, drop) => new Set(String(s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !FILLER.has(w) && w !== drop));
export function coveringDecision(g, x) {
  const byLink = g.items.find((d) => d.key === x.id || d.links.includes(x.id));
  if (byLink) return byLink;
  const tw = words(x.title, g.project.toLowerCase());
  if (!tw.size) return null;
  let best = null, bestN = 0;
  for (const d of g.items) {
    // An answered decision covers only the task it was asked about (by link, above): matched by its words it
    // hid other blocked tasks of the spacedock that share a word with it (task P8.SS1.SH1.T70).
    if (d.held || d.answer) continue;
    const dw = (d._w ??= words([d.title, ...d.options].join(" "), g.project.toLowerCase()));
    let n = 0;
    for (const w of tw) if (dw.has(w)) n++;
    const ok = tw.size === 1 ? n === 1 : n >= 2 && n * 2 >= tw.size;
    if (ok && n / tw.size > bestN) { best = d; bestN = n / tw.size; }
  }
  return best;
}

// The path decides first, over every spacedock, so of two spacedocks with one name in one fleet (bug B45) a
// decision lands in its own; the name is the fallback for a record that carries no path.
function matchProject(r, projects) {
  const rp = r.path ? normPath(r.path) : "";
  const same = (projects ?? []).filter((p) => !p.loose && (isLocalFleet(p.fleet) ? "local" : String(p.fleet)) === (r.fleet ?? "local"));
  if (rp) for (const p of same) if (p.path && normPath(p.path) === rp) return p;
  for (const p of same) {
    if (rp && p.dupe) continue; // another folder of the same name
    const name = p.fm ? String(p.dir ?? p.name ?? "").split("/").pop() : p.name;
    if (name === r.project || p.slug === r.project) return p;
  }
  return null;
}

// The page's whole content, from `fleetctl bearings --json` and the spacedocks (`listProjects`): one group
// per spacedock, open holds first then answered holds, then every blocked plan task (`lib.taskSets`, epics
// skipped) that no decision covers ("From the plan"). `sel`: the fleet selector's choice; the bearings of the
// fleets it does not show are left out (the callers filter `projects` themselves).
// Two fleets' rows are one decision when they name the same decision of the same task with the same question.
export function sameDecision(a, b) {
  return String(a.key) === String(b.key) && String(a.title ?? "") === String(b.title ?? "") && String(a.links?.[0] ?? "") === String(b.links?.[0] ?? "");
}
// Task P10.SS1.SH1.T75 & P10.SS1.SH1.T68: which fleet's copy owns a decision that several fleets list (decisions travel
// in git, task P8.SS1.SH1.T84). This machine first (0), then a standalone peer machine (1), then a hosted container
// or sandbox (2: reached via another machine on peers, or loopback/temporary on its host): the Linux containers clone
// the Mac's repositories, so they list the Mac's open decisions too. Neither on the PC nor on the Mac may a test
// container own a project or a decision over a real machine.
// Task P10.SS1.SH1.T92: with the plan home known, the home's copy ranks first instead of this machine's, so the PC and
// the Mac show the same row (its history, its answers) and an answer given on the Mac is recorded on the home.
export function fleetRank(fleet, choices = fleetChoicesNow(), home = planHomeFleetNow()) {
  const f = fleetName(fleet);
  const c = arr(choices).find((x) => x?.value === String(fleet));
  if (f !== "local" && (c?.via || c?.hosted)) return 2;
  if (home) return f === home ? 0 : 1;
  return f === "local" ? 0 : 1;
}
const stampOf = (t) => { const n = t ? new Date(t).getTime() : 0; return Number.isFinite(n) ? n : 0; };
const choiceOf = (fleet, choices) => arr(choices).find((x) => x?.value === fleetName(fleet));
const isReachableFleet = (fleet, choices) => {
  const c = choiceOf(fleet, choices);
  return !c || c.reachable !== false;
};
// Task P10.SS1.SH1.T68: resolve the machine that really owns a project group when several copies exist.
// Real machines beat hosted containers, reachable machines beat offline ones, existing folders beat missing ones,
// then a machine-independent rule so every machine agrees on shared repos: newest planAt (bug B19), else earliest
// registered_at, else canonical host name. Returns { copy, decided }.
export function projectOwner(ps, choices = fleetChoicesNow()) {
  const list = arr(ps).filter(Boolean);
  if (!list.length) return { copy: null, decided: false };
  const real = list.filter((p) => fleetRank(p.fleet, choices) < 2);
  const pool0 = real.length ? real : list;
  const live = pool0.filter((p) => isReachableFleet(p.fleet, choices));
  const pool1 = live.length ? live : pool0;
  const present = pool1.filter((p) => !p.missing);
  const pool = present.length ? present : pool1;
  // The plan home's copy owns the project on every machine (task P10.SS1.SH1.T92).
  const home = planHomeFleetNow();
  const atHome = home ? pool.find((p) => fleetName(p.fleet) === home) : undefined;
  if (atHome) return { copy: atHome, decided: pool.length < list.length || pool.length > 1 };
  const dropped = (real.length > 0 && real.length < list.length)
    || (live.length > 0 && live.length < pool0.length)
    || (present.length > 0 && present.length < pool1.length);
  if (pool.length === 1) return { copy: pool[0], decided: dropped };
  let decided = dropped;
  const cmp = (a, b) => {
    const pa = stampOf(a.planAt), pb = stampOf(b.planAt);
    if (pa !== pb) { decided = true; return pa > pb ? -1 : 1; }
    const ra = stampOf(a.registered_at), rb = stampOf(b.registered_at);
    if (ra && rb && ra !== rb) { decided = true; return ra < rb ? -1 : 1; }
    const ha = choiceOf(a.fleet, choices)?.host || "";
    const hb = choiceOf(b.fleet, choices)?.host || "";
    if (ha && hb && ha !== hb) { decided = true; return ha.localeCompare(hb); }
    return 0;
  };
  let best = pool[0];
  for (let i = 1; i < pool.length; i++) if (cmp(pool[i], best) < 0) best = pool[i];
  return { copy: best, decided };
}
// Two rows in one order wherever they are read (task P10.SS1.SH1.T92): newest answer first, then the decision ids with
// their numbers compared as numbers ("T2.D23" before "T2.D20", "T2.D100" before "T2.D99").
const idParts = (k) => String(k ?? "").split(/(\d+)/).map((x, i) => (i % 2 ? Number(x) : x));
export function sameOrder(a, b) {
  const at = String(b.answer?.at ?? "").localeCompare(String(a.answer?.at ?? ""));
  if (at) return at;
  const pa = idParts(a.key), pb = idParts(b.key);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "", y = pb[i] ?? "";
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return y - x;
    return String(y) < String(x) ? -1 : 1;
  }
  return 0;
}
// Whether copy `a` of an open question is further on its way up than copy `b`: held later, or its holder told.
const furtherUp = (a, b) => (String(a.heldSince ?? "").localeCompare(String(b.heldSince ?? "")) || Number(Boolean(a.woken)) - Number(Boolean(b.woken))) > 0;
// How many times build() ran (task P4.SS1.SH1.T13: test/dashboard-draws.test.ts checks a redraw runs it no more).
const BUILT = (globalThis.__fvDecBuilt ??= { n: 0 });
export const buildCount = () => BUILT.n;
export function build(projects, sel = ALL_FLEETS) {
  BUILT.n++;
  const choices = fleetChoicesNow();
  // The plan home and each fleet's rank are the same for the whole list: asked again for every decision they were where the
  // runtime cut the page's draws off (task P30.SS1.SH1.T13, message 30).
  const home = planHomeFleetNow();
  const ranks = new Map();
  const rankOf = (fleet) => { let r = ranks.get(fleet); if (r === undefined) ranks.set(fleet, (r = fleetRank(fleet, choices, home))); return r; };
  const answers = new Map();
  const groups = new Map();
  const groupOf = (key, name, path = "", fleet = "local") => {
    let g = groups.get(key);
    const f = isLocalFleet(fleet) ? "local" : String(fleet);
    if (!g) { g = { key, fleet: f, project: name, path, items: [], byKey: new Map(), plan: [], tasks: new Set(), ps: [] }; groups.set(key, g); }
    else {
      if (!g.path && path) g.path = path;
      // The group is named for its owning fleet (task P10.SS1.SH1.T75: the Mac's FleetCommand read "fleet fc-debian").
      // With the plan home known, the home's copy names it on every machine (task P10.SS1.SH1.T92).
      const better = rankOf(g.fleet) === 2 ? rankOf(f) < 2 : Boolean(home) && rankOf(f) < rankOf(g.fleet);
      if (g.fleet !== f && better) { g.fleet = f; if (path) g.path = path; }
    }
    return g;
  };
  // Task P30.SS1.SH1.T27: until the spacedocks are built from the saved copy no row finds its project, and two machines' copies
  // of one decision stood apart, counted twice for the first seconds. They are joined by the project's name meanwhile.
  const early = projectsPending();
  for (const r of G.raw ?? []) {
    if (!showsFleet(sel, r.fleet)) continue;
    const mp = matchProject(r, projects);
    const key = mp ? projectBase(mp) : early ? `fm:${r.project}` : `${r.fleet && r.fleet !== "local" ? `${r.fleet}:` : ""}fm:${r.project}`;
    const g = groupOf(key, mp ? spacedockLabel(mp) : r.project, r.path ?? mp?.path ?? "", r.fleet);
    for (const id of r.tasks ?? []) g.tasks.add(id);
    for (const it of r.items ?? []) {
      const fleet = itemFleet(it.fleet ?? r.fleet, g);
      // Task P8.SS1.SH1.T84: decisions travel with the project in git, so every machine with the project lists the
      // same decision. It is one row; the copy on this machine wins, so its answer is recorded here, not sent away.
      const same = g.byKey.get(it.key) ?? g.byKey.set(it.key, []).get(it.key);
      let m = same.find((x) => x.fleet === fleet || sameDecision(x, it));
      // Of two machines' copies the one passed up further says who holds it, whichever owns the row: a copy not yet
      // brought up to date never hides a question that has reached the owner (task P28.SS5.SH1.T1).
      const held = heldBy(m && !it.answer && !furtherUp(it, m) ? m : it);
      if (!m) { m = { ...it, path: it.path ?? g.path, fleet, answer: null, also: [] }; g.items.push(m); same.push(m); }
      // The best-ranked copy owns the row and gets the answer (task P10.SS1.SH1.T75: never a container's clone over the Mac).
      else if (m.fleet !== fleet && rankOf(fleet) < rankOf(m.fleet)) Object.assign(m, { ...it, path: it.path ?? g.path, fleet, answer: m.answer, also: m.also });
      if (!it.answer) Object.assign(m, held);
      if (it.answer) {
        // Task P10.SS1.SH1.T75: an answer kept apart by where it was recorded. One recorded only in a container's
        // clone never reached the machine it was asked on, so it must not show that machine's open decision decided.
        const a = answers.get(m) ?? { direct: null, via: null };
        const k = rankOf(fleet) === 2 ? "via" : "direct";
        if (!a[k] || String(it.answer.at ?? "") > String(a[k].at ?? "")) a[k] = it.answer;
        answers.set(m, a);
      }
    }
  }
  for (const [m, a] of answers) m.answer = a.direct ?? (rankOf(m.fleet) === 2 ? a.via : null);
  // Answered from here and confirmed, though the bearings read last still list it open (task P2.SS1.SH1.T41).
  for (const g of groups.values()) for (const m of g.items) if (!m.answer) m.answer = doneAnswer(m.fleet, m.path ?? g.path, m.key);
  // Plan task P8.SS1.SH1.T52: a decision with fewer than two options on record shows the suggested ones, else
  // the fixed fallback (its question as Yes, go ahead / No / Not now), so every row and dialog has a drop-down.
  for (const g of groups.values()) for (const m of g.items) {
    if (!m.answer && m.options.length >= 2 && (m.details ?? []).some((o) => o.fallback)) {
      // Only the fixed fallback on record: a model's answer (asked again later) replaces it on the screen too.
      const sg = G.sug[sugKey(m.fleet, m.path ?? g.path, m.key)];
      if (sg?.options?.length >= 2 && !sg.fallback) {
        m.details = sg.options.map(optionDetail);
        m.options = m.details.map((o) => o.text);
        m.recommendation = m.details.find((o) => o.recommended)?.text ?? m.options[0];
        m.filled = true;
      } else m.fallback = true;
      continue;
    }
    if (m.answer || m.options.length >= 2) continue;
    const sg = G.sug[sugKey(m.fleet, m.path ?? g.path, m.key)];
    const model = sg?.options?.length >= 2 ? sg.options.map(optionDetail) : null;
    m.details = model ?? withFallback(m.details ?? m.options, "hold", m.title);
    m.options = m.details.map((o) => o.text);
    m.recommended = true;
    m.recommendation = m.details.find((o) => o.recommended)?.text ?? m.options[0];
    m.fallback = !model || Boolean(sg?.fallback);
    // These options are not on the hold's record (it is rewritten by `hold suggest`), so the answer goes as words.
    m.filled = true;
  }
  // Task P10.SS1.SH1.T74: a decision whose recommended route is the generic fallback never waits on the owner.
  for (const g of groups.values()) g.items = g.items.filter((m) => m.answer || !m.routed);
  const rank = (x) => (x.answer ? 2 : x.state === "deferred" ? 1 : 0);
  // Then the same order on every machine (task P10.SS1.SH1.T92: each machine listed its own copy's rows first): an
  // answered one newest answer first, else by its decision number, newest first.
  for (const g of groups.values()) g.items.sort((a, b) => rank(a) - rank(b) || Number(Boolean(a.held)) - Number(Boolean(b.held)) || sameOrder(a, b));
  for (const p of projects ?? []) {
    if (p.loose) continue;
    const key = projectBase(p);
    const name = p.fm ? String(p.dir ?? p.name ?? "").split("/").pop() : spacedockLabel(p);
    if (groups.has(key) || arr(p.tasks).some((x) => x.status === "blocked" || x.status === "review")) groupOf(key, name, p.path ?? "", p.fleet).ps.push(p);
  }
  for (const it of taskSets(projects ?? []).blocked) {
    const key = projectBase(it.p);
    const g = groupOf(key, it.p.fm ? String(it.p.dir ?? it.p.name ?? "").split("/").pop() : spacedockLabel(it.p), it.p.path ?? "", it.p.fleet);
    if (g.tasks.has(it.x.id) || g.items.some((d) => d.held && d.key === it.x.id)) continue;
    const d = coveringDecision(g, it.x);
    // Task P10.SS1.SH1.T74: with only the fixed options to offer it is fleetctl's to unblock; outward work is listed.
    if (d) d.also.push(it); else if (waitsOnOwner(it.x)) g.plan.push(it);
  }
  // A task in review (ready for review) is never a decision: it is in the First Mate's review queue (task
  // P10.SS1.SH1.T74, src/auto-unblock.ts).
  const out = [...groups.values()].filter((g) => g.items.length || g.plan.length);
  for (const g of out) {
    // Resolve the real owning machine across all copies of the project (task P10.SS1.SH1.T68): never a hosted test
    // container, and shared repos resolve to the same owner on every machine.
    const { copy: owner, decided } = projectOwner(g.ps, choices);
    if (owner) {
      const of = fleetName(owner.fleet);
      if (decided || (rankOf(g.fleet) === 2 && rankOf(of) < 2)) {
        g.fleet = of;
        if (owner.path) g.path = owner.path;
      }
    }
    // Task P30.SS1.SH1.T32: what only a machine not heard from lists is an old value: it stays in the list with its age, and
    // is not part of the count, which says what waits now.
    for (const m of g.items) m.aged = m.answer ? "" : agedText(m.fleet);
    const planAged = g.plan.filter((it) => agedText(it.p?.fleet)).length;
    const { open, aged, waiting, prompts, others } = groupCounts(g.items, g.plan.length, planAged);
    g.others = others;
    g.aged = aged;
    g.waiting = waiting;
    g.prompts = prompts; // listed under Prompts only (task P30.SS1.SH1.T91)
    g.agedOn = g.aged ? [...new Set([...open.filter((x) => x.aged).map((x) => x.fleet), ...g.plan.filter((it) => agedText(it.p?.fleet)).map((it) => it.p.fleet)].map(String))] : [];
  }
  liveLevels(out);
  return out.sort((a, b) => (b.waiting ? 1 : 0) - (a.waiting ? 1 : 0) || a.project.localeCompare(b.project));
}

// Whether anything that waits in `g` holds work up: a blocked Task, or a question not all of whose Tasks are finished.
// A question that names no Task of the plan counts as holding work up.
function stopsWork(g) {
  if (g.plan.some((it) => !agedText(it.p?.fleet))) return true;
  const status = new Map();
  for (const p of g.ps) for (const x of arr(p.tasks)) if (status.get(String(x.id)) !== "done") status.set(String(x.id), x.status);
  return groupCounts(g.items).open.some((d) => {
    const own = (d.links ?? []).filter((id) => status.has(id));
    return !d.aged && !(own.length && own.every((id) => status.get(id) === "done"));
  });
}

// A group's alert level comes from its agents' live state, which changes between data loads: worked out on every
// call, also for groups builtFor() kept.
function liveLevels(groups) {
  for (const g of groups) {
    g.working = g.ps.some((p) => arr(p.agents).some((a) => liveAgent(p, a.name)?.status === "working"));
    // Task P30.SS2.SH4.T18: a question whose Task is finished stops no work.
    g.stops = stopsWork(g);
    g.level = !g.waiting ? null : g.working || !g.stops ? "yellow" : "red";
  }
  return groups;
}

// Task P4.SS1.SH1.T13: build() for the projects as the fleet selector shows them, kept until its inputs change.
// The owner's PC showed no Dashboard on 11 Dec: Herdr stops a view's draw after about 50 ms, and every Dashboard
// draw (and every header draw) ran decisionsWaiting -> build over every decision and plan task, 9-12 ms of
// QuickJS on the ROG alone and more with the PC's spacedocks. filterByFleet gives a new array on every call, so
// taskSets' own cache (T4) missed each time too. Kept per projects array and fleet choice; built again when a
// project, its task list or its plan time changes, when dropTaskCache() runs, when G.raw, G.sug or G.done change
// (G.ver), or when an answer kept in G.done reaches DONE_MS. The filtered array is kept too, so taskSets hits.
const builtMemo = new WeakMap();
const projectSig = (ps) => ps.map((p) => [p, p?.tasks, p?.tasks?.length ?? 0, p?.fleet, p?.loose, p?.planAt, p?.registered_at, p?.missing]);
const sameSig = (a, b) => a.length === b.length && a.every((x, i) => x.every((v, j) => v === b[i][j]));
const doneExpiry = () => { let e = Infinity; for (const d of G.done.values()) e = Math.min(e, d.at + DONE_MS); return e; };
// When the next question held below the owner becomes theirs, its holder not told by then (task P28.SS5.SH1.T1).
export function nextUntold(raw = G.raw, now = Date.now()) {
  let e = Infinity;
  for (const r of raw ?? []) for (const x of r.items ?? []) if (x.with && !x.answer) { const at = untoldAt(asHeld(x)); if (at > now) e = Math.min(e, at); }
  return e;
}
export function builtFor(projects, sel = ALL_FLEETS) {
  const s = String(sel || ALL_FLEETS);
  const list = Array.isArray(projects) ? projects : [];
  let bySel = builtMemo.get(list);
  if (!bySel) builtMemo.set(list, (bySel = new Map()));
  const sig = projectSig(list);
  const choices = fleetChoicesNow();
  let e = bySel.get(s);
  if (!e || e.raw !== G.raw || e.ver !== G.ver || e.gen !== taskCacheGen() || e.choices !== choices || Date.now() >= e.until || !sameSig(e.sig, sig)) {
    e = { raw: G.raw, ver: G.ver, gen: taskCacheGen(), choices, until: Math.min(doneExpiry(), nextUntold()), sig, groups: build(filterByFleet(list, s), s) };
    bySel.set(s, e);
    return e.groups;
  }
  return liveLevels(e.groups);
}

// What waits on the Fleet Admiral, exactly as the Decisions page counts it (all spacedocks): open decisions
// plus blocked plan tasks no decision covers.
// Bug B44: what a one-fleet choice in the selector hides from the page, so the page can say so. null when every
// fleet is shown or nothing is hidden; else { n, names, fleet, label }: how many waiting items and which spacedocks.
export function hiddenByFleet(projects, sel, choices = []) {
  const s = String(sel || ALL_FLEETS);
  if (s === ALL_FLEETS) return null;
  const shown = new Map(builtFor(projects, s).map((g) => [g.key, g.waiting]));
  const names = [];
  let n = 0;
  for (const g of builtFor(projects, ALL_FLEETS)) {
    const d = g.waiting - (shown.get(g.key) ?? 0);
    if (d > 0) { n += d; names.push(g.project); }
  }
  if (!n) return null;
  const c = arr(choices).find((x) => x?.value === s);
  const name = c?.label ?? fleetLabel(s);
  return { n, names, fleet: s, label: `Showing ${name} only · ${n} waiting on other machines hidden (${names.join(", ")}) · click to show all fleets` };
}

// Bug B46: THE definition of "decisions waiting", used by the activity-bar badge (through publishShared), the
// page header, the page's rows, the Dashboard tile and the Mailbox header: open holds plus blocked plan tasks no
// decision covers, minus answered and deferred holds, the recommended routes and tasks in review (task
// P10.SS1.SH1.T74), minus
// holds, across the fleets the selector shows. `groups` are the page's groups; `n` is the number of rows with a
// Decide button on the page (every spacedock shown).
export function decisionsWaiting(projects = G.projects, sel = selectedFleet()) {
  const s = String(sel || ALL_FLEETS);
  const groups = builtFor(projects, s);
  const n = groups.reduce((t, g) => t + g.waiting, 0);
  // `idle`: nothing works and nothing that waits holds work up, so neither "stopped" nor "continues" is true.
  const idle = n > 0 && groups.every((g) => !g.waiting || (!g.working && !g.stops));
  return { n, level: groups.some((g) => g.level === "red") ? "red" : n ? "yellow" : null, groups, ...(idle ? { idle } : {}), aged:groups.reduce((t, g) => t + (g.aged ?? 0), 0) };
}
/** The same number for a draw that shows only the count: the published one, so the draw never builds the groups for it. */
export function waitingCount() {
  const n = livePaged() && liveUsable() ? shared("mp.decisions")?.n : null;
  return Number.isFinite(n) ? n : decisionsWaiting().n;
}
// Whether the spacedocks are still being built from the local copy.
const projectsPending = () => liveUsable() && !liveProjectsReady();
// Whether the decisions were read, so that none found means none waits. A read that failed did not (task P30.SS2.SH4.T6).
const decisionsRead = () => Boolean(G.at || G.wasRead) && !G.error && everyPageRead();
/** What a place without a row says: `none` only once the decisions were read (readstate.js, task P30.SS2.SH2.T1). */
const noneText = (none) => stateText(readState({ done: decisionsRead() || (liveDown() && Boolean(oldText())), n: 0, old: oldText() }), { what: "the decisions", none });
/** "The last good read is as of 14:02.", for a page whose read failed. */
const lastGood = () => (G.okAt ? `The last good read is ${asOfText(G.okAt)}.` : "No read has worked since this window opened.");
/**
 * What waits, a row each for the Dashboard's list: [{ key, title, project, p, ts }], as many as `n` above. `p` is a copy of its
 * project, null while the spacedocks are not built.
 */
export function waitingRows() {
  const out = [];
  for (const g of decisionsWaiting().groups) {
    const p = g.ps[0] ?? null;
    for (const m of g.items) if (!m.answer && !m.aged && m.state !== "deferred" && !promptExpired(m) && mine(m)) out.push({ key: `${g.key}|${m.key}`, title: String(m.title ?? m.key), project: g.project, p, ts: m.since ?? null });
    for (const it of g.plan) if (!agedText(it.p?.fleet)) out.push({ key: `${g.key}|${it.x.id}`, title: `Blocked: ${it.x.title}`, project: g.project, p: it.p ?? p, ts: null });
  }
  return out;
}
/** Counts every change to the decisions, answers given here among them: what is worked out from them is kept by it. */
export const decisionsVer = () => G.ver;
/**
 * Task P30.SS1.SH1.T91: the decisions this window knows, open and answered, for the chat (counts.js decisionsPageAnswer):
 * each { id, title, project, open, at, option, words }; permission prompts are not decisions. Built once per read of the
 * decisions (G.raw is replaced by each).
 */
const ANSWERED = { raw: null, list: [] };
export function decisionsNow() {
  if (ANSWERED.raw === G.raw) return ANSWERED.list;
  const list = [];
  for (const r of G.raw ?? []) for (const x of r.items ?? []) if (x && !isPrompt(x)) list.push({ id: String(x.key), title: String(x.title ?? ""), project: x.project ?? r.project ?? null, open: !x.answer, at: x.answer?.at ?? null, option: x.answer?.option, words: x.answer?.words });
  ANSWERED.raw = G.raw;
  ANSWERED.list = list;
  return list;
}
/**
 * The blocked Tasks (`lib.taskSets` rows) without those whose decision was just answered: the plan says "blocked" until the
 * answer has gone through the watcher and back, 10 s and more, and the Dashboard kept its old number all that time (task
 * P30.SS1.SH1.T27). One with another decision open, or blocked again after the answer, still counts.
 */
export function stillBlocked(blocked, groups = decisionsWaiting().groups, now = Date.now()) {
  const by = new Map(groups.map((g) => [g.key, g.items]));
  return blocked.filter(({ x, p }) => {
    const own = (by.get(projectBase(p)) ?? []).filter((d) => String(d.key) === String(x.id) || d.links?.includes(String(x.id)));
    if (!own.length || own.some((d) => !d.answer)) return true;
    const said = Math.max(...own.map((d) => stampOf(d.answer.at)));
    return now - said >= DONE_MS || taskStamp(x) > said;
  });
}
export const openDecisionCount = (projects, sel) => decisionsWaiting(Array.isArray(projects) ? projects : G.projects, sel).n;
// The page header (toolbar.js): the same number the badge and the rows show.
export function decisionsHeader() {
  const { n, aged, groups } = decisionsWaiting(), old = oldText();
  // Task P30.SS1.SH1.T32: from old values it says how old, and "none" is not said at all: on 24 Dec it read "Nothing waiting"
  // for seven hours with a decision open on this machine.
  if (old) return n ? `${n} waiting ${old}` : liveDown() ? `Not known now: the last read is ${old}` : "Reading the decisions…";
  // Nothing found before the first read is done says nothing (task P30.SS1.SH1.T27).
  // Task P30.SS1.SH1.T91: permission prompts are named as such, with where they are listed.
  const np = tabTotal(groups, "prompts"), nd = Math.max(0, n - np);
  const prompts = np ? `${np} permission prompt${np === 1 ? "" : "s"} under Prompts` : "";
  const now = n ? [nd || !np ? `${nd} waiting on you` : "", prompts].filter(Boolean).join(" · ") : decisionsRead() ? "Nothing waiting" : G.error ? "Not known: the decisions could not be read" : "Reading the decisions…";
  return aged && (n || decisionsRead()) ? `${n ? now : "Nothing waiting here"} · ${agedNote(aged, groups)}` : now;
}
// "2 more on macstudio as of 04:36": what machines not heard from listed last.
function agedNote(aged, groups) {
  const on = [...new Set(groups.flatMap((g) => g.agedOn ?? []))];
  return `${aged} on ${on.map((f) => `${fleetLabel(f)} ${agedText(f)}`).join(", ")}`;
}

// The Mailbox header: what needs the owner (the badge's number), and how many of it are decisions, as the Decisions page counts them.
// `open`: the Mailbox's own part, undefined until it was read.
export function mailboxHeader(open) {
  const d = decisionsWaiting().n, old = oldText();
  const n = (Number.isFinite(open) ? open : 0) + d;
  if (old) return n ? `${n} need${n === 1 ? "s" : ""} you ${old}` : liveDown() ? `Not known now: the last read is ${old}` : "Reading the mailbox…";
  if (!n && !Number.isFinite(open)) return "Reading the mailbox…";
  // "All clear" is said of both parts, so both must have been read (task P30.SS2.SH4.T6).
  if (!n && G.error) return "Not known: the decisions could not be read";
  if (!n && !decisionsRead()) return "Reading the decisions…";
  return [n ? `${n} need${n === 1 ? "s" : ""} you` : "All clear", d ? `${d} decision${d === 1 ? "" : "s"} waiting` : ""].filter(Boolean).join(" · ");
}

// The only writer of shared "mp.decisions" (bug B46: the page render wrote a second, differently counted number).
function publishShared(projects) {
  G.untold = nextUntold();
  const { n, level, groups, idle } = decisionsWaiting(projects);
  if (!n && projectsPending()) return; // none found while the spacedocks are still being built is not "none waits"
  const unsynced = unsyncedRows().length;
  const old = oldText(); // the badge shows no number from old values
  const failed = Boolean(G.error); // none found by a read that failed is not "none waits" (lib.js needsYouNow)
  // How many wait in each spacedock, by its slug, for its Overview.
  const by = {};
  for (const g of groups) if (g.waiting) for (const p of g.ps) by[p.slug] = g.waiting;
  try {
    const was = shared("mp.decisions");
    if (was?.n !== n || (was?.old ?? "") !== old || Boolean(was?.failed) !== failed || was?.level !== level || Boolean(was?.idle) !== Boolean(idle) ||(was?.unsynced ?? 0) !== unsynced || JSON.stringify(was?.by ?? {}) !== JSON.stringify(by))
      setShared("mp.decisions", { n, level, ...(idle ? { idle } : {}),...(old ? { old } : {}), ...(failed ? { failed } : {}), ...(unsynced ? { unsynced } : {}), ...(Object.keys(by).length ? { by } : {}) });
  } catch {}
}

// Task P4.SS1.SH1.T9: answers recorded on a machine that origin does not have, one per answer, from every fleet's
// bearings: the other machines still show them open. The page's banner, the red mark on its icon and one toast.
export function unsyncedRows(groups = G.unsynced) {
  return (groups ?? []).flatMap((g) => (g.answers ?? []).map((a) => ({
    fleet: isLocalFleet(g.fleet) ? "local" : String(g.fleet), spacedock: String(g.spacedock ?? ""), path: String(g.path ?? ""),
    id: String(a.id), option: String(a.option ?? ""), reason: String(a.reason ?? ""),
  })));
}
export const unsyncedTitle = (n) => `${n} answer${n === 1 ? " has" : "s have"} not reached the other machines`;
function warnUnsynced() {
  const told = (G.told ??= new Set());
  const rows = unsyncedRows();
  const now = new Set(rows.map((r) => `${r.fleet}|${r.path}|${r.id}`));
  for (const k of told) if (!now.has(k)) told.delete(k);
  const fresh = [...now].filter((k) => !told.has(k));
  if (!fresh.length) return;
  for (const k of fresh) told.add(k);
  try { notify({ title: unsyncedTitle(rows.length), body: `${rows.map((r) => r.id).join(", ")}: not on origin. Open Decisions for why.`, level: "error", timeout: 15000 }); } catch {}
}
// Task P10.SS1.SH1.T234: the owner's answers kept on this computer and not yet on record (the dialog closed on a failed
// send, or the window was closed before it went): each with its words and why, sent again until it lands.
// Task P30.SS1.SH1.T13: only one whose sending failed is an alarm. One on its way is being saved, and one on record whose copy
// on another machine is late is recorded: both stood in red as "not yet delivered" a second after a good answer.
// Task P30.SS2.SH4.T11: with no second machine set nothing is being sent there, so the banner names none and shows no setting
// names. Any other failure keeps its own words.
export function waitingAnswers(rows) {
  const n = (k) => (k === 1 ? "1 answer" : `${k} answers`);
  const failed = rows.filter((s) => !s.delivered && s.err), saving = rows.filter((s) => !s.delivered && !s.err), copying = rows.filter((s) => s.delivered);
  // A row not copied yet says nothing either way.
  const alone = rows.some(noSecondMachine) && rows.every((s) => !s.copyErr || noSecondMachine(s));
  return {
    bad: failed.length > 0,
    title: [failed.length && `${n(failed.length)}: ${RETRYING.toLowerCase()}`, saving.length && `Saving ${n(saving.length)}`, copying.length && `${n(copying.length)} ${alone ? "recorded on this computer; no second machine is set" : "recorded, backup copy still being sent"}`].filter(Boolean).join(" · "),
    body: !alone
      ? "Kept on this computer, in the ledger and on the second machine; sent again every few seconds until each is on record."
      : `Kept on this computer and in the ledger; no second machine is set.${failed.length || saving.length ? " Each answer is sent again every few seconds until it is on record." : ""}`,
    // Task P31.SS1.SH1.T6: a failed send says what its row says, never the program's own error line.
    mark: (s) => {
      if (s.delivered) return `Recorded${s.copyErr && !noSecondMachine(s) ? `; ${s.copyErr}` : ""}`;
      if (!s.err) return "Saving";
      const said = answerNotice(s.err, s.input.fleet);
      return `${said.title}. ${said.why}`;
    },
  };
}
function waitingAnswersBanner(t) {
  const rows = waitingInputs((x) => x.kind === "decision");
  if (!rows.length) return null;
  const say = waitingAnswers(rows), color = say.bad ? BAD : INFO;
  return v_flex().id("mp-dec-waiting").px(T.pad.card).py(T.sp.md).gap(T.sp.xs).rounded(T.r.panel).bg(`${color}22`).border_1().border_color(color)
    .child(h_flex().gap(T.sp.sm).items_center().child(iconEl(say.bad ? "alert" : "check", color, 16))
      .child(div().flex_1().min_w(0).text_size(T.text.lg).font_semibold().text_color(color).whitespace_normal()
        .child(say.title)))
    .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal()
      .child(say.body))
    .children(rows.map((s, i) => selectable(t, `mp-sel-waiting-${i}`, `${s.input.where}${s.input.title ? ` · ${s.input.title}` : ""} · ${s.input.text}${say.mark(s) ? ` · ${say.mark(s)}` : ""}`, { color: !s.delivered && s.err ? BAD : t.foreground })));
}
function unsyncedBanner(t) {
  const rows = unsyncedRows();
  if (!rows.length) return null;
  return v_flex().id("mp-dec-unsynced").px(T.pad.card).py(T.sp.md).gap(T.sp.xs).rounded(T.r.panel).bg(`${BAD}22`).border_1().border_color(BAD)
    .child(h_flex().gap(T.sp.sm).items_center().child(iconEl("alert", BAD, 16))
      .child(div().flex_1().min_w(0).text_size(T.text.lg).font_semibold().text_color(BAD).whitespace_normal().child(unsyncedTitle(rows.length))))
    .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal()
      .child("Recorded here but not on origin, so other machines still show them open. fleetctl keeps trying to send them; to send now, run in the spacedock: fleetctl hold commit"))
    .children(rows.map((r, i) => selectable(t, `mp-sel-unsynced-${i}`, `${r.spacedock} (fleet ${fleetLabel(r.fleet)}) · ${r.id} · ${r.option} · ${r.reason}`, { color: BAD })));
}

/**
 * Task P26.SS4.SH1.T1: bring the page's data up to the live values (G.raw from the open and answered holds, G.projects
 * from the plans), when they changed since the last time or `force`. Cheap when nothing changed, so every redraw and every
 * pushed change calls it. Publishes the badge's count (publishShared), the one number the page and the badge share.
 * Returns true when it read the values again.
 */
/** Task P39.SS2.SH2.T10: how long "Reading…" waits for older answers before ending with a message. */
export const MORE_WAIT_MS = 15000;
/** Task P39.SS2.SH2.T10: whether every copy's newly requested answered decisions are now in `values`. */
function moreLoaded(values = liveValues()) {
  if (!values?.entries || !values?.has) return true;
  const target = G.moreTarget ?? recentLimit();
  for (const [k, v] of values.entries("spacedocks")) {
    if (!k.endsWith(".summary") || !Array.isArray(v?.recent)) continue;
    const copy = k.slice(0, -".summary".length);
    for (const id of v.recent.slice(0, target)) if (!values.has("decisions", `${copy}.${id}`)) return false;
  }
  return true;
}
/** Task P39.SS2.SH2.T10: end "Reading…" when older answers arrived, a read failed, or the wait timed out. */
export function checkMoreLoading(values = liveValues(), now = Date.now()) {
  if (!G.moreLoading) return;
  let msg = null;
  if (moreLoaded(values)) {
    G.moreLoading = false;
    G.moreError = null;
    G.moreTarget = undefined;
  } else if (G.error || liveDown()) {
    G.moreLoading = false;
    msg = "Could not read older answers. Try again.";
    G.moreError = msg;
    G.moreTarget = undefined;
  } else {
    const wait = G.moreWaitMs ?? MORE_WAIT_MS;
    if (!G.moreAt || now - G.moreAt < wait) return;
    G.moreLoading = false;
    msg = "Could not read all older answers; some may be missing.";
    G.moreError = msg;
    G.moreTarget = undefined;
  }
  changed();
  // Wake the Decisions view on a quiet fleet (just like mp.decNotice).
  try { setShared("mp.decMore", `${now}|${msg ?? ""}`); } catch {}
}
/**
 * Task P39.SS2.SH2.T10: ask for the next `step` answered decisions per project copy when the user scrolls
 * to older answers (or presses "Read older answers"). Shows "Reading…" until they arrive, fail, or time out.
 */
export function loadMoreAnswers(step = RECENT_STEP) {
  if (!liveUsable()) return false;
  const values = liveValues();
  if (!moreRecentCount(values)) return false;
  const token = (G.moreSeq = (G.moreSeq ?? 0) + 1);
  G.moreTarget = setRecentLimit(recentLimit() + step);
  G.moreLoading = true;
  G.moreError = null;
  G.moreAt = Date.now();
  changed();
  livePollNow();
  // Own clock so "Reading…" ends and redraws even on a quiet fleet with no incoming events.
  later(G.moreWaitMs ?? MORE_WAIT_MS, () => {
    if (G.moreSeq !== token || !G.moreLoading) return;
    checkMoreLoading(liveValues(), Date.now());
  });
  return true;
}
export { resetRecentLimit };

export function liveSync(force = false) {
  if (!liveUsable()) return false;
  const rev = liveRevNow();
  const sel = selectedFleet();
  const here = liveHere();
  // The selector's choices follow the machines (a machine going unreachable shows at once); the same array while they read alike.
  const before = fleetChoicesNow();
  useLiveChoices(liveFleetListingNow(), here);
  if (!force && G.liveRev === rev && G.at && G.sel === sel && before === fleetChoicesNow()) {
    // Read again, and nothing changed but the time: how old it is, or a holder that was not told by now.
    if ((shared("mp.decisions")?.old ?? "") !== oldText() || Date.now() >= (G.untold ?? Infinity)) publishShared(G.projects);
    return false;
  }
  const merged = mergeBearings(liveBearingsNow().filter((g) => g.ok));
  G.raw = bearingsToRaw(merged);
  // Held against the last read once a read (drawpace.js revOf): the page's news carries the number, not the rows.
  G.rawRev = revOf(G, "raw", JSON.stringify(G.raw));
  G.unsynced = [];
  G.error = null;
  G.sel = sel;
  // An answer made here that the store now lists answered is confirmed: it needs no holding up any more.
  // Only when answers were made here (usually none): a key for every answered decision on each store batch (2,280 on the
  // PC) ran past the runtime's limit, and the window then said the store stopped answering (task P30.SS1.SH1.T13).
  if (G.done.size) {
    const ids = new Set([...G.done.keys()].map((k) => k.slice(k.lastIndexOf("|") + 1)));
    for (const r of G.raw) for (const x of r.items ?? []) if (x.answer && ids.has(String(x.key))) G.done.delete(sugKey(x.fleet ?? r.fleet, x.path ?? r.path, x.key));
  }
  // While the store is down an answer made here is the only change that shows (D8): it stays until the store is back
  // and lists it answered, however long that takes.
  if (!liveStale()) for (const [k, e] of G.done) if (Date.now() - e.at >= DONE_MS) G.done.delete(k);
  changed();
  G.projects = liveProjectsNow();
  G.liveRev = rev;
  G.at = G.okAt = Date.now();
  G.wasRead = true;
  G.busy = 0;
  checkMoreLoading();
  publishShared(G.projects);
  return true;
}

/**
 * Task P30.SS1.SH1.T13: a draw that finds newer values keeps the rows it has and reads the new ones in a task of its own,
 * then draws again. A page with no rows yet shows that it is reading for that moment: reading them inside its first draw
 * ran past the runtime's limit.
 */
export function syncForDraw(cx, sel = selectedFleet()) {
  if (!livePaged() || !liveUsable()) { liveSync(); return; }
  if (G.at && G.sel === sel && G.liveRev === liveRevNow()) return;
  if (G.syncing && Date.now() - G.syncing < 10000) return;
  G.syncing = Date.now();
  afterDraw(cx, async (cx) => {
    try { await warmPages(); liveSync(); } finally { G.syncing = 0; }
    decisionsDraw(cx);
  });
}

// Task P32.SS1.SH2.T41: all the page shows of its reads; what a press changes asks for its own draw. The Grilling rounds on
// it are the Assimilations' (assimilationsview.js).
const pageNews = () => {
  const assim = globalThis.__fvAssim;
  return liveNews(Boolean(G.at), G.rawRev ?? 0, projectsNews(G.projects), G.error, G.unsynced, G.sel, fleetChoicesNow(), oldText(), liveDown(),
    Object.entries(G.sug).map(([k, v]) => [k, v?.options ?? null]), [...G.done.keys()], assim?.list ?? null, assim?.shows ?? null,
    recentLimit(), Boolean(G.moreLoading), G.moreError ?? null);
};
export const decisionsDraw = (cx) => drawRead(G, cx, pageNews());
/** The view's own read came back: a suggestion that did not come is asked for again, and the page draws what changed. */
export function decisionsReread(cx) {
  if (Date.now() - (G.sugAt ?? 0) >= RETRY_MS && !G.sugRun) {
    G.sugRun = true;
    G.sugAt = Date.now();
    afterDraw(cx, async (cx) => { try { if (await ensureSuggestions().catch(() => false)) cx.notify(); } finally { G.sugRun = false; } });
  }
  decisionsDraw(cx);
}

export async function loadDecisions(force = false) {
  if (demo()) {
    G.raw = [];
    changed();
    G.unsynced = [];
    G.error = null;
    G.at = Date.now();
    publishShared([]);
    return [];
  }
  // A window just opened: its copy is on the way in.
  if (liveListed() && !liveUsable()) await liveListReady();
  // Task P26.SS4.SH1.T1: with the live store joined the page reads memory: no fleetctl program, no other machine.
  if (liveUsable()) { if (livePaged()) await warmPages(); liveSync(force); return G.raw; }
  if (!force && Date.now() - G.at < EVERY) return G.raw;
  if (G.busy && Date.now() - G.busy < 30000) {
    // A forced reload (after an answer) waits for the running one, which may have read the bearings before the
    // answer, and then reads again; it used to return at once (task P2.SS1.SH1.T41).
    if (!force || !G.flight) return G.raw;
    await G.flight.catch(() => {});
    if (G.busy && Date.now() - G.busy < 30000) return G.raw;
  }
  G.busy = Date.now();
  let release = () => {};
  G.flight = new Promise((r) => { release = r; });
  try {
    // Each fleet's `bearings --json` comes with the fleet-wide refresh (plan task 157); their groups stay apart.
    // Every fleet's bearings, whatever the selector shows: the page filters them, and the badge and the note of what
    // a one-fleet choice hides count them all (bug B44: "This fleet" hid ToolManager's question with nothing saying so).
    const sel = selectedFleet();
    const got = await selectedBearings(ALL_FLEETS, force);
    // The copy came in meanwhile: what the programs said (nothing, with the store out of reach) never takes its place. It did: the
    // first page of a window showed two decisions and then "Nothing waits on you" (task P30.SS1.SH1.T19).
    if (liveUsable()) { liveSync(true); G.busy = 0; G.flight = null; release(); return G.raw; }
    const ok = got.filter((g) => g.ok);
    // An offline machine marked unreachable in fleet ls is shown in the fleet selector, not as a broken page error.
    const choicesNow = fleetChoicesNow();
    const isKnownOffline = (fleet) => {
      const c = choiceOf(fleet, choicesNow);
      return Boolean(c && !c.all && !c.reachable);
    };
    G.error = got.filter((g) => !g.ok && !isKnownOffline(g.fleet)).map((g) => `${g.fleet}: ${g.err}`).join("; ") || null;
    const merged = mergeBearings(ok);
    if (ok.length || !got.length) G.raw = bearingsToRaw(merged);
    else G.raw = [];
    // A fleet that did not answer keeps its last warnings.
    const heard = new Set(ok.map((g) => (isLocalFleet(g.fleet) ? "local" : String(g.fleet))));
    G.unsynced = [...(merged.unsynced ?? []), ...(G.unsynced ?? []).filter((g) => got.length && !heard.has(g.fleet))];
    G.sel = sel;
    // A confirmed answer the bearings now list as answered needs no holding up any more.
    // Only when answers were made here (usually none): a key for every answered decision on each store batch (2,280 on the
  // PC) ran past the runtime's limit, and the window then said the store stopped answering (task P30.SS1.SH1.T13).
  if (G.done.size) {
    const ids = new Set([...G.done.keys()].map((k) => k.slice(k.lastIndexOf("|") + 1)));
    for (const r of G.raw) for (const x of r.items ?? []) if (x.answer && ids.has(String(x.key))) G.done.delete(sugKey(x.fleet ?? r.fleet, x.path ?? r.path, x.key));
  }
    for (const [k, e] of G.done) if (Date.now() - e.at >= DONE_MS) G.done.delete(k);
    changed();
    // The spacedock list carries no plan: load each spacedock's plan, so its blocked tasks are shown too.
    const listed = await listProjects().catch(() => null);
    if (!G.error) G.okAt = Date.now();
    if (listed) G.projects = await Promise.all(listed.map(async (p) => (p.loose ? p : { ...p, ...((await loadProject(p.slug).catch(() => null)) ?? {}) })));
    publishShared(G.projects);
    warnUnsynced();
  } catch (e) {
    G.error = String(e?.message ?? e);
    publishShared(G.projects);
  }
  G.at = Date.now();
  G.wasRead = true;
  G.busy = 0;
  G.flight = null;
  release();
  return G.raw;
}

// Suggested options for every open decision that has fewer than two options or only the fixed fallback, and every
// blocked plan task shown. A model's answer is final (`fleetctl hold suggest` keeps it); no answer is not, and is
// asked again after RETRY_MS. The asks run side by side (one can take most of a minute) after the page is drawn,
// which shows the fallback drop-down meanwhile; returns true when it learned something, so the page redraws.
export function suggestionWanted(had, now = Date.now()) {
  if (!had) return true;
  if (had.pending) return false;
  if (had.options && !had.fallback) return false;
  return now - had.at >= RETRY_MS;
}
export async function ensureSuggestions(projects = G.projects) {
  if (demo()) return false;
  const want = [];
  const seen = new Set();
  const live = liveUsable();
  const add = (fleet, id, path) => {
    // With the live store a page draw starts no program on another machine: only this machine's own decisions ask a
    // model for options; another machine's keep the fixed options until its own suggestions reach the store.
    if (live && !isLocalFleet(fleet)) return;
    const k = sugKey(fleet, path, id);
    if (seen.has(k) || !suggestionWanted(G.sug[k])) return;
    seen.add(k);
    want.push({ k, fleet, id, path });
  };
  for (const g of build(projects)) {
    for (const m of g.items) if (!m.answer && m.fallback && m.state !== "deferred") add(itemFleet(m.fleet, g), m.key, m.path ?? g.path);
    for (const it of g.plan) add(itemFleet(it.p?.fleet, g), String(it.x.id), it.p?.path ?? g.path);
  }
  for (const w of want) G.sug[w.k] = { ...(G.sug[w.k] ?? { options: null, at: 0 }), pending: true };
  if (want.length) changed();
  // One ask at a time (task P8.SS1.SH1.T81): side by side they took both of the page's fleetctl slots for minutes.
  const learned = [];
  for (const w of want) learned.push(await (async () => {
    const r = await fleetctlFor(w.fleet, ["hold", "suggest", w.id, ...(w.path ? ["--root", w.path] : []), "--json"]).catch(() => null);
    let got = null;
    try { got = JSON.parse(String(r?.out ?? r?.stdout ?? "null")); } catch {}
    const options = got?.options ?? null;
    const ok = Array.isArray(options) && options.length >= 2;
    G.sug[w.k] = { options: ok ? options : null, fallback: !ok || Boolean(got?.fallback) || options.every((o) => o?.fallback), at: Date.now() };
    changed();
    return true;
  })());
  G.sugAt = Date.now();
  return learned.length > 0;
  return learned;
}

// Task P10.SS1.SH1.T223: the folder a decision is answered in. Its row's path, else the page's groups, else the live
// listing or the machine's own `spacedock ls`; "" when none has it, and then nothing is sent. Never FleetView's own
// folder: on 21 Dec every answer ran with no --root ("not inside a git repository: .") because the windows held the
// decisions of a half-finished live load but no listing, and the dialog's own copy of the page has no groups.
export async function decisionRoot(d, fleet = d?.fleet ?? "local", id = d?.id ?? d?.key) {
  const known = knownRoot(d, fleet, id);
  if (known) return known;
  const name = d?.spacedock ?? d?.project;
  return name ? await spacedockRootOf(fleet, name) : "";
}
// The folder as far as this page knows it, with nothing asked.
function knownRoot(d, fleet, id) {
  if (d?.path) return String(d.path);
  const name = d?.spacedock ?? d?.project;
  return (G.raw ?? []).find((r) => (r.fleet ?? "local") === fleet && (r.project === name || (r.items ?? []).some((x) => x.key === id)))?.path ?? "";
}
// The options picked: `choice` is one option's text, or a list of texts (check boxes), or "__custom" / empty for own words alone.
const pickedOf = (choice) => (Array.isArray(choice) ? choice : choice && choice !== "__custom" ? [choice] : []);
const saidOf = (picked, words) => [picked.join("; "), words.trim()].filter(Boolean).join(". ");

/** How long an answer shown at the press waits for its save to begin: keeping the words may take this long (ownerkeep.js WAITS). */
export const SHOWN_MS = 26000;
/**
 * Task P30.SS2.SH4.T4: shows a decision decided at the press of "Record decision". Until then it came after the words were
 * kept, which starts a program: 0.5 to 1.1 s after the press, measured on a quiet machine. Returns what takes it back, for an
 * answer that is not kept or not recorded. It takes back only its own mark, never the one saveDecision puts in its place; a
 * press whose save never begins (its dialog was closed meanwhile) is taken back by itself.
 */
export function showDecided(given, choice, text) {
  const d = filledDecision(given ?? {});
  const id = d?.id ?? d?.key;
  const said = saidOf(pickedOf(choice), String(text ?? ""));
  if (d?.task || !id || !said) return () => {};
  const fleet = d.fleet ?? "local";
  const keys = markDone(fleet, [knownRoot(d, fleet, id), d.path ?? ""], id, said);
  const mine = new Map(keys.map((k) => [k, G.done.get(k)]));
  decStep(id, "shown decided");
  const back = () => {
    let any = false;
    for (const [k, e] of mine) if (G.done.get(k) === e) any = G.done.delete(k) || any;
    if (any) { changed(); publishShared(G.projects); }
  };
  later(G.shownMs ?? SHOWN_MS, back);
  return back;
}

// Task P30.SS1.SH1.T13: each step of an answer, with its time, in shared "mp.decSave" (the last 40), so a proof run can
// see where an answer that stays on "Working…" stopped: kept, folder found, fleetctl answer started and ended, closed.
export function decStep(id, step) {
  try {
    const was = shared("mp.decSave");
    const list = Array.isArray(was) ? was : [];
    setShared("mp.decSave", [...list, { id: String(id ?? ""), step: String(step).slice(0, 300), at: Date.now() }].slice(-40));
  } catch {}
}

// Called by the decision dialog (form.js). Answers the hold via `fleetctl answer`. Returns an error message or null.
// `input` (task P10.SS1.SH1.T234): the owner input the answer carries (`answer --input`), so an answer sent again after a
// restart answers once.
export async function saveDecision(given, choice, text, input = null) {
  const d = filledDecision(given ?? {});
  if (d?.task) return savePlanDecision(d, text, pickedOf(choice), input);
  const id = d?.id ?? d?.key;
  if (!id) return "Decision id is missing; reopen Decisions.";
  const picked = pickedOf(choice);
  const custom = picked.length === 0;
  const words = String(text ?? "");
  if (custom && words.trim() === "") return "Choose an option or write your decision.";
  const fleet = d.fleet ?? "local";
  decStep(id, "looking up its folder");
  const path = await decisionRoot(d, fleet, id);
  decStep(id, `folder: ${path || "none"}`);
  if (!path) return noRootError(d.spacedock ?? d.project, fleet);
  const texts = optTexts(d.options);
  let args;
  if (custom) {
    args = answerArgs({ path }, { id, options: texts }, { mode: "custom", words });
  } else if (d.filled) {
    // The options shown are not on the hold's record: the chosen option goes as the answer's words.
    args = answerArgs({ path }, { id, options: texts }, { mode: "custom", words: [picked.join("; "), words.trim()].filter(Boolean).join(". ") });
  } else {
    const idxs = picked.map((c) => texts.indexOf(c));
    if (idxs.every((i) => i >= 0)) {
      args = answerArgs({ path }, { id, options: texts }, { mode: "option", indexes: idxs, words });
    } else {
      args = ["answer", id, "--by", answerBy(), ...(path ? ["--root", path] : []), ...picked.flatMap((c) => ["--option", String(c)])];
      if (words.trim() !== "") args.push("--words", words);
    }
  }
  if (!args) return "Choose an option or write your decision.";
  // The answer goes to the fleet that owns the decision: `fleetctl --fleet <f> answer ...`.
  const said = saidOf(picked, words);
  // Shown decided now, before fleetctl has written it down (that takes about two seconds here): on 23 Dec the owner saw his
  // answer nowhere and gave it again two minutes later (task P30.SS1.SH1.T13, message 30). An answer that then fails is
  // taken back, and the dialog or a notice says why.
  // An answer sent again after it failed is not shown decided meanwhile: its row keeps saying why it waits.
  const keys = input && inputState(input)?.err ? [] : markDone(fleet, [path, d.path ?? ""], id, said);
  let err = "The answer was not recorded.";
  try {
    decStep(id, `fleetctl answer on ${fleet}`);
    const r = await fleetctlUrgent(fleet, withInputArg(args, input));
    decStep(id, `fleetctl answer ended: ${r?.ok ? "ok" : String(r?.err ?? "failed").split(/\r?\n/)[0]}`);
    err = await lockIn(fleet, path, id, r, said, d.path ?? "");
  } finally {
    if (err) {
      for (const k of keys) G.done.delete(k);
      changed();
      publishShared(G.projects);
    }
  }
  return err;
}

// Whether `fleetctl hold list --json` (one spacedock's open decisions) still lists decision `id`; null when the
// output is not that list, so nothing can be said (task P10.SS1.SH1.T75: that read as "no longer open").
export function stillOpen(out, id) {
  let list;
  try { list = JSON.parse(String(out ?? "")); } catch { return null; }
  if (!Array.isArray(list)) return null;
  return list.some((h) => String(h?.id ?? "") === String(id));
}
// Whether a fleetctl error is only the machine's exec limit being full ("JSON-RPC error -32000 (unavailable): 16 execs
// are running already"): the read was never run, and the same read a moment later is answered.
export function execLimitFull(err) {
  return /\d+ execs are running already/i.test(String(err ?? ""));
}
// How long the confirming read waits before each new try while the machine's exec limit is full (task
// P10.SS1.SH1.T157): about 20 s in all. Tests set G.busyWaits to zeros.
export const BUSY_WAITS = [1000, 2000, 3000, 4000, 5000, 5000];
// The decision's own spacedock read again after `fleetctl answer`. On 19 Dec the read of fc-fedora (reached through the
// Mac) failed only because the Mac ran 16 execs already, and the dialog said the decision may still be open though it
// was recorded; a full exec limit is now waited out briefly and the read tried again.
async function confirmRead(fleet, path) {
  const args = ["hold", "list", ...(path ? ["--root", path] : []), "--json"];
  const waits = G.busyWaits ?? BUSY_WAITS;
  let check = await fleetctlUrgent(fleet, args, { write: false });
  for (const ms of waits) {
    if (check.ok || !execLimitFull(check.err)) break;
    await pause(ms);
    check = await fleetctlUrgent(fleet, args, { write: false });
  }
  return check;
}

// Task P26.SS4.SH1.T1: how long an answer made here waits for the store to push it back before it is checked on its
// spacedock. The feed puts a record within a second, so a long wait means the feed or the store is behind.
export const LIVE_CONFIRM_MS = 20000;
/** Task P30.SS1.SH1.T13: how long after an answer the store is polled for it. */
export const LIVE_POLL_AFTER_MS = 4000;
// `keys`: where markDone kept the answer. Task P10.SS1.SH1.T223: through `later` (lib.js), since a mod has no setTimeout;
// the first answer that reached this code in a real window showed "`setTimeout` is not available" in the dialog.
function confirmLater(fleet, path, id, keys) {
  later(G.confirmMs ?? LIVE_CONFIRM_MS, async () => {
    if (!keys.some((k) => G.done.has(k))) return; // the store pushed it back: confirmed
    const check = await confirmRead(fleet, path).catch(() => null);
    if (!keys.some((k) => G.done.has(k))) return;
    if (check?.ok && stillOpen(check.out, id) === true) {
      for (const k of keys) G.done.delete(k);
      changed();
      publishShared(G.projects);
      try { notify({ title: "Decision not recorded", body: `${path || "its spacedock"} still lists ${id} as open after the answer. Reopen Decisions and answer it again.`, level: "error", timeout: 15000 }); } catch {}
    }
  });
}
// The page shows decision `id` decided at once: kept under the folder it was answered in and under the path its row
// holds, which differ when the row had none and the folder was looked up (task P10.SS1.SH1.T223). Returns the keys.
function markDone(fleet, paths, id, said) {
  const keys = [...new Set(paths.map((p) => sugKey(fleet, p, id)))];
  changed();
  for (const k of keys) G.done.set(k, { at: Date.now(), answer: { key: String(id), choice: "", text: said || "Decided", words: said, at: new Date().toISOString() } });
  publishShared(G.projects); // the badge counts it decided at once, before the reload
  return keys;
}

// After `fleetctl answer`: an error message for the dialog, or null once the answer is on record. Task
// P2.SS1.SH1.T41: the dialog closed as saved on fleetctl's exit code alone and the decision could stay open, so
// the decision's own spacedock is read again and must no longer list it open; then the page shows it decided at
// once, even before the bearings catch up.
// `rowPath`: the path the decision's row holds, when the folder it was answered in had to be looked up.
async function lockIn(fleet, path, id, r, said, rowPath = path) {
  let err = null;
  // Pressed twice (two dialogs, or a second press while the first answer went through): the decision is on record,
  // which is what was asked, so it counts as recorded (task P8.SS1.SH1.T81).
  if (!r?.ok && /is already answered/i.test(String(r?.err ?? ""))) r = { ...r, ok: true, out: r.err };
  if (!r?.ok) err = r?.err || "Could not record the decision.";
  else if (liveUsable()) {
    // Task P26.SS4.SH1.T1: the answer is on record (fleetctl said so). The page shows it decided at once; the store
    // pushes it back after the watcher feeds it, and that confirms it (liveSync drops the held answer). If the store
    // has not pushed it back after LIVE_CONFIRM_MS, the decision's own spacedock is read once, as before.
    confirmLater(fleet, path, id, markDone(fleet, [path, rowPath], id, said));
    // Task P30.SS1.SH1.T13: the store is asked again shortly after (the watcher feeds the record within a second or two),
    // so the saved copy holds the answer; waiting for the 5-minute poll, a window closed meanwhile reopened showing it open.
    later(G.pollAfterMs ?? LIVE_POLL_AFTER_MS, () => livePollNow());
  } else {
    const check = await confirmRead(fleet, path);
    const open = check.ok ? stillOpen(check.out, id) : null;
    const where = `${path || "its spacedock"}${isLocalFleet(fleet) ? "" : ` on ${fleet}`}`;
    const terminal = `fleetctl ${isLocalFleet(fleet) ? "" : `--fleet ${fleet} `}answer ${id}${path ? ` --root "${path}"` : ""} --words "..."`;
    if (open === true) {
      const told = String(r.out ?? "").trim();
      err = `Not recorded: ${where} still lists ${id} as open after fleetctl answer${told ? ` (it said: ${told})` : ""}. Try Record decision again; if it stays open, answer it in a terminal: ${terminal}`;
    } else if (open === null) {
      // Task P10.SS1.SH1.T75: a check that failed or said nothing readable counted as recorded, so a lost answer
      // looked recorded. It is not shown decided unless its spacedock was read and no longer lists it open.
      const why = check.ok ? "its answer could not be read" : String(check.err || "no answer").split(/\r?\n/)[0];
      err = `Not confirmed: fleetctl answer ran, but reading ${where} again failed (${why}), so ${id} may still be open. Reopen Decisions to see; if it is still open, answer it in a terminal: ${terminal}`;
    } else markDone(fleet, [path, rowPath], id, said);
  }
  // Read again either way: after a failure the page must know a decision put on record half way (task P8.SS1.SH1.T70).
  // Not waited for (task P8.SS1.SH1.T81): the reload reads every fleet and every spacedock's plan and can take
  // minutes behind the page's other reads, and the dialog stayed on "Working…" all that time. The page shows the
  // answer at once (G.done) and redraws when the reload ends.
  G.at = 0;
  // Task P30.SS1.SH1.T13: as work of no view; started from the dialog it ended when the dialog closed.
  G.after = freeTask(() => loadDecisions(true)).catch(() => {});
  return err;
}

// A decision on a blocked plan task with no decision on record: the question goes on record with
// `fleetctl hold <task>`, then the words are its answer. Returns an error message or null.
const withInputArg = (args, input) => (args && input ? [...args, "--input", String(input)] : args);
async function savePlanDecision(given, text, picked = [], input = null) {
  const words = String(text ?? "");
  const fleet = given.fleet ?? "local";
  const opts = (given.options ?? []).map(optionDetail).filter((o) => o.text);
  const withOptions = opts.length >= 2;
  const idxs = withOptions ? picked.map((c) => opts.findIndex((o) => o.text === c)).filter((i) => i >= 0) : [];
  if (idxs.length === 0 && words.trim() === "") return withOptions ? "Choose an option or write your decision." : "Write your decision.";
  // Task P10.SS1.SH1.T223: the hold and its answer both name the task's spacedock folder; with none found nothing is sent.
  const root = await decisionRoot(given, fleet, String(given.task));
  if (!root) return noRootError(given.spacedock ?? given.project, fleet);
  const d = { ...given, path: root };
  // A decision on this task already on record and still open (an earlier answer that did not go through):
  // answer that one, never hold a second (task P8.SS1.SH1.T70). The chosen option goes as words, since
  // its options on record may differ from the ones this dialog showed.
  const half = (G.halfway ??= new Map()).get(`${fleet}|${d.task}`);
  const open = (half ? { key: half.id, path: half.path } : null) ?? (G.raw ?? []).filter((r) => (r.fleet ?? "local") === fleet).flatMap((r) => r.items ?? [])
    .find((m) => !m.answer && m.links.includes(String(d.task)) && (!d.path || !m.path || normPath(m.path) === normPath(d.path)));
  if (open) {
    const said = [idxs.map((i) => opts[i].text).join("; "), words.trim()].filter(Boolean).join(". ");
    const r = await fleetctlUrgent(fleet, withInputArg(answerArgs({ path: open.path || d.path }, { id: open.key, options: [] }, { mode: "custom", words: said }), input));
    const err = await lockIn(fleet, open.path || d.path, open.key, r, said, open.path ?? "");
    if (!err) G.halfway.delete(`${fleet}|${d.task}`);
    return err;
  }
  // The question goes on record with its options (suggested ones, or the one placeholder), then it is answered.
  const held = await fleetctlUrgent(fleet, withOptions ? planOptionHoldArgs(d, opts) : planHoldArgs(d));
  if (!held.ok) return held.err || "Could not put the decision on record.";
  const id = heldId(held.out ?? held.stdout);
  if (!id) return "The decision was put on record but its id could not be read; reopen Decisions and decide it there.";
  const answer = idxs.length
    ? answerArgs({ path: d.path }, { id, options: opts.map((o) => o.text) }, { mode: "option", indexes: idxs, words })
    : answerArgs({ path: d.path }, { id, options: [PLAN_OPTION] }, { mode: "custom", words });
  const r = await fleetctlUrgent(fleet, withInputArg(answer, input));
  const err = await lockIn(fleet, d.path, id, r, [idxs.map((i) => opts[i].text).join("; "), words.trim()].filter(Boolean).join(". "), given.path ?? "");
  if (err) G.halfway.set(`${fleet}|${d.task}`, { id, path: d.path, at: Date.now() });
  return err;
}

// The decision a row's Decide button opens in the dialog.
export function rowDecision(g, d) {
  return {
    project: d.project,
    // The spacedock's own name, for finding its folder when the row has none (task P10.SS1.SH1.T223).
    spacedock: d.project,
    // As the row holds it (its answer is kept under it, doneAnswer); with none, saveDecision looks the folder up.
    path: d.path ?? g.path,
    id: d.key,
    key: d.key,
    title: d.title,
    options: d.details ?? d.options,
    multi: Boolean(d.multi),
    recommended: d.recommended,
    blocking: d.blocking,
    note: d.note,
    why: d.fallback ? [d.why, FALLBACK_NOTE].filter(Boolean).join("\n\n") : d.why,
    ...(d.fallback ? { whyLabel: "About this decision" } : {}),
    filled: Boolean(d.filled),
    answer: d.answer,
    fleet: itemFleet(d.fleet, g),
  };
}

// "decide:<id>" (palette.js): the dialog of an open decision or a blocked plan task, as its Decide button opens it,
// so a check can show it without the pointer. Returns the decision, or null when nothing open has that id.
export async function decisionById(id) {
  if (!G.at) await loadDecisions(true);
  const sel = selectedFleet();
  for (const g of build(filterByFleet(G.projects, sel), sel)) {
    const d = g.items.find((x) => x.key === id && !x.answer);
    if (d) return rowDecision(g, d);
    const it = g.plan.find((x) => String(x.x.id) === id);
    if (it) return planDecision(g, it, G.sug[sugKey(itemFleet(it.p?.fleet, g), it.p?.path ?? g.path, it.x.id)]);
  }
  return null;
}

// ------------------------------------------------------------ view
const ALERT = { red: ["Red alert · work is stopped waiting on you", BAD], yellow: ["Yellow alert · work continues while these wait", WARN], finished: ["Yellow alert · these wait on you, and no work is stopped", WARN] };
const openTask = ({ x, p }) => (_e, cx) => {
  selectProject(p.slug, "tasks"); showCenter("mp-view");
  modOf("taskpanel", () => import("./taskpanel.js")).then((m) => m.openTaskPanel(p.slug, x.id)).catch(() => {});
  cx?.stop_propagation?.();
};

// The recommended option(s) of a row, for the list line; the plain-string shape recommends the first.
const recText = (d) => {
  const o = d.details ?? normalizeOptions(d.options);
  return o.filter((x) => x.recommended).map((x) => x.text).join(" · ") || d.options[0];
};
// Task P30.SS1.SH1.T32: a row a machine not heard from listed last says so, and how old it is.
const agedChip = (fleet, aged) => div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${WARN}22`).text_size(T.text.xs).font_medium().text_color(WARN).child(`${fleetLabel(fleet)} ${aged}`);
const reasonOf = (d, text) => { const r = (d.details ?? []).find((x) => x.text === text)?.reason; return r ? `: ${r}` : ""; };
/**
 * Task P30.SS1.SH1.T64: the rows of one page of the list. Every draw drew every decision ever decided, 40 ms for 250 of them:
 * with the machine a little slower the runtime cut each draw off, and the page before it stayed under this one's header.
 * What waits comes first, over every spacedock; then the decided ones. `lists`: [{ g, rows }], a row being { open, ... }.
 * Gives the same shape with this page's rows, each spacedock's in their own order, and how many are before and after them.
 */
export const DEC_PAGE = 40;
export function decisionPage(lists, page = 0, size = DEC_PAGE) {
  const all = [];
  for (const open of [true, false]) for (const l of lists) for (const r of l.rows) if (Boolean(r.open) === open) all.push(r);
  const last = Math.max(0, Math.ceil(all.length / size) - 1);
  const at = Math.min(last, Math.max(0, page));
  const on = new Set(all.slice(at * size, (at + 1) * size));
  return { page: at, before: at * size, after: Math.max(0, all.length - (at + 1) * size), total: all.length,
    lists: lists.map((l) => ({ g: l.g, rows: l.rows.filter((r) => on.has(r)) })).filter((l) => l.rows.length) };
}
export function decisionsView(ws, t, cx, openForm) {
  const sel = selectedFleet();
  shared("mp.decNotice"); // read, so a change of it draws the page again
  shared("mp.decMore"); // read, so Reading… ending on its own clock draws the page again
  syncForDraw(cx, sel); // the live values, when the store is joined: the page draws from memory (task P26.SS4.SH1.T1)
  if ((!G.at && !G.busy) || G.sel !== sel) afterDraw(cx, async (cx) => { await loadDecisions(G.sel !== sel); cx.notify(); if (await ensureSuggestions().catch(() => false)) cx.notify(); });
  // A suggestion that did not come is asked for again while the page is open (never a final no-answer).
  else if (Date.now() - (G.sugAt ?? 0) >= RETRY_MS && !G.sugRun) {
    G.sugRun = true;
    G.sugAt = Date.now();
    afterDraw(cx, async (cx) => { try { if (await ensureSuggestions().catch(() => false)) cx.notify(); } finally { G.sugRun = false; } });
  }
  drawn(G, pageNews());
  // G.projects holds each spacedock with its plan (loadDecisions); the workspace's list has no tasks.
  const all = G.projects?.length ? G.projects : Array.isArray(ws?.projects) ? ws.projects : [];
  const projects = filterByFleet(all, sel);
  // Bug B46: the rows come from the one definition the badge and the header use (decisionsWaiting); the page no
  // longer publishes a count of its own.
  const groups = decisionsWaiting(all, sel).groups;
  const choices = fleetChoicesNow();
  const hidden = hiddenByFleet(all, sel, choices);
  const selChoice = sel !== ALL_FLEETS ? choiceOf(sel, choices) : null;
  const selOffline = Boolean(selChoice && !selChoice.all && !selChoice.reachable);
  // A spacedock filter (a chip, or a spacedock's own Decisions button) lasts while the page stays open: opening
  // Decisions again (the activity bar, a new mp.view) shows every spacedock (bug B46: a chip picked earlier stayed
  // on, so the page listed one spacedock's rows under a badge that counted them all).
  const v = shared("mp.view") ?? {};
  const vKey = `${v.slug ?? ""}|${v.at ?? ""}`;
  if (vKey !== G.lastSlug) {
    G.lastSlug = vKey;
    const p = v.slug ? (projects ?? []).find((x) => x.slug === v.slug) : null;
    G.filter = p ? projectBase(p) : null;
    G.whose = "mine"; // the page opens on what waits for the owner (task P28.SS5.SH1.T1)
    resetRecentLimit();
    G.moreSeq = (G.moreSeq ?? 0) + 1;
    G.moreLoading = false;
    G.moreTarget = undefined;
    G.moreError = null;
  }
  const bar0 = fleetBar(t, cx, "mp-dec-fleet");
  // Task P10.SS1.SH1.T68: an offline machine (e.g. ROG) never breaks the view; selecting it shows a calm notice
  // with one click back to all reachable fleets.
  const offlineNote = selOffline ? h_flex().id("mp-dec-offline").gap(T.sp.sm).items_center().cursor_pointer()
    .tooltip("This machine is offline right now. Click to show every reachable fleet.")
    .on_click((_e, cx2) => { setSelectedFleet(ALL_FLEETS); cx2.notify(); })
    .child(iconEl("alert", WARN, 13))
    .child(div().text_size(T.text.sm).font_medium().text_color(WARN).whitespace_normal()
      .child(`${selChoice.label} ${selChoice.reason === NOT_JOINED ? "has no values here" : "is offline"} (${selChoice.reason || "unreachable"})${hidden ? ` · ${hidden.n} waiting on other machines hidden (${hidden.names.join(", ")})` : ""} · click to show all fleets`)) : null;
  // Bug B44: what the one-fleet choice hides, said on the page with one click back to every fleet.
  const note = !offlineNote && hidden ? h_flex().id("mp-dec-hidden").gap(T.sp.sm).items_center().cursor_pointer().tooltip("The fleet selector shows one fleet, so other machines' decisions are not listed. Click to show every fleet.")
    .on_click((_e, cx2) => { setSelectedFleet(ALL_FLEETS); cx2.notify(); })
    .child(iconEl("alert", WARN, 13)).child(div().text_size(T.text.sm).font_medium().text_color(WARN).whitespace_normal().child(hidden.label)) : null;
  const alarm = unsyncedBanner(t) ?? waitingAnswersBanner(t);
  const orphans = G.tab === "prompts" ? [] : unlistedAnswers(groups);
  const lost = orphans.length ? unlistedCard(t, orphans) : null;
  const bar = offlineNote || note || alarm || lost ? v_flex().gap(T.sp.sm).when(Boolean(alarm), (el) => el.child(alarm)).child(bar0).when(Boolean(offlineNote), (el) => el.child(offlineNote)).when(Boolean(note), (el) => el.child(note)).when(Boolean(lost), (el) => el.child(lost)) : bar0;
  // Task P8.SS1.SH1.T65: an Assimilation's open grilling round is drawn as its own piece (a drop-down and a text box
  // per question, Accept all), the same one its Grilling tab shows; its hold is not listed again as a plain row.
  const grill = grillingSection(t);
  if (!groups.length) {
    if (!G.at) return v_flex().gap(T.sp.xl).child(bar).when(Boolean(grill), (el) => el.child(grill)).child(skeleton(t, 4));
    return v_flex().gap(T.sp.xl).child(bar)
      .when(Boolean(G.error), (el) => el.child(selectable(t, "mp-sel-error", `Could not read the decisions: ${G.error}`, { color: WARN })))
      .when(Boolean(grill), (el) => el.child(grill))
      .when(!grill && !lost, (el) => el.child(empty(t, selOffline ? (selChoice.reason === NOT_JOINED ? `${selChoice.label} has not joined the live store, so its decisions are not known here.` : `${selChoice.label} is offline right now.`) : G.error ? `Whether a decision waits on you is not known. ${lastGood()} The page tries again by itself.` : oldText() ? (liveDown() ? `No decision was open ${oldText()}. Whether one waits now is not known.` : "Reading the decisions…") : noneText(hidden ? "Nothing waits on you in the fleet shown." : "Nothing waits on you."))));
  }
  // Task P30.SS1.SH1.T91: each tab counts only what it lists.
  const onTab = G.tab === "prompts" ? "prompts" : "decisions";
  // Task P28.SS5.SH1.T1: the Decisions tab lists what waits for the owner, or what the levels below hold.
  const theirs = onTab === "decisions" && G.whose === "others";
  const countOf = (g) => (theirs ? g.others ?? 0 : tabWaiting(g, onTab));
  const nOthers = groups.reduce((n, g) => n + (g.others ?? 0), 0);
  const total = groups.reduce((n, g) => n + countOf(g), 0);
  // Rows kept from before a read that failed stay; no nought is said of them (the rule of mailbox.js).
  const counted = (n) => (n || decisionsRead() ? String(n) : "–");
  const chip =(id, label, n, on, color, pick) => h_flex().id(id).h(T.h.btn).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => { G.filter = pick; cx.notify(); })
    .when(Boolean(color), (e) => e.child(div().size(T.dot).rounded_full().bg(color)))
    .child(div().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(label))
    .child(div().text_size(T.text.xs).text_color(t.dim).child(counted(n)));
  const chips = h_flex().id("mp-dec-chips").flex_wrap().gap(T.sp.xxs).items_center()
    .child(chip("mp-dec-c-all", "All spacedocks", total, !G.filter, null, null))
    .children(groups.map((g) => chip(`mp-dec-c-${safe(g.key)}`, g.project, countOf(g), G.filter === g.key, !theirs && g.level && tabWaiting(g, onTab) ? ALERT[g.level][1] : null, g.key)));
  const TONE = { info: INFO, ok: OK, bad: BAD };
  const row = (g, d) => {
    const a = d.answer;
    const said = a ? ([a.choice, a.text].filter(Boolean).join(" · ") || a.words || "") : null;
    const pub = a ? publishNote(d.publish) : null;
    const open = (_e, cx) => {
      openForm("decision", { decision: rowDecision(g, d) });
      cx.stop_propagation();
    };
    // A decision of another fleet in a shared group may carry the same id as one of this group's fleet (bug B28).
    const rid = `${safe(g.key)}-${safe(d.key)}${d.fleet && d.fleet !== g.fleet ? `-${safe(d.fleet)}` : ""}`;
    // Every word of the row can be selected and copied; its paths open from the row's spacedock (P4.SS1.SH1.T8).
    const where = { root: d.path ?? g.path, fleet: itemFleet(d.fleet, g) };
    const sel = (part, text, look = {}) => selectable(t, `mp-sel-${rid}-${part}`, text, { ...where, ...look });
    const decided = a ? `${autoAnswer(a) ? "Decided automatically" : decidedBy(a)} ${String(a.at).slice(0, 10)}: ${said}` : "";
    const others = d.options.length > 1 ? (d.recommended ? d.options.filter((x) => !(d.details ?? normalizeOptions(d.options)).some((y) => y.recommended && y.text === x)) : d.options) : [];
    const bullets = others.map((o) => `• ${o}${reasonOf(d, o)}`);
    const notice = a ? null : noticeFor([String(d.key), ...(d.links ?? [])], d.project, itemFleet(d.fleet, g));
    const links = refLinks(t, `mp-sel-${rid}`, [d.title, d.recommended ? recText(d) : "", d.why, d.note, ...bullets, said, pub?.text], where);
    return h_flex().id(`mp-dec-${rid}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_start()
      .child(div().flex_none().w(64).pt(T.sp.xxs).text_size(T.text.sm).font_medium().text_color(a ? t.dim : t.foreground).child(shortKey(d.key)))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
        .child(h_flex().gap(T.sp.md).items_center()
          .child(div().flex_1().min_w(0).child(sel("title", d.title, { size: T.text.base, weight: 500 })))
          .when(Boolean(d.aged) && !a, (el) => el.child(agedChip(d.fleet, d.aged)))
          .when(d.blocking && !a, (el) => el.child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${BAD}22`).text_size(T.text.xs).font_medium().text_color(BAD).child("Blocks work")))
          .when(d.state === "deferred" && Boolean(d.until) && !a, (el) => el.child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${WARN}22`).text_size(T.text.xs).font_medium().text_color(WARN).child(`Deferred until ${d.until}`))))
        .when(Boolean(notice), (el) => el.child(noticeBox(rid, notice, sel)))
        .when(d.options.length > 0 && d.recommended, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${OK}22`).text_size(T.text.xs).font_medium().text_color(OK).child("Recommended"))
          .child(div().flex_1().min_w(0).child(sel("rec", recText(d), { size: T.text.base, weight: 500 })))))
        .when(Boolean(d.why), (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child("Why"))
          .child(div().flex_1().min_w(0).child(sel("why", d.why, { size: T.text.base, line: T.lh.base })))))
        .when(Boolean(d.refused) && !a, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child("Refused lines"))
          .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
            .child(sel("refused", d.refused?.lines || "(the screen showed no lines)", { size: T.text.sm, line: T.lh.sm, color: WARN }))
            .child(h_flex().child(button(t, `mp-dec-term-${rid}`, "Show its terminal", (_e, cx) => { showAgentTerminal(null, d.refused.agent, { address: d.refused.address, remote: d.refused.remote }); cx.stop_propagation(); }, { small: true }))))))
        .when(Boolean(d.fallback) && !a, (el) => el.child(sel("fallback", FALLBACK_NOTE, { color: t.muted })))
        .when(Boolean(d.note), (el) => el.child(sel("note", d.note, { size: T.text.base, line: T.lh.base })))
        .when(d.options.length > 1, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child(d.recommended ? "Other options" : "Options"))
          .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs).children(bullets.map((b, i) => sel(`opt${i}`, b, { color: t.muted, line: T.lh.sm }))))))
        .when(d.also.length > 0, (el) => el.child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().w(84).text_size(T.text.xs).font_medium().text_color(t.muted).child("In the plan"))
          .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs).children(d.also.map((it) => div().id(`mp-dec-a-${rid}-${safe(it.x.id)}`)
            .text_size(T.text.sm).text_color(t.accent).cursor_pointer().whitespace_normal().hover((s) => s.text_color(t.foreground))
            .tooltip("Open the task").on_click(openTask(it)).child(`#${it.x.id} ${it.x.title}`))))))
        .when(Boolean(a), (el) => el.child(h_flex().gap(T.sp.sm).items_start().text_size(T.text.sm).text_color(OK)
          .child(div().flex_none().pt(T.sp.xxs).child(iconEl("check-circle", OK, T.icon.row))).child(div().flex_1().min_w(0).child(sel("answer", decided, { color: OK })))))
        .when(Boolean(pub), (el) => el.child(h_flex().id(`mp-dec-pub-${rid}`).gap(T.sp.sm).items_start().text_size(T.text.sm).text_color(TONE[pub.tone])
          .child(div().flex_none().pt(T.sp.xxs).child(iconEl(pub.icon, TONE[pub.tone], T.icon.row))).child(div().flex_1().min_w(0).child(sel("pub", pub.text, { color: TONE[pub.tone] })))))
        .when(Boolean(links), (el) => el.child(links)))
      .when(!a, (el) => el.child(v_flex().id(`mp-dec-holder-${rid}`).flex_none().w(150).pt(T.sp.xxs).gap(T.sp.xxs)
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child("Held by"))
        .child(sel("holder", holderNote(asHeld(d)), { color: mine(d) ? t.foreground : t.muted }))))
      .when(!a, (el) => el.child(div().flex_none().child(button(t, `mp-dec-b-${rid}`, "Decide", open, { primary: true, small: true }))));
  };
  const planRow = (g, it) => {
    const { x, p } = it;
    const sg = G.sug[sugKey(itemFleet(p?.fleet, g), p?.path ?? g.path, x.id)];
    // The suggested options, else the fixed blocked-task fallback (plan task P8.SS1.SH1.T52).
    const opts = sg?.options?.length >= 2 ? sg.options : fallbackOptions("task", x.title);
    const fixed = !(sg?.options?.length >= 2) || Boolean(sg?.fallback);
    const why = [x.blocked_reason, String(x.desc ?? "").split("\n")[0]].filter(Boolean).join(" · ");
    const rid = `p-${safe(g.key)}-${safe(x.id)}`;
    const where = { root: p?.path ?? g.path, fleet: itemFleet(p?.fleet, g) };
    const sel = (part, text, look = {}) => selectable(t, `mp-sel-${rid}-${part}`, text, { ...where, ...look });
    const bullets = opts.map((o) => `• ${o.text}${o.reason ? `: ${o.reason}` : ""}`);
    const notice = noticeFor([String(x.id)], p?.name, where.fleet);
    const links = refLinks(t, `mp-sel-${rid}`, [x.title, why, ...bullets], where);
    return h_flex().id(`mp-dec-p-${safe(g.key)}-${safe(x.id)}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_start()
      .child(div().flex_none().w(64).pt(T.sp.xxs).text_size(T.text.sm).font_medium().text_color(t.foreground).child(shortPlanId(x.id)))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
        .child(h_flex().gap(T.sp.md).items_center()
          .child(div().flex_1().min_w(0).child(sel("title", x.title, { size: T.text.base, weight: 500 })))
          .when(Boolean(agedText(p?.fleet)), (el) => el.child(agedChip(p.fleet, agedText(p.fleet))))
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${INFO}22`).text_size(T.text.xs).font_medium().text_color(INFO).child("From the plan")))
        .when(Boolean(notice), (el) => el.child(noticeBox(rid, notice, sel)))
        .when(Boolean(why), (el) => el.child(sel("why", why, { color: t.muted, line: T.lh.sm })))
        .child(h_flex().gap(T.sp.md).items_start()
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${OK}22`).text_size(T.text.xs).font_medium().text_color(OK).child("Recommended"))
          .child(div().flex_1().min_w(0).child(sel("rec", opts.filter((o) => o.recommended).map((o) => o.text).join(" · ") || opts[0].text, { size: T.text.base, weight: 500 }))))
        .child(v_flex().gap(T.sp.xxs).children(bullets.map((b, i) => sel(`opt${i}`, b, { color: t.muted, line: T.lh.sm }))))
        .when(fixed && Boolean(sg), (el) => el.child(sel("fallback", FALLBACK_NOTE, { color: t.muted })))
        .when(Boolean(links), (el) => el.child(links))
        .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal()
          .child(`Blocked in ${p.name}; decide here, or open the task.`)))
      .child(h_flex().flex_none().gap(T.sp.sm).items_center()
        .child(button(t, `mp-dec-pb-${safe(g.key)}-${safe(x.id)}`, "Open task", openTask(it), { small: true }))
        .child(button(t, `mp-dec-pd-${safe(g.key)}-${safe(x.id)}`, "Decide", (_e, cx) => { openForm("decision", { decision: planDecision(g, it, G.sug[sugKey(itemFleet(it.p?.fleet, g), it.p?.path ?? g.path, it.x.id)]) }); cx.stop_propagation(); }, { primary: true, small: true })));
  };
  // Task P21.SS1.SH1.T2: a permission prompt, answered Allow once, Allow for the session or Deny.
  const promptRow = (g, d) => {
    const rid = `pr-${safe(g.key)}-${safe(d.key)}`;
    const where = { root: d.path ?? g.path, fleet: itemFleet(d.fleet, g) };
    const sel2 = (part, text, look = {}) => selectable(t, `mp-sel-${rid}-${part}`, text, { ...where, ...look });
    const left = expiresNote(d.expires);
    const answerWith = (text) => (_e, cx2) => {
      cx2.stop_propagation();
      G.promptBusy = d.key;
      cx2.notify();
      cx2.spawn(async (cx3) => {
        const err = await saveDecision(rowDecision(g, d), text, "");
        G.promptBusy = null;
        G.promptError = err || null;
        cx3.notify();
      });
    };
    const busy = G.promptBusy === d.key;
    return h_flex().id(`mp-dec-${rid}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_start()
      .child(div().flex_none().w(64).pt(T.sp.xxs).text_size(T.text.sm).font_medium().text_color(t.foreground).child(shortKey(d.key)))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
        .child(h_flex().gap(T.sp.md).items_center()
          .child(div().flex_1().min_w(0).child(sel2("title", d.title, { size: T.text.base, weight: 500 })))
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${INFO}22`).text_size(T.text.xs).font_medium().text_color(INFO).child("Permission")))
        .when(Boolean(d.why), (el) => el.child(sel2("why", d.why, { color: t.muted, line: T.lh.sm })))
        .when(Boolean(left), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(left)))
        .when(Boolean(d.gates?.id), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(d.note))))
      .child(h_flex().flex_none().gap(T.sp.sm).items_center()
        .child(button(t, `mp-dec-pa1-${rid}`, busy ? "Working…" : PROMPT_ANSWERS[0], answerWith(PROMPT_ANSWERS[0]), { primary: true, small: true }))
        .child(button(t, `mp-dec-pa2-${rid}`, PROMPT_ANSWERS[1], answerWith(PROMPT_ANSWERS[1]), { small: true }))
        .child(button(t, `mp-dec-pa3-${rid}`, PROMPT_ANSWERS[2], answerWith(PROMPT_ANSWERS[2]), { small: true })));
  };
  const held = grillingHolds();
  const listed = (g) => (G.tab === "prompts"
    ? g.items.filter((d) => promptOpen(d)).map((d) => ({ open: true, draw: () => promptRow(g, d) }))
    : theirs ? g.items.filter((d) => !d.answer && !mine(d)).map((d) => ({ open: true, draw: () => row(g, d) }))
    : [...g.items.filter((d) => !held.has(String(d.key)) && !isPrompt(d) && (d.answer || mine(d))).map((d) => ({ open: !d.answer, draw: () => row(g, d) })),
      ...g.plan.map((it) => ({ open: true, draw: () => planRow(g, it) }))]);
  const group = ({ g, rows: drawn }) => {
    // What only a machine not heard from lists may still wait there: never "All decided" (task P30.SS1.SH1.T32).
    const old = oldText();
    const here = tabWaiting(g, onTab);
    const [label, color] = g.level && here ? ALERT[!g.working && !g.stops ? "finished" : g.level] :g.aged ? [`Not known now: ${g.agedOn.map((f) => fleetLabel(f)).join(", ")} is not heard from`, WARN] : old ? [`None waiting ${old}`, WARN] : g.others ? ["None waiting on you", OK] : ["All decided", OK];
    const decided = g.items.filter((x) => x.answer).length;
    const rows = drawn.map((r) => r.draw());
    return v_flex().gap(T.sp.md)
      .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
        .child(div().text_size(T.text.lg).font_semibold().child(g.project))
        .child(div().text_size(T.text.xs).text_color(t.dim).child([`fleet ${fleetLabel(g.fleet)}`, `${here} waiting`, g.others ? `${g.others} held by other levels` : "", g.aged ? `${g.aged} ${agedText(g.agedOn[0])}` : "", `${decided} decided`, g.plan.length ? `${g.plan.length} from the plan` : ""].filter(Boolean).join(" · ")))
        .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).font_medium().text_color(color).child(div().size(T.dot).rounded_full().bg(color)).child(label)))
      .child(card(t, `mp-dec-g-${safe(g.key)}`).children(rows.flatMap((r, i) => (i ? [div().h(1).bg(t.border), r] : [r]))));
  };
  const byFilter = G.filter ? groups.filter((g) => g.key === G.filter) : groups;
  const shown = G.tab === "prompts" ? byFilter.filter((g) => g.items.some((d) => promptOpen(d))) : byFilter;
  // Another list (a chip, a tab, the page opened again) starts at its first page.
  const listKey = `${G.tab ?? ""}|${theirs}|${G.filter ?? ""}|${sel}|${vKey}`;
  if (G.pageOf !== listKey) { G.pageOf = listKey; G.page = 0; }
  const on = decisionPage(shown.map((g) => ({ g, rows: listed(g) })), G.page ?? 0);
  const turn = (id, label, page) => button(t, id, label, (_e, cx2) => { G.page = page; cx2.notify(); }, { small: true });
  const turns = on.before || on.after ? h_flex().id("mp-dec-turn").gap(T.sp.md).items_center()
    .when(on.before > 0, (el) => el.child(turn("mp-dec-prev", "Previous", on.page - 1)))
    .child(div().text_size(T.text.sm).text_color(t.muted).child(`${on.before + 1} to ${on.total - on.after} of ${on.total}`))
    .when(on.after > 0, (el) => el.child(turn("mp-dec-next", `Next (${on.after})`, on.page + 1))) : null;
  checkMoreLoading();
  const more = liveUsable() ? moreRecentCount(liveValues()) : 0;
  const scrollCmd = shared("mp.pageScroll");
  if (scrollCmd?.dir === "page:bottom" && scrollCmd.n !== G.lastScrollN && Date.now() - scrollCmd.n < 5000) {
    G.lastScrollN = scrollCmd.n;
    if (more > 0 && !G.moreLoading) loadMoreAnswers();
  }
  const moreBar = G.moreLoading
    ? div().id("mp-dec-more-reading").text_size(T.text.sm).text_color(t.muted).child("Reading…")
    : G.moreError
      ? h_flex().id("mp-dec-more-error").gap(T.sp.md).items_center()
        .child(div().text_size(T.text.sm).text_color(WARN).child(G.moreError))
        .when(more > 0, (el) => el.child(button(t, "mp-dec-more", `Try again (${more})`, (_e, cx2) => { if (loadMoreAnswers()) cx2.notify(); }, { small: true })))
      : more > 0 && on.after === 0
        ? button(t, "mp-dec-more", `Read older answers (${more})`, (_e, cx2) => { if (loadMoreAnswers()) cx2.notify(); }, { small: true })
        : null;
  const nearBottom = () => {
    try {
      const sh = ws?.pageScroll;
      if (!sh) return false;
      const allH = sh.content_size?.().height ?? 0;
      const seenH = sh.viewport_size?.().height ?? 0;
      const offY = sh.offset?.().y ?? 0;
      return seenH > 0 && allH > seenH && -offY + seenH >= allH - 200;
    } catch { return false; }
  };
  const nPrompts = tabTotal(groups, "prompts");
  const onlyPrompts = onTab === "decisions" && decisionsRead() ? onlyPromptsNote(groups) : "";
  const tab = (id, label, n, on) => h_flex().id(`mp-dec-tab-${id}`).h(T.h.btn).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx2) => { G.tab = id; cx2.notify(); })
    .child(div().text_size(T.text.base).font_semibold().text_color(on ? t.foreground : t.muted).child(label))
    .child(div().text_size(T.text.xs).text_color(t.dim).child(counted(n)));
  const tabs = h_flex().id("mp-dec-tabs").gap(T.sp.xxs).items_center()
    .child(tab("decisions", "Decisions", tabTotal(groups, "decisions"), G.tab !== "prompts"))
    .child(tab("prompts", "Prompts", nPrompts, G.tab === "prompts"));
  const whose = (id, label, n, on) => h_flex().id(`mp-dec-whose-${id}`).h(T.h.btn).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx2) => { G.whose = id; cx2.notify(); })
    .child(div().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(label))
    .child(div().text_size(T.text.xs).text_color(t.dim).child(counted(n)));
  const whoseBar =onTab === "decisions" ? h_flex().id("mp-dec-whose").gap(T.sp.xxs).items_center()
    .child(whose("mine", "Waiting on me", tabTotal(groups, "decisions"), !theirs))
    .child(whose("others", "Held by other levels", nOthers, theirs)) : null;
  // Nothing on this list, though the page has rows elsewhere: what is empty, and how many the other levels hold.
  const heldHere = shown.reduce((n, g) => n + (g.others ?? 0), 0);
  const none = theirs ? "No other level holds a question here." : heldHere ? `Nothing waits on you here. Other levels hold ${heldHere} question${heldHere === 1 ? "" : "s"}.` : "";
  const fname = G.filter ? (groups.find((g) => g.key === G.filter)?.project ?? (projects ?? []).find((p) => projectBase(p) === G.filter)?.name ?? "this spacedock") : "";
  return v_flex().gap(T.sp.xxl)
    .when(more > 0 && !G.moreLoading, (el) => el.on_scroll_wheel((e, cx2) => {
      if ((e?.delta?.y ?? 0) < 0 && nearBottom() && loadMoreAnswers()) cx2.notify();
    }))
    .when(Boolean(G.error), (el) => el.child(selectable(t, "mp-sel-error", `Could not read the decisions: ${G.error}`, { color: WARN })))
    .child(bar)
    .child(tabs)
    .when(Boolean(G.promptError), (el) => el.child(selectable(t, "mp-sel-prompt-error", G.promptError, { color: WARN })))
    .when(Boolean(whoseBar), (el) => el.child(whoseBar))
    .child(chips)
    .when(Boolean(onlyPrompts), (el) => el.child(h_flex().id("mp-dec-only-prompts").gap(T.sp.sm).items_center().cursor_pointer().tooltip("Open the Prompts tab")
      .on_click((_e, cx2) => { G.tab = "prompts"; cx2.notify(); })
      .child(iconEl("alert", WARN, 13)).child(div().text_size(T.text.sm).font_medium().text_color(WARN).whitespace_normal().child(onlyPrompts))))
    .when(Boolean(grill) && G.tab !== "prompts", (el) => el.child(grill))
    .when(shown.length === 0, (el) => el.child(empty(t, G.error ? `Whether ${G.tab === "prompts" ? "a permission prompt" : "something"} waits on you${fname ? ` in ${fname}` : ""} is not known. ${lastGood()}` : noneText(G.tab === "prompts" ? "No permission prompt waits on you." : `Nothing waits on you in ${fname}.`))))
    .when(shown.length > 0 && on.total === 0 && G.tab !== "prompts" && Boolean(none), (el) => el.child(empty(t, G.error ? `Whether something waits on you here is not known. ${lastGood()}` : noneText(none))))
    .children(on.lists.map(group))
    .when(Boolean(turns), (el) => el.child(turns))
    .when(Boolean(moreBar), (el) => el.child(moreBar));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./decisions.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("decisions", SELF_MOD);
