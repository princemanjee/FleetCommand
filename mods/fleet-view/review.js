// Diffs in the task workspace.
// 1) Merge/pull request review: changed files, a diff viewer, Approve / Request changes.
//    Data: hp mr show <url> --json (demo mode: DEMO_MRS, hp is never called). After a verdict the task's
//    agent gets a message (hp say) and the task a history entry (hp mr ... --task).
// 2) Task worktree diff (Conductor / Codex review pane style): hp worktree diff <id> --json, scope "all"
//    (branch vs default branch, uncommitted work included) or "uncommitted" (the agent's current turn).
//    Click a diff line to comment: the agent gets "Comment on <file>:<line>: ..." (hp say --task) and the
//    task keeps it as a note (hp task note), so the comment shows inline again later.
import { skeleton, kbd, hoverAction, relTime } from "./ide.js";
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { hp, say, toast, demo, button, iconButton, iconEl, arr, clear, OK, BAD, INFO, WARN, engineHas, liveHandle } from "./lib.js";
import { DEMO_MRS, DEMO_PROJECT } from "./demo.js";
import { keepInput, sentOk, sentSuperseded } from "./ownerkeep.js";
import { bindDraft, clearDraft } from "./drafts.js";

const STEP = 400;     // diff lines shown at once
const R = {};         // review key -> state
let openKey = null;
const keyOf = (p, x, l) => `${p.slug}/${x.id}|${l.url}`;
export const isReviewable = (l) => (l.kind === "mr" || l.kind === "pr") && engineHas("mr", "show");

function load(cx, k, p, l) {
  const old = R[k];
  const s = (R[k] = { loading: true, data: null, err: "", sel: 0, limit: STEP, asking: false, input: null, busy: false, verdict: null, fh: old?.fh ?? null, sh: old?.sh ?? null });
  if (demo()) {
    const d = DEMO_MRS[l.url];
    s.loading = false;
    if (d) s.data = d; else s.err = "No demo data for this link.";
    return;
  }
  if (!engineHas("mr", "show")) { s.loading = false; s.err = "fleetctl cannot show a merge request yet."; return; }
  cx.spawn(async (cx) => {
    const r = await hp(["mr", "show", l.url], { p: p.slug, as: "ty", json: true }, 90000);
    if (r.ok) { try { s.data = JSON.parse(r.out); } catch { s.err = "hp mr show returned something unexpected."; } }
    else s.err = r.err || "Could not load the changes.";
    s.loading = false;
    cx.notify();
  });
}

// Dev bridge preview only (demo data): open the review of a link, or (wt: true) a worktree diff with an
// inline comment box at { file index sel, line }, without a click.
export function devOpenReview({ slug, id, url, sel = 0, asking = false, wt = false, line = null }) {
  if (!demo()) return;
  if (wt) {
    const x = DEMO_PROJECT.tasks.find((y) => String(y.id) === String(id)) ?? { id, worktree: { branch: `task/${id}`, path: "demo" } };
    const s = wtLoad(null, { slug }, x);
    s.sel = sel;
    if (line != null) {
      const ls = numbered(String(arr(s.data?.files)[sel]?.diff ?? "").split("\n"));
      const j = Math.max(0, ls.findIndex((d) => d.no === line && !d.del));
      s.at = { file: arr(s.data?.files)[sel]?.path, line, j };
      s.ctx = { host: null, p: { slug }, x };
      wtInput(`${slug}/${id}`);
    }
    return;
  }
  const k = `${slug}/${id}|${url}`;
  openKey = k;
  load(null, k, { slug }, { url });
  Object.assign(R[k], { sel, asking });
  if (asking) commentInput({}, R[k], { slug }, { id }, { url });
}

export function reviewButton(t, p, x, l, i) {
  const k = keyOf(p, x, l);
  const on = openKey === k;
  return button(t, `mp-tp-rv-${i}`, on ? "Hide" : "Review", (_e, cx) => {
    openKey = on ? null : k;
    if (!on && (!R[k] || R[k].err)) load(cx, k, p, l);
    cx.notify();
  }, { small: true, ghost: !on });
}

async function decide(host, cx, s, p, x, l, approve, text) {
  const label = l.kind === "pr" ? "PR" : "MR";
  const msg = approve ? `${label} approved` : `Changes requested: ${text}`;
  s.busy = true;
  cx.notify();
  if (demo()) {
    s.busy = false; s.asking = false; s.verdict = approve ? "approved" : "changes";
    toast(approve ? `${label} approved` : "Changes requested", "Demo mode: nothing was sent.", "success");
    cx.notify();
    return;
  }
  const r = await hp(["mr", approve ? "approve" : "comment", l.url, ...(approve ? [] : [text])], { p: p.slug, as: "ty", task: String(x.id) }, 90000);
  if (!r.ok) { s.busy = false; toast("Review not sent", r.err, "error"); cx.notify(); return; }
  if (x.agent) {
    const r2 = await say(p.slug, x.agent, `${msg} (${l.url})`, x.id);
    if (!r2.ok) toast(`${x.agent} was not told`, r2.err, "warning");
  }
  s.busy = false; s.asking = false; s.verdict = approve ? "approved" : "changes";
  toast(approve ? `${label} approved` : "Changes requested", l.title || l.url, "success");
  host.reload?.(cx);
  cx.notify();
}

// B31 (task P2.SS1.SH1.T54): kept in module state, so it can outlive the view that made it; a released one is made again.
function commentInput(host, s, p, x, l) {
  s.input = liveHandle(s.input);
  if (!s.input) {
    s.input = InputState.new({ placeholder: "What should change?" });
    s.input.on("submit", (_e, cx) => send(host, cx, s, p, x, l));
    bindDraft(s.input, `review:${l.url}`); // task P10.SS1.SH1.T234
  }
  return s.input;
}
// Task P10.SS1.SH1.T234: the review comment is kept in the owner-input backup before it is sent.
function send(host, cx, s, p, x, l) {
  const text = s.input?.value().trim();
  if (!text || s.busy) return;
  cx.spawn(async (cx) => {
    let kept = null;
    if (!demo()) {
      try { kept = await keepInput({ kind: "review", where: p.slug, to: l.url, task: x.id, text }); } catch (e) {
        toast("Not kept, so not sent", `Your comment could not be saved on this computer (${String(e?.message ?? e)}); it is still in the box.`, "error");
        cx.notify();
        return;
      }
    }
    await decide(host, cx, s, p, x, l, false, text);
    if (kept) { if (s.verdict === "changes") { sentOk(kept); clearDraft(`review:${l.url}`, text); } else sentSuperseded(kept, "the review comment was not sent; the words are still in the box"); }
  });
}

// Unified diff lines with the line number they refer to (new side; old side for deletions).
function numbered(lines) {
  let o = 0, n = 0;
  return lines.map((ln) => {
    if (ln.startsWith("@@")) {
      const m = ln.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (m) { o = Number(m[1]); n = Number(m[2]); }
      return { ln, hunk: true, no: null };
    }
    if (ln.startsWith("\\")) return { ln, no: null };
    if (ln.startsWith("+")) return { ln, add: true, no: n++ };
    if (ln.startsWith("-")) return { ln, del: true, no: o++ };
    o++;
    return { ln, no: n++ };
  });
}

