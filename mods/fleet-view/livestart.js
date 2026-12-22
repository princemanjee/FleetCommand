// Starts the window's live connection (task P26.SS3.SH1.T1) with what the Herdr window gives: its websocket module,
// its timers, fleetctl for the password and the rename of live/last.json, and its file calls. The protocol is in livestore.js;
// the values it fills are lib.js's liveValues(). Started once, by the status role (main.js).
// Only where `fleetctl livestore join` has run (<fleet home>/live-store/join.json): elsewhere nothing connects.
import { WebSocket } from "websocket";
import { readTextFile, writeTextFile, setShared, shared, appHome } from "herdr";
import { fleetHome, fleetctlNow, readSecretValue, claimJob, liveValues, liveState, setLiveState, setLiveWho, setLivePending, seedLiveValues, liveUsable, setLivePoll, demo } from "./lib.js";
import { startLive, liveTmpName, parseJoin, savedFiles, readSaved } from "./livestore.js";
import { liveSync } from "./decisions.js";

export const SECRET_WINDOW = "livestore-window";
const REDRAW_MS = 250;
// Task P26.SS4.SH1.T1: `fleetctl bearings` also settles this machine's holds (a blocked task gets its decision, a worker's
// needs-decision report and a pending approval become holds). The Decisions page used to start it on every read; it reads
// memory now, so this machine's own settles run from here, at most once a minute, off any page draw.
export const SETTLE_EVERY_MS = 60000;

/** This machine's plan home as a name in the store's keys: this machine's own when it is the home, else the home's fleet. */
export function planHomeName(json, here) {
  if (!json || typeof json !== "object") return null;
  if (json.here === true) return here;
  const n = typeof json.fleet === "string" && json.fleet ? json.fleet : typeof json.home === "string" ? json.home : "";
  return n ? n.replace(/\.local$/i, "") : null;
}

// The fleet home as fleetctl names it (a FLEET_HOME override included), asked once at start: the window's own
// fleetHome() only knows it after the first fleet-wide read, which can take half a minute.
let HOME = null;
async function liveHome() {
  if (HOME) return HOME;
  const r = await fleetctlNow("local", ["fleet", "home"], { json: true }, 20000).catch(() => null);
  const h = typeof r?.json?.home === "string" && r.json.home ? r.json.home.replace(/\\/g, "/") : null;
  return (HOME = h ?? fleetHome());
}
export function lastJsonPath() { return `${HOME ?? fleetHome()}/live/last.json`; }

