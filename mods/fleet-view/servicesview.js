// Machines > Services and each machine's Services tab (tasks P27.SS1.SH1.T3 and P27.SS1.SH2.T1). Every value comes from
// fleetctl on this machine; the page reads no file:
//   services list      what each service is, where it runs, whether it answers
//   services choices   which machines can run it, and why the others cannot (each machine is asked)
//   services set       --dry-run: the steps, shown before anything is done; --background: does them, also when the
//                      window is closed meanwhile
//   services progress  each step with its result while they run
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared } from "herdr";
import { hp, button, pill, card, iconEl, toast, demo, showCenter, isLocalFleet, fleetLabel, fleetctlNow, fleetctlUrgent, pause, dropReads, liveState, loadMachines, OK, WARN, BAD } from "./lib.js";
import { ALL, targetFleets, fleetChoicesNow, loadFleetChoices } from "./fleetsel.js";
import { cardHead } from "./ide.js";
import { keepResult, keptName, readKeptResult } from "./keptresult.js";

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);

// ------------------------------------------------------------ model (pure; tested without a window)

/** One machine name everywhere: maps raw sector `macos` to this machine's fleet name when known. */
export function canonicalHost(name, thisHost = null) {
  if (typeof name !== "string" || !name) return null;
  if (thisHost && name.toLowerCase() === "macos") return thisHost;
  return name;
}

// What `services list` says when its list knows no name for this computer.
const systemWord = (name) => /^(macos|windows|linux)$/i.test(name);

/** This computer's machine name: what `services list` calls it, but never the system's own word when the fleet has a
 *  name for this computer: the one `services choices` uses, known from the first draw. Null when neither says. */
export function thisComputer(json, machines) {
  const said = typeof json?.this_host === "string" ? json.this_host : "";
  if (!said || !systemWord(said)) return said || null;
  const mine = arr(machines).find((m) => m.local);
  if (mine?.label && !systemWord(mine.label)) return mine.label;
  // "macos" is where the list puts a service by default; the machine's own name for itself stands in for it.
  return said.toLowerCase() === "macos" ? mine?.name ?? null : said;
}

/** The services `fleetctl services list --json` printed, as the page's rows, in fleetctl's order. */
export function serviceRows(json, thisHost = null) {
  const me = thisHost ?? (typeof json?.this_host === "string" && json.this_host.toLowerCase() !== "macos" ? json.this_host : null);
  const norm = (x) => canonicalHost(x, me);
  return arr(json?.services).filter((s) => s && typeof s.name === "string").map((s) => ({
    name: s.name,
    what: String(s.what ?? ""),
    host: norm(s.host),
    backup: norm(s.backup),
    active: s.active && typeof s.active === "object" ? {
      holder: norm(s.active.holder),
      role: typeof s.active.role === "string" ? s.active.role : null,
      term: Number(s.active.term ?? 0),
      reason: String(s.active.reason ?? ""),
      notice: typeof s.active.notice === "string" && s.active.notice ? s.active.notice : null,
    } : null,
    locked: typeof s.locked === "string" && s.locked ? s.locked : null,
    state: ["up", "down", "planned", "unknown"].includes(s.state) ? s.state : "unknown",
    saw: String(s.saw ?? ""),
    keeper: typeof s.keeper === "string" ? s.keeper : null,
  }));
}

/** Plain line saying who is in charge and why, or "" when the service has no backup. */
export function activeLine(row) {
  const a = row?.active;
  if (!a) return "";
  if (!a.holder) return a.notice ?? a.reason; // nobody that this machine can see
  const who = `${a.holder}${a.role ? ` (${a.role})` : ""} in charge`;
  const parts = [who];
  if (a.reason && !a.reason.startsWith(who)) parts.push(a.reason);
  if (a.notice) parts.push(a.notice);
  return parts.join(" · ");
}

// No list was ever made on that fleet home: that machine keeps none, which is no failed read (task P30.SS1.SH1.T13).
const NO_LIST = /services\.json: copy examples/;
/**
 * Task P30.SS1.SH1.T27: the machines' answers ([{ fleet, ok, json, err }], this machine first) as one list. The list is kept
 * on one machine (the Mac), so the PC's page said there were none. Each row names the fleet whose list holds it (`fleet`); a
 * service two lists name is the first one's. `err`: what could not be read, or that no machine keeps a list.
 */
