// Projects (task P4.SS1.SH1.T16): every registered project on every Sector this machine knows, one card each, with
// its progress (done against all Tasks, as a bar and a number, and the Ship in hand with its own), its state in
// plain words (Waiting on you, Working, Waiting, Idle), what it waits on, what is next and when it last changed.
// What waits on the Fleet Admiral leads the page and stands out on its card.
// View kind: { kind: "projects-page" } (shared "mp.view"); opened from the activity bar or the palette ("Projects").
//
// Data (task P10.SS1.SH1.T183, projectsplan.js): the page draws at once what it saved last, each card marked "as of";
// each project's plan is read from its plan home's plan file over herdr-core (else this machine's copy), so its
// progress is in within a second whatever any machine is doing; then each machine's reports (`fleetctl status`) and
// decisions (`fleetctl bearings`) come in one machine at a time, never queued behind the screens' long reads, and a
// machine herdr-core cannot reach says "offline" on its row and is asked nothing. The full fleet listing and each
// copy's snapshot (lib.js listProjects, loadProject: isolated copies, the Commanders live) add to the cards when they
// come and hold nothing up. No store of its own. Herdr stops a draw after about 50 ms (tasks P4.SS1.SH1.T10 and T13),
// so every summary is worked out in a spawned task after each read (projectsmodel.js); the draw only lays out the
// last answer. Long text wraps; nothing is cut off.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared, settings, shared } from "herdr";
import { T } from "./tokens.js";
import { planHolds, planOld, seenText, crewNow, crewProjects, crewSign, awayText, heardText, demo, liveHere, liveUsable, liveWaiting, livePageUnread, liveProjectsNow, liveStatusesNow, liveBearingsNow, liveRevNow, listProjects, loadProject, spacedockData, fleetctlNow, readFileOn, hcMachineList, localRegistry, localFleetSettings, fleetUnreachable, spacedockSlug, spacedockListErrors, selectProject, showCenter, card, empty, iconEl, OK, WARN, BAD, INFO, PRIO, fleetLabel, hereFleetName, hostedFleet, planHomeFleetNow, findFleetHome, pause, liveDown, offBefore,lastKnown } from "./lib.js";
import { skeleton } from "./ide.js";
import { projectBar, emptyProjectsText } from "./projectbar.js";
import { projectControls } from "./projectcontrols.js";
import { projectRunLine, runOnlyCards } from "./projectrunline.js";
import { drawnPart } from "./planeditview.js";
import { onePass, slicer } from "./pagerefresh.js";
import { asOfText } from "./chatsaved.js";
import { traceProjects } from "./chattrace.js";
import { projectSummary, progressOfCounts, cardNow, notKnownNow,planGateText, sortRows, foldCopies, pageCounts, statusFor, holdsFor, ago, projectsWord, STATE_WORDS } from "./projectsmodel.js";
import { planFileOf, planItemsOf, machineStates, homeFleet, mergeCopies, planSources, projectKey, savedPage, readSavedPage, SAVED_KEY, REACH_WORDS } from "./projectsplan.js";

/** How old the last answer may be before the page reads again while it is on screen (ms). */
export const REFRESH_MS = 15000;
/** Items listed per group on a card before "and N more" (what waits on the Fleet Admiral is always listed whole). */
export const LIST_MAX = 6;
/** Reads that may list no spacedock at all (a window still starting) before the page says there are none. */
export const EMPTY_TRIES = 5;
const RETRY_MS = 3000;
// A read in flight counts as gone after this long: a mod reload strands it (bug B7's rule).
const BUSY_STALE = 120000;
// Each machine's reports and decisions: their time limits (the PC answers `status` in under a second, `bearings` in
// about 9 s). A machine past them shows "reports not read" on its row; the rest of the card is already drawn.
const STATUS_MS = 20000;
const BEARINGS_MS = 30000;
const P = (globalThis.__fvProjectsPage ??= { at: 0, busy: 0, slowBusy: 0, rows: null, counts: null, errors: [], computes: 0 });
/** How many times the summaries were worked out (tests: never inside a draw). */
export const computeCount = () => P.computes;
export const projectsPage = () => P;

const STATE_COLOR = { admiral: WARN, working: OK, waiting: INFO, idle: "#8a8f98" };

// ------------------------------------------------------------ data
// What the page has read so far, kept across reads: a later read replaces each part as it comes in.
const D = (P.data ??= {
  machines: new Map(), // herdr-core's machines: name -> { reach, hosted, why }
  home: null, // the plan home as the page names fleets ("local" or a machine's name), or null
  localList: [], // this machine's registry
  homeList: [], // the plan home's registry
  remoteLists: new Map(), // fleet -> the other machines' registries
  listed: [], // the full fleet listing (lib.js listProjects), when it came
  plans: new Map(), // project key -> { items, from, at } or { err }
  fulls: new Map(), // slug -> { full, have } (each copy's snapshot)
  statuses: new Map(), // fleet -> `fleetctl status --json`
  bearings: new Map(), // fleet -> `fleetctl bearings --json`
  reach: new Map(), // fleet -> { reach: "offline" | "reading" | "in" | "failed", why }
  errors: new Map(), // where -> sentence
});
D.remoteLists ??= new Map(); // a page state kept from before this build

// The page saved last (shared store, read before the first frame), once per window.
function savedNow() {
  if (P.saved === undefined) {
    try { P.saved = readSavedPage(shared(SAVED_KEY)); } catch { P.saved = null; }
  }
  return P.saved;
}

