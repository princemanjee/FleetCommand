// The Assimilations view (task P8.SS1.SH1.T65): opened from its activity-bar icon (icons/assimilations.png, a
// placeholder for the owner's own picture) and from the Borg sector of the agent map. A list of every Assimilation
// on both machines with its stage; clicking one opens its page: one tab per Species (program, Sector, Scan state,
// findings, pause choices), then Grilling (each round's questions, a drop-down and a text box each, Accept all),
// Spec, Tickets (edit, drop) and a Build button. A grilling round is the same held decision the Decisions page
// shows (decisions.js draws it with grillingSection below), so answering it in either place answers both.
// Data: `fleetctl assimilation list|show --json` on each machine (assimilationmodel.js holds the contract and every
// argument list). Sample data (assimilationfixture.js) is shown only in fixture mode, with a banner saying so.
import { T } from "./tokens.js";
import { div, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Popover } from "gpui-base";
import { setShared, shared, readTextFile } from "herdr";
import {
  demo, arr, fleetctlFor, fleetctlNow, listFleets, cachedSpacedock, button, card, empty, iconEl, pill, tabsBar, toast, openPath, showCenter,
  OK, WARN, BAD, INFO, MOD, liveHandle,
 fleetLabel, fleetOrder, liveUsable, liveJoined, liveKnown, liveAssimilationsNow, spacedockRootOf, noRootError, isLocalFleet, liveNews } from "./lib.js";
import { drawRead, drawn } from "./drawpace.js";
import { loadFleetChoices } from "./fleetsel.js";
import { countText, readState, stateText } from "./readstate.js";
import { relTime, skeleton } from "./ide.js";
import * as M from "./assimilationmodel.js";
import { answerBy } from "./decisions.js";
import { selectable, refLinks } from "./selectable.js";
import { FIXTURE_LIST, FIXTURE_SHOW, FIXTURE_TEXT } from "./assimilationfixture.js";

export const ICON = `mods/${MOD}/icons/assimilations.png`;
const LIST_EVERY = 15000;
const SHOW_EVERY = 8000;

const S = (globalThis.__fvAssim ??= { list: null, at: 0, busy: false, err: null, missing: false, unreachable: [], shows: {}, showAt: {}, showErr: {},
  picks: {}, inputs: {}, texts: {}, edit: null, editInput: null, confirm: null, menu: null, sending: {} });
export const assimState = () => S;

// Fixture mode: palette "Assimilations: sample data on" (shared "mp.assimFixture"), or the design previews' demo mode.
export const fixtureOn = () => demo() || Boolean(shared("mp.assimFixture"));
const clone = (x) => JSON.parse(JSON.stringify(x));
const safe = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
const toneColor = (t, tone) => ({ ok: OK, warn: WARN, bad: BAD, info: INFO }[tone] ?? t.dim);

// ------------------------------------------------------------ navigation
export function openAssimilations(key = null, tab = null) {
  setShared("mp.view", key ? { kind: "assimilations", id: key, ...(tab ? { tab } : {}), at: Date.now() } : { kind: "assimilations", at: Date.now() });
  showCenter("mp-view");
}
export const currentKey = () => { const v = shared("mp.view") ?? {}; return v.kind === "assimilations" ? v.id ?? null : null; };

// ------------------------------------------------------------ data
// Every Assimilation on every machine this fleet reaches. A machine whose fleetctl has no `assimilation` command
// yet (it answers "unknown command" or with its usage) is named, never guessed at.
const OWN_EVERY = 60000;
async function readOwn() {
  if (S.ownBusy) return;
  S.ownBusy = true;
  try {
    // Asked only by the page on screen: started at once, never behind the screens' long reads.
    const r = await fleetctlNow("local", ["assimilation", "list"], { json: true }, 60000);
    if (r.ok && Array.isArray(r.json)) { S.own = r.json; S.ownErr = null; }
    else S.ownErr = String(r.err || "fleetctl gave no list").split("\n")[0];
  } catch (e) { S.ownErr = String(e?.message ?? e); } finally { S.ownBusy = false; S.ownAt = Date.now(); }
}
/**
 * This machine's own list, read while a window just opened still waits for its copy of the store: one read after the other
 * kept the first page on "Reading" for more than 3 seconds. Only where a store is joined; elsewhere the page reads as before.
 */
export async function primeOwn(cx) {
  if (fixtureOn() || demo() || S.ownAt || S.ownBusy) return;
  await liveKnown(cx);
  if (!liveJoined() || S.ownAt || S.ownBusy) return;
  await readOwn();
  if (!liveUsable()) return; // the page takes it once the copy is in
  await loadAssimilations({ force: true });
  cx.notify();
}
// Task P32.SS1.SH2.T41: all the page shows of its reads; what is pressed or typed asks for its own draw.
const pageNews = () => liveNews(Boolean(S.at), S.list, S.err ?? null, S.missing, S.unreachable, S.unsent ?? null, Boolean(S.ownRead), S.shows, S.showErr, S.texts);
export const assimDraw = (cx) => drawRead(S, cx, pageNews());
/** The view's own read: this machine's list is asked for again when it is due. */
export const assimRead = () => loadAssimilations({ ask: Date.now() - (S.ownAt ?? 0) > OWN_EVERY });