export function mergeServices(got, thisHost = null) {
  const rows = [], seen = new Set(), failed = [], none = [];
  for (const g of arr(got)) {
    if (!g.ok || !g.json) { (NO_LIST.test(String(g.err ?? "")) ? none : failed).push(g); continue; }
    for (const r of serviceRows(g.json, thisHost)) if (!seen.has(r.name)) { seen.add(r.name); rows.push({ ...r, fleet: g.fleet }); }
  }
  const err = failed.length ? failed.map((g) => `${fleetLabel(g.fleet)}: ${g.err || "fleetctl services list gave no answer."}`).join("; ")
    : !rows.length && none.length ? String(none[0].err) : "";
  return { rows, err };
}

/** What one machine hosts: its own services and the per-machine ones (host `every`). */
export function hostedOn(rows, machine) {
  return rows.filter((r) => r.host === machine || r.host === "every");
}

/**
 * What the owner can choose for one service. `choice`: its row of `services choices`; `draft`: { primary, backup } as
 * picked so far. Every machine is there: one that cannot run it is greyed (`ok` false) with its reason.
 */
export function pickList(choice, draft, here = null) {
  const row = (m, now, picked) => ({ machine: m.machine, here: m.machine === here, ok: m.ok || m.machine === now, why: m.machine === now ? "" : m.why, now: m.machine === now, picked: m.machine === picked });
  const all = arr(choice?.choices);
  return {
    primary: all.map((m) => row(m, choice.primary, draft.primary)),
    backup: [{ machine: null, here: false, ok: true, why: "", now: choice?.backup === null, picked: draft.backup === null }, ...all.map((m) => {
      const r = row(m, choice.backup, draft.backup);
      // The primary stands behind nobody; choosing another primary first makes the old one free to be the backup.
      return m.machine === draft.primary ? { ...r, ok: false, picked: false, why: "it is the primary" } : r;
    })],
  };
}
/** The draft with another primary; the machine that was its backup changes places with the old primary. */
export function withPrimary(draft, machine) {
  return { primary: machine, backup: draft.backup === machine ? (draft.primary ?? null) : draft.backup };
}
export const draftOf = (choice) => ({ primary: choice?.primary ?? null, backup: choice?.backup ?? null });
export const isChanged = (choice, draft) => draft.primary !== (choice?.primary ?? null) || draft.backup !== (choice?.backup ?? null);
/** The words of `services set` for a draft: only what differs from now. */
export function setArgs(choice, draft) {
  return ["services", "set", choice.name,
    ...(draft.primary && draft.primary !== choice.primary ? ["--primary", draft.primary] : []),
    ...(draft.backup !== (choice.backup ?? null) ? ["--backup", draft.backup ?? "none"] : [])];
}
/** The "Can also run on" cell: the machines that can, or that none can now; "" until the machines have answered. */
export function alsoOn(choice, machines = []) {
  if (!choice) return "";
  if (choice.primary === "every") return "every machine";
  const can = arr(choice.choices).filter((m) => m.ok && m.machine !== choice.primary).map((m) => m.machine);
  if (can.length) return can.join(", ");
  if (arr(choice.choices).some((m) => m.machine !== choice.primary)) return "no other now";
  const hasOther = arr(machines).filter((m) => !m?.all && !m?.hosted && !m?.via).length > 1;
  return hasOther ? "no other now" : "there is no other machine";
}
/** What moves with a service, or "": the parts of a group, or two sites that one container serves. */
export function movesWith(choice) {
  const others = arr(choice?.together);
  return others.length ? `Moves together with ${others.join(", ")}` : "";
}
/** The one reason every other machine has (a lock, or how it is made), or "" when they differ or one can. */
export function sameReason(choice) {
  const others = arr(choice?.choices).filter((m) => m.machine !== choice.primary);
  return choice?.primary !== "every" && others.length && others.every((m) => !m.ok && m.why === others[0].why) ? others[0].why : "";
}
/** What the row says of a service no other machine can run: the one reason, or each reason with its machines; [] when one can. */
export function whyNoOther(choice) {
  const same = sameReason(choice);
  if (same) return [same];
  const others = arr(choice?.choices).filter((m) => m.machine !== choice.primary);
  if (choice?.primary === "every" || others.some((m) => m.ok)) return [];
  const by = new Map();
  for (const m of others) by.set(m.why, [...(by.get(m.why) ?? []), m.machine]);
  return [...by].map(([why, on]) => `${on.join(", ")}: ${why}`);
}

