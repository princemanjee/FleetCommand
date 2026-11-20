// Pull request list and the single pull request screen. Data: `fleetctl pr list --json`
// (prdata.js). Where the old screens showed GitHub's check state, each row shows the ledger's
// verification result from the Windows and the macOS machine.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec } from "herdr";
import { platform } from "process";
import { hp, toast, button, OK, BAD, WARN } from "./lib.js";
import { parsePrList, prListArgs, verificationLine, overall, prRef, openArgv, SECTORS, SECTOR_LABEL, VERDICT_TEXT, VERDICT_TONE } from "./prdata.js";

const S = {};            // project slug -> { loading, rows, err, open }
const tone = (t, k) => ({ ok: OK, bad: BAD, warn: WARN, dim: t.dim })[VERDICT_TONE[k] ?? "dim"];

export const openLink = (url) => {
  const [cmd, args] = openArgv(platform, url);
  exec(cmd, args).catch(() => toast("Could not open the link", url, "error"));
};

export const prsLoaded = (slug) => Boolean(S[slug]);

export function loadPrs(cx, p) {
  const s = (S[p.slug] = { loading: true, rows: [], err: "", open: S[p.slug]?.open ?? null });
  cx?.spawn(async (cx) => {
    const { positional, options } = prListArgs(p.root ?? p.path);
    const r = await hp(positional, options, 60000);
    s.loading = false;
    if (r.ok) s.rows = parsePrList(r.json); else s.err = r.err;
    cx.notify();
  });
  return s;
}

// One verification chip per machine.
const chips = (t, row) => h_flex().gap(6).items_center().children(SECTORS.map((m) =>
  div().flex_none().px(6).py(2).rounded(T.r.ctrl).border_1().border_color(t.border).text_size(T.text.xs)
    .text_color(tone(t, row.verification[m])).child(`${SECTOR_LABEL[m]} ${VERDICT_TEXT[row.verification[m]]}`)));

// The single pull request screen: title, branch, head commit, approval and each machine's result.
export function prDetail(t, row) {
  const line = (k, v) => h_flex().gap(8).text_size(T.text.xs)
    .child(div().flex_none().w(72).text_color(t.dim).child(k)).child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(v));
  return v_flex().mx(6).mb(6).px(12).py(10).gap(6).rounded(T.r.panel).border_1().border_color(t.border).bg(t.background)
    .child(div().text_size(T.text.sm).font_semibold().child(row.title))
    .child(line("Branch", row.branch)).child(line("Head", row.head ? row.head.slice(0, 12) : "branch missing"))
    .child(line("Approved", row.approved ? "yes" : "not yet")).child(line("Checks", verificationLine(row)))
    .child(h_flex().gap(6).child(button(t, `mp-pr-open-${row.item}`, "Open link", () => openLink(row.url), { small: true })));
}

// The Pull requests tab: the list with a refresh button.
export function prsView(t, p) {
  return v_flex().gap(12)
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().text_size(T.text.sm).font_semibold().child("Pull requests"))
      .child(button(t, "mp-pr-refresh", "Refresh", (_e, cx) => { loadPrs(cx, p); cx.notify(); }, { small: true })))
    .child(prList(t, p));
}

// The list of open pull requests for a project.
export function prList(t, p) {
  const s = S[p.slug];
  if (!s) return div().text_size(T.text.xs).text_color(t.dim).child("Loading pull requests…");
  if (s.loading) return div().text_size(T.text.xs).text_color(t.dim).child("Loading pull requests…");
  if (s.err) return div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(s.err);
  if (s.rows.length === 0) return div().text_size(T.text.xs).text_color(t.dim).child("No open pull requests.");
  return v_flex().gap(4).children(s.rows.map((row) => {
    const on = s.open === row.item;
    const head = h_flex().id(`mp-pr-${row.item}`).min_h(T.h.row).px(6).py(4).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
      .hover((x) => x.bg(t.hover)).on_click((_e, cx) => { s.open = on ? null : row.item; cx.notify(); })
      .child(div().flex_none().w(44).text_size(T.text.xs).font_medium().text_color(t.muted).child(prRef(row)))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(row.title))
      .child(chips(t, row))
      .child(div().flex_none().text_size(T.text.xs).text_color(overall(row) === "failing" ? BAD : overall(row) === "ready" ? OK : t.dim).child(overall(row)));
    return on ? v_flex().gap(4).child(head).child(prDetail(t, row)) : head;
  }));
}
