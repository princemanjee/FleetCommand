// The line of a running workflow on a project's card (task P34.SS9.SH1.T1; spec part 4.1): which workflow, step n of m,
// since when; a stopped step in red with its reason and a Go on button. projectsview.js calls projectRunLine for each
// card it makes. The runs are `fleetctl project runs --json` of this machine and each real machine the page reads
// (src/project-runs.ts). It runs in a draw: a read is spawned with `cx`, never made here.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { T } from "./tokens.js";
import { demo, fleetctlNow, fleetUnreachable, hostedFleet, button, card, BAD, INFO } from "./lib.js";
import { ago } from "./projectsmodel.js";
import { projectKey } from "./projectsplan.js";

/** How often the runs are read again: while one is going, and otherwise. */
export const ACTIVE_MS = 2000;
export const IDLE_MS = 15000;
const READ_MS = 15000;
// A step may take this long (a deep scan takes an hour, src/project-register.ts).
const GO_ON_MS = 80 * 60000;
// A read in flight counts as gone after this long: a mod reload strands it (projectsview.js BUSY_STALE).
const STALE_MS = 60000;
const NAMES = { new: "New project", register: "Registering", deregister: "De-registering", scan: "Scan" };

const S = (globalThis.__fvProjectRuns ??= { at: 0, busy: 0, timer: 0, runs: new Map(), lines: new Map(), going: new Set(), failed: new Map() });
export const runLineState = () => S;
export function resetRunLines() {
  S.at = S.busy = S.timer = 0;
  for (const m of [S.runs, S.lines, S.going, S.failed]) m.clear();
}

const finished = (s) => s.state === "done" || s.state === "passed over";

/**
 * The run each project's card shows, by project key: the newest run of each workflow that is not done, then the newest
 * of those. A registration's own scan is a run too, and the registration is the one shown.
 */
export function shownRuns(runs) {
  const latest = new Map(); // project key -> workflow -> its newest run
  for (const r of [...runs].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
    const k = projectKey(r.project);
    if (!latest.has(k)) latest.set(k, new Map());
    latest.get(k).set(r.workflow, r);
  }
  const out = new Map();
  for (const [k, by] of latest) {
    const open = [...by.values()].filter((r) => r.state !== "done");
    const register = open.find((r) => r.workflow === "register");
    const shown = open
      .filter((r) => !(register && r.workflow === "scan" && r.createdAt >= register.createdAt))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .at(-1);
    if (shown) out.set(k, shown);
  }
  return out;
}

/** What the line says of one run; `since` is when its step began. */
export function lineOf(run) {
  const at = Math.max(0, run.steps.findIndex((s) => !finished(s)));
  const step = run.steps[at];
  return {
    id: run.id,
    fleet: run.fleet ?? "local",
    project: String(run.project),
    workflow: String(run.workflow),
    name: NAMES[run.workflow] ?? String(run.workflow),
    n: at + 1,
    of: run.steps.length,
    stepName: String(step?.name ?? ""),
    since: step?.startedAt ?? run.createdAt,
    stopped: run.state === "stopped",
    reason: run.state === "stopped" ? String(step?.result ?? "no reason was given") : "",
  };
}

// This machine, and each real machine the page has read reports from (projectsview.js `data.statuses`).
const fleets = () => [...new Set(["local", ...(globalThis.__fvProjectsPage?.data?.statuses?.keys() ?? [])])]
  .filter((f) => f === "local" || (!hostedFleet(f) && !fleetUnreachable(f)));

function rework() {
  S.lines = new Map([...shownRuns([...S.runs.values()].flat())].map(([k, r]) => [k, lineOf(r)]));
}

/** Reads every machine's runs. A machine that does not answer keeps what it said last. */
export async function readRuns() {
  await Promise.all(fleets().map(async (fleet) => {
    const r = await fleetctlNow(fleet, ["project", "runs"], { json: true }, READ_MS);
    if (r?.ok && Array.isArray(r.json?.runs)) S.runs.set(fleet, r.json.runs.filter((x) => Array.isArray(x?.steps)).map((x) => ({ ...x, fleet })));
  }));
  rework();
}

const active = () => S.going.size > 0 || [...S.lines.values()].some((l) => !l.stopped);
const wait = () => (active() ? ACTIVE_MS : IDLE_MS);

// One timer at a time draws the page again, so that the next read is due and "since" moves on.
function wake(cx, ms) {
  // A timer that is due no later is enough; a later one (the idle look's) does not hold back a running one's.
  const due = Date.now() + ms;
  if (S.timer > Date.now() && S.timer <= due) return;
  S.timer = due;
  try { cx.timer.after(ms, (cx2) => { if (S.timer === due) S.timer = 0; try { cx2.notify(); } catch {} }); } catch { S.timer = 0; }
}