export const STATE_LABEL = { up: "up", down: "DOWN", planned: "planned", unknown: "not checked" };
const stateColor = (t, s) => (s === "up" ? OK : s === "down" ? BAD : s === "planned" ? WARN : t.dim);

// ------------------------------------------------------------ data

const SV = (globalThis.__fvServices ??= { at: 0, loading: 0, rows: [], err: "", thisHost: null });
const CH = (globalThis.__fvServiceChoices ??= { at: 0, loading: 0, here: null, by: {}, err: "" });
// The service whose machines are being chosen: { name, draft, plan, asking, run, err }. One at a time.
const ED = (globalThis.__fvServiceEdit ??= { open: null });
const FRESH = 15000;
const CHOICES_FRESH = 60000;

/** Ask every machine what it can run. It takes some seconds, so the list is drawn without it first. */
function choicesRefresh(cx, force = false) {
  if (demo() || (CH.loading && Date.now() - CH.loading < 90000)) return;
  if (!force && CH.at && Date.now() - CH.at < CHOICES_FRESH) return;
  CH.loading = Date.now();
  cx.spawn(async (cx) => {
    const r = await fleetctlNow("local", ["services", "choices"], { json: true }, 90000).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
    if (r.ok && r.json) { CH.here = r.json.here ?? null; CH.by = Object.fromEntries(arr(r.json.services).map((s) => [s.name, s])); CH.err = ""; } else CH.err = r.err || "fleetctl services choices gave no answer.";
    CH.at = Date.now(); CH.loading = 0; cx.notify();
  });
}

export function servicesRefresh(cx, force = false) {
  if (SV.loading && Date.now() - SV.loading < 30000) return;
  // Task P27.SS1.SH2.T2: when another machine took the live store over, what was read before says the wrong one is in charge.
  const term = liveState()?.term ?? 0;
  const moved = SV.term !== undefined && SV.term !== term;
  if (!force && !moved && SV.at && Date.now() - SV.at < FRESH) return;
  if (moved) dropReads(0);
  SV.term = term;
  SV.loading = Date.now();
  cx.spawn(async (cx) => {
    const read = async (fleet) => {
      const r = await hp(["services", "list"], isLocalFleet(fleet) ? { json: true } : { fleet, json: true }, 30000).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
      return { fleet, ok: Boolean(r.ok && r.json), json: r.json ?? null, err: r.err ?? "" };
    };
    // Task P30.SS1.SH1.T19: a new window draws the last list this machine read at once. On a machine that asks another for it the
    // page said "Reading services…" for seconds.
    if (!SV.at && !SV.rows.length) {
      const kept = await readKeptResult(keptName("services", "all"));
      if (arr(kept?.rows).length && !SV.at) { SV.rows = kept.rows; SV.at = 1; cx.notify(); }
    }
    const own = await read("local");
    const knownHost = CH.here && CH.here.toLowerCase() !== "macos" ? CH.here : thisComputer(own.json, await loadMachines().catch(() => [])) ?? SV.thisHost;
    if (knownHost) SV.thisHost = knownHost;
    if (own.ok) { const m = mergeServices([own], SV.thisHost); SV.rows = m.rows; SV.err = ""; SV.at = Date.now(); cx.notify(); } // at once; the others follow
    // A machine reached through another (the Linux containers) keeps no list of its own.
    const choices = await loadFleetChoices().catch(() => fleetChoicesNow());
    const far = targetFleets(ALL, choices).filter((f) => !isLocalFleet(f) && !arr(choices).some((c) => c?.value === f && (c.via || c.hosted)));
    const m = mergeServices([own, ...(await Promise.all(far.map(read)))], SV.thisHost);
    // A machine that did not answer this time keeps what it said last.
    if (m.rows.length || !m.err || !SV.rows.length) SV.rows = m.err ? [...m.rows, ...SV.rows.filter((r) => !m.rows.some((x) => x.name === r.name))] : m.rows;
    SV.err = m.err;
    SV.at = Date.now(); SV.loading = 0; cx.notify();
    if (m.rows.length && !m.err) await keepResult(keptName("services", "all"), { rows: m.rows });
  });
}

