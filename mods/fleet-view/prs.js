// Pull request list and the single pull request screen (plan tasks 97 and 98). Data:
// `fleetctl pr list --json` (prdata.js). Each row shows the ledger's verification result from
// the Windows and the macOS machine. The detail panel shows the Ship commanding officer's
// recorded sign-off beside the Fleet Admiral's approval (submitted through the forge's review
// interface) and keeps merge as a two-step confirmation, recording both in the ledger.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec } from "herdr";
import { platform } from "process";
import { fleetBar } from "./fleetsel.js";
import { fleetctlFor, isLocalFleet, toast, button, OK, BAD, WARN } from "./lib.js";
import {
  parsePrList, prListArgs, verificationLine, overall, prRef, openArgv,
  officerSignoffText, mergeBlockReason, createPrPanelState, approvePr, clickMergePr, cancelMergePr,
  SECTORS, SECTOR_LABEL, VERDICT_TEXT, VERDICT_TONE,
} from "./prdata.js";

const S = {};            // project slug -> panel state
const tone = (t, k) => ({ ok: OK, bad: BAD, warn: WARN, dim: t.dim })[VERDICT_TONE[k] ?? "dim"];
const rootOf = (p) => p?.root ?? p?.path;
const runFor = (p) => (positional, options) => fleetctlFor(p?.fleet, positional, options, 90000);

export const openLink = (url) => {
  const [cmd, args] = openArgv(platform, url);
  exec(cmd, args).catch(() => toast("Could not open the link", url, "error"));
};

export const prsLoaded = (slug) => Boolean(S[slug]);
export const prPanelState = (slug) => S[slug] ?? null;

/** A read's answer: a failed one always says why or that it failed, so it never reads as "none". */
export function takePrs(s, r) {
  s.loading = false;
  if (r.ok) { s.rows = parsePrList(r.json); s.err = ""; }
  else s.err = r.err || "The pull requests could not be read: fleetctl gave no answer.";
}

export function loadPrs(cx, p) {
  const prev = S[p.slug];
  const s = (S[p.slug] = {
    ...createPrPanelState(),
    loading: true,
    open: prev?.open ?? null,
    rows: prev?.rows ?? [],
  });
  cx?.spawn(async (cx) => {
    const { positional, options } = prListArgs(rootOf(p));
    const r = await fleetctlFor(p?.fleet, positional, options, 60000);
    takePrs(s, r);
    cx.notify();
  });
  return s;
}

// One verification chip per machine.
const chips = (t, row) => h_flex().gap(6).items_center().children(SECTORS.map((m) =>
  div().flex_none().px(6).py(2).rounded(T.r.ctrl).border_1().border_color(t.border).text_size(T.text.xs)
    .text_color(tone(t, row.verification[m])).child(`${SECTOR_LABEL[m]} ${VERDICT_TEXT[row.verification[m]]}`)));

