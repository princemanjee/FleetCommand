// Projects (task P4.SS1.SH1.T16): every registered project on every Sector this machine knows, one card each, with
// its progress (done against all Tasks, as a bar and a number, and the Ship in hand with its own), its state in
// plain words (Waiting on you, Working, Waiting, Idle), what it waits on, what is next and when it last changed.
// What waits on the Fleet Admiral leads the page and stands out on its card.
// View kind: { kind: "projects-page" } (shared "mp.view"); opened from the activity bar or the palette ("Projects").
//
// Data: the screens' one source of fleet data (lib.js: listProjects, loadProject: each spacedock's plan, decisions
// and isolated copies from its snapshot) and `fleetctl [--fleet <sector>] status --json` per Sector (each Task's last
// report and what its Commander left open). No store of its own. Herdr stops a draw after about 50 ms (tasks
// P4.SS1.SH1.T10 and T13), so every summary is worked out in a spawned task after each read (projectsmodel.js);
// the draw only lays out the last answer. Long text wraps; nothing is cut off.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared } from "herdr";
import { T } from "./tokens.js";
import { demo, listProjects, loadProject, fleetctlFor, liveAgent, liveIndex, selectProject, showCenter, card, empty, iconEl, OK, WARN, BAD, INFO, PRIO } from "./lib.js";
import { skeleton } from "./ide.js";
import { selectedBearings, ALL } from "./fleetsel.js";
import { projectRows, pageCounts, statusFor, holdsFor, ago, STATE_WORDS } from "./projectsmodel.js";

/** How old the last answer may be before the page reads again while it is on screen (ms). */
export const REFRESH_MS = 15000;
/** Items listed per group on a card before "and N more" (what waits on the Fleet Admiral is always listed whole). */
export const LIST_MAX = 6;
/** Reads that may list no spacedock at all (a window still starting) before the page says there are none. */
export const EMPTY_TRIES = 5;
const RETRY_MS = 3000;
// A read in flight counts as gone after this long: a mod reload strands it (bug B7's rule).
const BUSY_STALE = 120000;

const P = (globalThis.__fvProjectsPage ??= { at: 0, busy: 0, rows: null, counts: null, errors: [], computes: 0 });
/** How many times the summaries were worked out (tests: never inside a draw). */
export const computeCount = () => P.computes;
export const projectsPage = () => P;

const STATE_COLOR = { admiral: WARN, working: OK, waiting: INFO, idle: "#8a8f98" };

// ------------------------------------------------------------ data
// The Commanders live on a Task in one loaded spacedock: [{ task, name }].
function liveOn(full, ix) {
  const out = [];
  for (const a of Array.isArray(full?.agents) ? full.agents : []) {
    if (a?.task == null) continue;
    let live = null;
    try { live = liveAgent(full, a.name, ix); } catch {}
    if (live) out.push({ task: String(a.task), name: String(a.name) });
  }
  return out;
}

