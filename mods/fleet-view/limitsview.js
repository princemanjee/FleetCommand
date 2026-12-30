// Agent limits (task P27.SS2.SH1.T4; mock-up 3, owner decisions D1 and D3), in the two places of D1:
//  - each machine's Settings tab, "Agents on this machine" (machineLimitsCard): spawn order, cloud and local at least and
//    at most, free-memory floor, local allowed, degraded with why, and what runs there now;
//  - Agents > Limits (limitsView): the fleet caps per class and per model with how many run now, the active overrides with
//    their end time and an Add form, and the main computer.
// Read from `fleetctl director show --json` (the numbers) and `director plan --json` (a dry run: what runs now). Written only
// through `director set` and `director override`, which refuse a value the charter check refuses; the page then shows that
// reason and changes nothing (spec E1: FleetView never writes the charter itself).
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { shared, setShared } from "herdr";
import { demo, hp, button, card, cardHeader, empty, iconEl, meter, showCenter, OK, WARN, BAD, INFO, liveHandle, liveUsable, liveProjectsReady, liveProjectsNow, runningByClass, liveDirector, isLocalFleet, fleetLabel, liveListed, liveListReady, crewNow, hereKeysNow } from "./lib.js";
import { machKey } from "./crew.js";
import { segmented, switchEl } from "./form.js";
import { skeleton } from "./ide.js";
import * as M from "./limitsmodel.js";

const S = (globalThis.__fvLimits ??= {
  show: null, run: null, err: "", planErr: "", busy: false, at: 0,
  inputs: {}, seed: {}, machine: {}, // machine: per machine name, its draft
  refusal: {}, result: {}, saving: "", // keyed by where the change was made ("cap:claude-code", "machine:rog", "override", ...)
  ov: { target: "", machine: "", limit: "", none: false, dur: 5 * 60000, }, ask: 0, dev: "",
});