/** Follow a set-up until it ends, one look at a time. */
function follow(name, cx) {
  cx.spawn(async (cx) => {
    for (let missed = 0; ;) {
      const r = await fleetctlNow("local", ["services", "progress", name], { json: true }, 20000).catch(() => ({ ok: false }));
      const e = ED.open;
      if (e?.name !== name) return; // closed: the set-up itself goes on
      if (r.ok && r.json) { missed = 0; e.run = r.json; cx.notify(); } else if (++missed > 20) { e.err = "fleetctl does not say how far it is."; cx.notify(); return; }
      if (r.ok && r.json && r.json.state !== "running") {
        if (r.json.state === "done") toast(`${name} is set up`, `It runs on ${r.json.primary}${r.json.backup ? `, its backup is ${r.json.backup}` : ""}.`, "success");
        else toast(`${name} was not set up`, r.json.why || "fleetctl gave no reason.", "error");
        servicesRefresh(cx, true); choicesRefresh(cx, true);
        return;
      }
      await pause(700);
    }
  });
}

function openEdit(name, cx) {
  const e = (ED.open = { name, draft: null, plan: null, asking: false, run: null, err: "" });
  choicesRefresh(cx);
  cx.notify();
  if (demo()) return;
  // One that is being set up now (this window was closed meanwhile) is shown where it is.
  cx.spawn(async (cx) => {
    const r = await fleetctlNow("local", ["services", "progress", name], { json: true }, 20000).catch(() => ({ ok: false }));
    if (ED.open === e && !e.run && r.ok && r.json?.state === "running") { e.run = r.json; cx.notify(); follow(name, cx); }
  });
}

function askSteps(e, choice, cx) {
  e.asking = true; e.err = ""; cx.notify();
  cx.spawn(async (cx) => {
    const r = await fleetctlNow("local", [...setArgs(choice, e.draft), "--dry-run"], { json: true }, 240000).catch((x) => ({ ok: false, err: String(x?.message ?? x) }));
    e.asking = false;
    if (r.ok && r.json) e.plan = r.json; else e.err = r.err || "fleetctl gave no steps.";
    cx.notify();
  });
}

function save(e, choice, cx) {
  if (demo()) { toast("Not changed", "Demo mode: nothing was changed.", "info"); return; }
  e.run = { state: "running", why: "", steps: e.plan.steps.map((text) => ({ text, state: "waiting", result: "" })) };
  cx.notify();
  cx.spawn(async (cx) => {
    const r = await fleetctlUrgent("local", [...setArgs(choice, e.draft), "--background"], { timeout: 45000 }).catch((x) => ({ ok: false, err: String(x?.message ?? x) }));
    if (!r.ok) { e.run = null; e.err = r.err || "fleetctl did not start it."; cx.notify(); return; }
    follow(e.name, cx);
  });
}

// ------------------------------------------------------------ pieces

const COL = { state: 92, host: 170, can: 190, action: 90 };

function lockLine(t, id, why, locked = true) {
  return h_flex().id(`${id}-rule`).gap(T.sp.sm).items_center().min_w(0)
    .when(locked, (e) => e.child(iconEl("lock", WARN, 12)))
    .child(div().min_w(0).whitespace_normal().text_size(T.text.xs).text_color(locked ? WARN : t.dim).child(why));
}

function hostCell(t, id, name, now) {
  return h_flex().id(id).w(COL.host).flex_none().min_w(0).child(div().truncate().text_size(T.text.sm).text_color(now ? t.foreground : t.dim).child(name));
}

/** One machine to choose: greyed with its reason when it cannot run the service. */
function option(t, id, o, onPick) {
  const label = o.machine === null ? "No backup" : `${o.machine}${o.here ? " (this machine)" : ""}`;
  const mark = div().size(12).mt(T.sp.xs).flex_none().rounded_full().border_1().border_color(o.picked ? t.accent : o.ok ? t.muted : t.border).when(o.picked, (e) => e.bg(t.accent));
  return h_flex().id(id).w_full().min_h(T.h.rowDense).px(T.sp.md).py(T.sp.xs).gap(T.sp.md).items_start().rounded(T.r.ctrl)
    .when(o.picked, (e) => e.bg(t.selected))
    .when(o.ok, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onPick(cx)))
    .child(mark)
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(T.text.sm).text_color(o.ok ? t.foreground : t.dim).child(`${label}${o.now ? " · now" : ""}`))
      .when(!o.ok && Boolean(o.why), (e) => e.child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(o.why))));
}

