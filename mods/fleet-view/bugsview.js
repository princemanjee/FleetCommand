// Bugs (plan task P8.SS1.SH1.T71): report a bug, and the list of every bug with the Task that works on it now.
// Reporting runs `fleetctl [--fleet <machine>] bug add --project <name> ... --json` on the machine that holds
// the project; that one command records the bug and makes its Intake under the project's standing Bugs Planet (D32).
// The list reads `fleetctl [--fleet <machine>] bug list --json` on every machine, newest first, each bug with
// its Task id and that Task's live status; clicking a bug opens its Task. A bug closes when its fix Tasks are done.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import {
  demo, fleetctlFor, isLocalFleet, listFleets, listProjects, button, card, empty, iconEl,
  selectProject, showCenter, OK, WARN, BAD, INFO,
 fleetLabel, liveJoined, liveUsable, liveBugsNow, liveNews } from "./lib.js";
import { drawRead, drawn } from "./drawpace.js";
import { skeleton } from "./ide.js";
import { feedState, readState } from "./readstate.js";
import { bugsSummary } from "./counts.js";

// ------------------------------------------------------------ pure logic (tested without the UI)

export const SEVERITIES = [["critical", "Critical"], ["high", "High"], ["normal", "Normal"], ["low", "Low"]];
export const STATES = [["open", "Open"], ["fixing", "Fixing"], ["closed", "Closed"]];
const SEV_COLOR = { critical: BAD, high: WARN, normal: INFO, low: "#8a8f98" };
const STATE_COLOR = { open: WARN, fixing: INFO, closed: OK };
const TASK_WORDS = { backlog: "Backlog", todo: "To Do", doing: "In progress", review: "In review", blocked: "Blocked", done: "Done", missing: "Task gone" };

// One machine's `bug list --json` answer as rows that name the machine (fleet) they came from.
export function rowsOf(doc, fleet, label) {
  const list = Array.isArray(doc?.bugs) ? doc.bugs : [];
  return list.filter((b) => b && typeof b === "object" && b.id && b.project).map((b) => ({
    ...b,
    fleet: isLocalFleet(fleet) ? "local" : String(fleet),
    fleetLabel: label ?? fleetLabel(fleet),
    key: `${isLocalFleet(fleet) ? "local" : fleet}:${b.project}:${b.id}`,
  }));
}

/** The day a time falls on for the person at this computer; its first ten letters are the UTC day, tomorrow's in the evening. */
export function localDay(ts) {
  const s = String(ts ?? ""), d = new Date(s);
  if (s.length <= 10 || isNaN(d.getTime())) return s.slice(0, 10);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, "0")).join("-");
}

// Every machine's bugs together, newest first (ties: the higher bug number first).
export function mergeBugs(rows) {
  return [...rows].sort((a, b) => String(b.created ?? "").localeCompare(String(a.created ?? "")) || (Number(String(b.id).slice(1)) || 0) - (Number(String(a.id).slice(1)) || 0));
}

// The project filter's key: a project is named with its machine, since two machines may hold one of the same name.
export const projectKey = (b) => `${b.fleet}:${b.project}`;

export function filterBugs(rows, { project = null, state = null } = {}) {
  return rows.filter((b) => (!project || projectKey(b) === project) && (!state || b.state === state));
}

// The projects the filter offers: each project that has a bug, with its count, in name order.
export function projectChips(rows) {
  const m = new Map();
  for (const b of rows) {
    const k = projectKey(b);
    const g = m.get(k) ?? { key: k, project: b.project, fleet: b.fleet, fleetLabel: b.fleetLabel, n: 0 };
    g.n++;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => a.project.localeCompare(b.project) || a.fleet.localeCompare(b.fleet));
}

// The `bug add` call the Report a bug form makes for one spacedock (with its fleet) and the form's values.
export function reportCall(sd, v) {
  const s = (k) => String(v?.[k] ?? "").trim();
  return {
    fleet: sd?.fleet ?? "local",
    positional: ["bug", "add"],
    options: {
      project: sd?.name,
      title: s("title"),
      happens: s("happens"),
      should: s("should"),
      ...(s("steps") ? { steps: s("steps") } : {}),
      severity: s("severity") || "normal",
      ...(s("screenshot") ? { screenshot: s("screenshot") } : {}),
      json: true,
    },
  };
}

