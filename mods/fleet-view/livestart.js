// Starts the window's local copy and its fill (task P26.SS3.SH1.T1; rebuilt by task P30.SS1.SH1.T13, rebuild stage 2) with
// what the Herdr window gives: its websocket module, its timers, fleetctl for the password and the rename of
// live/last.json, and its file calls. The copy is localcopy.js; the store protocol is livestore.js; the values are lib.js's
// liveValues(). Started by the status role (main.js); a watchdog in the side column starts it again when it stalls.
//
// The owner's order of 23 Dec 12:16: only the page on screen is loaded, only for the project in view (pagereads.js). Order at
// open: that page's cache first (pagecache.js), from the fleet home remembered from the last run (no program, no network),
// then the fill: the live store asked for that page's changes, only where `fleetctl livestore join` has run. Opening
// another page does the same for that page.
import { WebSocket } from "websocket";
import { setShared, shared, appHome } from "herdr";
import { readTextFile, writeTextFile, fleetHome, fleetctlNow, dropAskedRuns, pause, readSecretValue, claimJob, liveValues, liveState, setLiveState, setLiveWho, liveHere, liveHomeName, setLivePending, setLiveRetry, liveWaiting, holdPageCache, setLivePages, projectCopy, panelProject, panelTicket, mateChatProject, view, liveUsable, wasteListWanted, setLivePoll, setLiveStepper, setLiveOwn, ownCurrent, silentNow, liveProjectsBuilt, projectsBuildWanted, projectsBuildLost, runProjectsBuild, liveProjectsNow, copyChanged, crewBrief, setSharedIf, demo, liveDownNote, centerShown } from "./lib.js";
import { held, liveNewest } from "./lib.js";
import { createLiveClient, parseJoin, joinNow, proofWindowRefusal, PROBE_EVERY_MS, POLL_EVERY_MS, POLL_DOWN_MS, POLL_LIMIT_MS } from "./livestore.js";
import { buildPace, COPY_HOME_KEY, copyDir, createFill, createRedraw, fillStuck, newsOnly } from "./localcopy.js";
import { createPages, createSaves } from "./pagecache.js";
import { TOGETHER_MS, allDrawn, drawAnew, drawPace, drawsOpen, flushNotes, noteLater } from "./drawpace.js";
import { liveSync } from "./decisions.js";
import { OWN_EVERY_MS, createOwnRead, ownNews, storeCaughtUp } from "./ownread.js";
import { readsProject } from "./pagereads.js";
import { artifactKey, artifactPlan, artifactTrees, letArtifactsGo, letListGo } from "./artifacts.js";
import { letPlansGo } from "./planview.js";
import { letChatGo } from "./chat.js";
import { forgetPlans, planCtx } from "./planedit.js";
import { lendPlanReader } from "./plantree.js";

export const SECRET_WINDOW = "livestore-window";
// Task P26.SS4.SH1.T1: `fleetctl bearings` also settles this machine's holds (a blocked task gets its decision, a worker's
// needs-decision report and a pending approval become holds). The Decisions page used to start it on every read; it reads
// memory now, so this machine's own settles run from here, at most once a minute, off any page draw.
export const SETTLE_EVERY_MS = 60000;
/** The watchdog starts a stalled fill again at most this often. */
export const RESTART_EVERY_MS = 60000;
/** How often the projects are built, and the window drawn, while a plan is read and nothing new of it is whole (task P30.SS1.SH1.T60). */
const READING_BUILD_MS = 2500;
/** A change that the projects are built from is drawn when they are built, and after this long where the build is not done (ms). */
export const OWED_MS = 1000;
// Task P30.SS1.SH1.T32: how long a store that is back is asked often, until it holds what this machine's records say; after
// that (this machine's watcher does not run) its records are read at the slow pace, and the store at its usual one.
const CATCH_UP_FOR_MS = 180000;
// Task P10.SS1.SH1.T230: while the store is back, the plan's reads are asked every 2 s (not every 10 s): the plan read cut
// short by a drop needs several polls, and at 10 s apart it took about 40 s after the store was back.
const CATCH_UP_EVERY_MS = 2000;
const OWN_SLOW_MS = 30000;
/** How long the readers of a plan under Artifacts go on with the password one of them was given (ms). */
const PLAN_PASSWORD_MS = 300000;

/** This machine's plan home as a name in the store's keys: this machine's own when it is the home, else the home's fleet. */
export function planHomeName(json, here) {
  if (!json || typeof json !== "object") return null;
  if (json.here === true) return here;
  const n = typeof json.fleet === "string" && json.fleet ? json.fleet : typeof json.home === "string" ? json.home : "";
  return n ? n.replace(/\.local$/i, "") : null;
}

// The fleet home as fleetctl names it (a FLEET_HOME override included), asked once at start and remembered for the next
// open (COPY_HOME_KEY): the window's own fleetHome() only knows it after the first fleet-wide read.
let HOME = null;
/** How long an answer is waited for before the same is asked again (ms), and how often it is asked. */
export const ASK_AGAIN_MS = 4000;
const ASKS = 5;
/**
 * Task P30.SS1.SH1.T62: the answer to `ask()`, asked again when none comes: a program whose view a layout switch dropped never
 * answers, and what waited for it stood still for good. The first answer counts, so a slow computer's is not lost.
 */