// The single pull request screen: title, branch, head commit, Ship commanding officer sign-off
// beside the Fleet Admiral's approval, each machine's result, Approve and two-step Merge.
export function prDetail(t, row, p = null, s = null) {
  const st = s ?? createPrPanelState();
  const line = (k, v, color = t.foreground) => h_flex().gap(8).text_size(T.text.xs)
    .child(div().flex_none().w(96).text_color(t.dim).child(k))
    .child(div().flex_1().min_w(0).truncate().text_color(color).child(v));
  const busyHere = st.busy?.item === row.item;
  const busyApprove = busyHere && st.busy?.action === "approve";
  const busyMerge = busyHere && st.busy?.action === "merge";
  const armed = st.mergeArmed === row.item;
  const mergeWhy = mergeBlockReason(row);
  const errMsg = st.actionErr?.[row.item] ?? "";

  const onApprove = (_e, cx) => {
    if (st.busy || row.merged) return;
    cx?.spawn(async (cx) => {
      const r = await approvePr(st, row, rootOf(p), runFor(p));
      if (r.ok) {
        toast("Pull request approved", `${prRef(row)} ${row.title}`, "success");
        if (p?.slug) loadPrs(cx, p);
      } else if (!r.skipped) {
        toast("Approval failed", r.err || "Could not approve the pull request.", "error");
      }
      cx.notify();
    });
    cx?.notify();
  };

  const onMerge = (_e, cx) => {
    if (st.busy || row.merged) return;
    cx?.spawn(async (cx) => {
      const r = await clickMergePr(st, row, rootOf(p), runFor(p));
      if (r.step === "blocked") {
        toast("Not ready to merge", r.reason, "warning");
      } else if (r.step === "armed") {
        cx.timer?.after(5000, (cx) => {
          if (st.mergeArmed === row.item) { cancelMergePr(st, row.item); cx.notify(); }
        });
      } else if (r.step === "merged") {
        toast("Pull request merged", `${prRef(row)} ${row.title}`, "success");
        if (p?.slug) loadPrs(cx, p);
      } else if (r.step === "failed") {
        toast("Merge failed", r.err || "Could not merge the pull request.", "error");
      }
      cx.notify();
    });
    cx?.notify();
  };

  const actions = h_flex().gap(6).items_center()
    .child(button(t, `mp-pr-open-${row.item}`, "Open link", () => openLink(row.url), { small: true }));
  if (!row.merged) {
    actions.child(button(
      t,
      `mp-pr-approve-${row.item}`,
      busyApprove ? "Approving…" : row.approved ? "Approved" : "Approve",
      onApprove,
      { small: true, primary: !row.approved, iconName: "check" },
    ));
    actions.child(button(
      t,
      `mp-pr-merge-${row.item}`,
      busyMerge ? "Merging…" : armed ? "Confirm merge" : "Merge",
      onMerge,
      { small: true, danger: armed, ghost: Boolean(mergeWhy) && !armed, iconName: "git-merge" },
    ));
    if (armed) {
      actions.child(button(
        t,
        `mp-pr-merge-cancel-${row.item}`,
        "Cancel",
        (_e, cx) => { cancelMergePr(st, row.item); cx?.notify(); },
        { small: true, ghost: true },
      ));
    }
  }

  return v_flex().mx(6).mb(6).px(12).py(10).gap(6).rounded(T.r.panel).border_1().border_color(t.border).bg(t.background)
    .child(div().text_size(T.text.sm).font_semibold().child(row.title))
    .child(line("Branch", row.branch))
    .child(line("Head", row.head ? row.head.slice(0, 12) : "branch missing"))
    .child(line("Ship sign-off", officerSignoffText(row), row.signoff?.signedOff ? OK : t.dim))
    .child(line("Fleet Admiral", row.approved ? "Approved" : "Not yet approved", row.approved ? OK : t.dim))
    .child(line("Checks", verificationLine(row)))
    .when(row.merged, (el) => el.child(line("State", "Merged", OK)))
    .when(Boolean(errMsg), (el) => el.child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(errMsg)))
    .child(actions);
}

// The Pull requests tab: the list with a refresh button.
export function prsView(t, p, cx = null) {
  return v_flex().gap(12)
    .child(fleetBar(t, cx, "mp-pr-fleet"))
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().text_size(T.text.sm).font_semibold().child(`Pull requests${isLocalFleet(p?.fleet) ? "" : ` · fleet ${p.fleet}`}`))
      .child(button(t, "mp-pr-refresh", "Refresh", (_e, cx) => { loadPrs(cx, p); cx.notify(); }, { small: true })))
    .child(prList(t, p));
}

// The list of open pull requests for a project.
export function prList(t, p) {
  const s = S[p.slug];
  if (!s) return div().text_size(T.text.xs).text_color(t.dim).child("Loading pull requests…");
  if (s.loading && s.rows.length === 0) return div().text_size(T.text.xs).text_color(t.dim).child("Loading pull requests…");
  if (s.err) return div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(s.err);
  if (s.rows.length === 0) return div().text_size(T.text.xs).text_color(t.dim).child("No open pull requests.");
  return v_flex().gap(4).children(s.rows.map((row) => {
    const on = s.open === row.item;
    const state = overall(row);
    const stateColor = state === "failing" ? BAD : state === "ready" || state === "merged" ? OK : t.dim;
    const head = h_flex().id(`mp-pr-${row.item}`).min_h(T.h.row).px(6).py(4).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
      .hover((x) => x.bg(t.hover)).on_click((_e, cx) => { cancelMergePr(s); s.open = s.open === row.item ? null : row.item; cx.notify(); }) // as it is now, not as drawn (T14)
      .child(div().flex_none().w(44).text_size(T.text.xs).font_medium().text_color(t.muted).child(prRef(row)))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(row.title))
      .child(chips(t, row))
      .child(div().flex_none().text_size(T.text.xs).text_color(stateColor).child(state));
    return on ? v_flex().gap(4).child(head).child(prDetail(t, row, p, s)) : head;
  }));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./prs.js";
import { registerMod } from "./modreg.js";
registerMod("prs", SELF_MOD);