const RELOAD_MS = 5000; // read again this often while a page is open; a change from a page reads at once
export const CLASS_NAMES = { "claude-code": "Claude Code", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", antigravity: "Antigravity", perplexity: "Perplexity", pi: "Pi" };
const className = (c) => CLASS_NAMES[c] ?? c;

const SAMPLE_SHOW = {
  file: "/demo/.fleet/ops.toml", start: true, classes: ["claude-code"], primary: "pc",
  caps: { "claude-code": 15, antigravity: 5 },
  model_caps: { "claude-code.fable": 3, "claude-code.opus": 5, "claude-code.sonnet": 7, "claude-code.haiku": 9, "antigravity.carbon": 1 },
  machines: [{ name: "mac", min_cloud: 5, min_local: 3, min_free_gb: 16, local_allowed: true }, { name: "rog", min_cloud: 0, min_local: 0, max_cloud: 3, max_local: 1, local_allowed: false }, { name: "pc", min_cloud: 0, min_local: 0, max_cloud: 5, max_local: 1, local_allowed: true }],
  overrides: [],
};
const SAMPLE_PLAN = { machines: [{ def: { name: "mac" }, running: { cloud: 4, local: 1 }, freeGb: 22 }, { def: { name: "rog" }, running: { cloud: 1, local: 0 } }, { def: { name: "pc" }, running: { cloud: 2, local: 0 } }], classCaps: [{ class: "claude-code", cap: 15, running: 7 }, { class: "antigravity", cap: 5, running: 0 }], modelCaps: [{ key: "claude-code.opus", cap: 5, running: 2 }] };

// The text boxes, made outside the drawing pass (an InputState made while drawing throws).
async function makeInputs(keys) {
  await null;
  for (const [k, placeholder] of keys) {
    S.inputs[k] = liveHandle(S.inputs[k]);
    if (S.inputs[k]) continue;
    try {
      const inp = InputState.new({ value: TYPED[k] ?? "", placeholder });
      inp.on("change", () => { TYPED[k] = String(inp.value() ?? ""); });
      S.inputs[k] = inp;
    } catch { S.ask = 0; }
  }
}
// What stands in each box, kept beside it: a box made again after a look was switched shows it again (task P30.SS2.SH2.T1).
const TYPED = (S.typed ??= {});
/** The boxes a draw needs. One that Herdr released (liveHandle) is left out of this draw, which it broke off, and made again. */
function askInputs(keys, cx) {
  for (const [k] of keys) S.inputs[k] = liveHandle(S.inputs[k]);
  if (keys.some(([k]) => !S.inputs[k])) cx.spawn(async (cx) => { await makeInputs(keys); cx.notify(); });
}
const val = (k) => { try { return String(S.inputs[k]?.value() ?? ""); } catch { return ""; } };
const setVal = (k, v) => { TYPED[k] = String(v ?? ""); try { S.inputs[k]?.set_value(TYPED[k]); } catch {} };
// A box shows the charter's value `v` and follows it when it changes (a change from here, or fleetctl), until the person
// types: what is typed stays, whatever is read meanwhile (task P31.SS1.SH1.T25).
const seedBox = (k, v) => {
  const s = String(v ?? ""), was = S.seed[k];
  if (was === s || !S.inputs[k]) return;
  S.seed[k] = s;
  if (was === undefined || val(k) === was) setVal(k, s);
};
// "Saved: claude-code is 60" stands while the charter says 60: once it was read so and then says another number, the line goes.
S.saved ??= {};
const checkSaved = (w, cap) => {
  const x = S.saved[w];
  if (x && cap === x.n) x.seen = true;
  else if (x?.seen) { delete S.saved[w]; S.result[w] = null; }
};

// What runs now, by class: the local copy's agents, the count the status bar shows; the Director's dry run, which takes many
// seconds, gives the counts per model and per machine.
const runNow = () => {
  if (demo() || !liveUsable() || !liveProjectsReady()) return S.run;
  return { ...(S.run ?? {}), byClass: runningByClass(liveProjectsNow()) };
};
/**
 * Task P30.SS2.SH4.T18: how many agents that do Tasks run on the card's machine now, by slot, from the window's own list of
 * agents. The Director's dry run said 0 where agents ran (its charter's name for this machine matched none of them). `m`: the
 * charter's machine, `name`: the page's. Null when the window cannot say, and then the dry run's numbers stand.
 */
function runningOn(m, name) {
  if (demo()) return null;
  const crew = crewNow();
  // Every name this machine goes by, as the crew itself takes them: without the live store's name a window that had not
  // read its own machine said "0 running now" (task P30.SS2.SH1.T14).
  const here = hereKeysNow();
  const keys = new Set([name, m.name, m.core].filter(Boolean).map((n) => machKey(n, here)));
  if (crew.away.some((a) => keys.has(machKey(a.machine, here)))) return null;
  // Nothing found before the spacedocks are read is not "none runs".
  if (!crew.running.length && !(liveUsable() && liveProjectsReady())) return null;
  const out = { cloud: 0, local: 0 };
  for (const r of crew.running) {
    const labels = r.terminal?.labels ?? {};
    if (!keys.has(machKey(r.machine, here)) || !TASK_ROLES.has(String(labels["fleet.role"] ?? r.a?.role).toLowerCase())) continue;
    const local = labels["fleet.route"] === "local" || (S.fallback && String(labels["fleet.class"] ?? r.a?.class) === S.fallback);
    out[local ? "local" : "cloud"]++;
  }
  return out;
}
// The roles the machine limits count (src/director.ts countRunning): the First Mate takes no slot.
const TASK_ROLES = new Set(["commander", "captain", "fighter"]);
export async function loadLimits({ force = false } = {}) {
  if (S.busy) return;
  if (!force && S.at && Date.now() - S.at < RELOAD_MS) return;
  S.busy = true;
  try {
    if (liveListed()) await liveListReady();
    // The charter with the limits is on another machine: its numbers are in the local copy, and no program here can read
    // them ("no registered spacedock has a [director] table", all the Mac's page said; task P30.SS1.SH1.T13).
    const held = demo() || !liveUsable() || !liveProjectsReady() ? null : liveDirector();
    S.home = held && !isLocalFleet(held.fleet) ? held.fleet : "";
    if (S.home) { S.fallback = held.doc?.fallback?.class ?? ""; S.show = M.showOf(held.doc);S.err = ""; S.planErr = ""; S.at = Date.now(); return; }
    if (demo()) { S.show = M.showOf(SAMPLE_SHOW); S.run = M.runningOf(SAMPLE_PLAN); S.err = ""; S.planErr = ""; S.at = Date.now(); return; }
    const r = await hp(["director", "show"], { json: true }, 30000);
    if (r.ok && r.json) { S.fallback = r.json.fallback?.class ?? ""; S.show = M.showOf(r.json);S.err = ""; } else { S.err = String(r.err || "fleetctl gave no answer").split(/\r?\n/)[0]; }
    // What runs now comes from a dry run of the Director's own count, so it is the count the Director limits by.
    const p = await hp(["director", "plan"], { json: true }, 60000);
    if (p.ok && p.json) { S.run = M.runningOf(p.json); S.planErr = ""; } else S.planErr = String(p.err || "fleetctl gave no answer").split(/\r?\n/)[0];
    S.at = Date.now();
  } finally { S.busy = false; }
}
const reloadNow = async () => { S.at = 0; await loadLimits({ force: true }); };
const want = (cx) => { if (!S.busy && (!S.at || Date.now() - S.at > RELOAD_MS)) cx.spawn(async (cx) => { await loadLimits(); cx.notify(); }); };

export function openLimits() {
  setShared("mp.view", { kind: "limits", at: Date.now() });
  showCenter("mp-view");
}

// A change goes on after its press is over, and the press's own `cx` is dead by then: what came after the first wait never ran, so
// "Saved" was not drawn at once and an added override left its reason in the box (task P31.SS1.SH1.T25).
const later = (cx, work) => { cx.spawn(async (cx) => { await work(cx); }); };

// One change through fleetctl. `where` names the box that shows its refusal or its result.
async function change(where, call, okLine, cx) {
  if (S.saving) return false;
  if (S.home) { S.refusal[where] = [`The limits are kept on ${fleetLabel(S.home)}: change them in FleetView there.`]; S.result[where] = null; cx?.notify(); return false; }
  S.saving = where; S.refusal[where] = null; S.result[where] = null; cx?.notify();
  try {
    const r = demo() ? { ok: true, out: "demo", err: "" } : await hp(call.positional, call.options, 60000);
    if (r.ok) { S.result[where] = okLine; await reloadNow(); return true; }
    S.refusal[where] = M.refusalOf(r.err || r.out);
    return false;
  } finally { S.saving = ""; cx?.notify(); }
}

// ------------------------------------------------------------ small parts

const chip = (t, id, text, on, onClick, { color = null, tip = null } = {}) => h_flex().id(id).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
  .border_1().border_color(on ? t.accent : t.border).bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
  .when(Boolean(tip), (e) => e.tooltip(tip))
  .on_click((_e, cx) => { onClick(cx); cx.notify(); })
  .child(div().text_size(T.text.sm).text_color(color ?? (on ? t.foreground : t.muted)).child(text));
// The box takes the keyboard on a press; the middle pane around it (workspace.js, mp-view) takes it on every press that
// reaches it, so the press ends here (task P31.SS1.SH1.T25: a click did nothing, no number could be typed).
const box = (t, k, w) => {
  if (!S.inputs[k]) return div().h(T.h.input).w(w ?? 80);
  const sized = (e) => (w ? e.w(w).flex_none() : e.w_full().min_w(0));
  return sized(h_flex()).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(sized(Input.new(S.inputs[k])).h(T.h.input).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.background).text_size(T.text.sm).text_color(t.foreground));
};
const label = (t, text, w = 150) => div().w(w).flex_none().text_size(T.text.sm).text_color(t.muted).child(text);
const note = (t, text) => div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(text);
const refusalBox = (t, id, lines) => v_flex().id(id).gap(T.sp.xs).p(T.sp.lg).rounded(T.r.ctrl).bg(`${BAD}18`).border_1().border_color(BAD)
  .child(div().text_size(T.text.sm).font_semibold().text_color(BAD).child("Not changed: the charter check refused it."))
  .children(lines.map((l) => div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(l)));