// The Commanders on a Task in one loaded spacedock, from the one list every place reads (crew.js, task P30.SS1.SH1.T63):
// `live` those that run, `unheard` those of a machine not heard from, of which nothing says whether they run.
// `full`: what was read of the copy `c`; without it the crew's own list says who works there, once that list is read.
function crewOn(full, c) {
  if (!full && !crewProjects()?.length) return { live: [], unheard: [] };
  const crew = crewProjects()?.length ? crewNow() : crewNow([full]);
  const mine = (r) => r.task && (full ? r.p === full || r.p?.slug === full.slug : r.p?.fleet === c.fleet && projectKey(r.p?.name) === projectKey(c.name));
  const row = (r) => ({ task: String(r.task), name: String(r.name) });
  return { live: crew.running.filter(mine).map((r) => ({ ...row(r), state: r.state, word: r.word })), unheard: crew.away.flatMap((m) => m.rows.filter(mine).map((r) => ({ ...row(r), text: lostSays(m, r) }))) };
}
// Why nothing says whether an agent works: its machine is not heard from, or its last live sign is too old.
const lostSays = (m, r) => (m.old ? `Its Commander was ${seenText(r)}` : `${fleetLabel(m.machine)} is ${heardText(m.since)}`);

const DRAWN = { sign: null, from: null, rows: [], counts: null };
/** The cards as the crew has them at this draw (task P30.SS1.SH1.T63): { rows, counts }; worked out again only when either changed. */
export function cardsNow() {
  if (demo() || !liveUsable()) return P;
  const sign = `${crewSign()}${liveDown() ? "|away" : ""}`;
  if (DRAWN.sign === sign && DRAWN.from === P.rows) return DRAWN;
  const crew = crewNow(), by = new Map();
  const add = (r, kind, more) => {
    if (!r.task || !r.p?.name) return;
    const k = projectKey(r.p.name);
    if (!by.has(k)) by.set(k, { live: [], unheard: [] });
    by.get(k)[kind].push({ task: String(r.task), name: String(r.name), ...more });
  };
  for (const r of crew.running) add(r, "live", { state: r.state, word: r.word });
  for (const m of crew.away) for (const r of m.rows) add(r, "unheard", { text: lostSays(m, r) });
  const away = (m) => (m && m !== "local" ? awayText(m) : "");
  // With the store away, who was last on a Task of each project (lib.js lastKnown); "no Commander" is not said.
  const down = liveDown(), last = new Map();
  if (down) for (const f of new Set(crew.away.map((m) => m.machine))) {
    const was = lastKnown(f);
    for (const a of was?.agents ?? []) if (a.task && a.project) last.set(`${projectKey(a.project)} ${a.task}`, `Its Commander was on it ${asOfText(was.agentsAt)}`);
  }
  const lastOf = (name) => new Map([...last].filter(([k]) => k.startsWith(`${projectKey(name)} `)).map(([k, v]) => [k.slice(projectKey(name).length + 1), v]));
  const rows = P.rows.map((r) => {
    const card = cardNow(r, by.get(projectKey(r.name)), away);
    return down ? notKnownNow(card, lastOf(r.name)) : card;
  });
  const same = rows.every((r, i) => r === P.rows[i]);
  return Object.assign(DRAWN, { sign, from: P.rows, rows: same ? P.rows : sortRows(rows), counts: same ? P.counts : pageCounts(rows) });
}

const hostedCopy = (c) => Boolean(c?.hosted) || hostedFleet(c?.fleet) || Boolean(D.machines.get(String(c?.fleet))?.hosted);
const offlineFleet = (f) => f !== "local" && (D.machines.get(String(f))?.reach === "offline" || fleetUnreachable(f));
// A machine's name on a card: this machine as the others call it, also before the fleet listing is in (saved).
const labelOf = (f) => (f === "local" ? hereFleetName() ?? savedNow()?.here ?? liveHere() ?? "this machine" : fleetLabel(f));
// A machine whose agents are counted nowhere because it is not heard from is not "in" here either.
const reachOf = (f) => (offlineFleet(f) || awayText(f) ? { reach: "offline", why: D.machines.get(String(f))?.why || awayText(f) } : D.reach.get(f) ?? null);

// One copy's inputs for the model from what was read of it so far.
async function dockOf(c) {
  const fleet = c.fleet;
  const slug = c.slug ?? (c.path || demo() ? spacedockSlug(fleet, c.name) : null);
  const plan = D.plans.get(projectKey(c.name));
  const got = slug ? D.fulls.get(slug) : null;
  const full = got?.full;
  const r = reachOf(fleet);
  const base = {
    name: c.name,
    slug,
    // Task P10.SS1.SH1.T93: every spacedock says its machine, this machine's too, so the page reads the same everywhere.
    machine: labelOf(fleet),
    // Task P10.SS1.SH1.T175: which copy this is, so the copies of one project fold under one card.
    fleet,
    hosted: hostedCopy(c),
    path: c.path,
    status: statusFor(D.statuses.get(fleet), c),
    holds: holdsFor(D.bearings.get(fleet), c, full?.holds),
    reach: r?.reach ?? null,
    why: r?.why ?? "",
  };
  const tasks = Array.isArray(full?.tasks) ? full.tasks : [];
  const snapPlan = Array.isArray(full?.planItems) && full.planItems.length ? full.planItems : tasks.length ? tasks : null;
  // The plan file read (one plan per project), else the copy's snapshot.
  // No plan file anywhere: the copy's snapshot, when it has a plan, still counts.
  const items = (plan?.missing ? snapPlan : null) ?? plan?.items ?? snapPlan;
  const unread = !items;
  // Its rows are the copy's own: from its summary they leave out most finished Tasks, and the summary's numbers count (T60).
  const own = !plan || plan.missing ? planHolds(full) : null;
  return {
    ...base,
    plan: items ?? [],
    counts: plan?.counts ?? (own === "open" ? full?.counts ?? null : null),
    planOld: planOld(full), // the last whole plan, while a store started again is filled: the card says how old it is
    part: !plan || plan.missing ? own === null || Boolean(plan?.unread && !snapPlan) : Boolean(plan.part), // a part of its plan only (lib.js planHolds): not counted
    berths: tasks.filter((t) => t?.worktree?.state).map((t) => ({ task: String(t.id), state: t.worktree.state })),
    ...crewOn(full, c),
    planAt: plan?.at ?? full?.planAt ?? null,
    planFrom: plan?.from ?? null,
    planGate: full?.planGate ?? base.status?.planGate ?? null,
    proofs: full?.proofs ?? {},
    // Nothing read of its plan yet, and a read still due: the card shows what was saved, marked "as of".
    pending: unread && !plan?.err && !(got && got.full === null),
    error: unread && plan?.err ? plan.err : unread && got && got.full === null ? "Its plan could not be read; the page tries again shortly." : null,
  };
}