/** How far the list is read: "none" only when this machine's was read and every other one's is here (readstate.js). */
export function listState() {
  const n = arr(S.list).length, live = !fixtureOn() && liveUsable();
  if (live) return readState({ done: Boolean(S.ownRead) || n > 0, n, err: S.err });
  return readState({ done: S.list !== null && !(S.err && !n), n, err: S.err });
}
export async function loadAssimilations({ force = false, ask = false } = {}) {
  if (fixtureOn()) {
    S.unsent = [];
    if (!S.fixture) { S.fixture = true; S.shows = {}; S.showAt = {}; }
    S.list = M.mergeLists([{ fleet: "local", items: clone(FIXTURE_LIST) }]);
    S.err = null; S.missing = false; S.unreachable = []; S.at = Date.now();
    return S.list;
  }
  if (S.fixture) { S.fixture = false; S.list = null; S.shows = {}; S.showAt = {}; }
  // Task P26.SS4.SH1.T1: the list comes from the live values when the store is joined: no program on any machine.
  // Task P30.SS2.SH2.T1: but no watcher puts them there yet, so an empty list of the store says nothing: "none" was said beside one that
  // was there. This machine's are read with its own fleetctl, by the page only (`ask`); a machine that sent none is named (S.unsent).
  if (liveUsable()) {
    if (ask) await readOwn();
    const sent = liveAssimilationsNow(), has = new Set(sent.map((g) => g.fleet));
    S.list = M.mergeLists(has.has("local") || !S.own ? sent : [{ fleet: "local", items: S.own }, ...sent]);
    S.unsent = arr(await loadFleetChoices().catch(() => [])).filter((c) => !c.all && c.reachable !== false && !isLocalFleet(c.value) && !has.has(c.value)).map((c) => c.value);
    S.ownRead = has.has("local") || Boolean(S.own);
    S.err = S.ownRead ? null : S.ownErr ?? null; S.missing = false; S.unreachable = []; S.at = Date.now();
    return S.list;
  }
  S.unsent = [];
  if (S.busy || (!force && S.at && Date.now() - S.at < LIST_EVERY)) return S.list;
  S.busy = true;
  try {
    const fleets = await listFleets().catch(() => []);
    // Task P10.SS1.SH1.T93: every fleet in the one order every machine uses (listFleets), this machine among them.
    const names = [...new Set(["local", ...arr(fleets).filter((f) => !f.local && f.name !== "local" && f.reachable !== false).map((f) => f.name)])].sort((a, b) => fleetOrder(a, b));
    const parts = await Promise.all(names.map(async (fleet) => ({ fleet, r: await fleetctlFor(fleet, ["assimilation", "list"], { json: true }, 60000) })));
    const ok = parts.filter((p) => p.r.ok);
    S.unreachable = parts.filter((p) => !p.r.ok).map((p) => ({ fleet: p.fleet, err: String(p.r.err ?? "").split("\n")[0] }));
    S.missing = !ok.length && parts.some((p) => /unknown|usage|not a fleetctl command/i.test(String(p.r.err ?? "")));
    S.err = ok.length ? null : String(parts[0]?.r.err || "fleetctl gave no answer").split("\n")[0];
    S.list = ok.length ? M.mergeLists(ok.map((p) => ({ fleet: p.fleet, items: p.r.json }))) : S.list ?? [];
  } catch (e) {
    S.err = String(e?.message ?? e);
  } finally { S.busy = false; S.at = Date.now(); }
  return S.list;
}

// One Assimilation's page data (`assimilation show <id> --json`), its text boxes and its reports' text.
export async function loadAssimilation(key, { force = false } = {}) {
  if (!key) return null;
  await null; // out of the drawing pass before anything is made (InputState.new throws during render)
  if (!force && S.showAt[key] && Date.now() - S.showAt[key] < SHOW_EVERY) return S.shows[key];
  S.showAt[key] = Date.now();
  const { fleet, id } = M.parseKey(key);
  if (fixtureOn()) {
    const f = FIXTURE_SHOW[id];
    if (!S.shows[key] && f) S.shows[key] = { ...clone(f), fleet: "local" };
  } else {
    const r = await fleetctlFor(fleet, ["assimilation", "show", id], { json: true }, 60000);
    if (r.ok && r.json) { S.shows[key] = { ...r.json, fleet }; S.showErr[key] = null; }
    else S.showErr[key] = String(r.err || "fleetctl gave no answer").split("\n")[0];
  }
  const a = S.shows[key];
  if (a) { prepInputs(key, a); await loadTexts(a); }
  return a;
}

// Every Assimilation that waits in grilling, with its page data (the Decisions page lists their open rounds).
export async function loadGrilling() {
  await loadAssimilations();
  const keys = arr(S.list).filter((a) => M.stageKey(a.stage) === "grilling").map(M.assimKey);
  await Promise.all(keys.map((k) => loadAssimilation(k).catch(() => null)));
}

