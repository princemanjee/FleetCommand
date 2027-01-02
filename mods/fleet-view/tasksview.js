// The tasks page (tickets 17-19): every registered repo's tasks and every running agent, each with its state
// in plain words. Every piece of data comes from fleetctl's JSON output (tasksmodel.js turns it into rows); the
// page keeps only the last answer and reads fleetctl again every few seconds while it is on screen.
// In demo mode (shared "mp.demo") it shows the demo project's tasks and agents only and runs no fleetctl (bug B13).
// When fleetctl cannot be read it shows why, in plain words, instead of a list, and recovers at its next read.
// A repo whose plan was never started reads "No plan yet" with a "Start a plan" action, not a failure (B16).
// Clicking an agent opens its terminal; clicking a task opens the terminal of the agent on that task in that repo,
// or says plainly that the task has none (task P2.SS1.SH1.T74). View kind: { kind: "tasks-page" } (shared "mp.view"); opened from the
// activity bar or the palette ("Tasks").
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, setShared } from "herdr";
import { T } from "./tokens.js";
import { runRefresh, busy } from "./pagerefresh.js";
import { pause, crewNow, crewSign, iconEl, OK, sinceText, seenText, execFleetctl, hpCmd, showCenter, BAD, listProjects, loadProject, isLocalFleet, demo, spacedockLabel, toast, machineChip, harnessTags, tagChips, fleetLabel, fleetData, liveUsable, liveWaiting, liveProjectsNow, liveProjectsReady, liveRevNow, planHomeFleetNow, livePageReady, livePaged, projectInView, plansPart, view, planHolds, planOld, planPartText, planStopped, isEngineProject, spacedockSlug, liveReadNow, livePollNow } from "./lib.js";
import { wantTasks } from "./reads-tasks-page.js";
import { openTermPeek } from "./termpeek.js";
import { decisionsWaiting, isPrompt } from "./decisions.js";
import { loadPage, livePage, crewRows, crewOffRows, taskNow, demoPage, taskRows, repoKey, splitFinished, startPlan, taskAgent, oneRepoPerProject } from "./tasksmodel.js";
import { loadFleetChoices, fleetChoicesNow } from "./fleetsel.js";
import { DEMO_PROJECT, DEMO_LIVE } from "./demo.js";
import { drawnPart, isEditing, labelsFor, openMenuOn, planCard, planRows, planSaved, planSort, rowMark, seeSplit } from "./planeditview.js";
import { fullPlan, planCtx, planView, saveNote } from "./planedit.js";
import { levelNames } from "./planmodel.js";
import { openInPlan } from "./planview.js";
import { openTaskPanel } from "./taskpanel.js";
import { blockedNow, blockedSource, byProject, openTask } from "./dashboard.js";