const savedLine = (id, text) => h_flex().id(id).gap(T.sp.md).items_start().child(iconEl("check", OK, 14))
  .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(OK).whitespace_normal().child(text));
const runBar = (t, id, running, cap) => v_flex().gap(T.sp.xs).w_full()
  .child(meter(t, cap ? Math.min(100, (running / cap) * 100) : (running ? 100 : 0), running >= cap && cap ? WARN : null, 4));

// ------------------------------------------------------------ each machine's Settings tab

const mdraft = (name, m) => (S.machine[name] ??= { from: JSON.stringify(m), d: M.draftOfMachine(m) });

// Called from the machine page for the machine `name`; reads the charter once for every machine.
export function machineLimitsCard(t, name, cx) {
  want(cx);
  const inputKeys = ["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"].map((f) => [`m:${name}:${f}`, ""]);
  askInputs(inputKeys, cx);
  const head = (sub) => cardHeader(t, "Agents on this machine", null, sub);
  const wrap = card(t, "mp-vm-limits");
  if (S.err && !S.show) return wrap.child(head(null)).child(div().px(T.pad.card).pb(T.pad.card).text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Could not read the agent limits: ${S.err}`));
  if (!S.show) return wrap.child(head("Reading…")).child(div().px(T.pad.card).pb(T.pad.card).child(skeleton(t, 4)));
  const m = M.machineOfName(S.show, name);
  if (!m) return wrap.child(head(null)).child(div().px(T.pad.card).pb(T.pad.card).child(empty(t, `${name} is not in the charter's spawn order, so the Director starts nothing on it. Add it to [[director.machines]] to set its limits here.`)));

  const dr = mdraft(name, m);
  if (dr.from !== JSON.stringify(m)) { dr.from = JSON.stringify(m); dr.d = M.draftOfMachine(m); } // the charter changed: show it
  const d = dr.d;
  const held = M.draftOfMachine(m);
  for (const f of ["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"]) seedBox(`m:${name}:${f}`, held[f]);
  for (const f of ["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"]) if (S.inputs[`m:${name}:${f}`]) d[f] = val(`m:${name}:${f}`);
  const planned = S.run?.machines?.[m.name] ?? null, now = runningOn(m, name);
  const run = now ? { ...planned, ...now } : planned;
  const where = `machine:${name}`;
  const { changes, bad } = M.machineChanges(d, m);
  const dirty = Object.keys(changes).length > 0;
  const order = M.orderOf(S.show, name), total = S.show.machines.length;
  const names = S.show.machines.map((x) => x.name);
  const move = (by) => (_e, cx) => { const i = names.indexOf(m.name), j = i + by; if (j < 0 || j >= names.length) return; const next = [...names]; [next[i], next[j]] = [next[j], next[i]]; later(cx, (cx) => change(`order:${name}`, M.orderCall(next), `Spawn order is now ${next.join(" → ")}`, cx)); };
  const row = (id, text, ...kids) => h_flex().id(id).gap(T.sp.lg).items_center().flex_wrap().child(label(t, text)).children(kids);
  const running = (n, of) => div().text_size(T.text.sm).text_color(t.muted).child(`${n} running now${of === undefined ? "" : ` of ${of}`}`);
  const sub = `${m.name} · ${order === 1 ? "first" : `${order}${order === 2 ? "nd" : order === 3 ? "rd" : "th"}`} in the spawn order of ${total}`;

  return wrap.child(head(sub))
    .child(v_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.lg)
      .child(row("mp-vm-lim-order", "Spawn order", div().text_size(T.text.sm).text_color(t.foreground).child(names.map((n, i) => `${i + 1}. ${n}`).join("   ")),
        button(t, "mp-vm-lim-earlier", "Earlier", move(-1), { small: true, ghost: true, iconName: "chevron-up" }),
        button(t, "mp-vm-lim-later", "Later", move(+1), { small: true, ghost: true, iconName: "chevron-down" }),
        div().text_size(T.text.xs).text_color(t.dim).child("First listed, first filled")))
      .child(row("mp-vm-lim-cloud", "Cloud agents", div().text_size(T.text.sm).text_color(t.dim).child("at least"), box(t, `m:${name}:minCloud`, 64),
        div().text_size(T.text.sm).text_color(t.dim).child("at most"), box(t, `m:${name}:maxCloud`, 64), run ? running(run.cloud, m.maxCloud) : div()))
      .child(row("mp-vm-lim-local", "Local agents", div().text_size(T.text.sm).text_color(t.dim).child("at least"), box(t, `m:${name}:minLocal`, 64),
        div().text_size(T.text.sm).text_color(t.dim).child("at most"), box(t, `m:${name}:maxLocal`, 64), run ? running(run.local, m.maxLocal) : div()))
      .child(row("mp-vm-lim-free", "Free-memory floor", box(t, `m:${name}:minFreeGb`, 64), div().text_size(T.text.sm).text_color(t.dim).child("GB"),
        note(t, run?.freeGb !== undefined ? `${run.freeGb.toFixed(1)} GB free now. With no maximum, more start only while this much is free.` : "With no maximum, more start only while this much is free.")))
      .child(row("mp-vm-lim-localok", "Local agents allowed", switchEl(t, "mp-vm-lim-localok-sw", d.localAllowed, (cx) => { d.localAllowed = !d.localAllowed; cx.notify(); }),
        div().text_size(T.text.sm).text_color(t.muted).child(d.localAllowed ? "Allowed" : "No local agent runs here")))
      .child(row("mp-vm-lim-degraded", "Degraded", switchEl(t, "mp-vm-lim-deg-sw", d.isDegraded, (cx) => { d.isDegraded = !d.isDegraded; cx.notify(); }),
        d.isDegraded ? v_flex().flex_1().min_w(200).child(box(t, `m:${name}:degraded`)) : div().text_size(T.text.sm).text_color(t.muted).child("Not degraded"),
        d.isDegraded ? note(t, "Why. A degraded machine gets nothing new.") : div()))
      .child(row("mp-vm-lim-now", "Runs there now",
        run ? h_flex().gap(T.sp.lg).items_center().flex_wrap()
          .child(div().text_size(T.text.sm).font_medium().child(`${M.plural(run.cloud, "cloud agent")}`))
          .child(div().text_size(T.text.sm).font_medium().child(`${M.plural(run.local, "local agent")}`))
          .when(Boolean(run.unavailable), (e) => e.child(div().text_size(T.text.sm).text_color(WARN).child(`The Director sees it as unavailable: ${run.unavailable.replace(/^is /, "")}`)))
        : div().text_size(T.text.sm).text_color(t.dim).child(S.planErr ? `Not read: ${S.planErr}` : "Reading…")))
      .when(bad.length > 0, (e) => e.child(v_flex().id("mp-vm-lim-bad").gap(T.sp.xs).children(bad.map((l) => div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(l)))))
      .when(Boolean(S.refusal[where]), (e) => e.child(refusalBox(t, "mp-vm-lim-refusal", S.refusal[where])))
      .when(Boolean(S.refusal[`order:${name}`]), (e) => e.child(refusalBox(t, "mp-vm-lim-order-refusal", S.refusal[`order:${name}`])))
      .when(Boolean(S.result[where]), (e) => e.child(savedLine("mp-vm-lim-saved", S.result[where])))
      .when(Boolean(S.result[`order:${name}`]), (e) => e.child(savedLine("mp-vm-lim-order-saved", S.result[`order:${name}`])))
      .child(h_flex().gap(T.sp.md).items_center()
        .child(button(t, "mp-vm-lim-save", S.saving === where ? "Saving…" : "Save", (_e, cx) => { later(cx, (cx) => saveMachine(name, m, cx)); }, { primary: dirty && bad.length === 0 && !S.saving }))
        .child(button(t, "mp-vm-lim-revert", "Revert", (_e, cx) => { dr.d = M.draftOfMachine(m); for (const f of ["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"]) setVal(`m:${name}:${f}`, dr.d[f]); S.refusal[where] = null; S.result[where] = null; cx.notify(); }, { ghost: true }))
        .child(div().text_size(T.text.xs).text_color(t.dim).child(dirty ? `Changed: ${Object.keys(changes).join(", ")}` : "No changes yet"))));
}

