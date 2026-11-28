// Ship's Log: one screen of the conversation between agents, by rank, where the owner reads it and answers.
// The left column is the rank tree of the agents that have spoken (Fleet Admiral > First Mate > Captain >
// Commander > Fighter; a rank with nobody in it is left out). The right side is the conversation of the
// selected agent: its reports up, the messages it sent and was sent, and the orders it was given, newest first
// (P1.SS2.SH1.T11), with the reply field above them.
// The Fleet Admiral row is the whole log. What you type goes to the selected agent (on the Fleet Admiral row,
// to whoever wrote to you last): `fleetctl shipslog send <to> <text>` records it, puts it in the agent's inbox
// and types it into its terminal. The data is `fleetctl shipslog --json` (src/ships-log.ts); nothing is kept here.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { setShared, shared } from "herdr";
import {
  demo, arr, fleetctlFor, listProjects, liveAgent, toast, agentAvatar, iconEl, iconButton, card, clear,
  OK, WARN, INFO, BAD, currentSlug, cachedSpacedock, scrollY,
} from "./lib.js";
import { relTime, emptyLine, skeleton } from "./ide.js";

// ------------------------------------------------------------ pure logic (tested without the UI)

const OWNER = "admiral";
const FIRST_MATE = "first-mate";
const SHOW = 200;

