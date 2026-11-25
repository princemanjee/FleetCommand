// The tasks page (tickets 17-19): every registered repo's tasks with their state in plain words.
// Every piece of data comes from fleetctl's JSON output (tasksmodel.js turns it into rows); the page keeps
// only the last answer and reads fleetctl again every few seconds while it is on screen.
// When fleetctl cannot be read it shows why, in plain words, instead of a list, and recovers at its next read.
// View kind: { kind: "tasks-page" } (shared "mp.view"); opened from the activity bar or the palette ("Tasks").
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { T } from "./tokens.js";
import { execFleetctl, hpCmd, BAD } from "./lib.js";
import { loadPage, taskRows } from "./tasksmodel.js";

/** How old the last answer may be before the page reads fleetctl again (ms). */
export const REFRESH_MS = 3000;

const S = (globalThis.__fvTasksPage ??= { at: 0, loading: 0, tickAt: 0, repos: [], tasks: [], error: null });

const run = (args) => execFleetctl(args, { timeout: 30000 });

/** The page's last answer: { at, repos, tasks, error }. */
export const tasksPage = () => S;

/** Reads fleetctl once and keeps the answer. */
export async function refreshTasksPage() {
  S.loading = Date.now();
  try {
    const page = await loadPage(run, { bin: hpCmd() });
    S.repos = page.repos;
    S.tasks = taskRows(page.repos);
    S.error = page.error;
  } finally {
    S.loading = 0;
    S.at = Date.now();
  }
  return S;
}

export function tasksView(ws, t, cx, now = Date.now()) {
  // A read when the answer is old (one at a time), and a redraw a few seconds on, so a change shows by itself.
  if (now - S.at > REFRESH_MS && (!S.loading || now - S.loading > 60000))
    cx.spawn(async (cx2) => { await refreshTasksPage(); try { (cx2 ?? cx).notify(); } catch {} });
  if (now - S.tickAt > REFRESH_MS) {
    S.tickAt = now;
    cx.timer.after(REFRESH_MS, (cx2) => { try { cx2.notify(); } catch {} });
  }
  const root = v_flex().id("mp-tasks").gap(2).w_full().child(
    div().id("mp-tasks-title").text_size(T.text.lg).font_medium().text_color(t.foreground).child("Tasks"),
  );
  if (S.error) {
    root.child(div().id("mp-tasks-err").text_size(T.text.sm).text_color(BAD).child(S.error));
    return root;
  }
  if (!S.at) return root.child(div().id("mp-tasks-loading").text_size(T.text.sm).text_color(t.dim).child("Reading fleetctl…"));
  if (!S.repos.length) root.child(div().id("mp-tasks-norepo").text_size(T.text.sm).text_color(t.dim).child("No repos are registered (fleetctl spacedock ls lists none)."));
  for (const r of S.repos) {
    root.child(div().id(`mp-tasks-repo-${r.name}`).pt(T.sp.md).text_size(T.text.sm).font_medium().text_color(t.foreground).child(r.name));
    if (r.error) { root.child(div().id(`mp-tasks-repoerr-${r.name}`).text_size(T.text.xs).text_color(BAD).child(r.error)); continue; }
    const rows = S.tasks.filter((x) => x.repo === r.name);
    if (!rows.length) root.child(div().id(`mp-tasks-none-${r.name}`).text_size(T.text.xs).text_color(t.dim).child("No tasks"));
    for (const x of rows)
      root.child(h_flex().id(`mp-tasks-${x.key}`).h(T.h.rowDense).items_center().gap(T.sp.md).min_w(0)
        .child(div().flex_none().w(110).text_size(T.text.xs).text_color(t.dim).child(x.id))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.foreground).child(x.title))
        .child(div().flex_none().text_size(T.text.sm).font_medium().text_color(t.foreground).child(x.state)));
  }
  return root;
}