// What the form says is missing before anything is sent (null when the report can go).
export function reportProblem(sd, v) {
  if (!sd?.name) return "Choose the project the bug is in.";
  const s = (k) => String(v?.[k] ?? "").trim();
  if (!s("title")) return "Give the bug a title.";
  if (!s("happens")) return "Say what happens.";
  if (!s("should")) return "Say what should happen.";
  return null;
}

// ------------------------------------------------------------ loading

const B = (globalThis.__fvBugs ??= { at: 0, busy: false, rows: [], missing: [], errors: [], project: null, state: null });

const SAMPLE = [
  { id: "B2", project: "FleetCommand", title: "Spend tile shows $0 after a restart", happens: "The tile reads $0.00.", should: "It shows the day's spend.", steps: "", severity: "high", screenshot: "", task: "P1.SS1.SH1.T2", ship: "P1.SS1.SH1", task_status: "doing", task_title: "Fix bug B2: Spend tile shows $0 after a restart", state: "fixing", closed: null, created: "2026-11-28T15:10:00.000Z" },
  { id: "B1", project: "FleetCommand", title: "Map labels overlap", happens: "Two labels sit on top of each other.", should: "Each label is readable.", steps: "", severity: "low", screenshot: "", task: "P1.SS1.SH1.T1", ship: "P1.SS1.SH1", task_status: "done", task_title: "Fix bug B1: Map labels overlap", state: "closed", closed: "2026-11-28T14:00:00.000Z", created: "2026-11-27T10:00:00.000Z" },
];

/** The day of the first build whose watcher sends its bugs (task P30.SS2.SH2.T2). */
export const BUGS_SINCE = "2026-12-28";

// Asks every machine for its bugs; a machine whose fleetctl has no `bug` command yet is named, not hidden.
export async function loadBugs() {
  if (B.busy) return;
  B.busy = true;
  B.reading = false;
  B.unsent = [];
  B.waits = [];
  B.late = [];
  B.err = null;
  try {
    if (demo()) { B.rows = mergeBugs(rowsOf({ bugs: SAMPLE }, "local", "This machine")); B.missing = []; B.errors = []; return; }
    // Task P26.SS4.SH1.T3: with a store joined the bugs come from the live values: no program on any machine.
    if (liveJoined()) {
      if (!liveUsable()) { B.reading = true; return; } // no value of the store is here yet
      const rows = [], errors = [], unsent = [], lists = liveBugsNow();
      for (const a of lists) {
        const label = fleetLabel(a.fleet);
        if (!a.ok) { errors.push(`${label}: ${a.err}`); continue; }
        rows.push(...rowsOf(a.json, a.fleet, label));
        // Just started, it has not sent them yet: it is being read, not "older" (task P30.SS2.SH2.T1).
        const feed = feedState(a.self, { sent: !a.unsent, since: BUGS_SINCE });
        if (feed !== "sent") (feed === "reading" ? B.waits : feed === "missing" ? B.late : unsent).push(label);
        for (const name of a.unread ?? []) errors.push(`${label}: the records of ${name} cannot be read there`);
      }
      B.rows = mergeBugs(rows); B.missing = []; B.errors = errors; B.unsent = unsent;
      B.reading = !lists.length; // no machine's values are here yet
      return;
    }
    let fleets;
    try { fleets = await listFleets(); } catch { fleets = []; }
    if (!fleets?.length) fleets = [{ name: "local", label: "This machine", local: true, reachable: true }];
    const answers = await Promise.all(fleets.filter((f) => f.reachable !== false).map(async (f) => {
      const r = await fleetctlFor(f.local ? "local" : f.name, ["bug", "list"], { json: true }, 30000);
      return { f, r };
    }));
    const rows = [], missing = [], errors = [];
    for (const { f, r } of answers) {
      const label = fleetLabel(f.local ? "local" : f.name);
      if (r.ok && r.json) rows.push(...rowsOf(r.json, f.local ? "local" : f.name, label));
      else if (/unknown command|Usage: fleetctl\b(?!.*bug)/i.test(`${r.err ?? ""}`)) missing.push(label);
      else errors.push(`${label}: ${String(r.err ?? "no answer").split(/\r?\n/)[0]}`);
    }
    B.rows = mergeBugs(rows);
    B.missing = missing;
    B.errors = errors;
  } catch (e) {
    B.err = e; // the bugs of before stay
  } finally {
    B.busy = false;
    B.at = Date.now();
  }
}

// Task P32.SS1.SH2.T41: all the page shows of its read; the filters are presses and ask for their own draw.
const pageNews = () => liveNews(Boolean(B.at), B.reading, B.rows, B.missing, B.errors, B.unsent, B.waits, B.late, String(B.err?.message ?? B.err ?? ""));
export const bugsDraw = (cx) => drawRead(B, cx, pageNews());