function optionList(t, id, title, options, onPick) {
  return v_flex().flex_1().min_w(0).gap(T.sp.xxs)
    .child(div().px(T.sp.md).pb(T.sp.xs).text_size(T.text.xs).text_color(t.dim).child(title))
    .children(options.map((o) => option(t, `${id}-${o.machine ?? "none"}`, o, (cx) => onPick(o.machine, cx))));
}

const STEP_MARK = { waiting: ["clock", (t) => t.dim], running: ["loop", (t) => t.accent], done: ["check", () => OK], failed: ["alert", () => BAD], undone: ["loop", () => WARN] };
export const STEP_WORD = { waiting: "", running: "now", done: "", failed: "failed", undone: "put back" };
function stepRow(t, id, s, i) {
  const [ico, color] = STEP_MARK[s.state] ?? STEP_MARK.waiting;
  const word = STEP_WORD[s.state] ?? "";
  const result = [word, s.result].filter(Boolean).join(": ");
  return h_flex().id(`${id}-${i}`).w_full().gap(T.sp.md).items_start().py(T.sp.xxs)
    .child(h_flex().w(16).h(18).flex_none().items_center().child(iconEl(ico, color(t), 12)))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(s.state === "waiting" ? t.muted : t.foreground).child(`${i + 1}. ${s.text}${result ? ` · ${result}` : ""}`));
}

function editPanel(t, row, cx) {
  const e = ED.open;
  const id = `mp-sv-e-${row.name}`;
  const choice = CH.by[row.name];
  const box = v_flex().id(id).w_full().mt(T.sp.sm).p(T.pad.card).gap(T.sp.lg).rounded(T.r.panel).bg(t.raised).border_1().border_color(t.border);
  const line = (text, color = t.muted) => div().text_size(T.text.sm).text_color(color).whitespace_normal().child(text);
  const close = (label = "Cancel") => button(t, `${id}-close`, label, (_e, cx2) => { ED.open = null; (cx2 ?? cx).notify(); }, { small: true, ghost: true });
  if (e.run) {
    const going = e.run.state === "running";
    return box
      .child(v_flex().children(arr(e.run.steps).map((s, i) => stepRow(t, `${id}-s`, s, i))))
      .when(e.run.state === "failed", (b) => b.child(line(e.run.why, BAD)))
      .when(Boolean(e.err), (b) => b.child(line(e.err, BAD)))
      .child(h_flex().gap(T.sp.md).items_center().child(line(going ? "It goes on when you close this." : e.run.state === "done" ? "Done." : "Not done."))
        .child(close("Close")));
  }
  if (!choice) return box.child(line(CH.err ? `Could not ask the machines: ${CH.err}` : demo() ? "Demo mode: no machine is asked." : "Asking each machine what it can run…", CH.err ? BAD : t.dim)).child(h_flex().child(close()));
  e.draft ??= draftOf(choice);
  if (e.plan) {
    const p = e.plan;
    return box
      .when(Boolean(p.refused), (b) => b.child(line(p.refused, BAD)))
      .children(arr(p.notes).map((n, i) => h_flex().id(`${id}-n-${i}`).w_full().gap(T.sp.md).items_start().child(h_flex().h(18).flex_none().items_center().child(iconEl("alert", WARN, 12))).child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(WARN).child(n))))
      .when(arr(p.steps).length > 0, (b) => b.child(v_flex().child(line("This is what Save does. Nothing is changed yet."))
        .children(p.steps.map((text, i) => stepRow(t, `${id}-p`, { text, state: "waiting", result: "" }, i)))))
      .child(h_flex().gap(T.sp.md).items_center()
        .when(!p.refused && arr(p.steps).length > 0, (b) => b.child(button(t, `${id}-save`, "Save", (_e, cx2) => save(e, choice, cx2 ?? cx), { small: true, primary: true })))
        .child(button(t, `${id}-back`, "Choose again", (_e, cx2) => { e.plan = null; (cx2 ?? cx).notify(); }, { small: true }))
        .child(close()));
  }
  const pick = pickList(choice, e.draft, CH.here);
  const set = (draft, cx2) => { e.draft = draft; e.err = ""; cx2.notify(); };
  return box
    .child(h_flex().w_full().gap(T.sp.xl).items_start()
      .child(optionList(t, `${id}-1`, "Primary: it runs here", pick.primary, (m, cx2) => set(withPrimary(e.draft, m), cx2)))
      .child(optionList(t, `${id}-2`, "Backup: stands ready", pick.backup, (m, cx2) => set({ ...e.draft, backup: m }, cx2))))
    .when(Boolean(e.err), (b) => b.child(line(e.err, BAD)))
    .child(h_flex().gap(T.sp.md).items_center()
      .when(isChanged(choice, e.draft) && !e.asking, (b) => b.child(button(t, `${id}-steps`, "Show the steps", (_e, cx2) => askSteps(e, choice, cx2 ?? cx), { small: true, primary: true })))
      .when(e.asking, (b) => b.child(line("Asking the machines…", t.dim)))
      .child(close()));
}