/** Reads every spacedock and every Sector's status once, works the summaries out and keeps them. */
export async function loadProjectsPage() {
  if (P.busy && Date.now() - P.busy < BUSY_STALE) return P;
  P.busy = Date.now();
  try {
    const list = (await listProjects()).filter((p) => p && !p.loose && !p.missing);
    // A window just opened lists no spacedock until its first fleet read is in: that is not "no projects".
    // The page keeps showing it is loading, and reads again shortly, a few times, before it believes it.
    if (!list.length && !demo() && (P.empty = (P.empty ?? 0) + 1) <= EMPTY_TRIES) { P.retry = true; return P; }
    P.empty = 0;
    P.retry = false;
    const fleets = [...new Set(list.map((p) => String(p.fleet ?? "local")))];
    const errors = [];
    const statuses = new Map();
    const bearings = new Map();
    // Every Sector's reports and decisions are read while the plans load, not after them.
    const reading = Promise.all([
      ...(demo() ? [] : fleets.map(async (f) => {
        const r = await fleetctlFor(f, ["status"], { json: true }, 20000).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
        if (r?.ok && Array.isArray(r.json)) statuses.set(f, r.json);
        else errors.push(`${f === "local" ? "This machine" : f}: its Commanders' reports could not be read (${String(r?.err ?? "no answer").split(/\r?\n/)[0]})`);
      })),
      // The decisions, from every Sector's bearings: the same ones the Decisions page counts.
      (async () => { try { for (const b of await selectedBearings(ALL)) if (b.ok) bearings.set(String(b.fleet), b.json); } catch {} })(),
    ]);
    const loaded = Promise.all(list.map((p) => loadProject(p.slug).catch(() => null)));
    const [, fulls] = await Promise.all([reading, loaded]);
    const docks = list.map((p, i) => {
      const full = fulls[i];
      const fleet = String(p.fleet ?? "local");
      const plan = Array.isArray(full?.planItems) && full.planItems.length ? full.planItems : Array.isArray(full?.tasks) ? full.tasks : [];
      const berths = (Array.isArray(full?.tasks) ? full.tasks : []).filter((t) => t?.worktree?.state).map((t) => ({ task: String(t.id), state: t.worktree.state }));
      return {
        name: p.label ?? p.name,
        slug: p.slug,
        machine: fleet === "local" ? null : fleet,
        path: p.path,
        plan,
        holds: holdsFor(bearings.get(fleet), p, full?.holds),
        berths,
        full,
        status: statusFor(statuses.get(fleet), p),
        planAt: full?.planAt ?? null,
        error: full ? null : "Its plan could not be read; the page tries again shortly.",
      };
    });
    // Worked out here, apart from the draw.
    const ix = liveIndex();
    for (const d of docks) { d.live = liveOn(d.full, ix); delete d.full; }
    const rows = projectRows(docks);
    for (const r of rows) r.slug = docks.find((d) => `${d.machine ?? "local"}:${d.path || d.name}` === r.key)?.slug ?? null;
    P.computes++;
    P.rows = rows;
    P.counts = pageCounts(rows);
    P.errors = errors;
  } finally {
    P.busy = 0;
    P.at = P.retry ? Date.now() - REFRESH_MS + RETRY_MS : Date.now();
  }
  return P;
}

/** The header's line: how many projects wait on the Fleet Admiral, work, wait or sit idle. */
export function projectsHeader() {
  const c = P.counts;
  if (!c) return "Every project: its progress, what is next and what it waits on";
  const parts = [];
  if (c.admiral) parts.push(`${c.admiral} waiting on you`);
  if (c.working) parts.push(`${c.working} with a Commander working`);
  if (c.waiting) parts.push(`${c.waiting} waiting`);
  if (c.idle) parts.push(`${c.idle} idle`);
  return c.total ? `${c.total} projects: ${parts.join(" · ")}` : "No projects";
}

export function openProjectsPage() { setShared("mp.view", { kind: "projects-page" }); showCenter("mp-view"); }

function openProject(slug) {
  if (!slug) return;
  selectProject(slug, "overview");
  showCenter("mp-view");
}
const openDecisions = () => { setShared("mp.view", { kind: "decisions", at: Date.now() }); showCenter("mp-view"); };