// ------------------------------------------------------------ diff viewer
// Patterns: GitHub "Files changed" (Viewed checkbox collapses the file, comment threads under the line,
// Enter / Shift+Enter / Esc in the comment box), GitLab MR shortcuts (j/k or ]/[ files, n/p next/previous),
// Zed / VS Code (soft wrap toggle, "next change"), Codex review pane (one file at a time, compact list).
// Wrap and "viewed" are kept per process (globalThis), so a refresh or a reload of the diff keeps them.
// A viewed file counts as viewed until its diff changes (GitHub resets "Viewed" when the file changes).
const PREF = (globalThis.__fvDiffPref ??= { wrap: true, viewed: {} });
const sig = (f) => `${String(f?.diff ?? "").length}:${f?.additions ?? 0}:${f?.deletions ?? 0}`;
const isViewed = (vk, f) => Boolean(f) && PREF.viewed[vk]?.[f.path] === sig(f);
function setViewed(vk, f, on) { const m = (PREF.viewed[vk] ??= {}); if (on) m[f.path] = sig(f); else delete m[f.path]; }
// Focus handle (keys) and scroll handle (hunk navigation) are made in handlers, never during render.
function ensure(s, cx) {
  if (!s.fh) { try { s.fh = cx.focus_handle(); } catch {} }
  s.sh = liveHandle(s.sh); // B31: a handle from a closed view is made again
  if (!s.sh) { try { s.sh = ScrollHandle.new(); } catch {} }
}
const grab = (s, cx) => { ensure(s, cx); try { s.fh?.focus(); } catch {} };
// File list order: files to review first, viewed ones after (collapsed, GitHub style).
const order = (files, vk) => [...files.keys()].sort((a, b) => Number(isViewed(vk, files[a])) - Number(isViewed(vk, files[b])) || a - b);
function pickFile(s, i, cx, ix) {
  if (i == null || i < 0) return;
  if (s.sel !== i) { s.sel = i; s.limit = STEP; s.hunk = null; s.peek = null; if (ix?.at) ix.cancel(cx); }
  s.wantScroll = true;
}
// n / ]: next change (hunk); past the last one, the first change of the next file still to review.
function goHunk(s, files, vk, dir, cx, ix) {
  const n = s.hunkN ?? 0;
  const h = s.hunk == null ? (dir > 0 ? 0 : n - 1) : s.hunk + dir;
  if (h >= 0 && h < n) { s.hunk = h; s.wantScroll = true; return; }
  const ord = order(files, vk).filter((i) => !isViewed(vk, files[i]) || i === s.sel);
  const pos = ord.indexOf(Math.min(s.sel, files.length - 1));
  const next = ord[pos + dir];
  if (next == null) { s.hunk = n ? Math.max(0, Math.min(n - 1, h)) : null; s.wantScroll = true; return; }
  pickFile(s, next, cx, ix);
  s.hunk = dir > 0 ? 0 : "last";
}
function toggleViewed(s, files, vk, i, cx, ix) {
  const y = files[i];
  if (!y) return;
  const on = !isViewed(vk, y);
  setViewed(vk, y, on);
  if (s.peek === y.path) s.peek = null;
  // Marked viewed: on to the next file still to review (GitHub moves focus to the next file).
  if (on && i === s.sel) {
    const rest = order(files, vk).filter((j) => !isViewed(vk, files[j]));
    const next = rest.find((j) => j > i) ?? rest[0];
    if (next != null) pickFile(s, next, cx, ix);
  }
}
function diffKey(e, cx, s, files, vk, ix) {
  if (!s.fh?.is_focused() || !files.length) return; // typing in the comment box
  const m = e.modifiers ?? {};
  if (m.control || m.alt || m.platform) return;
  const k = e.key;
  const ord = order(files, vk);
  const pos = ord.indexOf(Math.min(s.sel, files.length - 1));
  if (k === "j" || k === "down") pickFile(s, ord[Math.min(ord.length - 1, pos + 1)], cx, ix);
  else if (k === "k" || k === "up") pickFile(s, ord[Math.max(0, pos - 1)], cx, ix);
  else if (k === "n" || k === "]") goHunk(s, files, vk, 1, cx, ix);
  else if (k === "p" || k === "[") goHunk(s, files, vk, -1, cx, ix);
  else if (k === "w") PREF.wrap = !PREF.wrap;
  else if (k === "v") toggleViewed(s, files, vk, Math.min(s.sel, files.length - 1), cx, ix);
  else return;
  cx.stop_propagation();
  cx.notify();
}

// Diff split into blocks (the scroll area's direct children, so hunks can be scrolled to): a code block
// starts at every hunk header, and every line with comments or the open comment box ends one, so a thread
// renders full width under its line, outside the sideways scroll of the code.
function blocks(shown, f, notes, ix) {
  const out = [], hunks = [];
  let cur = null;
  shown.forEach((d, j) => {
    if (d.hunk || !cur) { cur = { rows: [] }; if (d.hunk) hunks.push(out.length); out.push(cur); }
    cur.rows.push([d, j]);
    const here = d.no != null && !d.del ? notes.filter((c) => c.line === d.no) : [];
    const at = Boolean(ix?.at && ix.at.file === f.path && ix.at.j === j);
    if (here.length || at) { out.push({ thread: true, d, j, here, at }); cur = null; }
  });
  return { out, hunks };
}

const checkBox = (t, id, on, fn, tip) => h_flex().id(id).flex_none().size(14).items_center().justify_center().rounded(T.r.chip).cursor_pointer()
  .border_1().border_color(on ? OK : t.input).bg(on ? `${OK}26` : clear).hover((st) => st.border_color(OK)).tooltip(tip)
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
  .when(on, (e) => e.child(iconEl("check", OK, 10)));
// Two-state ghost chip (Wrap): label + check when on, key hint.
const toggleChip = (t, id, label, on, fn, key, tip) => h_flex().id(id).flex_none().h(22).pl(T.sp.md).pr(T.sp.xs).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
  .text_size(T.text.xs).font_medium().text_color(on ? t.foreground : t.muted).bg(on ? t.raised : clear).hover((st) => st.bg(t.hover))
  .tooltip(tip)
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
  .child(label).child(kbd(t, key));

// Tiers (fleetctl git diff, `loadMode`): auto files are read at once, on_demand ones on a click, too_large and binary ones are named only.
const MODE_TAG = { on_demand: "large", too_large: "too large", binary: "binary" };
// What the diff pane says for a file with no inline patch.
function noPatch(t, idp, f, tier, s) {
  const st = tier.state(f), n = (Number(f.additions) || 0) + (Number(f.deletions) || 0);
  const note = (text, color = t.dim) => div().px(12).pb(12).text_size(T.text.xs).line_height(1.45).whitespace_normal().text_color(color).child(text);
  if (!f.loadMode) return note(f.status === "untracked" ? "New file, not added to git yet (no diff until the agent stages or commits it)." : "No text diff (binary, renamed only, or too large)."); // an older fleetctl names no tier
  if (f.loadMode === "binary") return note("Binary file: there is no text diff. Open it in Files to see its size.");
  if (f.loadMode === "too_large") return note(`Too large to show here (${n.toLocaleString("en-US")} changed lines). Open it in Files to read the file itself.`, WARN);
  if (st.loading) return div().pb(T.sp.sm).child(skeleton(t, 3, { avatar: false, h: T.h.rowDense }));
  if (st.err) return v_flex().px(12).pb(12).gap(6).child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(st.err))
    .child(h_flex().child(button(t, `${idp}-lf-retry`, "Try again", (_e, cx) => { tier.load(f, cx); cx.notify(); }, { small: true })));
  if (st.done) return note(f.status === "untracked" ? "New file, not added to git yet (no diff until the agent stages or commits it)." : "No text diff (renamed or mode change only).");
  if (f.loadMode === "on_demand") return v_flex().px(12).pb(12).gap(6)
    .child(div().text_size(T.text.xs).text_color(t.dim).child(`Large change: ${n.toLocaleString("en-US")} changed lines, not loaded yet.`))
    .child(h_flex().child(button(t, `${idp}-lf-load`, `Load diff (${n.toLocaleString("en-US")} lines)`, (_e, cx) => { tier.load(f, cx); cx.notify(); }, { small: true, primary: true })));
  return div().pb(T.sp.sm).child(skeleton(t, 3, { avatar: false, h: T.h.rowDense })); // an auto file: its patch is on its way
}