/** The copies the page shows now: every source merged, each once. */
function copiesNow() {
  if (demo()) return D.listed.map((p) => ({ name: String(p.label ?? p.name), fleet: String(p.fleet ?? "local"), path: String(p.path ?? ""), slug: p.slug }));
  const remotes = [...D.remoteLists].map(([fleet, list]) => ({ fleet, list }));
  return mergeCopies({ listed: D.listed, homeList: D.homeList, home: D.home, remotes, localList: D.localList, saved: savedNow()?.copies })
    // The live-test scratch copies a fleetctl test leaves registered are not projects.
    .filter((c) => !/[\\/]fc-live-[^\\/]+[\\/]/.test(c.path));
}

// The try-it's trace (dev/t183-projects-window.ts): the page's first cards in this window, and the first moment every
// card shows a count read in this window (none still reading, none drawn only from what was saved).
const TR = (P.trace ??= { t0: 0, first: false, counted: 0 });
const cardsLine = (rows) => rows.map((r) => `${r.name} ${r.pending || r.part ? "?" : `${r.progress.done}/${r.progress.total}`}${r.asOf ? " (saved)" : ""}`).join(", ");
function traceCounted(rows) {
  if (!TR.t0 || !rows.length) return;
  // A card that says why it has no count (no plan file) is settled too.
  const fresh = rows.every((r) => !r.pending && !r.part && !r.asOf);
  if (fresh && rows.length > TR.counted) {
    TR.counted = rows.length;
    traceProjects(`every card counted n=${rows.length} +${Date.now() - TR.t0} ms after the page's first draw: ${cardsLine(rows)}`);
  }
}

/**
 * Works the cards out from what is read so far (never in a draw); `save`: keep them for the next start. One pass answers every
 * read that came in since the last one, a card or a few agents per step (message 28: 23 passes were cut off by the runtime).
 */
const PUB = { save: false, tell: null };
function publish(onPartial, save = false) {
  PUB.save ||= save;
  if (onPartial) PUB.tell = onPartial;
  return publishPass();
}
const publishPass = onePass(async (beat) => {
  const { save, tell: onPartial } = PUB;
  PUB.save = false;
  const nap = () => { beat(); return pause(1); };
  await nap(); // never in the step that asked, whose time is partly spent
  const rest = slicer(nap);
  const copies = copiesNow();
  const docks = [];
  for (const c of copies) { await rest(); docks.push(await dockOf(c)); }
  await rest();
  // One card per project: the copies fold under the plan home's (task P10.SS1.SH1.T175).
  const home = planHomeFleetNow() ?? D.home;
  let rows = [];
  const at = Date.now();
  for (const d of foldCopies(docks, home)) { await rest(); rows.push(projectSummary(d, at)); }
  await rest();
  rows = sortRows(rows);
  // A card whose plan is not read yet (or could not be read now) shows what was saved for it, marked "as of", with
  // its machines as they are now and why its plan could not be read.
  const saved = new Map((savedNow()?.rows ?? []).map((r) => [projectKey(r.name), r]));
  rows = rows.map((r) => {
    const s = r.pending || r.error || r.part ? saved.get(projectKey(r.name)) : null;
    if (!s) return r;
    return { ...s, key: r.key, slug: r.slug, machine: r.machine, machines: r.machines, copies: r.copies, pending: false, part: false, error: r.error };
  });
  const slugs = new Map(docks.map((d) => [`${d.machine ?? "local"}:${d.path || d.name}`, d.slug]));
  for (const r of rows) r.slug ??= slugs.get(r.key) ?? null;
  P.computes++;
  P.rows = rows;
  P.counts = pageCounts(rows);
  P.errors = [...D.errors.values()];
  P.planHome = home;
  traceCounted(rows);
  if (save && !demo() && rows.length) {
    await rest();
    const keep = rows.filter((r) => !r.pending && !r.part && (!r.error || r.asOf)).map((r) => (r.asOf ? { ...r, error: null } : r));
    try { setShared(SAVED_KEY, savedPage(keep, copies, home, new Date(), hereFleetName() ?? savedNow()?.here ?? null)); } catch {}
    if (TR.t0 && keep.length !== TR.savedN) {
      TR.savedN = keep.length;
      traceProjects(`saved n=${keep.length} +${Date.now() - TR.t0} ms (home ${home}): ${keep.map((r) => `${r.name}@${r.machine}${(r.copies ?? []).length ? `+${r.copies.length}` : ""}`).join(", ")}`);
    }
  }
  try { onPartial?.(); } catch {}
});

// One project's plan, from its plan home's plan file, else this machine's copy, else another real machine's.
async function readPlan(key, copies) {
  const sources = planSources(copies, D.home, { hostedOf: (f) => hostedCopy({ fleet: f }), reachOf: (f) => (offlineFleet(f) ? "offline" : "online") });
  const tried = [];
  for (const c of sources) {
    const machine = c.fleet === "local" ? null : c.fleet;
    const r = await readFileOn(machine, planFileOf(c.path));
    const items = r.ok ? planItemsOf(r.text) : null;
    if (items) {
      D.plans.set(key, { items, from: c.fleet, at: new Date().toISOString() });
      return;
    }
    if (r.offline) D.machines.set(String(c.fleet), { ...(D.machines.get(String(c.fleet)) ?? {}), reach: "offline", why: r.err });
    tried.push(`${labelOf(c.fleet)}: ${r.ok ? "not a plan" : r.missing ? "no plan file" : r.err}`);
  }
  // Every machine reached answered that it has no plan file: a project with no plan yet ("No plan yet: nothing to count").
  if (tried.length && tried.every((t) => t.endsWith(": no plan file")) && !D.plans.get(key)?.items?.length) {
    D.plans.set(key, { items: [], missing: true, from: sources[0]?.fleet ?? null, at: new Date().toISOString() });
    return;
  }
  // Read once already: the last answer stands. Never read: say why, instead of "reading its plan" for ever.
  if (!D.plans.get(key)?.items) D.plans.set(key, { err: sources.length ? `Its plan file could not be read (${tried.join("; ")}).` : copies.length ? "No machine holding a copy can be reached now." : "" });
}