// The text boxes of every open round's questions, made here (outside render: an InputState made while drawing throws).
function prepInputs(key, a) {
  for (const r of M.openRounds(a)) arr(r.questions).forEach((_q, i) => {
    const k = `${key}#${r.n}#${i}`;
    // Made while drawing (a spawn from render runs up to its first await) it throws: the next load makes it.
    S.inputs[k] = liveHandle(S.inputs[k]); // B31: a box from a closed view is made again
    if (!S.inputs[k]) { try { S.inputs[k] = InputState.new({ placeholder: "Or say it in your own words" }); } catch { S.showAt[key] = 0; } }
  });
}

// The project's checkout on this machine, where the findings and the spec are committed.
export function rootOf(a) {
  const fleet = a?.fleet && a.fleet !== "local" ? a.fleet : "local";
  const sd = cachedSpacedock(`${fleet}:${a?.project}`) ?? (fleet === "local" ? cachedSpacedock(a?.project) : null);
  return sd?.path || null;
}
// Task P10.SS1.SH1.T223: the folder a change to this Assimilation's project is made in, looked up through the live listing or
// that machine's `spacedock ls` when the spacedock list holds none; "" when none has it, and then nothing is sent.
export async function rootNow(a) {
  return rootOf(a) || (a?.project ? await spacedockRootOf(a.fleet ?? "local", String(a.project)) : "");
}
const joinPath = (root, rel) => `${String(root).replace(/[\\/]+$/, "")}/${String(rel).replace(/^[\\/]+/, "")}`;
async function loadTexts(a) {
  const paths = [...Object.values(a.findings ?? {}), a.spec].filter(Boolean);
  for (const p of paths) {
    if (S.texts[p] !== undefined && S.texts[p] !== null) continue;
    if (fixtureOn()) { S.texts[p] = FIXTURE_TEXT.replace("notes-mac", String(p).split("/").pop().replace(/^findings-|\.md$/g, "")); continue; }
    const root = a.fleet === "local" || !a.fleet ? rootOf(a) : null;
    S.texts[p] = root ? await readTextFile(joinPath(root, p)).catch(() => null) : null;
  }
}

// ------------------------------------------------------------ actions
// `args` is a list, or (root) => list for a call that names the project's folder (task P10.SS1.SH1.T223).
function run(cx, a, args, ok, after) {
  if (fixtureOn()) { toast("Sample data", "Nothing was sent: these Assimilations are the sample set.", "info"); after?.(); cx.notify(); return; }
  cx.spawn(async (cx) => {
    let list = args;
    if (typeof args === "function") {
      const root = await rootNow(a);
      if (!root) { toast("That did not work", noRootError(a.project, a.fleet ?? "local"), "error"); cx.notify(); return; }
      list = args(root);
    }
    const r = await fleetctlFor(a.fleet, list, {}, 120000);
    if (!r.ok) toast("That did not work", String(r.err || "fleetctl gave no reason.").split("\n")[0], "error");
    else { toast(ok, "", "success"); after?.(); }
    await loadAssimilation(M.assimKey(a), { force: true });
    await loadAssimilations({ force: true });
    cx.notify();
  });
}
function picksOf(key, round) {
  return arr(round.questions).map((_q, i) => {
    const k = `${key}#${round.n}#${i}`;
    let words = "";
    try { words = S.inputs[k]?.value() ?? ""; } catch {}
    return { option: S.picks[k] ?? null, words };
  });
}
function sendRound(cx, key, a, round, picks) {
  if (!M.roundAnswerArgs(round, picks, rootOf(a))) { toast("Answer every question", "Pick an option or type your own words for each one.", "info"); return; }
  if (fixtureOn()) {
    round.questions.forEach((q, i) => { q.answer = M.questionAnswer(q, picks[i]); });
    round.state = "answered";
    toast("Sample data", "Nothing was sent: these Assimilations are the sample set.", "info");
    cx.notify();
    return;
  }
  S.sending[`${key}#${round.n}`] = true;
  cx.spawn(async (cx) => {
    // Task P10.SS1.SH1.T223: the answer names the project's folder; with none found nothing is sent.
    const root = await rootNow(a);
    if (!root) {
      S.sending[`${key}#${round.n}`] = false;
      toast("The answers were not sent", noRootError(a.project, a.fleet ?? "local"), "error");
      cx.notify();
      return;
    }
    const r = await fleetctlFor(a.fleet, M.roundAnswerArgs(round, picks, root, answerBy()), {}, 60000);
    S.sending[`${key}#${round.n}`] = false;
    if (!r.ok) toast("The answers were not sent", String(r.err || "fleetctl gave no reason.").split("\n")[0], "error");
    else toast(`Round ${round.n} answered`, a.title, "success");
    await loadAssimilation(key, { force: true });
    cx.notify();
  });
}

// ------------------------------------------------------------ pieces
const label = (t, text) => div().flex_none().w(120).text_size(T.text.xs).font_medium().text_color(t.muted).child(text);
const line = (t, k, v) => h_flex().gap(T.sp.md).items_start().child(label(t, k))
  .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(v ?? "—"));