// File list (+/−) and the diff of the selected file. Shared by the MR review and the worktree diff.
// s: { sel, limit, hunk, peek, showViewed, fh, sh }. vk: key the "viewed" marks are kept under.
// ix (optional, worktree only): inline comments { comments, at, input, pick, send, cancel }.
// tier (optional, worktree only): { state(f) -> { loading, err, done }, load(f, cx) } for a file whose patch
// is not inline: auto files load at once, on-demand files on a click, too-large and binary files are only named.
function diffView(t, s, files, idp, ix, vk, tier) {
  const sel = Math.min(s.sel, files.length - 1);
  const f = files[sel];
  const wrap = PREF.wrap;
  const lines = f ? numbered(String(f.diff ?? "").replace(/\n$/, "").split("\n")) : [];
  const shown = lines.slice(0, s.limit);
  const notes = ix && f ? arr(ix.comments).filter((c) => c.file === f.path) : [];
  const nViewed = files.filter((y) => isViewed(vk, y)).length;
  const viewed = isViewed(vk, f);
  const collapsed = viewed && s.peek !== f?.path;
  const { out, hunks } = f && f.diff && !collapsed ? blocks(shown, f, notes, ix) : { out: [], hunks: [] };
  s.hunkN = hunks.length;
  if (s.hunk === "last") s.hunk = hunks.length ? hunks.length - 1 : null;
  if (s.hunk != null && s.hunk >= hunks.length) s.hunk = hunks.length ? hunks.length - 1 : null;
  if (s.wantScroll && s.sh) { try { s.sh.scroll_to_item(s.hunk != null ? hunks[s.hunk] : 0); } catch {} s.wantScroll = false; }
  const curJ = s.hunk != null ? out[hunks[s.hunk]]?.rows[0]?.[1] : null;
  const act = (fn) => (cx) => { grab(s, cx); fn(cx); };

  // Toolbar: viewed progress (keys in its tooltip), Wrap, previous / next change.
  const tools = h_flex().h(T.h.rowDense).px(8).gap(4).items_center().border_t_1().border_color(t.border)
    .child(div().id(`${idp}-keys`).flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim)
      .tooltip(`${ix ? "Click a line to comment. " : ""}Keys (click the diff first): j/k or ↑↓ files · n/p or ]/[ changes · w wrap · v viewed`)
      .child(`${nViewed}/${files.length} viewed`))
    .child(toggleChip(t, `${idp}-wrap`, "Wrap", wrap, act(() => { PREF.wrap = !PREF.wrap; }), "w", wrap ? "Long lines wrap (W: scroll sideways instead)" : "Long lines scroll sideways (W: wrap them)"))
    .child(iconButton(t, `${idp}-prev`, "chevron-left", (_e, cx) => { grab(s, cx); goHunk(s, files, vk, -1, cx, ix); cx.notify(); }, "Previous change (p or [)", { size: 22 }))
    .child(hoverAction(t, `${idp}-next`, "Next change", (cx) => { grab(s, cx); goHunk(s, files, vk, 1, cx, ix); }, "n"));

  const fileRow = (j) => {
    const y = files[j], on = j === sel, v = isViewed(vk, y);
    return h_flex().id(`${idp}-f-${j}`).h(T.h.rowDense).mx(4).px(8).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
      .bg(on ? t.hover : clear).hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { grab(s, cx); pickFile(s, j, cx, ix); tier?.ensure(y, cx); cx.notify(); })
      .child(checkBox(t, `${idp}-fv-${j}`, v, act((cx) => toggleViewed(s, files, vk, j, cx, ix)), v ? "Viewed (V to unmark)" : "Mark as viewed (V)"))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(on ? t.foreground : v ? t.dim : t.muted).child(y.path))
      .when(Boolean(MODE_TAG[y.loadMode]), (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(y.loadMode === "on_demand" ? t.dim : WARN).child(MODE_TAG[y.loadMode])))
      .when(Boolean(y.status) && y.status !== "modified" && !MODE_TAG[y.loadMode], (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(y.status === "untracked" ? WARN : t.dim).child(y.status)))
      .child(div().flex_none().text_size(T.text.xs).text_color(v ? t.dim : OK).child(`+${y.additions ?? 0}`))
      .child(div().flex_none().w(34).text_right().text_size(T.text.xs).text_color(v ? t.dim : BAD).child(`−${y.deletions ?? 0}`));
  };
  const ord = order(files, vk);
  const showViewed = s.showViewed || viewed;
  const fileList = v_flex().py(4).border_t_1().border_color(t.border)
    .when(files.length === 0, (el) => el.child(div().px(12).py(6).text_size(T.text.xs).text_color(t.dim).child("No changed files.")))
    .children(ord.filter((j) => !isViewed(vk, files[j])).map(fileRow))
    .when(nViewed > 0, (el) => el.child(h_flex().id(`${idp}-vgrp`).h(24).mx(4).px(8).gap(6).items_center().rounded(T.r.ctrl).cursor_pointer()
      .hover((st) => st.bg(t.hover)).text_size(T.text.xs).text_color(t.dim)
      .on_click((_e, cx) => { s.showViewed = !showViewed; cx.notify(); })
      .child(iconEl(showViewed ? "chevron-down" : "chevron-right", t.dim, 11))
      .child(`Viewed ${nViewed}`))
      .when(showViewed, (e) => e.children(ord.filter((j) => isViewed(vk, files[j])).map(fileRow))));

  const codeRow = (d, j) => {
    const at = ix?.at && ix.at.file === f.path && ix.at.j === j;
    const cur = d.hunk && j === curJ;
    const bg = d.add ? `${OK}24` : d.del ? `${BAD}24` : d.hunk ? `${INFO}${cur ? "33" : "14"}` : clear;
    const text = d.ln.length ? d.ln : " ";
    let el = h_flex().id(`${idp}-l-${j}`).items_start().min_h(17).bg(at ? `${t.accent.slice(0, 7)}33` : bg)
      .border_l_2().border_color(cur ? t.accent : clear)
      .child(div().flex_none().w(38).pr(6).text_right().text_color(t.dim).child(d.no == null ? " " : String(d.no)))
      .child((wrap ? div().flex_1().min_w(0).whitespace_normal() : div().flex_none().whitespace_nowrap()).pr(12)
        .text_color(d.hunk ? t.dim : d.add ? OK : d.del ? BAD : t.foreground).child(text));
    if (ix && d.no != null) el = el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => ix.pick(f.path, d.no, j, cx));
    return el;
  };
  const codeBlock = (b, bi) => {
    const rows = v_flex().min_w_full().children(b.rows.map(([d, j]) => codeRow(d, j)));
    return wrap ? rows.w_full() : div().id(`${idp}-seg-${bi}`).w_full().overflow_x_scrollbar().child(rows);
  };
  // A comment thread under its line (full width), with the composer when this is the clicked line.
  const thread = (b) => v_flex().id(`${idp}-th-${b.j}`).mx(8).my(4).rounded(T.r.panel).border_1().border_color(b.at ? t.accent : t.border)
    .bg(t.surface).overflow_hidden().font_family("JetBrains Mono")
    .children(b.here.map((c, k) => v_flex().px(8).py(6).gap(2).when(k > 0, (e) => e.border_t_1().border_color(t.border))
      .child(h_flex().gap(6).items_center()
        .child(iconEl("messages", c.by === "ty" ? t.accent : t.muted, 11))
        .child(div().text_size(T.text.xs).font_medium().text_color(t.foreground).child(c.by === "ty" ? "You" : c.by ?? "agent"))
        .when(Boolean(c.ts), (e) => e.child(relTime(t, `${idp}-th-${b.j}-ts-${k}`, c.ts))))
      .child(div().text_size(T.text.sm).line_height(`${T.lh.sm}px`).whitespace_normal().text_color(t.foreground).child(c.text))))
    .when(!b.at && Boolean(ix), (el) => el.child(h_flex().id(`${idp}-th-${b.j}-re`).h(26).px(8).gap(6).items_center().cursor_pointer()
      .border_t_1().border_color(t.border).text_size(T.text.xs).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => ix.pick(f.path, b.d.no, b.j, cx))
      .child("Reply…")))
    .when(b.at && Boolean(liveHandle(ix?.input)), (el) => el.child(v_flex().px(8).py(8).gap(6).when(b.here.length > 0, (e) => e.border_t_1().border_color(t.border))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // keep the focus in the comment box
      .on_key_down((e, cx) => {
        if (e.key === "enter" && !e.modifiers?.shift) { cx.stop_propagation(); ix.send(cx); }
        else if (e.key === "escape") { cx.stop_propagation(); ix.cancel(cx); grab(s, cx); }
      })
      .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(`Comment on ${f.path}:${b.d.no} for the agent`))
      .child(Textarea.new(ix.input).w_full().px(8).py(6).rounded(T.r.ctrl).border_1().border_color(t.accent).bg(t.background)
        .text_size(T.text.sm).text_color(t.foreground))
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child("Enter send · Shift+Enter newline · Esc cancel"))
        .child(button(t, `${idp}-cx`, "Cancel", (_e, cx) => { ix.cancel(cx); grab(s, cx); }, { small: true, ghost: true }))
        .child(button(t, `${idp}-csend`, "Comment", (_e, cx) => ix.send(cx), { small: true, primary: true })))));

  const viewer = !f ? null : v_flex().border_t_1().border_color(t.border)
    .child(h_flex().h(T.h.rowDense).px(12).gap(8).items_center().text_size(T.text.xs).text_color(t.muted)
      .child(checkBox(t, `${idp}-viewed`, viewed, act((cx) => toggleViewed(s, files, vk, sel, cx, ix)), viewed ? "Viewed (V to unmark)" : "Mark as viewed (V): collapses the file"))
      .child(div().flex_1().min_w(0).truncate().text_color(viewed ? t.dim : t.foreground).child(f.path))
      .when(hunks.length > 0, (el) => el.child(div().flex_none().text_color(t.dim)
        .child(s.hunk != null ? `Change ${s.hunk + 1} of ${hunks.length}` : `${hunks.length} change${hunks.length === 1 ? "" : "s"}`)))
      .when(Boolean(ix) && Boolean(f.diff) && !collapsed && hunks.length === 0, (el) => el.child(div().flex_none().text_color(t.dim).child("Click a line to comment"))))
    .when(collapsed, (el) => el.child(h_flex().id(`${idp}-peek`).h(T.h.rowDense).px(12).gap(6).items_center().cursor_pointer()
      .text_size(T.text.xs).text_color(t.dim).hover((st) => st.text_color(t.foreground))
      .on_click((_e, cx) => { s.peek = f.path; cx.notify(); })
      .child(iconEl("check", OK, 11)).child("Viewed · show the diff")))
    .when(!collapsed, (el) => el.child(f.diff
      ? v_flex().id(`${idp}-diff`).w_full().max_h(560).overflow_y_scrollbar().pb(6)
        .when(Boolean(liveHandle(s.sh)), (e) => e.track_scroll(s.sh))
        .font_family("JetBrains Mono").text_size(T.text.xs).line_height(1.45)
        .children(out.map((b, bi) => (b.thread ? thread(b) : codeBlock(b, bi))))
      : tier ? noPatch(t, idp, f, tier, s)
      : div().px(12).pb(12).text_size(T.text.xs).text_color(t.dim).child(f.status === "untracked" ? "New file, not added to git yet (no diff until the agent stages or commits it)." : "No text diff (binary, renamed only, or too large).")))
    .when(Boolean(f.truncated) && !collapsed && !tier, (el) => el.child(div().px(12).pb(6).text_size(T.text.xs).text_color(WARN).child("Diff truncated (very large file).")))
    .when(lines.length > shown.length && !collapsed, (el) => el.child(h_flex().id(`${idp}-more`).h(T.h.rowDense).px(12).items_center().cursor_pointer()
      .border_t_1().border_color(t.border).text_size(T.text.xs).text_color(t.accent)
      .on_click((_e, cx) => { s.limit += STEP; cx.notify(); })
      .child(`Show more (${lines.length - shown.length} more lines)`)));
  return v_flex().id(`${idp}-dv`)
    .when(Boolean(s.fh), (el) => el.track_focus(s.fh))
    .on_mouse_down("left", (_e, cx) => { if (!s.fh) { grab(s, cx); cx.notify(); } else grab(s, cx); })
    .on_key_down((e, cx) => diffKey(e, cx, s, files, vk, ix))
    .when(files.length > 0, (el) => el.child(tools))
    .child(fileList).when(Boolean(viewer), (el) => el.child(viewer));
}