export async function askedAgain(ask, sleep, forget = dropAskedRuns) {
  const asked = [], none = {};
  for (let i = 0; i < ASKS; i++) {
    if (i) forget();
    asked.push(ask());
    const r = await Promise.race([...asked, sleep(ASK_AGAIN_MS).then(() => none)]);
    if (r !== none) return r;
  }
  return null;
}
export async function liveHome(sleep = pause) {
  if (HOME) return HOME;
  const r = await askedAgain(() => fleetctlNow("local", ["fleet", "home"], { json: true }, 20000).catch(() => null), sleep);
  const h = typeof r?.json?.home === "string" && r.json.home ? r.json.home.replace(/\\/g, "/") : null;
  // No answer (a slow PC) says nothing: the remembered home stands, and it is asked again the next time.
  if (h) HOME = h;
  return h ?? rememberedHome() ?? fleetHome();
}
/** The home for the saved files: the remembered one until fleetctl has said it, so a save never waits for a program. */
export const savedHome = async () => HOME ?? rememberedHome() ?? liveHome();
/** A test's own fleet home: the one an earlier test file was told is forgotten. */
export function forgetHomeForTest() { HOME = null; }
const rememberedHome = () => { try { const h = shared(COPY_HOME_KEY); return typeof h === "string" && h ? h : null; } catch { return null; } };
export function lastJsonPath() { return `${HOME ?? rememberedHome() ?? fleetHome()}/live/last.json`; }

/** Task options for work that outlives every view. */
const FREE = { owner: null };
const FILL = (globalThis.__fvFill ??= { fill: null, startedAt: 0, restarts: 0 }); // client, alive, beat: see linkOverdue
/** How long the loop that builds the spacedocks may be silent before another takes over (ms). */
export const BUILD_SILENT_MS = 5000;
/**
 * Task P30.SS1.SH1.T62: builds the spacedocks whenever one is `wanted`. The runtime ends a task whose slice runs over its
 * limit, with nothing to catch: on a busy PC the loop ended so, and the window then listed 1 project of 14 for good, saying
 * "Live". So a second task looks whether the loop still runs, and starts another where it does not.
 */
export function keepBuilding({ spawn, sleep, alive, wanted, build, lost, now = Date.now }) {
  let turn = 0, beat = now();
  const start = () => {
    const mine = ++turn;
    beat = now();
    spawn(async () => {
      for (;;) {
        await sleep(wanted() ? 1 : 100);
        if (!alive() || mine !== turn) return;
        beat = now();
        if (wanted()) await build(async (ms) => {
          await sleep(ms);
          // It was only silent (the PC slept) and another took over: it ends here, in a wait that never does, so that two
          // builds never write the same list. An error thrown here would still run what the build does when it fails.
          if (!alive() || mine !== turn) await new Promise(() => {});
          beat = now();
        });
      }
    });
  };
  start();
  spawn(async () => {
    for (;;) {
      await sleep(1000);
      if (!alive()) return;
      if (now() - beat > BUILD_SILENT_MS) { lost(); start(); }
    }
  });
}
/** How often the window looks whether an agent started or ended, and how long after one the store is asked (ms). */
export const CREW_EVERY_MS = 1000;
export const CREW_ASK_MS = [2000, 6000];
/**
 * Looks at the crew every second until `alive()` is false: a change redraws the window, one that starts or ends asks the store
 * again after each of CREW_ASK_MS, and shared "mp.crew" says what every place shows.
 */
export async function watchCrew({ sleep, alive, redraw, ask, brief = crewBrief, now = Date.now }) {
  let was = null, due = [];
  for (;;) {
    await sleep(CREW_EVERY_MS);
    if (!alive()) return;
    const is = brief();
    if (!is) continue;
    if (was && is.all !== was.all) redraw();
    if (was && is.who !== was.who) due = CREW_ASK_MS.map((ms) => now() + ms);
    was = is;
    setSharedIf("mp.crew", is.said);
    if (due.length && now() >= due[0]) { due.shift(); ask(); }
  }
}
/** How often the window looks whether another page or project was opened (ms). */
export const VIEW_EVERY_MS = 100;

/** A page left for longer than this gives its plan back: not one passed by, or left for a look at a terminal (ms). */
export const LET_GO_MS = 5000;
const LET_GO_AGAIN_MS = 500;
const OWED = { gone: false }; // values went, and what was made of them was not given back yet (letGo `soon`)
/**
 * Task P31.SS1.SH1.T13: a read of a page that never came back, or anything else the app does not free, holds the project it was
 * given for good, and a large plan's whole build with it: 11 to 16 MiB. Which one it is differs from window to window, so the
 * projects of the builds before are given what the newest build says of them. Whoever holds one holds the plan as it is now.
 * Task P31.SS1.SH1.T40: every build is noted, those in the middle of a visit too, and a project stays noted for as long as anybody
 * holds it. Renewed once and then forgotten, it held the build of that moment for good: one more with each plan opened and left.
 */