const cube = (size, lit = true) => image(ICON).w(size).h(size).opacity(lit ? 1 : 0.4);

// The seven stages as one row of steps: the current one lit, the ones before it done.
export function stageSteps(t, id, stage) {
  const cur = M.stageIndex(stage);
  const tone = toneColor(t, M.stageTone(stage));
  return h_flex().id(id).gap(T.sp.xxs).items_center().flex_wrap().children(M.STAGES.map(([k, l], i) => {
    const on = i === cur, past = cur >= 0 && i < cur;
    return h_flex().id(`${id}-${k}`).h(T.h.chip).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip)
      .bg(on ? `${tone}22` : "#00000000").border_1().border_color(on ? tone : t.border)
      .text_size(T.text.xs).font_medium().text_color(on ? tone : past ? t.foreground : t.dim)
      .when(past, (e) => e.child(iconEl("check", OK, 10)))
      .child(l);
  }));
}

function textBlock(t, id, text) {
  return v_flex().id(id).p(T.sp.md).gap(T.sp.xxs).rounded(T.r.ctrl).bg(t.background).border_1().border_color(t.border)
    .children(String(text).split("\n").slice(0, 60).map((l, i) => div().id(`${id}-${i}`).min_h(T.lh.sm).text_size(T.text.sm)
      .font_weight(/^#/.test(l) ? 600 : 400).text_color(/^#/.test(l) ? t.foreground : t.muted).whitespace_normal().child(l.replace(/^#+\s*/, "") || " ")));
}
function fileRow(t, a, id, path, what) {
  const root = rootOf(a);
  return h_flex().gap(T.sp.md).items_center()
    .child(label(t, what))
    .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_family("JetBrains Mono").text_color(t.foreground).child(path))
    .when(Boolean(root) && !fixtureOn(), (e) => e.child(button(t, id, "Open", () => { openPath(joinPath(root, path)).catch((err) => toast("Could not open it", String(err?.message ?? err), "error")); }, { small: true, iconName: "external" })));
}

// A question's drop-down: its options, the recommended one first and marked.
function optionDropdown(t, id, opts, rec, cur, onPick) {
  const open = S.menu === id;
  return Popover.new(`mp-as-dd-${safe(id)}`).anchor("top_left").open(open)
    .on_open_change((o, cx) => { S.menu = o ? id : null; cx.notify(); })
    .trigger(h_flex().id(`mp-as-ddt-${safe(id)}`).w(380).h(T.h.input).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
      .border_1().border_color(open ? t.accent : t.input).bg(t.background).text_size(T.text.sm)
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(cur || "Pick an answer"))
      .when(Boolean(rec) && cur === rec, (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(OK).child("Recommended")))
      .child(iconEl("chevron-down", t.dim, 11)))
    .content(v_flex().id(`mp-as-ddl-${safe(id)}`).w(380).max_h(260).overflow_y_scroll().py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
      .children(opts.map((o, i) => h_flex().id(`mp-as-dd-${safe(id)}-${i}`).min_h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
        .text_size(T.text.sm).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { S.menu = null; onPick(o); cx.notify(); })
        .child(div().flex_1().min_w(0).whitespace_normal().child(o))
        .when(o === rec, (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(OK).child("Recommended")))
        .child(o === cur ? iconEl("check", t.accent, 12) : div().w(12)))));
}