// The expanded review under the link row (null when closed).
export function reviewPanel(host, t, p, x, l, i) {
  const k = keyOf(p, x, l);
  if (openKey !== k) return null;
  const s = R[k];
  const box = v_flex().id(`mp-rv-${i}`).mx(6).mb(6).rounded(T.r.panel).border_1().border_color(t.border).bg(t.background).overflow_hidden();
  if (!s || s.loading) return box.child(div().py(T.sp.sm).child(skeleton(t, 4, { avatar: false, h: T.h.rowDense })));
  if (s.err) {
    return box.child(v_flex().px(12).py(12).gap(8)
      .child(div().text_size(T.text.xs).line_height(1.45).text_color(BAD).whitespace_normal().child(s.err))
      .child(h_flex().child(button(t, `mp-rv-retry-${i}`, "Try again", (_e, cx) => { load(cx, k, p, l); cx.notify(); }, { small: true }))));
  }
  const d = s.data ?? {};
  const files = arr(d.files);
  const sum = (key) => files.reduce((a, y) => a + (Number(y[key]) || 0), 0);
  const verdict = s.verdict === "approved" ? ["Approved", OK] : s.verdict === "changes" ? ["Changes requested", BAD] : null;

  const head = v_flex().px(12).pt(12).pb(8).gap(4)
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_semibold().child(d.title || l.title || l.url))
      .child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(d.state ?? "")))
    .child(h_flex().gap(8).items_center().text_size(T.text.xs)
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child([d.author, d.source && d.target ? `${d.source} → ${d.target}` : ""].filter(Boolean).join(" · ")))
      .child(div().flex_none().text_color(OK).child(`+${sum("additions")}`))
      .child(div().flex_none().text_color(BAD).child(`−${sum("deletions")}`)));

  const actions = s.asking && liveHandle(s.input)   // the input is created in the click handler (not allowed during render)
    ? h_flex().px(12).py(8).gap(6).items_center().border_t_1().border_color(t.border)
      .child(h_flex().flex_1().min_w(0).h(28).px(8).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.surface)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // keep the focus in the comment box (task P31.SS1.SH1.T29)
        .child(Input.new(s.input).flex_1().h(26).text_size(T.text.sm).text_color(t.foreground)))
      .child(iconButton(t, `mp-rv-send-${i}`, "send", (_e, cx) => send(host, cx, s, p, x, l), "Send", { size: 28, color: t.accent }))
      .child(iconButton(t, `mp-rv-x-${i}`, "x", (_e, cx) => { s.asking = false; cx.notify(); }, "Cancel", { size: 28 }))
    : h_flex().px(12).py(8).gap(6).items_center().border_t_1().border_color(t.border)
      .when(Boolean(verdict), (el) => el.child(div().flex_1().text_size(T.text.xs).font_medium().text_color(verdict[1]).child(verdict[0])))
      .when(!verdict, (el) => el.child(div().flex_1().text_size(T.text.xs).text_color(t.dim).child(s.busy ? "Sending…" : `${files.length} file${files.length === 1 ? "" : "s"}`)))
      .child(button(t, `mp-rv-ch-${i}`, "Request changes", (_e, cx) => {
        if (s.busy) return;
        s.asking = true;
        const inp = commentInput(host, s, p, x, l); inp.set_value(""); inp.focus();
        cx.notify();
      }, { small: true, danger: true }))
      .child(button(t, `mp-rv-ok-${i}`, "Approve", (_e, cx) => { if (!s.busy) cx.spawn(async (cx) => decide(host, cx, s, p, x, l, true)); }, { small: true, primary: true, iconName: "check" }));

  return box.child(head).child(diffView(t, s, files, `mp-rv-${i}`, null, k)).child(actions);
}

