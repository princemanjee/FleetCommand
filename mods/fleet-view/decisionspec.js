// The options of a decision and the form that answers it (pure, no UI imports, so form.js and decisions.js
// both use it). A decision's options are [{text, recommended, reason}] (2 to 4); `multi` decisions take
// several. A plain-string option (the older shape) is lifted: the first is the recommended one, and the
// hold's overall reasons stand for it.

export function normalizeOptions(raw, fallbackReason = "") {
  return (raw ?? []).map((o, i) =>
    o && typeof o === "object"
      ? { text: String(o.text ?? ""), recommended: Boolean(o.recommended), reason: String(o.reason ?? "") }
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

// The "decision" dialog: a drop-down of the options (check boxes when `multi`), every option's reason, and a
// write-my-own box on every decision. d.options may be objects or strings; d.why is the fallback reason.
export function decisionFormSpec(d = {}) {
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