// One grilling round: each question with its drop-down and its text box, then Accept all and Send answers.
// The same piece is drawn on the Assimilation's Grilling tab and on the Decisions page.
export function roundEl(t, key, a, round, { where = "page" } = {}) {
  const open = M.isRoundOpen(round);
  const id = `mp-as-${where}-${safe(key)}-r${round.n}`;
  const busy = Boolean(S.sending[`${key}#${round.n}`]);
  const head = h_flex().px(T.pad.card).pt(T.pad.card).pb(T.sp.md).gap(T.sp.md).items_center()
    .child(div().text_size(T.text.base).font_semibold().child(`Round ${round.n}`))
    .child(pill(t, open ? "Waiting on you" : "Answered", open ? WARN : OK))
    .when(where === "decisions", (e) => e.child(div().id(`${id}-open`).text_size(T.text.xs).text_color(t.accent).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click(() => openAssimilations(key, "grilling")).child(`${a.title} · ${a.project}`)))
    .child(div().flex_1())
    .when(open, (e) => e
      .child(button(t, `${id}-all`, "Accept all", (_e, cx) => sendRound(cx, key, a, round, M.acceptAll(round)), { small: true, iconName: "check" }))
      .child(button(t, `${id}-send`, busy ? "Sending…" : "Send answers", (_e, cx) => { if (!busy) sendRound(cx, key, a, round, picksOf(key, round)); }, { small: true, primary: true })));
  const q = (qq, i) => {
    const k = `${key}#${round.n}#${i}`;
    const opts = M.questionOptions(qq);
    const cur = S.picks[k] ?? qq.recommended ?? opts[0] ?? "";
    // The question, its options and the answer can be selected and copied (task P4.SS1.SH1.T8).
    const place = { root: rootOf(a), fleet: a.fleet ?? "local" };
    const sel = (part, text, look = {}) => selectable(t, `${id}-q${i}-${part}`, text, { ...place, ...look });
    const bullets = open ? opts.map((o) => `• ${o}${o === qq.recommended ? " (recommended)" : ""}`) : [];
    const links = refLinks(t, `${id}-q${i}`, [qq.q, ...bullets, open ? "" : qq.answer], place);
    return v_flex().id(`${id}-q${i}`).px(T.pad.card).py(T.sp.md).gap(T.sp.sm)
      .child(h_flex().gap(T.sp.md).items_start()
        .child(div().flex_none().w(20).text_size(T.text.sm).font_medium().text_color(t.dim).child(`${i + 1}.`))
        .child(div().flex_1().min_w(0).child(sel("q", String(qq.q ?? ""), { size: T.text.base, weight: 500 }))))
      .child(h_flex().pl(28).gap(T.sp.md).items_center().flex_wrap()
        .when(open, (e) => e
          .child(optionDropdown(t, `${where}-${k}`, opts, qq.recommended, cur, (o) => { S.picks[k] = o; }))
          .child(liveHandle(S.inputs[k])
            // Stop the press before workspace.js mp-view steals the keyboard (task P31.SS1.SH1.T29).
            ? h_flex().w(320).flex_none().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(Input.new(S.inputs[k]).w_full().min_w(0).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground))
            : div().text_size(T.text.xs).text_color(t.dim).child("…")))
        .when(!open, (e) => e.child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.sm).text_color(OK)
          .child(iconEl("check-circle", OK, T.icon.row)).child(div().flex_1().min_w(0).child(sel("answer", String(qq.answer ?? "answered"), { color: OK }))))))
      .when(bullets.length > 0, (e) => e.child(v_flex().pl(28).gap(T.sp.xxs).children(bullets.map((b, n) => sel(`opt${n}`, b, { color: t.muted })))))
      .when(Boolean(links), (e) => e.child(div().pl(28).child(links)));
  };
  const qs = arr(round.questions);
  return card(t, id).child(head).children(qs.flatMap((qq, i) => [div().h(1).bg(t.border), q(qq, i)]));
}

// The Decisions page's part: every open grilling round of every Assimilation, as on the Grilling tab.
export const grillingHolds = () => new Set(M.openRoundsOf(Object.values(S.shows)).map(({ round }) => String(round.hold)));
export function grillingSection(t) {
  const items = M.openRoundsOf(Object.entries(S.shows).map(([key, a]) => ({ ...a, __key: key })));
  if (!items.length) return null;
  return v_flex().id("mp-dec-grill").gap(T.sp.md)
    .child(h_flex().gap(T.sp.md).items_center()
      .child(cube(18))
      .child(div().text_size(T.text.lg).font_semibold().child("Grilling rounds"))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(`${items.length} waiting · the same rounds as on each Assimilation's Grilling tab`)))
    .children(items.map(({ a, round }) => roundEl(t, a.__key, a, round, { where: "decisions" })));
}

// ------------------------------------------------------------ the list
function banner(t) {
  if (fixtureOn()) return h_flex().id("mp-as-fixture").gap(T.sp.md).items_center().px(T.pad.card).py(T.sp.md).rounded(T.r.panel).bg(`${INFO}18`).border_1().border_color(INFO)
    .child(iconEl("alert", INFO, 14))
    .child(div().flex_1().min_w(0).text_size(T.text.sm).whitespace_normal().child("Sample data: these Assimilations are the built-in sample set, shaped as `fleetctl assimilation` gives them. Nothing you do here is sent."))
    .child(button(t, "mp-as-fixture-off", "Show the real ones", (_e, cx) => { setShared("mp.assimFixture", false); S.at = 0; cx.notify(); }, { small: true }));
  if (S.missing) return h_flex().id("mp-as-missing").gap(T.sp.md).items_center().px(T.pad.card).py(T.sp.md).rounded(T.r.panel).bg(`${WARN}14`).border_1().border_color(WARN)
    .child(iconEl("alert", WARN, 14))
    .child(div().flex_1().min_w(0).text_size(T.text.sm).whitespace_normal().child(`This machine's fleetctl has no \`assimilation\` command yet (${S.err}). Upgrade fleetctl, or look at the sample set.`))
    .child(button(t, "mp-as-fixture-on", "Show the sample set", (_e, cx) => { setShared("mp.assimFixture", true); S.at = 0; cx.notify(); }, { small: true }));
  if (S.err) return div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`Could not read the Assimilations: ${S.err}`);
  return null;
}