// ------------------------------------------------------------ task worktree diff
const W = {};         // "<slug>/<task id>" -> worktree diff state
const wkey = (p, x) => `${p.slug}/${x.id}`;
export const wtState = (p, x) => W[wkey(p, x)] ?? null;

// Demo mode: a small believable diff per task (hp is never called).
function demoDiff(x, scope) {
  const slug = String(x.worktree?.branch ?? `task/${x.id}`).split("/").pop().replace(/^\d+-/, "") || "change";
  const file = (path, status, diff) => {
    const ls = diff.split("\n");
    return { path, status, diff, loadMode: "auto", additions: ls.filter((l) => l.startsWith("+")).length, deletions: ls.filter((l) => l.startsWith("-")).length };
  };
  // Tiered files: named with their counts, the patch read on a click (large) or never (too large, binary).
  const big = (path, status, additions, loadMode) => ({ path, status, diff: "", loadMode, additions, deletions: 0 });
  const files = [
    file(`src/${slug}.ts`, "added", `@@ -0,0 +1,9 @@\n+// Task #${x.id}: ${slug.replace(/-/g, " ")}\n+import { config } from "./config";\n+\n+export async function run(env = config.env) {\n+  const started = Date.now();\n+  await config.client.ping();\n+  console.log(\`${slug} ok in \${Date.now() - started} ms\`);\n+  return true;\n+}`),
    file("src/config.ts", "modified", "@@ -4,9 +4,11 @@ export const config = {\n   env: process.env.NODE_ENV ?? \"development\",\n-  timeoutMs: 5000,\n+  timeoutMs: 15000,\n+  retries: 3,\n   client: createClient({\n     url: process.env.API_URL,\n-    pool: 4,\n+    pool: 8,\n+    keepAlive: true,\n   }),\n };"),
    file("tests/smoke.spec.ts", "modified", `@@ -12,4 +12,9 @@ describe("smoke", () => {\n   it("starts", async () => {\n     expect(await boot()).toBe(true);\n   });\n+\n+  it("${slug} runs", async () => {\n+    const { run } = await import("../src/${slug}");\n+    expect(await run("test")).toBe(true);\n+  });\n });`),
    file("notes/scratch.md", "untracked", ""),
    big("data/fixtures.json", "added", 1200, "on_demand"),
    big("data/dump.sql", "added", 30000, "too_large"),
    { path: "assets/logo.png", status: "added", diff: "", loadMode: "binary", additions: 0, deletions: 0 },
  ];
  const pruned = Boolean(x.worktree?.pruned);
  return {
    branch: x.worktree?.branch ?? "", target: "main", base: "4e1c0a7", ahead: 3, behind: 0, dirty: pruned ? 0 : 2,
    pruned, merged: x.worktree?.merged ?? "", scope,
    files: scope === "uncommitted" ? (pruned ? [] : files.slice(1, 2).concat(files.slice(3, 4))) : pruned ? files.slice(0, 3) : files,
  };
}
const demoBigDiff = (n) => `@@ -0,0 +1,${n} @@\n${Array.from({ length: n }, (_, i) => `+  { "id": ${i + 1}, "name": "fixture-${i + 1}", "ok": true },`).join("\n")}`;
const DEMO_TREE = ["src", "src/config.ts", "tests", "tests/smoke.spec.ts", "data", "data/fixtures.json", "data/dump.sql", "assets", "assets/logo.png", "README.md", "package.json"]
  .map((path) => ({ path, name: path.split("/").pop(), type: /\.[a-z]+$/.test(path) ? "file" : "dir", ...(/\.[a-z]+$/.test(path) ? { size: 1200 } : {}) }));

// Palette command `changes:<spacedock>|<id>|<op>|<arg>` (task P22.SS1.SH1.T2): drives the Changes tab without the pointer, so a
// check can show the real window. ops: open (tab + diff), files, diff, pick <path>, load <path>, dir <path>, file <path>.
export function devChanges(slug, id, op, arg = "") {
  const p = { slug }, x = { id };
  const cx = { spawn: (fn) => fn(cx), notify() {} }; // no pointer, no view context: the next draw shows what loaded
  let s = wtState(p, x);
  if (!s || op === "open") s = wtLoad(demo() ? null : cx, p, x, s?.scope);
  if (op === "files") { s.mode = "files"; if (!s.tr?.entries) trLoad(cx, p, x, s); }
  else if (op === "diff") s.mode = "diff";
  else if (op === "pick") { const i = arr(s.data?.files).findIndex((f) => f.path === arg); if (i >= 0) { s.mode = "diff"; pickFile(s, i, cx, null); const f = s.data.files[i]; if (needsPatch(s, f)) loadPatch(cx, p, x, s, f); } }
  else if (op === "load") { const f = arr(s.data?.files).find((y) => y.path === arg); if (f) loadPatch(cx, p, x, s, f); }
  else if (op === "dir" && s.tr) { s.tr.open.add(arg); trLoadDir(cx, p, x, s, arg); }
  else if (op === "file" && s.tr) { s.mode = "files"; const parts = arg.split("/"); for (let i = 1; i < parts.length; i++) s.tr.open.add(parts.slice(0, i).join("/")); trOpenFile(cx, p, x, s, arg, undefined); }
}

export function wtLoad(cx, p, x, scope) {
  const k = wkey(p, x), old = W[k];
  const s = (W[k] = { loading: true, data: null, err: "", sel: 0, limit: STEP, scope: scope ?? old?.scope ?? "all", at: null, input: WI[k] ?? null, ctx: null, local: old?.local ?? [], busy: false, fh: old?.fh ?? null, sh: old?.sh ?? null, showViewed: old?.showViewed ?? false, mode: old?.mode ?? "diff", xd: {}, tr: old?.tr ?? null });
  if (demo()) { s.loading = false; s.data = demoDiff(x, s.scope); if (s.mode === "files") trLoad(null, p, x, s); return s; }
  if (!engineHas("worktree", "diff")) { s.loading = false; s.err = "fleetctl cannot show a task's diff yet."; return s; }
  cx.spawn(async (cx) => {
    const r = await hp(["worktree", "diff", String(x.id)], { p: p.slug, as: "ty", json: true, scope: s.scope === "uncommitted" ? "uncommitted" : undefined }, 90000);
    if (r.ok) { try { s.data = JSON.parse(r.out); } catch { s.err = "hp worktree diff returned something unexpected."; } }
    else s.err = r.err || "Could not load the worktree diff.";
    s.loading = false;
    cx.notify();
    if (!s.err) { if (s.mode === "files") trLoad(cx, p, x, s); await autoLoad(cx, p, x, s); }
  });
  return s;
}

