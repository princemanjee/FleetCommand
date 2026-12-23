// Starts the window's local copy and its fill (task P26.SS3.SH1.T1; rebuilt by task P30.SS1.SH1.T13, rebuild stage 2) with
// what the Herdr window gives: its websocket module, its timers, fleetctl for the password and the rename of
// live/last.json, and its file calls. The copy is localcopy.js; the store protocol is livestore.js; the values are lib.js's
// liveValues(). Started by the status role (main.js); a watchdog in the side column starts it again when it stalls.
//
// Order at open: the saved copy first, from the fleet home remembered from the last run (no program, no network), then
// the fill. The fill today is the live store poll, only where `fleetctl livestore join` has run.
import { WebSocket } from "websocket";
import { readTextFile, writeTextFile, setShared, shared, appHome } from "herdr";
import { fleetHome, fleetctlNow, readSecretValue, claimJob, liveValues, liveState, setLiveState, setLiveWho, liveHere, liveHomeName, setLivePending, loadLocalCopySliced, liveUsable, setLivePoll, setLiveStepper, liveProjectsBuilt, projectsBuildWanted, runProjectsBuild, liveProjectsNow, copyChanged, demo } from "./lib.js";
import { createLiveClient, liveTmpName, parseJoin, readSaved, createSaver, proofWindowRefusal, POLL_EVERY_MS, POLL_DOWN_MS, POLL_LIMIT_MS, PART_CHARS } from "./livestore.js";
import { COPY_HOME_KEY, copyDir, copyPartsSliced, createFill, createRedraw, fillStuck } from "./localcopy.js";
import { liveSync } from "./decisions.js";

export const SECRET_WINDOW = "livestore-window";
const REDRAW_MS = 250;
// Task P26.SS4.SH1.T1: `fleetctl bearings` also settles this machine's holds (a blocked task gets its decision, a worker's
// needs-decision report and a pending approval become holds). The Decisions page used to start it on every read; it reads
// memory now, so this machine's own settles run from here, at most once a minute, off any page draw.
export const SETTLE_EVERY_MS = 60000;
/** The watchdog starts a stalled fill again at most this often. */
export const RESTART_EVERY_MS = 60000;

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
async function liveHome() {
  if (HOME) return HOME;
  const r = await fleetctlNow("local", ["fleet", "home"], { json: true }, 20000).catch(() => null);
  const h = typeof r?.json?.home === "string" && r.json.home ? r.json.home.replace(/\\/g, "/") : null;
  return (HOME = h ?? fleetHome());
}
const rememberedHome = () => { try { const h = shared(COPY_HOME_KEY); return typeof h === "string" && h ? h : null; } catch { return null; } };
export function lastJsonPath() { return `${HOME ?? rememberedHome() ?? fleetHome()}/live/last.json`; }

/** Task options for work that outlives every view. */
const FREE = { owner: null };
const FILL = (globalThis.__fvFill ??= { fill: null, startedAt: 0, restarts: 0 });

// The start's steps, with their time, in shared "mp.copyTrace" (the last 30): what a proof reads to see how the open went.
const TRACE = (globalThis.__fvCopyTrace ??= []);
function trace(step) {
  TRACE.push(`${new Date().toISOString().slice(11, 23)} ${step}`);
  while (TRACE.length > 30) TRACE.shift();
  try { setShared("mp.copyTrace", [...TRACE]); } catch {}
}

/** The fill's state for the status bar and the proof: { store: { phase, error, okAt, ... } }, or null. */
export const fillState = () => FILL.fill?.state() ?? null;

/**
 * The watchdog (called every few seconds from the side column): when the fill's timers were lost (its view went), start it
 * again on this view's timers. Returns true when it restarted.
 */
export function checkLiveFill(cx, now = Date.now()) {
  if (demo() || !FILL.fill) return false;
  if (!fillStuck(FILL.fill.state(), now) || now - FILL.startedAt < RESTART_EVERY_MS) return false;
  FILL.restarts++;
  startLiveStore(cx, { why: "stalled" });
  return true;
}

