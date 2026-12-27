// The options of a decision and the form that answers it (pure, no UI imports, so form.js and decisions.js
// both use it). A decision's options are [{text, recommended, reason}] (2 to 4); `multi` decisions take
// several. A plain-string option (the older shape) is lifted: the first is the recommended one, and the
// hold's overall reasons stand for it.

export function normalizeOptions(raw, fallbackReason = "") {
  return (raw ?? []).map((o, i) =>
    o && typeof o === "object"
      ? { text: String(o.text ?? ""), recommended: Boolean(o.recommended), reason: String(o.reason ?? ""), ...(o.fallback ? { fallback: true } : {}) }
      : { text: String(o), recommended: i === 0, reason: i === 0 ? String(fallbackReason ?? "") : "" });
}

// The label of option `i` in the drop-down or beside its check box: a recommended one says so.
export function optionLabel(hold, i) {
  const o = normalizeOptions(hold.options, hold.reasons ?? "")[i];
  if (!o) return "";
  return o.recommended ? `${o.text} (recommended)` : o.text;
}

export const optionReason = (opts, index) => opts[index]?.reason ?? "";

export const OWN_WORDS = "None of these: use my own words below";

// Plan task P8.SS1.SH1.T52: every decision dialog shows a drop-down of 2 or more options. When the record and the
// model give fewer, a fixed fallback built from the item fills them in (the same texts as fleetctl's
// src/decision-options.ts `fallbackOptions`): a blocked plan task gets unblock / keep blocked / drop, a hold its
// question as Yes, go ahead / No / Not now. Never empty.
export const FALLBACK_NOTE = "No model answered for this decision, so these are fixed options; pick one or write your own.";
export function fallbackOptions(kind, prompt = "") {
  const one = String(prompt ?? "").replace(/\s+/g, " ").trim();
  const q = one.length > 120 ? `${one.slice(0, 117)}...` : one;
  const about = q ? ` (${q})` : "";
  const mark = (list) => list.map((o) => ({ ...o, fallback: true }));
  if (kind === "task")
    return mark([
      { text: "Unblock it: carry on with the recommended next step", recommended: true, reason: "The work moves again on the step its Commander or the plan recommends." },
      { text: "Keep it blocked for now", recommended: false, reason: "Nothing changes until you decide later." },
      { text: "Drop this task", recommended: false, reason: "The task is not worth doing; it leaves the plan's open work." },
    ]);
  return mark([
    { text: "Yes, go ahead", recommended: true, reason: `Approve what is asked${about}, so the waiting work carries on.` },
    { text: "No", recommended: false, reason: `Refuse what is asked${about}; the work takes another way.` },
    { text: "Not now", recommended: false, reason: "Leave it open and decide later." },
  ]);
}
// The given options topped up from the fallback to 2 or more (at most 4); a given recommendation is kept.
export function withFallback(given, kind, prompt = "") {
  const out = normalizeOptions(given).filter((o) => o.text.trim() !== "");
  if (out.length >= 2) return out;
  const had = out.some((o) => o.recommended);
  for (const f of fallbackOptions(kind, prompt)) {
    if (out.length >= 4) break;
    if (out.some((o) => o.text.trim().toLowerCase() === f.text.toLowerCase())) continue;
    out.push({ ...f, recommended: had ? false : f.recommended });
  }
  if (!out.some((o) => o.recommended) && out[0]) out[0].recommended = true;
  return out;
}
// A decision as its dialog shows it: 2 or more options always. `filled` marks options that are not on the
// decision's record, so its answer goes as words (an old fleetctl refuses an option it does not hold).
export function filledDecision(d = {}) {
  if (d.answer || normalizeOptions(d.options).filter((o) => o.text.trim() !== "").length >= 2) return d;
  const options = withFallback(d.options, d.task ? "task" : "hold", d.title ?? "");
  const why = [d.why, FALLBACK_NOTE].filter(Boolean).join("\n\n");
  return { ...d, options, recommended: true, filled: true, why, ...(d.whyLabel ? {} : { whyLabel: "About this decision" }) };
}

// Task P10.SS1.SH1.T74: the recommended route never reaches the owner. The same rule as fleetctl's
// `autoApproveSkip` (src/decision-files.ts), which answers these decisions; the page leaves them out from the
// first draw, before the watcher or another machine's answer arrives.
const OUTWARD = /\b(publish\w*|pull[- ]request|merge\w*|release\w*|deploy\w*|send\w*|post(s|ed|ing)?|email\w*|tweet\w*|announce\w*)\b|\bPRs?\b/i;
const FIXED_TEXTS = new Set([...fallbackOptions("task"), ...fallbackOptions("hold")].map((o) => o.text));
const UNBLOCK_TEXT = fallbackOptions("task")[0].text;
const GO_AHEAD = fallbackOptions("hold")[0].text;
export const outwardWork = (text) => OUTWARD.test(String(text ?? ""));
// A blocked plan task with no decision on record offers only the fixed options.
export const routedTask = (x) => !outwardWork([x?.title, x?.blocked_reason].filter(Boolean).join(". "));
// An open hold of a bearings document. A "Ready for review" decision (held by an older fleetctl) is the First Mate's.
export function routedHold(h) {
  if (h.state === "deferred" || h.source) return false;
  const all = normalizeOptions(h.options);
  if (all.length < 2 || all.some((o) => !FIXED_TEXTS.has(o.text))) return false;
  if (/^Ready for review:/.test(String(h.prompt ?? ""))) return true;
  const rec = all.filter((o) => o.recommended);
  const goAhead = rec[0]?.text === GO_AHEAD && all.every((o) => o.fallback);
  if (rec.length !== 1 || (rec[0].text !== UNBLOCK_TEXT && !goAhead)) return false;
  return !outwardWork(h.prompt) && !outwardWork(h.gates?.title);
}