/**
 * What an empty list means (task P30.SS2.SH2.T2): "none" only when every machine's bugs were read; "partly" when a machine
 * gave none because it could not be read or did not send them (the notes name it); "reading" while there is nothing to read
 * from yet. null when there are bugs to list.
 */
export function emptyMeans() {
  const st = readState({ done: whole(), n: B.rows.length, err: lacking() || B.err ? "not every machine" : null });
  return B.rows.length ? null : { reading: "reading", failed: "partly", empty: "none" }[st.is];
}
const lacking = () => B.errors.length || B.missing.length || B.unsent?.length || B.late?.length;
/** Every machine's bugs were read: only then is a nought, or "no match", a fact (the rule of mailbox.js). */
const whole = () => Boolean(B.at) && !B.reading && !lacking() && !B.waits?.length && !B.err;
const EMPTY_WORDS = {
  none: "No bugs reported yet.",
  partly: "No bugs to show: not every machine's list is here (see above). It is read again by itself.",
};

// After a report: the list is read again on its next draw.
export function bugsChanged() { B.at = 0; setShared("mp.bugsAt", Date.now()); }

export function openBugs() { setShared("mp.view", { kind: "bugs" }); showCenter("mp-view"); }

export function bugsHeader() {
  const means = emptyMeans();
  if (B.at && means && means !== "none") return { sub: means === "reading" ? "reading the list" : "not read" };
  const summary = whole() ? bugsSummary(B.rows) : bugsSummary(B.rows).replace(/^0 open · /, "");
  return { sub: B.at ? `${summary}${B.waits?.length ? ` · still reading ${B.waits.join(", ")}` : ""}` :"Report a bug; its Intake is made at once" };
}

// Opens the fix Task of a bug: its project's Tasks tab with the Task's panel.
async function openTaskOf(b) {
  let projects = [];
  try { projects = await listProjects(); } catch {}
  const sd = projects.find((p) => !p.loose && p.name === b.project && (isLocalFleet(p.fleet) ? "local" : String(p.fleet)) === b.fleet);
  if (!sd) return;
  selectProject(sd.slug, "tasks");
  showCenter("mp-view");
  modOf("taskpanel", () => import("./taskpanel.js")).then((m) => m.openTaskPanel(sd.slug, b.task)).catch(() => {});
}