export function startLiveStore(cx, { why = "open" } = {}) {
  if (demo()) return;
  const alive = claimJob("livestore"); // a hot reload or the watchdog supersedes the old connection
  try { FILL.fill?.stop(); } catch {}
  FILL.fill = null;
  FILL.startedAt = Date.now();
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
  const meta = () => ({ here: liveHere(), home: liveHomeName() });
  const redraw = createRedraw({
    now: Date.now,
    every: REDRAW_MS,
    after: (ms, f) => cx.timer.after(ms, () => f(), FREE),
    go: () => {
      const s = liveState(), v = liveValues();
      // The Decisions page's data and the badge's count follow the values, whichever page is open.
      try { liveSync(); } catch {}
      const f = FILL.fill?.state()?.store ?? null;
      setShared("mp.live", { phase: s.phase, error: s.error, polling: Boolean(s.polling), liveAt: s.liveAt ?? null, nextPollAt: s.nextPollAt ?? null, rev: v.rev, keys: v.size(), asOf: v.asOf, at: Date.now(), fill: f ? { phase: f.phase, okAt: f.okAt, error: f.error } : null, restarts: FILL.restarts, why });
    },
  });
  // The spacedocks are built from the copy a slice at a time, off any draw (lib.js liveProjectsNow); each build ends in a
  // redraw. On a stepper whose view went, the build would never end: a new start lends its own.
  setLiveStepper({ sleep });
  spawn(async () => {
    for (;;) {
      await sleep(projectsBuildWanted() ? 1 : 100);
      if (!alive()) return;
      if (!projectsBuildWanted()) continue;
      const built = await runProjectsBuild(sleep);
      setShared("mp.projBuilt", liveProjectsBuilt());
      if (built) redraw.request();
    }
  });
  // Whole file, by rename: parts and their index in the fleet home, then `fleetctl screen live-save` renames them over
  // live/last.json (the same on every platform; it also makes the folder and clears leftovers). A file call takes 1 MiB at
  // most. Task P10.SS1.SH1.T231: a save that fails is what a restarted window would draw blank from; keep the reason.
  // Supervisor's message 15: written part by part (localcopy.js copyPartsSliced), never as one 16 MB text.
  const saveParts = async () => {
    let chars = 0;
    try {
      const home = await liveHome();
      const r = await copyPartsSliced(liveValues(), meta(), Date.now(), liveTmpName(), {
        write: (name, text) => writeTextFile(`${home}/${name}`, text, null), sleep, partChars: PART_CHARS,
      });
      chars = r.chars;
      const done = await fleetctlNow("local", ["screen", "live-save", `${home}/${r.index}`], {}, 20000);
      if (!done?.ok) throw new Error(`could not save live/last.json: ${done?.err ?? "fleetctl did not answer"}`);
      setShared("mp.liveSave", { error: null, chars, at: Date.now() });
    } catch (e) {
      setShared("mp.liveSave", { error: String(e?.message ?? e).slice(0, 500), chars, at: Date.now() });
      throw e;
    }
  };
  const saver = createSaver({ save: saveParts, sleep });

  // 1) The saved copy, at once. Until it is read no cross-machine read starts (liveDown).
  const loadFrom = async (home) => {
    const dir = copyDir(home);
    if (!dir || liveUsable()) return false;
    const from = Date.now();
    try {
      const join = parseJoin(await readTextFile(`${home}/live-store/join.json`).catch(() => null));
      if (join && !liveHere()) setLiveWho({ here: join.machine });
      trace(`join read: ${join?.machine ?? "none"}`);
      const text = await readSaved((name) => readTextFile(`${dir}/${name}`).catch(() => null));
      trace(`copy read: ${text?.length ?? 0} characters in ${Date.now() - from} ms`);
      await sleep(1);
      const r = await loadLocalCopySliced(text, sleep);
      trace(`copy loaded: ${r.ok} in ${Date.now() - from} ms`);
      setShared("mp.liveSeed", { ms: Date.now() - from, chars: text?.length ?? 0, ok: r.ok, home, at: Date.now() });
      // Task P10.SS1.SH1.T231: the runtime stops a slice of script that runs too long, without a word; the redraw that
      // follows the load gets a slice of its own.
      await sleep(1);
      if (r.ok) { setLivePending(false); liveProjectsNow(); redraw.request(); }
      return r.ok;
    } catch (e) {
      setShared("mp.liveSeed", { error: String(e?.message ?? e).slice(0, 500), home, at: Date.now() });
      return false;
    }
  };

  setLivePending(!liveUsable());
  spawn(async () => {
    try {
      const remembered = rememberedHome();
      trace(`start (${why}): remembered home ${remembered ?? "none"}`);
      if (remembered) await loadFrom(remembered);
      trace(`copy ${liveUsable() ? "drawn" : "not drawn"}; asking the fleet home`);
      const home = await liveHome();
      trace(`fleet home ${home}`);
      if (home && home !== remembered) { try { setShared(COPY_HOME_KEY, home); } catch {} }
      if (home && home !== remembered) await loadFrom(home);
      if (!alive()) return;

      // 2) The fill. Today: the live store poll, where this machine joined the store.
      const joinText = await readTextFile(`${home}/live-store/join.json`).catch(() => null);
      const join = parseJoin(joinText);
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
      const client = createLiveClient({
        join,
        connect: (url) => WebSocket.connect(url),
        password: () => readSecretValue(SECRET_WINDOW),
        values: liveValues(),
        sleep,
        now: Date.now,
        onState: (s) => { setLiveState(s); redraw.request(); },
        onBatch: () => redraw.request(),
      });
      mine = client;
      const fill = createFill({
        values: liveValues(),
        now: Date.now,
        sleep,
        onChange: () => { saver.changed(); copyChanged(); },
        onState: () => redraw.request(),
        sources: [{
          name: "store",
          everyMs: POLL_EVERY_MS,
          downMs: POLL_DOWN_MS,
          limitMs: POLL_LIMIT_MS + 10000,
          read: async () => {
            const r = await client.pollOne();
            if (!r.ok) throw new Error(String(r.error ?? "the poll failed"));
            return r.changed;
          },
        }],
      });
      FILL.fill = fill;
      fill.start();
      // Task P10.SS1.SH1.T231: a click polls at once (the owner's spec: "updated every couple minutes or when it was
      // clicked"): the status bar's live entry, and any change of page.
      setLivePoll(() => fill.pollNow());
    } catch (e) {
      trace(`start failed: ${String(e?.message ?? e).split(/\r?\n/)[0]}`);
      setLiveState({ phase: "down", error: `The live connection could not start (${String(e?.message ?? e).split(/\r?\n/)[0]}).` });
      redraw.request();
    } finally {
      setLivePending(false);
    }
  });
  spawn(async () => {
    let seen = null;
    for (;;) {
      await sleep(1000);
      if (!alive()) return;
      let v = null;
      try { v = JSON.stringify(shared("mp.view") ?? null); } catch {}
      if (seen !== null && v !== seen) FILL.fill?.pollNow();
      seen = v;
    }
  });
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