function listRow(t, a, i) {
  const key = M.assimKey(a);
  const tone = toneColor(t, M.stageTone(a.stage));
  return h_flex().id(`mp-as-row-${i}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click(() => openAssimilations(key))
    .child(cube(28, !["done", "stopped"].includes(M.stageKey(a.stage))))
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().min_w(0).truncate().text_size(T.text.base).font_semibold().child(a.title ?? a.id))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child([a.project, fleetLabel(a.fleet), M.listSummary(a)].filter(Boolean).join(" · "))))
      .child(h_flex().gap(T.sp.sm).flex_wrap().children(arr(a.species).map((s, j) => h_flex().id(`mp-as-row-${i}-s${j}`).h(T.h.chip).px(T.sp.sm).gap(T.sp.xs).items_center()
        .rounded(T.r.chip).border_1().border_color(t.border).text_size(T.text.xs).text_color(t.muted)
        .tooltip(`${s.path}\non ${s.sector}${s.scan?.task ? `\nScan ${s.scan.task}` : ""}`)
        .on_click((_e, cx) => { openAssimilations(key, `species:${s.name}`); cx.stop_propagation(); })
        .child(div().size(T.dot).rounded_full().bg(toneColor(t, M.scanTone(s.scan?.state))))
        .child(`${s.name} · ${s.sector}`)))))
    .child(h_flex().flex_none().gap(T.sp.sm).items_center().text_size(T.text.sm).font_medium().text_color(tone)
      .child(div().size(T.dot).rounded_full().bg(tone)).child(M.stageLabel(a.stage)))
    .child(div().flex_none().w(70).child(a.updated ? relTime(t, `mp-as-row-${i}-t`, a.updated) : div()));
}

function listView(t) {
  const list = arr(S.list), st = listState();
  // The other machines' that did not come: named, and "every machine" is not said (task P30.SS2.SH2.T1).
  const unsent = arr(S.unsent).map((f) => fleetLabel(f)).join(", ");
  const byStage = (k) => list.filter((a) => M.stageKey(a.stage) === k).length;
  return v_flex().gap(T.sp.xl)
    .when(Boolean(banner(t)), (e) => e.child(banner(t)))
    .when(S.unreachable.length > 0 && list.length > 0, (e) => e.child(div().text_size(T.text.xs).text_color(WARN).whitespace_normal()
      .child(`Not read: ${S.unreachable.map((u) => `${u.fleet} (${u.err})`).join(" · ")}`)))
    .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
      .child(div().text_size(T.text.sm).text_color(t.muted).child(st.is === "reading" ? stateText(st, { what: "the Assimilations" }) : `${countText(st)} Assimilation${list.length === 1 ? "" : "s"} on ${unsent ? "the machines read" : "every machine"}`))
      .children(M.STAGES.filter(([k]) => byStage(k)).map(([k, l]) => pill(t, `${l} ${byStage(k)}`, toneColor(t, M.stageTone(k)))))
      .child(div().flex_1())
      .child(button(t, "mp-as-new", "New Assimilation", () => modOf("form", () => import("./form.js")).then((m) => m.openForm("assimilation", {})), { primary: true, small: true, iconName: "plus" })))
    .when(Boolean(unsent), (e) => e.child(div().text_size(T.text.xs).text_color(WARN).whitespace_normal().child(`Not known for ${unsent}: machines do not send their Assimilations to each other yet. Open this page there to see them.`)))
    .child(st.is === "reading"
      ? skeleton(t, 4)
      : st.is === "failed" ? div() // the banner above says why
      : list.length
        ? card(t, "mp-as-list").children(list.flatMap((a, i) => (i ? [div().h(1).bg(t.border), listRow(t, a, i)] : [listRow(t, a, i)])))
        : empty(t, unsent ? "No Assimilation on the machines read." : "No Assimilation yet. New Assimilation starts one: the programs to study, what to understand and, if you want it built, the outcome."));
}

// ------------------------------------------------------------ the page
function speciesTab(t, key, a, name) {
  const s = M.speciesDetail(a, name);
  if (!s) return empty(t, "This Species is no longer in the Assimilation.");
  const tone = toneColor(t, M.scanTone(s.scan?.state));
  const text = s.findings ? S.texts[s.findings] : null;
  return v_flex().gap(T.sp.xl)
    .when(Boolean(s.paused), (e) => e.child(card(t, `mp-as-pause-${safe(name)}`).border_color(BAD).p(T.pad.card).gap(T.sp.md)
      .child(h_flex().gap(T.sp.sm).items_center().child(iconEl("pause", BAD, 14)).child(div().text_size(T.text.base).font_semibold().child("This Scan is paused; the rest of the Assimilation goes on")))
      .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(String(s.paused.reason ?? "It failed or was declined.")))
      .child(h_flex().gap(T.sp.sm).flex_wrap().children(s.choices.map(([k, l], i) => button(t, `mp-as-pc-${safe(name)}-${k}`, l,
        (_e, cx) => run(cx, a, M.scanChoiceArgs(a, name, k), l, () => { if (fixtureOn()) { a.paused = arr(a.paused).filter((p) => p.species !== name); const sp = arr(a.species).find((x) => x.name === name); if (sp) sp.scan = { ...sp.scan, state: k === "retry" ? "running" : k === "drop" ? "dropped" : "continued" }; } }),
        { small: true, primary: i === 0 }))))))
    .child(card(t, `mp-as-sp-${safe(name)}`).p(T.pad.card).gap(T.sp.md)
      .child(line(t, "Program", s.path))
      .child(line(t, "Sector", s.sector))
      .child(h_flex().gap(T.sp.md).items_center().child(label(t, "Scan"))
        .child(pill(t, M.scanLabel(s.scan?.state), tone))
        .when(Boolean(s.scan?.task), (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(`task ${s.scan.task}`))))
      .child(s.findings ? fileRow(t, a, `mp-as-fo-${safe(name)}`, s.findings, "Findings") : line(t, "Findings", "No report yet: the Scan writes it when it finishes.")))
    .when(Boolean(text), (e) => e.child(textBlock(t, `mp-as-ft-${safe(name)}`, text)));
}

function grillingTab(t, key, a) {
  const rounds = arr(a.grilling?.rounds);
  if (!rounds.length) return empty(t, M.stageIndex(a.stage) <= 0 ? "Grilling starts once every Scan's findings are in." : "No grilling round: this Assimilation has no Desired outcome, so it stops after the findings.");
  return v_flex().gap(T.sp.lg)
    .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal()
      .child("Each round is one held decision, also on the Decisions page; answering it here answers it there. After the last round the same worker writes the spec, then the tickets."))
    .children([...rounds].sort((x, y) => Number(y.n) - Number(x.n)).map((r) => roundEl(t, key, a, r)));
}

function specTab(t, a) {
  if (!a.spec) return empty(t, "No spec yet: it is written after the last grilling round.");
  const text = S.texts[a.spec];
  return v_flex().gap(T.sp.lg)
    .child(card(t, "mp-as-spec").p(T.pad.card).child(fileRow(t, a, "mp-as-spec-open", a.spec, "Spec")))
    .when(Boolean(text), (e) => e.child(textBlock(t, "mp-as-spec-text", text)));
}

function ticketsTab(t, key, a, cx) {
  const list = arr(a.tickets);
  if (!list.length) return empty(t, "No tickets yet: they are written from the spec, then wait for Build.");
  const row = (tk, i) => {
    const ek = `${key}#${tk.task}`;
    const editing = S.edit === ek;
    const dropping = S.confirm === ek;
    return h_flex().id(`mp-as-tk-${i}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_center()
      .child(div().flex_none().w(120).text_size(T.text.sm).font_medium().text_color(t.dim).child(String(tk.task)))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .child(editing && liveHandle(S.editInput)
          // Stop the press before workspace.js mp-view steals the keyboard (task P31.SS1.SH1.T29).
          ? h_flex().w_full().min_w(0).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(Input.new(S.editInput).w_full().min_w(0).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.accent).bg(t.background).text_size(T.text.sm).text_color(t.foreground))
          : div().text_size(T.text.base).font_medium().whitespace_normal().child(String(tk.title ?? "")))
        .when(Boolean(M.afterText(tk.after)), (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(`after ${M.afterText(tk.after)}`))))
      .child(pill(t, String(tk.state ?? "backlog"), t.muted))
      .child(h_flex().flex_none().gap(T.sp.sm)
        .when(editing, (e) => e
          .child(button(t, `mp-as-tk-${i}-save`, "Save", (_e, cx) => {
            const title = String(S.editInput?.value() ?? "").trim();
            if (!title) return;
            S.edit = null;
            if (fixtureOn()) tk.title = title;
            run(cx, a, (root) => [...M.ticketSetArgs(tk, title), "--root", root], "Ticket saved");
          }, { small: true, primary: true }))
          .child(button(t, `mp-as-tk-${i}-cancel`, "Cancel", (_e, cx) => { S.edit = null; cx.notify(); }, { small: true })))
        .when(!editing, (e) => e
          .child(button(t, `mp-as-tk-${i}-edit`, "Edit", (_e, cx) => {
            try { S.editInput = InputState.new({ value: String(tk.title ?? ""), placeholder: "Ticket title" }); } catch { S.editInput = null; }
            S.edit = ek; S.confirm = null; cx.notify();
          }, { small: true, iconName: "pencil" }))
          .child(button(t, `mp-as-tk-${i}-drop`, dropping ? "Click again to drop" : "Drop", (_e, cx) => {
            if (!dropping) { S.confirm = ek; cx.notify(); return; }
            S.confirm = null;
            run(cx, a, (root) => [...M.ticketDropArgs(tk), "--root", root], "Ticket dropped", () => { if (fixtureOn()) a.tickets = arr(a.tickets).filter((x) => x !== tk); });
          }, { small: true, danger: true }))));
  };
  return v_flex().gap(T.sp.lg)
    .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal()
      .child("Each ticket is a Task of the build Ship, in to-tickets' order (after), with its acceptance steps as try-it steps. Build sends them to the Sector holding the project."))
    .child(card(t, "mp-as-tickets").children(list.flatMap((tk, i) => (i ? [div().h(1).bg(t.border), row(tk, i)] : [row(tk, i)]))))
    .child(h_flex().child(buildButton(t, a)));
}

function buildButton(t, a) {
  const ok = M.canBuild(a);
  return button(t, "mp-as-build", "Build", (_e, cx) => {
    if (!ok) { toast("Not ready to build", `This Assimilation is at ${M.stageLabel(a.stage)}; Build opens once its tickets are in.`, "info"); return; }
    run(cx, a, M.buildArgs(a), "Build started", () => { if (fixtureOn()) a.stage = "building"; });
  }, { primary: ok, small: true, iconName: "play" });
}

function pageView(t, cx, v) {
  const key = v.id;
  const a = S.shows[key];
  const item = arr(S.list).find((x) => M.assimKey(x) === key);
  if (!a) {
    if (S.showErr[key]) return v_flex().gap(T.sp.lg).child(banner(t) ?? div()).child(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`Could not read this Assimilation: ${S.showErr[key]}`));
    return v_flex().gap(T.sp.lg).child(item ? div().text_size(T.text.lg).font_semibold().child(item.title) : div()).child(skeleton(t, 5));
  }
  const tabs = M.pageTabs(a);
  const tab = M.pickTab(a, v.tab);
  const stopping = S.confirm === `${key}#stop`;
  let body;
  if (tab.startsWith("species:")) body = speciesTab(t, key, a, tab.slice(8));
  else if (tab === "grilling") body = grillingTab(t, key, a);
  else if (tab === "spec") body = specTab(t, a);
  else body = ticketsTab(t, key, a, cx);
  const paused = arr(a.paused);
  return v_flex().gap(T.sp.xl)
    .when(Boolean(banner(t)), (e) => e.child(banner(t)))
    .child(card(t, "mp-as-head").p(T.pad.card).gap(T.sp.md)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(cube(36, !["done", "stopped"].includes(M.stageKey(a.stage))))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(T.text.lg).font_semibold().truncate().child(a.title ?? a.id))
          .child(div().text_size(T.text.xs).text_color(t.dim).child([a.project, `fleet ${fleetLabel(a.fleet)}`, a.id].filter(Boolean).join(" · "))))
        .child(buildButton(t, a))
        .when(M.canStop(a), (e) => e.child(button(t, "mp-as-stop", stopping ? "Click again to stop" : "Stop", (_e, cx) => {
          if (!stopping) { S.confirm = `${key}#stop`; cx.notify(); return; }
          S.confirm = null;
          run(cx, a, M.stopArgs(a), "Assimilation stopped", () => { if (fixtureOn()) a.stage = "done"; });
        }, { small: true, danger: stopping }))))
      .child(stageSteps(t, "mp-as-steps", a.stage))
      .child(line(t, "What to understand", a.understand))
      .child(line(t, "Desired outcome", a.outcome ? a.outcome : "None: it stops after the findings.")))
    .when(paused.length > 0, (e) => e.child(h_flex().id("mp-as-paused").gap(T.sp.sm).items_center().flex_wrap().text_size(T.text.sm).text_color(BAD)
      .child(iconEl("pause", BAD, 13))
      .child(`${paused.length} Scan${paused.length === 1 ? "" : "s"} paused:`)
      .children(paused.map((p) => div().id(`mp-as-paused-${safe(p.species)}`).text_color(t.accent).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click(() => openAssimilations(key, `species:${p.species}`)).child(String(p.species))))))
    .child(tabsBar(t, "mp-as-tab", tabs, tab, (k) => openAssimilations(key, k)))
    .child(body);
}