// ------------------------------------------------------------ tiered loading
// A file's whole patch, read with `fleetctl git diff --task <id> --file <path>`; kept in s.xd[path] = { loading, err, diff, done }.
const AUTO_PREFETCH = 40; // auto files read at once after the list shows (the rest load when picked)
export const patchState = (s, f) => s.xd?.[f.path] ?? {};
export const needsPatch = (s, f) => f.loadMode === "auto" && !f.diff && f.status !== "untracked" && !patchState(s, f).done && !patchState(s, f).loading && !patchState(s, f).err;
export function loadPatch(cx, p, x, s, f) {
  const e = (s.xd[f.path] ??= {});
  if (e.loading || e.done) return Promise.resolve();
  e.loading = true; e.err = "";
  const finish = (diff, err) => { e.loading = false; if (err) e.err = err; else { e.diff = diff; e.done = true; } };
  if (demo()) { finish(f.loadMode === "on_demand" ? demoBigDiff(f.additions) : "", ""); return Promise.resolve(); }
  return (async () => {
    const r = await hp(["git", "diff"], { p: p.slug, as: "ty", tid: String(x.id), file: f.path, scope: s.scope === "uncommitted" ? "uncommitted" : undefined }, 120000);
    let d = null;
    if (r.ok) { try { d = r.json ?? JSON.parse(r.out); } catch { /* reported below */ } }
    const hit = arr(d?.files).find((y) => y.path === f.path);
    if (!r.ok) finish("", r.err || "Could not load this file's diff.");
    else if (!d) finish("", "fleetctl git diff returned something unexpected.");
    else finish(String(hit?.diff ?? ""), "");
    cx?.notify();
  })();
}
// Auto files are read one after another (the picked one first), so a big change opens at once and fills in.
async function autoLoad(cx, p, x, s) {
  const files = arr(s.data?.files);
  for (let n = 0; n < AUTO_PREFETCH; n++) {
    const pick = [files[Math.min(s.sel, files.length - 1)], ...files].find((f) => f && needsPatch(s, f));
    if (!pick || W[wkey(p, x)] !== s) return;
    await loadPatch(cx, p, x, s, pick);
  }
}

// ------------------------------------------------------------ file tree and file view
// `fleetctl fs tree` lists every file of the berth; `fs read` reads one (up to 1 MB). s.tr: { loading, err, entries, truncated, open, file }.
function trLoad(cx, p, x, s) {
  const tr = (s.tr ??= { open: new Set([""]), file: null, loaded: new Set() });
  tr.loading = true; tr.err = ""; tr.loaded.clear();
  if (demo()) { tr.loading = false; tr.entries = sortEntries(DEMO_TREE); tr.truncated = false; return; }
  cx.spawn(async (cx) => {
    const r = await hp(["fs", "tree"], { p: p.slug, as: "ty", tid: String(x.id) }, 90000);
    let d = null;
    if (r.ok) { try { d = r.json ?? JSON.parse(r.out); } catch { /* reported below */ } }
    if (d) { tr.entries = sortEntries(d.entries); tr.truncated = Boolean(d.truncated); } else tr.err = r.ok ? "fleetctl fs tree returned something unexpected." : (r.err || "Could not list the files.");
    tr.loading = false;
    cx.notify();
  });
}
function trOpenFile(cx, p, x, s, path, size) {
  const tr = s.tr;
  const fv = (tr.file = { path, size, loading: true, err: "", limit: STEP });
  if (demo()) { fv.loading = false; fv.binary = /\.(png|jpg)$/.test(path); fv.content = fv.binary ? "" : Array.from({ length: 900 }, (_, i) => `line ${i + 1} of ${path}`).join("\n"); fv.truncated = false; return; }
  cx.spawn(async (cx) => {
    const r = await hp(["fs", "read"], { p: p.slug, as: "ty", tid: String(x.id), path }, 60000);
    let d = null;
    if (r.ok) { try { d = r.json ?? JSON.parse(r.out); } catch { /* reported below */ } }
    if (tr.file !== fv) return; // another file was picked meanwhile
    if (d) Object.assign(fv, { binary: Boolean(d.binary), truncated: Boolean(d.truncated), content: String(d.content ?? ""), size: d.size ?? size });
    else fv.err = r.ok ? "fleetctl fs read returned something unexpected." : (r.err || "Could not read this file.");
    fv.loading = false;
    cx.notify();
  });
}
// Owner edit (plan task P22.SS1.SH1.T3, D5): Edit opens the file in a text box, Commit writes it (`fleetctl fs write --owner`)
// and commits it on the Task branch (`fleetctl git commit --owner`). fleetctl refuses main, public repositories and agents' Berths.
// fv.edit: { area, msg, busy, err }.
export function trEdit(p, x, s) {
  const fv = s.tr?.file;
  if (!fv || fv.loading || fv.err || fv.binary || fv.truncated || fv.edit) return;
  const area = TextareaState.new({ value: String(fv.content ?? ""), rows: 12 });
  try { area.set_auto_grow(8, 24); } catch {}
  const msg = InputState.new({ value: `Fix ${fv.path}`, placeholder: "Commit message" });
  fv.edit = { area, msg, busy: false, err: "" };
}
export function trCommit(cx, p, x, s) {
  const fv = s.tr?.file, ed = fv?.edit;
  if (!ed || ed.busy) return;
  const text = String(ed.area.value() ?? "");
  const message = String(ed.msg.value() ?? "").trim() || `Fix ${fv.path}`;
  if (text === String(fv.content ?? "")) { ed.err = "Nothing changed: edit the file first."; cx.notify(); return; }
  ed.busy = true; ed.err = "";
  cx.spawn(async (cx) => {
    if (demo()) { ed.busy = false; toast("Not committed", "Demo mode: nothing was written.", "success"); cx.notify(); return; }
    const opts = { p: p.slug, as: "ty", tid: String(x.id), owner: true };
    const w = await hp(["fs", "write"], { ...opts, path: fv.path }, 60000, text);
    if (!w.ok) { ed.busy = false; ed.err = w.err || "Could not write the file."; cx.notify(); return; }
    const c = await hp(["git", "commit"], { ...opts, file: fv.path, message }, 60000);
    if (!c.ok) { ed.busy = false; ed.err = `Saved in the berth, but not committed: ${c.err || "git commit failed"}`; fv.content = text; cx.notify(); return; }
    fv.content = text; fv.size = text.length; fv.edit = null;
    toast("Committed", `${fv.path} on ${x.worktree?.branch ?? "the Task branch"}${c.json?.sha ? ` · ${String(c.json.sha).slice(0, 8)}` : ""}`, "success");
    wtLoad(cx, p, x);
    cx.notify();
  });
}
// The rows of the tree that show: a folder's children only while it and every folder above it is open.
// `entries` come from sortEntries (a folder before the files beside it, its children right after it), so one pass is enough:
// a row shows when its folder shows and is open. A berth can hold thousands of files, and this runs on every draw.
export function treeRows(entries, open) {
  const rows = [], shownOpen = new Set([""]);
  for (const e of arr(entries)) {
    const at = e.path.lastIndexOf("/");
    if (!shownOpen.has(at < 0 ? "" : e.path.slice(0, at))) continue;
    if (e.type === "dir" && open.has(e.path)) shownOpen.add(e.path);
    rows.push({ e, depth: at < 0 ? 0 : e.path.split("/").length - 1 });
  }
  return rows;
}
// Folders before files at every level, then by name; the keys are made once per entry, not once per comparison.
export function sortEntries(entries) {
  const keyed = arr(entries).map((e) => ({ e, k: e.path.split("/").map((seg, i, all) => `${i < all.length - 1 || e.type === "dir" ? "0" : "1"}${seg.toLowerCase()}`).join("\0") }));
  keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  return keyed.map((y) => y.e);
}
// A root listing cut at the cap leaves folders half-listed: opening one reads that folder alone.
function trLoadDir(cx, p, x, s, dir) {
  const tr = s.tr;
  if (!tr?.truncated || tr.loaded.has(dir)) return;
  tr.loaded.add(dir);
  cx.spawn(async (cx) => {
    const r = await hp(["fs", "tree"], { p: p.slug, as: "ty", tid: String(x.id), path: dir }, 90000);
    let d = null;
    if (r.ok) { try { d = r.json ?? JSON.parse(r.out); } catch { /* the folder keeps what it had */ } }
    if (d) tr.entries = sortEntries([...tr.entries.filter((e) => !e.path.startsWith(`${dir}/`)), ...arr(d.entries)]);
    else tr.loaded.delete(dir);
    cx.notify();
  });
}
const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