// Task P26.SS4.SH1.T2: what readPlan and readMachine read per machine, from the live values. Each project's plan is the
// first copy (plan home, then this machine, then another) that holds items; a project none holds is "no plan yet".
async function liveFill() {
  const rest = slicer(() => pause(1));
  const copies = copiesNow();
  const byKey = new Map();
  for (const c of copies) {
    const k = projectKey(c.name);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(c);
  }
  const projects = liveProjectsNow();
  for (const [k, cs] of byKey) {
    await rest();
    const sources = planSources(cs, D.home, { hostedOf: (f) => hostedCopy({ fleet: f }), reachOf: (f) => (offlineFleet(f) ? "offline" : "online") });
    // Task P30.SS2.SH2.T1: then the copies left out there, on a container or a machine away. Their values are in memory too, and
    // a project only they hold was called "No plan yet" with nobody asked. None is said once every copy's values say so.
    let got = null, unread = false;
    for (const c of [...sources, ...cs.filter((x) => !sources.includes(x))]) {
      const p = projects.find((x) => x.fleet === c.fleet && x.path === c.path) ?? projects.find((x) => x.slug === c.slug);
      // A summary has no row of a Task finished long ago: its counts alone say there is a plan (task P39.SS2.SH2.T6).
      if (p && Array.isArray(p.planItems) && (p.planItems.length || (planHolds(p) === "open" && progressOfCounts(p.counts).total))) { got = { items: p.planItems, counts: planHolds(p) === "open" ? p.counts ?? null : null, part: planHolds(p) === null, from: c.fleet, at: p.planAt ?? new Date().toISOString() }; break; }
      if (!p || planHolds(p) === null) unread = true;
    }
    const from = sources[0]?.fleet ?? cs[0]?.fleet ?? null, at = new Date().toISOString();
    D.plans.set(k, got ?? { items: [], missing: true, unread, from, at });
  }
  for (const { fleet, list } of liveStatusesNow()) { D.statuses.set(fleet, list); D.reach.set(fleet, { reach: "in" }); D.errors.delete(`status:${fleet}`); }
  for (const b of liveBearingsNow()) if (b.ok && b.json) { D.bearings.set(b.fleet, b.json); if (!D.reach.has(b.fleet)) D.reach.set(b.fleet, { reach: "in" }); }
}

// Each machine's reports and decisions, one machine at a time as each answers. An offline machine is asked nothing.
async function readMachine(fleet, onPartial) {
  if (offlineFleet(fleet)) { D.reach.delete(fleet); publish(onPartial); return; }
  // "reading" only the first time: a later read keeps what the last one said until it answers.
  if (!D.reach.has(fleet) || D.reach.get(fleet)?.reach === "offline") D.reach.set(fleet, { reach: "reading" });
  publish(onPartial);
  const where = fleet === "local" ? "This machine" : fleetLabel(fleet);
  await Promise.all([
    // The reports (under a second): the machine's row says so as soon as they are in.
    fleetctlNow(fleet, ["status"], { json: true }, STATUS_MS).then((r) => {
      // A whole-fleet answer is `{ spacedocks, livestore }` (P26.SS1.SH1.T3); an older fleetctl answers the list itself.
      const list = Array.isArray(r?.json) ? r.json : r?.json?.spacedocks;
      if (r?.ok && Array.isArray(list)) {
        D.statuses.set(fleet, list);
        D.errors.delete(`status:${fleet}`);
        D.reach.set(fleet, { reach: "in" });
      } else {
        D.errors.set(`status:${fleet}`, `${where}: its Commanders' reports could not be read (${String(r?.err ?? "no answer").split(/\r?\n/)[0]})`);
        D.reach.set(fleet, { reach: "failed", why: String(r?.err ?? "").split(/\r?\n/)[0] });
      }
      publish(onPartial);
    }),
    // The decisions (about 9 s on the PC): added to the cards when they come.
    fleetctlNow(fleet, ["bearings"], { json: true }, BEARINGS_MS).then((r) => {
      if (r?.ok && r.json && typeof r.json === "object") { D.bearings.set(fleet, r.json); publish(onPartial); }
    }),
  ]);
}

/**
 * Reads every project's plan file and every machine's reports and decisions, and works the cards out as each answer
 * arrives (never in a draw). The saved cards show at once, each "as of" until its plan is read again; a slow or
 * offline machine never holds a card up. `onPartial()` is called after each step (the view redraws).
 */