let BUILDS = []; // the projects of every build that somebody still holds, held weakly
const NOTED = new WeakSet();
/** At this many notes the ones nobody holds any more go: a window that stands on one page all day releases no plan. */
const NOTES_MOST = 500;
function noteBuilds() {
  if (BUILDS.length > NOTES_MOST) BUILDS = BUILDS.filter((r) => r.deref() !== undefined);
  for (const x of liveProjectsNow()) {
    const p = liveNewest(x);
    if (!NOTED.has(p)) { NOTED.add(p); BUILDS.push(new WeakRef(p)); }
  }
}
function renewBuilds() {
  BUILDS = BUILDS.filter((r) => {
    const p = r.deref(), now = p && liveNewest(p);
    if (now && now !== p) Object.assign(p, now);
    return p !== undefined;
  });
}
/** Builds the projects, and notes them: what the window's own loop runs (keepBuilding). Whether it built. */
export async function buildNoted(sleep) {
  const built = await runProjectsBuild(sleep);
  if (built) noteBuilds();
  return built;
}
/** The last plan that was left stays this long, so that coming back to it draws its rows at once (ms). */
export const KEEP_PLAN_MS = 120000;
/** A plan of more items than this is a large one: a kept plan goes before it is read. */
export const LARGE_PLAN = 500;
/**
 * Task P31.SS1.SH1.T15: which plan is kept: { name, slug, until }, or null. `look(now)` is asked at every look at the screen, and says
 * whether one was kept until now and another large plan is about to be read: then it goes first, so that two never stand side by side.
 */
export function createKeeper({ pages, slug = () => (centerShown() === "mp-view" && view()?.kind === "project" ? view().slug : null) }) {
  let on = null, kept = null;
  return {
    kept: () => kept,
    /** Whether the kept one's time ran out at this look: it goes now. */
    over(now) { if (!kept || now < kept.until) return false; kept = null; return true; },
    look(now) {
      const name = pages.current(), plan = pages.planShown(), had = kept;
      if (on?.plan && on.name !== name) kept = { name: on.name, slug: on.slug ?? (had?.name === on.name ? had.slug : null), until: now + KEEP_PLAN_MS };
      const at = { name, plan: plan != null, slug: slug() ?? (on?.name === name ? on.slug : had?.name === name ? had.slug : null) };
      const came = on?.name !== name;
      on = at;
      if (kept?.name === name) kept = null;
      if (!kept || !came || plan == null || plan <= LARGE_PLAN) return false;
      kept = null;
      return true;
    },
  };
}
/**
 * Task P30.SS2.SH2.T9: the page on screen as its data goes. The terminals hide every page.
 * Task P31.SS1.SH1.T37: a project's plan under Artifacts is no page of that project any more. As one it took the whole plan
 * into the window's values, every item with its details; it reads its plan level by level beside them (plantree.js).
 */
export function pageShown() {
  return centerShown() !== "mp-view" ? { kind: "terminals" } : view();
}
/** The project that page shows, and whose copy of it. */
export const copyShown = () => (centerShown() === "mp-view" && view()?.kind === "artifacts" && artifactPlan()) || projectCopy();
/**
 * Gives back what no page or panel in view needs: the values (pagecache.js letGo), and once the projects are built without
 * them, what the pages that are left had made of them. Resolves as pages.letGo. `kept`: the plan left a moment ago (createKeeper), which
 * stays. `soon`: another large plan waits to be read, so the build is not waited for; what else is held goes the next time.
 */
export async function letGo(pages, sleep, redraw, { kept = null, soon = false } = {}) {
  noteBuilds();
  let gone = await pages.letGo(kept?.name ?? null);
  if (gone === null) return null;
  noteBuilds(); // one may have ended while the page was saved
  gone ||= OWED.gone;
  OWED.gone = soon && gone;
  if (gone && soon) { copyChanged(); liveProjectsNow(); } else if (gone) {
    // The build that begins from here on: one on its way may have read some of what went.
    const from = Date.now(), fresh = () => { const b = liveProjectsBuilt(); return b != null && b.at - b.ms >= from; };
    copyChanged(); liveProjectsNow();
    for (let i = 0; i < 100 && !fresh(); i++) await sleep(50);
    if (fresh()) renewBuilds();
  }
  const shown = pageShown()?.kind, artifacts = view()?.kind === "artifacts" && centerShown() === "mp-view";
  const again = !(artifacts ? letListGo(gone) : letArtifactsGo());
  const open = !artifacts && shown === "project" ? view().slug : null;
  letPlansGo(open, artifacts ? artifactTrees() : undefined, kept?.slug ?? null);
  forgetPlans(artifacts ? artifactKey() : open ? planCtx(liveNewest({ slug: open }))?.key : null);
  if (gone) { letChatGo(); drawAnew(); redraw(); }
  return again ? null : gone;
}

// The start's steps, with their time, in shared "mp.copyTrace" (the last 30): what a proof reads to see how the open went.
const TRACE = (globalThis.__fvCopyTrace ??= []);
function trace(step) {
  TRACE.push(`${new Date().toISOString().slice(11, 23)} ${step}`);
  while (TRACE.length > 30) TRACE.shift();
  noteLater("mp.copyTrace", [...TRACE]);
}

/** The fill's state for the status bar and the proof: { store: { phase, error, okAt, ... } }, or null. */
export const fillState = () => FILL.fill?.state() ?? null;