// The tree as rows, depth first: a node under its parent, its children in the order the engine gave (by rank).
export function treeRows(nodes) {
  const list = arr(nodes);
  const kids = new Map();
  for (const n of list) {
    const k = n.parent ?? null;
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(n);
  }
  const rows = [];
  const walk = (parent, depth) => {
    for (const n of kids.get(parent) ?? []) {
      rows.push({ id: n.id, rank: n.rank, label: n.label, depth, count: n.count ?? 0, last: n.last ?? null });
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

// The lines of one agent's conversation; the Fleet Admiral row is every line.
export function conversation(log, id) {
  const entries = arr(log?.entries);
  if (id === OWNER) return entries;
  return entries.filter((e) => e.from === id || e.to === id);
}

// Who a reply goes to: the selected agent, or on the Fleet Admiral row whoever last wrote to the owner
// (the First Mate when nobody has).
export function replyTarget(log, selected) {
  if (selected && selected !== OWNER) return selected;
  const last = [...arr(log?.entries)].reverse().find((e) => e.to === OWNER && e.from !== OWNER);
  return last?.from ?? FIRST_MATE;
}

// Lines to the owner that the owner has not answered (no later line from the owner to that agent).
export function waitingOnOwner(log) {
  const entries = arr(log?.entries);
  return entries.filter((e, i) => e.to === OWNER && e.from !== OWNER && !entries.slice(i + 1).some((x) => x.from === OWNER && x.to === e.from));
}

// The fleetctl calls, as [positional, options]; a reply that is empty or has two lines is not sent (null).
export const readCall = (sd) => [["shipslog", "--json"], { root: sd.path }];
export function sendCall(sd, to, text) {
  const t = String(text ?? "");
  if (!t.trim() || /[\r\n]/.test(t)) return null;
  return [["shipslog", "send", String(to), t], { root: sd.path }];
}

// ------------------------------------------------------------ the screen

const S = { sd: null, log: { nodes: [], entries: [] }, selected: OWNER, input: null, scroll: null, shown: null, loading: false, at: 0, failed: null, sending: false };
const now = () => Date.now();

// The spacedock whose log is shown: the open project, else the first real one on this fleet.
async function pickSpacedock() {
  const slug = currentSlug();
  const open = slug ? cachedSpacedock(slug) : null;
  if (open?.path) return open;
  const all = (await listProjects().catch(() => [])).filter((x) => !x.loose && x.path);
  return all.find((x) => x.fleet === "local" || !x.fleet) ?? all[0] ?? null;
}

async function readLog() {
  if (demo()) { S.sd = { name: "demo", path: "demo", fleet: "local" }; S.log = DEMO_LOG; S.failed = null; S.at = now(); return; }
  const sd = await pickSpacedock();
  S.sd = sd;
  if (!sd) { S.log = { nodes: [], entries: [] }; S.failed = null; S.at = now(); return; }
  const [positional, options] = readCall(sd);
  const r = await fleetctlFor(sd.fleet, positional, options);
  if (r?.ok && r.json) { S.log = { nodes: arr(r.json.nodes), entries: arr(r.json.entries) }; S.failed = null; }
  else S.failed = r?.err || "fleetctl shipslog did not answer";
  S.at = now();
}
// The count of lines waiting on the owner is shared (shared "mp.shipslogN") for the header.
export async function loadShipsLog() {
  await readLog();
  const n = waitingOnOwner(S.log).length;
  if (shared("mp.shipslogN") !== n) setShared("mp.shipslogN", n);
}

function refresh(cx) {
  S.loading = true;
  cx.spawn(async (cx) => {
    try { await loadShipsLog(); } catch (e) { S.failed = String(e?.message ?? e); S.at = now(); }
    S.loading = false;
    cx.notify();
  });
}

// The reply field. Made in Workspace.init, never during render: InputState.new throws there, and the screen
// stayed on its loading skeleton with "InputState.new(...) cannot run during render" (task P8.SS1.SH1.T36).
export function shipslogInput() {
  if (!S.scroll) { try { S.scroll = ScrollHandle.new(); } catch {} }
  if (!S.input) {
    S.input = InputState.new({ placeholder: "Reply…" });
    S.input.on("submit", (_e, cx) => sendReply(cx));
  }
  return S.input;
}

function sendReply(cx) {
  const text = S.input?.value().trim() ?? "";
  const to = replyTarget(S.log, S.selected);
  if (!text) return;
  if (demo()) { toast(`Sent to ${to}`, "Demo mode: nothing was sent.", "success"); S.input.set_value(""); return; }
  const call = S.sd ? sendCall(S.sd, to, text) : null;
  if (!call) { toast("Not sent", "A reply is one line and needs a spacedock.", "error"); return; }
  S.input.set_value("");
  S.sending = true;
  cx.notify();
  cx.spawn(async (cx) => {
    const r = await fleetctlFor(S.sd.fleet, call[0], call[1]);
    S.sending = false;
    if (r?.ok) toast(`Sent to ${to}`, String(r.out ?? "").replace(/^sent;\s*/, "") || "It is in the log.", "success");
    else { toast(`Not sent to ${to}`, r?.err || "fleetctl shipslog send failed", "error"); if (!S.input.value().trim()) S.input.set_value(text); }
    await loadShipsLog().catch(() => {});
    cx.notify();
  });
}

const RANK_COLOR = { "fleet-admiral": WARN, "first-mate": INFO, captain: INFO, commander: OK, fighter: OK, agent: null };
const STATE_COLOR = { working: OK, done: OK, blocked: BAD, failed: BAD, "needs-decision": WARN, paused: WARN };
const KIND_WORD = { say: "says to", report: "reports to", status: "reports to", order: "orders" };

function treeColumn(t) {
  const rows = treeRows(S.log.nodes);
  return v_flex().flex_none().w(260).h_full().min_h(0).border_r_1().border_color(t.border)
    .child(div().flex_none().px(16).pt(8).pb(6).text_size(T.text.xs).text_color(t.dim).child("Chain of command"))
    .child(scrollY("mp-sl-tree", v_flex().gap(2).px(8).pb(8).children(rows.map((r) => {
      const on = S.selected === r.id;
      const live = r.id === OWNER || r.id === FIRST_MATE ? null : S.sd?.agents ? liveAgent(S.sd, r.id) : null;
      return h_flex().id(`mp-sl-n-${r.id}`).h(T.h.rowDense).pl(8 + r.depth * 14).pr(8).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
        .bg(on ? `${t.accent}26` : clear).hover((s) => s.bg(on ? `${t.accent}26` : t.hover))
        .on_click((_e, cx) => { S.selected = r.id; cx.notify(); })
        .child(r.id === OWNER || r.id === FIRST_MATE
          ? h_flex().flex_none().size(18).rounded_full().items_center().justify_center().bg(t.raised).child(iconEl(r.id === OWNER ? "compass" : "users", t.muted, 11))
          : agentAvatar(t, r.id, live, 18))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(r.id === OWNER ? "Fleet Admiral (all)" : r.id))
          .child(div().truncate().text_size(T.text.xs).text_color(RANK_COLOR[r.rank] ?? t.dim).child(r.label)))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(r.count)));
    }))));
}

function line(t, e, i) {
  const mine = e.from === OWNER;
  const waiting = waitingOnOwner(S.log).some((w) => w.id === e.id);
  return v_flex().id(`mp-sl-l-${i}`).px(16).py(6).gap(2).border_b_1().border_color(t.border)
    .child(h_flex().gap(6).items_center()
      .child(div().text_size(T.text.xs).font_semibold().text_color(mine ? t.accent : t.foreground).child(mine ? "You" : e.from))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(`${KIND_WORD[e.kind] ?? "to"} ${e.to === OWNER ? "you" : e.to}`))
      .when(Boolean(e.state), (el) => el.child(div().text_size(T.text.xs).text_color(STATE_COLOR[e.state] ?? t.dim).child(e.state)))
      .when(e.kind === "order" && e.handled, (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child("acknowledged")))
      .when(waiting, (el) => el.child(div().text_size(T.text.xs).text_color(WARN).child("waiting for you")))
      .child(div().flex_1())
      .child(relTime(t, `mp-sl-ts-${i}`, e.ts)))
    .child(div().text_size(T.text.sm).line_height(`${T.lh.base}px`).whitespace_normal().text_color(t.foreground).child(e.text));
}