/** Starts a read when one is due; called from a draw. */
export function tickRuns(cx) {
  const now = Date.now();
  if (now - S.at < wait() || (S.busy && now - S.busy < STALE_MS) || !cx?.spawn) return;
  S.busy = now;
  cx.spawn(async (cx) => {
    try { await readRuns(); } catch {}
    S.busy = 0;
    S.at = Date.now();
    cx.notify();
    wake(cx, wait() + 50);
  });
}

/** Go on from the stopped step, on the machine that holds the run; the line follows it while it runs. */
export function goOn(line, cx) {
  if (S.going.has(line.id)) return;
  S.going.add(line.id);
  S.failed.delete(line.id);
  S.at = 0;
  cx.spawn(async (cx) => {
    let r;
    try { r = await fleetctlNow(line.fleet, ["project", "go-on", line.id], {}, GO_ON_MS); } catch (e) { r = { ok: false, err: String(e?.message ?? e) }; }
    // A step that ran and stopped again says why on the line itself (its start is new); anything else is the command's
    // own refusal.
    S.going.delete(line.id);
    try { await readRuns(); } catch {}
    const now = [...S.lines.values()].find((l) => l.id === line.id);
    if (!r?.ok && !(now && now.since !== line.since) && r?.err) S.failed.set(line.id, String(r.err).split(/\r?\n/)[0]);
    cx.notify();
  });
  cx.notify();
  wake(cx, ACTIVE_MS);
}

const words = (text, color) => div().min_w(0).whitespace_normal().text_color(color).child(String(text));

/** The card's run line, or null. `r` is the card's row (projectsmodel.js projectSummary). */
export function projectRunLine(_ws, t, r, cx) {
  if (demo()) return null;
  tickRuns(cx);
  const line = S.lines.get(projectKey(r.name));
  if (!line) return null;
  const id = `mp-pj-${String(r.key).replace(/[^A-Za-z0-9_-]/g, "_")}-run`;
  const going = S.going.has(line.id);
  const stopped = line.stopped && !going;
  const color = stopped ? BAD : INFO;
  const failed = S.failed.get(line.id);
  return v_flex().id(id).gap(T.sp.xs).px(T.pad.card).py(T.sp.md).rounded(T.r.ctrl).bg(`${color}1a`).border_1().border_color(color)
    .child(h_flex().gap(T.sp.md).items_center()
      .child(div().flex_none().size(T.dot).rounded_full().bg(color))
      .child(div().id(`${id}-step`).flex_1().min_w(0).whitespace_normal().font_medium()
        .child(`${line.name} · step ${line.n} of ${line.of} · ${stopped ? "stopped" : "since"} ${ago(line.since)}`))
      .when(line.stopped, (e) => e.child(button(t, `${id}-go`, going ? "Going on…" : "Go on", (_e, cx) => { cx.stop_propagation(); goOn(line, cx); }, { small: true, disabled: going }))))
    .when(stopped, (e) => e.child(words(`The ${line.stepName} step stopped: ${line.reason}`, BAD).id(`${id}-why`)))
    .when(Boolean(failed), (e) => e.child(words(`Go on did not run: ${failed}`, BAD).id(`${id}-failed`)));
}

/**
 * Cards for the projects being made or registered that are not on the list yet, so have no card in `rows`: a new
 * project is listed only by its third step. The card opens nothing: there is no project to open.
 */
export function runOnlyCards(ws, t, rows, cx) {
  if (demo()) return [];
  tickRuns(cx);
  const listed = new Set(rows.map((r) => projectKey(r.name)));
  return [...S.lines]
    .filter(([k, l]) => !listed.has(k) && (l.workflow === "new" || l.workflow === "register"))
    .map(([k, l]) => {
      const key = `run:${k}`;
      return card(t, `mp-pj-run-${k.replace(/[^a-z0-9_-]/g, "_")}`).px(T.pad.cardRoomy).py(T.pad.card).gap(T.sp.lg)
        .text_size(T.text.sm).text_color(t.foreground).whitespace_normal()
        .child(h_flex().gap(T.sp.md).items_center()
          .child(div().flex_none().size(T.dot + 2).rounded_full().bg(INFO))
          .child(div().flex_1().min_w(0).text_size(T.text.lg).font_semibold().whitespace_normal().child(l.project))
          .child(div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${INFO}22`).text_size(T.text.xs).font_medium().text_color(INFO).child(l.workflow === "new" ? "New" : "Registering")))
        .child(projectRunLine(ws, t, { name: l.project, key }, cx));
    });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectrunline.js";
import { registerMod } from "./modreg.js";
registerMod("projectrunline", SELF_MOD);