// ------------------------------------------------------------ the view
const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
const badge = (text, color) => div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${color}22`).text_size(T.text.xs).font_medium().text_color(color).child(text);
const wrapText = (t, text, { color, size = T.text.sm, weight } = {}) => {
  let el = div().min_w(0).text_size(size).text_color(color ?? t.foreground).whitespace_normal().child(String(text));
  if (weight === "medium") el = el.font_medium();
  return el;
};

// A progress bar: a track and its done part.
function bar(t, pct, color, h = 8) {
  const w = Math.max(0, Math.min(100, Number(pct) || 0));
  return div().w_full().h(h).flex_none().rounded_full().bg(t.raised)
    .child(div().h(h).w(`${w}%`).rounded_full().bg(color));
}

// One labelled group of lines on a card ("Working on", "Waiting on", "Next").
function group(t, id, label, color, lines) {
  return h_flex().id(id).gap(T.sp.lg).items_start()
    .child(div().flex_none().w(96).pt(T.sp.xxs).text_size(T.text.xs).font_medium().text_color(color ?? t.muted).child(label))
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xs).children(lines));
}
const more = (t, n) => wrapText(t, `and ${n} more: open the project to see them`, { color: t.dim, size: T.text.xs });

function projectCard(t, r) {
  const id = `mp-pj-${safe(r.key)}`;
  const color = STATE_COLOR[r.state] ?? INFO;
  const asks = r.admiral.length > 0;
  const head = h_flex().gap(T.sp.md).items_center()
    .child(div().flex_none().size(T.dot + 2).rounded_full().bg(color))
    .child(div().min_w(0).text_size(T.text.lg).font_semibold().whitespace_normal().child(r.name))
    .when(Boolean(r.machine), (e) => e.child(badge(`on ${r.machine}`, "#8a8f98")))
    .child(div().flex_1())
    .child(badge(STATE_WORDS[r.state], color))
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`changed ${ago(r.changedAt)}`));

  const prog = h_flex().gap(T.sp.xl).items_center()
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child("All Tasks"))
        .child(div().flex_1())
        .child(div().text_size(T.text.sm).font_medium().child(`${r.progress.done} of ${r.progress.total} done · ${r.progress.pct}%`)))
      .child(bar(t, r.progress.pct, OK)))
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_start()
        .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child("Ship"))
        .child(wrapText(t, r.ship ? r.ship.title : "No Ship with Tasks left", { color: r.ship ? t.foreground : t.dim, size: T.text.xs }).flex_1())
        .when(Boolean(r.ship), (e) => e.child(div().flex_none().text_size(T.text.sm).font_medium().child(`${r.ship.done} of ${r.ship.total}`))))
      .child(bar(t, r.ship?.pct ?? 0, INFO)));

  const parts = [head, wrapText(t, r.headline, { color: t.muted }), prog];
  if (r.error) parts.push(wrapText(t, r.error, { color: BAD }));
  else if (r.noPlan) parts.push(wrapText(t, "No plan yet: nothing to count.", { color: t.dim }));

  if (asks) {
    parts.push(v_flex().id(`${id}-you`).gap(T.sp.sm).px(T.pad.card).py(T.sp.md).rounded(T.r.ctrl).bg(`${WARN}1a`).border_1().border_color(WARN)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(iconEl("alert", WARN, 14))
        .child(div().text_size(T.text.sm).font_semibold().text_color(WARN).child("Waiting on you"))
        .child(div().flex_1())
        .when(r.admiral.some((a) => a.kind === "decision"), (e) => e.child(div().id(`${id}-dec`).flex_none().cursor_pointer().text_size(T.text.xs).font_medium().text_color(t.accent)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); openDecisions(); })
          .child("Open Decisions"))))
      .children(r.admiral.map((a, i) => h_flex().id(`${id}-you-${i}`).gap(T.sp.md).items_start()
        .child(div().flex_none().pt(T.sp.xxs).child(badge(a.kind === "decision" ? "Decision" : "Sign-off", WARN)))
        .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
          .child(wrapText(t, a.text, { weight: "medium" }))
          .when(Boolean(a.kind === "decision" && a.title && a.title !== a.text), (e) => e.child(wrapText(t, `for ${a.title}`, { color: t.dim, size: T.text.xs })))))));
  }
  if (r.working.length) {
    const shown = r.working.slice(0, LIST_MAX);
    parts.push(group(t, `${id}-work`, "Working on", OK, [
      ...shown.map((w) => wrapText(t, w.title)),
      ...(r.working.length > shown.length ? [more(t, r.working.length - shown.length)] : []),
    ]));
  }
  if (r.other.length) {
    const shown = r.other.slice(0, LIST_MAX);
    parts.push(group(t, `${id}-wait`, "Waiting on", INFO, [
      ...shown.map((o) => v_flex().gap(T.sp.xxs).child(wrapText(t, o.title, { weight: "medium" })).child(wrapText(t, o.text, { color: t.muted }))),
      ...(r.other.length > shown.length ? [more(t, r.other.length - shown.length)] : []),
    ]));
  }
  const nextLine = r.next
    ? h_flex().gap(T.sp.md).items_start().child(wrapText(t, r.next.title).flex_1()).when(r.next.priority !== "normal", (e) => e.child(badge(PRIO[r.next.priority]?.[0] ?? r.next.priority, PRIO[r.next.priority]?.[1] ?? INFO)))
    : wrapText(t, r.blockedByOthers ? `Nothing ready: ${r.blockedByOthers} Task${r.blockedByOthers === 1 ? " waits" : "s wait"} for other Tasks to finish` : "Nothing ready to start", { color: t.dim });
  if (!r.noPlan && !r.error) parts.push(group(t, `${id}-next`, "Next", t.muted, [nextLine]));

  return card(t, id).px(T.pad.cardRoomy).py(T.pad.card).gap(T.sp.lg).cursor_pointer()
    .when(asks, (e) => e.border_color(WARN))
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { openProject(r.slug); cx.notify(); })
    .children(parts);
}

function countsStrip(t, c) {
  const cell = (key, n, label, color) => h_flex().id(`mp-pj-n-${key}`).flex_1().min_w(0).gap(T.sp.md).items_center().px(T.pad.card).py(T.sp.md).rounded(T.r.panel)
    .bg(t.surface).border_1().border_color(key === "admiral" && n ? WARN : t.border)
    .child(div().text_size(T.text.xl).font_semibold().text_color(n ? color : t.dim).child(String(n)))
    .child(wrapText(t, label, { color: t.muted }));
  return h_flex().id("mp-pj-counts").gap(T.sp.lg).items_stretch()
    .child(cell("admiral", c.admiral, `waiting on you${c.asks ? ` (${c.asks} item${c.asks === 1 ? "" : "s"})` : ""}`, WARN))
    .child(cell("working", c.working, `with a Commander working`, OK))
    .child(cell("waiting", c.waiting, "waiting on something else", INFO))
    .child(cell("idle", c.idle, "idle", "#8a8f98"));
}

export function projectsView(ws, t, cx) {
  // Read again when the answer is old; the summaries are worked out in that task, never here.
  if (Date.now() - P.at > REFRESH_MS && !(P.busy && Date.now() - P.busy < BUSY_STALE)) {
    cx.spawn(async (cx) => {
      try { await loadProjectsPage(); } catch {}
      cx.notify();
      // The page draws only when told to: the next read is due then, so it is told to draw again then.
      try { cx.timer.after(P.retry ? RETRY_MS : REFRESH_MS + 100, (cx) => cx.notify()); } catch {}
    });
  }
  if (!P.rows) return v_flex().id("mp-pj").gap(T.sp.xl).child(card(t, "mp-pj-loading").child(skeleton(t, 6)));
  const notes = P.errors.map((e, i) => wrapText(t, e, { color: WARN }).id(`mp-pj-err-${i}`));
  if (demo()) notes.push(wrapText(t, "Demo mode: sample projects.", { color: t.dim }));
  return v_flex().id("mp-pj").gap(T.sp.xl)
    .child(countsStrip(t, P.counts))
    .children(notes)
    .child(P.rows.length ? v_flex().id("mp-pj-list").gap(T.sp.lg).children(P.rows.map((r) => projectCard(t, r)))
      : card(t, "mp-pj-none").child(empty(t, "No projects registered on any Sector this machine knows. Commission one to see it here.")));
}