function conversationColumn(t, cx) {
  // Newest first, so the newest line is at the top under the reply field (P1.SS2.SH1.T11: the brief's "newest
  // first"; before, the oldest line was at the top and each conversation opened scrolled to the bottom).
  const lines = conversation(S.log, S.selected).slice(-SHOW).reverse();
  const to = replyTarget(S.log, S.selected);
  // A conversation opened, or a new line arrived: back to the top, where the newest line is.
  const key = `${S.selected}:${lines.length}:${lines[0]?.id ?? ""}`;
  if (S.scroll && lines.length && S.shown !== key) {
    S.shown = key;
    cx.timer.after(1, (cx) => { try { S.scroll.scroll_to_item(0); } catch {} cx.notify(); }); // not during render
  }
  return v_flex().flex_1().min_w(0).h_full().min_h(0)
    .child(h_flex().flex_none().h(T.h.row).px(16).gap(8).items_center().border_b_1().border_color(t.border)
      .child(div().text_size(T.text.sm).font_semibold().child(S.selected === OWNER ? "Everything in the fleet" : S.selected))
      .child(div().flex_1())
      .child(div().text_size(T.text.xs).text_color(t.dim).child(`${lines.length} line${lines.length === 1 ? "" : "s"}, newest first`)))
    .child(h_flex().flex_none().px(12).py(8).gap(6).items_center().border_b_1().border_color(t.border)
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`→ ${to}`))
      .child(h_flex().id("mp-sl-in").flex_1().h(T.h.input).px(T.sp.md).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
        // The center view focuses itself on mouse down; without this the click never gave the field focus and the
        // letters typed ran as the view's shortcuts (task P8.SS1.SH1.T36, seen in his window).
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(S.input ? Input.new(S.input).flex_1().h(26).text_size(T.text.sm).text_color(t.foreground) : div().flex_1()))
      .child(iconButton(t, "mp-sl-send", "send", (_e, cx) => sendReply(cx), S.sending ? "Sending…" : "Send (Enter)", { size: T.h.btn, color: t.accent })))
    .child(scrollY("mp-sl-lines", v_flex().when(Boolean(S.scroll), (el) => el.track_scroll(S.scroll))
      .when(lines.length === 0, (el) => el.child(emptyLine(t, "mp-sl-empty", S.at ? "Nobody has spoken here yet." : "Loading…")))
      .children(lines.map((e, i) => line(t, e, i)))));
}

export function shipslogView(ws, t, cx) {
  if (!S.loading && now() - S.at > 3000) refresh(cx);
  if (!S.sd && S.at && !S.failed)
    return card(t, "mp-sl").child(emptyLine(t, "mp-sl-none", "No spacedock to read a log from."));
  if (S.failed && !S.log.entries.length)
    return card(t, "mp-sl").child(emptyLine(t, "mp-sl-fail", `The log could not be read: ${S.failed}`));
  if (!S.at) return card(t, "mp-sl").child(skeleton(t, 6));
  return card(t, "mp-sl").flex_1().min_h(0).overflow_hidden()
    .child(h_flex().flex_1().min_h(0).items_start().child(treeColumn(t)).child(conversationColumn(t, cx)));
}

// Demo mode: a small conversation so the screen can be tried (nothing is sent).
const DEMO_LOG = {
  nodes: [
    { id: OWNER, rank: "fleet-admiral", label: "Fleet Admiral", parent: null, count: 2 },
    { id: FIRST_MATE, rank: "first-mate", label: "First Mate", parent: OWNER, count: 3 },
    { id: "P1.SS1.SH1.T1", rank: "commander", label: "Commander", parent: FIRST_MATE, count: 3 },
    { id: "P1.SS1.SH1.T2", rank: "commander", label: "Commander", parent: FIRST_MATE, count: 2 },
  ],
  entries: [
    { id: "d1", ts: new Date(Date.now() - 600000).toISOString(), kind: "report", from: "P1.SS1.SH1.T1", to: FIRST_MATE, text: "Started the migration script.", state: "working" },
    { id: "d2", ts: new Date(Date.now() - 480000).toISOString(), kind: "say", from: "P1.SS1.SH1.T2", to: "P1.SS1.SH1.T1", text: "Which table does the index go on?" },
    { id: "d3", ts: new Date(Date.now() - 420000).toISOString(), kind: "say", from: "P1.SS1.SH1.T1", to: "P1.SS1.SH1.T2", text: "orders.customer_id; run it after my migration." },
    { id: "d4", ts: new Date(Date.now() - 300000).toISOString(), kind: "order", from: FIRST_MATE, to: "P1.SS1.SH1.T1", text: "Keep the table lock under two minutes.", handled: true },
    { id: "d5", ts: new Date(Date.now() - 120000).toISOString(), kind: "say", from: "P1.SS1.SH1.T1", to: OWNER, text: "The index needs a table lock of about 2 minutes. May I run it now?" },
  ],
};