// ---------------------------------------------------------------- a ticket's menu here and on a project's Tasks tab
// Task P33.SS1.SH2.T7: the menu of the plan pages (planeditview.js), wired to the plan of the ticket's own project `sd`
// ({ slug, name, path, fleet, planItems }). `ns` keeps the open menu of one page apart from another's.
const menuAt = () => globalThis.__fvPlanEditUi?.ctx ?? null;
const NONE = { items: [], byId: new Map(), kids: new Map() };
// Task P33.SS1.SH2.T11: a saved Start work leaves no note of the ticket (planedit.js), so its line said nothing. When it was
// saved is kept here, by plan and ticket, and the line says "Saved" for a while, as after any other save.
const STARTS = new Map();
const SAVED_MS = 8000;
const startSaved = (ctx, id) => STARTS.size > 0 && Boolean(ctx) && Date.now() - (STARTS.get(`${ctx.key}|${id}`) ?? 0) < SAVED_MS;
function ticketPlan(ws, cx, sd, ns, id = null) {
  const ctx = isEngineProject(sd) ? planCtx(sd) : null;
  const o = {
    host: null, ns, ctx, sel: null, sort: planSort(), view: NONE,
    why: ctx ? "" : "This project's plan is kept by firstmate, so it cannot be changed here.",
    names: (l) => levelNames((ctx && labelsFor(ctx, cx)) || sd.labels)[l] ?? l,
    // Edit has the form open by the time it picks the item; the form is drawn on the Plan tab alone.
    pick: (id) => (isEditing(o, id) ? openInPlan(sd.slug, id, true) : openTaskPanel(sd.slug, id)),
    refresh: (cx) => {
      // What was saved with no note of its own is the word to start, or its taking back.
      if (ctx && id != null && !saveNote(ctx.key, id)) {
        STARTS.set(`${ctx.key}|${id}`, Date.now());
        cx.timer.after(SAVED_MS + 200, (cx2) => { try { cx2.notify(); } catch {} }); // its "Saved" goes
      }
      planSaved(ctx, cx);
      ws.reload?.(cx);
    },
  };
  return o;
}
/** The plan as it is now, with what is saved from here and not read back yet. Worked out for an open menu or a saved ticket only. */
function withPlan(o, sd) {
  const items = sd.planItems ?? (o.ctx && fullPlan(o.ctx.key)?.items) ?? sd.tasks ?? [];
  o.view = planView(o.ctx?.key ?? null, items.map((x) => (x.level && typeof x.id === "string" ? x : { ...x, id: String(x.id), level: x.level ?? "task" })));
  return o;
}
const stubOf = (id) => ({ id, level: "task" }); // what a right press needs; the menu is drawn from the plan's own item
/** `el`, a ticket's line or card, with the right button's menu; the menu and its keys are drawn while it is open on this one. */
export function ticketMenu(ws, t, cx, sd, ns, el, ticket) {
  const id = String(ticket), o = ticketPlan(ws, cx, sd, ns, id), m = menuAt();
  const open = Boolean(m && m.ns === ns && m.id === id && m.plan === o.ctx?.key);
  const saved = Boolean(o.ctx && saveNote(o.ctx.key, id));
  // The page has the summary's short rows alone: an open menu reads its ticket and those beside it (task P39.SS2.SH2.T7).
  if (open) {
    const parent = (sd.planItems ?? []).find((x) => String(x.id) === id)?.parent;
    liveReadNow(sd.slug, parent ? { branch: parent } : { ids: [id] }); // what stands below its parent holds the ticket too
  }
  if (open || saved) withPlan(o, sd);
  const item = o.view.byId.get(id) ?? stubOf(id);
  const mark = saved ? rowMark(o, t, item) : null; // null once "Saved" has gone, and a child must not be
  if (mark) el = el.child(mark);
  else if (!saved && startSaved(o.ctx, id)) el = el.child(h_flex().id(`mp-pe-${ns}-mark-${id}`).flex_none().gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(OK)
    .child(iconEl("check", OK, 11)).child("Saved"));
  if (open) {
    // The outline of the row or card the menu is on, laid over it: a border on every row was two calls a row, and would move it.
    el = el.child(div().absolute().left(0).top(0).size_full().border_1().border_color(t.accent));
    const host = {};
    planRows({ ...o, host }, t, [], null, 1); // no rows: it gives the open menu the keys, as on a plan's page
    ws.navKeys = host.navKeys;
    ws.navEsc = host.navEsc;
  }
  return planCard(o, el, item);
}
/** The keys of a ticket's line that open its menu; none while one is open on this page, which has the keys then. */
export function ticketKeys(ws, cx, sd, ns, ticket) {
  if (menuAt()?.ns === ns) return {};
  const open = (own) => openMenuOn(ticketPlan(ws, cx, sd, ns), stubOf(String(ticket)), "card", { x: T.sp.xxl, y: T.sp.xxl, byKey: true }, own);
  return { menu: open, f10: open };
}
/** In a page's draw: a split saved in its dialog has the project's plan read again. */
export const ticketSeeSplit = (ws, cx, sd, ns) => seeSplit(ticketPlan(ws, cx, sd, ns), cx);