// Task P28.SS5.SH1.T1: a question is held by the level above who asked (src/hold-levels.ts). `with` absent or "owner": it
// waits for the owner, as every decision from before does.
const LEVEL_TITLES = { commander: "Commander", captain: "Captain", commodore: "Commodore", admiral: "Admiral" };
export function holderName(d) {
  if (!d?.with || d.with === "owner") return "the owner";
  if (d.with === "orchestrator") return "the Orchestrator (First Mate)";
  const title = LEVEL_TITLES[d.with] ?? String(d.with);
  return d.holder ? `the ${title} of ${d.holder}` : `the ${title}`;
}
// The watcher wakes a holder within seconds. One not woken in this time has no watcher at work, so nobody was told.
export const UNTOLD_MS = 2 * 60_000;
/** When a question held below the owner counts as his after all, because its holder was not told; Infinity when it was. */
export function untoldAt(d) {
  if (!d?.with || d.with === "owner" || d.woken) return Infinity;
  const since = Date.parse(String(d.since ?? ""));
  return Number.isFinite(since) ? since + UNTOLD_MS : 0;
}
export const waitsOnMe = (d, now = Date.now()) => !d?.with || d.with === "owner" || now >= untoldAt(d);
/** The holder's line on an open row: who has it, and why it is shown to the owner when its holder was not told. */
export function holderNote(d, now = Date.now()) {
  const who = holderName(d);
  const name = who[0].toUpperCase() + who.slice(1);
  if (waitsOnMe(d, now) && d?.with && d.with !== "owner") return `${name}, not told yet`;
  return name;
}

// The "decision" dialog: a drop-down of the options (check boxes when `multi`), every option's reason, and a
// write-my-own box on every decision. d.options may be objects or strings; d.why is the fallback reason.
export function decisionFormSpec(given = {}) {
  const d = filledDecision(given);
  const opts = normalizeOptions(d.options, d.why ?? "");
  const choices = opts.map((o, i) => [String(i), o.recommended ? `${o.text}  (recommended)` : o.text]);
  const reasons = opts.filter((o) => o.reason).map((o) => `• ${o.text}${o.recommended ? " (recommended)" : ""}: ${o.reason}`).join("\n");
  const note = opts.some((o) => o.reason) ? [reasons, d.whyLabel ? d.why : ""].filter(Boolean).join("\n\n") : d.why ?? "";
  const had = (d.answer?.choice ?? "") ? String(d.answer.choice).split(", ") : [];
  const firstIdx = Math.max(0, opts.findIndex((o) => had.includes(o.text)));
  const rec = Math.max(0, opts.findIndex((o) => o.recommended));
  return {
    title: `${String(d.key ?? "").length <= 4 ? `${d.key} · ` : ""}${d.project ?? "Decision"}`, submit: "Record decision", icon: "check-circle",
    fields: [
      ...(opts.length && d.multi
        ? [{ key: "choice", label: `${d.title ?? "Decision"} (choose any)`, type: "multi", optional: true, value: opts.map((o, i) => (had.includes(o.text) ? String(i) : null)).filter((x) => x !== null), choices }]
        : opts.length
          ? [{ key: "choice", label: d.title ?? "Decision", type: "choice", dropdown: true, value: String(had.length ? firstIdx : rec), choices: [...choices, ["__custom", OWN_WORDS]] }]
          : []),
      ...(note ? [{ key: "why", label: d.whyLabel && !opts.some((o) => o.reason) ? d.whyLabel : (opts.some((o) => o.reason) ? "Why" : "Why this is recommended"), type: "note", optional: true, text: note }] : []),
      { key: "text", label: opts.length ? "Write my own (optional)" : d.title ?? "Your decision", type: "textarea", rows: opts.length ? 4 : 7, optional: opts.length > 0, value: d.answer?.text ?? "", ph: opts.length ? (d.multi ? "Add your own words, or use them alone with no box ticked" : "Leave empty to go with the option chosen above") : "Write your decision or instruction" },
    ],
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./decisionspec.js";
import { registerMod } from "./modreg.js";
registerMod("decisionspec", SELF_MOD);