// ------------------------------------------------------------ the view

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");
const badge = (text, color) => div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${color}22`).text_size(T.text.xs).font_medium().text_color(color).child(text);

export function bugsView(ws, t, cx, openForm) {
  const at = shared("mp.bugsAt");
  if (at && at !== B.seen) { B.seen = at; B.at = 0; }
  drawn(B, pageNews());
  if (!B.at && !B.busy) cx.spawn(async (cx) => { await loadBugs(); cx.notify(); });

  const report = card(t, "mp-bug-report").px(T.pad.card).py(T.pad.card).gap(T.sp.md)
    .child(h_flex().gap(T.sp.lg).items_center()
      .child(div().flex_none().child(iconEl("alert", WARN, 18)))
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .child(div().text_size(T.text.base).font_semibold().child("Report a bug"))
        .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal()
          .child("Pick the project (on either machine), say what happens and what should happen. It gets a Space Station under that project's Bugs Planet at once, and starts with an Intake: questions, spec and tickets. The fix waits for your go.")))
      .child(button(t, "mp-bug-new", "Report a bug", () => openForm("bug-report", {}), { primary: true, iconName: "plus" })));

  const notes = [];
  if (B.missing.length) notes.push(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`No bug command in fleetctl yet on ${B.missing.join(", ")}: upgrade fleetctl there to see its bugs.`));
  if (B.unsent?.length) notes.push(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`The bugs of ${B.unsent.join(", ")} were not sent: FleetCommand there is older than this page. They show once it is upgraded.`));
  if (B.waits?.length) notes.push(div().text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(`${B.waits.join(", ")}: its watcher has not sent its bugs since it started. Reading…`));
  if (B.late?.length) notes.push(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`The bugs of ${B.late.join(", ")} were not sent, though FleetCommand there can send them: see \`fleetctl doctor\` on that machine.`));
  if (B.err) notes.push(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`Could not read the bugs: ${String(B.err?.message ?? B.err)}`));
  for (const e of B.errors) notes.push(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`Could not read the bugs of ${e}`));
  if (demo()) notes.push(div().text_size(T.text.sm).text_color(t.dim).child("Demo mode: sample bugs; nothing is sent."));

  const all = B.rows, means = emptyMeans();
  const counted = (n) => (n || whole() || means === "none" ? n : null); // no 0 for what was not read
  const chip = (id, label, n, on, color, pick) => h_flex().id(id).h(T.h.btn).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
    .bg(on ? t.raised : "#00000000").when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => { pick(); cx.notify(); })
    .when(Boolean(color), (e) => e.child(div().size(T.dot).rounded_full().bg(color)))
    .child(div().text_size(T.text.sm).font_medium().text_color(on ? t.foreground : t.muted).child(label))
    .when(n != null, (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(String(n))));
  const projects = projectChips(all);
  const twoMachines = new Set(all.map((b) => b.fleet)).size > 1;
  const projectRow = h_flex().id("mp-bug-projects").flex_wrap().gap(T.sp.xxs).items_center()
    .child(div().w(64).flex_none().text_size(T.text.xs).text_color(t.dim).child("Project"))
    .child(chip("mp-bug-p-all", "All projects", counted(all.length), !B.project, null, () => { B.project = null; }))
    .children(projects.map((g) => chip(`mp-bug-p-${safe(g.key)}`, twoMachines ? `${g.project} · ${g.fleetLabel}` : g.project, g.n, B.project === g.key, null, () => { B.project = g.key; })));
  const inProject = filterBugs(all, { project: B.project });
  const stateRow = h_flex().id("mp-bug-states").flex_wrap().gap(T.sp.xxs).items_center()
    .child(div().w(64).flex_none().text_size(T.text.xs).text_color(t.dim).child("State"))
    .child(chip("mp-bug-s-all", "All", counted(inProject.length), !B.state, null, () => { B.state = null; }))
    .children(STATES.map(([k, label]) => chip(`mp-bug-s-${k}`, label, counted(inProject.filter((b) => b.state === k).length), B.state === k, STATE_COLOR[k], () => { B.state = k; })));

  const shown = filterBugs(all, { project: B.project, state: B.state });
  const row = (b) => h_flex().id(`mp-bug-${safe(b.key)}`).px(T.pad.card).py(T.sp.md).gap(T.sp.lg).items_start().cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { openTaskOf(b); cx.stop_propagation(); })
    .child(div().flex_none().w(40).pt(T.sp.xxs).text_size(T.text.sm).font_medium().text_color(b.state === "closed" ? t.dim : t.foreground).child(b.id))
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().min_w(0).text_size(T.text.base).font_medium().whitespace_normal().text_color(b.state === "closed" ? t.muted : t.foreground).child(b.title))
        .child(badge(SEVERITIES.find(([k]) => k === b.severity)?.[1] ?? b.severity, SEV_COLOR[b.severity] ?? INFO)))
      .child(div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(b.happens))
      // One text, so a narrow page wraps it: as separate parts it ran over the Task's state and out of the card.
      .child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child([
        b.project, ...(twoMachines ? [b.fleetLabel] : []), `reported ${localDay(b.created)}`,
        ...(b.closed ? [`closed ${localDay(b.closed)}`] : []),
      ].join(" · "))))
    .child(v_flex().flex_none().items_end().gap(T.sp.xs)
      .child(badge(STATES.find(([k]) => k === b.state)?.[1] ?? b.state, STATE_COLOR[b.state] ?? INFO))
      .child(h_flex().id(`mp-bug-t-${safe(b.key)}`).gap(T.sp.sm).items_center()
        .child(iconEl("check-square", t.accent, 12))
        .child(div().text_size(T.text.sm).font_medium().text_color(t.accent).child(b.task)))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(TASK_WORDS[b.task_status] ?? String(b.task_status))));

  const list = card(t, "mp-bug-list")
    .child(v_flex().px(T.pad.card).pt(T.pad.card).pb(T.sp.md).gap(T.sp.sm).child(projectRow).child(stateRow))
    .child(!B.at && !all.length ? div().px(T.pad.card).pb(T.pad.card).child(skeleton(t, 3))
      : shown.length ? v_flex().children(shown.map(row))
      : means === "reading" ? div().px(T.pad.card).pb(T.pad.card).child(skeleton(t, 3))
      : empty(t, means ? EMPTY_WORDS[means] : whole() ? "No bug matches these filters." : "No bug read matches these filters. Not every machine's list is here (see above)."));

  return v_flex().gap(T.sp.xl).child(report).children(notes).child(list);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./bugsview.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("bugsview", SELF_MOD);