function filesView(host, t, p, x, s, changed) {
  const tr = s.tr;
  if (!tr || tr.loading) return div().pb(T.sp.sm).child(skeleton(t, 5, { avatar: false, h: T.h.rowDense }));
  if (tr.err) return v_flex().px(12).pb(12).gap(8).child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(tr.err))
    .child(h_flex().child(button(t, "mp-wt-tr-retry", "Try again", (_e, cx) => { trLoad(cx, p, x, s); cx.notify(); }, { small: true })));
  const rows = treeRows(tr.entries, tr.open);
  const byPath = new Map(changed.map((f) => [f.path, f]));
  const row = ({ e, depth }, j) => {
    const dir = e.type === "dir", on = tr.file?.path === e.path, c = byPath.get(e.path), open = tr.open.has(e.path);
    return h_flex().id(`mp-wt-tr-${j}`).h(T.h.rowDense).mx(4).pl(8 + depth * 14).pr(8).gap(6).items_center().rounded(T.r.ctrl).cursor_pointer()
      .bg(on ? t.hover : clear).hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => {
        if (dir) { if (open) tr.open.delete(e.path); else { tr.open.add(e.path); trLoadDir(cx, p, x, s, e.path); } }
        else trOpenFile(cx, p, x, s, e.path, e.size);
        cx.notify();
      })
      .child(iconEl(dir ? (open ? "chevron-down" : "chevron-right") : "file-text", t.dim, 11))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(on || dir ? t.foreground : t.muted).child(e.name))
      .when(Boolean(c), (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(c.status === "untracked" ? WARN : OK).child(c.status === "added" || c.status === "untracked" ? "new" : c.status === "deleted" ? "deleted" : "changed")))
      .when(!dir && e.size != null, (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(fmtSize(e.size))));
  };
  const list = v_flex().id("mp-wt-tree").py(4).max_h(300).overflow_y_scrollbar().border_t_1().border_color(t.border)
    .when(rows.length === 0, (el) => el.child(div().px(12).py(6).text_size(T.text.xs).text_color(t.dim).child("This berth holds no files.")))
    .children(rows.map(row))
    .when(tr.truncated, (el) => el.child(div().px(12).py(4).text_size(T.text.xs).text_color(WARN).child("The list is cut short (very many files).")));
  const fv = tr.file;
  const lines = fv && !fv.loading && !fv.err && !fv.binary ? String(fv.content ?? "").replace(/\n$/, "").split("\n") : [];
  const shown = lines.slice(0, fv?.limit ?? STEP);
  const inDiff = fv ? changed.findIndex((f) => f.path === fv.path) : -1;
  // Edit: a text file read whole, in a berth that is still there and not merged (fleetctl enforces main and public repositories).
  const w = x.worktree;
  const canEdit = Boolean(fv && !fv.loading && !fv.err && !fv.binary && !fv.truncated && engineHas("fs", "write") && w && !w.pruned && !w.merged);
  const view = !fv ? div().px(12).py(8).text_size(T.text.xs).text_color(t.dim).child("Pick a file to read it.")
    : v_flex().border_t_1().border_color(t.border)
      .child(h_flex().h(T.h.rowDense).px(12).gap(8).items_center().text_size(T.text.xs).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(fv.path))
        .when(fv.size != null, (el) => el.child(div().flex_none().text_color(t.dim).child(fmtSize(fv.size))))
        .when(inDiff >= 0 && !fv.edit, (el) => el.child(button(t, "mp-wt-fv-diff", "Show its diff", (_e, cx) => { s.mode = "diff"; pickFile(s, inDiff, cx, null); cx.notify(); }, { small: true, ghost: true })))
        .when(canEdit && !fv.edit, (el) => el.child(button(t, "mp-wt-fv-edit", "Edit", (_e, cx) => { trEdit(p, x, s); cx.notify(); }, { small: true, iconName: "pencil" })))
        .when(Boolean(fv.edit), (el) => el.child(button(t, "mp-wt-fv-cancel", "Cancel", (_e, cx) => { if (!fv.edit.busy) { fv.edit = null; cx.notify(); } }, { small: true, ghost: true })))
        .when(Boolean(fv.edit), (el) => el.child(button(t, "mp-wt-fv-commit", fv.edit?.busy ? "Committing…" : "Commit", (_e, cx) => trCommit(cx, p, x, s), { small: true, primary: true, iconName: "check" }))))
      .when(Boolean(fv.edit), (el) => el.child(v_flex().px(12).pb(8).gap(6)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // keep the focus in the editor boxes (task P31.SS1.SH1.T29)
        .child(div().text_size(T.text.xs).text_color(t.dim).child(`Committed on ${x.worktree?.branch ?? "the Task branch"}, never main. The agent keeps working on the same branch.`))
        .child(Textarea.new(fv.edit.area).w_full().px(8).py(6).rounded(T.r.ctrl).border_1().border_color(t.accent).bg(t.background).font_family("JetBrains Mono").text_size(T.text.xs))
        .child(Input.new(fv.edit.msg).w_full().px(8).rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background))
        .when(Boolean(fv.edit.err), (e2) => e2.child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(fv.edit.err)))))
      .when(fv.loading, (el) => el.child(div().pb(T.sp.sm).child(skeleton(t, 4, { avatar: false, h: T.h.rowDense }))))
      .when(Boolean(fv.err), (el) => el.child(div().px(12).pb(12).text_size(T.text.xs).text_color(BAD).whitespace_normal().child(fv.err)))
      .when(Boolean(fv.binary), (el) => el.child(div().px(12).pb(12).text_size(T.text.xs).text_color(t.dim).child("Binary file: not shown.")))
      .when(lines.length > 0 && !fv.edit, (el) => el.child(v_flex().id("mp-wt-fv-body").w_full().max_h(560).overflow_y_scrollbar().pb(6).font_family("JetBrains Mono").text_size(T.text.xs).line_height(1.45)
        .child(v_flex().min_w_full().w_full()   // the diff's own wrapper: wrapped lines need it to take their height
          .children(shown.map((ln, i) => h_flex().id(`mp-wt-fv-${i}`).items_start().min_h(17)
            .child(div().flex_none().w(44).pr(6).text_right().text_color(t.dim).child(String(i + 1)))
            .child(div().flex_1().min_w(0).whitespace_normal().pr(12).text_color(t.foreground).child(ln.length ? ln : " ")))))))
      .when(Boolean(fv.truncated), (el) => el.child(div().px(12).pb(6).text_size(T.text.xs).text_color(WARN).child("Showing the first 1 MB of this file.")))
      .when(lines.length > shown.length, (el) => el.child(h_flex().id("mp-wt-fv-more").h(T.h.rowDense).px(12).items_center().cursor_pointer()
        .border_t_1().border_color(t.border).text_size(T.text.xs).text_color(t.accent)
        .on_click((_e, cx) => { fv.limit += STEP; cx.notify(); })
        .child(`Show more (${lines.length - shown.length} more lines)`)));
  return v_flex().child(list).child(view);
}