/** The project a repo of the Tasks page is, as the live values have it; else what the page read of it. */
function projectOf(r) {
  const fleet = placeOf(r);
  const live = liveUsable() && !demo()
    ? liveProjectsNow().find((p) => !p.loose && p.path === r.path && (isLocalFleet(fleet) ? isLocalFleet(p.fleet) : p.fleet === fleet))
    : null;
  const name = String(r.spacedock ?? r.name);
  return live ?? { slug: spacedockSlug(fleet, name), name, path: r.path, fleet, tasks: r.tasks };
}

/** How old the last answer may be before the page reads fleetctl again (ms). */
export const REFRESH_MS = 3000;
/** With the live store: the least time between two draws of the page's values from memory (ms). */
export const LIVE_MIN_MS = 1000;

const S = (globalThis.__fvTasksPage ??= { shown: new Set(), at: 0, loading: 0, tickAt: 0, repos: [], tasks: [], agents: [], error: null, agentsError: null });

const read = (args) => execFleetctl(args, { timeout: 30000 });

// What the page was read from: the values' count, the project in view, and whether that project's data is here.
const liveKeyNow = () => `${liveRevNow()}|${projectInView() ?? ""}|${livePageReady() && liveProjectsReady()}`;

const inOrder = (l) => [...l].sort((a, b) => fleetLabel(a.machine ?? "local").localeCompare(fleetLabel(b.machine ?? "local")) || String(a.name).localeCompare(String(b.name)));
const NOW = { sign: null, repos: null, rows: [] };
/**
 * The running agents as they are at this draw (task P30.SS1.SH1.T63): the page's own read waits for the machines' choices and more, and
 * an agent that had ended stood there as working until it was over.
 */
export function agentsNow() {
  if (demo() || !liveUsable()) return S.agents;
  const crew = crewNow(liveProjectsNow()), sign = crewSign();
  if (NOW.sign !== sign || NOW.repos !== S.repos) Object.assign(NOW, { sign, repos: S.repos, rows: inOrder(crewRows(crew, S.repos)) });
  return NOW.rows;
}
// A permission prompt is stored under the title "Decision: …" (src/hold.ts); it is not one (task P30.SS1.SH1.T93).
export const rowTitle = (title, prompt) => (prompt ? title.replace(/^Decision: /, "Permission prompt: ") : title);
// The ids of a repo's permission prompts: from its own records, else from what the Decisions page read (the live store's rows
// carry no kind).
function promptsOf(r) {
  const own = (r.tasks ?? []).filter((x) => x?.hold?.kind === "permission").map((x) => String(x.id));
  const read = demo() ? [] : decisionsWaiting().groups.filter((g) => g.ps.some((p) => p.name === r.spacedock)).flatMap((g) => g.items).filter(isPrompt).map((d) => String(d.key));
  return new Set([...own, ...read]);
}
/** What each Task is at this draw: "working" only while an agent of it works, else what it waits for (task P30.SS1.SH1.T63). */
export function tasksNow(rows, agents = agentsNow()) {
  if (demo() || !liveUsable()) return rows.map((x) => ({ ...x, state: taskNow(x, agents) }));
  const sign = crewSign();
  if (OFF.sign !== sign || OFF.repos !== S.repos) Object.assign(OFF, { sign, repos: S.repos, rows: crewOffRows(crewNow(liveProjectsNow()), S.repos) });
  return rows.map((x) => ({ ...x, state: taskNow(x, agents, OFF.rows) }));
}
const OFF = { sign: null, repos: null, rows: [] };
// The page's Tasks by their repo's key, sorted out once a read: each repo went through every Task of the fleet at each draw.
const OWN = { of: null, by: new Map() };
function tasksOf(k) {
  if (OWN.of !== S.tasks) {
    OWN.of = S.tasks;
    OWN.by = new Map();
    for (const x of S.tasks) { const l = OWN.by.get(x.repo); if (l) l.push(x); else OWN.by.set(x.repo, [x]); }
  }
  return OWN.by.get(k) ?? [];
}