function tableRow(t, row, cx) {
  const choice = CH.by[row.name];
  const said = whyNoOther(choice);
  const why = said.length || !row.locked ? said : [row.locked];
  const others = movesWith(choice);
  const charge = activeLine(row);
  const open = ED.open?.name === row.name;
  return v_flex().id(`mp-sv-r-${row.name}`).w_full().py(T.sp.sm).px(T.sp.md).rounded(T.r.ctrl).when(!open, (e) => e.hover((s) => s.bg(t.hover)))
    .child(h_flex().w_full().gap(T.sp.lg).items_center().min_h(T.h.row)
      .child(h_flex().w(COL.state).flex_none().child(pill(t, STATE_LABEL[row.state], stateColor(t, row.state))))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(T.text.sm).font_medium().child(row.name))
        .child(div().truncate().text_size(T.text.xs).text_color(t.dim).child(row.saw ? `${row.what} · ${row.saw}` : row.what))
        .when(Boolean(charge), (e) => e.child(div().truncate().text_size(T.text.xs).text_color(row.active?.notice ? WARN : row.active?.role === "backup" ? WARN : t.muted).child(charge)))
        .when(Boolean(others), (e) => e.child(div().truncate().text_size(T.text.xs).text_color(t.dim).child(others)))
        .children(why.map((w, i) => lockLine(t, `mp-sv-r-${row.name}-${i}`, w, Boolean(row.locked)))))
      .child(hostCell(t, `mp-sv-h-${row.name}`, row.host === "every" ? "every machine" : row.host ?? "not set up", Boolean(row.host)))
      .child(hostCell(t, `mp-sv-b-${row.name}`, row.host === "every" ? "—" : row.backup ?? "none", Boolean(row.backup)))
      .child(div().w(COL.can).flex_none().truncate().text_size(T.text.xs).text_color(t.muted).child(alsoOn(choice, fleetChoicesNow()) || (CH.err ? "not known" : "asking…")))
      .child(h_flex().w(COL.action).flex_none().when(row.host !== "every" && !open, (e) => e.child(button(t, `mp-sv-a-${row.name}`, "Change", (_e, cx2) => openEdit(row.name, cx2 ?? cx), { small: true })))))
    .when(open, (e) => e.child(editPanel(t, row, cx)));
}

function headRow(t) {
  const h = (label, w) => (w ? div().w(w).flex_none() : div().flex_1().min_w(0)).text_size(T.text.xs).text_color(t.dim).child(label);
  return h_flex().h(T.h.rowDense).px(T.sp.md).gap(T.sp.lg).items_center().border_b_1().border_color(t.border)
    .child(h("State", COL.state)).child(h("Service")).child(h("Primary", COL.host)).child(h("Backup", COL.host)).child(h("Can also run on", COL.can)).child(h("", COL.action));
}

function summary(rows) {
  const n = (s) => rows.filter((r) => r.state === s).length;
  return `${rows.length} services · ${n("up")} up${n("down") ? ` · ${n("down")} down` : ""}${n("planned") ? ` · ${n("planned")} planned` : ""}${n("unknown") ? ` · ${n("unknown")} not checked` : ""}`;
}

/** Where the list is kept, when that is not this machine: " · listed on <machine>". */
function keptOn(rows) {
  const far = [...new Set(rows.map((r) => r.fleet).filter((f) => f && !isLocalFleet(f)))];
  return far.length ? ` · listed on ${far.map((f) => fleetLabel(f)).join(", ")}` : "";
}