export async function saveMachine(name, m, cx) {
  const dr = S.machine[name];
  if (!dr) return;
  const d = dr.d;
  for (const f of ["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"]) if (S.inputs[`m:${name}:${f}`]) d[f] = val(`m:${name}:${f}`);
  const { changes, bad } = M.machineChanges(d, m);
  const where = `machine:${name}`;
  if (bad.length || !Object.keys(changes).length) return;
  await change(where, M.machineCall(m.name, changes), `Saved: ${Object.keys(changes).join(", ")} on ${m.name}. fleetctl director show now says the same.`, cx);
}

// ------------------------------------------------------------ Agents > Limits

const capKeys = () => {
  if (!S.show) return [];
  return M.capRows(S.show, runNow()).flatMap((r) => [{ key: r.cls, cap: r.cap, running: r.running, cls: r.cls, model: "" }, ...r.models.map((x) => ({ key: x.key, cap: x.cap, running: x.running, cls: r.cls, model: x.model }))]);
};

export function limitsView(ws, t, cx) {
  want(cx);
  const now = Date.now();
  if (S.show) {
    const need = [...capKeys().map((c) => [`cap:${c.key}`, ""]), ["ov:value", "number"], ["ov:why", "Why (kept in the charter)"]];
    askInputs(need, cx);
    for (const c of capKeys()) { seedBox(`cap:${c.key}`, c.cap); checkSaved(`cap:${c.key}`, c.cap); }
  }
  if (S.err && !S.show) return card(t, "mp-lim-err").child(div().px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Could not read the agent limits: ${S.err}`));
  if (!S.show) return card(t, "mp-lim-wait").child(div().px(T.pad.card).py(T.pad.card).child(skeleton(t, 5)));
  const show = S.show;
  const rows = M.capRows(show, runNow());

  // -- fleet caps
  const capRow = (c, indent) => {
    const w = `cap:${c.key}`;
    const known = c.running !== undefined;
    const full = known && c.cap !== undefined && c.running >= c.cap;
    const free = Boolean(c.model) && c.cap === undefined;
    return v_flex().id(`mp-lim-cap-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`).gap(T.sp.sm).py(T.sp.md).border_t_1().border_color(t.border)
      .child(h_flex().gap(T.sp.lg).items_center().pl(indent ? T.sp.xl : 0)
        .child(div().w(180).flex_none().truncate().text_size(T.text.sm).font_medium().child(c.model ? c.model : className(c.cls)))
        .child(div().w(120).flex_none().text_size(T.text.sm).text_color(full ? WARN : t.muted).child(free ? "no limit" : `${known ? `${c.running} running of` : "reading… of"} ${c.cap ?? "no cap"}`))
        .child(free ? div().flex_1() : div().flex_1().min_w(0).child(runBar(t, `${w}-bar`, c.running ?? 0, c.cap)))
        // The model's limit is taken away; its class's cap still holds (task P31.SS1.SH1.T26).
        .when(Boolean(c.model) && !free, (e) => e.child(button(t, `mp-lim-set-none-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`, "No limit", (_e, cx) => { later(cx, (cx) => setCap(c.key, cx, true)); }, { small: true, ghost: true })))
        .child(box(t, w, 64))
        .child(button(t, `mp-lim-set-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`, S.saving === w ? "Saving…" : "Set", (_e, cx) => { later(cx, (cx) => setCap(c.key, cx)); }, { small: true })))
      .when(Boolean(S.refusal[w]), (e) => e.child(refusalBox(t, `mp-lim-ref-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`, S.refusal[w])))
      .when(Boolean(S.result[w]), (e) => e.child(savedLine(`mp-lim-ok-${c.key.replace(/[^A-Za-z0-9_-]/g, "_")}`, S.result[w])));
  };
  const caps = card(t, "mp-lim-caps").child(cardHeader(t, "Fleet caps", null, `Agents at once, all machines together${S.planErr ? ` · counts not read: ${S.planErr}` : ""}`))
    .child(v_flex().px(T.pad.card).pb(T.pad.card)
      .when(rows.length === 0, (e) => e.child(empty(t, S.err ? "Whether the charter sets caps is not known until it is read again." : "The charter sets no caps.")))
      .children(rows.flatMap((r) => [capRow({ key: r.cls, cap: r.cap, running: r.running, cls: r.cls, model: "" }, false), ...r.models.map((x) => capRow({ key: x.key, cap: x.cap, running: x.running, cls: r.cls, model: x.model }, true))])));

  // -- overrides
  const active = M.activeOverrides(show.overrides, now);
  const ov = S.ov;
  const target = ov.machine && ov.limit ? `${ov.machine}.${ov.limit}` : ov.target;
  const valueText = ov.none ? "none" : val("ov:value").trim();
  const list = card(t, "mp-lim-overrides").child(cardHeader(t, "Overrides", null, "A cap or a machine limit changed for a time; it ends by itself and the normal value applies again"))
    .child(v_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.lg)
      .when(active.length === 0, (e) => e.child(div().id("mp-lim-ov-none").text_size(T.text.sm).text_color(t.dim).child(S.err ? "Whether an override is active is not known until it is read again." : "No override is active.")))
      .children(active.map((o) => h_flex().id(`mp-lim-ov-${o.n}`).gap(T.sp.lg).items_center().py(T.sp.sm).border_t_1().border_color(t.border)
        .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
          .child(div().text_size(T.text.sm).font_semibold().child(`${M.targetWord(o.target, CLASS_NAMES)} → ${M.valueWord(o.value)}`))
          .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(`Ends ${M.clockOf(o.until)} (${M.leftWord(o.until, now)}) · ${o.why}`)))
        .child(button(t, `mp-lim-ov-end-${o.n}`, "End now", (_e, cx) => { later(cx, (cx) => change("override", M.endCall(o.n, show.root), `Ended: ${o.target} is back to its normal value`, cx)); }, { small: true, ghost: true })))))
    .child(v_flex().id("mp-lim-add").px(T.pad.card).pb(T.pad.card).gap(T.sp.md).border_t_1().border_color(t.border).pt(T.sp.lg)
      .child(div().text_size(T.text.sm).font_semibold().child("Add an override"))
      .child(h_flex().gap(T.sp.lg).items_start().child(label(t, "What", 70))
        .child(v_flex().flex_1().min_w(0).gap(T.sp.sm)
          .child(h_flex().id("mp-lim-ov-targets").flex_wrap().gap(T.sp.sm).children([...Object.keys(show.caps), ...Object.keys(show.modelCaps)].map((k) => chip(t, `mp-lim-ov-t-${k.replace(/[^A-Za-z0-9_-]/g, "_")}`, k.includes(".") ? k : className(k), !ov.machine && ov.target === k, () => { ov.target = k; ov.machine = ""; ov.limit = ""; }, { tip: k }))))
          .child(h_flex().id("mp-lim-ov-machines").flex_wrap().gap(T.sp.sm).items_center().child(div().text_size(T.text.xs).text_color(t.dim).child("or a machine limit"))
            .children(show.machines.map((m) => chip(t, `mp-lim-ov-m-${m.name}`, m.name, ov.machine === m.name, () => { ov.machine = m.name; ov.target = ""; if (!ov.limit) ov.limit = "max_cloud"; })))
            .children(ov.machine ? M.MACHINE_LIMITS.map((l) => chip(t, `mp-lim-ov-l-${l}`, l.replace("_", " "), ov.limit === l, () => { ov.limit = l; })) : []))))
      .child(h_flex().gap(T.sp.lg).items_center().child(label(t, "Value", 70))
        .child(chip(t, "mp-lim-ov-none-chip", "No limit", ov.none, () => { ov.none = !ov.none; }))
        .child(ov.none ? div().text_size(T.text.sm).text_color(t.dim).child("the cap does not apply") : box(t, "ov:value", 90)))
      .child(h_flex().gap(T.sp.lg).items_center().child(label(t, "For", 70))
        .child(h_flex().id("mp-lim-ov-dur").flex_wrap().gap(T.sp.sm).children(M.DURATIONS.map(([w, ms]) => chip(t, `mp-lim-ov-d-${ms}`, w, ov.dur === ms, () => { ov.dur = ms; })))))
      .child(h_flex().gap(T.sp.lg).items_center().child(label(t, "Why", 70)).child(div().flex_1().min_w(0).child(box(t, "ov:why"))))
      .when(Boolean(S.refusal.override), (e) => e.child(refusalBox(t, "mp-lim-ov-refusal", S.refusal.override)))
      .when(Boolean(S.result.override), (e) => e.child(savedLine("mp-lim-ov-saved", S.result.override)))
      .child(h_flex().gap(T.sp.md).items_center()
        .child(button(t, "mp-lim-ov-add", S.saving === "override" ? "Adding…" : "Add override", (_e, cx) => { later(cx, addOverride); }, { primary: Boolean(target) && Boolean(valueText) && Boolean(val("ov:why").trim()) && !S.saving, iconName: "plus" }))
        .child(div().text_size(T.text.xs).text_color(t.dim).child(target ? `${target} → ${ov.none ? "no limit" : valueText || "?"} for ${M.DURATIONS.find((x) => x[1] === ov.dur)?.[0] ?? ""}` : "Pick what to change"))));

  // -- the main computer
  const names = show.machines.map((m) => m.name);
  const mainCard = card(t, "mp-lim-primary").child(cardHeader(t, "Your main computer", null, "The machine you use yourself gets nothing new; its agents go to the ROG (to the PC when the ROG is the main computer)"))
    .child(v_flex().px(T.pad.card).pb(T.pad.card).gap(T.sp.md)
      .child(h_flex().id("mp-lim-primary-chips").gap(T.sp.sm).flex_wrap().items_center()
        .children(names.map((n) => chip(t, `mp-lim-primary-${n}`, n, show.primary.toLowerCase() === n.toLowerCase(), (cx) => { later(cx, (cx) => change("primary", M.primaryCall(n), `Main computer is now ${n}`, cx)); })))
        .child(div().text_size(T.text.sm).text_color(t.muted).child(show.primary ? `Now: ${show.primary}` : S.err ? "Not known" : "None set")))
      .when(Boolean(S.refusal.primary), (e) => e.child(refusalBox(t, "mp-lim-primary-refusal", S.refusal.primary)))
      .when(Boolean(S.result.primary), (e) => e.child(savedLine("mp-lim-primary-saved", S.result.primary))));

  // Limits that could not be read again stay on screen, said to be the last ones read (the rule of mailbox.js).
  return v_flex().gap(T.sp.xl)
    .when(Boolean(S.err), (e) => e.child(div().id("mp-lim-old").text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`The agent limits could not be read again: ${S.err}. These are the last ones read.`)))
    .child(caps).child(list).child(mainCard)
    .child(div().text_size(T.text.xs).text_color(t.dim).child(`Charter: ${show.file}${S.home ? ` on ${fleetLabel(S.home)}; change the limits there` : ""}${S.dev ? ` · ${S.dev}` : ""}`));
}

// `none`: the model's limit is taken away, whatever stands in its box.
async function setCap(key, cx, none = false) {
  const raw = val(`cap:${key}`).trim();
  const w = `cap:${key}`;
  const n = none ? undefined : M.wholeOf(raw);
  if (n === null) { S.refusal[w] = [`The cap is a whole number, 0 or more, not "${raw}"`]; S.result[w] = null; cx?.notify(); return; }
  if (!S.saving) delete S.saved[w];
  if (!await change(w, M.capCall(key, n ?? "none"), `Saved: ${key} ${none ? "has no limit" : `is ${n}`}. fleetctl director show now says the same.`, cx)) return;
  S.saved[w] = { n, seen: false };
  if (val(w).trim() === raw) setVal(w, n ?? ""); // "030" is 30, so the box follows the charter again
  cx?.notify();
}

async function addOverride(cx) {
  const ov = S.ov;
  const target = ov.machine && ov.limit ? `${ov.machine}.${ov.limit}` : ov.target;
  const raw = ov.none ? "none" : val("ov:value").trim();
  const why = val("ov:why").trim();
  const bad = (m) => { S.refusal.override = [m]; S.result.override = null; cx?.notify(); };
  if (!target) return bad("Pick what to change.");
  const value = raw === "none" ? "none" : M.wholeOf(raw);
  if (value === null || raw === "") return bad(`The value is a whole number, 0 or more, or no limit, not "${raw}".`);
  if (!why) return bad("Say why: an override with no reason is refused.");
  const until = new Date(Date.now() + ov.dur).toISOString();
  const ok = await change("override", M.overrideCall(target, value, until, why, S.show?.root), `Added: ${target} is ${M.valueWord(value)} until ${M.clockOf(until)}`, cx);
  if (ok) setVal("ov:why", "");
}

// Palette driver (`limits:<op>|<arg>`): shows the page, or the machine's Settings tab, without the pointer, so a check can drive the real window.
const until = async (ok, ms = 60000) => { for (let t = 0; !ok() && t < ms; t += 250) await new Promise((r) => setTimeout(r, 250)); return ok(); };
export async function devLimits(op, arg = "") {
  const cx = { notify() {}, spawn: (fn) => fn(cx) };
  S.dev = `${op}${arg ? ` ${arg}` : ""}`;
  if (op === "open" || op === "") { await reloadNow(); return; }
  await until(() => !S.busy && S.at > 0);
  if (op === "cap") { const [k, n] = arg.split("="); await makeInputs([[`cap:${k}`, ""]]); if (n !== "none") setVal(`cap:${k}`, n); await setCap(k, cx, n === "none"); }
  else if (op === "machine") {
    // machine:<name>|<field>=<value>[,<field>=<value>...]
    const [name, rest = ""] = arg.split("|");
    const m = M.machineOfName(S.show, name);
    if (!m) return;
    await makeInputs(["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"].map((f) => [`m:${name}:${f}`, ""]));
    const dr = mdraft(name, m);
    for (const f of ["minCloud", "maxCloud", "minLocal", "maxLocal", "minFreeGb", "degraded"]) { seedBox(`m:${name}:${f}`, dr.d[f]); }
    for (const kv of rest.split(",").filter(Boolean)) { const [k, ...v] = kv.split("="); if (k === "localAllowed") dr.d.localAllowed = v.join("=") === "true"; else if (k === "isDegraded") dr.d.isDegraded = v.join("=") === "true"; else setVal(`m:${name}:${k}`, v.join("=")); }
    await saveMachine(name, m, cx);
  } else if (op === "override") {
    // override:<target>|<value>|<minutes>|<why>
    const [target, value, minutes, ...why] = arg.split("|");
    await makeInputs([["ov:value", ""], ["ov:why", ""]]);
    S.ov.target = target.includes(":") ? "" : target; S.ov.machine = ""; S.ov.limit = "";
    if (target.includes(":")) { const [mm, ll] = target.split(":"); S.ov.machine = mm; S.ov.limit = ll; }
    S.ov.none = value === "none"; if (!S.ov.none) setVal("ov:value", value);
    S.ov.dur = Number(minutes || 5) * 60000; setVal("ov:why", why.join("|") || "proof");
    await addOverride(cx);
  } else if (op === "end") await change("override", M.endCall(Number(arg), S.show?.root), `Ended override ${arg}`, cx);
  S.dev = `${S.dev}: ${S.refusal.override || S.refusal[`cap:${arg.split("=")[0]}`] ? "refused" : "done"}`;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./limitsview.js";
import { registerMod } from "./modreg.js";
registerMod("limitsview", SELF_MOD);