/** The page's last answer: { at, repos, tasks, agents, error, agentsError }. */
export const tasksPage = () => S;

// The other machines' spacedocks with their tasks, from the shared snapshots (lib.js store; no program of
// its own): on the Mac the page listed only the Mac's repos, so the PC's tasks and Commanders were missing.
export async function otherMachineRepos() {
  const out = [];
  for (const p of await listProjects()) {
    if (!p || p.loose || isLocalFleet(p.fleet)) continue;
    const full = await loadProject(p.slug).catch(() => null);
    const items = Array.isArray(full?.planItems) ? full.planItems : null;
    // Bug B45: two spacedocks of one name on that machine are two repos, named with their folders.
    const name = spacedockLabel(p);
    // `spacedock` is the name its agents carry (fleet.spacedock); `name` may add the folder (B45).
    out.push(items ? { name, spacedock: p.name, machine: p.fleet, path: p.path, remote: p.remote ?? "", missing: Boolean(p.missing), tasks: items }
      : { name, spacedock: p.name, machine: p.fleet, path: p.path, remote: p.remote ?? "", missing: Boolean(p.missing), error: `The plan of ${name} on ${p.fleet} could not be read; the page tries again in a few seconds.` });
  }
  return out;
}

// The machine whose copy a repo is: `holder` for a project shown once (task P10.SS1.SH1.T92), else its machine.
const placeOf = (r) => (r?.holder ? String(r.holder) : r?.machine ? String(r.machine) : "local");
/** A repo's heading: its name and its machine, named the same on every machine (task P10.SS1.SH1.T93). */
export const repoTitle = (r) => (demo() ? repoKey(r) : `${r.name} on ${fleetLabel(placeOf(r))}`);

/** The line of a machine's agents that are not counted (`away` of lib.js crewNow), the machine named as in a repo's heading. */
export function awayLine({ machine, since, rows, old }) {
  const name = fleetLabel(machine), count = `${rows.length} agent${rows.length === 1 ? "" : "s"} not counted`;
  if (old) return `${name}: ${count} (${rows.map((r) => `${r.name} ${seenText(r)}`).join(", ")})`;
  return `${name} is not heard from${since ? ` ${sinceText(since)}` : ""}${rows.length ? `: ${count} (${rows.map((r) => r.name).join(", ")})` : ""}`;
}

/** Reads fleetctl once and keeps the answer. */
export async function refreshTasksPage() {
  S.loading = Date.now();
  S.liveRev = liveUsable() ? liveKeyNow() : null;
  try {
    // Demo mode shows the demo project only and runs no fleetctl, as the other demo screens do (bug B13).
    // Each project once, the plan home's copy, as on the plans page and on every machine (task P10.SS1.SH1.T92).
    // Task P26.SS4.SH1.T2: with the live store the page is built from memory: no fleetctl program, no other machine asked.
    const page = demo() ? demoPage(await loadProject(DEMO_PROJECT.slug), DEMO_LIVE)
      : liveUsable() ? oneRepoPerProject(livePage(liveProjectsNow(), { isLocal: isLocalFleet, inView: livePaged() ? projectInView() : undefined, crew: crewNow(liveProjectsNow()), holds: planHolds, old: planOld }), {
        choices: await loadFleetChoices().catch(() => fleetChoicesNow()),
        home: planHomeFleetNow() ? { fleet: planHomeFleetNow() } : null,
      })
      : oneRepoPerProject(await loadPage(read, { bin: hpCmd(), others: otherMachineRepos }), {
        choices: await loadFleetChoices().catch(() => fleetChoicesNow()),
        home: (await fleetData().catch(() => null))?.planHome ?? null,
      });
    // Task P10.SS1.SH1.T92: one repo per project, already in name order on every machine. Task P10.SS1.SH1.T93: the
    // agents in one order on every machine (by machine, then name), never this machine's first.
    S.repos = page.repos;
    S.tasks = taskRows(S.repos);
    S.agents = demo() ? page.agents : inOrder(page.agents);
    S.error = page.error;
    S.agentsError = page.agentsError;
    if (!demo() && liveUsable()) readBeside();
    // The agents that do not run, hundreds of them, are gone through here and not in the page's first draw.
    if (!demo() && liveUsable()) { await pause(1); tasksNow([]); }
  } finally {
    S.loading = 0;
    S.at = Date.now();
  }
  return S;
}