function loadingOrError(t, id, rows) {
  // No list was ever made on this fleet home: a true empty state, not a failed read (task P30.SS1.SH1.T13).
  if (NO_LIST.test(SV.err) && !rows.length) return div().id(id).px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.muted).whitespace_normal()
    .child("No services are listed yet. They are listed in services.json in the fleet home; examples/services.json in the FleetCommand repo shows how.");
  if (SV.err && !rows.length) return div().id(id).px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Could not read the services: ${SV.err}`);
  if (!SV.at) return div().id(id).px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.dim).child("Reading services…");
  return null;
}

// ------------------------------------------------------------ Machines > Services

export function servicesOverview(ws, t, cx) {
  servicesRefresh(cx);
  choicesRefresh(cx);
  const rows = SV.rows;
  // The subtitle has a width of its own and goes to a line below where there is none: squeezed to nothing beside the
  // title and the button it stood one letter a line over the table (the ROG at 900 wide, task P30.SS2.SH3.T5).
  const header = h_flex().w_full().flex_wrap().gap(T.sp.lg).items_baseline()
    .child(div().flex_none().text_size(T.text.xl).font_semibold().child("Services"))
    .child(div().flex_1().min_w(200).whitespace_normal().text_size(T.text.sm).text_color(t.muted).child(rows.length ? `${summary(rows)}${keptOn(rows)}` : ""))
    .child(button(t, "mp-sv-refresh", "Refresh", (_e, cx2) => { servicesRefresh(cx2 ?? cx, true); choicesRefresh(cx2 ?? cx, true); }, { small: true, iconName: "loop" }));
  const note = loadingOrError(t, "mp-sv-note", rows);
  const table = v_flex().w_full().px(T.sp.xs).pb(T.sp.xs).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border)
    .child(headRow(t))
    .when(Boolean(note), (e) => e.child(note))
    .children(rows.map((r) => tableRow(t, r, cx)));
  return v_flex().w_full().gap(T.sp.xl).child(header).child(table);
}

// ------------------------------------------------------------ a machine's Services tab

export function machineServices(ws, t, m, cx) {
  servicesRefresh(cx);
  const mine = hostedOn(SV.rows, m.name);
  const note = loadingOrError(t, "mp-sv-m-note", SV.rows);
  // The lock's reason has its own line, the full width: beside the row it pushed the Keeper's words off.
  const row = (r) => v_flex().id(`mp-sv-m-${r.name}`).w_full().px(T.sp.md).rounded(T.r.ctrl).hover((s) => s.bg(t.hover))
    .child(rowMain(r))
    .when(Boolean(r.locked), (e) => e.child(h_flex().w_full().pb(T.sp.sm).child(lockLine(t, `mp-sv-m-${r.name}`, r.locked))));
  const rowMain = (r) => h_flex().w_full().min_h(T.h.row).gap(T.sp.lg).items_center()
    .child(h_flex().w(COL.state).flex_none().child(pill(t, STATE_LABEL[r.state], stateColor(t, r.state))))
    .child(v_flex().w(230).flex_none().min_w(0).child(div().truncate().text_size(T.text.sm).font_medium().child(r.name))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(r.what)))
    .child(v_flex().flex_1().min_w(0).child(div().text_size(T.text.xs).text_color(t.dim).child("Keeper"))
      .child(div().text_size(T.text.xs).text_color(t.muted).child(r.keeper ?? "none")));
  // A list not read yet, or kept from before, says no nought and no "no service" (the rule of mailbox.js).
  const read = SV.at > 1 && (!SV.err || NO_LIST.test(SV.err));
  return v_flex().gap(16)
    .child(card(t, "mp-sv-m-card").child(cardHead(t, `Hosted on ${m.name} (${mine.length || read ? mine.length : "–"})`,null, SV.at ? `from fleetctl services list${keptOn(SV.rows)}` : ""))
      .child(v_flex().px(T.sp.sm).pb(T.sp.md)
        .when(Boolean(note), (e) => e.child(note))
        .when(!note && !mine.length, (e) => e.child(div().px(T.sp.md).py(T.sp.md).text_size(T.text.sm).text_color(t.dim).child(read ? `${m.name} hosts no service.` : `Whether ${m.name} hosts a service is not known${SV.err ? `: ${SV.err}` : " until the list is read"}.`)))
        .children(mine.map(row))
        .child(h_flex().px(T.sp.md).pt(T.sp.md).child(button(t, "mp-sv-m-all", "All services", () => openServices(), { small: true, ghost: true, iconName: "layout" })))));
}

export function openServices() {
  setShared("mp.view", { kind: "services" });
  showCenter("mp-view");
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./servicesview.js";
import { registerMod } from "./modreg.js";
registerMod("servicesview", SELF_MOD);