export async function loadProjectsPage(onPartial) {
  if (P.busy && Date.now() - P.busy < BUSY_STALE) return P;
  P.busy = Date.now();
  try {
    if (!P.rows && savedNow()?.rows?.length) publish(onPartial);
    // The slow reads (the full listing, each copy's snapshot) run beside and hold nothing up.
    const slow = loadSlow(onPartial);
    if (demo()) { await slow; return P; }
    // Fast, no fleetctl: which machines herdr-core reaches, the plan home, this machine's registry.
    const [ml, settings, localList, fh] = await Promise.all([hcMachineList(), localFleetSettings(), localRegistry(), findFleetHome()]);
    if (ml) D.machines = machineStates(ml);
    D.localList = localList;
    D.home = homeFleet(settings?.plan_home_sector, ml ? D.machines : null, planHomeFleetNow());
    if (TR.t0 && !TR.fast) {
      TR.fast = true;
      traceProjects(`fast reads +${Date.now() - TR.t0} ms: machines ${ml ? [...D.machines].map(([n, m]) => `${n} ${m.reach}${m.hosted ? " (container)" : ""}`).join(", ") : "NOT READ"} · plan home ${D.home ?? "none"} (setting ${settings ? settings.plan_home_sector ?? "unset" : "NOT READ"}) · this machine's registry ${localList.length} · fleet home ${fh}`);
    }
    publish(onPartial);
    // Task P26.SS4.SH1.T2: with the live store every copy, its plan, its reports and its decisions are memory reads: no plan
    // file is read on another machine, no `status` or `bearings` is asked of one, and no registry is listed.
    if (liveUsable()) {
      P.liveRev = liveRevNow();
      await slow;
      await liveFill();
      await publish(onPartial, true);
      return P;
    }
    // Each project's plan as soon as its copies are known (this machine's copy is read at once; the mod runtime has
    // no timers to wait on the home with). A project read from another copy is read again from the plan home's once
    // the home's registry names it (under a second), so the card ends on the one plan, not an older copy.
    const fromHome = new Map(); // project key -> whether its plan was read with the home's copy known
    const readPlans = () => {
      const byKey = new Map();
      for (const c of copiesNow()) {
        const k = projectKey(c.name);
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(c);
      }
      const homeKnown = (cs) => !D.home || cs.some((c) => c.fleet === D.home);
      return [...byKey].filter(([k, cs]) => !fromHome.has(k) || (!fromHome.get(k) && homeKnown(cs))).map(([k, cs]) => {
        fromHome.set(k, homeKnown(cs));
        return readPlan(k, cs).then(() => publish(onPartial));
      });
    };
    const machinesDone = new Set();
    const readMachines = () => {
      const fleets = [...new Set(copiesNow().filter((c) => !hostedCopy(c)).map((c) => c.fleet))].filter((f) => !machinesDone.has(f));
      for (const f of fleets) machinesDone.add(f);
      return fleets.map((f) => readMachine(f, onPartial));
    };
    const plans = readPlans();
    const reports = readMachines();
    // Each registry as it answers, and at once the plans and reports of the projects it adds: one machine that is
    // slow or still connecting (the ROG on a core just started) never holds up another's projects.
    const more = [];
    const added = () => {
      const ps = readPlans();
      more.push(...ps, ...readMachines());
      // Saved once the plans are in: a machine's decisions (about 9 s on the PC) are not waited for.
      return Promise.all(ps).then(() => publish(onPartial, true));
    };
    // The plan home's registry: every project, though this machine holds no copy of it (under a second).
    const homeRead = D.home && D.home !== "local" && !offlineFleet(D.home)
      ? fleetctlNow(D.home, ["spacedock", "ls"], { json: true }, 8000).then((r) => {
        if (r?.ok && Array.isArray(r.json)) D.homeList = r.json.filter((s) => s && s.name && s.path);
        if (TR.t0 && !TR.homeRead) {
          TR.homeRead = true;
          traceProjects(`plan home's registry +${Date.now() - TR.t0} ms: ${r?.ok ? `${D.homeList.length} projects` : `NOT READ (${String(r?.err ?? "").split(/\r?\n/)[0]})`}`);
        }
        return added();
      })
      : Promise.resolve();
    // Every other real machine's registry herdr-core reaches (each under a second): a project only another machine
    // holds (the Mac's own, seen from the PC) is on the page without waiting for the full listing. Test containers
    // and offline machines are not asked.
    const others = [...D.machines].filter(([n, m]) => n !== D.home && m.reach !== "offline" && !m.hosted).map(([n]) => n);
    const othersRead = others.map((f) => fleetctlNow(f, ["spacedock", "ls"], { json: true }, 8000).then((r) => {
      if (r?.ok && Array.isArray(r.json)) D.remoteLists.set(f, r.json.filter((s) => s && s.name && s.path));
      return added();
    }));
    await Promise.all([...plans, homeRead, ...othersRead]);
    await Promise.all(more);
    publish(onPartial, true);
    // A project or machine the full listing adds (another machine's only) is read when the listing is in; the
    // listing never holds up the rest.
    slow.then(() => Promise.all([...readPlans(), ...readMachines()])).then(() => publish(onPartial, true), () => {});
    await Promise.all([...reports, ...readMachines()]);
    await publish(onPartial, true);
  } finally {
    P.busy = 0;
    P.at = P.retry ? Date.now() - REFRESH_MS + RETRY_MS : Date.now();
  }
  return P;
}

// The full fleet listing and each copy's snapshot: the isolated copies and the Commanders live on each Task. These
// wait on `screen fleet` (20 s and more), so they only add to cards already drawn.
async function loadSlow(onPartial) {
  if (P.slowBusy && Date.now() - P.slowBusy < BUSY_STALE * 2) return;
  P.slowBusy = Date.now();
  try {
    const list = (await listProjects()).filter((p) => p && !p.loose && !p.missing);
    // A window just opened lists no spacedock until its first fleet read is in: that is not "no projects". While
    // the list could not be read the page says so and reads again shortly; an empty list it believes only after
    // a few reads, and never while the registries or the saved page name projects.
    if (!list.length && !demo() && !copiesNow().length) {
      const errs = spacedockListErrors();
      P.listNote = errs.length ? `The list of projects is not in yet (${errs.map((e) => `${e.local ? "this machine" : e.label}: ${e.err}`).join("; ")}); the page reads it again shortly.` : null;
      if (errs.length || (P.empty = (P.empty ?? 0) + 1) <= EMPTY_TRIES) { P.retry = true; return; }
    }
    P.empty = 0;
    P.listNote = null;
    P.retry = false;
    if (list.length) D.listed = list;
    await publish(onPartial);
    // A test container is asked nothing over its connection; from the live values it is a memory read like every other. Left out
    // there, a project it holds had no Commander at work and no word on its plan (task P30.SS2.SH2.T1).
    await Promise.all(list.filter((p) => demo() || liveUsable() || !hostedCopy(p)).map(async (p) => {
      const [full, snap] = await Promise.all([loadProject(p.slug).catch(() => null), demo() ? true : spacedockData(p).then(Boolean, () => false)]);
      D.fulls.set(p.slug, { full, have: snap });
      await publish(onPartial);
    }));
  } finally {
    P.slowBusy = 0;
  }
}