// ------------------------------------------------------------ the view
export function assimilationsView(_ws, t, cx) {
  const v = shared("mp.view") ?? {};
  drawn(S, pageNews());
  if ((!S.at || (fixtureOn() !== Boolean(S.fixture))) && !S.busy) cx.spawn(async (cx) => { await loadAssimilations({ force: true }); assimDraw(cx); });
  if (!fixtureOn() && liveUsable() && !S.ownBusy && Date.now() - (S.ownAt ?? 0) > OWN_EVERY) cx.spawn(async (cx) => { await loadAssimilations({ ask: true }); assimDraw(cx); });
  if (v.id && !S.showAt[v.id]) cx.spawn(async (cx) => { await loadAssimilation(v.id); assimDraw(cx); });
  return v.id ? pageView(t, cx, v) : listView(t);
}

// The header's words: the page's title, and what waits.
export function assimilationsHeader() {
  const v = shared("mp.view") ?? {};
  const a = v.id ? S.shows[v.id] ?? arr(S.list).find((x) => M.assimKey(x) === v.id) : null;
  const list = arr(S.list);
  const waiting = list.filter((x) => ["grilling", "awaiting-build"].includes(M.stageKey(x.stage))).length;
  return { title: a?.title ?? null, sub: a ? M.stageLabel(a.stage) : list.length ? `${list.length} on ${arr(S.unsent).length ? "the machines read" : "every machine"}${waiting ? ` · ${waiting} waiting on you` : ""}` : null };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./assimilationsview.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("assimilationsview", SELF_MOD);