/**
 * Task P39.SS2.SH2.T7: what the summary does not have of the rows drawn: of a task that is started, its agent's record (how its
 * proof went, and an agent that ended without a word); of a running agent's task that has no row, the task.
 */
function readBeside() {
  for (const r of S.repos) {
    if (r.away || r.holds !== "open") continue;
    const here = new Set((r.tasks ?? []).map((x) => String(x.id)));
    const started = (r.tasks ?? []).filter((x) => x.status === "doing").map((x) => String(x.id));
    const ids = S.agents.filter((a) => a.repo === repoKey(r) && a.task && !here.has(a.task)).map((a) => a.task);
    if (started.length || ids.length) liveReadNow(projectOf(r).slug, { ids, agents: started });
  }
}

/** "Start a plan" on a repo that has none (B16): runs `fleetctl plan init` there, then reads the page again.
 * A failure is kept on the repo's row (`startError`) until the next read. */
export async function startRepoPlan(path) {
  const r = await startPlan(read, path);
  if (!r.ok) {
    const repo = S.repos.find((x) => x.path === path);
    if (repo) repo.startError = r.message;
    return r;
  }
  await refreshTasksPage();
  return r;
}

/** Opens an agent's terminal: focuses it and brings the terminals to the centre, whatever page was shown before.
 * Another machine's terminal (`<machine>/<t>`) is not a pane of this window: it opens as a look-only peek. */
export function openAgentTerminal(address, name) {
  const addr = String(address ?? "");
  if (!demo() && addr.includes("/")) { openTermPeek(addr, name ?? addr); return; }
  if (!demo()) run("agent.focus", { terminal: addr }); // a demo agent has no real terminal
  showCenter("mp-terms");
}

/** Opens the terminal of one task row: the agent on that task in that repo. A task with none says so plainly
 * and opens nothing else (task P2.SS1.SH1.T74). Answers the agent it opened, or null. */
export function openTaskTerminal(row, agents = agentsNow()) {
  const a = taskAgent(row, agents);
  if (a) { openAgentTerminal(a.address, a.name); return a; }
  toast(`${row.id} has no terminal`, `No agent is running ${row.id} in ${row.repo} now, so there is nothing to open.`, "info");
  return null;
}

const heading = (t, id, text) =>
  div().id(id).pt(T.sp.md).text_size(T.text.sm).font_medium().text_color(t.foreground).child(text);
const line = (t, id, color, text) => div().id(id).text_size(T.text.xs).text_color(color).child(text);

const GAP = 2, HEAD_HIGH = 30, LINE_HIGH = 18; // the last two about: MORE_PX is made on both sides of the screen
/**
 * The page's list: `put` adds a heading or a line, `row` a row of one height, made only when it is near the part on screen (task
 * P30.SS2.SH1.T11): with 900 Tasks shown a draw made 25,323 calls, many times what it has. An empty room as high as
 * the rows not made stands in their place, so the page is as long and every row where it was.
 */
