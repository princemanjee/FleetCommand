// Starts the window's live connection (task P26.SS3.SH1.T1) with what the Herdr window gives: its websocket module,
// its timers, fleetctl for the password, and its file calls for live/last.json. The protocol is in livestore.js;
// the values it fills are lib.js's liveValues(). Started once, by the status role (main.js).
// Only where `fleetctl livestore join` has run (<fleet home>/live-store/join.json): elsewhere nothing connects.
import { WebSocket } from "websocket";
import { exec, readTextFile, writeTextFile, setShared } from "herdr";
import { fleetHome, fleetctlNow, readSecretValue, claimJob, hostOs, liveValues, liveState, setLiveState, demo } from "./lib.js";
import { startLive, writeWhole, renameCommand } from "./livestore.js";

export const SECRET_WINDOW = "livestore-window";
const REDRAW_MS = 250;

const platformOf = () => ({ windows: "win32", macos: "darwin" })[hostOs()] ?? "linux";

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
      setShared("mp.live", { phase: s.phase, error: s.error, rev: v.rev, keys: v.size(), asOf: v.asOf, at: drawn });
    };
    if (left <= 0) { go(); return; }
    queued = true;
    cx.timer.after(left, () => go());
  };
  const plat = platformOf();
  let madeDir = false;
  const saveFile = async (text) => {
    const path = lastJsonPath();
    if (!madeDir) {
      const dir = path.slice(0, path.lastIndexOf("/"));
      await (plat === "win32" ? exec("cmd.exe", ["/d", "/c", "mkdir", dir.replace(/\//g, "\\")]) : exec("mkdir", ["-p", dir])).catch(() => null);
      madeDir = true;
    }
    await writeWhole(path, text, {
      writeNew: (p, t) => writeTextFile(p, t, null),
      rename: async (a, b) => {
        const [cmd, args] = renameCommand(plat, a, b);
        const r = await exec(cmd, args, { timeout: 15000 });
        if (r?.code !== 0) throw new Error(`could not rename ${a}: ${String(r?.stderr ?? "").trim()}`);
      },
      remove: (p) => exec(plat === "win32" ? "cmd.exe" : "rm", plat === "win32" ? ["/d", "/c", "del", "/f", "/q", p.replace(/\//g, "\\")] : ["-f", p]),
    });
  };
  cx.spawn(async () => {
    try {
      client = await startLive({
        readJoin: async () => readTextFile(`${await liveHome()}/live-store/join.json`),
        connect: (url) => WebSocket.connect(url),
        password: () => readSecretValue(SECRET_WINDOW),
        values: liveValues(),
        sleep,
        now: Date.now,
        onState: (s) => { setLiveState(s); redraw(); },
        onBatch: redraw,
        saveFile,
      });
    } catch (e) {
      setLiveState({ phase: "down", error: `The live connection could not start (${String(e?.message ?? e).split(/\r?\n/)[0]}).` });
      redraw();
    }
  });
}