/** Whether a read behind the page failed: then no nought and no "none" is said (the rule of mailbox.js). */
const notAllRead = () => Boolean(P.errors?.length || P.listNote);
/** The header's line: how many projects wait on the Fleet Admiral, work, wait or sit idle. */
export function projectsHeader() {
  const c = (P.rows ? cardsNow() : P).counts;
  if (!c) return "Every project: its progress, what is next and what it waits on";
  const parts = [];
  if (c.admiral) parts.push(`${c.admiral} waiting on you`);
  if (c.working) parts.push(`${c.working} with a Commander working`);
  if (c.waiting) parts.push(`${c.waiting} waiting`);
  if (c.idle) parts.push(`${c.idle} idle`);
  if (c.unread) parts.push(`${c.unread} still being read`);
  return c.total ? `${projectsWord(c.total)}: ${parts.join(" · ")}` : notAllRead() ? "Which projects there are is not known" : "No projects";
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
const more = (t, n) => line(`and ${n} more: open the project to see them`, t.dim).text_size(T.text.xs);

// The machines holding a copy: each real machine on its own line with its state (offline, its reports read or not);
// the test containers on one line, an offline one named.
export function machineLines(t, id, r) {
  const rows = Array.isArray(r.machines) ? r.machines.filter((m) => m?.machine) : [];
  const real = rows.filter((m) => !m.hosted);
  const boxes = rows.filter((m) => m.hosted);
  // With the store away a machine that is not heard from is not known, not offline (task P30.SS2.SH3.T5).
  const away = (m) => m.reach === "offline" && liveDown() && !offBefore(m.machine);
  const word = (m) => (away(m) ? "not known while the live store is away" : m.reach ? REACH_WORDS[m.reach] ?? m.reach : "");
  const color = (m) => (away(m) ? t.dim : m.reach === "offline" ? BAD : m.reach === "failed" ? WARN : m.reach === "in" ? OK : t.dim);
  const lines = real.map((m, i) => h_flex().id(`${id}-m-${i}`).gap(T.sp.md).items_center()
    .child(div().flex_none().size(T.dot).rounded_full().bg(color(m)))
    .child(div().flex_none().text_size(T.text.xs).font_medium().child(m.machine))
    .when(Boolean(word(m)), (e) => e.child(wrapText(t, word(m), { color: color(m), size: T.text.xs }).flex_1())));
  if (boxes.length) {
    const off = boxes.filter((m) => m.reach === "offline" && !away(m)).map((m) => m.machine);
    const unknown = boxes.filter(away).map((m) => m.machine);
    const notes = [off.length ? `offline: ${off.join(", ")}` : "", unknown.length ? `not known: ${unknown.join(", ")}` : ""].filter(Boolean).join("; ");
    lines.push(wrapText(t, `Test containers: ${boxes.map((m) => m.machine).join(", ")}${notes ? ` (${notes})` : ""}`, { color: t.dim, size: T.text.xs }).id(`${id}-boxes`));
  }
  return lines;
}

/**
 * What a project lacks of an approved spec and a real breakdown (task P30.SS1.SH1.T40), in fleetctl's own words: amber
 * while its build Tasks wait for it, a quiet line where the project goes on. Drawn on its card and on its Overview.
 */
export function planGateLine(t, id, gate) {
  const g = planGateText(gate);
  return h_flex().id(id).gap(T.sp.md).items_start()
    .child(div().flex_none().pt(T.sp.xxs).child(badge(g.tag, g.held ? WARN : "#8a8f98")))
    .child(wrapText(t, g.text, { color: g.held ? t.foreground : t.muted }).flex_1());
}

// A card's plain line. Its size, colour and wrapping are the card's own, set there once: a draw's time goes with the
// calls on its elements, and each line set all of them again (task P30.SS2.SH2.T5). A line stacked in a column needs no
// min_w(0); one beside others in a row asks for it itself.
const line = (text, color, weight) => {
  let el = div().child(String(text));
  if (color) el = el.text_color(color);
  return weight === "medium" ? el.font_medium() : el;
};

function projectCard(ws, t, r, cx) {
  const id = `mp-pj-${safe(r.key)}`;
  const color = STATE_COLOR[r.state] ?? INFO;
  // Nothing found in what is read of its plan so far is not "Idle": it is not known yet (task P30.SS1.SH1.T60).
  const unread = r.pending || r.part;
  const unknown = unread && r.state === "idle";
  const asks = r.admiral.length > 0;
  const head = h_flex().gap(T.sp.md).items_center()
    .child(div().flex_none().size(T.dot + 2).rounded_full().bg(color))
    .child(div().min_w(0).text_size(T.text.lg).font_semibold().child(r.name))
    .when(Boolean(r.machine), (e) => e.child(badge(`on ${r.machine}`, "#8a8f98")))
    .child(div().flex_1())
    .child(badge(unknown ? "Reading…" : STATE_WORDS[r.state], color))
    // A card drawn from what the page saved last says when that was, until its plan is read again.
    .when(Boolean(r.asOf || r.planOld), (e) => e.child(div().id(`${id}-asof`).flex_none().text_size(T.text.xs).text_color(WARN).child(r.asOf ? asOfText(r.asOf) : r.planOld)))
    .when(!unread, (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`changed ${ago(r.changedAt)}`)));

  const prog = h_flex().gap(T.sp.xl).items_center()
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child("All Tasks"))
        .child(div().flex_1())
        .child(div().id(`${id}-progress`).font_medium().child(r.pending || r.part ? "counting…" : `${r.progress.done} of ${r.progress.total} done · ${r.progress.pct}%`)))
      .child(bar(t, r.part ? 0 : r.progress.pct, OK)))
    .child(v_flex().flex_1().min_w(0).gap(T.sp.xs)
      .child(h_flex().gap(T.sp.md).items_start()
        .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child(DEFAULT_LABELS.sprint))
        .child(wrapText(t, r.ship ? r.ship.title : unread ? "counting…" : `No ${DEFAULT_LABELS.sprint} with tasks left`, { color: r.ship ? t.foreground : t.dim, size: T.text.xs }).flex_1())
        .when(Boolean(r.ship), (e) => e.child(div().flex_none().font_medium().child(r.part ? "counting…" : `${r.ship.done} of ${r.ship.total}`))))
      .child(bar(t, r.part ? 0 : r.ship?.pct ?? 0, INFO)));

  // Until its plan is read nothing about it is known: the card says so instead of "Idle".
  const parts = [head, line(r.pending || unknown ? "Reading its plan file…" : r.headline, r.pending || unknown ? t.dim : t.muted), prog];
  const run = projectRunLine(ws, t, r, cx);
  if (run) parts.push(run);
  if (r.error) parts.push(line(r.error, BAD));
  else if (r.noPlan) parts.push(line("No plan yet: nothing to count.", t.dim));
  if (r.planGate) parts.push(planGateLine(t, `${id}-plan`, r.planGate));

  if (asks) {
    parts.push(v_flex().id(`${id}-you`).gap(T.sp.sm).px(T.pad.card).py(T.sp.md).rounded(T.r.ctrl).bg(`${WARN}1a`).border_1().border_color(WARN)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(iconEl("alert", WARN, 14))
        .child(div().text_size(T.text.sm).font_semibold().text_color(WARN).child("Waiting on you"))
        .child(div().flex_1())
        .when(r.admiral.length > 0, (e) => e.child(div().id(`${id}-dec`).flex_none().cursor_pointer().text_size(T.text.xs).font_medium().text_color(t.accent)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); openDecisions(); })
          .child("Open Decisions"))))
      .children(r.admiral.map((a, i) => h_flex().id(`${id}-you-${i}`).gap(T.sp.md).items_start()
        .child(div().flex_none().pt(T.sp.xxs).child(badge(a.kind === "blocked" ? "Blocked" : "Decision", WARN)))
        .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
          .child(line(a.text, null, "medium"))
          .when(Boolean(a.title && a.title !== a.text), (e) => e.child(wrapText(t, a.kind === "blocked" ? a.title : `for ${a.title}`,{ color: t.dim, size: T.text.xs })))))));
  }
  // A saved card keeps only the first items of each list; it still counts them all.
  const nWorking = r.counts?.working ?? r.working.length;
  const nOther = r.counts?.other ?? r.other.length;
  if (r.working.length) {
    const shown = r.working.slice(0, LIST_MAX);
    parts.push(group(t, `${id}-work`, "Working on", OK, [
      ...shown.map((w) => line(w.title)),
      ...(nWorking > shown.length ? [more(t, nWorking - shown.length)] : []),
    ]));
  }
  if (r.other.length) {
    const shown = r.other.slice(0, LIST_MAX);
    parts.push(group(t, `${id}-wait`, "Waiting on", INFO, [
      ...shown.map((o) => v_flex().gap(T.sp.xxs).child(line(o.title, null, "medium")).child(line(o.text, t.muted))),
      ...(nOther > shown.length ? [more(t, nOther - shown.length)] : []),
    ]));
  }
  const nextLine = r.next
    ? h_flex().gap(T.sp.md).items_start().child(line(r.next.title).min_w(0).flex_1()).when(r.next.priority !== "normal", (e) => e.child(badge(PRIO[r.next.priority]?.[0] ?? r.next.priority, PRIO[r.next.priority]?.[1] ?? INFO)))
    : line(r.blockedByOthers ? `Nothing ready: ${r.blockedByOthers} Task${r.blockedByOthers === 1 ? " waits" : "s wait"} for other Tasks to finish` : "Nothing ready to start", t.dim);
  if (!r.noPlan && !r.error && !unread) parts.push(group(t, `${id}-next`, "Next", t.muted, [nextLine]));
  // Each machine holding a copy, with its state; the copies on other machines and containers fold under this card
  // (tasks P10.SS1.SH1.T175 and T183).
  const ml = machineLines(t, id, r);
  if (ml.length) parts.push(group(t, `${id}-machines`, "Machines", t.muted, ml));
  const controls = projectControls(ws, t, r, cx);
  if (controls) parts.push(controls);

  return card(t, id).px(T.pad.cardRoomy).py(T.pad.card).gap(T.sp.lg).cursor_pointer()
    .text_size(T.text.sm).text_color(t.foreground).whitespace_normal()
    .when(asks, (e) => e.border_color(WARN))
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { openProject(r.slug); cx.notify(); })
    .children(parts);
}