function nearList(root, ws) {
  const part = drawnPart(ws), step = T.h.rowDense + GAP;
  let y = HEAD_HIGH, far = 0, rooms = 0;
  const close = () => { if (far) root.child(div().id(`mp-tasks-room-${rooms++}`).flex_none().h(far * step - GAP)); far = 0; };
  return {
    put(el, high = LINE_HIGH) { close(); root.child(el); y += high + GAP; },
    row(make) {
      if (!part || (y + step >= part.top && y <= part.bottom)) { close(); root.child(make().flex_none()); } else far++;
      y += step;
    },
    end() { close(); return root; },
  };
}
/** What a `blocked_reason` line (src/blocked-review.ts) says, in plain words; a line in free words stands as written. */
export function plainReason(text) {
  const line = String(text ?? "").trim();
  const m = /^(decision|after|login|machine|owner|report)((?: +[A-Za-z0-9][A-Za-z0-9._-]*)+) *(?::(.*))?$/is.exec(line);
  const args = m ? m[2].trim().split(/ +/) : [];
  const kind = m?.[1].toLowerCase();
  if (!m || args.length !== (kind === "login" ? 2 : 1)) return line || "No reason was given";
  const [a, b] = args;
  const said = {
    decision: `Waits for an answer to decision ${a}`,
    after: `Waits for ${a} to be finished`,
    login: `Waits for a sign-in to ${b} on ${a}`,
    machine: `Waits for the machine ${a} to be back`,
    owner: `Waits for the owner to do something (${a})`,
    report: `Its agent reported it is stuck (${a})`,
  }[kind];
  const words = (m[3] ?? "").trim();
  return words ? `${said}: ${words}` : said;
}

/** The Tasks page with the blocked ones only (task P32.SS1.SH2.T49): what the Dashboard's Blocked tile counts, by project. */
function blockedView(t, cx) {
  const root = v_flex().id("mp-tasks").gap(2).w_full()
    .child(div().id("mp-tasks-title").text_size(T.text.lg).font_medium().text_color(t.foreground).child("Blocked tasks"))
    .child(div().id("mp-tasks-showall").text_size(T.text.sm).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8))
      .on_click((_e, cx2) => { setShared("mp.view", { kind: "tasks-page" }); cx2.notify(); })
      .child("Show all tasks"));
  const { projects, ready } = blockedSource(cx);
  if (!ready) return root.child(line(t, "mp-tasks-loading", t.dim, "Reading the projects…"));
  const rows = blockedNow(projects);
  if (plansPart(projects)) root.child(line(t, "mp-tasks-blocked-part", t.dim, "Not every plan is read yet"));
  if (!rows.length) return root.child(line(t, "mp-tasks-blocked-none", t.dim, "No task is blocked"));
  for (const [name, own] of byProject(rows)) {
    root.child(heading(t, `mp-tasks-blockedin-${name}`, `${name} · ${own.length}`));
    for (const { x, p } of [...own].sort((a, b) => String(a.x.id).localeCompare(String(b.x.id), undefined, { numeric: true })))
      root.child(h_flex().id(`mp-tasks-blocked-${p.slug}:${x.id}`).flex_none().w_full().min_w(0).items_start().gap(T.sp.md).py(T.sp.xs)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx2) => { openTask(p.slug, x.id)(); cx2.notify(); })
        .child(div().flex_none().w(150).whitespace_normal().text_size(T.text.xs).text_color(t.dim).child(String(x.id)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().whitespace_normal().text_size(T.text.sm).text_color(t.foreground).child(String(x.title ?? "")))
          .child(div().whitespace_normal().text_size(T.text.xs).text_color(t.muted).child(plainReason(x.blocked_reason)))));
  }
  return root;
}