/** The link's own limit is 30 s of silence (livestore.js SILENT_WAITS); past this much more, its timer was lost. */
export const LINK_OVER_MS = 40000;
/**
 * Task P30.SS2.SH2.T7: on 29 Dec the ROG's window read nothing more after 12 s, and none of its limits ended the read: they are
 * timers begun beside it, lost with it. So others look at the clock (the side column's timer, the status bar's and its draw):
 * the start's loop, which turns every 100 ms, has stood still, or a poll has heard nothing for longer than it may.
 */
export function linkOverdue(now = Date.now()) {
  if (!FILL.alive?.()) return false;
  if (now - FILL.beat > LINK_OVER_MS) return true;
  const c = FILL.client;
  return Boolean(c?.state().polling && now - c.heardAt() > LINK_OVER_MS);
}

/**
 * The watchdog (called every few seconds from the side column): when the fill's timers were lost (its view went), start it
 * again on this view's timers. Returns true when it restarted.
 */
export function checkLiveFill(cx, now = Date.now()) {
  if (demo()) return false;
  if (!(FILL.fill && fillStuck(FILL.fill.state(), now)) && !linkOverdue(now)) return false;
  if (now - FILL.startedAt < RESTART_EVERY_MS) return false;
  FILL.restarts++;
  try { FILL.client?.stop(); } catch {} // the old one cannot end itself: its timers are gone
  startLiveStore(cx, { why: "stalled" });
  return true;
}