function countsStrip(t, c) {
  const cell = (key, n, label, color) => h_flex().id(`mp-pj-n-${key}`).flex_1().min_w(0).gap(T.sp.md).items_center().px(T.pad.card).py(T.sp.md).rounded(T.r.panel)
    .bg(t.surface).border_1().border_color(key === "admiral" && n ? WARN : t.border)
    .child(div().text_size(T.text.xl).font_semibold().text_color(n ? color : t.dim).child(c.unread ? (n ? `${n}+` : "…") : n || !notAllRead() ? String(n) : "–"))
    .child(wrapText(t, label, { color: t.muted }));
  return h_flex().id("mp-pj-counts").gap(T.sp.lg).items_stretch()
    .child(cell("admiral", c.admiral, `waiting on you${c.asks ? ` (${c.asks} item${c.asks === 1 ? "" : "s"})` : ""}`, WARN))
    .child(cell("working", c.working, `with a Commander working`, OK))
    .child(cell("waiting", c.waiting, "waiting on something else", INFO))
    .child(cell("idle", c.idle, "idle", "#8a8f98"));
}

// Only the cards near the part on screen are made (task P30.SS2.SH1.T11): 27 of them took 7,474 calls, about three times what a
// draw has. A card is as high as its words, so each says its height once it is laid out; one not made yet counts as high as the
// others are on average. A height that was not the one counted with draws the page again.
const CARD_HIGH = 300;
const CARDS_TOP = 90; // the counts above the first card; a little off does no harm (planeditview.js MORE_PX)
function cardsNear(ws, t, rows, cx) {
  const part = drawnPart(ws), width = ws?.contentW?.() ?? 0;
  if (!part) return rows.map((r) => projectCard(ws, t, r, cx));
  if (P.high?.width !== width) P.high = { width, by: new Map() };
  const by = P.high.by, known = rows.map((r) => by.get(r.key)).filter(Boolean);
  const guess = known.length ? Math.round(known.reduce((n, h) => n + h, 0) / known.length) : CARD_HIGH;
  const els = [];
  let y = CARDS_TOP, room = 0;
  const close = () => { if (room) els.push(div().id(`mp-pj-room-${els.length}`).flex_none().h(room - T.sp.lg)); room = 0; };
  for (const r of rows) {
    const high = by.get(r.key) ?? guess;
    if (y + high < part.top || y > part.bottom) room += high + T.sp.lg;
    else {
      close();
      els.push(projectCard(ws, t, r, cx).flex_none().on_size_change((size, cx) => {
        const h = Math.round(size.height / (settings().zoom || 1));
        by.set(r.key, h);
        if (Math.abs(h - high) > 1) cx?.notify?.();
      }));
    }
    y += high + T.sp.lg;
  }
  close();
  return els;
}