export function tasksView(ws, t, cx, now = Date.now()) {
  // A read when the answer is old (one at a time), and a redraw a few seconds on, so a change shows by itself.
  // Task P26.SS4.SH1.T2: from the live values the page is read again when a value it draws changed (a memory read, at most
  // once a second), so a task another machine marked done moves within a second or two; the timer only wakes the draw.
  const live = liveUsable();
  // Task P10.SS1.SH1.T222: until the window knows whether a store is joined (and has drawn live/last.json), read nothing:
  // a store that is down is answered by the last values, never by today's local programs.
  if (liveWaiting()) { try { cx.timer.after(40, (cx2) => { try { cx2.notify(); } catch {} }); } catch {} return v_flex().id("mp-tasks").w_full().child(div().id("mp-tasks-loading").text_size(T.text.sm).text_color(t.dim).child("Reading the last values…")); }
  if (view().only === "blocked") return blockedView(t, cx);
  const due = live ? !S.at || (S.liveRev !== liveKeyNow() && now - S.at > LIVE_MIN_MS) : now - S.at > REFRESH_MS;
  if (due && !busy(S))
    runRefresh(S, cx, async (cx2) => { await refreshTasksPage(); try { (cx2 ?? cx).notify(); } catch {} });
  // The live connection redraws the window on every change batch, so no timer runs while nothing changed; one wake-up
  // is set only when a change came less than LIVE_MIN_MS after the last read.
  const wait = live ? (S.at && S.liveRev !== liveKeyNow() && !due ? LIVE_MIN_MS - (now - S.at) + 20 : 0) : REFRESH_MS;
  if (wait > 0 && now - S.tickAt > Math.min(wait, REFRESH_MS)) {
    S.tickAt = now;
    cx.timer.after(wait, (cx2) => { try { cx2.notify(); } catch {} });
  }
  const root = v_flex().id("mp-tasks").gap(2).w_full().child(
    div().id("mp-tasks-title").text_size(T.text.lg).font_medium().text_color(t.foreground).child("Tasks and agents"),
  );
  if (S.error) {
    root.child(div().id("mp-tasks-err").text_size(T.text.sm).text_color(BAD).child(S.error));
    return root;
  }
  if (!S.at) return root.child(div().id("mp-tasks-loading").text_size(T.text.sm).text_color(t.dim).child("Reading fleetctl…"));

  const agents = agentsNow(), list = nearList(root, ws);
  list.put(heading(t, "mp-tasks-agents", "Running agents"), HEAD_HIGH);
  if (S.agentsError) list.put(line(t, "mp-tasks-agents-err", BAD, S.agentsError));
  else if (!agents.length) list.put(line(t, "mp-tasks-agents-none", t.dim, "No agent is running"));
  for (const a of agents)
    list.row(() => h_flex().id(`mp-tasks-agent-${a.key}`).h(T.h.rowDense).items_center().gap(T.sp.md).min_w(0)
      .cursor_pointer().hover((s) => s.opacity(0.8))
      .on_click((_e, cx2) => { openAgentTerminal(a.address, a.name); cx2.notify(); })
      .child(div().flex_none().w(110).text_size(T.text.xs).text_color(t.dim).child(a.task ?? "no task"))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.foreground).child(a.title ? `${a.title} · ${a.name}` : a.name))
      .child(machineChip(t, a.machine))
      .child(tagChips(t, harnessTags(a)))
      .child(div().flex_none().text_size(T.text.sm).font_medium().text_color(t.foreground).child(a.state)));
  // A machine not heard from: nothing says whether its agents run, so they are named here and in no list of running ones.
  if (!demo()) for (const away of crewNow().away)
    list.put(line(t, `mp-tasks-away-${away.machine}${away.old ? "-old" : ""}`, BAD, awayLine(away)));

  if (!S.repos.length) list.put(heading(t, "mp-tasks-norepo", "No project here yet. Add the folder of a git repository with Add a project on the Dashboard; its Tasks then show here."), HEAD_HIGH);
  for (const r of S.repos) {
    const k = repoKey(r);
    list.put(heading(t, `mp-tasks-repo-${k}`, `Tasks in ${repoTitle(r)}`), HEAD_HIGH);
    if (r.away) {
      list.put(div().id(`mp-tasks-open-${k}`).text_size(T.text.xs).text_color(t.dim).cursor_pointer().hover((s) => s.opacity(0.8))
        .on_click((_e, cx2) => { setShared("mp.project", r.slug); cx2.notify(); })
        .child("Show its tasks"));
      continue;
    }
    if (live && !liveProjectsReady()) { list.put(line(t, `mp-tasks-reading-${k}`, t.dim, "Reading its tasks…")); continue; }
    // Until its plan is in, its summary is drawn: every open task, but not how many are finished.
    // Nor is a plan read in part counted, or said to have no open task (task P30.SS1.SH1.T60).
    const partial = live && (!livePageReady() || r.holds === null);
    // No summary to draw from (an older watcher): the project's tasks are read, as before.
    if (live && livePageReady() && r.holds === null && wantTasks(r.spacedock, true)) livePollNow();
    if (r.error) { list.put(line(t, `mp-tasks-repoerr-${k}`, BAD, r.error)); continue; }
    if (r.noPlan) {
      list.put(line(t, `mp-tasks-noplan-${k}`, t.dim, "No plan yet"));
      if (!r.machine && !r.holder)
        list.put(div().id(`mp-tasks-startplan-${k}`).text_size(T.text.xs).text_color(t.foreground).cursor_pointer()
          .hover((s) => s.opacity(0.8))
          .on_click((_e, cx2) => { cx2.spawn(async (cx3) => { await startRepoPlan(r.path); try { (cx3 ?? cx2).notify(); } catch {} }); })
          .child("Start a plan (fleetctl plan init)"));
      if (r.startError) list.put(line(t, `mp-tasks-starterr-${k}`, BAD, r.startError));
      continue;
    }
    const all = tasksOf(k), sd = projectOf(r);
    const { open, finished } = splitFinished(all);
    // Drawn from the summary, the rows lack most finished tasks: their number is the summary's own counts, and those
    // accepted but not yet done.
    const short = r.holds === "open";
    const done = short ? ["task", "duplicate", "decision"].reduce((n, l) => n + Number(sd.counts?.[`${l}:done`] ?? 0), 0) + finished.filter((x) => x.state !== "done").length : finished.length;
    if (!all.length && !done && !partial) list.put(line(t, `mp-tasks-none-${k}`, t.dim, "No tasks"));
    const shown = (S.shown ??= new Set()).has(k);
    const rows = tasksNow(shown && !short ? all : open, agents);
    if ((all.length || done) && !open.length && !shown && r.holds !== null) list.put(line(t, `mp-tasks-allfin-${k}`, t.dim, "No open tasks"));
    const prompts = promptsOf(r);
    ticketSeeSplit(ws, cx, sd, "tp");
    for (const x of rows)
      list.row(() => ticketMenu(ws, t, cx, sd, "tp", h_flex().id(`mp-tasks-${x.key}`).h(T.h.rowDense).items_center().gap(T.sp.md).min_w(0)
        .text_size(T.text.sm).text_color(t.foreground) // for the title and the state: said once, a draw has calls to spare
        .cursor_pointer().hover((s) => s.opacity(0.8))
        .on_click((_e, cx2) => { openTaskTerminal(x); cx2.notify(); })
        .child(div().flex_none().w(110).text_size(T.text.xs).text_color(t.dim).child(x.id))
        .child(div().flex_1().min_w(0).truncate().child(rowTitle(x.title, prompts.has(x.id))))
        .child(div().flex_none().font_medium().child(x.state)), x.id));
    if (r.old) list.put(line(t, `mp-tasks-old-${k}`, t.dim, r.old));
    if (partial) list.put(line(t, `mp-tasks-reading-${k}`, t.dim, r.holds === null ? planPartText(all.length) : planStopped() ? "The finished tasks are not here while the live store is away" : "Reading the finished tasks…"));
    else if (done)
      list.put(div().id(`mp-tasks-fin-${k}`).text_size(T.text.xs).text_color(t.dim).cursor_pointer().hover((s) => s.opacity(0.8))
        .on_click((_e, cx2) => {
          if (shown) S.shown.delete(k); else S.shown.add(k);
          if (wantTasks(r.spacedock, !shown)) livePollNow();
          cx2.notify();
        })
        .child(!shown ? `${done} finished · show` : !short ? `Hide the ${done} finished`
          : planStopped() ? "The finished tasks are not here while the live store is away" : "Reading the finished tasks…"));
  }
  return list.end();
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./tasksview.js";
import { registerMod } from "./modreg.js";
registerMod("tasksview", SELF_MOD);