// One comment input per task, bound once; it sends with the task's current state (s.ctx is set on pick).
const WI = {};
function wtInput(k) {
  WI[k] = liveHandle(WI[k]); // B31: a box from a closed view is made again
  if (!WI[k]) {
    // Multi-line (Shift+Enter newline); Enter sends via the composer's key handler (diffView).
    WI[k] = TextareaState.new({ placeholder: "Comment for the agent…", rows: 2 });
    try { WI[k].set_auto_grow(2, 8); } catch {}
    WI[k].on("submit", (e, cx) => { const s = W[k]; if (s?.ctx && !e?.shift) wtSend(s.ctx.host, cx, s, s.ctx.p, s.ctx.x); });
  }
  if (W[k]) W[k].input = WI[k];
  return WI[k];
}
function wtSend(host, cx, s, p, x) {
  const text = s.input?.value().trim();
  if (!text || s.busy || !s.at) return;
  const { file, line } = s.at;
  const msg = `Comment on ${file}:${line}: ${text}`;
  s.busy = true;
  cx.spawn(async (cx) => {
    if (demo()) toast("Comment sent", "Demo mode: nothing was sent.", "success");
    else {
      let kept = null;
      try { kept = await keepInput({ kind: "line-comment", where: p.slug, to: x.agent || "all", task: String(x.id), text: msg }); } catch (e) {
        s.busy = false;
        toast("Not kept, so not sent", `Your comment could not be saved on this computer (${String(e?.message ?? e)}); it is still in the box.`, "error");
        cx.notify();
        return;
      }
      const r = await say(p.slug, x.agent || "all", msg, x.id);
      if (!r.ok) { sentSuperseded(kept, "the line comment was not sent; the words are still in the box"); s.busy = false; toast("Comment not sent", r.err, "error"); cx.notify(); return; }
      sentOk(kept);
      if (engineHas("task", "note")) {
        // `input`: these are the owner's words, whichever terminal started this window (task P21.SS2.SH1.T2).
        const r2 = await hp(["task", "note", String(x.id), msg], { p: p.slug, as: "ty", "no-send": true, input: kept });
        if (!r2.ok) toast("Not saved as a task note", r2.err, "warning");
      }
      toast("Comment sent", `${x.agent || "the team"} · ${file}:${line}`, "success");
    }
    s.local.push({ file, line, text, by: "ty", ts: new Date().toISOString() });
    s.busy = false; s.at = null;
    s.input?.set_value("");
    try { s.fh?.focus(); } catch {} // back to the diff keys (n / p / j / k)
    host?.reload?.(cx);
    cx.notify();
  });
}

// Comments already on the task (notes "Comment on <file>:<line>: ...") plus ones sent in this session.
function wtComments(s, x) {
  const out = [];
  for (const n of arr(x.notes)) {
    const m = String(n.text ?? "").match(/^Comment on (.+?):(\d+): ([\s\S]*)$/);
    if (m) out.push({ file: m[1], line: Number(m[2]), text: m[3], by: n.by, ts: n.ts });
  }
  for (const c of s.local) if (!out.some((o) => o.file === c.file && o.line === c.line && o.text === c.text)) out.push(c);
  return out;
}

// Changes tab, worktree part: branch → target, ahead/behind/uncommitted, scope switch, files and diff.
export function worktreeDiff(host, t, p, x) {
  const w = x.worktree;
  const s = W[wkey(p, x)];
  const box = v_flex().id("mp-wt-box").rounded(T.r.panel).border_1().border_color(t.border).bg(t.background).overflow_hidden();
  const d = s?.data;
  const scopeSeg = h_flex().flex_none().h(24).p(2).gap(2).rounded(T.r.ctrl).bg(t.raised)
    .children([["all", "All changes"], ["uncommitted", "Last turn"]].map(([k, label]) => h_flex().id(`mp-wt-scope-${k}`).h(20).px(6).items_center().rounded(T.r.chip).cursor_pointer()
      .bg((s?.scope ?? "all") === k ? t.surface : clear).text_size(T.text.xs).text_color((s?.scope ?? "all") === k ? t.foreground : t.muted)
      .tooltip(k === "all" ? `Everything on ${w.branch} since it left the default branch, uncommitted work included` : "Only what is not committed yet: the agent's current turn")
      .on_click((_e, cx) => { if ((s?.scope ?? "all") !== k) wtLoad(cx, p, x, k); cx.notify(); })
      .child(label)));
  // A file read on demand carries its patch from s.xd; the counts stay the list's own.
  const files = arr(d?.files).map((f) => (s?.xd?.[f.path]?.diff != null ? { ...f, diff: s.xd[f.path].diff } : f));
  const sum = (key) => files.reduce((a, y) => a + (Number(y[key]) || 0), 0);
  const mode = s?.mode ?? "diff";
  const modeSeg = h_flex().flex_none().h(24).p(2).gap(2).rounded(T.r.ctrl).bg(t.raised)
    .children([["diff", "Diff"], ["files", "Files"]].map(([k, label]) => h_flex().id(`mp-wt-mode-${k}`).h(20).px(6).items_center().rounded(T.r.chip).cursor_pointer()
      .bg(mode === k ? t.surface : clear).text_size(T.text.xs).text_color(mode === k ? t.foreground : t.muted)
      .tooltip(k === "diff" ? "What changed, file by file" : "Every file in the berth, changed or not")
      .on_click((_e, cx) => {
        if (!s || s.mode === k) return;
        s.mode = k;
        if (k === "files" && (!s.tr || s.tr.err || !s.tr.entries)) trLoad(cx, p, x, s);
        cx.notify();
      })
      .child(label)));
  const facts = d ? [
    `${d.ahead ?? 0} commit${d.ahead === 1 ? "" : "s"} ahead`,
    d.behind ? `${d.behind} behind` : "",
    d.dirty ? `${d.dirty} uncommitted` : "",
  ].filter(Boolean).join(" · ") : "";
  const head = v_flex().px(12).pt(8).pb(8).gap(4)
    .child(h_flex().gap(6).items_center()
      .child(iconEl("git-branch", t.muted, 12))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_medium().child(`${w.branch} → ${d?.target ?? "main"}`))
      .child(modeSeg)
      .when(mode === "diff", (el) => el.child(scopeSeg))
      .child(iconButton(t, "mp-wt-refresh", "loop", (_e, cx) => { wtLoad(cx, p, x); cx.notify(); }, "Refresh", { size: 24 })))
    .child(h_flex().gap(8).items_center().text_size(T.text.xs)
      .child(div().flex_1().min_w(0).truncate().text_color(d?.dirty ? WARN : t.dim)
        .child(w.merged ? `Merged into ${d?.target ?? "main"}${w.merge_sha ? ` (${w.merge_sha})` : ""}` : w.pruned ? `Worktree removed · branch kept${facts ? ` · ${facts}` : ""}` : facts || (s?.loading ? "Reading the worktree…" : "")))
      .when(files.length > 0, (el) => el.child(div().flex_none().text_color(OK).child(`+${sum("additions")}`)).child(div().flex_none().text_color(BAD).child(`−${sum("deletions")}`))));
  if (!s || s.loading) return box.child(head).child(s ? div().pb(T.sp.sm).child(skeleton(t, 4, { avatar: false, h: T.h.rowDense })) : div().px(12).pb(12).text_size(T.text.xs).text_color(t.dim).child("Not loaded yet."));
  if (s.err) {
    return box.child(head).child(v_flex().px(12).pb(12).gap(8)
      .child(div().text_size(T.text.xs).line_height(1.45).text_color(BAD).whitespace_normal().child(s.err))
      .child(h_flex().child(button(t, "mp-wt-retry", "Try again", (_e, cx) => { wtLoad(cx, p, x); cx.notify(); }, { small: true }))));
  }
  const ix = {
    comments: wtComments(s, x),
    at: s.at,
    input: s.input,
    pick: (file, line, j, cx) => {
      s.at = { file, line, j };
      s.ctx = { host, p, x };
      const inp = wtInput(wkey(p, x)); inp.set_value(""); inp.focus();
      cx.notify();
    },
    send: (cx) => wtSend(host, cx, s, p, x),
    cancel: (cx) => { s.at = null; cx.notify(); },
  };
  if (mode === "files") return box.child(head).child(filesView(host, t, p, x, s, files));
  const tier = { state: (f) => patchState(s, f), load: (f, cx) => loadPatch(cx, p, x, s, f), ensure: (f, cx) => { if (needsPatch(s, f)) loadPatch(cx, p, x, s, f); } };
  return box.child(head).child(diffView(t, s, files, "mp-wt", ix, wkey(p, x), tier))
    .when(files.length === 0 && s.scope === "uncommitted", (el) => el.child(div().px(12).pb(8).text_size(T.text.xs).text_color(t.dim).child("Nothing uncommitted: the last turn was committed.")));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./review.js";
import { registerMod } from "./modreg.js";
registerMod("review", SELF_MOD);