export function startLiveStore(cx) {
  if (demo()) return;
  const alive = claimJob("livestore"); // a hot reload supersedes the old build's connection
  let client = null;
  // cx.timer.after as a promise; once a newer build took over, this one's connection stops at its next wait.
  const sleep = (ms) => new Promise((resolve) => {
    if (!alive()) { client?.stop(); resolve(); return; }
    cx.timer.after(Math.max(1, Math.round(ms)), () => { if (!alive()) client?.stop(); resolve(); });
  });
  // One redraw at most every 250 ms, whatever the number of changes.
  let drawn = 0, queued = false;
  const redraw = () => {
    if (queued) return;
    const left = drawn + REDRAW_MS - Date.now();
    const go = () => {
      queued = false;
      drawn = Date.now();
      const s = liveState(), v = liveValues();
      // The Decisions page's data and the badge's count follow the values, whichever page is open.
      try { liveSync(); } catch {}
      setShared("mp.live", { phase: s.phase, error: s.error, polling: Boolean(s.polling), liveAt: s.liveAt ?? null, nextPollAt: s.nextPollAt ?? null, rev: v.rev, keys: v.size(), asOf: v.asOf, at: drawn });
    };
    if (left <= 0) { go(); return; }
    queued = true;
    cx.timer.after(left, () => go());
  };
  // Whole file, by rename: a new file in the fleet home, then `fleetctl screen live-save` renames it over
  // live/last.json (the same on every platform; it also makes the folder and clears leftovers).
  const saveFile = async (text) => {
    try {
      const home = await liveHome();
      // One file, or parts and their index: a file call takes 1 MiB at most (savedFiles).
      const files = savedFiles(text, liveTmpName());
      for (const f of files) await writeTextFile(`${home}/${f.name}`, f.text, null);
      const tmp = `${home}/${files.at(-1).name}`;
      const r = await fleetctlNow("local", ["screen", "live-save", tmp], {}, 20000);
      if (!r?.ok) throw new Error(`could not save live/last.json: ${r?.err ?? "fleetctl did not answer"}`);
      setShared("mp.liveSave", { error: null, chars: text.length, at: Date.now() });
    } catch (e) {
      // Task P10.SS1.SH1.T231: a save that fails is what a restarted window would draw blank from; keep the reason.
      setShared("mp.liveSave", { error: String(e?.message ?? e).slice(0, 500), chars: text.length, at: Date.now() });
      throw e;
    }
  };
  // Until join.json is read the window does not know a store is joined: no cross-machine read starts meanwhile.
  setLivePending(true);
  cx.spawn(async () => {
    try {
      client = await startLive({
        readJoin: async () => {
          const text = await readTextFile(`${await liveHome()}/live-store/join.json`);
          // Who this machine is in the store's keys, and the plan home: the pages draw one copy of each project from them.
          const join = parseJoin(text);
          if (join) {
            setLiveWho({ here: join.machine });
            // D10: the last values this window saved, drawn at once (marked "as of") until the store answers; also what a
            // restart while the store is down draws. Read before the connection starts, so a first page never waits on it.
            try {
              const dir = `${await liveHome()}/live`;
              const text = await readSaved((name) => readTextFile(`${dir}/${name}`));
              const from = Date.now();
              seedLiveValues(text);
              // How long the load took in its one slice, for anyone checking how near the runtime's limit it is.
              setShared("mp.liveSeed", { ms: Date.now() - from, chars: text?.length ?? 0 });
            } catch (e) {
              setShared("mp.liveSeed", { error: String(e?.message ?? e).slice(0, 500) });
            }
            // Task P10.SS1.SH1.T231: the runtime stops a slice of script that runs too long, without a word. Loading 16 MB
            // (325 ms on the Mac) and the redraw in one slice was cut off there: the window never polled again and its
            // pages said "Reading the last values…" for good. So the redraw gets a slice of its own.
            await sleep(1);
            setLiveState({ phase: "connecting", error: null });
            // The window knows now, so the pages draw; the plan home's name follows when fleetctl answers.
            setLivePending(false);
            redraw();
            cx.spawn(async () => {
              const r = await fleetctlNow("local", ["plan", "home"], { json: true }, 20000).catch(() => null);
              setLiveWho({ home: planHomeName(r?.json, join.machine) });
              redraw();
            });
          }
          return text;
        },
        connect: (url) => WebSocket.connect(url),
        password: () => readSecretValue(SECRET_WINDOW),
        values: liveValues(),
        sleep,
        now: Date.now,
        onState: (s) => { setLiveState(s); redraw(); },
        onBatch: redraw,
        saveFile,
        appHome: (() => { try { return appHome(); } catch { return ""; } })(),
      });
      // Task P10.SS1.SH1.T231: a click polls at once (the owner's spec: "updated every couple minutes or when it was
      // clicked"): the status bar's live entry, and any change of page.
      if (client) setLivePoll(() => client.pollNow());
    } catch (e) {
      setLiveState({ phase: "down", error: `The live connection could not start (${String(e?.message ?? e).split(/\r?\n/)[0]}).` });
      redraw();
    } finally {
      setLivePending(false);
    }
  });
  cx.spawn(async () => {
    let seen = null;
    for (;;) {
      await sleep(1000);
      if (!alive()) return;
      let v = null;
      try { v = JSON.stringify(shared("mp.view") ?? null); } catch {}
      if (seen !== null && v !== seen) client?.pollNow();
      seen = v;
    }
  });
  // This machine's holds settled once a minute while the pages read memory (see SETTLE_EVERY_MS): a program on this
  // machine only, never another machine's, and never started by a page draw.
  cx.spawn(async () => {
    for (;;) {
      await sleep(SETTLE_EVERY_MS);
      if (!alive()) return;
      if (liveUsable()) await fleetctlNow("local", ["bearings", "--json"], {}, 120000).catch(() => null);
    }
  });
}