// This machine's registry is a file, no live value: a project registered here moves no revision, and the open page never
// showed its card (task P36.SS12.SH1.T2). While the page is drawn the file is looked at every REFRESH_MS.
function watchRegistry(cx) {
  if (P.watching && Date.now() - P.watching < REFRESH_MS * 2) return; // a mod reload strands a timer
  P.watching = Date.now();
  try {
    cx.timer.after(REFRESH_MS, (cx) => cx.spawn(async (cx) => {
      try { if (JSON.stringify(await localRegistry()) !== JSON.stringify(D.localList)) P.at = 0; } catch {}
      P.watching = 0;
      cx.notify(); // drawn again: read anew when the list changed, and the next look is set
    }));
  } catch { P.watching = 0; }
}

export function projectsView(ws, t, cx) {
  TR.t0 ||= Date.now();
  // Read again when the answer is old; the summaries are worked out in that task, never here.
  // Task P26.SS4.SH1.T2: from the live values the page is read again when a value changed (a memory read, at most once a
  // second), so a change on another machine shows within a second or two; otherwise every REFRESH_MS as before.
  const live = liveUsable();
  if (live && P.at) watchRegistry(cx);
  const due =live ? !P.at || (P.liveRev !== liveRevNow() && Date.now() - P.at > 1000) : Date.now() - P.at > REFRESH_MS;
  // Task P10.SS1.SH1.T222: no read until the window knows whether a store is joined (see tasksview.js).
  // Nor before the projects are built from the copy: the saved cards stand meanwhile (task P30.SS2.SH2.T4).
  const waiting = liveWaiting() || Boolean(livePageUnread());
  if (waiting) { try { cx.timer.after(liveWaiting() ? 40 : 500, (cx2) => { try { cx2.notify(); } catch {} }); } catch {} }
  // Who runs is known at once: the cards are worked out again from what is read, never after the slow reads below (task
  // P30.SS1.SH1.T63: a card said "Working on" a Task whose Commander had ended half a minute before).
  const sign = live && !waiting ? crewSign() : P.crew;
  // Kept as seen only once it was worked out from: a Commander listed before any copy was read was forgotten, and the page
  // said 1 works where 2 did (task P30.SS2.SH3.T1).
  if (P.crew !== sign && P.rows && D.fulls.size) { P.crew = sign; cx.spawn(async (cx) => { await publish(() => cx.notify()); cx.notify(); }); }
  if (due && !waiting && !(P.busy && Date.now() - P.busy < BUSY_STALE)) {
    cx.spawn(async (cx) => {
      try { await loadProjectsPage(() => cx.notify()); } catch {}
      cx.notify();
      // The page draws only when told to: the next read is due then, so it is told to draw again then.
      // From the live values the connection redraws the window on every change: no timer, unless a retry is due.
      if (!live || P.retry) try { cx.timer.after(P.retry ? RETRY_MS : REFRESH_MS + 100, (cx) => cx.notify()); } catch {}
    });
  } else if (live && P.at && P.liveRev !== liveRevNow() && !P.wake) {
    // A change came less than a second after the last read: draw once more when the second is over.
    P.wake = true;
    try { cx.timer.after(1020 - (Date.now() - P.at), (cx) => { P.wake = false; cx.notify(); }); } catch { P.wake = false; }
  }
  // The first frame: the cards saved last, each marked "as of", while the plans are read.
  // Drawn as saved: nothing is worked out here.
  if (!P.rows && savedNow()?.rows?.length) {
    P.rows = savedNow().rows;
    P.counts = pageCounts(P.rows);
  }
  if (P.rows && !TR.first) {
    TR.first = true;
    traceProjects(`first cards n=${P.rows.length} +${Date.now() - TR.t0} ms after the page's first draw: ${cardsLine(P.rows)}`);
  }
  if (!P.rows) {
    return v_flex().id("mp-pj").gap(T.sp.xl)
      .when(Boolean(P.listNote), (e) => e.child(wrapText(t, P.listNote, { color: t.dim }).id("mp-pj-listnote")))
      .child(card(t, "mp-pj-loading").child(skeleton(t, 6)));
  }
  const cards = cardsNow();
  const notes = P.errors.map((e, i) => wrapText(t, e, { color: WARN }).id(`mp-pj-err-${i}`));
  if (demo()) notes.push(wrapText(t, "Demo mode: sample projects.", { color: t.dim }));
  const top = projectBar(ws, t, cx);
  const coming = runOnlyCards(ws, t, cards.rows, cx); // a project being made has a card before it is listed
  return v_flex().id("mp-pj").gap(T.sp.xl)
    .when(Boolean(top), (e) => e.child(top))
    .child(countsStrip(t, cards.counts))
    .children(notes)
    .children(coming)
    .child(cards.rows.length || coming.length ? v_flex().id("mp-pj-list").gap(T.sp.lg).children(cardsNear(ws, t, cards.rows, cx))
      : card(t, "mp-pj-none").child(empty(t, notAllRead() ? "Whether any project is registered is not known: not every read worked." : emptyProjectsText("No projects registered on any Sector this machine knows. Commission one to see it here."))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectsview.js";
import { DEFAULT_LABELS } from "./planmodel.js";
import { registerMod } from "./modreg.js";
registerMod("projectsview", SELF_MOD);