/** A start that has not come through after this long is made again (fleetctl's own limit is 20 s), START_AGAIN times at most. */
export const START_LATE_MS = 25000;
const START_AGAIN = 2;
/** A start's question to a file without an answer after this long is asked again beside the first; the first answer counts. */
export const FILE_AGAIN_MS = 2000;
const FILE_ASKS = 4;
/** Before the first question of a start that a switch of the look made: what is asked while the views change may be lost. */
const ASK_FIRST_MS = 300;
/** The window waits this long at most to know whether this machine joined a store; then its own records are read. */
export const PENDING_MAX_MS = 10000;
export function startLiveStore(cx, { why = "open", again = 0, lateMs = START_LATE_MS, pendingMs = PENDING_MAX_MS, askMs = FILE_AGAIN_MS, probeMs = PROBE_EVERY_MS } = {}) {
  if (demo()) return;
  // A switch of the look makes the views anew, not the store: a link that was live says so until a poll fails. A new one had
  // no answer yet, so after 3 s every other machine counted as silent: "reading" and "1/2 online" in red (T64).
  const link = liveState();
  const linked = why === "open" && link?.phase === "live" && link.liveAt && !link.error && !link.quiet && liveUsable() ? { liveAt: link.liveAt } : null;
  const alive = claimJob("livestore"); // a hot reload or the watchdog supersedes the old connection
  try { FILL.fill?.stop(); } catch {}
  FILL.fill = FILL.client = null;
  lendPlanReader(null); // the one before read on timers that end with its start
  FILL.startedAt = FILL.beat = Date.now();
  FILL.alive = alive;
  // What a view that is gone asked may never be answered. A new set of views has forgotten it already (lib.js viewBegins).
  if (why !== "open") dropAskedRuns();
  // cx.timer.after as a promise; once a newer start took over, this one stops at its next wait (a wait that never ends:
  // one that ended at once would spin a clock loop such as livestore.js's `after`).
  let mine = null;
  // Task P30.SS1.SH1.T13: every task and timer of the copy belongs to no view (owner null). By default one started from
  // async work belongs to whichever view runs at that moment and ends with it: on 23 Dec the PC window's fill stood
  // still from 23:37 on, its next wait owned by a page that had been closed.
  const spawn = (f) => cx.spawn(f, FREE);
  const sleep = (ms) => new Promise((resolve) => {
    if (!alive()) { mine?.stop(); return; }
    try { cx.timer.after(Math.max(1, Math.round(ms)), () => resolve(), FREE); } catch { resolve(); }
  });
  // Task P30.SS1.SH1.T64: after a switch of the look the start's first read, of join.json, got no answer, and the link stayed on
  // "reading the live store" until something started it again.
  const asked = async (what, f) => {
    const all = [];
    for (let i = 0; i < FILE_ASKS; i++) {
      all.push(Promise.resolve().then(f).then((v) => ({ v }), () => ({ v: null })));
      const r = await Promise.race([...all, sleep(askMs).then(() => null)]);
      if (r) return r.v;
      trace(`${what}: no answer in ${askMs} ms, asked again`);
    }
    return (await Promise.race(all)).v;
  };
  const joinText = (home, file) => asked(file, () => readTextFile(`${home}/live-store/${file}`));
  // charge.json is there only for a store with a backup (task P27.SS1.SH2.T2).
  const joinOf = async (home) => {
    // reached.json: the Tailscale address fleetctl uses while the store's own is silent (task P32.SS1.SH2.T72).
    const [join, charge, reached] = await Promise.all([joinText(home, "join.json"), joinText(home, "charge.json"), joinText(home, "reached.json")]);
    const j = joinNow(join, charge);
    let r = null;
    try { r = JSON.parse(reached); } catch {}
    return j && r?.first === j.host && typeof r.host === "string" ? { ...j, host: r.host } : j;
  };
  const meta = () => ({ here: liveHere(), home: liveHomeName() });
  const redraw = createRedraw({
    now: Date.now,
    every: drawPace,
    busy: drawsOpen,
    after: (ms, f) => cx.timer.after(ms, () => f(), FREE),
    go: () => {
      const s = liveState(), v = liveValues();
      // The Decisions page's data and the badge's count follow the values, whichever page is open.
      try { liveSync(); } catch {}
      const f = FILL.fill?.state()?.store ?? null;
      flushNotes();
      // Before the link's own first word the store is being read, as the start said: an undefined phase here took the time
      // off every page and the entry off the status bar for 9 to 15 s (task P30.SS1.SH1.T64).
      allDrawn();
      setShared("mp.live", { phase: s.phase ?? "loading", host: s.host ?? null, term: s.term ?? 0, quiet: Boolean(s.quiet), note: liveDownNote()?.text ?? null, error: s.error ?? null, cause: s.error ? s.cause ?? null : null, polling: Boolean(s.polling), liveAt: s.liveAt ?? null, nextPollAt: s.nextPollAt ?? null, rev: v.rev, keys: v.size(), asOf: v.asOf, at: Date.now(), fill: f ? { phase: f.phase, okAt: f.okAt, error: f.error } : null, restarts: FILL.restarts, why });
    },
  });
  // The spacedocks are built from the copy a slice at a time, off any draw (lib.js liveProjectsNow); each build ends in a
  // redraw. On a stepper whose view went, the build would never end: a new start lends its own.
  setLiveStepper({ sleep });
  const planComesIn = () => Boolean(liveState()?.polling && FILL.pages?.planReading?.());
  // Task P32.SS1.SH2.T23: a change was drawn when it came, with the projects as they were, and once more when they were built.
  let owed = 0;
  const drawBuilt = () => {
    const mine = (owed = Date.now());
    cx.timer.after(OWED_MS, () => { if (owed === mine) { owed = 0; redraw.request(); } }, FREE);
  };
  const pace = buildPace({ reading: planComesIn, news: () => FILL.pages?.planNews?.() ?? 0, now: Date.now, every: READING_BUILD_MS });
  keepBuilding({
    spawn, sleep, alive, wanted: () => projectsBuildWanted() && pace.due(), lost: projectsBuildLost,
    build: async (sleep) => {
      pace.built();
      const built = await buildNoted(sleep);
      noteLater("mp.projBuilt", liveProjectsBuilt());
      // The views read again within this time (lib.js watchData), so that one draw shows the pages and the lists beside them.
      if (built || owed) { owed = Date.now(); cx.timer.after(TOGETHER_MS, () => { owed = 0; redraw.request(); }, FREE); }
    },
  });
  // The page caches. A cache is written part by part (a file call takes 1 MiB at most) as new files in the fleet home, then
  // `fleetctl screen live-save <file> <page>` renames them over live/pages/<page>/ (the same on every platform; it also
  // makes the folder and clears leftovers). A save that fails is what a restarted window would draw blank from: keep why.
  const before = liveUsable() ? FILL.pages?.known?.() ?? null : null;
  try { FILL.pages?.stop(); } catch {}
  const pages = FILL.pages = createPages({
    values: liveValues(),
    was: before,
    cursors: (FILL.cursors ??= new Map()),
    view: pageShown, project: copyShown, chat: projectCopy, panel: panelProject, ticket: panelTicket, mate: mateChatProject, wasteList: wasteListWanted, meta, sleep,
    readFile: async (page, name) => {
      const home = HOME ?? rememberedHome();
      return home ? asked(`${page}'s saved copy`, () => readTextFile(`${copyDir(home)}/pages/${page}/${name}`)) : null;
    },
    writeFile: async (name, text) => writeTextFile(`${await savedHome()}/${name}`, text, null),
    commit: async (name, page) => {
      const done = await fleetctlNow("local", ["screen", "live-save", `${await savedHome()}/${name}`, page], {}, 20000);
      if (!done?.ok) throw new Error(`could not save the ${page} page's cache: ${done?.err ?? "fleetctl did not answer"}`);
      noteLater("mp.liveSave", { error: null, page, at: Date.now() });
    },
    onError: (page, e) => noteLater("mp.liveSave", { error: String(e?.message ?? e).slice(0, 500), page, at: Date.now() }),
  });
  setLivePages(pages);

  // 1) The page on screen from its cache, at once. Until it is read no cross-machine read starts (liveDown).
  const loadFrom = async (home) => {
    // Values already here (a layout switch or the watchdog starts this again) are no reason to leave the page's cache closed:
    // these pages are new, and until the page on screen is opened it says it is reading (task P30.SS1.SH1.T62).
    if (!copyDir(home) || pages.baseReady()) return false;
    const from = Date.now();
    try {
      const join = parseJoin(await joinText(home, "join.json")); // its name only: nothing else is waited for
      if (join && !liveHere()) setLiveWho({ here: join.machine });
      if (join && !liveState()?.phase) setLiveState({ phase: "loading", error: null }); // so the first page drawn says how old it is
      trace(`join read: ${join?.machine ?? "none"}`);
      // Drawn as soon as what every page shares is in; the page's own plan, its chat and what is over follow.
      const drawShared = async (meta) => {
        if (!holdPageCache(meta).ok) return;
        trace(`what every page shares: in ${Date.now() - from} ms`);
        setLivePending(false); liveProjectsNow(); redraw.request();
        await sleep(1);
      };
      const drawOwn = async () => {
        trace(`${pages.current()}: its own part in ${Date.now() - from} ms`);
        liveProjectsNow(); copyChanged(); redraw.request();
        await sleep(1);
      };
      const r = holdPageCache(await pages.open(drawShared, drawOwn));
      trace(`${pages.current()} from its cache: ${pages.ready()} in ${Date.now() - from} ms`);
      noteLater("mp.liveSeed", { ms: Date.now() - from, page: pages.current(), ok: r.ok, ready: pages.ready(), home, at: Date.now() });
      // Task P10.SS1.SH1.T231: the runtime stops a slice of script that runs too long, without a word; the redraw that
      // follows the load gets a slice of its own.
      await sleep(1);
      if (r.ok) { setLivePending(false); liveProjectsNow(); copyChanged(); redraw.request(); }
      return r.ok;
    } catch (e) {
      noteLater("mp.liveSeed", { error: String(e?.message ?? e).slice(0, 500), home, at: Date.now() });
      return false;
    }
  };

  setLivePending(!liveUsable());
  setLiveRetry(() => startLiveStore(cx, { why: "try again" }));
  // Task P30.SS1.SH1.T64: a start whose step the runtime cut off, or whose question got no answer, runs no `finally`.
  let through = false;
  cx.timer.after(pendingMs, () => { if (alive() && liveWaiting()) { trace("still not known whether a store is joined: this machine's own records are read"); setLivePending(false); redraw.request(); } }, FREE);
  cx.timer.after(lateMs, () => {
    if (!alive() || through) return;
    trace(`the start has not come through in ${lateMs} ms`);
    if (again < START_AGAIN) startLiveStore(cx, { why: "the last one hung", again: again + 1, lateMs, pendingMs, askMs });
    else if (liveWaiting()) { setLivePending(false); redraw.request(); }
  }, FREE);
  // Task P30.SS1.SH1.T64: the last window left "Live" in the shared values, and the status bar said it before the store was asked.
  const was = shared("mp.live");
  if (why === "open" && !linked && was?.phase && was.phase !== "off") setShared("mp.live", { ...was, phase: "loading", quiet: false, note: null, error: null, asOf: null, nextPollAt: null });
  spawn(async () => {
    try {
      if (liveUsable()) await sleep(ASK_FIRST_MS);
      if (!alive()) return; // a newer start took over in that time
      const remembered = rememberedHome();
      trace(`start (${why}): remembered home ${remembered ?? "none"}`);
      if (remembered) await loadFrom(remembered);
      trace(`copy ${liveUsable() ? "drawn" : "not drawn"}`);
      // Task P30.SS1.SH1.T64: the store is asked at once from the remembered home; `fleetctl fleet home` took up to 20 s on a
      // loaded PC, and the link waited for it at every start. When it names another home, all starts again from there.
      let join = remembered ? await joinOf(remembered) : null;
      if (join) spawn(async () => {
        const home = await liveHome(sleep);
        trace(`fleet home ${home}`);
        if (!alive() || !home || home === remembered) return;
        try { setShared(COPY_HOME_KEY, home); } catch {}
        startLiveStore(cx, { why: "another fleet home" });
      });
      else {
        const home = await liveHome(sleep);
        trace(`fleet home ${home}`);
        if (home && home !== remembered) { try { setShared(COPY_HOME_KEY, home); } catch {} }
        if (home && home !== remembered) await loadFrom(home);
        join = await joinOf(home);
      }
      if (!alive()) return;

      // 2) The fill. Today: the live store poll, where this machine joined the store.
      if (!join) { setLiveState({ phase: "off", error: null }); return; }
      setLiveWho({ here: join.machine });
      const refused = proofWindowRefusal((() => { try { return appHome(); } catch { return ""; } })(), join);
      if (refused) { setLiveState({ phase: "off", error: refused }); return; }
      if (!liveState()?.phase || liveState().phase === "off") setLiveState({ phase: liveUsable() ? "loading" : "connecting", error: null });
      setLivePending(false);
      redraw.request();
      spawn(async () => {
        const r = await fleetctlNow("local", ["plan", "home"], { json: true }, 20000).catch(() => null);
        const h = planHomeName(r?.json, join.machine);
        if (h) setLiveWho({ home: h });
        redraw.request();
      });
      // Task P30.SS1.SH1.T32: this machine's own records, until the store answers and holds what they say.
      const own = createOwnRead({
        // Task P10.SS1.SH1.T230: when the store's values come back, its reads start over (the values this read dropped are
        // not in the incremental reads any more).
        resync: () => FILL.cursors?.clear(),
        onDrop: (copy) => pages.planDropped(copy),
        values: liveValues(),
        run: (args) => fleetctlNow("local", args, {}, 20000),
        view: () => { const p = projectCopy(); return p?.name && readsProject(view(), { project: p.name, machine: p.machine }) ? p.name : null; },
        sleep,
        id: (FILL.ownId ??= `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`),
      });
      FILL.own = own;
      setLiveOwn(own.state());
      let ownWanted = false;
      spawn(async () => {
        let readAt = 0, polledAt = 0, awayAt = 0, backAt = 0, seen = null, quiet = "", trouble = null;
        // A change of the window's shared state draws too, so it is written only with news.
        const tell = () => { setLiveOwn(own.state()); noteLater("mp.liveOwn", own.state()); };
        const news = ownNews(() => { tell(); liveProjectsNow(); copyChanged(); redraw.request(); });
        const readOwn = async () => {
          const r = await own.read();
          readAt = Date.now();
          const st = own.state();
          if (!alive()) return;
          setLiveOwn(st);
          if (r.ok) pages.ownRead(st.view, join.machine, own.whole());
          if (st.error !== trouble) { trouble = st.error; trace(trouble ? `this machine's records: ${trouble}` : "this machine's records read again"); }
          if (st.reads === 1 && r.ok) trace(`this machine's records: ${r.changed} values`);
          news(r, st, [seen, pages.ready(), ownCurrent()]);
        };
        for (;;) {
          await sleep(VIEW_EVERY_MS);
          if (!alive()) return;
          const s = liveState() ?? {}, t = Date.now(), live = s.phase === "live";
          if (!live) { awayAt = s.phase === "down" ? t : awayAt; backAt = 0; } else backAt ||= t;
          if (!live && !own.on()) { own.turn(true); readAt = 0; trace("the store does not answer: this machine's records are read"); }
          // A machine fell silent or is back: no value changed, but what is drawn of it does.
          const q = `${[...silentNow(t).keys()].join(",")}|${ownCurrent(t)}`;
          if (q !== quiet) { quiet = q; liveProjectsNow(); copyChanged(); redraw.request(); }
          // Task P10.SS1.SH1.T230: the catch-up polls come before the own-records check. After the hand-back the window
          // is not on its own records any more, so the check below ends this pass; the plan's reads, cut short by the
          // drop, were then left to the five-minute poll.
          const slow = live && t - backAt > CATCH_UP_FOR_MS;
          if (live && !slow && t - polledAt >= CATCH_UP_EVERY_MS) { polledAt = t; FILL.fill?.pollNow(); }
          if (!own.on()) { ownWanted = false; continue; }
          if (live && storeCaughtUp(liveValues().get("fleet", `${join.machine}._.machine`), s.liveAt ?? t, awayAt)) {
            await readOwn();
            if (liveState()?.phase !== "live") continue;
            own.turn(false);
            tell();
            trace("the store is current again: its values are drawn");
            continue;
          }
          let at = null;
          try { at = `${JSON.stringify(shared("mp.view") ?? null)}|${JSON.stringify(projectCopy())}`; } catch {}
          if (!ownWanted && at === seen && t - readAt < (slow ? OWN_SLOW_MS : OWN_EVERY_MS)) continue;
          ownWanted = false;
          seen = at;
          await readOwn();
        }
      });
      const news = newsOnly(() => redraw.request());
      const connect = (url) => held(() => WebSocket.connect(url));
      // The store may have moved since this window started: its address is read again after a failed connection.
      const rejoin = async () => {
        const j = await joinOf(HOME ?? remembered ?? fleetHome());
        return j && !proofWindowRefusal((() => { try { return appHome(); } catch { return ""; } })(), j) ? j : null;
      };
      // Task P31.SS1.SH1.T37: a plan under Artifacts is read by readers of its own, each with values of its own: one that goes on
      // for the plan's summary, and one for each level opened or item clicked. They keep no link, and ask the password (a
      // program run) once in five minutes between them.
      let pass = null;
      const planPassword = async () => {
        if (pass && Date.now() - pass.at < PLAN_PASSWORD_MS) return pass.r;
        const r = await readSecretValue(SECRET_WINDOW, undefined, { urgent: true });
        pass = r?.ok ? { r, at: Date.now() } : null;
        return r;
      };
      lendPlanReader((values, cursors) => createLiveClient({ join, connect, rejoin, password: planPassword, values, cursors, sleep, now: Date.now, follow: false }));
      const client = createLiveClient({
        join,
        own,
        connect,
        rejoin,
        password: () => readSecretValue(SECRET_WINDOW, undefined, { urgent: true }),
        values: liveValues(),
        sleep,
        now: Date.now,
        cursors: FILL.cursors,
        linked,
        probeEveryMs: probeMs,
        onState: (s) => { if (!alive()) return; setLiveState(s); news(s); }, // not one a newer start took over from
        // While a plan is read its builds draw (buildPace); a draw of the whole window for each batch only held the next one up.
        onBatch: ({ real = true } = {}) => {
          const reads = planComesIn();
          if (reads || real) liveProjectsNow();
          if (reads) return;
          if (!real) redraw.request();
          else if (!projectsBuildWanted()) { copyChanged(); redraw.request(); } // a line of the log, the spend: no project is built from it
          else if (!owed) drawBuilt();
        },
      });
      mine = FILL.client = client;
      const saves = createSaves({ now: Date.now, sleep, onError: (e) => trace(`the page's copy was not saved: ${String(e?.message ?? e).split(/\r?\n/)[0]}`) });
      const fill = createFill({
        values: liveValues(),
        now: Date.now,
        sleep,
        onChange: () => { copyChanged(); },
        onState: () => news(liveState()),
        sources: [{
          name: "store",
          everyMs: POLL_EVERY_MS,
          downMs: POLL_DOWN_MS,
          limitMs: POLL_LIMIT_MS + 10000,
          heardAt: () => client.heardAt?.() ?? 0, // livestore.js (task P10.SS1.SH1.T227)
          read: async () => {
            // Again when another page was opened meanwhile: its click found the fill reading, so nothing else would read it.
            for (let changed = false; ;) {
              const plan = pages.plan();
              const first = !pages.ready() || !pages.chatsReady();
              const r = await client.pollOne(plan.reads, plan.urgent);
              if (!r.ok) throw new Error(String(r.error ?? "the poll failed"));
              await saves((x) => plan.done(x));
              changed ||= r.changed || first; // a page that turned out to hold nothing must stop saying "reading"
              if (pages.current() === plan.name && pages.chatsReady() && !plan.behind()) return changed;
              if (changed) copyChanged();
            }
          },
        }],
      });
      FILL.fill = fill;
      fill.start();
      // Task P10.SS1.SH1.T231: a click polls at once (the owner's spec: "updated every couple minutes or when it was
      // clicked"): the status bar's live entry, and any change of page.
      setLivePoll(() => { ownWanted = true; fill.pollNow(); });
      // An idle window asks the store nothing for five minutes: it looks whether the store is there, and polls if it is not.
      spawn(async () => {
        for (;;) {
          await sleep(probeMs);
          if (!alive()) return;
          // Task P27.SS1.SH2.T2: another machine took the store over: go there now.
          if ((await client.follow()) || (liveState()?.phase === "live" && !(await client.probe()))) fill.pollNow();
        }
      });
    } catch (e) {
      trace(`start failed: ${String(e?.message ?? e).split(/\r?\n/)[0]}`);
      setLiveState({ phase: "down", error: `The live connection could not start (${String(e?.message ?? e).split(/\r?\n/)[0]}).` });
      redraw.request();
    } finally {
      // Every way out ends the wait; one that a newer start took over from leaves it to that one, which waits for its own answer.
      through = true;
      if (alive()) { setLivePending(false); redraw.request(); }
    }
  });
  spawn(async () => {
    // Another page or project opened: its cache first, drawn at once, then the store is asked for its changes.
    let seen = null, leftAt = Date.now();
    const keeper = createKeeper({ pages });
    for (;;) {
      await sleep(VIEW_EVERY_MS);
      if (!alive()) return;
      FILL.beat = Date.now();
      let v = null;
      try { v = `${JSON.stringify(shared("mp.view") ?? null)}|${JSON.stringify(copyShown())}|${panelProject() ?? ""}|${panelTicket()?.id ?? ""}|${mateChatProject() ?? ""}|${wasteListWanted()}|${centerShown()}`; } catch {}
      const first = keeper.look(Date.now()), away = liveState()?.phase !== "live" || FILL.own?.on();
      if (keeper.over(Date.now())) leftAt = Date.now() - LET_GO_MS; // at the next look that may
      if (first && !away) await letGo(pages, sleep, () => redraw.request(), { soon: true }).catch(() => null);
      if (v !== seen) leftAt = Date.now();
      // What the page before needed is let go once this one has stood a while. Not while the store is away or this machine's own
      // records are drawn (ownread.js gives a project whole once): what went then would not all come again.
      else if (leftAt != null && Date.now() - leftAt >= LET_GO_MS && !away) {
        leftAt = null;
        spawn(async () => {
          const from = liveValues().size(), gone = await letGo(pages, sleep, () => redraw.request(), { kept: keeper.kept() });
          if (gone === null) leftAt ??= Date.now() - LET_GO_MS + LET_GO_AGAIN_MS;
          else if (gone) trace(`let go of ${from - liveValues().size()} values no page needs`);
        });
      }
      if (seen !== null && v !== seen) {
        const before = liveValues().rev;
        await pages.open().catch(() => null);
        if (liveValues().rev !== before) { copyChanged(); redraw.request(); }
        FILL.fill?.pollNow();
      }
      seen = v;
    }
  });
  // Task P30.SS1.SH1.T63: the window's terminals say at once that an agent started or ended; the store, asked every five
  // minutes, says what became of it (it sleeps, its Task). So it is asked again a few seconds after such a change, when that
  // machine's watcher has put it: every list is right within 10 s.
  spawn(() => watchCrew({ sleep, alive, redraw: () => { copyChanged(); redraw.request(); }, ask: () => FILL.fill?.pollNow() }));
  // This machine's holds settled once a minute while the pages read memory (see SETTLE_EVERY_MS): a program on this
  // machine only, never another machine's, and never started by a page draw.
  spawn(async () => {
    for (;;) {
      await sleep(SETTLE_EVERY_MS);
      if (!alive()) return;
      if (liveUsable()) await fleetctlNow("local", ["bearings", "--json"], {}, 120000).catch(() => null);
    }
  });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./livestart.js";
import { registerMod } from "./modreg.js";
registerMod("livestart", SELF_MOD);
