// Shared by every part of the fleet-view layout: paths, fleetctl calls, data loading,
// navigation, design tokens and small UI building blocks.
import { T } from "./tokens.js";
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { openTermPeek } from "./termpeek.js";
import { exec as execNow, home, appHome, readTextFile as readTextNow, writeTextFile as writeTextNow, shared, setShared, agents, spaces, panes, run, notify, watchFolder as watchFolderNow, hc as hcNow, layout, machines as herdrMachineStates, terminals } from "herdr";
import * as herdrApp from "herdr"; // `window` is read from the namespace: a stand-in app without it means "never hidden"
import * as fs from "./safefs.js";
import { rollUpStatuses } from "./planmodel.js";
import { createSharedReads, SHARED_FILE, sharedTtl } from "./sharedreads.js";
import { LiveValues, temporaryFolder } from "./livestore.js";
import { noteLater, numberOf } from "./drawpace.js";
import { COPY_HOME_KEY, loadCopy, loadCopySliced } from "./localcopy.js";
import { seedValues, downNote, splitKey as liveSplitKey, token as liveToken } from "./livestore-read.js";
import { asOfText } from "./chatsaved.js";
import { DOWN_SILENT_MS, HEARD_MS, OWN_FRESH_MS, silentMachines } from "./ownread.js";
import { PRESENCE_FRESH_MS, completeListing, completeRows, completeTopology, nameKey, readFleet } from "./fleetroster.js";
import * as livePages from "./livepages.js";
import { CHAT_LINES, PAGES as STORE_PAGES, headOf, keepsSummaries, lacksRows, readsProject, summedCopies, wantRows } from "./pagereads.js";
import { isWatcher, isDecision, heldBelow, needsYouTotal, decisionsPart, isDegraded, dropTally, boardFacts, boardColumnsOf, dayTasks, taskTally, TASK_COLS } from "./counts.js";
import { priorityOf, planView, pickPlaces } from "./planedit.js";
import { SIGN_MS, addrMachine, ageText, agentKey, agentWord, crewOf, isAgentTerminal, machKey, noAgent, promptShell, readyPlan, seenText, terminalState, topologyOfCrew, wordText } from "./crew.js";
import { AGENT_WORDS, countsOf } from "./crew.js";
export { AGENT_WORDS, agentWord, doesText, groupText, seenText, wordText } from "./crew.js";
import { DEMO_MACHINES, DEMO_STATS, DEMO_PROJECT, DEMO_EVENTS, DEMO_LIVE, DEMO_SECRETS, DEMO_USES, DEMO_LOOSE, DEMO_LOOSE_EVENTS, DEMO_LOCKS, demoBigProject, demoMachines, demoStats, DEMO_MANY_LOCKS } from "./demo.js";

// Design preview mode (set by the dev bridge): in-memory demo data, nothing on disk.
export const demo = () => Boolean(shared("mp.demo"));
// Live sizes of the parts the tutorial points at (filled by on_size_change in each part).
export const tourSizes = () => (globalThis.__fvRects ??= {});
export const measure = (key) => (size) => { tourSizes()[key] = { w: size.width, h: size.height }; };
// What each part of the window last drew, in words: the header's crumbs, the explorer's rows, the status bar's cells,
// the chat strip's agents, each pane's name. A part notes it as it draws (an assignment, no more); the palette
// command "probe" copies the notes to shared "mp.devSeen", where a proof of the real window reads them. A check of
// the window could read only the app's saved state, never what a part showed (task P30.SS2.SH4.T5, review point 5).
export const seenParts = () => (globalThis.__fvSeen ??= {});
export const seen = (part, value) => { seenParts()[part] = value; return value; };

export const MOD = "fleet-view";
export const icon = (name) => `mods/${MOD}/icons/${name}.svg`;
// The pictures of the left bar, the logo and the First Mate's terminal button (task P31.SS1.SH1.T10), and those of the Map
// and of a plan's map (task P31.SS1.SH1.T41). Herdr drops a picture and draws nothing in its place when it hears that its
// file under mods/ was saved, also when it hears it late, of the install's own copying. It does not listen in a folder
// whose name starts with a dot. The bar's are copies of the same files in icons/; the maps' are here only.
export const barPicture = (file) => `mods/${MOD}/icons/.bar/${file}`;
const slash = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
// The disk the status bar measures: the one holding the fleet home, as this machine's watcher measures it for the others
// (task P30.SS1.SH1.T27: the PC's window read C:, 84% full, and the Mac showed the PC's W:, 67%).
export const statsPath = () => String(fleetHome() ?? "") || undefined;
// The fleetctl program the screens run. `fleetctl install ui` writes the full path of the fleetctl that installed
// the mod into the mod's own folder (fleetctl.json: { "command": <program>, "args": [<leading arguments>] }), so
// the app finds it even when it is not on the PATH the app was started with. Without that file, "fleetctl" on
// the PATH is used. The file is read again every 15 s, so a new install is picked up without a restart.
// Each build of this module that loaded (a saved file reloads every module), for the debug tooltip.
(globalThis.__fvLibBuilds ??= []).push(Date.now());
// Task P30.SS1.SH1.T13: published too, so a proof run can show the mod was loaded once (a second load left every view of
// the first copy on "Updating…").
try { setShared("mp.libBuilds", globalThis.__fvLibBuilds.slice(-5)); } catch {}
// This build of the module: the newest one loaded is the one whose screen loops run (see watchData).
const BUILD = {};
globalThis.__fvBuildNow = BUILD;
export const isCurrentBuild = () => globalThis.__fvBuildNow === BUILD;
// A live upgrade reloads only the layout on screen (Herdr rebuilds the shown layout's views); the other
// layout's views keep this build until they are shown again (plan task 161). A view of an old build asks, as it
// is rendered, for its layout to be rebuilt, at most once every 10 s, and says it is updating meanwhile.
export function staleRenew(cx, now = Date.now()) {
  if (isCurrentBuild()) return false;
  if (!BUILD.renewAt || now - BUILD.renewAt > 10000) {
    BUILD.renewAt = now;
    const name = shared("layout") === "fleet-view-lcars" ? "fleet-view-lcars" : "fleet-view";
    const go = () => { try { run("layout.switch", { name }); } catch {} };
    if (cx?.timer?.after) cx.timer.after(1, go); else go();
  }
  return true;
}
const FB = (globalThis.__fvFleetctl ??= { command: null, args: [], at: 0, p: null, problem: null });
export const fleetctlFile = () => `${slash(appHome())}/mods/${MOD}/fleetctl.json`;
export function parseFleetctlFile(text) {
  if (!text) return null;
  let j;
  try { j = JSON.parse(String(text).replace(/^﻿/, "")); } catch { return null; }
  if (!j || typeof j !== "object" || typeof j.command !== "string" || !j.command.trim()) return null;
  const args = Array.isArray(j.args) ? j.args.filter((a) => typeof a === "string") : [];
  return { command: j.command, args };
}
export function primeFleetctl(now = Date.now()) {
  if (FB.p && now - FB.at < 15000) return FB.p;
  FB.at = now;
  FB.p = readTextFile(fleetctlFile()).then((t) => {
    const c = parseFleetctlFile(t);
    const changed = FB.read && ((c?.command ?? null) !== FB.command || JSON.stringify(c?.args ?? []) !== JSON.stringify(FB.args));
    FB.command = c?.command ?? null;
    FB.args = c?.args ?? [];
    // Another program was recorded (a new install or upgrade): the last program's error no longer holds, and
    // the screens read again now rather than at their next refresh (task 154: the banner named the new
    // program with the old one's error for two minutes).
    if (changed) { FB.problem = null; storeChanged(); }
  }).catch(() => {}).finally(() => { FB.read = true; });
  return FB.p;
}
export function resetFleetctl() { FB.command = null; FB.args = []; FB.at = 0; FB.p = null; FB.problem = null; FB.read = false; }
export const fleetctlBin = () => FB.command ?? "fleetctl";
// The whole argument list for one fleetctl call (the recorded leading arguments, then the call's own).
export const fleetctlArgv = (args = []) => [...FB.args, ...args.map(String)];
// What went wrong the last fleetctl call, or null: { reason, command, slow }. `slow` is a call that started
// and was stopped by the time limit: fleetctl is there and answering slowly, so reinstalling is not the fix.
export const fleetctlProblem = () => FB.problem;
export const isTimeoutError = (error) => /took longer than|timed out|time ?limit|timeout/i.test(String(error?.message ?? error ?? ""));
export function noteFleetctl(error) {
  FB.problem = error == null ? null : { reason: String(error?.message ?? error).trim() || "it could not be started", command: [fleetctlBin(), ...FB.args].join(" "), slow: isTimeoutError(error) };
}
// The plain sentence every screen shows while fleetctl cannot be started, or answers too slowly.
export function fleetctlProblemText(problem = FB.problem) {
  if (!problem) return "";
  if (problem.slow)
    return `fleetctl is answering slowly (${problem.command}): ${problem.reason}. `
      + "The computer is busy or many fleetctl calls are running at once; FleetView tries again on its next refresh. Nothing needs reinstalling.";
  return `FleetView cannot run fleetctl (${problem.command}): ${problem.reason}. `
    + "Fix: run `fleetctl install ui` once more from the fleetctl you use (it records that program's full path for FleetView), "
    + "or put fleetctl on your PATH and restart Herdr.";
}
// Runs fleetctl with an argument list; notes on screen when it cannot be started.
// The call starts at once. Until fleetctl.json has been read, "fleetctl" on the PATH is tried; if that
// cannot start, the call waits for the file and runs again with the program it names.
// Plan tasks 152 and 157: the one place a fleetctl program is started. Never more than MAX_ALIVE alive at
// once, whoever asks; the rest wait their turn in order. A read asked again while the same read is already
// running or waiting is merged into it (one program, one answer for both). Every start is counted, so the
// status bar can show how many programs the last minute started.
export const MAX_ALIVE = 2;
// The slots live on globalThis so a reloaded build shares them with the old one. A slot (or a merged read)
// whose call is long past its time limit is one a build that went away never gave back: it is taken back,
// so a reload can never leave every later call waiting for ever (plan task 157).
const GRACE = 30000;
const SLOTS = (globalThis.__fvSlots2 ??= { held: new Map(), queue: [], same: new Map(), starts: [], total: 0, peak: 0 });
export const fleetctlAlive = () => ({ alive: SLOTS.held.size, peak: SLOTS.peak, waiting: SLOTS.queue.length });
export function resetAlivePeak() { SLOTS.peak = SLOTS.held.size; }
// Starts in the last minute (and the total since the app started), by command.
export function fleetctlRate(now = Date.now()) {
  while (SLOTS.starts.length && now - SLOTS.starts[0][0] > 60000) SLOTS.starts.shift();
  const by = {};
  for (const [, w] of SLOTS.starts) by[w] = (by[w] ?? 0) + 1;
  return { perMinute: SLOTS.starts.length, total: SLOTS.total, alive: SLOTS.held.size, peak: SLOTS.peak, waiting: SLOTS.queue.length, by };
}
export function resetFleetctlRate() { SLOTS.starts.length = 0; SLOTS.total = 0; SLOTS.peak = SLOTS.held.size; SLOTS.same.clear(); }
// Task P8.SS1.SH1.T87: a model call (`hold suggest`, most of a minute each, one per open decision, asked after the
// Decisions page was drawn and still asking after the owner left it) runs in its own lane of MAX_MODEL, never in
// the screens' read slots. In the read slots, the owner's Plan page waited behind them: GambitFighters' Plan stayed
// on its loading skeleton for minutes while its own reads take a tenth of a second.
export const MAX_MODEL = 1;
const MODEL_CALLS = [["hold", "suggest"]];
export function isModelCall(args) {
  const a = (args ?? []).map(String);
  const i = a[0] === "--fleet" ? 2 : 0;
  return MODEL_CALLS.some((w) => w.every((x, k) => a[i + k] === x));
}
const MODEL = (SLOTS.model ??= { held: new Map(), queue: [] });
// Task P33.SS1.SH2.T10: `screen sleep` (sleepMs) only waits. In the read slots the minute a pressed Task's row says "Started" held
// one of the two, and a page's read stood behind it for 12 s. It starts at once, in a lane that holds no one up.
const isWaitCall = (args) => String(args?.[0]) === "screen" && String(args?.[1]) === "sleep";
const WAITS = { held: new Map() };
// A read for the spacedock the owner has on screen (its `--root` is that spacedock's folder) goes to the front of
// the queue: the page he is looking at never waits behind the other screens' background reads.
function forScreen(args) {
  const a = (args ?? []).map(String);
  if (!isReadCall(a)) return false;
  const slug = slugOnScreen();
  const path = slug ? cachedSpacedock(slug)?.path : null;
  if (!path) return false;
  const i = a.indexOf("--root");
  return i >= 0 && a[i + 1] === String(path);
}
export const fleetctlModelLane = () => ({ alive: MODEL.held.size, waiting: MODEL.queue.length });
// Takes back what is long overdue, then starts waiting calls while there is room.
function pump(now = Date.now()) {
  for (const [tok, until] of SLOTS.held) if (now > until) SLOTS.held.delete(tok);
  for (const [tok, until] of MODEL.held) if (now > until) MODEL.held.delete(tok);
  for (const [k, m] of SLOTS.same) if (now > m.until) SLOTS.same.delete(k);
  while (SLOTS.held.size < MAX_ALIVE && SLOTS.queue.length) SLOTS.queue.shift()();
  while (MODEL.held.size < MAX_MODEL && MODEL.queue.length) MODEL.queue.shift()();
}
const startWords = (args) => { const a = args.map(String); const i = a[0] === "--fleet" ? 2 : 0; return a.slice(i, i + 2).join(" "); };
function countStart(args) {
  const now = Date.now();
  SLOTS.total++;
  SLOTS.starts.push([now, startWords(args)]);
  fleetctlRate(now); // drops starts older than a minute
}
// A read with these words that a replaced build left unanswered is no longer joined by a new one.
export function forgetMerged(words) {
  const has = words.map((w) => JSON.stringify(String(w))).join(",");
  for (const key of SLOTS.same.keys()) if (key.includes(has)) SLOTS.same.delete(key);
}
// A free slot starts the program at once (in the same tick); only a call that has to wait is deferred.
export function execFleetctl(args, options) {
  pump();
  const key = options?.stdin === undefined && isReadCall(args) ? JSON.stringify(args.map(String)) : null;
  const merged = key ? SLOTS.same.get(key) : null;
  if (merged) return merged.p;
  const limit = (Number(options?.timeout) || 60000) + GRACE;
  const model = !options?.urgent && isModelCall(args);
  const waits = isWaitCall(args);
  const lane = model ? MODEL : waits ? WAITS : SLOTS;
  const p = new Promise((go) => {
    const start = () => {
      const tok = {};
      lane.held.set(tok, Date.now() + limit);
      if (!model) SLOTS.peak = Math.max(SLOTS.peak, SLOTS.held.size);
      countStart(args);
      go(execFleetctlNow(args, options).finally(() => { lane.held.delete(tok); pump(); }));
    };
    // An owner's action (`urgent`: Record decision) starts at once, beside whatever runs: it never waits behind
    // the screens' background reads (task P8.SS1.SH1.T81: Decide stayed on "Working…" while two `hold suggest`
    // model calls held both slots and a dozen more waited ahead of it).
    if (model) { if (MODEL.held.size < MAX_MODEL) start(); else MODEL.queue.push(start); }
    else if (options?.urgent || waits || SLOTS.held.size < MAX_ALIVE) start();
    else if (forScreen(args)) SLOTS.queue.unshift(start);
    else SLOTS.queue.push(start);
  });
  if (key) {
    SLOTS.same.set(key, { p, until: Date.now() + 2 * limit });
    const drop = () => { if (SLOTS.same.get(key)?.p === p) SLOTS.same.delete(key); };
    p.then(drop, drop);
  }
  return p;
}
async function execFleetctlNow(args, options) {
  const read = primeFleetctl();
  const known = Boolean(FB.read);
  const run1 = () => runHere(fleetctlBin(), fleetctlArgv(args), options);
  try {
    let r;
    try { r = await run1(); } catch (e) {
      if (known) throw e;
      await read;
      if (!FB.command) throw e;
      r = await run1();
    }
    noteFleetctl(null);
    return r;
  } catch (e) {
    noteFleetctl(e);
    throw e;
  }
}
// P1.SS2.SH1.T10: macOS keeps ~/Documents, ~/Desktop and ~/Downloads from the Herdr window and from every program
// it starts ("Operation not permitted"), and every Mac spacedock lives under ~/Documents: each local spacedock showed
// empty (its chat "No messages yet", wipEout 0 tasks). herdr-core may read them, so on a Mac this computer's fleetctl
// calls run through it (`hc exec`, which passes the output and exit code through) and a file in those folders is read
// through it (`hc file read`). A call with standard input (a secret) still starts here: the core's exec takes no input
// from a mod, a secret never goes into a file or an argument, and secrets live in the fleet home, which is not kept.
export const throughCore = (h = home()) => hostOs(h) === "macos";
const KEPT = /^\/Users\/[^/]+\/(Documents|Desktop|Downloads)(\/|$)/;
export const keptFolder = (path, h = home()) => throughCore(h) && KEPT.test(slash(path));
// hc exec's argument list: its time limit is in whole seconds, at most 600.
export function coreExecArgs(command, args = [], options = {}) {
  const secs = Math.min(600, Math.max(1, Math.ceil((Number(options?.timeout) || 60000) / 1000)));
  return ["exec", "--timeout", String(secs), ...(options?.cwd ? ["--cwd", String(options.cwd)] : []), "--", String(command), ...args.map(String)];
}
const coreError = (r) => { try { return JSON.parse(r.stdout || r.stderr || "{}")?.error ?? null; } catch { return null; } };
// The app's hc() takes no time limit and stops at 30 s whatever `--timeout` asks, so a longer call starts the `hc`
// program itself, whose limit is ours to set (task P30.SS2.SH5.T14: a Merge press on a busy Mac read as refused).
// The core's own limit ends the program first; ours is a little later, for a core that never answers.
const HERDR_HC_MS = 30000;
const NO_PROGRAM = /not found|no such file|cannot (start|find)|not installed/i;
async function hcFor(argv, command) {
  const secs = Number(argv[2]);
  if (secs * 1000 <= HERDR_HC_MS) return hc(argv);
  try { return await exec("hc", argv, { timeout: Math.min(600000, secs * 1000 + 5000) }); } catch (e) {
    if (isTimeoutError(e)) throw new Error(`${command} took longer than ${secs} s and was stopped`);
    if (NO_PROGRAM.test(String(e?.message ?? e))) return hc(argv); // never started, so asking again is safe
    throw e;
  }
}
// Runs one program through herdr-core. A program that cannot start, or runs past its limit, throws as exec does.
export async function coreExec(command, args = [], options = {}) {
  const argv = coreExecArgs(command, args, options);
  const r = await hcFor(argv, command);
  if (r.code === 124 && /\[hc\] timed out/.test(r.stderr ?? "")) throw new Error(`${command} took longer than ${argv[2]} s and was stopped`);
  const e = r.code !== 0 ? coreError(r) : null;
  if (e?.kind === "spawn_failed") throw new Error(e.message || `cannot start ${command}`);
  return r;
}
function runHere(command, args, options) {
  if (options?.stdin !== undefined || options?.on || !throughCore()) return exec(command, args, options);
  return coreExec(command, args, options);
}
// A file in a kept folder, read through herdr-core: its text, or null when there is no such file.
export async function readKept(path) {
  const r = await hc(["file", "read", String(path)]);
  if (r.code === 0) return r.stdout ?? "";
  if (coreError(r)?.kind === "not_found") return null;
  throw new Error(coreError(r)?.message || r.stderr || `could not read ${path}`);
}
// A text file wherever it is: through herdr-core when it is in a kept folder, else read here. null: no such file.
export const readHere = (path) => (keptFolder(path) ? readKept(path) : readTextFile(path));
// The fleet home (settings, secrets, the screens' own files): `fleetctl fleet home` says where it is, so a
// FLEET_HOME override is honoured. Until that answer is in (primeFleetHome), the platform default is used.
const FH = (globalThis.__fvFleetHome ??= { dir: null, p: null });
export function defaultFleetHome(platform) {
  const h = slash(home());
  // The OS comes from the home folder's form first: the Herdr window's runtime gives a `process` whose platform is not
  // the machine's (the real window on the Mac, 20 Dec, task P10.SS1.SH1.T183: it read ~/.local/share/fleetcommand and
  // found no settings and no spacedocks). `process.platform` only when the home folder says nothing (Linux).
  const p = platform || ({ windows: "win32", macos: "darwin" })[hostOs(h)] || (typeof process !== "undefined" ? process.platform : "") || "";
  if (p === "win32") return `${h}/AppData/Local/FleetCommand`;
  if (p === "darwin") return `${h}/Library/Application Support/FleetCommand`;
  return `${h}/.local/share/fleetcommand`;
}
// A throwaway window (its Herdr home is a temporary folder: a proof or a test) runs on a throwaway fleet home that only
// fleetctl can name. The guess from the user's home folder is the owner's real one, whose chat such a window drew while
// it loaded (task P36.SS12.SH1.T2): until the answer it reads a folder that holds nothing.
function guessedFleetHome() {
  const guess = defaultFleetHome();
  const own = slash(appHome());
  return temporaryFolder(own) && !temporaryFolder(guess) ? `${own}/fleet-home-not-named-yet` : guess;
}
export const fleetHome = () => FH.dir ?? guessedFleetHome();
export function primeFleetHome() {
  FH.p ??= (async () => {
    // Task P26.SS4.SH1.T1: one cheap program on this machine says where the fleet home is; the fleet-wide read (a
    // half-minute fan-out to every machine) is started only when this fleetctl cannot say (one older than `fleet home`).
    {
      const r = await fleetctlNow("local", ["fleet", "home"], { json: true }, 20000).catch(() => null);
      const d = typeof r?.json?.home === "string" ? slash(r.json.home) : "";
      if (d) { FH.dir = d; return; }
    }
    const f = await fleetData(); // the fleet-wide refresh carries it (plan task 157)
    const dir = typeof f?.home?.home === "string" ? slash(f.home.home) : "";
    if (dir) FH.dir = dir; else FH.p = null; // not answered: use the default now, ask again next time
  })();
  return FH.p;
}
export function resetFleetHome() { FH.dir = null; FH.p = null; }
// Files the screens keep for one spacedock (activity cache, nudges, handoff notes, status), in the fleet home.
export const projectsRoot = () => `${fleetHome()}/screen/projects`;
export const projectDir = (slug) => `${projectsRoot()}/${String(slug ?? "").replace(/[^A-Za-z0-9._-]/g, "-")}`;
export const hpCmd = () => [fleetctlBin(), ...FB.args].join(" ");
export const sshAlias = (vm) => `herdr-${vm}`;

// The system this app runs on, read from the home folder's shape (the mod has no process object):
// "windows" (C:\\Users\\x or \\\\server), "macos" (/Users/x) or "linux".
export const hostOs = (h = home()) => {
  const p = String(h ?? "");
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\")) return "windows";
  return p.startsWith("/Users/") ? "macos" : "linux";
};
// The program that opens a folder or a link with the system's default handler.
export const openerFor = (os) => (os === "windows" ? "explorer.exe" : os === "macos" ? "open" : "xdg-open");
// Opens a folder or link; rejects when the opener is missing or fails.
export async function openPath(target, os = hostOs()) {
  const r = await exec(openerFor(os), [String(target)]);
  // explorer.exe exits 1 even when it opened the folder.
  if (r && r.code && os !== "windows") throw new Error(String(r.stderr || `exit ${r.code}`));
  return r;
}

// ------------------------------------------------------------ navigation
// shared("mp.view"): { kind: "project", slug, tab } | { kind: "vm", name, tab } | { kind: "secrets" } | { kind: "settings" }
// | { kind: "dashboard" } (global overview; the start view when no project is open)
export const view = () => shared("mp.view") ?? (shared("mp.project") ? { kind: "project", slug: shared("mp.project"), tab: "overview" } : { kind: "dashboard" });
// The project whose conversation and data are shown: the open project, else the last one opened.
export const currentSlug = () => { const v = shared("mp.view"); return (v?.kind === "project" && v.slug) || (shared("mp.project") ?? null); };
// opts.keepSpace: show the spacedock's page but leave the window on the space it shows now. Used after Delete
// project: the next spacedock is picked only to have a page to show, and must not move the owner to its space
// (task P8.SS1.SH1.T10: deleting a scratch project switched his active space to FleetCommand).
export function selectProject(slug, tab, opts = {}) {
  const planned = (k) => k === "plan" || k === "board";
  // Task P30.SS2.SH4.T12: the First Mate's plan is FleetCommand's, so that page opens.
  if (planned(tab) && !demo()) slug = planSlugOf(slug) ?? slug;
  setShared("mp.project", slug);
  const v = view();
  // The tab carries over to the next spacedock, except an agent's page: that agent is the last spacedock's
  // (task 154: the header said "agent" over the new spacedock's Overview). Nor does Plan to a space that has no plan of its own:
  // the First Mate's, opened from a project's Plan, said "not inside a git repository: .".
  const kept = v.kind === "project" && v.tab !== "agent" && !(planned(v.tab) && !demo() && planSlugOf(slug) !== slug) ? v.tab : null;
  setShared("mp.view", { kind: "project", slug, tab: tab ?? kept ?? "overview" });
  // The terminals always follow the selected project. Several places select a project without
  // switching the window to its space, which left the terminal area on the last space shown (for example
  // a firstmate worker's tab while "firstmate" was selected), so typing went to the wrong agent.
  if (slug && !opts?.keepSpace) loadProject(slug).then((p) => { if (p && shared("mp.project") === slug) openProjectSpace(p); }).catch(() => {});
}
// A spacedock was renamed: every shared selection that holds its old slug follows it to the new one.
export function renameSelection(oldSlug, newSlug) {
  if (!oldSlug || oldSlug === newSlug) return;
  if (shared("mp.project") === oldSlug) setShared("mp.project", newSlug);
  const v = shared("mp.view");
  if (v?.kind === "project" && v.slug === oldSlug) setShared("mp.view", { ...v, slug: newSlug });
  const tp = shared("mp.taskPanel");
  if (tp?.slug === oldSlug) setShared("mp.taskPanel", { ...tp, slug: newSlug });
}
// Two spacedock paths name the same folder when they agree after separators, "." / ".." segments,
// a trailing slash and (for drive-letter paths, which are case-insensitive) case are normalised.
export function samePath(a, b) {
  const norm = (x) => {
    const s = String(x ?? "").trim().replace(/\\/g, "/");
    const drive = /^[A-Za-z]:/.test(s);
    const unc = s.startsWith("//");
    const out = [];
    for (const seg of s.split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === ".." && out.length && out[out.length - 1] !== "..") out.pop(); else out.push(seg);
    }
    const joined = (unc ? "//" : s.startsWith("/") ? "/" : "") + out.join("/");
    return drive ? joined.toLowerCase() : joined;
  };
  const x = norm(a);
  return x !== "" && x === norm(b);
}
export const openTab = (tab) => setShared("mp.view", { ...view(), tab });

// ------------------------------------------------------------ focus manager (overlays)
// A dialog, the palette, a popover or the project menu takes the keyboard; when it goes, nothing in the main
// window has it any more and keys do nothing until a click. So every overlay open remembers the F6 zone that
// had the keyboard (activity, sidebar, header, view, chat, status; the row inside a zone is kept by the zone
// itself: explorer kbSel, view navSel, header tab, chat composer) and every close path gives it back:
// overlay copies from their close() hook (main.js: submit, Enter, Esc, Cancel, outside click, overlay.close),
// popovers from on_open_change(false) / their pick. The give-back runs a beat later from a long-lived copy
// (pumpFocus in the sidebar's render), and only when no other overlay of ours is still open and nothing asked
// for the keyboard meanwhile (a palette command such as "Explorer: Agents", or a form opening a panel, wins).
const FOCUS_ZONES = ["activity", "sidebar", "header", "view", "chat", "status"];
const FOCUS_DELAY = 90; // ms: lets the overlay's copy go and a follow-up overlay (palette → form) open first
const fm = () => (globalThis.__fvFocusMem ??= { zone: null, at: 0, open: [], pending: null, log: [] });
const fmLog = (m, s) => { m.log.push(`${new Date().toISOString().slice(11, 23)} ${s}`); if (m.log.length > 12) m.log.shift(); };
// The zone whose focus handle has the keyboard now (handles registered in globalThis.__fvFH), else null.
export function focusedZone() {
  const fh = globalThis.__fvFH ?? {};
  for (const z of FOCUS_ZONES) { try { if (fh[z]?.is_focused()) return z; } catch {} }
  return null;
}
// Call right before opening an overlay or a popover. An overlay opened from another one (palette → form)
// keeps the zone from before the first.
export function rememberFocus(what) {
  const m = fm();
  const z = focusedZone();
  m.open = m.open.filter((x) => Date.now() - x.seen < 60000);
  if (z || !m.open.length) m.zone = z ?? globalThis.__fvZone ?? "view";
  m.at = Date.now();
  m.pending = null;
  fmLog(m, `remember ${what ?? ""} → ${m.zone}`);
}
// Overlay copies report themselves (main.js init / render / close). `seen` is bumped on every render of the
// copy: restoreFocus re-renders every live copy, so an entry not seen since (a copy dropped by a hot reload
// without its close()) is stale and does not block the give-back.
export function overlayOpened(id) { const m = fm(); if (id && !m.open.some((x) => x.id === id)) m.open.push({ id, seen: Date.now() }); }
export function overlaySeen(id) { const x = fm().open.find((o) => o.id === id); if (x) x.seen = Date.now(); }
export function overlayClosed(id, what) { const m = fm(); m.open = m.open.filter((x) => x.id !== id); restoreFocus(what ?? "overlay"); }
// Asks for the remembered zone back (idempotent; the long-lived copies do it in pumpFocus).
export function restoreFocus(why) {
  const m = fm();
  m.pending = { why: why ?? "", at: Date.now() };
  fmLog(m, `restore? ${why ?? ""}`);
  setShared("mp.focusRestore", m.pending.at); // re-renders every copy, so pumpFocus runs
}
export function pumpFocus(cx) {
  const m = fm();
  const p = m.pending;
  if (!p || p.timer) return;
  p.timer = true;
  cx.timer.after(FOCUS_DELAY, (cx) => {
    if (m.pending !== p) return;
    m.pending = null;
    m.open = m.open.filter((x) => x.seen >= p.at || Date.now() - x.seen < 2000);
    if (m.open.length) { fmLog(m, `skip: still open ${m.open.map((x) => x.id).join(",")}`); return; }
    const fr = shared("mp.focus");
    if (fr?.at > m.at && fr.by !== "restore") { fmLog(m, `skip: focus asked (${fr.to})`); return; }
    let z = m.zone ?? globalThis.__fvZone ?? "view";
    if (z === "sidebar" && shared("mp.leftCollapsed")) z = "view";         // explorer folded since
    if (z === "chat" && (shared("mp.chatHidden") || shared("mp.rightCollapsed"))) z = "view";
    if (focusedZone() === z) { fmLog(m, `ok: ${z} already focused`); return; }
    // The main window back to the front when an overlay window had the platform focus.
    try { const w = globalThis.window; if (w?.is_window_active && !w.is_window_active()) w.activate_window(); } catch {}
    fmLog(m, `→ ${z}`);
    modOf("shortcuts", () => import("./shortcuts.js")).then((s) => s.focusTo(z, { by: "restore" })).catch(() => {});
    cx.notify();
  });
}
// Popover helper: on_open_change(o) → popFocus(o).
export const popFocus = (o, what = "popover") => (o ? rememberFocus(what) : restoreFocus(what));
// For the dev bridge.
export function focusDebug() {
  const m = fm();
  return { focused: focusedZone(), hvZone: globalThis.__fvZone ?? null, remembered: m.zone, open: m.open.map((x) => x.id), pending: m.pending, log: [...m.log],
    handles: Object.keys(globalThis.__fvFH ?? {}), windowActive: (() => { try { return globalThis.window?.is_window_active?.() ?? null; } catch (e) { return String(e?.message ?? e); } })() };
}
export const openVm = (name, tab = "overview") => setShared("mp.view", { kind: "vm", name, tab });
export const openSecrets = () => setShared("mp.view", { kind: "secrets" });
export const openSettings = () => setShared("mp.view", { kind: "settings" });
export const openClipboard = () => setShared("mp.view", { kind: "clipboard" });
export const openArtifacts = () => setShared("mp.view", { kind: "artifacts" });
export const openMailbox = () => setShared("mp.view", { kind: "mailbox" });
/** The one "Needs you" number: the activity bar, the Mailbox's header, the LCARS bar and the Dashboard show it (null: not read yet). */
export const needsYouNow = () => needsYouTotal(shared("mp.mailboxN"), decisionsPart(shared("mp.decisions")));
export const openDecisions = () => setShared("mp.view", { kind: "decisions", at: Date.now() });
export const openDashboard = () => setShared("mp.view", { kind: "dashboard" });
// Command palette (Ctrl+K; again closes). Lazy import: palette.js imports this file.
export const openPalette = () => modOf("palette", () => import("./palette.js")).then((m) => m.openPaletteToggle());
// An agent that needs you: live "blocked" or an open question/approval (attention.js publishes mp.waiting).
// `slug`: the agent's repo. Two repos' Commanders share a name when their tasks share an id (task P10.SS1.SH1.T73),
// so a wait recorded in another repo is not this agent's.
export const isWaiting = (name, live, slug = null) => live?.status === "blocked" || (shared("mp.waiting") ?? []).some((w) => w.name === name && (slug == null || w.slug == null || w.slug === slug));
export function showCenter(child) {
  run("layout.select", { stack: "mp-center", child });
  setShared("mp.center", child);
}
export const centerShown = () => shared("mp.center") ?? "mp-view";
// Task 163: a layout tree sent with layout.set is the layout file, whose centre stack says "active": "mp-view".
// Sending it as read put the page back over the terminal while "mp.center" still said terminals. Every tree the
// mod sends goes through this first: the stack keeps what is on screen.
export function keepCenter(tree, child = centerShown()) {
  const walk = function walk(n) {
    if (!n || typeof n !== "object") return;
    if (n.id === "mp-center" && n.type === "stack" && (n.children ?? []).some((c) => c?.id === child)) n.active = child;
    for (const c of n.children ?? []) walk(c);
  };
  walk(tree);
  return tree;
}
// A layout that was just built (start, layout.switch, the rebuild after an upgrade, layout.reset) shows its file's
// "mp-view". The centre view calls this when it starts, so the terminal that was on screen stays there.
export function restoreCenter() {
  const c = centerShown();
  if (c !== "mp-view") { try { run("layout.select", { stack: "mp-center", child: c }); } catch {} }
  return c;
}

// ------------------------------------------------------------ base64 (UTF-8, for remote shell calls)
const B64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export const b64 = (str) => {
  const s0 = String(str);
  const b = [];
  for (let i = 0; i < s0.length; i++) {
    let c = s0.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s0.length) {
      const d = s0.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) b.push(c);
    else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else b.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  let out = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64_ALPHA[(n >> 18) & 63] + B64_ALPHA[(n >> 12) & 63] + (i + 1 < b.length ? B64_ALPHA[(n >> 6) & 63] : "=") + (i + 2 < b.length ? B64_ALPHA[n & 63] : "=");
  }
  return out;
};

// ------------------------------------------------------------ fleetctl engine
const stripBom = (s) => String(s ?? "").replace(/^\uFEFF/, "");

function tryJson(text) {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

function parseJsonError(text) {
  if (!text) return null;
  const direct = tryJson(text);
  if (direct && typeof direct === "object" && !Array.isArray(direct) && "error" in direct) return direct.error;
  // Warnings may precede a trailing JSON error line on stderr.
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const parsed = tryJson(lines[i]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "error" in parsed) return parsed.error;
  }
  return null;
}

function cleanFleetctlErr(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^fleetctl(?:\s+[a-z0-9-]+)*:\s*/i, ""))
    .join("\n")
    .trim();
}

export function buildEngineArgs(positional, options = {}) {
  const args = [];
  for (const p of positional ?? []) args.push(String(p));
  for (const [k, v] of Object.entries(options ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    args.push(`--${k}`);
    if (v !== true) args.push(Array.isArray(v) ? v.join(",") : String(v));
  }
  return args;
}

// Engine commands the screens call that fleetctl has no command for (docs/verb-map.md: planned or
// dropped). hp() answers these without running fleetctl, and screens hide the control with
// engineHas(). Matched on the first word, or on the first two for the grouped ones.
// Machine management by password (a machine's password, its sudo password, its key) stays here
// out of scope; the task verbs, berth diff, berth merge, attach / detach and Delete machine
// (`sector rm`) have a command (toFleetctlCalls below names each one).
const NO_ENGINE_COMMAND = new Set([
  "lock", "unlock", "maintain", "install",
  "vm add", "vm set", "vm sudo", "vm password", "vm trust",
  "project docs",
  "worktree prune",
  "mr show", "mr approve", "mr comment",
  "task release",
  "nudges flush",
]);
const engineKey = (positional) => {
  const [a, b] = (positional ?? []).map(String);
  if (NO_ENGINE_COMMAND.has(a)) return a;
  return b !== undefined && NO_ENGINE_COMMAND.has(`${a} ${b}`) ? `${a} ${b}` : null;
};
export const engineHas = (...positional) => engineKey(positional) === null;
// The engine command each form ends in; a form whose command fleetctl does not have is not opened.
const FORM_COMMAND = { "vm-add": ["vm", "add"], "vm-import": ["vm", "add"], "vm-edit": ["vm", "set"], "vm-sudo": ["vm", "sudo"], "vm-password": ["vm", "password"], "vm-attach": ["project", "attach"], "task-assign": ["task", "assign"] };
export const formAvailable = (kind) => !FORM_COMMAND[kind] || engineHas(...FORM_COMMAND[kind]);
export const engineMissing = (positional) => {
  const key = engineKey(positional);
  if (key === null) return null;
  const message = `"${key}" is not available in fleetctl yet`;
  return { ok: false, out: "", json: null, err: message, error: { kind: "unavailable", message } };
};

const GROUPED = new Set(["vm", "project", "worktree", "mr", "task", "nudges", "agent", "berth", "ship", "secret", "source", "spacedock", "plan"]);
// A fleetctl that does not know a command prints its usage; name the command that failed.
export function parseEngineResult(r, { json: expectJson = false, command } = {}) {
  const out = stripBom(r?.stdout).trim();
  const rawErr = stripBom(r?.stderr).trim();
  if (r?.code === 0) {
    let json = null;
    if (out && (expectJson || out.startsWith("{") || out.startsWith("["))) {
      const parsed = tryJson(out);
      if (parsed !== undefined) json = parsed;
    }
    return { ok: true, out, json, err: "", error: null };
  }
  const errPayload = parseJsonError(rawErr) ?? parseJsonError(out);
  if (errPayload !== null) {
    const error = typeof errPayload === "object"
      ? errPayload
      : { kind: "error", message: String(errPayload) };
    const err = String(error.message ?? error.kind ?? rawErr) || `exit code ${r?.code ?? 1}`;
    return { ok: false, out, json: null, err, error };
  }
  const cleaned = cleanFleetctlErr(rawErr);
  const usage = /^usage:/i.test(cleaned) || (!cleaned && /^usage:/i.test(out));
  const named = command ? `fleetctl ${command.slice(0, GROUPED.has(command[0]) ? 2 : 1).join(" ")}` : "the command";
  const err = usage
    ? `${named} is not a fleetctl command`
    : cleaned || (r?.code != null ? `exit code ${r.code}` : "fleetctl failed");
  return { ok: false, out, json: null, err, error: null };
}

// The screens were written against HyperView, whose commands took `--p <spacedock>` and `--as <name>`.
// fleetctl has neither: it picks the spacedock from `--root <path>` (or the current folder) and, for the
// commands below, takes only the options it documents. Translate here, once, for the commands whose HyperView
// form differs; every other call passes through unchanged.
//   task start|block|done|set  --root <path>; no --as, --reason or --note
//   task rm                    --root <path>
//   task note <id> <text>      --root <path> --by <name>
//   task assign <id>           --root <path> --for <agent>
//   task handoff <id>          --root <path> --to <agent> --note <text> --by <name>
//   approve|reject <id>        --root <path>; the revise note stays (--note)
//   worktree diff <id>         berth diff <id> --repo <path>
//   worktree merge <id>        berth merge <id> --repo <path>
//   git|fs <verb> (tid)        --repo <path> --task <tid> --json
//   project attach|detach <m>  spacedock attach|detach <m> --spacedock <path>
//   agent set|rm|join          the roster is fleet-wide: no spacedock option
//   secret share|unshare       --with <agent>: one call for each agent of the spacedock
//   say <text>                 say <to> <text> --from <name> --root <path>; no --task
//   usage                      --repo <path>
//   project set                spacedock set <name>
function leadOfSpacedock(sd) {
  const l = (sd.agents ?? []).find((x) => x?.lead);
  return l ? String(l.name) : "none";
}
function spacedockOf(p, resolve) {
  const sd = resolve(p);
  if (!sd) throw new Error(`unknown spacedock ${p}`);
  return sd;
}
export function toFleetctlCalls(positional, options = {}, resolve = cachedSpacedock) {
  const pos = (positional ?? []).map(String);
  // Revoke: fleetctl's word is `secret remove` (the screens say rm).
  if (pos[0] === "secret" && pos[1] === "rm") pos[1] = "remove";
  const opts = { ...(options ?? {}) };
  const [a, b] = pos;
  // Delete machine: the screen has already asked (its own confirm step), so the command gets --yes.
  // It forgets the machine in this fleet's list only; the machine itself is untouched.
  if (a === "vm" && b === "rm" && pos.length === 3) return [{ positional: ["sector", "rm", pos[2]], options: { ...opts, yes: true } }];
  const decision = a === "approve" || a === "reject";
  const scoped = (a === "task" && ["start", "block", "done", "set", "rm", "note", "assign", "handoff"].includes(b))
    || (a === "agent" && (b === "set" || b === "rm" || b === "join"))
    || (a === "secret" && (b === "share" || b === "unshare"))
    || (a === "say" && pos.length === 2)
    || a === "approve" || a === "reject"
    || a === "usage"
    || decision
    || (a === "worktree" && (b === "diff" || b === "merge"))
    || ((a === "git" || a === "fs") && "p" in opts)
    || (a === "project" && ["set", "rm", "attach", "detach"].includes(b));
  if (!scoped || !("p" in opts || "as" in opts)) return [{ positional: pos, options: opts }];
  const { p, as, to, note, tid } = opts;
  delete opts.tid;
  // `task block` takes the reason (fleetctl stores it); no other verb here has one.
  const keepReason = a === "task" && b === "block";
  for (const k of ["p", "as", "reason", "note", "to", "task"]) if (!(k === "reason" && keepReason)) delete opts[k];
  const call = (words, extra, sd) => ({
    positional: sd && !isLocalFleet(sd.fleet) && opts.fleet === undefined ? ["--fleet", String(sd.fleet), ...words] : words,
    options: { ...opts, ...extra },
  });
  // The screens name risk levels careful / balanced / autonomous; fleetctl takes low / medium / high.
  if (a === "agent" && opts.risk != null) opts.risk = ({ careful: "low", balanced: "medium", autonomous: "high" })[opts.risk] ?? opts.risk;
  if (a === "agent") return [call(pos, {})];
  const sd = spacedockOf(p, resolve);
  // `task assign <id>` (the Reassign form, "for" = the agent) is `task set <id> --assignee <agent>`: the plan records who a task is for.
  if (a === "task" && b === "assign") {
    const who = opts.for == null || opts.for === "team" || opts.for === "" ? "none" : opts.for === "@lead" ? leadOfSpacedock(sd) : String(opts.for);
    delete opts.for;
    return [call(["task", "set", pos[2]], { root: sd.path, assignee: who }, sd)];
  }
  if (a === "task" && b === "note") return [call(pos, { root: sd.path, ...(as ? { by: as } : {}) }, sd)];
  if (a === "task" && b === "handoff") return [call(pos, { root: sd.path, ...(to ? { to: String(to) } : {}), ...(note ? { note: String(note) } : {}), ...(as ? { by: as } : {}) }, sd)];
  if (a === "task") return [call(pos, { root: sd.path }, sd)];
  if (decision) return [call(pos, { root: sd.path, ...(note ? { note: String(note) } : {}) }, sd)];
  if (a === "worktree") return [call(["berth", b, ...pos.slice(2)], { repo: sd.path }, sd)];
  // `git diff|files|show` and `fs tree|read|stat` (the Changes tab's tiered loading, file tree and file view) name the Task with `tid`.
  if (a === "git" || a === "fs") return [call(pos, { repo: sd.path, task: String(tid), json: true }, sd)];
  // The spacedock is named by its folder: two fleets may hold one of the same name.
  if (a === "project" && (b === "attach" || b === "detach")) return [call(["spacedock", b, ...pos.slice(2)], { spacedock: sd.path }, sd)];
  if (a === "usage") return [call(pos, { repo: sd.path }, sd)];
  // `project rm` is `fleetctl decommission <folder>`: it refuses a berth with unlanded work, and keeps the repository.
  if (a === "project" && b === "rm") { delete opts.confirm; return [call(["decommission", sd.path], {}, sd)]; }
  if (a === "project") return [call(["spacedock", "set", sd.name], {}, sd)];
  // `approve|reject <id>`: an approval request in this spacedock's ledger; the note goes along (Revise).
  if (a === "approve" || a === "reject") return [call(pos, { root: sd.path, ...(note ? { note: String(note) } : {}) }, sd)];
  if (a === "say") return [call(["say", to ? String(to) : "all", pos[1]], { ...(as ? { from: as } : {}), root: sd.path }, sd)];
  // The roster is fleet-wide, so the agents alone cannot say which spacedock a secret is shared with: every
  // call also names the spacedock (plan task 164). Letting go of a spacedock is one call; fleetctl takes
  // the agents that sharing gave when the last spacedock lets go.
  if (opts.with) return [call(pos, { with: String(opts.with), spacedock: sd.name }, sd)];
  if (b === "unshare") return [call(pos, { spacedock: sd.name }, sd)];
  const who = (sd.agents ?? []).map((x) => String(x?.name ?? "")).filter(Boolean);
  return who.length ? who.map((w) => call(pos, { with: w, spacedock: sd.name }, sd)) : [call(pos, { spacedock: sd.name }, sd)];
}

// `input`: text for the command's standard input (a secret goes here, never into the arguments).
// A call toFleetctlCalls built with an empty folder: `--root ""`, `--repo ""`, `--spacedock ""` or `decommission ""`.
const FOLDER_OPTIONS = ["root", "repo", "spacedock"];
export function namesNoFolder(c) {
  if (FOLDER_OPTIONS.some((k) => c?.options?.[k] === "" || (k in (c?.options ?? {}) && c.options[k] == null))) return true;
  const pos = (c?.positional ?? []).map(String);
  const i = pos[0] === "--fleet" ? 2 : 0;
  return pos[i] === "decommission" && !pos[i + 1];
}
export async function hp(positional, options = {}, timeout = 60000, input = undefined) {
  // Safety net: the engine only knows its own spacedocks; for a firstmate project or a plain Herdr
  // space it would fail with an unknown-spacedock error. Callers handle these kinds themselves;
  // anything that still slips through gets a plain sentence instead of an engine error, and
  // fleetctl is not started for nothing.
  if (options && isHerdrSlug(options.p)) {
    const err = engineRefusal(options.p);
    return { ok: false, out: "", json: null, err, error: { kind: "refused", message: err }, refused: true };
  }
  let calls;
  try { calls = toFleetctlCalls(positional, options); } catch (e) {
    const msg = String(e?.message ?? e);
    return { ok: false, out: "", json: null, err: msg, error: { kind: "unknown_spacedock", message: msg } };
  }
  // Task P10.SS1.SH1.T223: a call that names its spacedock's folder but got none (the live values held the spacedock's
  // tasks but not its listing) looks the folder up first; with none found nothing is sent, never `--root ""`.
  const known = calls.some(namesNoFolder) ? cachedSpacedock(options?.p) : null;
  if (known) {
    const path = await spacedockRootOf(known.fleet, known.name);
    if (!path) {
      const err = noRootError(known.name, known.fleet);
      return { ok: false, out: "", json: null, err, error: { kind: "no_root", message: err } };
    }
    const resolve = (s) => (s === options.p ? { ...known, path, dir: known.dir || path } : cachedSpacedock(s));
    calls = toFleetctlCalls(positional, options, resolve);
  }
  let last = { ok: true, out: "", json: null, err: "", error: null };
  for (const c of calls) {
    last = await runFleetctl(c.positional, c.options, timeout, input);
    if (!last.ok) return last;
  }
  return last;
}
// Plan task 152: a read-only call is shared while it is in flight and its answer is kept for READ_TTL ms,
// so many screens asking for the same thing start one fleetctl program, not one each. Anything that
// can change state is never cached and drops every kept answer.
export const READ_TTL = 4000;
// `last` only says whether an answer differs from the one before it: above RAW_KEEP characters it keeps the answer's
// length and a 32-bit hash of SAMPLES characters spread over it and of its end, never the text (a plan export is some
// megabytes), and it keeps LAST_KEEP answers at most. Every character of 5.7 million took 476 ms of the window's script
// (2 Jan 2027), which is cut off; so a change that keeps the length and touches none of the sampled characters is
// missed. All that misses is that the timed reads do not quicken again: the answer itself is the caller's, whole.
const RAW_KEEP = 4096, LAST_KEEP = 64, SAMPLES = 32768, SAMPLED_END = 2048;
function answerSign(out) {
  if (typeof out !== "string" || out.length <= RAW_KEEP) return out;
  let h = 0x811c9dc5;
  const mix = (i) => { h = Math.imul(h ^ out.charCodeAt(i), 0x01000193); };
  const step = Math.max(1, Math.floor(out.length / SAMPLES));
  for (let i = 0; i < out.length; i += step) mix(i);
  for (let i = Math.max(0, out.length - SAMPLED_END); i < out.length; i++) mix(i);
  return `${out.length}:${h >>> 0}`;
}
/** Keeps what `key` answered; true when it differs from the last time. */
function answerChanged(key, out) {
  const sign = answerSign(out), differs = RC.last.get(key) !== sign;
  RC.last.delete(key); // set anew, so the oldest stands first
  RC.last.set(key, sign);
  if (RC.last.size > LAST_KEEP) RC.last.delete(RC.last.keys().next().value);
  return differs;
}
/** An answer past READ_TTL is never used again: it is not held either. */
function keepAnswer(key, r) {
  const now = Date.now();
  for (const [k, v] of RC.cache) if (now - v.at >= READ_TTL) RC.cache.delete(k);
  RC.cache.set(key, { at: now, r });
}
const RC = (globalThis.__fvReads ??= { cache: new Map(), flight: new Map(), last: new Map(), started: 0, changed: 0 });
const READ_ONLY = [
  ["land", "show"],
  ["screen", "snapshot"], ["screen", "fleet"], ["screen", "assimilations"], ["screen", "new-assimilation"], ["assimilation", "list"], ["assimilation", "show"], ["bug", "list"], ["bug", "show"], ["shipslog", "--json"], ["shipslog", "--all"], ["screen", "events"], ["spacedock", "ls"], ["spacedock", "list"], ["spacedock", "show"],
  ["fleet", "ls"], ["fleet", "home"], ["sector", "ls"], ["agent", "ls"], ["agent", "list"], ["plan", "ls"], ["plan", "list"],
  ["plan", "health"], ["plan", "export"], ["task", "list"], ["ship", "ls"], ["berth", "ls"], ["hold", "list"],
  ["fighter", "reservations"], ["pr", "list"], ["board"], ["topology"], ["secret", "list"],
  ["services", "list"], ["services", "choices"], ["services", "progress"], ["sector", "here"], ["usage"], ["stats"], ["spend", "panel"], ["spend"], ["waste"], ["limits"], ["watch", "supervisor"],
  ["mr", "show"], ["worktree", "diff"], ["berth", "diff"], ["bearings"], ["status"],
  ["git", "status"], ["git", "files"], ["git", "diff"], ["git", "show"], ["git", "log"],
  ["fs", "tree"], ["fs", "read"], ["fs", "stat"],
  ["agent", "template", "list"], ["agent", "template", "show"], // Agents > Templates (task P27.SS3.SH1.T3)
  ["agent", "kit", "list"], ["agent", "kit", "show"], // the New agent builder's kits (task P27.SS4.SH1.T3)
  ["director", "show"], ["director", "plan"], // Agents > Limits and each machine's Settings tab (task P27.SS2.SH1.T4); `plan` is a dry run
  ["mailbox", "marks"], // the Mailbox's marks on the plan home (task P10.SS1.SH1.T91)
  ["inbox", "list"], // an agent's steering inbox in its chat box (task P10.SS1.SH1.T136)
];
export function isReadCall(positional) {
  const p = (positional ?? []).map(String);
  const i = p[0] === "--fleet" ? 2 : 0;
  // The New agent builder's live preview (task P27.SS4.SH1.T3): `agent template new --dry-run` writes nothing, so it is a read;
  // without --dry-run it saves. Only a call that carries its options (the built arguments) can tell.
  if (p[i] === "agent" && p[i + 1] === "template" && p[i + 2] === "new") return p.includes("--dry-run");
  return READ_ONLY.some((r) => r.every((w, k) => p[i + k] === w));
}
export const fleetctlStarts = () => RC.started;
export function resetReads() { RC.cache.clear(); RC.flight.clear(); RC.last.clear(); RC.started = 0; RC.changed = 0; sharedReads().reset(); }
// Task P10.SS1.SH1.T237: some reads are shared by every window on this machine through a file in the fleet home
// (sharedreads.js), so more windows start no more programs.
const SR = (globalThis.__fvSharedReads ??= { reads: null });
export const sharedReadsFile = () => `${fleetHome()}/${SHARED_FILE}`;
export function sharedReads() {
  return (SR.reads ??= createSharedReads({
    read: () => readTextFile(sharedReadsFile()),
    write: (text, expected) => writeTextFile(sharedReadsFile(), text, expected),
  }));
}
// An event says something changed: answers older than `minAge` ms are dropped (a burst of events does not
// drop an answer that was only just read).
export function dropReads(minAge = 1500) {
  const now = Date.now();
  for (const [k, v] of RC.cache) if (now - v.at >= minAge) RC.cache.delete(k);
  sharedReads().drop(minAge);
}
// A change from here: kept answers and reads still running are both from before it, in every window.
function forgetReads() { RC.cache.clear(); RC.flight.clear(); RC.gen = (RC.gen ?? 0) + 1; sharedReads().changed().catch(() => {}); }
// One read, through the answers every window shares when it is one of those (sharedTtl), else started here.
function readNow(positional, options, timeout) {
  const ttl = sharedTtl(buildEngineArgs(positional, options));
  if (!ttl) return runFleetctlNow(positional, options, timeout);
  return sharedReads().get(JSON.stringify([positional, options ?? {}]), ttl, () => runFleetctlNow(positional, options, timeout));
}
async function runFleetctl(positional, options, timeout, input) {
  // A model call only keeps its suggestions (decision-suggestions.json, which no screen reads from the store): it
  // changes nothing the screens show, so it is not a change. As one, each of the Decisions page's asks threw away
  // every kept answer and made the page on screen wait for a new fleet-wide read (task P8.SS1.SH1.T87).
  if (input === undefined && isModelCall(buildEngineArgs(positional, options))) return runFleetctlNow(positional, options, timeout, input);
  if (input !== undefined || !isReadCall(buildEngineArgs(positional, options))) {
    forgetReads();
    RC.changed++;
    storeChanged(); // something was changed from here: the screens' next read is a new answer (plan task 157)
    const r = await runFleetctlNow(positional, options, timeout, input);
    // Again once it has answered: a timed refresh that started while the change ran took the first mark and
    // read the state before the change (task 166: after Commission the new spacedock was not in the list, so the
    // form opened another one).
    forgetReads();
    storeChanged();
    return r;
  }
  const key = JSON.stringify([positional, options ?? {}]);
  const kept = RC.cache.get(key);
  if (kept && Date.now() - kept.at < READ_TTL) return kept.r;
  let p = RC.flight.get(key);
  if (p && Date.now() - (p.at ?? 0) > (Number(timeout) || 60000) + GRACE) p = null; // left by a build that went away
  if (!p) {
    const gen = RC.gen ?? 0;
    p = readNow(positional, options, timeout)
      .then((r) => {
        // A read that started before a change from here ended answers with the state before it: it is not kept
        // (task 166: after Remove of the last agent the next read was that old answer, and the agent stayed on screen).
        // A failure is kept too: a failing call is not retried by every screen. Not one this window refused itself: it asked nobody.
        if ((RC.gen ?? 0) === gen && r.error?.kind !== "live_store_down") keepAnswer(key, r);
        if (r.ok && answerChanged(key, r.out)) RC.changed++; // an answer that differs: something changed
        return r;
      })
      .finally(() => { if (RC.flight.get(key) === p) RC.flight.delete(key); });
    p.at = Date.now();
    RC.flight.set(key, p);
  }
  return p;
}
async function runFleetctlNow(positional, options, timeout, input, urgent = false) {
  const missing = engineMissing(positional);
  if (missing) return missing;
  const args = buildEngineArgs(positional, options);
  // Task P26.SS5.SH1.T1 (D4): while the live store is down no read of another machine starts (no screen fleet, no
  // `--fleet` read): the pages keep the last values, marked "as of". Writes (an answer) still go.
  if (input === undefined && liveDown() && isCrossMachineRead(args)) {
    (globalThis.__fvLiveBlocked ??= { n: 0 }).n++;
    const why = LIVE.pending ? LIVE_PENDING_ERR : LIVE_DOWN_ERR;
    return { ok: false, out: "", json: null, err: why, error: { kind: "live_store_down", message: why } };
  }
  RC.started++;
  try {
    let r = await execFleetctl(args, { timeout, ...(input === undefined ? {} : { stdin: String(input) }), ...(urgent ? { urgent: true } : {}) });
    // Task P10.SS1.SH1.T234: a fleetctl from before `--input` (another machine not yet upgraded) refuses it; the
    // message still goes, without it.
    const at = args.indexOf("--input");
    if (at >= 0 && r?.code !== 0 && /unknown option --input/.test(String(r?.stderr ?? ""))) {
      r = await execFleetctl([...args.slice(0, at), ...args.slice(at + 2)], { timeout, ...(input === undefined ? {} : { stdin: String(input) }), ...(urgent ? { urgent: true } : {}) });
    }
    return parseEngineResult(r, { json: Boolean(options?.json), command: (positional ?? []).map(String) });
  } catch (e) {
    const msg = String(e?.message ?? e);
    return { ok: false, out: "", json: null, err: msg, error: { kind: "exec_failed", message: msg } };
  }
}
export const fleetctl = hp;
// Task P10.SS1.SH1.T66: one secret's value, read through `fleetctl secret get` (the same path as the command
// line), on the machine that holds it (another fleet: `--fleet <name>`, so a Mac secret is read through the Mac).
// Not through hp(): the answer is never cached, never shared with another caller and never kept by the read cache.
// The value is returned to the caller alone. An error is a fixed sentence or fleetctl's own stderr, which names
// the secret and never its value; standard output is dropped on a failure.
export const NO_VALUE_STORED = "no value stored";
// `urgent`: starts at once, never queued behind the screens' reads (task P30.SS1.SH1.T64: the live store's password waited
// for two slow programs at every start, and the link with it).
export async function readSecretValue(name, fleet, { urgent = false } = {}) {
  if (demo()) return { ok: false, missing: false, err: "Demo data holds no secret values." };
  const prefix = !fleet || fleet === "local" ? [] : ["--fleet", String(fleet)];
  let r;
  try { r = await execFleetctl([...prefix, "secret", "get", String(name)], { timeout: 30000, ...(urgent ? { urgent: true } : {}) }); } catch (e) {
    // `slow`: it ran out of time, which says nothing of the secret (task P30.SS1.SH1.T64).
    return { ok: false, missing: false, slow: isTimeoutError(e), err: `Could not run fleetctl: ${String(e?.message ?? e).split(/\r?\n/)[0]}` };
  }
  if (r?.code === 0) return { ok: true, value: stripBom(r.stdout).replace(/\r?\n$/, "") };
  const err = cleanFleetctlErr(stripBom(r?.stderr).trim()) || `exit code ${r?.code ?? 1}`;
  if (/is missing from the operating system's secret store/i.test(err)) return { ok: false, missing: true, err: NO_VALUE_STORED };
  return { ok: false, missing: false, err };
}
export const isLocalFleet = (fleet) => !fleet || fleet === "local";
// Task P8.SS1.SH1.T81: one fleetctl call the owner is waiting on (Record decision): it starts at once, never queued
// behind the screens' reads, is never cached or merged, and has its own time limit, after which the call fails
// with a sentence instead of leaving the dialog on "Working…". `write`: it changes something, so the screens'
// kept answers are dropped as for any other change.
export const URGENT_TIMEOUT = 45000;
export async function fleetctlUrgent(fleet, positional, { timeout = URGENT_TIMEOUT, write = true } = {}) {
  const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];
  const all = [...prefix, ...(positional ?? []).map(String)];
  if (write) { forgetReads(); RC.changed++; storeChanged(); }
  const r = await runFleetctlNow(all, {}, timeout, undefined, true);
  if (write) { forgetReads(); storeChanged(); }
  if (!r.ok && isTimeoutError(r.err)) {
    const where = isLocalFleet(fleet) ? "this computer" : String(fleet);
    return { ...r, err: `fleetctl ${(positional ?? []).slice(0, 2).join(" ")} on ${where} did not answer within ${Math.round(timeout / 1000)} s (${r.err}).` };
  }
  return r;
}
export function fleetctlFor(fleet, positional, options = {}, timeout = 60000, input = undefined) {
  const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];
  return fleetctl([...prefix, ...(positional ?? [])], options, timeout, input);
}
// Task P10.SS1.SH1.T183: one read the owner is looking at, started at once and never queued behind the screens' long
// reads (`screen fleet --snapshots` held both slots for 20 s and more, and the Projects page's cards waited behind it).
// Nothing is changed, so no kept answer is dropped.
export function fleetctlNow(fleet, positional, options = {}, timeout = 20000) {
  const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];
  return runFleetctlNow([...prefix, ...(positional ?? []).map(String)], options, timeout, undefined, true);
}
/**
 * A text file on this machine (`machine` null) or on another one herdr-core reaches (`hc file read --on`), with no
 * size cap (the app's own read stops at 1 MiB, and a plan file is several). { ok, text } or { ok: false, offline, err }:
 * `offline` when herdr-core cannot reach that machine, which it says at once.
 */
export async function readFileOn(machine, path) {
  let r;
  try {
    r = await hc(["file", "read", ...(machine ? ["--on", String(machine)] : []), String(path)]);
  } catch (e) {
    return { ok: false, offline: false, err: String(e?.message ?? e).split(/\r?\n/)[0] };
  }
  if (r?.code === 0) return { ok: true, text: r.stdout ?? "" };
  const e = coreError(r);
  return { ok: false, offline: e?.kind === "unavailable", missing: e?.kind === "not_found", err: String(e?.message || r?.stderr || `exit code ${r?.code}`).split(/\r?\n/)[0] };
}
/** `hc machine ls --json`: the machines herdr-core knows and whether each is reached, or null. */
export async function hcMachineList() {
  try {
    const r = await hc(["machine", "ls", "--json"]);
    return r?.code === 0 ? JSON.parse(r.stdout || "null") : null;
  } catch {
    return null;
  }
}
// A file on this machine, read with no fleetctl call: the window's own read, else herdr-core's (the window's own read
// found nothing in `~/Library/Application Support/FleetCommand` on the Mac, 20 Dec, as in `~/Documents`, P1.SS2.SH1.T10).
async function readLocalText(path) {
  const here = await readHere(path).catch(() => null);
  if (typeof here === "string") return here;
  const r = await readFileOn(null, path);
  return r.ok ? r.text : null;
}
/**
 * The fleet home found with no fleetctl call, as fleetctl finds it (src/fleet-home.ts getFleetHome; task
 * P10.SS1.SH1.T183): the fleet home in the FleetCommand repository, `<projects root>/FleetCommand/.fleet/home`, when it
 * holds the settings, the projects root being the PC's W:\Code\Github, ~/Documents/GitHub or the old fleet home's
 * `projects_root`; else the old fleet home (defaultFleetHome). The PC's fleet home is in the repository, so the window
 * read the old one (no plan home set, 4 projects of 27) until fleetctl's answer came. A FLEET_HOME override is only
 * known from that answer (primeFleetHome).
 */
export async function findFleetHome() {
  if (FH.dir) return FH.dir;
  const legacy = defaultFleetHome();
  if (guessedFleetHome() !== legacy) return guessedFleetHome(); // nothing is searched, nothing kept
  FH.early ??= (async () => {
    const roots = [];
    if (hostOs() === "windows") roots.push("W:/Code/Github");
    roots.push(`${slash(home())}/Documents/GitHub`);
    const s = parse(await readLocalText(`${legacy}/settings.json`), null);
    if (typeof s?.projects_root === "string" && s.projects_root.trim()) roots.push(slash(s.projects_root));
    for (const root of [...new Set(roots)]) {
      const inRepo = `${root}/FleetCommand/.fleet/home`;
      if ((await readLocalText(`${inRepo}/settings.json`)) != null) return inRepo;
    }
    return legacy;
  })();
  return FH.dir ?? (await FH.early);
}
async function readFleetHomeFile(name) {
  return readLocalText(`${await findFleetHome()}/${name}`);
}
/** This machine's spacedock registry (`spacedocks.json` in the fleet home), read with no fleetctl call: [{ name, path }]. */
export async function localRegistry() {
  const list = parse(await readFleetHomeFile("spacedocks.json"), []);
  return arr(list).filter((e) => e && typeof e.name === "string" && typeof e.path === "string");
}
/** This machine's fleet settings (`settings.json` in the fleet home), read with no fleetctl call, or null. */
export async function localFleetSettings() {
  const s = parse(await readFleetHomeFile("settings.json"), null);
  return s && typeof s === "object" ? s : null;
}
/** Whether the fleet listing calls a fleet unreachable (from the last `screen fleet` answer). */
export function fleetUnreachable(fleet, f = ST.fleet?.val) {
  if (isLocalFleet(fleet)) return false;
  return arr(f?.fleets?.unreachable).some((x) => x?.name === String(fleet) && !x.degraded);
}

// ------------------------------------------------------------ the screens' one source of fleet data (plan task 157)
// Every screen reads fleet data from here, never from its own fleetctl calls. Three refreshes exist, each
// one fleetctl program:
//   the fleet       `screen fleet`: the fleets, every fleet's spacedocks and roster, the machines, the fleet
//                   home, the watcher's state and this computer's stats; at most every FLEET_EVERY ms
//   the others      `screen fleet --snapshots`: the same plus a snapshot of every spacedock; only while a
//                   screen wants spacedocks that are not on screen, at most every FLEET_EVERY ms
//   the one on screen `screen snapshot` of the spacedock the center view shows; at most every ON_SCREEN_EVERY ms
// One refresh of each runs at a time; while it runs every caller gets the last answer (only a caller with
// no answer at all waits for it). A slow refresh is waited for, never started again: after a call that took
// more than SLOW_CALL ms the next one starts no sooner than SLOW_FACTOR times its duration after it started.
// Nothing is refreshed while the window is hidden or another layout is shown; a call made then gets the
// last answer (or, when there is none yet, one first read).
export const ON_SCREEN_EVERY = 12000; // never under MIN_EVERY
export const FLEET_EVERY = 30000;
export const MIN_EVERY = 5000; // the floor of every timed refresh
export const SLOW_CALL = 2000;
export const SLOW_FACTOR = 10;
const WANT_FOR = 2 * FLEET_EVERY; // a screen that asked for other spacedocks keeps them refreshed this long
const ST = (globalThis.__fvStore ??= { fleet: null, snaps: null, sd: new Map(), wantSnaps: 0, built: new WeakMap() });
const entry = () => ({ val: null, tried: false, startAt: -Infinity, endAt: 0, dur: 0, p: null, fresh: false, ok: false });
ST.fleet ??= entry();
ST.snaps ??= entry();

// ------------------------------------------------------------ one name and one order for every fleet (task P10.SS1.SH1.T93)
// The owner, 16 Dec: every page shows the whole fleet the same way on every machine. "local" is only how a machine
// reaches itself: on screen it is named as the other machines name it (herdr-core's own name for this machine, the
// `sector ls` member marked "this_machine", such as "prince-desktop"), never "This fleet", and every list of fleets
// is in one order on every machine: the real machines by name, then the hosted test containers by name.
// `f`: a `screen fleet` answer (default the last one read).
export function hereFleetName(f = ST.fleet?.val) {
  const mb = arr(f?.sectors?.members).find((x) => x?.how === "this_machine" && x?.name);
  return mb ? String(mb.name) : null;
}
/** A fleet's name on screen: the same on every machine ("local" becomes this machine's own name). */
export const fleetLabel = (fleet, f = ST.fleet?.val) => (isLocalFleet(fleet) ? hereFleetName(f) ?? "This fleet" : String(fleet));
/**
 * Task P10.SS1.SH1.T131: why a member of the fleet is degraded, or null. `fleet ls` marks a member degraded when it is
 * reached but behind the fleet's newest release (its upgrade has not finished or failed, with the reason), when its
 * machine is connected but its fleetctl does not answer, or when it has a protocol break. A degraded member stays in
 * the fleet and is never shown offline: Offline is only a machine that cannot be reached at all.
 */
export function fleetDegraded(fleet, f = ST.fleet?.val) {
  const n = isLocalFleet(fleet) ? "local" : String(fleet);
  const here = hereFleetName(f);
  for (const x of [...arr(f?.fleets?.fleets), ...arr(f?.fleets?.unreachable)]) {
    if (!x?.name || typeof x.degraded !== "string" || !x.degraded) continue;
    if (x.name === n || (x.local && here && n === here)) return x.degraded;
  }
  return null;
}
/** Every degraded member of the fleet, in the one order: [{ name, label, degraded }]. */
export function degradedFleets(f = ST.fleet?.val) {
  const out = [];
  for (const x of [...arr(f?.fleets?.fleets), ...arr(f?.fleets?.unreachable)]) {
    if (!x?.name || typeof x.degraded !== "string" || !x.degraded || out.some((o) => o.name === x.name)) continue;
    out.push({ name: x.local ? "local" : String(x.name), label: fleetLabel(x.local ? "local" : x.name, f), degraded: x.degraded });
  }
  return out.sort((a, b) => fleetOrder(a.name, b.name, f));
}
/** A machine row's degraded reason (this machine's row is the `local` fleet). */
export const machineDegraded = (m, f = ST.fleet?.val) => (m ? fleetDegraded(typeof m === "string" ? m : m.here || m.local ? "local" : m.name, f) : null);
/** Whether a fleet is a hosted test container (reached through another machine, or on a loopback address). */
export function hostedFleet(fleet, f = ST.fleet?.val) {
  if (isLocalFleet(fleet)) return false;
  const n = String(fleet);
  const all = [...arr(f?.fleets?.fleets), ...arr(f?.fleets?.unreachable)];
  return all.some((x) => x?.name === n && Boolean(x.hosted || x.via));
}
/** The one order of fleets on every machine: real machines by name, then hosted containers by name. */
export const fleetOrder = (a, b, f = ST.fleet?.val) =>
  Number(hostedFleet(a, f)) - Number(hostedFleet(b, f)) || fleetLabel(a, f).localeCompare(fleetLabel(b, f));
export function resetStore() { ST.fleet = entry(); ST.snaps = entry(); ST.sd = new Map(); ST.wantSnaps = 0; ST.built = new WeakMap(); HERE.m = null; FH.p = null; FH.dir = null; FH.early = null; }
globalThis.__fvStoreReset = resetStore; // tests: a new fake fleetctl starts from nothing
// The layout shown is not one of FleetView's (shared("layout") names it; unknown = ours).
export function otherLayout() { try { const n = shared("layout"); return typeof n === "string" && n !== "" && !n.startsWith("fleet-view"); } catch { return false; } }
export const refreshPaused = () => windowHidden() || otherLayout();
// Plan task 159: `window().active` is keyboard focus, not visibility. The owner often reads FleetView while he
// types elsewhere, so the store keeps refreshing an unfocused window, BACKGROUND_FACTOR times slower (one
// fleet-wide program every 2 minutes); only another layout stops it.
export const BACKGROUND_FACTOR = 4;
export const storePaused = () => otherLayout();
// When the entry may start its next refresh.
// A slow call waits at most SLOW_WAIT_MAX before the next (task P10.SS1.SH1.T116): after the Mac's reboot the
// containers behind it were unreachable, `screen fleet` took up to its 120 s limit, and 10 times that kept them
// shown offline for up to 20 minutes after they were back.
export const SLOW_WAIT_MAX = 3 * 60000;
/**
 * A read that was refused, for the window did not know yet whether a store is joined, is made again after this long. It counted
 * as a failed read, tried again at the common pace: 120 s in a window without the focus (task P30.SS1.SH1.T64).
 */
export const REFUSED_RETRY_MS = 2000;
export function nextRefreshAt(e, every) {
  if (e.refused) return e.endAt + REFUSED_RETRY_MS;
  const pace = windowHidden() ? every * BACKGROUND_FACTOR : every;
  const wait = Math.max(pace, e.dur > SLOW_CALL ? Math.min(SLOW_FACTOR * e.dur, SLOW_WAIT_MAX) : 0);
  return e.startAt + wait;
}
// Task P10.SS1.SH1.T116: a machine herdr-core reads again (it was not connected at the last live read) may be the
// relay of members that the fleet listing still calls unreachable, so the listing is read again now, not at its pace.
export function machinesBack(before, after) {
  return Object.keys(after ?? {}).filter((k) => k && after[k]?.ok && before?.[k] && !before[k].ok);
}
export function fleetDue() { if (ST.fleet) ST.fleet.fresh = true; }
// A refresh still marked running long after any call could have ended belonged to a build that went away.
const REFRESH_LIMIT = 5 * 60000;
function dropStale(e) { if (e?.p && Date.now() - e.startAt > REFRESH_LIMIT) e.p = null; }
function startRefresh(e, fetch) {
  if (e.p) return e.p;
  const t0 = Date.now();
  e.startAt = t0;
  e.fresh = false;
  e.tried = true;
  e.p = (async () => {
    let v = null;
    e.refused = false;
    try { v = await fetch(); } catch (x) { v = null; e.refused = Boolean(x?.refused); }
    e.dur = Date.now() - t0;
    e.endAt = Date.now();
    e.ok = v != null;
    if (v != null) { e.val = v; stampAnswer(v, t0); } // a failed refresh keeps the last answer
    traceGone(`refresh started ${new Date(t0).toISOString()} took ${e.dur} ms`, v);
    e.p = null;
    return e.val;
  })();
  return e.p;
}
// The entry's answer: the last one (starting a refresh when one is due), or the first one, waited for.
// After a change made from here (`fresh`) the answer is a new one, read after the running one.
async function fromEntry(e, every, fetch) {
  if (e.fresh) {
    if (e.p) await e.p;
    return e.fresh ? startRefresh(e, fetch) : e.p ?? e.val;
  }
  if (e.p) return e.val != null ? e.val : e.p;
  if (!e.tried) return startRefresh(e, fetch);
  if (!storePaused() && Date.now() >= nextRefreshAt(e, every)) {
    const p = startRefresh(e, fetch);
    return e.val != null ? e.val : p;
  }
  return e.val;
}
// When the read behind each store answer started (and the spacedock snapshots inside a `--snapshots` answer).
const ANSWER_AT = (globalThis.__fvAnswerAt ??= new WeakMap());
function stampAnswer(v, at) {
  if (!v || typeof v !== "object") return;
  ANSWER_AT.set(v, at);
  for (const fleet of Object.values(v.snapshots ?? {})) for (const s of Object.values(fleet ?? {})) if (s && typeof s === "object") ANSWER_AT.set(s, at);
}
export const answerAt = (v) => (v && typeof v === "object" ? ANSWER_AT.get(v) ?? null : null);

// Agents removed from here (task P8.SS1.SH1.T10: after Remove the agent stayed on the Agents list and its page for
// minutes although fleetctl had dropped it at once). "<fleet>:<name>" -> when fleetctl confirmed the remove. An answer
// read before that moment cannot bring the agent back; the first answer read after it decides (an agent joined again
// shows again).
const GONE = (globalThis.__fvGoneAgents ??= new Map());
const goneKey = (fleet, name) => `${isLocalFleet(fleet) ? "local" : String(fleet)}:${name}`;
export function agentRemoved(fleet, name) {
  GONE.set(goneKey(fleet, name), Date.now());
  traceGone(`removed ${goneKey(fleet, name)}`);
  storeChanged();
}
// The agents an answer may show: one removed from here is left out unless the answer was read after the remove.
export function keepAgents(list, fleet, at) {
  if (!GONE.size) return arr(list);
  return arr(list).filter((a) => {
    const k = goneKey(fleet, a?.name);
    const gone = GONE.get(k);
    if (gone == null) return true;
    if (at != null && at >= gone) { GONE.delete(k); traceGone(`answer read after the remove decides ${k}: still listed`); return true; }
    traceGone(`hid ${k} from an answer read ${at == null ? "at an unknown time" : `${gone - at} ms before the remove`}`);
    return false;
  });
}
// Agents stopped from here (ticket W5, task P30.SS2.SH5.T5: "press Stop: it leaves the Agents page"). Once
// fleetctl has confirmed a stop (stopTree resolved to null), the agent leaves the Agents list and its open page
// goes back to the list, at once. "<slug>:<name>" -> { at, address }: the terminal that was stopped. It shows
// again as soon as it runs in another terminal. A member of the roster (an agent the owner added, with its own
// Start button) stays listed as before; only one that exists through its terminal or its Task leaves.
const STOPPED = (globalThis.__fvStoppedAgents ??= new Map());
const STOP_SEEN = (globalThis.__fvStoppedSeen ??= { ver: 0, src: null, at: -1, out: null });
// While a stop runs (it asks first and forces after a few seconds), the agent reads "Stopping…" where its state
// is written, and its Stop button is not offered again. "<slug>:<name>" -> when Stop was pressed.
const STOPPING = (globalThis.__fvStoppingAgents ??= new Map());
const STOPPING_MAX_MS = 60000;
export function agentStopping(p, name, now = Date.now()) {
  try { shared("mp.stopping"); } catch {}
  const at = p?.slug && name ? STOPPING.get(`${p.slug}:${name}`) : undefined;
  return at !== undefined && now - at < STOPPING_MAX_MS;
}
function markStopping(p, name, on) {
  if (!p?.slug || !name) return;
  if (on) STOPPING.set(`${p.slug}:${name}`, Date.now()); else STOPPING.delete(`${p.slug}:${name}`);
  // The pages draw again at once (they read this value where they ask agentStopping), not at their next reload.
  try { setShared("mp.stopping", { n: STOPPING.size, at: Date.now() }); } catch {}
  storeChanged();
}
// A confirmed stop is said on the Agents page itself for a few seconds, in the line under its title: the notice
// at the window's corner lay over the chat box. { slug, names, at }.
const STOP_NOTE = (globalThis.__fvStopNote ??= { slug: null, names: [], at: 0 });
export const STOP_NOTE_MS = 12000;
export function stopNote(p, now = Date.now()) {
  if (!p?.slug || STOP_NOTE.slug !== p.slug || now - STOP_NOTE.at >= STOP_NOTE_MS || !STOP_NOTE.names.length) return "";
  const n = STOP_NOTE.names;
  return `Stopped ${n.length <= 3 ? n.join(", ") : `${n.length} agents`}: ${n.length === 1 ? "its program and all it started have" : "their programs and all they started have"} ended`;
}
// Whether the page in front shows that line: the project's Agents list (a stopped agent's own page goes there).
export function stopNoteShown(p) {
  const v = view();
  return v.kind === "project" && v.slug === p?.slug && (v.tab === "agents" || v.tab === "agent");
}
// Say that a stop worked: on the Agents page in its own line, anywhere else as a notice.
export function saidStopped(p, name, body = "") {
  if (!stopNoteShown(p)) toast(`Stopped ${name}`, body, "success");
}
export function agentStopped(p, name, address) {
  if (!p?.slug || !name) return;
  const now = Date.now();
  if (STOP_NOTE.slug !== p.slug || now - STOP_NOTE.at >= STOP_NOTE_MS) { STOP_NOTE.slug = p.slug; STOP_NOTE.names = []; }
  if (!STOP_NOTE.names.includes(name)) STOP_NOTE.names.push(name);
  STOP_NOTE.at = now;
  STOPPING.delete(`${p.slug}:${name}`);
  STOPPED.set(`${p.slug}:${name}`, { at: now, address: String(address ?? "") });
  // The line that says it leaves the page again when its time is over.
  later(STOP_NOTE_MS + 200, () => storeChanged());
  STOP_SEEN.ver++;
  const v = view();
  if (v.kind === "project" && v.slug === p.slug && v.tab === "agent" && v.agent === name) setShared("mp.view", { kind: "project", slug: p.slug, tab: "agents" });
  storeChanged();
}
// The agents of a project without the ones stopped from here. Only an agent that is there through its Task or its
// terminal leaves; a plain roster row stays.
export function withoutStopped(project) {
  if (!STOPPED.size || !project?.slug) return arr(project?.agents);
  return arr(project.agents).filter((a) => {
    const k = `${project.slug}:${a?.name}`;
    const mark = STOPPED.get(k);
    if (!mark) return true;
    if (!a.commander && !a.term && !a.address && a.launched !== "fleetcommand") { STOPPED.delete(k); STOP_SEEN.ver++; return true; }
    let live = null;
    try { live = liveAgent(project, a.name); } catch { live = null; }
    // Running in a terminal other than the one stopped: it was started again.
    if (live?.address && String(live.address) !== mark.address && !String(live.address).startsWith("live:")) { STOPPED.delete(k); STOP_SEEN.ver++; return true; }
    return false;
  });
}
// A list of projects with the agents stopped from here left out. A project that loses none stays the same object,
// and the same list comes back until the projects or the stops change, so nothing draws again for it.
export function projectsWithoutStopped(list) {
  if (!STOPPED.size || !Array.isArray(list)) return list;
  if (STOP_SEEN.src === list && STOP_SEEN.at === STOP_SEEN.ver) return STOP_SEEN.out;
  const out = list.map((p) => {
    const agents = withoutStopped(p);
    return agents.length === arr(p?.agents).length ? p : { ...p, agents };
  });
  STOP_SEEN.src = list; STOP_SEEN.at = STOP_SEEN.ver; STOP_SEEN.out = out;
  return out;
}
// A machine just attached or detached here (task P30.SS2.SH4.T15): the watcher has not renewed the window's copy yet,
// so a read back said "not attached" straight after the engine had written it. What was written stands until the copy
// shows it, or ten minutes.
const HELD = (globalThis.__fvAttachHeld ??= new Map()); // "slug\nmachine" -> { slug, machine, on, until }
const HOLD_MS = 10 * 60 * 1000;
export function holdAttach(slug, machine, on, now = Date.now()) {
  HELD.set(`${slug}\n${machine}`, { slug, machine, on, until: now + HOLD_MS });
}
// The same for a pause or a resume: the header went on saying "2 working" with Pause beside it.
const STATUS = (globalThis.__fvStatusHeld ??= new Map()); // slug -> { status, until }
export function holdStatus(slug, status, now = Date.now()) {
  STATUS.set(slug, { status, until: now + HOLD_MS });
}
function withHeldStatus(list, copy, now) {
  if (!STATUS.size) return list;
  for (const [k, h] of STATUS) if (now > h.until) STATUS.delete(k);
  return arr(list).map((p) => {
    const h = STATUS.get(p?.slug);
    if (!h) return p;
    if (p.status === h.status) { if (copy) STATUS.delete(p.slug); return p; }
    return { ...p, status: h.status };
  });
}
/** `list` with what is held laid over it. `copy`: the list is the live copy's own, which ends a hold once it agrees. */
export function withHeldAttach(list, copy = false, now = Date.now()) {
  if (!HELD.size) return withHeldStatus(list, copy, now);
  for (const [k, h] of HELD) if (now > h.until) HELD.delete(k);
  return withHeldStatus(list, copy, now).map((p) => {
    let machines = arr(p?.machines);
    for (const [k, h] of HELD) {
      if (h.slug !== p?.slug) continue;
      if (machines.includes(h.machine) === h.on) { if (copy) HELD.delete(k); continue; }
      machines = h.on ? [...machines, h.machine] : machines.filter((m) => m !== h.machine);
    }
    return machines === p?.machines || (!p?.machines && !machines.length) ? p : { ...p, machines };
  });
}
// An answer read after a remove that no longer lists the agent ends the hiding.
function settleGone(v) {
  if (!GONE.size || !v) return;
  const at = answerAt(v);
  for (const [k, gone] of GONE) {
    if (at == null || at < gone) continue;
    const [fleet, ...rest] = k.split(":");
    const name = rest.join(":");
    const g = arr(v.groups).find((x) => (isLocalFleet(x?.fleet) ? "local" : String(x?.fleet)) === fleet);
    if (g && Array.isArray(g.agents) && !g.agents.some((a) => a?.name === name)) { GONE.delete(k); traceGone(`settled ${k}: gone from an answer read after the remove`); }
  }
}
// A few lines in <fleet home>/fleet-view-trace.log while a removed agent is being hidden, to see why the store held it.
const TRACE = (globalThis.__fvTrace ??= { lines: [], writing: false });
function traceGone(what, v) {
  if (!GONE.size) return;
  const names = v && typeof v === "object" ? arr(v.groups).flatMap((g) => arr(g?.agents).map((a) => `${g?.fleet}:${a?.name}`)) : null;
  TRACE.lines.push(`${new Date().toISOString()} ${what}${names ? ` roster=[${names.join(",")}]` : ""}`);
  if (TRACE.lines.length > 200) TRACE.lines.splice(0, TRACE.lines.length - 200);
  // One write at a time, each with every line so far (no timers in the mod runtime).
  if (TRACE.writing) { TRACE.again = true; return; }
  TRACE.writing = true;
  const write = function write() {
    return writeHerdrFile(`${fleetHome()}/fleet-view-trace.log`, `${TRACE.lines.join("\n")}\n`).catch(() => {})
      .then(() => { if (TRACE.again) { TRACE.again = false; return write(); } TRACE.writing = false; });
  };
  write();
}

// Something was changed from here (a write): the next read of each refresh is a new answer.
export function storeChanged() {
  for (const e of [ST.fleet, ST.snaps, ST.secrets, ...ST.sd.values()]) if (e) e.fresh = true;
}
const FLEET_TIMEOUT = 120000;
// Task P26.SS4.SH1.T3 (D4, D7 step 5): the timed fleet-wide refresh (`screen fleet`, a program on every machine) runs only
// where no store is joined. With a store joined no page reads it: they draw from the live values, and while the store is
// down nothing falls back to it. `fanoutRuns()` counts what started and what a joined store spared, for the proof.
const FANOUT = (globalThis.__fvFanout ??= { started: 0, spared: 0 });
export const fanoutRuns = () => ({ ...FANOUT });
/** Whether this machine has joined the live store (join.json read; never in a demo). Its fleet-wide fan-out does not run. */
export const liveJoined = () => !demo() && Boolean(LIVE.here);
// What the callers of the fleet-wide answer still read of it, from the live values: the plan home and the supervisor
// (this machine's state value). Everything else they once took from it comes from the live values directly.
function liveFleetStub() {
  const m = LIVE.here ? LIVE.values.get("fleet", `${LIVE.here}._.machine`) : null;
  return { groups: [], terminals: [], planHome: m?.planHome ?? null, supervisor: m?.supervisor ?? null, live: true };
}
async function fetchFleet(snapshots) {
  if (liveJoined() && liveUsable()) { FANOUT.spared++; return liveFleetStub(); }
  // Task P10.SS1.SH1.T231: a store joined whose values cannot be drawn (down, or a first load not done) gave every page an
  // empty answer ("No plan yet", no spacedocks, no tasks). This machine's own reads stand in until the values come; no
  // other machine is asked meanwhile.
  const localOnly = liveJoined();
  FANOUT.started++;
  const r = await fleetctl(["screen", "fleet"], { json: true, local: localOnly || undefined, snapshots: snapshots || undefined, "stats-path": statsPath() }, snapshots ? 2 * FLEET_TIMEOUT : FLEET_TIMEOUT);
  const j = r.ok && r.json && typeof r.json === "object" && Array.isArray(r.json.groups) ? r.json : null;
  if (!j && r.error?.kind === "live_store_down") throw Object.assign(new Error(r.err), { refused: true });
  if (!j) noteOldFleetctl(r);
  return j;
}
// A fleetctl older than this FleetView has no `screen fleet` / `screen snapshot`: say so on screen.
function noteOldFleetctl(r) {
  if (/not a fleetctl command|Usage: fleetctl screen/i.test(String(r?.err ?? ""))) noteFleetctl(new Error("this fleetctl is older than FleetView (it has no `screen fleet`); run `fleetctl upgrade`"));
}
// Task P26.SS3.SH1.T1: the live store's values, beside the fleet-wide refresh in this one source of fleet data. The
// live connection (livestart.js, started by the status role where `fleetctl livestore join` has run) fills them and
// follows each change; every change redraws the window (shared "mp.live", at most every 250 ms). Pages move over to
// reading them one by one (P26.SS4 onward); until then they are held and saved to <fleet home>/live/last.json.
// Kept on globalThis so a hot reload keeps what was read.
// `pending`: in the Herdr window the first reads start before the status role has read join.json, so from the first load
// no cross-machine read goes until livestart.js knows whether a store is joined (task P26.SS5.SH1.T1). Not in a test run.
const LIVE = (globalThis.__fvLive ??= { values: new LiveValues(), state: { phase: null, error: null }, pending: typeof process === "undefined" || process.env?.NODE_ENV !== "test" });
/** Every live value, by bucket and key (LiveValues in livestore.js). */
export const liveValues = () => LIVE.values;
/** The live connection: { phase: null (not started) | "off" (no store joined) | "connecting" | "loading" | "live" | "down", error }. */
export const liveState = () => LIVE.state;
export function setLiveState(s) {
  // Since when the store does not answer (a try that runs does not end it, only an answer does).
  // A window it never answered has nothing newer to wait for: its values of other machines are old from the first failure.
  if (s?.phase === "down") LIVE.downAt ??= LIVE.state?.liveAt || LIVE.state?.phase === "live" ? Date.now() : Date.now() - DOWN_SILENT_MS;
  else if (s?.phase === "live" || s?.phase === "off") { if (LIVE.downAt != null) LIVE.backAt = Date.now(); LIVE.downAt = null; }
  // Since when a store that never answered this window is asked.
  if (s?.phase === "live" || s?.phase === "off" || !s?.phase) LIVE.askedAt = null; else LIVE.askedAt ??= Date.now();
  LIVE.state = { ...s };
  // Values read from the store once are held for good: a break keeps them (decisions D4).
  if (s?.phase === "live") LIVE.held = true;
}
/**
 * Task P30.SS1.SH1.T32: this machine's own records as they were read last (ownread.js state(): { at, error, machines, on }),
 * lent by livestart.js. Once a read went well its values may be drawn, also where no page was ever kept here.
 */
export function setLiveOwn(st) {
  LIVE.own = st ?? null;
  if (st?.at && LIVE.values.size() > 0) LIVE.held = true;
}
export const liveOwn = () => LIVE.own ?? null;
/**
 * Whether the values of this machine are current: the store answers, or its own records were read within the last minute.
 * Until then no count and no "Nothing waiting" is drawn from them as if it were so. True without a store.
 */
export function ownCurrent(now = Date.now()) {
  if (demo() || !LIVE.here || !LIVE.pages || LIVE.state?.phase === "off" || LIVE.state?.phase === "live") return true;
  return Boolean(LIVE.own?.at) && now - LIVE.own.at < OWN_FRESH_MS;
}
/** What a number or a "none" drawn from old values carries ("as of 04:36"); "" while they are current. */
export const oldText = (now = Date.now()) => (ownCurrent(now) ? "" : asOfText(LIVE.own?.at ?? LIVE.values.asOf, new Date(now)));
/** The machines not heard from: Map of the key name -> when each was last heard (ms) or null (ownread.js silentMachines). */
export function silentNow(now = Date.now()) {
  if (demo() || !LIVE.here || !LIVE.state?.phase || LIVE.state.phase === "off") return NO_MACHINE;
  const v = LIVE.values, c = LIVE.silent;
  if (c && c.values === v && c.rev === v.rev && c.own === LIVE.own && c.downAt === LIVE.downAt && c.phase === LIVE.state.phase && c.here === LIVE.here && now >= c.at && now - c.at < 1000) return c.out;
  // While the store answers this window's own core list stands in for it: a connected machine is there whatever its watcher does.
  const known = [...coreLinks(now)].map(([name, x]) => ({ name, connected: x.connected }));
  // A window just opened: a poll of a machine off the network takes 10 s to fail, and its kept values may be hours old.
  const unanswered = !LIVE.state.liveAt && LIVE.askedAt != null && now - LIVE.askedAt >= FIRST_ANSWER_MS;
  const out = silentMachines(v, { here: LIVE.here, now, live: LIVE.state.phase === "live", downAt: LIVE.downAt ?? (unanswered ? now - DOWN_SILENT_MS : null), machines: known });
  LIVE.silent = { values: v, rev: v.rev, own: LIVE.own, downAt: LIVE.downAt, phase: LIVE.state.phase, here: LIVE.here, at: now, out };
  return out;
}
/**
 * Task P30.SS1.SH1.T37: which machines this machine's terminal core is connected to, a Map of name -> { connected, at }: from
 * this machine's own records, the window's own read of the core or the watcher's look, whichever is the newest: the first of
 * them stops once the store answers, and an old one said a machine was connected for a minute after it went. Empty when none
 * is recent.
 */
function coreLinks(now = Date.now()) {
  const out = new Map(), own = LIVE.own, seen = LIVE.fleet?.presence;
  const ownAt = own?.at && own.machines && now - own.at < OWN_FRESH_MS ? own.at : 0;
  const readAt = FM.sync?.[""]?.ok && now - (FM.liveAt ?? 0) < OWN_FRESH_MS ? FM.liveAt : 0;
  const seenAt = seen && now - seen.at < PRESENCE_FRESH_MS ? seen.at : 0;
  const newest = Math.max(ownAt, readAt, seenAt);
  if (!newest) return out;
  if (newest === ownAt) {
    for (const m of own.machines) for (const n of [m?.name, m?.host]) if (n) out.set(nameKey(n), { connected: Boolean(m.connected), at: m.connected ? ownAt : null });
  } else if (newest === readAt) {
    for (const r of Object.values(FM.sync)) if (r?.machine && !r.via) out.set(nameKey(r.machine), { connected: Boolean(r.ok), at: r.at ?? null });
  } else {
    for (const [n, x] of seen.peers) out.set(n, { connected: x.connected, at: x.heard });
  }
  return out;
}
/**
 * Task P30.SS1.SH1.T37: the fleet's member list and the watcher's look at them, read from the fleet home (beacon.js, every few
 * seconds): three small files, no program and no other machine. Returns whether anything a page draws of them changed, or null when they were not read.
 */
export async function readFleetRoster() {
  if (demo()) return null;
  if (!FH.dir) await primeFleetHome();
  if (!FH.dir) return null; // fleetctl has not said where it is: another home's list is no answer
  const [members, presence, failures] = await Promise.all(["fleet-members.json", "fleet-presence.json", "fleet-member-failures.json"].map((n) => readBig(`${fleetHome()}/${n}`).catch(() => null)));
  if (members == null) return null; // not there, or replaced this moment: what was read stays
  const next = readFleet(members, presence, failures);
  if (!next) return null;
  const changed = next.stamp !== LIVE.fleet?.stamp;
  next.rev = (LIVE.fleet?.rev ?? 0) + (changed ? 1 : 0);
  LIVE.fleet = next;
  return changed;
}
export function setFleetRoster(f) { LIVE.fleet = f ? { rev: (LIVE.fleet?.rev ?? 0) + 1, ...f } : null; } // tests
/** How many machines the fleet has, connected or not; null before its member list was read. */
export const fleetSize = () => (demo() ? null : LIVE.fleet?.members.length ?? null);
/** The machines that came back, oldest first (src/fleet-roster.ts `returns`). */
export const fleetReturns = () => (demo() ? [] : LIVE.fleet?.returns ?? []);
function rosterCtx(now = Date.now()) {
  const f = LIVE.fleet, links = coreLinks(now);
  const held = liveJoined() ? LIVE.values.keys("fleet").filter((k) => /\._\.(machine|joined)$/.test(k)).map((k) => nameKey(k.slice(0, k.indexOf("._.")))) : [];
  // Not joined here: a store is in use where another member says it joined, and only a member's own word counts.
  const store = liveJoined() ? (held.some((n) => n !== nameKey(LIVE.here)) ? new Set(held) : null)
    : f?.members.some((m) => m.joined) ? new Set(f.members.filter((m) => m.joined === null).map((m) => m.key)) : null;
  return { here: [LIVE.here, HERE.m?.name, HERE.m?.host, hereFleetName()], core: links.size ? links : null, now, heardText, store, joined: LIVE.pending ? null : liveJoined() };
}
const inFleet = (complete, x) => (demo() || !LIVE.fleet ? x : complete(x, LIVE.fleet, rosterCtx()));
/** The topology's fleets, every member of the fleet among them. */
export const topologyWithFleet = (fleets) => inFleet(completeTopology, fleets);
// What the rows are worked out from besides the values, as a text; worked out at most once a second.
function rosterKey(now = Date.now()) {
  const f = LIVE.fleet, c = LIVE.rosterKey;
  if (!f) return "";
  if (c && c.f === f && now >= c.at && now - c.at < 1000) return c.out;
  const out = `${f.rev}|${[...coreLinks(now)].map(([n, x]) => `${n}${x.connected ? "+" : "-"}`).join(",")}`;
  LIVE.rosterKey = { f, at: now, out };
  return out;
}
const FIRST_ANSWER_MS = 3000;
const NO_MACHINE = new Map();
// The same as a text: what is worked out from the values is worked out again when a machine falls silent or is back.
const silentKey = () => `${[...silentNow().keys()].sort().join(",")}|${[...(coreSays()?.named ?? [])].sort().join(",")}`;
/** While the store is away and this machine's core was read lately: { away, named } for livepages.js pageValues, else null. */
function coreSays(now = Date.now()) {
  if (!LIVE.here || !LIVE.pages || !LIVE.state?.phase || LIVE.state.phase === "off" || LIVE.state.phase === "live") return null;
  const own = LIVE.own;
  if (!own?.at || !own.terminals || !own.machines || now - own.at >= OWN_FRESH_MS) return null;
  return { away: LIVE.here, named: new Set(own.machines.filter((m) => m?.connected).map((m) => liveToken(String(m.name)))) };
}
/** Up to when the store told this window everything (ms): now while it answers, else its last answer; null when not known. */
export function storeHeardAt(now = Date.now()) {
  const p = LIVE.state?.phase;
  if (demo() || !LIVE.here || !p || p === "off" || p === "live") return now;
  return LIVE.state.liveAt || (LIVE.values.asOf == null ? null : Number(new Date(LIVE.values.asOf)) || null);
}
/** When a machine, as the pages name it, was last heard from: undefined when it is heard, else ms or null (never). */
export function silentSince(fleet) {
  if (fleet == null || isLocalFleet(fleet)) return undefined;
  return silentNow().get(liveToken(String(fleet)));
}
/**
 * Whether a machine had stopped reporting before the store last answered: it is off, and the store being away hides
 * nothing of that (task P30.SS2.SH3.T5). `name` is its name in the store or the one the pages give it.
 */
export function offBefore(name) {
  const key = machKey(name), heard = storeHeardAt();
  for (const [m, at] of silentNow())
    if (machKey(m) === key || machKey(fleetLabel(m)) === key) return at != null && heard != null && heard - at > HEARD_MS;
  return false;
}
/** "not heard from since 04:36" for a machine that is silent (with the day when it is not today), else "". */
export function silentText(fleet) {
  const at = silentSince(fleet);
  return at === undefined ? "" : heardText(at);
}
export const heardText = (at) => (at ? `not heard from since ${asOfText(at).replace(/^as of /, "")}` : "not heard from");
/** How old the values of a silent machine are ("as of 04:36"), else "". */
export function agedText(fleet) {
  const at = silentSince(fleet);
  return at === undefined ? "" : at ? asOfText(at) : "as of earlier";
}
/** The plan home as long as it is heard from, else this machine: its own records are the ones that are current. */
const homeNow = () => (LIVE.home && LIVE.home !== LIVE.here && silentNow().has(liveToken(LIVE.home)) ? LIVE.here : LIVE.home ?? null);
/**
 * Task P26.SS5.SH1.T1 (D10): the values live/last.json held when this window started, put into the live values so every page
 * draws at once while the store is down. A later live read replaces them. Returns whether any were held.
 */
export function seedLiveValues(text) {
  if (LIVE.values.size() > 0) return false;
  const ok = seedValues(LIVE.values, text);
  if (ok) LIVE.held = true;
  return ok;
}
/**
 * Task P30.SS1.SH1.T13 (rebuild stage 2): the saved local copy (localcopy.js) put into the window's values at open, with who
 * this machine is and the plan home it saved, so every page draws from it before any program or the network answers.
 * A copy saved part way draws too; what it lacks stays absent. Returns { ok, meta }.
 */
export function loadLocalCopy(text) {
  return heldCopy(loadCopy(LIVE.values, text));
}
/** loadLocalCopy a slice at a time (the window: `sleep` is its timer), so no slice of the load is cut off. */
export async function loadLocalCopySliced(text, sleep) {
  return heldCopy(await loadCopySliced(LIVE.values, text, { sleep }));
}
function heldCopy(r) {
  if (!r.ok) return r;
  LIVE.held = true;
  if (r.meta.here && !LIVE.here) LIVE.here = r.meta.here;
  if (r.meta.home && !LIVE.home) LIVE.home = r.meta.home;
  return r;
}
/**
 * Task P30.SS1.SH1.T13 (the owner's order of 23 Dec 12:16): the opened page's data and what every page shares, put into the
 * values from their caches (pagecache.js); `meta` is who this machine and its plan home were when they were saved.
 */
export function holdPageCache(meta) { return heldCopy({ ok: Boolean(meta) && LIVE.values.size() > 0, meta: meta ?? {} }); }
/** livestart.js lends the page caches: { ready() }. */
export function setLivePages(p) { LIVE.pages = p ?? null; LIVE.ownDrawn = false; }
/** Whether this window loads page by page (the page caches run); a check without them has every value it was given. */
export const livePaged = () => Boolean(LIVE.pages);
/** Whether the page on screen has its data, from its cache or a read; until then it says it is reading, never "none". */
export const livePageReady = () => !LIVE.pages || Boolean(LIVE.pages.ready());
/**
 * Whether the machines, projects and summaries every page shares are here; true in a window without page caches, and on a
 * machine that joined no store, which has none to wait for (the bar said "agents: reading…" there for good, P30.SS1.SH1.T64).
 */
export const liveBaseReady = () => !LIVE.pages?.baseReady || Boolean(LIVE.pages.baseReady()) || (!LIVE.pending && !(LIVE.here && LIVE.state?.phase !== "off"));
/** Whether every list of this window comes from the local copy (joined to the store, loading page by page). */
export const liveListed = () => !demo() && livePaged() && Boolean(LIVE.here) && LIVE.state?.phase !== "off";
/**
 * Waits (`ms` at most) until the window knows whether it has a copy, and the projects are built from it. False: not yet,
 * and what a caller read now would be empty. True at once without a store.
 */
export async function liveListReady(ms = 5000) {
  for (let left = ms; left > 0; left -= 50) {
    if (!liveWaiting() && !liveListed()) return true;
    if (!liveWaiting() && liveUsable() && liveBaseReady()) {
      if (liveProjectsReady()) return true;
      liveProjectsNow(); // asks for the build
    }
    await pause(50);
  }
  return false;
}
/**
 * Whether the machines and the spend every page shares were read. No read of them starts before: one made too early
 * covered this machine alone. True without a store.
 */
export const sharedRead = () => !liveWaiting() && (!liveListed() || (liveUsable() && liveBaseReady()));
/** The same for what is counted from the projects (agents, ships): until then a bar says it is reading, never 0. */
export const everyPageRead = () => sharedRead() && (!liveListed() || (liveProjectsReady() && (!LIVE.own || ownCurrent() || Boolean(LIVE.own.error))));
/** Whether the project is in the local copy and built from it, live store or not; asks for the build when it is not. */
export const projectInCopy = (slug) => liveUsable() && liveProjectsNow().some((x) => x.slug === slug);
/** Resolves when the shared values are in (or after `ms`), so what waits for them starts then and not at the next draw. */
export async function sharedReady(cx, ms = 5000) {
  for (const end = Date.now() + ms; !sharedRead() && Date.now() < end; )
    await new Promise((r) => { try { cx.timer.after(25, () => r()); } catch { r(); } });
  return sharedRead();
}
/** The same for the lists built from the projects: a list read before they are built is empty, and was kept (T19). */
export async function everyPageReady(cx, ms = 5000) {
  for (const end = Date.now() + ms; !everyPageRead() && Date.now() < end; ) {
    if (sharedRead()) liveProjectsNow(); // asks for the build
    await new Promise((r) => { try { cx.timer.after(25, () => r()); } catch { r(); } });
  }
  return everyPageRead();
}
// Pages with nothing true to draw until their own data is in; the others draw the summaries meanwhile.
const OWN_FIRST = new Set(["dashboard", "spend", "bugs", "assimilations"]);
// The pages drawn from the copy: those that read the store themselves, and two that show what every page shares.
const FROM_COPY = new Set([...STORE_PAGES, "artifacts", "limits"]);
/**
 * Task P30.SS1.SH1.T13: whether the page on screen must wait for its data: "reading", "down" (the store cannot be reached and
 * nothing of this page is kept here), or null. A page never shows zeros or "none" for what was not read.
 * Task P30.SS1.SH1.T19: nor before the window knows whether it has a copy, or before the projects are built from it. The first page
 * of a window was drawn in that moment, from an empty list ("No agent is running", "No repos are registered"), and kept it.
 */
export const livePageWait = () => (pageHasLast() ? null : livePageUnread());
// Task P30.SS2.SH2.T4: a page that keeps its last figures is drawn from the first frame, with their time. After an update the
// owner's window said "Reading this page…" for 33 s, while the projects were put together, with the Dashboard's figures at hand.
const LAST_KEYS = { dashboard: "mp.dashLast", topology: "mp.topoLast", "projects-page": "mp.projectsLast" };
function pageHasLast() {
  if (demo()) return false;
  try { return Boolean(shared(LAST_KEYS[view().kind] ?? "")); } catch { return false; }
}
/** What the page on screen still waits for, whether it has last figures to show or not: such a page starts no read before. */
export function livePageUnread() {
  const kind = view().kind;
  if (demo() || !FROM_COPY.has(kind)) return null;
  if (liveWaiting()) return "reading";
  if (!LIVE.pages || !LIVE.here || LIVE.state?.phase === "off") return null;
  if (!liveBaseReady() || (OWN_FIRST.has(kind) && !livePageReady()))
    return LIVE.state?.phase === "down" && !LIVE.pages.opening?.() ? "down" : "reading";
  if (!liveUsable() || (liveProjectsReady() && !ownStillComing())) return null;
  liveProjectsNow(); // asks for the build
  return "reading";
}
// Whether a page that shows a project's own tasks and agents is still loading them from its cache as the window's first page.
// Drawn meanwhile from the project's summary it showed other numbers for half a second (613 Tasks of 764 on Plan, 24 Dec).
// Once a window has drawn such a page, or found it not kept here, a page change draws the summary at once, as before.
function ownStillComing() {
  const c = projectCopy();
  if (LIVE.ownDrawn || !LIVE.stepper || !c?.machine || !readsProject(view(), { project: c.name, machine: c.machine })) return false;
  if (LIVE.pages.ready() ? LIVE.proj?.inView !== viewKey() : LIVE.pages.opening?.()) return true;
  LIVE.ownDrawn = true;
  return false;
}
/** Resolves when the page on screen need not wait any more, or after `ms`: a load that reads the copy starts then. */
export async function livePageRead(cx, ms = 5000) {
  for (const end = Date.now() + ms; livePageWait() === "reading" && Date.now() < end; )
    await new Promise((r) => { try { cx.timer.after(25, () => r()); } catch { r(); } });
}
/** The name of the project in view (its tasks and agents are the only ones a page loads), or null. */
export function projectInView() {
  const slug = currentSlug();
  return slug ? parseSpacedockSlug(slug)?.name ?? null : null;
}
/** The name of the project whose Task is open in the side panel (its chat is read too, task P30.SS1.SH1.T26), or null. */
export function panelProject() {
  const slug = shared("mp.taskPanel")?.slug;
  return slug ? parseSpacedockSlug(slug)?.name ?? null : null;
}
// One item of a project in the store: { project, machine (the copy `slug` names), id }; null for a space that has no plan there.
export function storeItem(slug, id) {
  const at = !demo() && slug && id != null && !isHerdrSlug(slug) && !String(slug).startsWith(LOOSE_PREFIX) ? parseSpacedockSlug(slug) : null;
  const machine = at && (isLocalFleet(at.fleet) ? LIVE.here : liveToken(String(at.fleet)));
  return at?.name && machine ? { project: at.name, machine, id: String(id) } : null;
}
/** The ticket open in the side panel and whose copy of it, or null: it is read alone, on any page (task P39.SS2.SH1.T2). */
export const panelTicket = () => { const tp = shared("mp.taskPanel"); return storeItem(tp?.slug, tp?.id); };
/**
 * Task P39.SS2.SH1.T2: what a ticket of project `slug` still waits for: "reading" while the rest of it is on its way, "down" when
 * the store stopped answering first, or null. `x`: the ticket as it is drawn now, which its short row in the summary may be.
 */
export function ticketWait(slug, id, x = null) {
  const c = LIVE.pages?.ticketRead && liveUsable() ? storeItem(slug, id) : null;
  if (!c) return null;
  const has = LIVE.pages.ticketRead(c), v = has?.value;
  // Nothing of that name is there, or no ticket (a Ship has no panel); else it is here once the project is built with it.
  if (has && (!v || (v.level && v.level !== "task" && v.level !== "epic") || (x && (v.desc == null || x.desc != null)))) return null;
  return has || LIVE.state?.phase !== "down" ? "reading" : "down";
}
/**
 * Task P39.SS2.SH1.T2, the shared call for a page that reads less than the whole project: read these items of `slug`'s plan (`ids`),
 * or all that stands below one (`branch`), now, ahead of anything else. They stay, and follow their changes, while the page is
 * open. `liveReadIn` says whether they are here; until then the page says "Reading…".
 */
export function liveReadNow(slug, what, tag = null) {
  const c = storeItem(slug, "");
  if (c && LIVE.pages?.readNow?.(c, what, tag)) livePollNow();
}
/**
 * A plan's level names as its machine put them in the store (the `plan` value, which holds nothing else of the plan): the
 * labels; null where they are not here (with `ask`, they are asked for); undefined where there is no store, and only
 * fleetctl can say. The Plan and Epics pages read that value with their own reads.
 */
export function livePlanLabels(fleet, name, ask = false) {
  const slug = `${fleet}:${name}`, c = liveUsable() ? storeItem(slug, "plan") : null;
  if (!c) return undefined;
  const v = liveValues().get("tasks", `${c.machine}.${liveToken(c.project)}.plan`);
  if (v) return v.labels ?? [];
  if (ask) liveReadNow(slug, { ids: ["plan"] });
  return null;
}
export const liveReadIn = (slug, what) => { const c = storeItem(slug, ""); return !c || !LIVE.pages?.readIn || LIVE.pages.readIn(c, what); };
/** Task P39.SS2.SH2.T11: ask the live store for up to `last` log lines of project `name` (when "Earlier" is pressed). */
export function liveReadMoreChat(name, last) {
  if (name && LIVE.pages?.readMoreChat?.(name, last)) livePollNow();
}
export const liveChatLimit = (name) => (name && LIVE.pages?.chatLimit ? LIVE.pages.chatLimit(name) : CHAT_LINES);
// Whether the chat of the project `name` comes from the local copy, and whether its lines are in it yet.
const chatFromCopy = (name) => liveUsable() && livePaged() && Boolean(name) && (projectInView() === name || panelProject() === name || mateChatProject() === name);
/**
 * Task P30.SS1.SH1.T96: with no project open, or one of Herdr's own spaces (the First Mate's), the chat is the conversation with
 * the First Mate, which FleetCommand's copies keep: that project's name, else null. Its lines were not read into the local
 * copy then, so every read of another machine's said "could not be read just now", with the machine right there.
 */
export function mateChatProject() {
  if (demo()) return null;
  const slug = currentSlug();
  if (slug && !isHerdrSlug(slug)) return null;
  try { return liveProjectsNow().find((p) => String(p.name).toLowerCase() === "fleetcommand")?.name ?? "FleetCommand"; } catch { return "FleetCommand"; }
}
/** The copy `slug` was not read (its machine is not listed now): chatNote says so until it is. */
export const unreadCopy = (slug) => { if (!EVENTS_UNREAD.has(slug)) EVENTS_UNREAD.set(slug, "failed"); };
const chatHere = (name) => Boolean(LIVE.pages?.chatReady?.(name));
/**
 * The project in view and the machine whose copy of it the page shows: a project's own page, the copy that was opened;
 * every other page, the plan home's copy where it lists the project (tasksmodel.js oneRepoPerProject), else the opened one.
 */
export function projectCopy() {
  const slug = currentSlug();
  const at = slug ? parseSpacedockSlug(slug) : null;
  if (!at?.name) return null;
  const own = isLocalFleet(at.fleet) ? LIVE.here ?? null : liveToken(String(at.fleet));
  const home = homeNow() ? liveToken(homeNow()) : null;
  const atHome = home && LIVE.values.has("spacedocks", `${home}.${liveToken(at.name)}.listing`);
  return { name: at.name, machine: view().kind !== "project" && atHome ? home : own };
}
// The copy whose own values the pages read: "<machine>.<spacedock>" once its data is here; until then, and on a page that does
// not read them (the Dashboard), its summary is drawn. Taken for loaded there, the project had no agent of its own.
function copyInView() {
  // Whether the page reads a project at all is asked first: the Dashboard, which does not, asks this for each of its projects.
  // Nor does a page behind the terminals: its values are let go meanwhile (livestart.js, task P30.SS2.SH2.T9).
  if (!LIVE.pages?.ready() || !readsProject(view(), ANY_PROJECT) || centerShown() !== "mp-view") return null;
  const c = projectCopy();
  return c?.machine && c.name ? `${c.machine}.${liveToken(c.name)}` : null;
}
const ANY_PROJECT = { project: "any" };
// The same with a "~" after it while that copy came from a cache older than the summaries: its summary is then drawn over it
// until it is read, or an agent that ended since was drawn at work (task P30.SS1.SH1.T19).
const viewKey = () => { const at = copyInView(); return at && LIVE.pages?.behind?.() ? `${at}~` : at; };
/** The plan home's name in the store's keys, or null. */
export const liveHomeName = () => LIVE.home ?? null;
// Task P26.SS4.SH1.T1: this machine's name in the store's keys (join.json's machine) and the plan home's, set once at
// start (livestart.js; a check sets them for its stand-in connection).
export function setLiveWho({ here, home } = {}) { if (here !== undefined) LIVE.here = here; if (home !== undefined) LIVE.home = home; }
export const liveHere = () => LIVE.here ?? null;
/** True from the window's start until join.json has been read (task P26.SS5.SH1.T1): no cross-machine read meanwhile. */
export function setLivePending(on) { LIVE.pending = Boolean(on); }
/** How a page that waits too long has the window's read started again ("Try again"): livestart.js lends it. */
export function setLiveRetry(f) { LIVE.retry = typeof f === "function" ? f : null; }
export function liveRetry() { try { LIVE.retry?.(); } catch {} }
/** A page that waits longer than this says why and offers "Try again" (task P30.SS1.SH1.T64). */
export const WAIT_SAID_MS = 10000;
export function pageWaitWhy() {
  if (liveWaiting()) return "This window is still finding out whether this machine uses the live store.";
  if (LIVE.state?.error) return LIVE.state.error;
  if (LIVE.pages?.opening?.()) return "This page's saved copy is still being read from the disk.";
  if (!liveBaseReady() || !livePageReady()) return "The live store has not sent this page yet.";
  return "The projects are still being put together from what was read.";
}
/** Task P10.SS1.SH1.T231: poll the live store now (a click). livestart.js lends the poller's own. */
export function setLivePoll(f) { LIVE.poll = typeof f === "function" ? f : null; }
export function livePollNow() { try { LIVE.poll?.(); } catch {} }
/**
 * For what looks through every project's Tasks whatever page is open (the search box): their rows are asked for and waited
 * for, a few seconds at most (task P39.SS2.SH1.T3). Nothing to do where every copy's rows are here, or it loads no pages.
 */
export async function liveNeedRows() {
  const missing = () => [...summedCopies(LIVE.values)].some((at) => lacksRows(LIVE.values, at));
  if (!liveUsable() || !LIVE.pages || !missing()) return;
  wantRows(true);
  livePollNow();
  for (let i = 0; i < 30 && missing(); i++) await pause(100);
  wantRows(false);
}
// Task P10.SS1.SH1.T230: a Planet the owner opens has its tasks read next, even while the rest of the plan is read: the page
// is told, and the poll that runs takes it ahead (livestore.js `urgent`), or a poll starts now.
export function livePrioritizePlanet(project, id) {
  try { LIVE.pages?.prioritize?.(project, id); } catch {}
  livePollNow();
}
/**
 * Task P10.SS1.SH1.T222: the window has not yet read join.json and live/last.json, so it does not know whether the pages draw
 * from memory. Tasks, the Map, Spacedocks and the workspace's own load wait (a few tens of ms) instead of starting today's
 * local programs for a store that is down; the draw that follows is from the last values (D10).
 */
export const liveWaiting = () => !demo() && Boolean(LIVE.pending);
/** Resolves once the window knows whether a store is joined (and has seeded last.json), or after `maxMs`. */
export async function liveKnown(cx, maxMs = 4000) {
  const end = Date.now() + maxMs;
  while (liveWaiting() && Date.now() < end) await new Promise((r) => { try { cx.timer.after(25, () => r()); } catch { r(); } });
}
/**
 * Whether a page may draw from the live values: the store joined, and the connection is live or holds the last values it
 * had (a break keeps drawing them, marked "as of"; decisions D4). False means today's reads, as before.
 */
export function liveUsable() {
  if (demo() || !LIVE.here) return false;
  // Task P30.SS1.SH1.T13 (rebuild stage 2): the pages read the local copy whenever it holds values, whatever the fill is
  // doing (not started, reading, down, stopped). Only a machine with no copy at all keeps today's reads.
  // A machine found not to be joined ("off") has no fill for the copy and keeps today's reads.
  const p = LIVE.state?.phase;
  if (p === "live") return LIVE.values.size() > 0;
  if (p === "off") return false;
  return Boolean(LIVE.held) && LIVE.values.size() > 0;
}
/**
 * Task P10.SS1.SH1.T230: the plan in view is still being read from the live store: no store read of it has ended, and no
 * saved copy complete with it was restored. A Plan page then says "Reading the plan" and counts nothing, so a part of the
 * plan is never shown as all of it. A cached plan is in at once. This machine's own records (fleetctl) do not count.
 */
// Task P30.SS1.SH1.T60: nor is the end of the read enough. The projects are built from the values after it, and the tab's
// model from the project after that; until both are done the tab still draws the rows of a moment before. `rows`: the plan
// rows that are drawn (none given: the read alone). Every build notes how many task changes its rows were built from.
export function liveReadingPlans(rows = null) {
  if (!liveUsable() || !LIVE.pages?.planRead) return false;
  if (!LIVE.pages.planRead()) return true;
  const at = LIVE.pages.planReadAt?.();
  return at != null && Array.isArray(rows) && builtAt(rows) < at;
}
const ROWS_BUILT = (LIVE.rowsBuilt ??= new WeakMap()); // a project's planItems -> the count of task changes they hold
const builtAt = (rows) => ROWS_BUILT.get(rows) ?? -1;
const taskRev = () => { const v = LIVE.values; return typeof v.revOf === "function" ? v.revOf("tasks") : v.rev; };
const noteBuilt = (list, rev) => { for (const p of list) if (Array.isArray(p?.planItems)) ROWS_BUILT.set(p.planItems, rev); };
/**
 * Task P30.SS1.SH1.T60: how much of project `p`'s plan its rows hold, the one guard of every screen that counts one:
 * "all"; "open", every item not finished, from the project's summary (its counts by status are `p.counts`); or null, a part of
 * it, whose numbers are never shown as totals.
 */
const machineOf = (p) => (isLocalFleet(p.fleet) ? LIVE.here : liveToken(String(p.fleet)));
/** When the last whole plan on show is from (ms), while the store it came from is filled again after a restart; else null. */
export const planOldAt = (p) => (demo() || !p || p.loose || !liveUsable() ? null : LIVE.pages?.planOld?.(`${machineOf(p)}.${liveToken(p.name)}`) ?? null);
/**
 * Whether project `p`'s plan comes from this window's own copy, so its file need not be read (task P30.SS2.SH2.T9): a saved copy is
 * being loaded, or, where the rows drawn are a `part`, all of it is in and they are being built.
 */
export const planSavedComing = (p, part) => liveUsable() && Boolean(LIVE.pages?.opening?.() || (part && LIVE.pages?.planAt?.(`${machineOf(p)}.${liveToken(p.name)}`) != null));
/** That as words, "as of 11:40", or "": of one project, or the oldest of a list. */
export const planOld = (ps) => { const at = arr(Array.isArray(ps) ? ps : [ps]).map(planOldAt).filter((x) => x != null); return at.length ? asOfText(Math.min(...at) || NaN) : ""; };
export function planHolds(p, rows = p?.planItems) {
  if (demo() || !p || p.loose || !liveUsable() || !LIVE.pages?.planAt) return "all";
  const m = machineOf(p), copy = `${m}.${liveToken(p.name)}`;
  const at = LIVE.pages.planAt(copy);
  if (at != null && builtAt(rows) >= at) return "all";
  // The summary is drawn over what is loaded, except on a page that takes the project's own values.
  // Not while its rows are still to come (task P39.SS2.SH1.T3): the head has only the few every page draws.
  if (viewKey() !== copy && headOf(LIVE.values, copy) && !lacksRows(LIVE.values, copy) && keepsSummaries(LIVE.values, m)) return "open";
  return at != null || rows?.length || LIVE.values.get("spacedocks", `${copy}.listing`)?.planAt ? null : "all";
}
/** The number `n` counted from project `p`'s rows, or "…" while they hold a part of its plan. `need`: "open" or "all". */
export const planNumber = (p, n, need = "open") => { const has = planHolds(p); return has === "all" || has === need ? n : "…"; };
/** The Tasks done of project `p`: its rows' own (`n`), else its summary's, else "…". */
export const planDone = (p, n) => planNumber(p, n, "all") !== "…" ? n : planHolds(p) === "open" && p.counts ? Number(p.counts["task:done"] ?? 0) : "…";
/** Over many projects a number is at least `n` while one of them is a part: "12+". */
export const plansPart = (projects) => arr(projects).some((p) => planHolds(p) === null);
/** The live store stopped answering and the plan in view is not whole here: it is not being read, whatever its page says. */
export const planStopped = () => LIVE.state?.phase === "down" && ![...(LIVE.values.progress?.values() ?? [])].some((g) => g.fresh && !g.done);
/** What a page says of a plan it holds a part of (`n` items, or none), in its header. */
export const planPartText = (n) => (planStopped() ? `The live store stopped answering: ${n ? `${n} items of the plan` : "nothing of the plan"} came in`
  : n ? `Reading the plan: ${n} so far` : "Reading the plan…");
/** Project `p` as last built from the copy: a page reads its project again every 4 s only. */
export const liveNewest = (p) => (p && !demo() && liveUsable() && LIVE.pages && LIVE.proj?.list.find((x) => x.slug === p.slug)) || p;
/** The plan rows of project `p` as last built: a page may hold the project of the build before. */
export const livePlanRows = (p) => (LIVE.pages && LIVE.proj?.list.find((x) => x.slug === p?.slug)?.planItems) || p?.planItems;
/**
 * Whether Planet `id` of project `p` was read whole (it was opened, so its own read ran) and `rows` hold that read: its
 * count is then true while the rest of the plan is still read.
 */
export function livePlanetWhole(p, rows, id) {
  const c = projectCopy();
  const m = c?.machine && liveToken(c.name) === liveToken(p?.name) ? c.machine : LIVE.here;
  const r = LIVE.values.progress?.get(`tasks|${liveToken(m)}.${liveToken(p?.name)}.${id}.>`);
  return Boolean(r?.done) && r.at != null && builtAt(rows) >= r.at;
}
/**
 * Task P10.SS1.SH1.T230: while the plan in view is read, how many of its items are in the page so far: { read }. Null when
 * the plan is not being read or nothing of it is in yet. No total is given while it reads: the summary's counts are tasks
 * only and the reads' "left" is not the plan's whole, so the page says "Reading the plan: N so far" until the read has ended
 * and the whole plan shows with its own totals.
 */
export function liveReadingCount(p) {
  if (!p) return null;
  const read = Array.isArray(p.planItems) ? p.planItems.length : 0;
  if (read === 0) return null;
  return { read };
}
/** True while the connection is down and the pages draw the last values it holds: they say "as of <time>". */
export const liveStale = () => liveUsable() && LIVE.state?.phase !== "live";
/**
 * Task P26.SS5.SH1.T1: the store is joined and not answering (down, or trying again), whether or not any value is held.
 * While it is true no page starts a fleet-wide or other cross-machine read (decisions D4).
 */
export function liveDown() {
  if (demo()) return false;
  // The window has started to read join.json and does not know yet whether a store is joined: no cross-machine read
  // goes meanwhile (livestart.js clears it as soon as it knows).
  if (LIVE.pending) return true;
  if (!LIVE.here) return false;
  const p = LIVE.state?.phase;
  return p === "down" || p === "connecting" || p === "loading";
}
/** The note over every page while the store is down or not read yet: { kind, text } or null (livestore-read.js downNote). */
export function liveDownNote(now = new Date()) {
  return downNote({ joined: Boolean(LIVE.here) && !demo(), phase: LIVE.state?.phase, quiet: Boolean(LIVE.state?.quiet), held: Boolean(LIVE.held) && LIVE.values.size() > 0, asOf: LIVE.values.asOf,
    own: LIVE.own ? { at: ownCurrent(now.getTime()) ? LIVE.own.at : null, error: LIVE.own.error } : null }, (at) => asOfText(at, now));
}
// A program that reaches other machines: `--fleet <another>`, or one of the fleet-wide reads.
const CROSS_MACHINE = [["screen", "fleet"], ["fleet", "ls"]];
export function isCrossMachineRead(positional) {
  const p = (positional ?? []).map(String);
  if (!isReadCall(p)) return false;
  if (p[0] === "--fleet") return !isLocalFleet(p[1]);
  // Task P10.SS1.SH1.T231: `screen fleet --local` reads this machine only.
  if (p.includes("--local")) return false;
  return CROSS_MACHINE.some((r) => r.every((w, k) => p[k] === w));
}
/** How many cross-machine reads were refused while the store was down (a count for the proof), and the sentence they got. */
export const liveBlockedReads = () => (globalThis.__fvLiveBlocked ??= { n: 0 }).n;
export const LIVE_PENDING_ERR = "Finding out whether this machine uses the live store; no other machine is asked until then.";
export const LIVE_DOWN_ERR = "The live store is not answering, so no other machine is asked; the last values stay until it is back.";
const liveCtx = () => ({ here: LIVE.here, home: homeNow(), silent: silentNow(), heardText });
/**
 * Task P30.SS1.SH1.T13: the values the pages are worked out from. In a window that loads page by page, a project that is not
 * in view is read from its summary (livepages.js pageValues); worked out once per change of the values or of the project.
 */
function pageVals() {
  const v = LIVE.values, silent = silentNow();
  if (!LIVE.pages) return silent.size ? livePages.pageValues(v, null, { silent, summaries: false }) : v;
  const inView = viewKey(), quiet = silentKey();
  const c = LIVE.pageVals;
  if (c && c.values === v && c.rev === v.rev && c.inView === inView && c.quiet === quiet) return c.out;
  const out = livePages.pageValues(v, inView?.endsWith("~") ? null : inView, { silent, ...coreSays() });
  LIVE.pageVals = { values: v, rev: v.rev, inView, quiet, out };
  return out;
}
/** Whether the waste report's list is open: its text (over a megabyte) is read only then. */
export const wasteListWanted = () => Boolean(LIVE.wasteList);
export function wantWasteList(on) {
  if (Boolean(LIVE.wasteList) === Boolean(on)) return;
  LIVE.wasteList = Boolean(on);
  if (on) livePollNow();
}
/**
 * Task P30.SS1.SH1.T13: one derivation from the local copy, worked out once per change of the copy (and of who this machine
 * and the plan home are). Pages draw many times between two changes; each draw used to work it out again, which in the
 * window's runtime took a large part of a slice for each one.
 * Task P30.SS1.SH1.T94: a result of another stamp can never be used again, so all of them go at the first change; `of` is
 * what else this one was worked out for. Kept till there were 200, they were lists of tens of thousands of events, a new
 * one each minute for each project, and filled the window's script heap (docs/development.md, "The window's script heap").
 */
function liveMemo(name, f, of = "") {
  const m = (LIVE.memo ??= new Map());
  const v = LIVE.values;
  const stamp = `${v.rev}\0${LIVE.here ?? ""}\0${LIVE.home ?? ""}\0${LIVE.pages ? viewKey() ?? "" : ""}\0${silentKey()}\0${rosterKey()}`;
  const had = m.get(name);
  if (had && had.values === v && had.stamp === stamp && had.of === of) return had.out;
  m.delete(name);
  for (const [k, x] of m) if (x.values !== v || x.stamp !== stamp) m.delete(k);
  const out = f();
  if (m.size > 200) m.clear();
  m.set(name, { values: v, stamp, of, out });
  return out;
}
/** How many results are kept (test/p30-t94-script-heap.test.ts). */
export const liveMemoSize = () => LIVE.memo?.size ?? 0;
/** `fleetctl bearings --json` of each fleet, from the live values ([{ fleet, ok, json, err }]). */
export const liveBearingsNow = () => liveMemo("bearings", () => livePages.liveBearings(pageVals(), liveCtx()));
/** `fleetctl status --json` of each fleet, from the live values ([{ fleet, list }]; the Spacedocks page's reports). */
export const liveStatusesNow = () => liveMemo("statuses", () => livePages.liveStatuses(pageVals(), liveCtx()));
/** The fleet listing (`fleet ls`'s shape) from the live values. */
export const liveFleetListingNow = () => liveMemo("listing", () => inFleet(completeListing, livePages.liveFleetListing(pageVals(), liveCtx())));
/** The machine rows: every member of the fleet, with the live values of those that have some (task P30.SS1.SH1.T37). */
// From the values as they are: `pageValues` hands the machines' own on unchanged, and working it out took 40 ms of the 50 a draw
// has, in whichever view drew first after a change: the status bar, the side list or the Dashboard (task P30.SS1.SH1.T64).
export const liveMachinesNow = () => liveMemo("machines", () => inFleet(completeRows, livePages.liveMachineRows(LIVE.values, liveCtx())));
/**
 * Task P30.SS1.SH1.T13: work out what the pages read from the values as they are now, one step at a time with a pause between,
 * so a draw that follows finds it ready. All of it inside one draw ran past the runtime's limit on the Decisions page.
 */
export async function warmPages() {
  const ms = [];
  for (const f of [pageVals, liveFleetListingNow, liveBearingsNow]) {
    const from = Date.now();
    try { f(); } catch {}
    ms.push(Date.now() - from);
    await pause(1);
  }
  noteLater("mp.pageWarm", { ms, at: Date.now() }); // for a proof: written by itself it drew every view at every change (task P32.SS1.SH2.T23)
}
const PAGE_BUCKETS = ["decisions", "tasks", "spacedocks", "agents", "assimilations"];
/**
 * A number that changes when a value the Decisions page or the Dashboard draws changed. A machine's heartbeat (the `fleet`
 * bucket) does not move it, so a quiet fleet redraws nothing. A connection from before a reload (no per-bucket counts)
 * gives the total.
 */
function pageRev() {
  const v = LIVE.values;
  const rev = typeof v.revOf === "function" ? v.revOf(...PAGE_BUCKETS) : v.rev;
  const quiet = silentKey(); // a machine fell silent, or is back: its agents and its age change
  if (!LIVE.pages) return quiet ? `${rev}~${quiet}` : rev;
  return `${rev}|${viewKey() ?? ""}${quiet ? `~${quiet}` : ""}`; // another project in view reads other values
}
// The project in view changed: it and the one before it are read from other values now, so both are built again.
function dirtyInView(d) {
  const quiet = silentKey();
  if ((d.quiet ?? "") !== quiet) { d.quiet = quiet; d.all = true; }
  const now = LIVE.pages ? viewKey() : null;
  if (d.inView === now) return;
  // A whole plan whose summary says nothing else is the same from either, so it is not built again when its page is left or its read
  // ended: a large one was in memory twice meanwhile (task P30.SS2.SH2.T9).
  const bare = (x) => x?.replace("~", ""), from = bare(d.inView);
  const same = from && (now === null ? from === d.inView : from === now) && LIVE.pages?.planAt?.(from) != null && !livePages.summaryNews(LIVE.values, from);
  if (!same) for (const x of [d.inView, now]) if (x) d.set.add(bare(x).slice(x.indexOf(".") + 1));
  d.inView = now;
}
// Task P30.SS1.SH1.T13: also moves when a stepwise build of the spacedocks finished, so a page that read the list before
// it was built reads it again.
export function liveRevNow() {
  return LIVE.stepper ? `${pageRev()}:${LIVE.projGen ?? 0}` : pageRev();
}
/**
 * Task P32.SS1.SH2.T23: what a view holds of its last read, for drawpace.js drawNews. What it reads as it draws (the live values)
 * is drawn with them, by livestart.js. Null where the window reads programs, or draws made-up data: nothing tells then.
 */
export const liveNews = (...shown) => (liveUsable() && !demo() ? [statusRev(), ...shown] : null);
/** The projects as a view holds them: one that was built anew is another object. */
export const projectsNews = (list) => arr(list).map((p) => (p?.loose || isHerdrSlug(p?.slug) ? [p.slug, arr(p.agents).map((a) => a.name)] : numberOf(p)));
/** The machines' rows as the lists beside the pages show them; `figures` for a page that shows their figures too. */
export const rowsNews = (list, figures = false) => arr(list).map(({ stats, desc: _desc, ...m }) => [m, figures ? [stats?.cpu, stats?.memory, stats?.disk].map((n) => Math.round(Number(n)) || 0) : 0]);
/** Every spacedock once, with its plan, tasks and agents, from the live values. Kept until the values change. */
export function liveProjectsNow() { return withHeldAttach(projectsWithoutStopped(liveProjectsAll()), true); }
function liveProjectsAll() {
  const c = LIVE.proj;
  const rev = pageRev();
  if (c && c.rev === rev && c.here === LIVE.here && c.home === (LIVE.home ?? null)) return c.list;
  // Only the spacedocks whose values changed since the last build are built again (a plan of hundreds of tasks costs real
  // time in the window's runtime): the changed keys name them. A new connection, a new machine name or plan home: all.
  const d = (LIVE.dirty ??= { values: null, set: new Set(), cache: new Map(), all: true, unsub: null });
  if (d.values !== LIVE.values) {
    d.unsub?.();
    d.values = LIVE.values; d.set = new Set(); d.cache = new Map(); d.all = true;
    d.unsub = LIVE.values.onChange((bucket, key) => { const sd = livePages.spacedockOfKey(key); if (sd) d.set.add(sd); });
  }
  if (c && (c.here !== LIVE.here || c.home !== (LIVE.home ?? null))) d.all = true;
  if (!LIVE.stepper) dirtyInView(d); // the build in steps asks it itself, off the draw
  const opts = {
    ...liveCtx(), build: buildPlanView, slug: spacedockSlug, normalizeAgent, fleetLabelOf: (f) => (isLocalFleet(f) ? "This fleet" : String(f)),
    cache: d.cache, dirty: d.all ? null : d.set,
  };
  const who = { rev, here: LIVE.here, home: LIVE.home ?? null };
  // Task P30.SS1.SH1.T13: in the window the build runs a spacedock per slice in the copy's own background loop
  // (livestart.js runs runProjectsBuild): a draw only asks for it, since a draw may not start a task, and gets the last
  // whole list meanwhile, never a half-built one, and nothing at all only before the first build is done.
  if (LIVE.stepper) { LIVE.buildWanted = true; return c?.list ?? []; }
  const tasksAt = taskRev();
  const list = livePages.liveProjects(pageVals(), opts);
  d.set = new Set(); d.all = false;
  LIVE.proj = { ...who, list };
  noteBuilt(list, tasksAt);
  cacheSpacedocks(list);
  return list;
}
/** Whether a draw asked for the spacedocks to be built from the copy again. */
export const projectsBuildWanted = () => Boolean(LIVE.buildWanted);
/**
 * Task P30.SS1.SH1.T13: build the spacedocks from the copy, a spacedock (or a few hundred of its items) per slice, with
 * `sleep(ms)` between slices. Run only by the copy's background loop. Returns whether it built a new list.
 */
export async function runProjectsBuild(sleep) {
  LIVE.buildWanted = false;
  const mine = (LIVE.building = {});
  const c = LIVE.proj;
  const rev = pageRev();
  if (!liveUsable() || (c && c.rev === rev && c.here === LIVE.here && c.home === (LIVE.home ?? null))) { LIVE.building = null; return false; }
  const d = (LIVE.dirty ??= { values: null, set: new Set(), cache: new Map(), all: true, unsub: null });
  if (d.values !== LIVE.values) {
    d.unsub?.();
    d.values = LIVE.values; d.set = new Set(); d.cache = new Map(); d.all = true;
    d.unsub = LIVE.values.onChange((bucket, key) => { const sd = livePages.spacedockOfKey(key); if (sd) d.set.add(sd); });
  }
  if (c && (c.here !== LIVE.here || c.home !== (LIVE.home ?? null))) d.all = true;
  dirtyInView(d);
  const opts = {
    ...liveCtx(), build: buildPlanView, slug: spacedockSlug, normalizeAgent, fleetLabelOf: (f) => (isLocalFleet(f) ? "This fleet" : String(f)),
    cache: d.cache, dirty: d.all ? null : d.set,
  };
  const who = { rev, here: LIVE.here, home: LIVE.home ?? null, inView: d.inView ?? null };
  if (d.all) d.cache.clear(); // what is in it from here on was built by this build, or by one that goes on after it
  d.doing = d.set;
  d.set = new Set(); d.all = false;
  const tasksAt = taskRev(); // with the changed set taken: what changes from here on is in the next build
  const from = Date.now();
  let slices = 0, longest = 0, done = false, sliceAt = Date.now();
  LIVE.projError = null;
  try {
    const steps = livePages.liveProjectSteps(pageVals(), opts);
    for (;;) {
      const r = steps.next();
      longest = Math.max(longest, Date.now() - sliceAt);
      if (r.done) {
        await readyForDraws(r.value, sleep);
        LIVE.proj = { ...who, list: r.value }; noteBuilt(r.value, tasksAt); LIVE.projGen = (LIVE.projGen ?? 0) + 1; cacheSpacedocks(r.value); done = true; break; }
      // A short step: the next one in the same slice. It was 25 ms, and with a long step after it a slice took 73 ms on the
      // owner's Mac: over the limit, which ends the build and costs 5 s before it goes on (task P30.SS2.SH2.T4).
      if (Date.now() - sliceAt < READY_SLICE_MS) continue;
      slices++;
      await sleep(1);
      sliceAt = Date.now();
    }
  } catch (e) {
    LIVE.projError = String(e?.stack ?? e?.message ?? e).slice(0, 600);
    d.all = true; // a build that broke off builds every spacedock next time
  }
  d.doing = null;
  LIVE.projBuilt = { ms: Date.now() - from, slices, longest, at: Date.now(), error: LIVE.projError };
  if (LIVE.building === mine) LIVE.building = null;
  if (done) copyChanged();
  return done;
}
/** How long one step of `readyForDraws` works before it pauses (ms). */
const READY_SLICE_MS = 8;
/**
 * Task P30.SS1.SH1.T101: what every view looks up in the projects, worked out before they are handed to the draws. Whichever
 * view drew first after a change gathered every plan's Tasks by itself: 49 ms in the LCARS side panel, 25 to 36 in the status bar.
 */
export async function readyForDraws(list, sleep) {
  let from = Date.now();
  const steps = arr(list).flatMap((p) => (Array.isArray(p?.tasks) ? [() => readyPlan(p.tasks), () => taskIndexOf(p.tasks)] : []));
  // The Tasks tab of the project in view draws from the newest list at once (workspace.js liveNewest).
  const at = currentSlug(), seen = arr(list).find((p) => p?.slug === at && Array.isArray(p.tasks));
  if (seen) steps.push(() => taskTally(seen.tasks), () => boardFacts(seen.tasks), () => dayTasks(seen.tasks), () => boardColumnsOf(seen.tasks, TASK_COLS));
  for (const step of [...steps, () => planCopies(list), () => taskSets(list)]) {
    if (Date.now() - from >= READY_SLICE_MS) { await sleep(1); from = Date.now(); }
    try { step(); } catch {} // the draw that needs it works it out, and says what is wrong
  }
}
/**
 * Task P30.SS1.SH1.T62: the runtime stopped a build for good (a slice over its limit ends the whole task, and nothing can
 * catch that). The next one goes on after what was built, with the changes the stopped one had taken.
 */
export function projectsBuildLost() {
  const d = LIVE.dirty;
  for (const x of d?.doing ?? []) d.set.add(x);
  if (d) d.doing = null;
  LIVE.buildWanted = true;
}
/** Whether the spacedocks have been built from the local copy once (before that a page says it is reading them). */
export const liveProjectsReady = () => !LIVE.stepper || Boolean(LIVE.proj);
/** Whether the store names any project, built into the list or not yet: an empty list is then not "none" (task P30.SS1.SH1.T60). */
export const liveHasProjects = () => LIVE.values.keys("spacedocks").some((k) => k.endsWith(".listing"));
/**
 * Whether any machine lists a project of this name: true, false, or null while that is not known (task P30.SS2.SH2.T1). It is
 * known only from lists that were read: the live values once they are in and `fleet`'s machine lists some project there, else
 * every machine's own answer. A list that failed, is late or is empty says nothing.
 */
export async function projectListed(fleet, name) {
  const same = (n) => String(n ?? "").trim().toLowerCase() === String(name ?? "").trim().toLowerCase();
  if (!String(name ?? "").trim() || demo()) return null;
  if (liveListed() || liveUsable()) {
    const lists = LIVE.values.entries("spacedocks").map(([k, v]) => ({ at: liveSplitKey(k), v })).filter((x) => x.at?.id === "listing");
    if (lists.some((x) => same(x.v?.name) || same(x.at.spacedock))) return true;
    const m = isLocalFleet(fleet) ? LIVE.here : liveToken(String(fleet));
    return LIVE.state?.phase === "live" && liveBaseReady() && lists.some((x) => x.at.machine === m) ? false : null;
  }
  const groups = arr(await listSpacedockGroups().catch(() => null));
  if (groups.some((g) => arr(g.spacedocks).some((p) => same(p.name)))) return true;
  return groups.length && groups.every((g) => g.ok) && groups.some((g) => (isLocalFleet(fleet) ? g.local : g.fleet === fleet) && arr(g.spacedocks).length) ? false : null;
}
/** How the last stepwise build went: { ms, slices, longest, at }. */
export const liveProjectsBuilt = () => LIVE.projBuilt ?? null;
/**
 * Task P30.SS1.SH1.T13: the window lends how to run the spacedocks' build a slice at a time: { spawn(fn), sleep(ms), built() }.
 * `built` is called after each build (a redraw). Tests and the screen check lend none and build at once.
 */
export function setLiveStepper(s) {
  LIVE.stepper = s ?? null;
  // A build that a new start cut off never goes on, and what it had to build is already ticked off.
  if (LIVE.building) { LIVE.building = null; projectsBuildLost(); }
}
/**
 * Task P10.SS1.SH1.T223: the folder of spacedock `name` on `fleet` as the live values list it (`<machine>.<spacedock>.listing`),
 * or "". On 21 Dec both windows stopped part way through the store's first load (the PC's connection was cut as a slow
 * consumer), so they held the decisions but no listing, and every answer went out with no `--root`.
 */
export function liveSpacedockPath(fleet, name) {
  const want = String(name ?? "");
  if (!want) return "";
  const machine = liveToken(isLocalFleet(fleet) ? LIVE.here : String(fleet));
  if (!machine) return "";
  let byToken = "";
  for (const [k, v] of LIVE.values.entries("spacedocks")) {
    const p = liveSplitKey(k);
    if (!p || p.id !== "listing" || p.machine !== machine) continue;
    const path = typeof v?.path === "string" ? v.path : "";
    if (!path) continue;
    if (v.name === want) return path;
    if (!byToken && p.spacedock === liveToken(want)) byToken = path;
  }
  return byToken;
}
/**
 * Task P10.SS1.SH1.T223: the folder of spacedock `name` on `fleet`, for a call that must name it (`--root`): the live
 * listing, else that machine's own registry (`fleetctl [--fleet <f>] spacedock ls --json`), else "". Never FleetView's
 * own folder. The registry read is part of a change the owner made (an answer), so it goes while the store is down, as
 * the change itself does (task P26.SS5.SH1.T1 stops only the pages' reads then); it goes straight to execFleetctl.
 */
export async function spacedockRootOf(fleet, name) {
  const want = String(name ?? "");
  if (!want) return "";
  const live = liveSpacedockPath(fleet, want);
  if (live) return live;
  if (demo()) return "";
  const args = [...(isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)]), "spacedock", "ls", "--json"];
  let list = null;
  try {
    const r = await execFleetctl(args, { timeout: 30000, urgent: true });
    if (r?.code === 0) list = JSON.parse(stripBom(r.stdout));
  } catch {}
  if (!Array.isArray(list)) return "";
  const named = (s) => typeof s?.path === "string" && s.path !== "";
  const hit = list.find((s) => named(s) && s.name === want)
    ?? list.find((s) => named(s) && String(s.name).toLowerCase() === want.toLowerCase());
  return hit ? hit.path : "";
}
/** The sentence when no folder was found for a spacedock: nothing was sent. */
export function noRootError(name, fleet) {
  const where = isLocalFleet(fleet) ? "this computer" : String(fleet);
  return `Nothing was recorded: the folder of ${name || "this spacedock"} on ${where} could not be found (not in the live store, not in fleetctl spacedock ls there). Check that it is a registered spacedock there and try again.`;
}
/**
 * What `spend panel`, `spend --period history` or `usage` printed on a machine, from the live values: { ok, json, err } as `hp`
 * answers (task P26.SS4.SH1.T3). The watcher of each machine puts them about once a minute (src/livestore-spend.ts).
 */
export function liveSpendRead(fleet, kind) {
  const m = isLocalFleet(fleet) ? LIVE.here : String(fleet ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  // A report too big for one value comes in parts; spendReadOf joins them (task P10.SS1.SH1.T224).
  const v = livePages.spendReadOf(LIVE.values, m, kind);
  if (!v) return { ok: false, json: null, missing: true, err: `The live store has no ${kind} read from ${isLocalFleet(fleet) ? "this machine" : fleet} yet.` };
  return v.ok ? { ok: true, json: v.json ?? null, err: "" } : { ok: false, json: null, err: String(v.err ?? "no answer") };
}
/**
 * Task P30.SS1.SH1.T13: the Dollars wasted report from the copy (livepages.liveWaste), worked out again only when a spend
 * value changed (the PC's report is over a megabyte). null when none was read yet.
 */
/** Task P30.SS1.SH1.T13: a number that moves when a spend value of the copy changed. */
export const liveSpendRev = () => {
  const v = LIVE.values;
  return typeof v.revOf === "function" ? v.revOf("spend") : v.rev;
};
export function liveWasteNow() {
  const v = LIVE.values;
  const rev = liveSpendRev();
  const c = LIVE.waste;
  if (c && c.values === v && c.rev === rev && c.here === LIVE.here) return c.out;
  // While a newer report is on its way in, the last one stays.
  const out = livePages.liveWaste(v, LIVE.here) ?? (c && c.values === v && c.here === LIVE.here ? c.out : null);
  LIVE.waste = { values: v, rev, here: LIVE.here, out };
  return out;
}
/**
 * The same report for a draw: { rep, fresh }, the last one worked out, never worked out here. The whole report is over a
 * megabyte, and joining and parsing it took 23 ms of the Dashboard's draw each time a spend value changed.
 */
export function liveWasteHeld() {
  const c = LIVE.waste;
  const mine = c && c.values === LIVE.values && c.here === LIVE.here;
  return { rep: mine ? c.out : null, fresh: Boolean(mine) && c.rev === liveSpendRev() };
}
/** `bug list --json` of each machine, from the live values ([{ fleet, ok, json: { bugs }, err }]; task P26.SS4.SH1.T3). */
export const liveBugsNow = () => liveMemo("bugs", () => livePages.liveBugs(pageVals(), liveCtx()));
/** The Ship's Log of each spacedock on each machine, from the live values ([{ fleet, spacedock, path, log }]). */
export const liveShipsLogNow = () => liveMemo("shipslog", () => livePages.liveShipsLog(pageVals(), liveCtx()));
/** `topology --json`'s fleets, from the live values. */
export const liveTopologyNow = () => liveMemo("topology", () => livePages.liveTopology(pageVals(), liveCtx()));
/** `assimilation list --json` of each machine, from the live values: [{ fleet, items }]. */
export const liveAssimilationsNow = () => liveMemo("assimilations", () => livePages.liveAssimilations(pageVals(), liveCtx()));
/** The Dashboard's ledger records of one project per day, from the live values. */
export const liveEventsNow = (project, sinceMs = 0) => liveMemo(`events\0${project?.slug ?? project?.name ?? ""}`, () => livePages.liveEvents(LIVE.values, { ...liveCtx(), sinceMs }, project), Math.floor(sinceMs / 60000));
/** The plan home as `plan home --json` gives it to the conversation join: { home, here }. */
export const liveHomeInfo = () => { const home = homeNow(); return { home, here: Boolean(home) && home === LIVE.here }; };
/** One project's open questions and approvals as a conversation, from the live values. */
export const liveConversationNow = (project) => livePages.liveConversation(LIVE.values, liveCtx(), project);
// Everything fleet-wide (the last answer of `screen fleet`), or null when fleetctl has never answered.
// `fresh`: the person just changed something from here and waits to see it.
export async function fleetData({ fresh = false } = {}) {
  if (demo()) return null;
  const f = ST.fleet, s = ST.snaps;
  dropStale(f);
  dropStale(s);
  if (fresh) f.fresh = true;
  // A caller after a change made from here waits for the new answer, also when the combined refresh below
  // takes the fleet's turn (task 166: the list read after Commission came back without the new spacedock).
  const wantNew = () => f.fresh;
  // An answer from a fleetctl older than this FleetView (no agent terminals) is read again once (plan task 159).
  if (f.val && !("terminals" in f.val) && !f.p && !f.oldOnce) { f.oldOnce = true; f.fresh = true; }
  const wanted = Date.now() - ST.wantSnaps < WANT_FOR;
  if (wanted && !s.p && (s.fresh || !s.tried || (!storePaused() && Date.now() >= nextRefreshAt(s, FLEET_EVERY)))) {
    if (s.fresh && f.p) await f.p; // never beside the running one
    if (!s.p && !f.p) {
      const waitNew = fresh || wantNew();
      // The others are wanted and due: one call answers them and the fleet. The fleet keeps its own pace
      // (a slow call with every snapshot does not hold back the plain fleet refresh).
      const p = startRefresh(s, () => fetchFleet(true));
      f.tried = true;
      f.fresh = false;
      f.p = p.then((v) => {
        f.startAt = s.startAt;
        if (s.ok) { f.val = v; f.ok = true; f.endAt = s.endAt; }
        f.p = null;
        return f.val;
      });
      if (waitNew) return f.p;
    }
  }
  return fromEntry(f, FLEET_EVERY, () => fetchFleet(false));
}
// The snapshot of every spacedock (the last answer of `screen fleet --snapshots`): { fleet: { path: snapshot } }.
async function othersData() {
  ST.wantSnaps = Date.now();
  const s = ST.snaps;
  const wait = s.val == null || s.fresh; // the very first answer, or the one after a change made from here
  await fleetData();
  if (wait && s.p) await s.p;
  return s.val?.snapshots ?? null;
}
// The spacedock the center view shows, or null.
export function slugOnScreen() {
  if (centerShown() !== "mp-view") return null;
  const v = view();
  return v.kind === "project" && v.slug ? v.slug : null;
}
const snapKey = (sd) => (isLocalFleet(sd.fleet) ? "local" : String(sd.fleet));
// Bug B45: a fleet's snapshots are keyed by the spacedock's path, so two spacedocks of one name on one machine
// (the Mac's two wipEouts) no longer hide each other. A name key is read only from an older fleetctl's answer,
// and never for a spacedock whose name its fleet holds twice (that answer cannot tell the two apart).
const snapOf = (all, sd) => {
  const m = all?.[snapKey(sd)];
  return okSnap(m?.[sd.path]) ?? (sd.dupe ? null : okSnap(m?.[sd.name]));
};
const okSnap = (j) => (j && typeof j === "object" && !Array.isArray(j) && "plan" in j ? j : null);
/** A spacedock's snapshot as far as the live values hold it ({ plan, planAt, health, berths }), or null when none holds it. */
function liveSnapshotOf(sd) {
  const p = liveProjectsNow().find((x) => x.slug === sd.slug);
  if (!p) return null;
  return { plan: p.planItems, planAt: p.planAt, planGate: p.planGate, proofs: p.proofs, health: p.health, berths: p.berths, ships: [], reservations: [], holds: [], agents: [] };
}
// One spacedock's snapshot ({ plan, show, agents, ships, berths, holds, health, reservations[, events] }),
// the newest answer there is, or null.
export async function spacedockData(sd, { events = false } = {}) {
  if (!sd?.path || demo()) return null;
  // Task P30.SS1.SH1.T13: in a window that loads page by page the open one's own values are loaded too, so nothing here asks
  // fleetctl. `events`: the chat of another machine's spacedock, whose messages only its snapshot carries.
  if (liveUsable() && livePaged() && !events) return liveSnapshotOf(sd);
  // Task P26.SS4.SH1.T2: with the live store, only the spacedock open in the center view reads its own snapshot; every
  // other one is its live values (memory), and `screen fleet --snapshots` is never started.
  if (liveUsable() && slugOnScreen() !== sd.slug) return liveSnapshotOf(sd);
  const fromOthers = () => snapOf(ST.snaps.val?.snapshots, sd);
  if (slugOnScreen() === sd.slug) {
    let e = ST.sd.get(sd.slug);
    if (!e) ST.sd.set(sd.slug, (e = entry()));
    dropStale(e);
    const fetch = async () => okSnap((await fleetctlFor(sd.fleet, ["screen", "snapshot"], { json: true, root: sd.path, name: sd.name, events: isLocalFleet(sd.fleet) ? undefined : true }, FLEET_TIMEOUT)).json);
    const other = fromOthers();
    // A spacedock just opened shows what the others' refresh already has while its own first read runs.
    if (!e.tried && other) { e.tried = true; e.val = other; e.startAt = ST.snaps.startAt; e.endAt = ST.snaps.endAt; }
    const own = await fromEntry(e, ON_SCREEN_EVERY, fetch);
    return ST.snaps.endAt > e.endAt && other ? other : own ?? other;
  }
  const all = await othersData();
  const own = ST.sd.get(sd.slug);
  const other = snapOf(all, sd);
  return own?.val && own.endAt > ST.snaps.endAt ? own.val : other ?? own?.val ?? null;
}
/**
 * The owner asked for this project as it is now (the Plan tab's Refresh): the next spacedockData of it is a new read, not the
 * answer kept until the next turn, 12 s away at most and four times that while the window is hidden. Only its own snapshot:
 * the fleet-wide reads, which ask every machine, keep their turn (task P33.SS1.SH2.T10).
 */
export function projectAsked(slug) {
  const e = ST.sd.get(slug) ?? entry();
  ST.sd.set(slug, e);
  e.fresh = true;
  // An answer kept or still on its way is from before this press.
  for (const m of [RC.cache, RC.flight]) for (const k of m.keys()) if (k.includes('"screen","snapshot"')) m.delete(k);
  forgetMerged(["screen", "snapshot"]);
}
// The listing's name for the plan home ("local" when it is this machine), from the last `screen fleet` answer, or null
// (task P10.SS1.SH1.T92): the pages that pick one copy of a project pick the home's, so every machine shows the same.
export function planHomeFleetNow() {
  const home = liveUsable() ? homeNow() : null;
  if (home && home !== LIVE.home) return "local"; // the plan home is not heard from (task P30.SS1.SH1.T32)
  const f = ST.fleet?.val?.planHome?.fleet ?? (home ? (home === LIVE.here ? "local" : home) : null);
  return f ? (isLocalFleet(f) ? "local" : String(f)) : null;
}
// For the status bar's tooltip: what each refresh did last.
export function storeDebug() {
  const d = (e) => (e ? { age: e.endAt ? Date.now() - e.endAt : null, ms: e.dur, ok: e.ok, busy: Boolean(e.p) } : null);
  return { fleet: d(ST.fleet), others: d(ST.snaps), onScreen: d(ST.sd.get(slugOnScreen() ?? "")), paused: storePaused(), background: windowHidden() };
}
// The name the human speaks under in the mailbox.
export const HUMAN_NAME = "ty";
// `fleetctl say <to> <text> --from <human> [--task <task>] [--thread <id>] [--root <path>]` as [positional, options].
// To another machine a proof or test window speaks as itself (task P30.SS1.SH1.T21); on this one fleetctl sees to it.
export function sayArgs(slug, to, text, task, from, thread) {
  const sd = cachedSpacedock(slug);
  const proof = (!from || from === HUMAN_NAME) && temporaryFolder(appHome()) && !isLocalFleet(sd?.fleet ?? parseSpacedockSlug(slug).fleet);
  return [
    ["say", String(to || "all"), String(text)],
    { from: proof ? "proof" : from || HUMAN_NAME, task: task ? String(task) : undefined, thread: thread ? String(thread) : undefined, root: sd?.path || undefined },
  ];
}
// The whole fleetctl argument list of that `say`, with the fleet in front: what the owner-input backup keeps so the
// line can be sent again after a restart, before the window knows its spacedocks (task P10.SS1.SH1.T234).
export function sayArgv(slug, to, text, task, from, thread) {
  const [positional, options] = sayArgs(slug, to, text, task, from, thread);
  const fleet = cachedSpacedock(slug)?.fleet ?? parseSpacedockSlug(slug).fleet;
  return [...(isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)]), ...buildEngineArgs(positional, options)];
}
// Send one message from the human, in the spacedock `slug` (a task's id is kept on the message as its task;
// an answer names the message it answers as its thread).
// The owner is waiting on it (task P4.SS1.SH1.T2): it starts at once beside whatever runs, as Record decision does,
// never queued behind the screens' reads. On the PC two `screen fleet` reads of 20 to 50 s held both slots, and the
// Fleet Admiral's line waited behind them before it was even written.
// `input` (task P10.SS1.SH1.T234): the owner input it carries; fleetctl writes one line per input however often sent.
export async function say(slug, to, text, task, timeout, from, thread, input) {
  const [positional, options] = sayArgs(slug, to, text, task, from, thread);
  if (input) options.input = String(input);
  const fleet = cachedSpacedock(slug)?.fleet ?? parseSpacedockSlug(slug).fleet;
  const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];
  forgetReads(); RC.changed++; storeChanged();
  const r = await runFleetctlNow([...prefix, ...positional], options, timeout ?? URGENT_TIMEOUT, undefined, true);
  forgetReads(); storeChanged(); ledgerWritten();
  return r;
}
// The First Mate conversation kept in the ledger (task P10.SS1.SH1.T132). A line the owner typed into a First Mate's
// terminal from the chat, and the answer read back from there, were kept only in this window's memory (LOCAL_CHAT):
// a restart of the window erased them and no other machine ever saw them. Each is now also written to the project's
// ledger (`fleetctl say ... --delivered terminal`: the watcher does not type it into the terminal a second time), so
// every machine's chat reads it. A line typed by hand is one line of at most 500 characters (src/report.ts MAX_LINE): a
// longer one of the owner's is written as several of one thread, cut between words. An agent's answer is one message with
// its own lines (`say --answer`, task P30.SS2.SH4.T10).
export const CHAT_LINE_MAX = 480;
export function chatChunks(text, max = CHAT_LINE_MAX) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  const out = [];
  let rest = flat;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
// Writes one First Mate conversation line in the spacedock `slug`: { ok, ids (short ids, as `say` prints them),
// thread, already, err }. `o.thread`: the thread it goes in (an answer goes in the thread of the line it answers).
// `o.once` (task P10.SS1.SH1.T164): the First Mate's Stop hook writes its answer itself, so the window's copy read
// from the terminal is written only when the thread holds no answer from `from` yet (`say --once`); `already` then
// says so, and `ids` are the answer's lines already there, so the window's copy goes once the ledger read has them.
/** A text as one argument of a command (src/chat-text.ts oneArgument): a line break is written `\n`, a backslash twice. */
export const oneArgument = (text) => String(text ?? "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
// What says that an answer cannot go whole: a fleetctl of before `--answer` on another machine, or a command line with no room.
const NOT_WHOLE = /unknown option|too long|longer than|ENAMETOOLONG|E2BIG/i;
export async function recordChatLine(slug, from, to, text, o = {}) {
  const whole = from !== HUMAN_NAME && !o.cut;
  const parts = !whole ? chatChunks(text) : String(text ?? "").trim() ? [oneArgument(text)] : [];
  if (!slug || !parts.length) return { ok: false, ids: [], thread: null, already: false, err: "nothing to record" };
  const sd = cachedSpacedock(slug);
  const fleet = sd?.fleet ?? parseSpacedockSlug(slug).fleet;
  const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];
  const ids = [];
  let thread = o.thread || undefined;
  for (const [i, part] of parts.entries()) {
    const once = Boolean(o.once && thread && i === 0) || undefined;
    const r = await runFleetctlNow([...prefix, "say", String(to), part], { from, thread, delivered: "terminal", answer: whole || undefined, once, input: (i === 0 && o.input) || undefined, root: sd?.path || undefined }, URGENT_TIMEOUT, undefined, true);
    if (!r?.ok && whole && NOT_WHOLE.test(`${r?.err ?? ""} ${r?.out ?? ""}`)) return recordChatLine(slug, from, to, text, { ...o, cut: true });
    if (!r?.ok) return { ok: false, ids, thread: thread ?? null, already: false, err: r?.err || "fleetctl say failed" };
    const had = /already said ([0-9a-f,]+) in thread ([0-9a-f]+)/.exec(String(r.out ?? ""));
    if (had) { forgetReads(); storeChanged(); ledgerWritten(); return { ok: true, ids: had[1].split(",").filter(Boolean), thread: had[2], already: true, err: null }; }
    const m = /said ([0-9a-f]+) in thread ([0-9a-f]+)/.exec(String(r.out ?? ""));
    if (m) { ids.push(m[1]); thread ??= m[2]; }
  }
  forgetReads(); storeChanged(); ledgerWritten();
  return { ok: true, ids, thread: thread ?? null, already: false, err: null };
}
// Where the First Mate's Stop hook writes its answer to a chat line (task P10.SS1.SH1.T164): the screen line the
// chat puts in front of the owner's words ends with "· chat kept in <folder>", the spacedock folder whose ledger
// holds the conversation, when that folder is on the First Mate's own machine. `fmMachine`: the First Mate's machine
// as this window names it (null: this machine). Another machine's folder is left out (the window's copy read from
// the terminal is written then, as before).
export function chatKeptTag(slug, fmMachine) {
  if (!slug) return "";
  const sd = cachedSpacedock(slug);
  const path = sd?.path;
  if (!path) return "";
  const fleet = sd?.fleet ?? parseSpacedockSlug(slug).fleet;
  const same = isLocalFleet(fleet) ? !fmMachine : String(fleet) === String(fmMachine ?? "");
  return same ? ` · chat kept in ${String(path)}` : "";
}
export function withChatKept(context, tag) {
  if (!tag) return context;
  const c = String(context ?? "");
  return c.endsWith("]") ? `${c.slice(0, -1)}${tag}]` : `${c}${tag}`;
}
// The window's own lines that the ledger does not hold yet: a recorded line goes once the ledger read has its ids.
export function unrecordedLocal(local, events) {
  let have = null; // read once a line has ids at all
  const held = (id) => (have ??= arr(events).flatMap((e) => e?.pieces ?? [String(e?.id ?? "")])).some((x) => x.startsWith(id));
  return arr(local).filter((l) => (Array.isArray(l.ids) && l.ids.length ? !l.ids.every(held) : !answerHeld(l, events)));
}
// Task P30.SS2.SH4.T7: an answer read from the screen stood twice for some seconds, beside the one the agent's hook had already
// written, until this window's own write came back with the ids. The same words of the same agent at about the same time are
// that answer (the screen shows them wrapped and without their markdown, so letters and digits alone are compared). So is what
// stands in the thread of the line it answers (`thread`, chat.js keepFirstMateLine): the screen wraps a table's cells, and
// their letters come in another order (task P30.SS2.SH4.T10).
const SAME_ANSWER_MS = 2 * 60 * 1000;
const lettersOf = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") || String(s ?? "").trim();
function answerHeld(l, events) {
  if (!l?.fm || !l.from || l.from === HUMAN_NAME) return false;
  const at = Date.parse(l.ts ?? ""), words = lettersOf(l.text);
  return arr(events).some((e) => e?.type === "message" && e.from === l.from && Math.abs(Date.parse(e.ts) - at) < SAME_ANSWER_MS
    && ((l.thread && String(e.thread ?? "").startsWith(l.thread)) || lettersOf(e.text) === words));
}
// A line the owner sent in the team chat is drawn at once, in the frame of the press, and kept on the screen until
// the ledger read shows it (task P4.SS1.SH1.T2: it showed only once `fleetctl say` had queued for a slot and a new
// snapshot of the spacedock had been read, many seconds later, or for another machine's spacedock its next snapshot).
// `before`: how many lines with the same words to the same reader the ledger read held at the press, so a line
// sent twice is kept until the second copy is read.
export const sameSent = (e, s) => e?.type === "message" && e.from === HUMAN_NAME && String(e.to || "all") === String(s.to || "all")
  && String(e.text ?? "").trim() === String(s.text ?? "").trim();
export function sentLine(events, to, text, task = null, now = Date.now()) {
  const line = { type: "message", from: HUMAN_NAME, to: String(to || "all"), text: String(text), task: task ?? null, ts: new Date(now).toISOString(), sentAt: now, pending: true };
  return { ...line, before: arr(events).filter((e) => sameSent(e, line)).length };
}
// The ledger's lines with the sent lines it does not show yet, each in order of time; `left`: those still kept
// (a line whose send failed stays, marked, until it is sent again).
export function withSent(events, sent) {
  const ev = arr(events);
  const left = arr(sent).filter((s) => s.failed || ev.filter((e) => sameSent(e, s)).length <= (s.before ?? 0));
  if (!left.length) return { events: ev, left };
  const out = [...ev];
  for (const s of left) {
    let i = out.length;
    while (i > 0 && String(out[i - 1].ts) > String(s.ts)) i--;
    out.splice(i, 0, s);
  }
  return { events: out, left };
}

// ------------------------------------------------------------ data
const parse = (text, fallback) => {
  if (!text) return fallback;
  try { return JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return fallback; }
};
// readTextFile reads at most 1 MiB: a bigger file (or one near that size) is read again with fs.
// The engine keeps the files it writes below that (compact tasks.json, trimmed events.jsonl); this is the safety net.
export async function readBig(path) {
  if (keptFolder(path)) return readKept(path).catch(() => null);
  const t = await readTextFile(path).catch(() => undefined);
  if (t === null) return null;
  // Complete when short, or when it ends like a whole file (jsonl ends with "\n", JSON with } or ]).
  if (t !== undefined && (t.length < 340000 || /[\n}\]]\s*$/.test(t.slice(-4)))) return t;
  return fs.readFile(path, "utf8").catch(() => t ?? null);
}
export async function readJson(path, fallback) { return parse(await readBig(path), fallback); }
export const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
function jsonl(text) {
  const out = [];
  if (!text) return out;
  for (const line of text.replace(/^\uFEFF/, "").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}
// Every machine in the fleet: this one first (`fleetctl sector here --json`, marked local and "here"), then each
// machine the terminal core knows (`fleetctl sector ls --json`: { machines: [...] }), with the core's state. The
// core's list never holds this machine. Core machines are probed through the core (herdr: true), not over ssh.
// When fleetctl cannot list them, the core is asked directly (hc machine ls); nothing has to be added by hand.
const HERE = (globalThis.__fvHere ??= { m: null });
export function resetHere() { HERE.m = null; }
export const osName = (os = hostOs()) => (os === "windows" ? "Windows" : os === "macos" ? "macOS" : "Linux");
export function hereRow(json, os = hostOs()) {
  const name = typeof json?.name === "string" && json.name.trim() ? json.name.trim() : "this-machine";
  const host = typeof json?.host === "string" ? json.host : "";
  return { name, host, user: "", port: 0, sudo: false, os: typeof json?.os === "string" && json.os ? json.os : osName(os),
    desc: `This machine: you are on it${host ? ` (${host})` : ""}`, local: true, here: true, herdr: true, state: "here" };
}
export function coreRow(m) {
  const target = String(m?.target ?? "");
  const at = target.lastIndexOf("@");
  const state = String(m?.state ?? "unknown");
  return { ...m, name: String(m?.name ?? ""), user: m?.user ?? (at > 0 ? target.slice(0, at) : ""), host: m?.host ?? (at >= 0 ? target.slice(at + 1) : target),
    herdr: true, state, desc: m?.desc ?? `Terminal core machine · ${state}` };
}
// user@host:port for an SSH machine; the host alone for this machine and for one the terminal core reaches.
export const machineAddress = (m) => (m?.here || m?.herdr ? [m.user ? `${m.user}@` : "", m.host || m.name].join("") : `${m.user}@${m.host}:${m.port ?? 22}`);
const liveRows = () => liveMachinesNow().map((m) => ({ ...m, hostedBox: /^fc-/.test(m.name) }));
/** The live machines as a list a page may keep: machinesNow() gives it as they are at each draw (task P30.SS1.SH1.T63). */
export const liveMachineRows = () => keptRows(liveRows);
export async function loadMachines() {
  if (demo()) return demoMachines(); // 80 with shared "mp.demoMany"
  if (!LIVE.fleet && FH.dir) await readFleetRoster().catch(() => false); // else beacon.js reads it: no program starts here
  // Task P26.SS4.SH1.T3: with a store joined the rows come from the machines' state values: no program, no other machine.
  // Task P10.SS1.SH1.T231: only values the window could use (read whole once, or a whole saved copy); a load that stopped
  // part way listed no row for this machine, so it fell to "Offline". Until then the rows come from this machine's own reads.
  if (liveJoined() && liveUsable()) return keptRows(liveRows);
  const f = await fleetData(); // `sector here` and `sector ls` come with the fleet-wide refresh (plan task 157)
  if (!HERE.m && typeof f?.here?.name === "string" && f.here.name.trim()) HERE.m = hereRow(f.here);
  const here = HERE.m ?? hereRow(null);
  let list = f?.sectors ? arr(Array.isArray(f.sectors) ? f.sectors : f.sectors.machines) : null;
  if (list === null) {
    try { list = arr(JSON.parse((await hc(["machine", "ls", "--json"])).stdout || "{}").machines); } catch { list = []; }
  }
  const others = list.filter((m) => m?.name && m.name !== here.name).map(coreRow);
  // Task P10.SS1.SH1.T93: every machine lists the machines alike: this one under the name the others give it (its
  // `sector here` name, such as "windows", stays its key), and all in the one order (the real machines by name, then
  // the hosted containers by name), not this machine first.
  const mine = hereFleetName(f);
  const rows = [{ ...here, label: mine ?? here.name }, ...others, ...relayedMachines(f?.fleets, [here, ...others])]
    .map((m) => ({ ...m, label: m.label ?? m.name, hostedBox: m.here ? false : Boolean(m.via || m.temporary || hostedFleet(m.name, f)) }));
  return keptRows(() => [...inFleet(completeRows, rows)]);
}
// Task P30.SS1.SH1.T37: each page keeps the list of its last read, up to a minute old, and one machine gone was 10/10 online
// on the Dashboard beside 9/10 in the status bar. How a list was made is kept with it, so a draw has it as it is now.
const MADE = new WeakMap();
function keptRows(make) {
  // A machine whose agents are counted nowhere because it is away says so here too, at the same moment (P30.SS1.SH1.T63).
  const lost = new Map([...awayOf(turnIndex())].map(([n, since]) => [machKey(n), since]));
  const list = make().map((m) => (m.here || m.unheard || !lost.has(machKey(m.name)) ? m : { ...m, online: false, unheard: true, state: heardText(lost.get(machKey(m.name))) }))
    .sort((a, b) => Number(a.hostedBox) - Number(b.hostedBox) || String(a.label).localeCompare(String(b.label)));
  MADE.set(list, make);
  return list;
}
/** A list loadMachines gave, as the machines are now; any other list as it is. No read. */
export function machinesNow(list) {
  const make = MADE.get(list);
  // A panel reads its list every few seconds: with the values here the rows are theirs, so no two places differ in how many (P30.SS1.SH1.T63).
  if ((make || !list?.length) && !demo() && liveJoined() && liveUsable()) return keptRows(liveRows);
  return make ? keptRows(make) : list ?? [];
}
/**
 * The one count of machines online, for the status bar and the Dashboard: { list, online, offline }, the rows as they are
 * now. One not known yet is not said to be offline.
 */
export function machineCount(kept, stats) {
  const list = machinesNow(kept);
  const isOff = (m) => Boolean(!m.here && silentText(m.name)) || machineOnline(m, stats) === false;
  const online = list.filter((m) => !isOff(m));
  // Reached, and not well: counted online (T131), and said beside the count, as its own row says it (P30.SS1.SH1.T63).
  return { list, online, offline: list.filter(isOff), degraded: list.filter((m) => isDegraded(machineDegraded(m) ?? m.degraded, vmHealth(m.unheard ? undefined : (stats ?? {})[m.name], m)[0])) };
}
// Bug B47: the fleet's members this core reaches only through another machine (`fleet ls` marks them `via`: the
// fc-* containers behind the Mac). `sector ls` names this core's own machines, so the Mac listed 9 machines and
// the PC 3. Each is a row too, online when its relay reaches it.
export function relayedMachines(listing, have = []) {
  const names = new Set(arr(have).map((m) => m?.name));
  const row = (name, via, ok, why, degraded) => coreRow({ name, via, state: ok ? "connected" : "unreachable", desc: `Reached through ${via}${degraded ? ` · Degraded: ${degraded}` : ok ? "" : ` · ${why}`}`, ...(degraded ? { degraded } : {}) });
  const out = [];
  for (const f of arr(listing?.fleets)) if (f?.via && f.name && !names.has(f.name)) { names.add(f.name); out.push(row(f.name, f.via, f.reachable !== false, "", f.degraded)); }
  // A member whose machine answers but whose fleetctl does not (T131) is degraded and reached, not offline.
  for (const u of arr(listing?.unreachable)) if (u?.via && u.name && !names.has(u.name)) { names.add(u.name); out.push(row(u.name, u.via, Boolean(u.degraded), u.reason ?? "not reachable", u.degraded)); }
  return out;
}
// Herdr's own machines that Fleet-View has no entry for, shaped like machine rows.
// `herdr: true` marks them: probed through Herdr's connection (status.js) instead of the ssh alias.
export async function herdrMachines(own = []) {
  const have = new Set(own.map((m) => m.name));
  let list = [];
  try { list = arr(JSON.parse((await hc(["machine", "ls"])).stdout || "{}").machines); } catch {}
  if (!list.length) { try { list = herdrMachineStates().filter((m) => m.name).map((m) => ({ name: m.name, state: m.layout })); } catch {} }
  const out = list.filter((m) => m?.name && !have.has(m.name)).map((m) => {
    const [user, host] = String(m.target ?? "").includes("@") ? String(m.target).split("@") : ["", m.target || m.host || m.name];
    return { name: m.name, host, user, port: 22, sudo: false, os: "", desc: `Herdr machine · ${m.state ?? "unknown"}`, herdr: true, state: m.state ?? null };
  });
  // This computer too (its Herdr name), with the stats the status bar already measures (local: true).
  let me = "this-computer";
  try { me = JSON.parse((await hc(["server", "status"])).stdout || "{}").core?.name || me; } catch {}
  if (!have.has(me) && !out.some((m) => m.name === me)) {
    out.push({ name: me, host: "localhost", user: String(home()).replace(/\\/g, "/").split("/").pop() || "", port: 22, sudo: false, os: "Windows", desc: "This computer", herdr: true, local: true, state: "connected" });
  }
  return out;
}
// Secrets come from `fleetctl secret list --json` (never a value): { name, kind, owned_by, shared_with, created_at }.
// They come with the fleet-wide refresh (plan task 157), except with a live store joined: no fleet-wide refresh runs then and
// the store never holds a secret's name, so this machine's list is read by itself (task P30.SS2.SH4.T6: the page said
// "0 secrets" on every joined machine, for ever).
ST.secrets ??= entry();
const ownSecretList = () => liveJoined() && liveUsable();
export const forgetSecrets = () => { ST.secrets = entry(); };
/**
 * The secrets as last read, the one source of the page and its header: { list, state }. `state` is "read", "reading" (no
 * answer yet) or "failed" (asked, and no list came); an empty list means "none" only when it is "read".
 */
export function secretsNow() {
  if (demo()) return { list: DEMO_SECRETS, state: "read" };
  const e = ownSecretList() ? ST.secrets : ST.fleet;
  const rows = e === ST.fleet ? e.val?.secrets : e.val;
  if (!Array.isArray(rows)) return { list: [], state: e.tried && !e.p && !e.refused && !e.val?.live ? "failed" : "reading" };
  // `shared_spacedocks` names the spacedocks a secret is shared with (the agents alone cannot: the roster is fleet-wide).
  return { list: rows.map((s) => ({ ...s, projects: arr(s.projects).length ? arr(s.projects) : arr(s.shared_spacedocks).map((n) => spacedockSlug("local", n)), agents: arr(s.agents ?? s.shared_with) })), state: "read" };
}
export async function loadSecrets() {
  if (ownSecretList()) {
    await fromEntry(ST.secrets, FLEET_EVERY, async () => {
      const r = await fleetctl(["secret", "list"], { json: true });
      return r.ok && Array.isArray(r.json) ? r.json : null;
    });
  } else if (!demo()) await fleetData();
  const now = secretsNow();
  setSharedIf("mp.secretsRead", `${now.state} ${now.list.length}`); // the header draws again as the page does
  return now.list;
}
// Machine locks: <fleet home>/locks.json. loadLocks() also caches them for lockOf() (sync, for rendering).
export async function loadLocks() {
  if (!demo()) await primeFleetHome();
  const list = demo() ? (shared("mp.demoMany") ? [...DEMO_LOCKS, ...DEMO_MANY_LOCKS] : DEMO_LOCKS) : arr(await readJson(`${fleetHome()}/locks.json`, []));
  setSharedIf("mp.locks", list);
  return list;
}
// setShared only when the value really changed (every setShared re-renders every mod and rewrites
// shared.json). `skip`: keys ignored in the comparison (timestamps like "at"/"checked"), at any depth.
export function setSharedIf(key, value, skip = []) {
  const norm = (v) => JSON.stringify(v ?? null, skip.length ? (k, x) => (skip.includes(k) ? undefined : x) : undefined);
  if (norm(shared(key)) === norm(value)) return false;
  setShared(key, value);
  return true;
}
export function lockOf(vm) {
  const l = arr(shared("mp.locks")).find((x) => x.vm === vm);
  return l && new Date(l.expires).getTime() > Date.now() ? l : null;
}
export const lockTip = (l) => `Locked by ${l.owner}${l.project ? ` (${l.project})` : ""} until ${fmtTime(l.expires)}: ${l.reason}`;
export async function loadSecretUses() {
  if (demo()) return DEMO_USES;
  await primeFleetHome();
  return jsonl(await readBig(`${fleetHome()}/secret-uses.jsonl`)).slice(-500);
}
// `path` is given only for a spacedock whose name its fleet holds twice (bug B45): "<fleet>:<name>@<path>".
export function spacedockSlug(fleet, name, path) {
  return `${isLocalFleet(fleet) ? "local" : String(fleet)}:${String(name)}${path ? `@${String(path)}` : ""}`;
}
// The folder a spacedock is shown by when its fleet holds two of its name: `~/<rest>` as the machine writes it.
const shortPath = (s) => String(s?.portable || s?.path || "");
// A spacedock's name on screen: with its folder when its fleet holds another spacedock of the same name (B45).
export const spacedockLabel = (p) => (p?.label ? String(p.label) : String(p?.name ?? ""));
export function parseSpacedockSlug(slug) {
  const s = String(slug ?? "");
  const i = s.indexOf(":");
  if (i <= 0) return { fleet: "local", name: s };
  return { fleet: s.slice(0, i), name: s.slice(i + 1) };
}

const SPACEDOCK_CACHE = (globalThis.__fvSpacedocks ??= new Map());
// The local ledgers are read again, after a read that runs: one forgotten while it ran put its older answer over a newer one (P30.SS2.SH1.T11).
export function clearSpacedockCache() { SPACEDOCK_CACHE.clear(); ledgerWritten(); }
export function cacheSpacedocks(list) {
  SPACEDOCK_CACHE.clear();
  for (const s of list ?? []) {
    if (s?.slug) SPACEDOCK_CACHE.set(s.slug, s);
  }
}
// The view to show instead of `v` when its spacedock was found under another key than the one it names
// (its plain name instead of "local:<name>"); null when the view already names the loaded spacedock.
export function canonicalProjectView(v, p) {
  if (!v || v.kind !== "project" || !p || !p.slug || p.slug === v.slug) return null;
  return { ...v, slug: p.slug };
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const sameView = (a, b) => sameJson(a ?? null, b ?? null);
export function cachedSpacedock(slug) {
  if (!slug) return null;
  if (SPACEDOCK_CACHE.has(slug)) return SPACEDOCK_CACHE.get(slug);
  const all = [...SPACEDOCK_CACHE.values()];
  return all.find((s) => s.local && s.name === slug) ?? all.find((s) => s.name === slug) ?? null;
}

// Every Herdr space with live agents that no Fleet-View project owns, shaped like a project
// (slug "herdr-…", herdr: true), one agent per tab. So an agent started in any layout shows here too.
const HERDR_APPS = { "claude-code": "claude", claude: "claude", codex: "codex", gemini: "gemini", antigravity: "antigravity", agy: "antigravity" };
export const isHerdrSlug = (slug) => String(slug ?? "").startsWith("herdr-");
// Task P30.SS1.SH1.T91: the First Mate's own space (`fleetctl hq` puts it in the Herdr space fleet-hq, src/hq.ts). The owner,
// 25 Dec 17:52, with that space open: "Why [...] is chat empty AGAIN??". Its chat was the list of a plain Herdr space,
// the lines typed since the window started, while the First Mate writes to FleetCommand's ledger. Accepts a project or a
// slug; a space that holds this machine's First Mate terminal counts too, whatever it is called.
export const FIRST_MATE_SPACE = "fleet-hq";
export const FIRST_MATE_SPACE_SLUG = `herdr-${FIRST_MATE_SPACE}`;
export function isFirstMateSpace(p) {
  const o = p && typeof p === "object" ? p : null;
  const slug = String((o ? o.slug : p) ?? "");
  if (slug === FIRST_MATE_SPACE_SLUG) return true;
  if (!o?.herdr || o.fm) return false;
  if (o.space === FIRST_MATE_SPACE) return true;
  let fm = null;
  try { fm = firstMateTerminal({ empty: true }); } catch {}
  return Boolean(fm?.address) && arr(o.agents).some((a) => a?.address === fm.address);
}
// The kinds of project every list mixes. "real" (and loose agents) are the engine's own; the others
// are read from elsewhere and the engine refuses them. Accepts a project or a slug.
export function projectKind(p) {
  const s = String((typeof p === "string" ? p : p?.slug) ?? "");
  const o = typeof p === "string" ? null : p;
  if (o?.fm || s.startsWith("herdr-fm-")) return o ? (o.fmMachine ? "fm-remote" : "fm-local") : s.startsWith("herdr-fm-local-") ? "fm-local" : "fm-remote";
  if (o?.herdr || s.startsWith("herdr-")) return "herdr";
  return "real";
}
export const isEngineProject = (p) => projectKind(p) === "real";
/**
 * Whose plan the Plan row and tab of `p` (a project or a slug) show, as a slug: its own; FleetCommand's for the First Mate's space,
 * which has none of its own; null for any other space (task P30.SS2.SH4.T12: fleetctl was asked there with no folder, and the page
 * said "not inside a git repository: ."). This machine's copy of FleetCommand goes first.
 */
export function planSlugOf(p) {
  const slug = String((typeof p === "string" ? p : p?.slug) ?? "");
  if (isEngineProject(p)) return slug || null;
  if (!isFirstMateSpace(p)) return null;
  let all = [];
  try { all = liveUsable() ? liveProjectsNow() : [...SPACEDOCK_CACHE.values()]; } catch {}
  const mine = all.filter((x) => !x.loose && String(x.name).toLowerCase() === "fleetcommand");
  return (mine.find((x) => isLocalFleet(x.fleet)) ?? mine[0])?.slug ?? null;
}
// One sentence saying why an engine action does not apply to this kind, and where to go instead.
export function engineRefusal(p, what = "This project") {
  const k = projectKind(p);
  if (k === "fm-local" || k === "fm-remote") return `${what} is run by firstmate${k === "fm-remote" ? " on another machine" : ""}, not by Fleet-View's engine: firstmate starts its workers and plans their tasks. Answer what it asks under Decisions, or tell firstmate in its own space.`;
  if (k === "herdr") return `${what} is a plain Herdr space, not a Fleet-View project: it has no tasks, team chat or settings here. Use its terminals, or make a Fleet-View project for it.`;
  return "";
}
export function herdrProjects(real = [], fm = []) {
  if (demo()) return [];
  let live = [], sps = [];
  try { live = agents() ?? []; sps = spaces() ?? []; } catch { return []; }
  let watcherAddrs = new Set();
  try { watcherAddrs = new Set((terminals() ?? []).filter(isWatcher).map((t) => String(t.address))); } catch {}
  const owned = new Set(real.map((p) => p.name));
  const taken = new Set(fm.flatMap((p) => (p.agents ?? []).map((x) => `${x.machine ?? p.fmMachine ?? ""}|${x.address}`)));
  const out = [];
  for (const a of live) {
    if (isWatcher(a) || watcherAddrs.has(String(a.address))) continue;
    const sp = sps.find((s) => s.id === a.space);
    if (sp?.named && owned.has(a.space_name)) continue; // a real project's space
    if (taken.has(`${sp?.machine ?? ""}|${a.address}`)) continue; // a firstmate worker: listed under its registered project
    const slug = `herdr-${String(a.space).replace(/[^A-Za-z0-9]+/g, "-")}`;
    let p = out.find((x) => x.slug === slug);
    if (!p) {
      p = { name: a.space_name || "Herdr", slug, herdr: true, space: a.space, desc: `Herdr space${sp?.machine ? ` on ${sp.machine}` : ""}`, status: "active", color: "#5f7f76",
        dir: sp?.folder ?? "", machines: sp?.machine ? [sp.machine] : [], tasks: [], agents: [], memory: null };
      out.push(p);
    }
    const name = a.tab_name || String(a.tab_index ?? a.address);
    if (p.agents.some((x) => x.name === name)) continue; // one row per tab (liveAgent matches on the tab)
    const app = HERDR_APPS[a.app] ?? HERDR_APPS[a.program?.key] ?? a.program?.key ?? a.app ?? "agent";
    p.agents.push({ name, app, role: [a.program?.name, a.title].filter(Boolean).join(" · "), machines: [], sudo: [], herdr: true, address: a.address, autorestart: false });
  }
  return out;
}
// Projects registered with firstmate, from each home listed in <fleet home>/firstmate-homes.json
// ([{ "machine": null | "<Herdr machine name>", "home": "<firstmate folder>" }]; null = this computer).
// Shown read-only like Herdr spaces (slug "herdr-fm-…", herdr: true, fm: true); the workers firstmate
// runs for a project are its agents. Its epics and tasks come from <home>/data/project-tasks/<name>.json
// ({ "tasks": [...] }, Fleet-View's task shape), which firstmate keeps. Answers from memory; reloads in
// the background every minute.
const FM = (globalThis.__fvFm ??= { at: 0, busy: false, byHome: {} });
const FM_EVERY = 60000;
const fmKey = (s) => String(s ?? "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
// A project's recorded plan: either Fleet-View's flat shape ({ tasks: [...] }) or the five-level tree
// ({ items: [...] }: epic > feature > sprint > task > item, each with id, level, parent). Returns the native
// task list the Tasks / Epics pages use plus the tree the branching view draws.
const LEVELS = ["epic", "feature", "sprint", "task", "item"];
export function fmPlan(text) {
  let j = null;
  try { j = JSON.parse(String(text ?? "").replace(/^\uFEFF/, "")); } catch {}
  if (!j) return { tasks: [], tree: [] };
  if (Array.isArray(j.items)) {
    const items = rollUpStatuses(j.items.filter((x) => x && x.id != null && x.title && LEVELS.includes(x.level)).map((x) => ({ ...x, id: String(x.id), parent: x.parent == null ? null : String(x.parent), status: x.status ?? "backlog" })));
    const by = new Map(items.map((x) => [x.id, x]));
    const top = (x) => { let n = x, i = 0; while (n?.parent && by.get(n.parent) && i++ < 8) n = by.get(n.parent); return n; };
    const native = items.filter((x) => x.level === "epic" || x.level === "task").map((x) => (x.level === "epic"
      ? { id: x.id, title: x.title, kind: "epic", plan: "approved", status: x.status, desc: x.desc ?? "" }
      : { id: x.id, title: x.title, epic: top(x)?.id, after: arr(x.after).map(String), priority: x.priority, status: x.status, desc: x.desc ?? "", agent: x.agent ?? x.assignee ?? "" }));
    // labels: the plan's own names for the five levels, e.g. { epic: "Planet", sprint: "Ship", item: "Target" }.
    return { tasks: fmNorm(native), tree: items, title: j.title ?? "", project: j.project ?? "", labels: j.labels ?? null };
  }
  const flat = arr(j.tasks).filter((x) => x && x.id != null && x.title);
  const tree = flat.map((x) => ({ id: String(x.id), level: x.kind === "epic" ? "epic" : "task", parent: x.kind === "epic" || x.epic == null ? null : String(x.epic), title: x.title, status: x.status ?? "backlog", desc: x.desc ?? "", after: arr(x.after).map(String), priority: x.priority }));
  return { tasks: fmNorm(flat), tree, title: j.title ?? "", project: j.project ?? "" };
}
const fmTasks = (text) => fmPlan(text).tasks;
const fmNorm = (list) => {
  return list.filter((x) => x && x.id != null && x.title).map((x) => ({ agent: "", machine: "", created: null, ...x, status: x.status ?? "backlog",
    notes: arr(x.notes), history: arr(x.history), after: arr(x.after), priority: x.priority ?? "normal", progress: x.progress ?? (x.status === "done" ? 100 : 0) }));
};
// firstmate's work queue (data/backlog.md) as tasks: In flight = doing (review once it has a pull request),
// Queued = todo (blocked while it waits on a decision), Done = done. The worker of a task carries its id.
export function fmBacklog(text) {
  const out = [];
  let status = null, cur = null;
  const day = (d) => (/^\d{4}-\d{2}-\d{2}/.test(d ?? "") ? `${d.slice(0, 10)}T12:00:00Z` : null);
  for (const raw of String(text ?? "").split("\n")) {
    const hd = /^## (.+)$/.exec(raw);
    if (hd) { status = /flight/i.test(hd[1]) ? "doing" : /queue/i.test(hd[1]) ? "todo" : /done/i.test(hd[1]) ? "done" : null; cur = null; continue; }
    const m = /^- \[[ xX]\] (\S+) - (.*)$/.exec(raw);
    if (m && status) {
      const tag = {};
      const title = m[2].replace(/\s*\((repo|kind|pr|hold-kind|hold|priority|report|blocked-by): ?([^)]*)\)|\s*\((since|done|reported|merged) ([^)]*)\)/g,
        (_, k1, v1, k2, v2) => { tag[k1 ?? k2] = String(v1 ?? v2).trim(); return ""; })
        .replace(/\s*(https?:\/\/\S+\/(?:pull|merge_requests)\/\d+)\s*$/, (_, u) => { tag.pr ??= u; return ""; }).trim();
      const held = tag.hold != null;
      const when = day(tag.done ?? tag.merged ?? tag.reported);
      cur = { id: m[1], title, repo: tag.repo ?? "", agent: status === "doing" ? m[1] : "", status: held ? "blocked" : status === "doing" && tag.pr ? "review" : status,
        created: day(tag.since) ?? when, started: status === "todo" ? null : day(tag.since) ?? when, completed: status === "done" ? when : null,
        blocked_reason: held ? "waiting on your decision" : undefined, hold: tag.hold ?? null, desc: tag.kind ? `firstmate ${tag.kind}` : "",
        links: tag.pr ? [{ url: tag.pr, kind: "pr", title: "Pull request", by: m[1], ts: day(tag.since) ?? when }] : [] };
      out.push(cur);
      continue;
    }
    if (cur && /^\s+\S/.test(raw) && !/^\s+Captain hold (set|origin):/.test(raw)) cur.desc = `${cur.desc}${cur.desc ? "\n" : ""}${raw.trim()}`.slice(0, 1500);
  }
  return out;
}
function fmParse(h, text, metas, tasks = {}, backlog = "") {
  const queue = fmNorm(fmBacklog(backlog));
  const out = [], where = h.machine ?? "this computer", short = String(h.machine ?? "").split("-")[0];
  for (const line of String(text ?? "").split("\n")) {
    const m = /^- (.+?)(?: \[([^\]]*)\])? - (.*)$/.exec(line.trim());
    if (!m) continue;
    const name = m[1].trim(), desc = m[3].replace(/\s*\(added [^)]*\)\s*$/, "").trim();
    const list = metas.filter((x) => x.project.split("/").pop() === name).map((x) => ({
      name: x.id, app: HERDR_APPS[x.harness] ?? x.harness ?? "agent", role: ["firstmate worker", x.kind].filter(Boolean).join(" · "),
      machines: [], sudo: [], herdr: true, address: String(x.window ?? "").split(":").pop(), autorestart: false, wt: x.worktree || null }));
    out.push({ name: h.machine ? `${name} (${short})` : name, slug: `herdr-fm-${fmKey(h.machine ?? "local")}-${fmKey(name)}`, herdr: true, fm: true,
      fmMachine: h.machine ?? null, space: null, desc: `${desc} · firstmate on ${where}`, status: "active", color: "#6f8fb0",
      dir: `${h.home}/projects/${name}`, machines: h.machine ? [h.machine] : [], tasks: [...queue.filter((x) => x.repo === name), ...fmTasks(tasks[name])], tree: fmPlan(tasks[name]).tree, labels: fmPlan(tasks[name]).labels ?? null, agents: list, memory: null });
  }
  return out;
}
const fmMeta = (id, text) => {
  const get = (k) => (new RegExp(`^${k}=(.*)$`, "m").exec(text)?.[1] ?? "").trim();
  return { id, project: slash(get("project")), window: get("window"), harness: get("harness"), kind: get("kind"), worktree: get("worktree") };
};
const localPath = (p) => String(p ?? "").replace(/^~(?=\/|$)/, slash(home()));
async function fmLoadLocal(h) {
  const d = localPath(h.home);
  const text = (await fs.readFile(`${d}/data/projects.md`, "utf8")).replace(/\r\n/g, "\n");
  const metas = [];
  for (const f of (await fs.readdir(`${d}/state`).catch(() => [])).filter((x) => x.endsWith(".meta")).sort()) {
    const raw = await fs.readFile(`${d}/state/${f}`, "utf8").catch(() => null);
    if (raw != null) metas.push(fmMeta(f.slice(0, -5), raw.replace(/\r\n/g, "\n")));
  }
  const tasks = {};
  const tFiles = (await fs.readdir(`${d}/data/project-tasks`).catch(() => [])).sort();
  for (const f of tFiles.filter((x) => x.endsWith(".json"))) {
    const raw = await fs.readFile(`${d}/data/project-tasks/${f}`, "utf8").catch(() => null);
    if (raw != null) tasks[f.slice(0, -5)] = raw.replace(/\r\n/g, "\n");
  }
  for (const f of tFiles.filter((x) => x.endsWith(".from"))) {
    const a = (await fs.readFile(`${d}/data/project-tasks/${f}`, "utf8").catch(() => "")).trim();
    if (!a) continue;
    const raw = await fs.readFile(`${d}/data/${a}/plan-tree.json`, "utf8")
      .catch(() => fs.readFile(`${d}/data/${a}/tasks.json`, "utf8").catch(() => null));
    if (raw != null) tasks[f.slice(0, -5)] = raw.replace(/\r\n/g, "\n");
  }
  const backlog = (await fs.readFile(`${d}/data/backlog.md`, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
  const reqFull = (await fs.readFile(`${d}/data/hyperview-requests.jsonl`, "utf8").catch(() => "")).replace(/\r\n/g, "\n");
  const reqText = reqFull.split("\n").slice(-400).join("\n");
  const reqs = fmRequests(reqText);
  return fmParse(h, text, metas, tasks, backlog).map((p) => ({ ...p, fmReqs: reqs }));
}
async function fmLoad(h) {
  // A home in a kept folder on a Mac is read by the script below, run through herdr-core (P1.SS2.SH1.T10).
  if (!h.machine && !keptFolder(localPath(h.home)) && (await fs.readdir(localPath(h.home)).then(() => true, () => false))) {
    return fmLoadLocal(h);
  }
  const metas = [];
  // Local homes on disk are read directly above; remote machines (or stubbed test paths) use sh over Herdr.
  const sh = `d=${h.home}; cat "$d/data/projects.md" || exit 3; echo @@META; for f in "$d"/state/*.meta; do [ -f "$f" ] && { echo "@@ $(basename "$f" .meta)"; cat "$f"; }; done; echo; echo @@TASKS; for f in "$d"/data/project-tasks/*.json; do [ -f "$f" ] && { echo "@@ $(basename "$f" .json)"; cat "$f"; echo; }; done; for f in "$d"/data/project-tasks/*.from; do [ -f "$f" ] && { a=$(cat "$f"); echo "@@ $(basename "$f" .from)"; cat "$d/data/$a/plan-tree.json" 2>/dev/null || cat "$d/data/$a/tasks.json" 2>/dev/null; echo; }; done; echo @@BACKLOG; cat "$d/data/backlog.md" 2>/dev/null; echo; echo @@REQ; tail -n 400 "$d/data/hyperview-requests.jsonl" 2>/dev/null; true`;
  const r = await (h.machine
    ? cachedRemote(`${h.machine}	${h.home}	load`, 30000, async () => {
      const x = await exec("sh", ["-c", sh], { on: h.machine, timeout: 14000 });
      if (x.code !== 0) throw new Error(x.stderr || `exit code ${x.code}`);
      return x;
    })
    : runHere("sh", ["-c", sh], { timeout: 14000 }));
  if (r.code !== 0) throw new Error(r.stderr || `exit code ${r.code}`);
  const [text, rest = ""] = r.stdout.replace(/\r\n/g, "\n").split(/^@@META\n/m);
  const [metaPart, rest2 = ""] = rest.split(/^@@TASKS\n/m);
  const [taskPart, rest3 = ""] = rest2.split(/^@@BACKLOG\n/m);
  const [backlog = "", reqText = ""] = rest3.split(/^@@REQ\n/m);
  const tasks = {};
  for (const part of metaPart.split(/^@@ /m)) {
    const nl = part.indexOf("\n");
    if (nl > 0) metas.push(fmMeta(part.slice(0, nl).trim(), part.slice(nl + 1)));
  }
  for (const part of taskPart.split(/^@@ /m)) {
    const nl = part.indexOf("\n");
    if (nl > 0) tasks[part.slice(0, nl).trim()] = part.slice(nl + 1);
  }
  const reqs = fmRequests(reqText);
  return fmParse(h, text, metas, tasks, backlog).map((p) => ({ ...p, fmReqs: reqs }));
}
async function fmReload(onlyLocal = false) {
  if (FM.busy && Date.now() - FM.busy < 30000) return; // a load cut short by a mod reload must not block the next
  FM.busy = Date.now();
  try {
    const homes = arr(await readJson(`${fleetHome()}/firstmate-homes.json`, [])).filter((h) => h?.home).map((h) => ({ machine: h.machine || null, home: slash(h.home) }));
    // Workers this computer's firstmate runs on another machine (<fleet home>/fm-remote-workers.json:
    // [{ project, name, machine, address, app }]); shown under the project like its local workers.
    FM.remote = arr(await readJson(`${fleetHome()}/fm-remote-workers.json`, []));
    // Those terminals are not tabs of this window, so the window does not list them; their state is
    // read from the terminal manager ("<machine>/<address>" -> { status }).
    if (FM.remote.length || homes.length) {
      try {
        const ls = JSON.parse((await hc(["ls", "--json"])).stdout || "{}");
        FM.remoteLive = Object.fromEntries(arr(ls.terminals).filter((x) => x.state === "live").map((x) => [x.address, x]));
        FM.liveAt = Date.now();
      } catch { FM.remoteLive = FM.remoteLive ?? {}; }
    } else FM.remoteLive = {};
    const keys = new Set(homes.map((h) => `${h.machine ?? ""}|${h.home}`));
    for (const k of Object.keys(FM.byHome)) if (!keys.has(k)) delete FM.byHome[k];
    // A home that cannot be read right now (machine offline) keeps what it showed last.
    await Promise.all(homes.filter((h) => !(onlyLocal && h.machine)).map(async (h) => {
      try { FM.byHome[`${h.machine ?? ""}|${h.home}`] = await fmLoad(h); } catch {}
    }));
  } catch {}
  if (!onlyLocal) FM.at = Date.now();
  FM.busy = 0;
}
// The firstmate homes Fleet-View reads, and one action run in a home (direct fs locally, sh on other machines).
export async function fmHomes() {
  return arr(await readJson(`${fleetHome()}/firstmate-homes.json`, [])).filter((h) => h?.home).map((h) => ({ machine: h.machine || null, home: slash(h.home) }));
}
// A read run on another machine (`herdr-core exec --on`, one process and, on Windows, one console each)
// is kept for `cacheMs` and shared by callers asking at the same time (P8.SS1.SH1.T21). Only reads pass
// `cacheMs`; a failed read is not kept; fmRefresh (after a write) forgets them all.
const REMOTE_READS = new Map();
async function cachedRemote(key, cacheMs, run) {
  if (!(cacheMs > 0)) return run();
  const hit = REMOTE_READS.get(key);
  if (hit && Date.now() - hit.at < cacheMs) return hit.p;
  const entry = { at: Date.now(), p: null };
  entry.p = run();
  REMOTE_READS.set(key, entry);
  entry.p.catch(() => { if (REMOTE_READS.get(key) === entry) REMOTE_READS.delete(key); });
  return entry.p;
}
export async function fmExec(h, localFn, sh, timeout = 14000, cacheMs = 0) {
  const dir = localPath(h.home);
  if (!h.machine && typeof localFn === "function" && !keptFolder(dir) && (await fs.readdir(dir).then(() => true, () => false))) {
    try { return String((await localFn(dir)) ?? "").replace(/\r\n/g, "\n"); } catch (e) { if (typeof sh !== "string") throw e; }
  }
  const cmd = typeof sh === "string" ? sh : String(localFn ?? "");
  const go = async () => {
    const r = await runHere("sh", ["-c", `d=${h.home}; ${cmd}`], h.machine ? { on: h.machine, timeout } : { timeout });
    if (r.code !== 0) throw new Error(r.stderr || `exit code ${r.code}`);
    return r.stdout.replace(/\r\n/g, "\n");
  };
  return h.machine ? cachedRemote(`${h.machine}\t${h.home}\t${cmd}`, cacheMs, go) : go();
}
export function fmRefresh() { FM.at = 0; FM.busy = 0; FM.liveAt = 0; REMOTE_READS.clear(); }
// What is running is read from herdr-core every 3 s (hc ls --all --json, ~50 ms), not with the
// slow per-home reload (every 60 s). Each machine's last good read is kept ({ machine, at, ok, err });
// a machine that cannot be read is said to be so, its workers are not shown as if their state were current.
const machOfAddr = (addr) => (String(addr ?? "").includes("/") ? String(addr).split("/")[0] : null);
async function fmLiveSync() {
  if (demo() || Date.now() - (FM.liveAt ?? 0) < 3000) return;
  if (FM.liveBusy && Date.now() - FM.liveBusy < 15000) return;
  FM.liveBusy = Date.now();
  try {
    FM.remote = arr(await readJson(`${fleetHome()}/fm-remote-workers.json`, FM.remote ?? []));
    const homes = await fmHomes();
    const want = new Set([...homes.map((h) => h.machine), ...arr(FM.remote).map((r) => r.machine)].filter(Boolean));
    const sync = { ...(FM.sync ?? {}) }, now = Date.now();
    let ls = null, err = "";
    try { ls = JSON.parse((await hc(["ls", "--all", "--json"])).stdout || "{}"); } catch (e) { err = String(e?.message ?? e).slice(0, 200); }
    if (ls && Array.isArray(ls.terminals)) {
      FM.terms = ls.terminals;
      FM.remoteLive = Object.fromEntries(ls.terminals.filter((x) => x.state === "live").map((x) => [x.address, x]));
      const ms = Object.fromEntries(arr(ls.machines).filter((m) => !m.temporary).map((m) => [m.name, m.state]));
      sync[""] = { machine: null, at: now, ok: true };
      for (const m of new Set([...want, ...Object.keys(ms)])) {
        sync[m] = ms[m] === "connected" ? { machine: m, at: now, ok: true }
          : { machine: m, at: sync[m]?.at ?? null, ok: false, err: ms[m] ? `herdr-core: ${ms[m]}` : "not connected to this computer" };
      }
      if (machinesBack(FM.sync, sync).length) fleetDue();
      relayedSync(sync, await fleetData().catch(() => null), now);
    } else {
      sync[""] = { machine: null, at: sync[""]?.at ?? null, ok: false, err: err || "hc ls gave no answer" };
      for (const m of want) sync[m] = { machine: m, at: sync[m]?.at ?? null, ok: false, err: "hc ls gave no answer" };
    }
    FM.sync = sync;
    FM.liveAt = now;
  } catch {} finally { FM.liveBusy = 0; }
}
// Task P10.SS1.SH1.T107: the fleet's members this core reaches only through another machine (the fc-* containers
// behind the Mac, `fleet ls` marks them `via`) are read too: through their relay, as the Machines page counts them
// (bug B47). Without them the Mac's strip named nine machines and the PC's and ROG's three. Exported for its test.
export function relayedSync(sync, f, now = Date.now()) {
  const have = Object.values(sync).filter((r) => r?.machine).map((r) => ({ name: r.machine }));
  for (const r of relayedMachines(f?.fleets, have)) {
    const relay = sync[r.via];
    sync[r.name] = relay?.ok && r.state === "connected" ? { machine: r.name, at: now, ok: true, via: r.via }
      : { machine: r.name, at: sync[r.name]?.at ?? null, ok: false, via: r.via, err: relay?.ok ? String(r.desc ?? `reached through ${r.via}`) : `reached through ${r.via}, which this computer cannot read now` };
  }
  return sync;
}
// One definition of "online" for the status bar, the dashboard and the Machines page: herdr-core reads
// the machine now (its live-sync row). Only a machine Herdr does not know falls back to the stats probe.
/** Task P10.SS1.SH1.T231: a machine row for the machine this window runs on (its own row, or the live store's name for it). */
export function isHereMachine(m) {
  if (!m || typeof m !== "object") return false;
  if (m.here === true || m.local === true || m.state === "here") return true;
  const here = globalThis.__fvLive?.here;
  return Boolean(here && m.name === here);
}
export function machineOnline(m, stats) {
  const name = typeof m === "string" ? m : m?.name;
  if (m?.unheard) return false; // task P30.SS1.SH1.T32: nothing says it runs, whatever was read of it before
  // A degraded member is reached (T131): it is never counted offline.
  if (machineDegraded(m)) return true;
  // Task P10.SS1.SH1.T231: the machine this window runs on is never offline while the window runs.
  if (isHereMachine(m)) return true;
  // Task P30.SS1.SH1.T13: with the local copy, its watcher's last pass says (livepages.js liveMachineRows).
  if (typeof m?.online === "boolean") return m.online;
  const sync = FM.sync ?? {};
  if (m?.local && sync[""]) return sync[""].ok;
  if (sync[name]) return sync[name].ok;
  if (m?.via) return m.state === "connected"; // a member reached through another machine (bug B47): its relay's word
  const x = (stats ?? {})[name];
  return x ? Boolean(x.ok) : (m?.local ? true : null);
}
// Ships by zone, the map's rule (shipState) over every agent of every project.
// The fleet watcher (`fleetctl watch`, a terminal with role "watcher") is the fleet's own background process,
// not an agent: fleetctl agent ls leaves it out, and counting it made Agents working read 3 of 6 beside agent ls's
// 1 of 4 (P10.SS1.SH1.T9, bug B7; bug B11 leaves it out of every list, ship, machine access list and loose list).
export { isWatcher };
export const isWatcherProject = (p) => Boolean(p?.loose && arr(p?.agents).length > 0 && arr(p.agents).every(isWatcher));
// Agents in the fleet, watchers left out (the Agents working tile's "of N").
export const agentCount = (projects) => fleetAgents(projects).filter(({ a }) => !isWatcher(a)).length;
/**
 * Task P30.SS1.SH1.T63: every agent as the Map draws it and the "waiting, finished, asleep" figures count it, each once and
 * from the crew alone: [{ p, a, live, state, word, why, works }]. `state` is its place on the map, `word` what it does in the
 * one table of words (crew.js agentWord). Working is the crew's working, "stopped" the crew's asleep and ended ones. One whose
 * last live sign is old has `say`, what it was last seen doing, and is in no count but "not counted".
 * An agent of a machine not heard from is in none of them (crewNow().away has it); one that ended is history ("gone"), or
 * still docked with its finished Task for a day.
 */
export function fleetShips(projects) {
  const crew = crewNow(projects);
  const ship = (p, a, live) => ({ p, a, live, word: a?.startReq?.state === "pending" && !live ? "starting" : wordOf(p, a, live, projects), ...shipState(p, a, live) });
  const runs = (r) => {
    const s = ship(r.p, r.a, crewLive(r)), works = r.state === "working";
    // Its place follows its word; only one that starts stands where it will work, and one whose Task is blocked in the nebula.
    const state = works ? "working" : s.state === "working" || s.state === "blocked" ? s.state : r.word === "finished" ? "review" : "waiting";
    const why = { asks: "it stopped at a question, prompt or approval", error: "its terminal reports an error", silent: "nothing says what its terminal does" }[r.word];
    return { ...s, state, why: state !== "blocked" && why ? why : state === s.state ? s.why : r.word === "finished" ? "its turn ended and its work is finished" : "its turn ended", word: r.word, works };
  };
  return [
    ...crew.running.map(runs),
    ...[...crew.asleep, ...crew.ended].map((r) => ({ p: r.p, a: r.a, live: null, state: "stopped", word: r.word, why: offText(r), works: false })),
    ...crew.away.filter((m) => m.old).flatMap((m) => m.rows).map((r) => ({ p: r.p, a: r.a, live: null, state: r.word === "working" ? "working" : r.word === "finished" ? "review" : "waiting", word: r.word, say: seenText(r),
      why: "its machine has sent no newer sign, so it is not counted", works: false })),
    ...crew.rest.map(({ p, a }) => {
      const s = ship(p, a, liveAgent(p, a.name));
      return { ...s, works: false, ...(s.word === "asleep" ? { word: "ended" } : {}), ...(s.state === "stopped" && !a.starting ? { state: "gone", why: "it ended; no terminal" } : {}) };
    }),
  ];
}
/** Which figure an agent of fleetShips is in, or null for none: only the crew's working ones work, and one that ended is not counted. */
export const countOfShip = ({ word, works, say, state, live }) => (works ? "working" : say || word === "working" || word === "ended" || (state === "gone" && word !== "starting") || (word === "silent" && !live) ? null : word === "finished" ? "review" : word === "asleep" ? "stopped" : word);
/** How many agents of the fleet do what, by their word: `review` finished, `stopped` asleep, `unheard` those that cannot be seen now. */
export function shipCounts(projects) {
  const by = { working: 0, waiting: 0, asks: 0, error: 0, starting: 0, silent: 0, review: 0, stopped: 0, unheard: unheardOf(crewNow(projects)).length };
  for (const s of fleetShips(projects)) { const k = countOfShip(s); if (k) by[k]++; }
  return by;
}
/** The figures of agents that run and neither work nor wait for orders, each in its own word: ["1 asks a question"]. */
export const otherCounts = (c) => ["asks", "error", "starting", "silent"].filter((k) => c[k] > 0).map((k) => `${c[k]} ${AGENT_WORDS[k]}`);
/** Who runs, what each does and which machines are away, as one word that changes when any of it does (a page's "read again"). */
export const crewSign = () => { try { return signOf(crewNow()); } catch { return ""; } };
const signOf = (c) => [...c.running.map((r) => `${r.key}:${r.state}:${r.word}`), ...c.away.map((m) => `away:${m.machine}:${m.rows.length}`)].join(";");
/** What an agent's Task is in the plan ("doing", "review"), or null. */
function taskStatusOf(p, a) {
  const id = String(a?.task ?? "").replace(/@.*$/, "");
  return id ? taskIndexOf(p?.tasks).byId.get(id)?.[0]?.status ?? null : null;
}
/** The word (a key of crew.js AGENT_WORDS) for an agent whose live view is `live`: the crew's own rule. */
export function wordOf(p, a, live, projects = undefined) {
  if (live) return agentWord(live.starting ? "starting" : live.status, taskStatusOf(p, a));
  if (a?.asleep) return "asleep";
  const off = p && a && !demo() ? crewIndex(crewNow(projects)).off.get(`${p.slug}\0${a.name}`) : null;
  return off?.word ?? "ended"; // it may have stopped responding, which is not the same
}
/**
 * What an agent does, as every page says it: "Working", "Waiting for orders", "Finished", "Asleep", "Ended"; for one nobody can
 * see now "Last seen working 3 min ago", as nothing says it ended.
 */
export function stateText(p, a, live = liveAgent(p, a?.name), projects = undefined) {
  // While a stop of it runs, every page says so (ticket W5).
  if (p && a?.name && agentStopping(p, a.name)) return "Stopping…";
  const r = live || !p || !a ? null : crewOfProject(p, projects).away.flatMap((m) => m.rows).find((x) => String(x.name).toLowerCase() === String(a.name).toLowerCase());
  return r ? wordText(seenText(r)) : wordText(wordOf(p, a, live, projects));
}
/** "not heard from since 09:12" for a machine of the crew's `away`; "last seen 3 min ago" for one that is heard from while its agents' last sign is old. */
export const awayLine = (m) => (m.old ? ["last seen", ageText(m.since)].filter(Boolean).join(" ") : `not heard from ${sinceText(m.since)}`.trim());
/** "not heard from since 09:12" for a machine whose agents are in no count now, else "". */
export function awayText(mach) {
  if (!mach || isLocalFleet(mach)) return "";
  const k = machKey(mach);
  for (const [n, since] of awayOf(turnIndex())) if (machKey(n) === k) return heardText(since);
  return "";
}
/** The agents of the machines not heard from, each with its machine: in no count. */
export const unheardOf = (crew) => crew.away.flatMap((m) => m.rows.map((r) => ({ ...r, machine: m.machine, since: m.since })));
// When firstmate's records (projects, plans, tasks, queue: every home) were last read (every 60 s).
export const fmDataAt = () => FM.at || 0;
// [{ machine (null = this PC), at (ms of the last good read), ok, err }], this PC first.
// Task P10.SS1.SH1.T93: in the one order of machines every window uses, this machine among them (it was first).
export function liveSync() { return Object.values(FM.sync ?? {}).sort((a, b) => fleetOrder(a.machine ?? "local", b.machine ?? "local")); }
export const hms = (ms) => { const d = new Date(ms || NaN); return isNaN(d.getTime()) ? "never" : [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, "0")).join(":"); };
// The tool a terminal runs, by name ("claude-code" -> Claude Code).
export function toolName(app) {
  const a = String(app ?? "").toLowerCase();
  if (!a) return "";
  if (/claude/.test(a)) return "Claude Code";
  if (/antigravity|^agy$/.test(a)) return "Antigravity";
  if (/codex/.test(a)) return "Codex";
  if (/opencode/.test(a)) return "OpenCode";
  if (/gemini/.test(a)) return "Gemini";
  if (SHELL_RE.test(a)) return "shell";
  return String(app);
}
// Which zone a ship is in, the legend's words exactly, and the fact that decides it. One function
// for the map's zones, its counts bar and the dashboard:
//   working  = Neutral Zone: its terminal is working now.
//   blocked  = Ion Nebula: its task is blocked (waits on the owner's decision).
//   waiting  = Federation Space: live and not working, and its work is not recorded as finished (or it has none), or it
//              stopped at a question/prompt/approval; or no terminal but a start request is pending.
//   review   = Spacedock: its work is recorded finished (its tasks done or in review, none open).
//   stopped  = Mothball Yard: no terminal, work not finished.
//   gone     = past ships: no terminal, work finished and landed (done) longer ago than the "past ships" setting.
export const PAST_DEFAULT_DAYS = 1;
export const pastShipsDays = () => { const d = Number(shared("mp.pastShipsDays")); return Number.isFinite(d) && d !== 0 ? d : PAST_DEFAULT_DAYS; }; // -1 = never
// A worker's tasks: the ones that name it (x.agent, a firstmate queue item's id) and, for a build worker, the plan task
// whose number its name carries ("fc-t109-fix" and "fc-t109-rebase" both belong to t109). The tasks are indexed once per
// tasks array (a WeakMap: a data refresh brings new arrays), so every lookup in a render is a few Map gets and no
// expression is built per task or per worker.
const REF_RX = /^[a-z0-9]+-t([0-9a-z]+)(?:-|$)/i;
export const refKey = (ref) => String(ref ?? "").replace(/[^0-9A-Za-z]/g, "").toLowerCase();
export const nameRef = (name) => { const m = REF_RX.exec(String(name ?? "")); return m ? m[1].toLowerCase() : null; };
const pushTo = (m, k, v) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
const WT = new WeakMap();
export function taskIndexOf(tasks) {
  const list = arr(tasks);
  let I = WT.get(list);
  if (I) return I;
  I = { byAgent: new Map(), byId: new Map(), byRef: new Map() };
  for (const x of list) {
    if (!x || isEpic(x)) continue;
    if (x.agent) pushTo(I.byAgent, x.agent, x);
    pushTo(I.byId, String(x.id), x);
    if (x.ref != null) { const r = refKey(x.ref); if (r) pushTo(I.byRef, r, x); }
  }
  if (Array.isArray(tasks)) WT.set(list, I);
  return I;
}
export function workerTasksOf(p, a) {
  const name = a?.name;
  if (name == null) return [];
  const I = taskIndexOf(p?.tasks);
  const out = new Set(I.byAgent.get(name) ?? []);
  if (p?.fm) for (const x of I.byId.get(String(name)) ?? []) out.add(x);
  // A dispatched Commander names its Task in its terminal's fleet.task label (commandersOf).
  if (a?.task != null) for (const x of I.byId.get(String(a.task)) ?? []) out.add(x);
  const r = nameRef(name);
  if (r) for (const x of I.byRef.get(r) ?? []) out.add(x);
  return [...out];
}
export function shipState(p, a, live) {
  const mine = workerTasksOf(p, a);
  const open = mine.filter((x) => x.status === "doing" || x.status === "todo");
  const blk = mine.find((x) => x.status === "blocked");
  const fin = mine.filter((x) => x.status === "done" || x.status === "review");
  const T = (x) => (x.ref != null ? `t${x.ref} ${x.title}` : `#${x.id} ${x.title}`);
  const lastFin = fin[fin.length - 1];
  if (live?.status === "working") return { state: "working", why: "its terminal is working now" };
  // Drawn where it will work; no count of working agents has it yet (task P30.SS1.SH1.T63).
  if (live?.starting && a.commander && !blk) return { state: "working", why: "it is starting and has not reported yet" };
  if (blk) return { state: "blocked", why: `${T(blk)} is blocked: ${blk.blocked_reason || "waits on your decision"}` };
  if (live) {
    if (isWaiting(a.name, live, p?.slug)) return { state: "waiting", why: "it stopped at a question, prompt or approval" };
    // A firstmate worker takes its orders from firstmate, not from the owner. Live and not working:
    //   its task in progress   -> working (its turn ended while the task runs, e.g. a long command)
    //   its task finished      -> Spacedock, naming the task (the terminal stays open until the work is landed)
    //   no task recorded for it -> Spacedock (a helper terminal that finished its turn)
    // Only a question, prompt or approval (above) puts it in Federation Space.
    if (p?.fm) {
      const doing = mine.find((x) => x.status === "doing");
      if (doing) return { state: "working", why: `on ${T(doing)}; its terminal reads ${live.status || "idle"} (its turn ended while its task is in progress)` };
      if (fin.length && !open.length) return { state: "review", why: `finished ${T(lastFin)} (${lastFin.status === "review" ? "waiting to land" : "landed"})` };
      if (!mine.length) return { state: "review", why: "its turn ended; no task in firstmate's records (a helper terminal)" };
    }
    if (fin.length && !open.length) return { state: "review", why: `finished ${T(lastFin)} (${lastFin.status === "review" ? "in review" : "done"})` };
    // Finished is only for an agent that reported its Task done (above). Every other one that does not work waits for orders, a
    // Commander too, and whatever its terminal says of its turn (task P30.SS1.SH1.T63; plan task 159 docked these as finished).
    if (a.commander) return { state: "waiting", why: open.length ? `its turn ended; ${T(open[0])} is not finished (it reports to the First Mate)` : "its turn ended (it reports to the First Mate)" };
    return { state: "waiting", why: open.length ? `its turn ended; ${T(open[0])} is not finished` : "its turn ended; no finished work is recorded for it" };
  }
  if (a.startReq?.state === "pending") return { state: "waiting", why: `start requested ${reqTime(a.startReq)}, waiting for firstmate` };
  if (fin.length && !open.length) {
    const at = Math.max(...fin.map((x) => Date.parse(x.completed ?? x.updated ?? "")).filter((n) => !isNaN(n)), 0);
    const days = pastShipsDays();
    if (fin.every((x) => x.status === "done") && at && days > 0 && Date.now() - at > days * 86400000) return { state: "gone", why: `finished and landed ${String(new Date(at).toISOString()).slice(0, 10)}; no terminal` };
    return { state: "review", why: `finished ${T(lastFin)}; its terminal is closed` };
  }
  return { state: "stopped", why: open.length ? `no terminal; ${T(open[0])} is not finished` : "no terminal" };
}
// Starting a finished or stopped firstmate worker. Fleet-View never starts it itself; it appends one JSON line to
// <firstmate home>/data/hyperview-requests.jsonl (the home that registers the project):
//   {"id","at","action":"start-worker","project","worker","machine","note"}
// firstmate later appends a line with the same id and "done":true or "refused":"<reason>", which closes it.
// The file is read back with each firstmate reload (last 400 lines) to show "start requested 01:40" on the worker.
export function fmRequests(text) {
  const open = new Map(), close = new Map();
  for (const l of String(text ?? "").split("\n")) {
    let j = null;
    try { j = JSON.parse(l.trim().replace(/^\uFEFF/, "")); } catch {}
    if (!j || typeof j !== "object" || j.id == null) continue;
    const id = String(j.id);
    if (j.done === true || j.refused != null) close.set(id, j);
    else if (j.action) open.set(id, j);
  }
  return [...open.values()].map((r) => {
    const c = close.get(String(r.id));
    return { id: String(r.id), at: r.at ?? null, action: r.action, project: r.project ?? "", worker: r.worker ?? "", machine: r.machine ?? null, note: r.note ?? "",
      state: c ? (c.refused != null ? "refused" : "done") : "pending", reason: c && c.refused != null ? String(c.refused) : "", closedAt: c?.at ?? null };
  }).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
// Each worker's latest start request (pending, or refused in the last 12 hours) as a.startReq.
function withReqs(p) {
  const base = String(p.dir ?? "").split("/").pop();
  const reqs = arr(p.fmReqs).filter((r) => r.action === "start-worker" && r.project === base);
  const local = FM.reqLocal ?? {};
  const agents = arr(p.agents).map((a) => {
    let r = reqs.filter((x) => x.worker === a.name).pop() ?? null;
    const l = local[`${p.slug}\t${a.name}`];
    if (l && reqs.some((x) => x.id === l.id)) delete local[`${p.slug}\t${a.name}`]; // read back: the file decides from now on
    else if (l && (!r || String(r.at) < String(l.at))) r = l; // just sent, not read back yet
    const fresh = r && (r.state === "pending" || (r.state === "refused" && Date.now() - Date.parse(r.closedAt ?? r.at ?? 0) < 12 * 3600000));
    return fresh ? { ...a, startReq: r } : a;
  });
  return { ...p, agents };
}
export const reqTime = (r) => {
  const d = new Date(r?.at ?? NaN);
  return isNaN(d.getTime()) ? "" : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
// Writes the request; no toast. Returns { ok, req } or { ok: false, err } or { ok: false, pending: req }.
export async function sendStartRequest(p, a, note) {
  const k = projectKind(p);
  if (k !== "fm-local" && k !== "fm-remote") return { ok: false, err: engineRefusal(p, p?.name ?? "This project") };
  const name = a?.name ?? String(a ?? "");
  const ag = arr(p.agents).find((x) => x.name === name);
  const prev = ag ? ag.startReq : FM.reqLocal?.[`${p.slug}\t${name}`];
  if (prev?.state === "pending") return { ok: false, pending: prev };
  const h = (await fmHomes()).find((x) => (x.machine ?? null) === (p.fmMachine ?? null));
  if (!h) return { ok: false, err: `No firstmate home is listed for ${p.fmMachine ?? "this computer"} in firstmate-homes.json.` };
  const project = String(p.dir ?? p.name ?? "").split("/").pop();
  const req = { id: `hv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, at: new Date().toISOString(), action: "start-worker",
    project, worker: name, machine: a?.machine ?? p.fmMachine ?? null, note: String(note ?? "") };
  const e = b64(JSON.stringify(req));
  try {
    const out = await fmExec(h,
      async (d) => {
        const f = `${d}/data/hyperview-requests.jsonl`;
        await fs.mkdir(`${d}/data`, { recursive: true });
        const cur = await fs.readFile(f, "utf8").catch(() => "");
        await fs.writeFile(f, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${JSON.stringify(req)}\n`);
        return "ok";
      },
      `mkdir -p "$d/data" && printf '%s\\n' "$(printf %s '${e}' | base64 -d)" >> "$d/data/hyperview-requests.jsonl" && echo ok`);
    if (!/\bok\b/.test(out)) throw new Error(out.trim() || "no answer from the firstmate home");
  } catch (err) { return { ok: false, err: String(err?.message ?? err) }; }
  (FM.reqLocal ??= {})[`${p.slug}\t${name}`] = { ...req, state: "pending" };
  fmRefresh();
  return { ok: true, req };
}
// The same with a toast that says plainly what happened: the request went to firstmate; nothing started here.
export async function askFirstmateStart(p, a, note) {
  const name = a?.name ?? String(a ?? "");
  if (demo()) { toast(`Start request for ${name}`, "Demo mode: nothing was sent.", "success"); return false; }
  const r = await sendStartRequest(p, a, note);
  const who = `firstmate${p?.fmMachine ? ` on ${p.fmMachine}` : ""}`;
  const o = r.pending ? { title: `Start already requested for ${name}`, body: `Sent to ${who} at ${reqTime(r.pending)}; it has not answered yet.`, level: "info" }
    : !r.ok ? { title: `Could not send the start request for ${name}`, body: r.err, level: "error" }
    : { title: `Start request sent to ${who} at ${reqTime(r.req)}`, body: `${name} is not started yet: firstmate reads the request and starts it. Until it answers, the worker shows "start requested ${reqTime(r.req)}".`, level: "success" };
  toast(o.title, o.body, o.level);
  return { ok: r.ok, ...o };
}

export async function fmProjects() {
  if (demo()) return [];
  if (!FM.at && !Object.keys(FM.byHome).length) await fmReload(true); // first view: this computer at once, other machines follow
  if (Date.now() - FM.at > FM_EVERY) fmReload();
  await fmLiveSync();
  const remote = arr(FM.remote);
  const out = Object.values(FM.byHome).flat().map((p) => {
    if (p.fmMachine || !remote.length) return p;
    const base = String(p.dir ?? "").split("/").pop();
    const extra = remote.filter((r) => r.project === base && !p.agents.some((a) => a.name === r.name)).map((r) => ({
      name: r.name, app: r.app ?? "Claude Code", role: `firstmate worker · on ${r.machine}`, machines: [r.machine], sudo: [], herdr: true,
      address: r.address, machine: r.machine, autorestart: false }));
    return extra.length ? { ...p, agents: [...p.agents, ...extra] } : p;
  }).map(withReqs);
  // A live agent terminal (on any machine) whose name is in none of firstmate's lists is still a
  // worker: it goes under the project whose workers share its name's prefix, on that
  // machine's copy of the project if there is one, else this PC's. Shells and unnamed terminals are left out.
  const names = new Set(out.flatMap((p) => arr(p.agents).map((a) => a.name)));
  const pre = (n) => (/^([a-z0-9]+)-/i.exec(String(n ?? ""))?.[1] ?? "").toLowerCase();
  const byPre = new Map();
  out.forEach((p, i) => { for (const a of arr(p.agents)) { const k = pre(a.name); if (k) (byPre.get(k) ?? byPre.set(k, new Set()).get(k)).add(i); } });
  for (const t of Object.values(FM.remoteLive ?? {})) {
    if (!t?.name || names.has(t.name) || !t.agent || SHELL_RE.test(String(t.agent))) continue;
    const idx = [...(byPre.get(pre(t.name)) ?? [])];
    if (!idx.length) continue;
    const mach = machOfAddr(t.address);
    const i = idx.length === 1 ? idx[0] : idx.find((j) => (out[j].fmMachine ?? null) === mach) ?? idx.find((j) => !out[j].fmMachine);
    if (i == null) continue;
    out[i] = { ...out[i], agents: [...arr(out[i].agents), { name: t.name, app: toolName(t.agent), role: `firstmate worker · seen live on ${mach ?? "this computer"}, not in firstmate's lists`,
      machines: mach ? [mach] : [], sudo: [], herdr: true, address: String(t.address).split("/").pop(), machine: mach, autorestart: false, seen: true }] };
    names.add(t.name);
  }
  FM.names = names;
  return out;
}
// Real projects plus the Herdr spaces above: what the views list. (listProjects stays "real only" for
// everything that writes through the engine: forms, supervisor, mailbox, secrets.)
// Machines attached to a firstmate project or a Herdr space are kept in
// <fleet home>/attached-machines.json ({ "<slug>": ["<machine>", ...] }) and added to the project's machines.
const attachPath = () => `${fleetHome()}/attached-machines.json`;
export async function localAttached() { return (await readJson(attachPath(), {})) ?? {}; }
export async function setLocalAttach(slug, machine, on) {
  // Written with writeTextFile. Read-modify-write with the snapshot check, 3 tries.
  for (let i = 0; i < 3; i++) {
    const text = await readTextFile(attachPath()).catch(() => null);
    const all = parse(text, {}) ?? {};
    const cur = new Set(arr(all[slug]));
    if (on) cur.add(machine); else cur.delete(machine);
    if (cur.size) all[slug] = [...cur]; else delete all[slug];
    try { await writeTextFile(attachPath(), JSON.stringify(all, null, 1), text ?? null); return; } catch (e) { if (i === 2) throw e; }
  }
}
// Overwrite a small file in the fleet home via writeTextFile (takes the current content as its snapshot).
export async function writeHerdrFile(path, text) {
  for (let i = 0; i < 3; i++) {
    const cur = await readTextFile(path).catch(() => null);
    try { await writeTextFile(path, text, cur ?? null); return; } catch (e) { if (i === 2) throw e; }
  }
}
const withAttached = (p, att) => (p && arr(att[p.slug]).length ? { ...p, base: p.machines ?? [], machines: [...new Set([...(p.machines ?? []), ...arr(att[p.slug])])] } : p);
// A ship whose work is finished and landed and whose terminal is gone (lib.shipState "gone",
// after the "past ships" setting) leaves every list here, so the sidebar, dashboard, agent pages and map count the
// same agents; it stays reachable as p.pastAgents (the map's "Past ships" list).
// One window-list index for the whole pass (`ix`): a fresh one per agent read the agent, terminal and space lists again
// for every agent, and on 23 Dec the PC's windows were interrupted there (task P30.SS1.SH1.T13).
export function stripPast(p, ix = turnIndex()) {
  if (!p || !arr(p.agents).length) return p;
  const keep = [], past = [];
  for (const a of p.agents) (isPastShip(p, a, ix) ? past : keep).push(a);
  return past.length ? withoutPast(p, keep, past) : p;
}
// The same project with the same agents left is the same object: one made anew at each read was news to every view that held it,
// and each drew (task P32.SS1.SH2.T23).
const WITHOUT_PAST = new WeakMap();
const sameItems = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function withoutPast(p, agents, pastAgents) {
  const was = WITHOUT_PAST.get(p);
  if (was && sameItems(was.agents, agents) && sameItems(was.pastAgents, pastAgents)) return was;
  const made = { ...p, agents, pastAgents };
  WITHOUT_PAST.set(p, made);
  return made;
}
function isPastShip(p, a, ix) { try { return shipState(p, a, liveAgent(p, a.name, ix)).state === "gone"; } catch { return false; } }
/**
 * stripPast of every project, with a `pause()` as soon as `budget` ms are used, inside a project too: one project's agents in
 * one step ran past the runtime's limit (message 24). The window's lists are read once for the whole pass.
 */
export async function stripPastProjects(projects, { pause = null, budget = 15, now = Date.now } = {}) {
  let from = now();
  const rest = async () => { if (pause && now() - from >= budget) { await pause(); from = now(); } };
  const ix = liveIndex(), out = [];
  for (const p of projects) {
    const keep = [], past = [];
    for (const a of arr(p?.agents)) { await rest(); (isPastShip(p, a, ix) ? past : keep).push(a); }
    out.push(past.length ? withoutPast(p, keep, past) : p);
  }
  return out;
}
export async function listAllProjects() {
  const real = await listProjects();
  const fm = await fmProjects();
  const att = await localAttached();
  // Plan task 159: fleetctl's list of agent terminals is the one source of who runs; a Herdr space's agent it
  // already lists (in a spacedock or loose) is not listed a second time.
  const loose = looseProjects();
  const known = new Set((fleetTerminals() ?? []).map((t) => String(t.address)));
  const herdr = herdrProjects(real, fm).map((p) => ({ ...p, agents: arr(p.agents).filter((a) => !known.has(String(a.address))) })).filter((p) => p.agents.length);
  return (LAST_ALL.list = await stripPastProjects([...real, ...loose, ...[...fm, ...herdr].map((p) => withAttached(p, att))], { pause: () => pause(1) }));
}

// Task P26.SS4.SH1.T1: listAllProjects from the live values: each spacedock once with its plan and tasks, and the loose
// agents the window already holds. No program starts; a firstmate project (fm) is not listed here.
/**
 * Task P30.SS1.SH1.T13: listAllProjectsLive in slices of about `budget` ms (`pause` between): the past-ship pass over every
 * project in one step ran past the runtime's limit on the PC and ended the Dashboard's first load.
 */
export async function listAllProjectsLiveSliced(pause, budget = 15) {
  const list = [...liveProjectsNow(), ...looseProjects()];
  await pause?.();
  return stripPastProjects(list, { pause, budget });
}
export function listAllProjectsLive() {
  const ix = liveIndex();
  return [...liveProjectsNow(), ...looseProjects()].map((p) => stripPast(p, ix));
}

// The live Commanders (and Captains) dispatched into one spacedock: the core's terminals carry the labels
// `fleetctl dispatch` set (fleet.spacedock, fleet.task, fleet.role, fleet.class). The roster (`agent list`)
// never holds them, so without this a spacedock with a working Commander showed "No agents yet" and no ship.
// Read from the app's own terminal list: no program is started. A remote fleet's addresses carry its machine prefix.
export function commandersOf(fleet, spacedock, list) {
  let all = list;
  if (all === undefined) { try { all = terminals(); } catch { all = []; } }
  const local = isLocalFleet(fleet);
  return arr(all)
    .filter((t) => t && t.labels && t.labels["fleet.spacedock"] === spacedock && t.labels["fleet.role"] && !isWatcher(t) && String(t.state ?? "live") === "live")
    .filter((t) => { const addr = String(t.address ?? ""); return local ? !addr.includes("/") : addr.startsWith(`${fleet}/`); })
    .map((t) => normalizeAgent({
      name: String(t.name ?? t.address),
      address: String(t.address ?? ""),
      role: t.labels["fleet.role"],
      class: t.labels["fleet.class"] ?? t.agent ?? "claude-code",
      model: t.labels["fleet.model"] ?? null,
      route: t.labels["fleet.route"] ?? null,
      task: t.labels["fleet.task"] ?? null,
      ship: t.labels["fleet.ship"] ?? null,
      kind: t.labels["fleet.kind"] ?? null,
      commander: true,
    }, fleet));
}
// What an agent with no live terminal is called: "Asleep" when the watcher put it to sleep (its next message wakes it).
export const offWord = (a) => wordText(a?.asleep ? "asleep" : "ended");
// Whether the named agent of a project is asleep.
export const isAsleep = (p, name) => Boolean(arr(p?.agents).find((x) => x?.name === name)?.asleep);
// Task P16.SS2.SH1.T1: the Commanders asleep in a spacedock (`screen fleet` -> groups[].asleep, from `agent asleep`).
// An asleep Commander has no terminal; it is a row marked `asleep` until a live terminal for its Task is up again.
export function withAsleep(agentList, asleep, fleet, spacedock) {
  const out = arr(agentList);
  for (const z of arr(asleep)) {
    if (!z || z.spacedock !== spacedock || !z.task) continue;
    const i = out.findIndex((a) => String(a.task ?? "") === String(z.task) || (z.name && a.name === z.name));
    if (i >= 0) {
      if (!out[i].term) out[i] = { ...out[i], asleep: true, asleepSince: z.asleep_since ?? null };
      continue;
    }
    out.push(normalizeAgent({
      name: String(z.name || `cmd-${z.task}`),
      role: "commander",
      class: z.class ?? "claude-code",
      model: z.model ?? null,
      task: String(z.task),
      commander: true,
      asleep: true,
      asleepSince: z.asleep_since ?? null,
    }, fleet));
  }
  return out;
}
// Roster agents, then the dispatched ones the roster does not already name.
export function withCommanders(agentList, fleet, spacedock, list) {
  const out = arr(agentList);
  const names = new Set(out.map((a) => a.name));
  return [...out, ...commandersOf(fleet, spacedock, list).filter((c) => !names.has(c.name))];
}

// Plan task 159: every live agent terminal herdr-core knows, on every machine, as fleetctl read it with the
// fleet-wide refresh (`screen fleet` -> terminals: { address, machine, name, app, state, folder, fleet, spacedock,
// launched, role, task }). null while fleetctl has not answered (or is older than this FleetView).
/** Whether fleetctl has answered with the fleet's lists at all: until then a list built from them is empty, not read (task P30.SS2.SH4.T5). */
export const fleetAnswered = () => Boolean(ST.fleet?.val);
/** Whether a list of the fleet's agents and projects can be a count: from the copy, or after fleetctl's first answer. */
export const listsKnown = () => demo() || liveUsable() || fleetAnswered();
export function fleetTerminals() { const t = ST.fleet?.val?.terminals; return Array.isArray(t) ? t : null; }
const hereName = () => HERE.m?.name ?? (typeof ST.fleet?.val?.here?.name === "string" && ST.fleet.val.here.name.trim() ? ST.fleet.val.here.name.trim() : "this-machine");
const baseName = (path) => String(path ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
// The First Mate's terminal (`fleetctl hq` labels it fleet.role=first-mate). It is the owner's own point of contact:
// it takes its orders from him, has no Task, and is not a Commander.
export const FIRST_MATE_ROLE = "first-mate";
// Sort order that pins the First Mate first: negative when only `a` is the First Mate, 0 when both or neither.
export const mateFirst = (a, b) => Number(Boolean(b?.firstMate)) - Number(Boolean(a?.firstMate));
// One agent terminal as an agent row. Its name is the terminal's name, else its folder and address.
export function terminalAgent(t) {
  const fc = t.launched === "fleetcommand";
  const mate = fc && t.role === FIRST_MATE_ROLE;
  return normalizeAgent({
    name: String(t.name || `${baseName(t.folder) || "agent"} ${t.address}`),
    address: String(t.address),
    class: t.app ?? "claude-code",
    role: mate ? "First Mate" : fc ? (t.role ?? "commander") : "launched outside FleetCommand",
    task: t.task ?? null,
    commander: fc && Boolean(t.role) && !mate,
    firstMate: mate,
    outside: !fc,
    term: t,
    machine: t.machine ?? null,
    machines: [t.machine ?? hereName()],
  }, t.fleet ?? t.machine ?? "local");
}
const sameFleet = (t, fleet) => (isLocalFleet(fleet) ? t.fleet === "local" : t.fleet === String(fleet));
// The agent terminals in one spacedock (from its own snapshot when it has them, else the fleet-wide list).
export function terminalsIn(fleet, spacedock, own) {
  const list = Array.isArray(own) ? own : fleetTerminals() ?? [];
  return list.filter((t) => t && !isWatcher(t) && t.spacedock === spacedock && sameFleet(t, fleet) && !terminalGone(t));
}
// The app's own terminal list (live, read with no program) shows the agent's terminal ended or removed. Plan task
// 156: a torn-down Commander and a removed agent stayed listed as live until fleetctl's next answer. Only a list
// that holds terminals of the agent's machine can tell; with none of them, fleetctl's answer stands.
// One render's view of the window's terminal lists (task P9.SS2.SH3.T4). A project with a long history drew
// liveAgent for every run, and each call read and scanned terminals() and agents() again, so FleetCommand's
// Activity ran past the render budget and the view was interrupted. A view that looks up many agents builds one
// index and passes it on: each list is read at most once, on first use, and looked up by address and by
// space/tab; a lookup returns what the list's first match was. A read that throws is not kept (the next use
// throws again), so callers keep their own try / catch.
// `read`: the agent and terminal lists, for a caller that has read them already.
export function liveIndex(read = {}) {
  const once = (read, build) => { let v, done = false; return () => { if (!done) { v = build(read()); done = true; } return v; }; };
  const first = (m, k, x) => { if (!m.has(k)) m.set(k, x); };
  const sub = (m, k) => { let x = m.get(k); if (!x) m.set(k, (x = new Map())); return x; };
  const ag = once(() => read.agents ?? agents(), (list) => {
    const byAddr = new Map(), byTab = new Map(), byName = new Map();
    for (const a of list) {
      const all = byAddr.get(a.address); if (all) all.push(a); else byAddr.set(a.address, [a]);
      first(sub(byTab, a.space), a.tab_name || String(a.tab_index ?? a.address), a);
      const named = sub(byName, a.space_name), same = named.get(a.tab_name);
      if (same) same.push(a); else named.set(a.tab_name, [a]);
    }
    return { all: list, byAddr, byTab, byName };
  });
  const tm = once(() => read.terminals ?? terminals(), (list) => {
    if (!Array.isArray(list)) return { list: false, all: [], byAddr: new Map(), byTask: new Map(), machines: new Set() };
    const byAddr = new Map(), byTask = new Map(), machines = new Set();
    for (const y of list) {
      first(byAddr, String(y?.address), y);
      const a = String(y?.address ?? "");
      const m = a.includes("/") ? a.slice(0, a.indexOf("/")) : null;
      machines.add(m);
      const task = y?.labels?.["fleet.task"];
      if (task && isAgentTerminal(y)) first(byTask, `${m ?? ""}\0${y.labels["fleet.spacedock"] ?? ""}\0${task}`, y);
    }
    return { list: true, all: list, byAddr, byTask, machines };
  });
  // How the window's core stands to each machine it knows, by name: "ready", "loading" or "unavailable" (its core is away).
  const ms = once(() => { try { return herdrMachineStates() ?? []; } catch { return []; } }, (list) => new Map(list.filter((m) => m?.name).map((m) => [m.name, m.layout])));
  const sp = once(() => spaces(), (list) => {
    const byId = new Map(), byName = new Map();
    for (const s of list) { first(byId, s.id, s); const l = byName.get(s.name); if (l) l.push(s); else byName.set(s.name, [s]); }
    return { byId, byName };
  });
  const pn = once(() => panes(), (list) => {
    const byTab = new Map();
    for (const x of list) if (x.terminal) first(byTab, x.tab, x);
    return { byTab };
  });
  return {
    allAgents: () => ag().all,
    agentsAt: (addr) => ag().byAddr.get(addr) ?? [],
    agentAt: (addr) => ag().byAddr.get(addr)?.[0],
    agentInTab: (space, tab) => ag().byTab.get(space)?.get(tab),
    // A space name is not one space: the PC's GambitFighters and the Mac's are two. `mach`: null is this computer.
    agentInNamedTab: (spaceName, tabName, mach) => ag().byName.get(spaceName)?.get(tabName)?.find((a) => {
      const addr = String(a.address ?? ""), s = sp().byId.get(a.space);
      return (s ? s.machine ?? null : addr.includes("/") ? addr.split("/")[0] : null) === mach;
    }),
    terminalsListed: () => tm().list,
    terminalAt: (addr) => tm().byAddr.get(String(addr)),
    terminalOfTask: (mach, spacedock, task) => tm().byTask.get(`${mach ?? ""}\0${spacedock ?? ""}\0${task}`),
    allTerminals: () => tm().all,
    machineLinks: () => ms(),
    terminalsOn: (mach) => tm().machines.has(mach),
    spaceById: (id) => sp().byId.get(id),
    spaceNamed: (name, mach) => sp().byName.get(name)?.find((s) => (s.machine ?? null) === mach),
    paneInTab: (tab) => pn().byTab.get(tab),
  };
}
/**
 * The one liveIndex of this turn (a draw, a click, one step of a refresh): the window's lists do not change inside a turn. A
 * look-up given no index made its own, so the status bar and the sidebar read the agent, terminal and space lists again for
 * every agent of every project in each draw, and the runtime cut the draws off in the owner's window (task P30.SS1.SH1.T13,
 * message 30).
 */
let TURN = null;
export function turnIndex() {
  if (TURN) return TURN;
  TURN = liveIndex();
  Promise.resolve().then(() => { TURN = null; });
  return TURN;
}
export function terminalGone(t, ix = turnIndex()) {
  try { if (!ix.terminalsListed()) return false; } catch { return false; }
  const addr = String(t.address);
  const mach = addr.includes("/") ? addr.slice(0, addr.indexOf("/")) : null;
  if (!ix.terminalsOn(mach)) return false;
  const x = ix.terminalAt(addr);
  // One that holds only a shell lost its agent (crew.js terminalState), as `fleetctl agent ls` says.
  return !x || String(x.state ?? "live") !== "live" || (isLabelled(x) && noAgent(terminalState(x)));
}
const isLabelled = (x) => typeof x?.labels?.["fleet.class"] === "string";
/**
 * Task P30.SS1.SH1.T63: whether the window's own core lists the terminals of a machine (null: this one). What it lists is
 * whole and live, so an agent it does not hold does not run, whatever the live store still says of it.
 */
export function coreCovers(mach, ix = turnIndex()) {
  try {
    if (!ix.terminalsListed() || !ix.allTerminals().length) return false;
    if (ix.terminalsOn(mach ?? null)) return true;
    const k = machKey(mach);
    return Boolean(k) && [...ix.machineLinks()].some(([n, l]) => l === "ready" && machKey(n) === k);
  } catch { return false; }
}
/**
 * The machines not heard from, a Map of name -> since when (ms or null): the ones the window's core has lost and, of those it
 * does not reach itself, the ones the live store has not heard from. One it is connected to is never among them.
 */
export function awayMachines(ix = turnIndex(), now = Date.now()) {
  const out = new Map();
  if (demo()) return out;
  let links = new Map();
  try { links = ix.machineLinks(); } catch {}
  const ready = new Set([...links].filter(([, l]) => l === "ready").map(([n]) => machKey(n)));
  const silent = silentNow(now);
  for (const [n, since] of silent) if (!ready.has(machKey(n))) out.set(n, since);
  const had = new Set([...out.keys()].map((n) => machKey(n)));
  const seen = coreLinks(now);
  for (const [n, l] of links) {
    if (l === "ready") REACHED.set(n, now);
    else if (l === "unavailable" && !had.has(machKey(n))) out.set(n, seen.get(nameKey(n))?.at ?? REACHED.get(n) ?? null);
  }
  return out;
}
// When this window last saw a machine's core reached: since when it is away, while nothing else says it. One that was away
// before the window opened has no such time, and none is made up.
const REACHED = (globalThis.__fvReached ??= new Map());
const isAway = (mach, ix) => {
  if (!mach || isLocalFleet(mach)) return false;
  const k = machKey(mach);
  for (const n of awayOf(ix).keys()) if (machKey(n) === k) return true;
  return false;
};
// Once per index: every agent's look-up asks it.
const AWAY = new WeakMap();
const awayOf = (ix) => { let m = AWAY.get(ix); if (!m) AWAY.set(ix, (m = awayMachines(ix))); return m; };
// The name of the Herdr tab a terminal of this window sits in, when someone named it; else null.
function namedTabOf(address) {
  try {
    const pane = panes().find((p) => String(p.terminal) === String(address));
    if (!pane) return null;
    for (const s of spaces()) {
      const tab = arr(s.tabs).find((x) => x.id === pane.tab);
      if (tab) return tab.named ? tab.name : null;
    }
  } catch {}
  return null;
}
// Agent rows plus the spacedock's agent terminals: a row that is already one of them (same address) gets its
// terminal; the others are added.
export function withTerminals(agentList, fleet, spacedock, own) {
  const out = arr(agentList).map((a) => a);
  for (const t of terminalsIn(fleet, spacedock, own)) {
    const i = out.findIndex((a) => a.address && String(a.address) === String(t.address));
    if (i >= 0) { out[i] = { ...out[i], term: t, machine: out[i].machine ?? t.machine ?? null }; continue; }
    // An agent started from FleetView (Start, New Agent) runs in a tab named after it, and fleetctl lists that
    // terminal with no name: it is that roster row, not a second agent "<folder> <address>".
    const tab = t.name ? null : namedTabOf(t.address);
    const j = tab ? out.findIndex((a) => !a.address && !a.term && a.name === tab) : -1;
    if (j >= 0) { out[j] = { ...out[j], term: t, machine: out[j].machine ?? t.machine ?? null }; continue; }
    const a = terminalAgent(t);
    // A roster row of the same name with no terminal of its own is this agent (task P4.SS1.SH1.T6: a terminal-only
    // agent joins the roster on its first Machine access change and must stay one live row, not "Stopped" plus a copy).
    const k = out.findIndex((x) => !x.address && !x.term && !x.commander && x.name === a.name);
    if (k >= 0) { out[k] = { ...a, ...out[k], term: t, machine: out[k].machine ?? t.machine ?? null }; continue; }
    if (out.some((x) => x.name === a.name)) a.name = `${a.name} (${t.address})`;
    out.push(a);
  }
  return out;
}
// A spacedock's agents plus the live terminals the fleet-wide listing (the sidebar's) puts in it that its own
// snapshot does not name. P1.SS2.SH1.T12: the PC's First Mate, listed in the Mac's Agents explorer, opened on
// "first-mate is not in FleetCommand any more" and "Stopped" for a minute or two, until the PC's snapshot named it.
export function withListed(agentList, listed) {
  const out = arr(agentList).map((a) => a);
  const has = (a) => out.some((x) => (x.term && String(x.term.address) === String(a.term.address)) || x.name === a.name);
  const live = arr(listed).filter((a) => a?.term && !isWatcher(a) && !terminalGone(a.term));
  // A roster row (no terminal) named as a listed live terminal is that agent: it gets the terminal (P4.SS1.SH1.T6).
  for (const a of live) {
    const k = out.findIndex((x) => !x.term && !x.address && !x.commander && x.name === a.name);
    if (k >= 0) out[k] = { ...a, ...out[k], term: a.term, machine: out[k].machine ?? a.machine ?? a.term.machine ?? null };
  }
  return [...out, ...live.filter((a) => !has(a))];
}
export const LOOSE_PREFIX = "loose-";
export const looseSlugOf = (address) => `${LOOSE_PREFIX}${String(address).replace(/[^A-Za-z0-9]+/g, "-")}`;
// Every agent terminal in no spacedock, one loose project each (the "Loose agents" group).
export function looseProjects() {
  return (fleetTerminals() ?? []).filter((t) => t && !t.spacedock && !isWatcher(t) && !terminalGone(t)).map((t) => {
    const a = terminalAgent(t);
    return { name: a.name, slug: looseSlugOf(t.address), loose: true, outside: a.outside, desc: `${a.outside ? "Launched outside FleetCommand" : "Dispatched by FleetCommand"} · in ${t.folder || "no folder"}`,
      status: "active", color: "#5f7f76", dir: t.folder ?? "", fleet: t.fleet ?? null, machines: [t.machine ?? hereName()], tasks: [], agents: [a], memory: null };
  });
}
// A live view of an agent terminal: the window's own agent when it shows it here, else the core's terminal list
// (live, every machine), else what fleetctl read. null once the terminal is gone.
export function terminalLive(t, ix = turnIndex()) {
  const addr = String(t.address);
  if (isAway(t.machine ?? addrMachine(addr), ix)) return null; // nothing says it still runs (task P30.SS1.SH1.T63)
  if (!t.machine) { try { const w = ix.agentAt(addr); if (w) return w; } catch {} }
  if (terminalGone(t, ix)) return null;
  let x;
  try { x = ix.terminalAt(addr); } catch { x = undefined; }
  // No status reported yet (or "unknown"): the program is starting. `fleetctl agent ls` says "starting", never "working".
  const raw = x ? String(x.status ?? "") : String(t.state ?? "");
  const starting = !raw || raw === "unknown";
  const status = starting ? "idle" : x ? hcStatus({ status: x.status, agent: x.agent }) : raw;
  return { address: addr, status, starting, name: t.name ?? null, app: t.app ?? null, remote: Boolean(t.machine), machine: t.machine ?? null };
}

export function normalizeAgent(a, fleet) {
  const cls = a?.class ?? a?.app ?? "claude-code";
  const app = HERDR_APPS[cls] ?? (cls === "codex" ? "codex" : "claude");
  return {
    ...a,
    name: String(a?.name ?? ""),
    role: a?.role ?? "",
    class: cls,
    app,
    risk: a?.risk ?? "medium",
    lead: Boolean(a?.lead),
    autorestart: Boolean(a?.autorestart),
    machines: arr(a?.machines),
    fleet: isLocalFleet(fleet) ? "local" : String(fleet),
  };
}

export function normalizePlanItem(item) {
  return {
    ...item,
    id: String(item.id),
    title: String(item.title ?? ""),
    status: item.status ?? "backlog",
    priority: item.priority ?? "normal",
    desc: item.desc ?? "",
    level: item.level ?? "task",
    kind: item.level === "epic" ? "epic" : "task",
    parent: item.parent ?? null,
    ref: item.ref,
    after: arr(item.after),
    notes: arr(item.notes),
    history: arr(item.history),
    progress: item.progress ?? 0,
  };
}

// Derive the fields the screens read from the plan, the berths, the Ship records, the open holds and the
// readiness report: the plan itself only stores id, level, parent, title, status, desc, ref, after and priority.
// Dates (created/started/completed) and `blocked_reason` are stored by the plan (`task start|done|block --reason`;
// items from before that have none). `lease` is the live file reservation of the task, `links` its pull request,
// `evidence` the verification results of the pull request's head, `machine` the Sector of a spacedock on another fleet.
export function buildPlanView(planItems, { ships, berths, holds, health, reservations, machine } = {}) {
  const items = arr(planItems).filter((x) => x && typeof x === "object");
  const byId = new Map(items.map((x) => [String(x.id), x]));
  const shipRecs = new Map(arr(ships).map((x) => [String(x.sprint), x]));
  const berthRecs = new Map(arr(berths).map((x) => [String(x.task), x]));
  const openHolds = arr(holds);
  const healthItems = new Map(arr(health?.items).map((x) => [String(x.id), x]));
  const ancestor = (x, level) => {
    for (let n = byId.get(String(x.parent ?? "")), i = 0; n && i < 8; n = byId.get(String(n.parent ?? "")), i++) {
      if (n.level === level) return String(n.id);
    }
    return null;
  };
  // Task P30.SS1.SH1.T13: children by parent, and each item's leaves, worked out once. Filtering every item for each
  // lookup made a plan of 2,325 items cost a large part of a slice in the window's runtime, which cut the build off.
  const kids = new Map();
  for (const y of items) { const p = String(y.parent ?? ""); const l = kids.get(p); if (l) l.push(y); else kids.set(p, [y]); }
  const kidsOf = (id) => kids.get(String(id)) ?? [];
  const leafMemo = new Map();
  const leaves = function leaves(id, depth = 0) {
    const k = String(id);
    const had = leafMemo.get(k);
    if (had) return had;
    // A plan whose parents loop is cut at a depth no real plan reaches.
    const out = depth > 12 ? [] : kidsOf(k).flatMap((y) => (y.level === "task" || !y.level ? [y] : leaves(y.id, depth + 1)));
    leafMemo.set(k, out);
    return out;
  };
  const holdsOf = (id) => openHolds.filter((h) => String(h.gates?.id ?? "") === String(id) || String(h.id) === String(id));
  const unmetAfter = (x) => arr(x.after).filter((d) => byId.get(String(d))?.status !== "done");
  const blockedReason = (x) => {
    if (x.status === "blocked" && x.blocked_reason) return String(x.blocked_reason);
    const own = x.hold?.prompt;
    if (own) return String(own);
    const h = x.status === "done" ? null : holdsOf(x.id)[0];
    if (h?.prompt) return String(h.prompt);
    if (x.status !== "blocked") return "";
    const waits = unmetAfter(x);
    return waits.length ? `waiting for ${waits.join(", ")}` : "";
  };
  const progress = (x) => {
    if (x.status === "done") return 100;
    if (x.level === "task" || !x.level) return 0;
    const l = leaves(x.id);
    return l.length ? Math.round((100 * l.filter((y) => y.status === "done").length) / l.length) : 0;
  };
  const picks = pickPlaces(planView(null, items)); // each Task's place as the Director picks them (task P30.SS1.SH1.T62)
  const enrich = (x) => {
    const n = normalizePlanItem(x);
    const berth = berthRecs.get(n.id);
    // The priority shown is the one it counts with (task P30.SS1.SH1.T62); `own_priority` is the one set on the item itself.
    const counts = priorityOf(byId, x);
    const out = { ...n, epic: n.level === "epic" ? null : ancestor(n, "epic"), progress: progress(n), priority: counts.value, own_priority: x.priority ?? "", priority_from: counts.from ? String(counts.from.id) : "", ...(picks.has(x.id) ? { pick: picks.get(x.id) } : {}) };
    const reason = blockedReason(n);
    if (reason) out.blocked_reason = reason;
    else delete out.blocked_reason;
    if (n.pr) out.links = [{ url: String(n.pr), kind: "pr", title: "Pull request", ts: n.completed ?? n.started ?? n.created }];
    const ver = n.verification && typeof n.verification === "object" ? Object.entries(n.verification).filter(([, v]) => v && v !== "none") : [];
    if (ver.length) out.evidence = ver.map(([k, v]) => `${k}: ${v}`).join(", ");
    const res = arr(reservations).filter((r) => String(r?.task ?? "") === n.id && r.expires && Date.parse(r.expires) > Date.now());
    if (res.length) out.lease = { by: String(res[0].owner ?? ""), until: res.map((r) => r.expires).sort().pop() };
    if (machine) out.machine = String(machine);
    if (n.assignee && !out.agent) out.agent = String(n.assignee); // who the task is for (`task add|set --assignee`)
    if (berth) {
      out.worktree = { branch: berth.branch, path: berth.path, machine: "", state: berth.state, head: berth.head };
      out.agent = berth.state === "in-use" ? "Commander" : out.agent;
    }
    return out;
  };
  const tasks = items.filter((x) => !x.level || x.level === "task" || x.level === "epic").map(enrich);
  const taskStatus = (id) => leaves(id).map((y) => y.status);
  const rank = (x) => healthItems.get(String(x.id)) ?? {};
  const spaceStations = items.filter((x) => x.level === "feature").map((x) => {
    const n = enrich(x);
    const h = rank(x);
    return { ...n, kind: "feature", ready: Boolean(h.ready), blocked: x.status === "blocked" || taskStatus(x.id).includes("blocked") };
  });
  const shipItems = items.filter((x) => x.level === "sprint").map((x) => {
    const n = enrich(x);
    const rec = shipRecs.get(n.id);
    const h = rank(x);
    const st = taskStatus(n.id);
    const allDone = st.length > 0 && st.every((v) => v === "done");
    const landing = x.status === "done" ? "landed" : allDone ? "waiting-for-landing" : rec ? "in-flight" : "";
    const myHolds = openHolds.filter((hd) => leaves(n.id).some((y) => String(y.id) === String(hd.gates?.id ?? hd.id)) || String(hd.id).startsWith(`${n.id}.`));
    return {
      ...n,
      kind: "sprint",
      launched: Boolean(rec),
      branch: rec?.branch ?? "",
      head: rec?.head ?? "",
      base: rec?.base ?? "",
      shipClass: rec?.ship_class ?? "",
      commandingOfficer: rec?.commanding_officer ?? null,
      activeCommanders: arr(rec?.active_commanders),
      mergedTasks: arr(rec?.merged_tasks),
      ready: Boolean(h.ready),
      gate: h.gate ?? null,
      drift: h.drift ?? null,
      landing,
      holds: myHolds,
    };
  });
  return { tasks, spaceStations, ships: shipItems };
}

// `fleetctl fleet ls --json` -> { fleets, unreachable }: the reachable fleets and the sectors that could not be
// reached, each with the reason fleetctl gave. Task P10.SS1.SH1.T93: in the one order every machine shows (the real
// machines by name, then the hosted containers by name), this machine named as the others name it (`here`).
export function parseFleetListing(json, here = null) {
  const raw = Array.isArray(json?.fleets) ? json.fleets : [];
  const unreachable = [];
  const note = (name, reason) => { if (!unreachable.some((u) => u.name === name)) unreachable.push({ name, reason: String(reason ?? "").trim() || "no reason given" }); };
  // A member whose machine is connected but whose fleetctl does not answer is degraded, not unreachable (T131).
  for (const u of Array.isArray(json?.unreachable) ? json.unreachable : []) if (u && typeof u === "object" && u.name && !u.degraded) note(String(u.name), u.reason);
  const out = [];
  let hasLocal = false;
  const mine = here ? String(here) : "";
  for (const f of raw) {
    if (!f || typeof f !== "object" || !f.name) continue;
    const local = Boolean(f.local || f.name === "local");
    if (local) hasLocal = true;
    if (!local && f.reachable === false) { note(String(f.name), f.reason ?? f.error); continue; }
    // Fleets of every release are read and commanded (T131); only a protocol break is left out (shown degraded).
    if (!local && f.compatible === false) continue;
    const displayName = local && mine ? mine : String(f.name);
    out.push({
      name: local ? "local" : displayName,
      displayName,
      label: local ? (displayName !== "local" ? displayName : "This fleet") : displayName,
      local,
      hosted: !local && Boolean(f.hosted || f.via),
      version: f.version ?? null,
      reachable: true,
      compatible: f.compatible !== false,
      ...(typeof f.degraded === "string" && f.degraded ? { degraded: f.degraded } : {}),
    });
  }
  if (!hasLocal) {
    out.push({ name: "local", displayName: mine || "local", label: mine || "This fleet", local: true, hosted: false, version: null, reachable: true, compatible: true });
  }
  out.sort((a, b) => Number(a.hosted) - Number(b.hosted) || a.label.localeCompare(b.label));
  return { fleets: out, unreachable };
}
// The sectors the last listing could not reach, for the sidebar: [{ name, reason }].
let lastUnreachable = [];
export const unreachableFleets = () => lastUnreachable;
export const unreachableText = (u) => `sector ${u.name} unreachable: ${u.reason}`;

// Reachable fleets, in the one order every machine shows (task P10.SS1.SH1.T93), each compatible fleet herdr-core
// can reach. When herdr-core is not running, this fleet alone is returned so local spacedocks still work.
export async function listFleets() {
  if (demo()) return [{ name: "local", displayName: "local", label: "This fleet", local: true, version: null, reachable: true, compatible: true }];
  const f = await fleetData();
  const { fleets, unreachable } = parseFleetListing(f?.fleets ?? null, hereFleetName(f));
  lastUnreachable = unreachable;
  return fleets;
}

// Group a flat spacedock list by fleet, in the one order every machine shows (task P10.SS1.SH1.T93).
export function groupSpacedocksByFleet(spacedocks) {
  const byFleet = new Map();
  for (const s of spacedocks ?? []) {
    if (!s || s.loose) continue;
    const fleet = isLocalFleet(s.fleet) ? "local" : String(s.fleet);
    let g = byFleet.get(fleet);
    if (!g) {
      const local = isLocalFleet(fleet);
      g = { fleet, label: s.fleetLabel ?? fleetLabel(fleet), local, spacedocks: [] };
      byFleet.set(fleet, g);
    }
    g.spacedocks.push(s);
  }
  const groups = [...byFleet.values()];
  groups.sort((a, b) => Number(hostedFleet(a.fleet)) - Number(hostedFleet(b.fleet)) || String(a.label).localeCompare(String(b.label)));
  for (const g of groups) g.spacedocks.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return groups;
}

// The fleets whose `spacedock ls` failed at the last listing: [{ fleet, label, local, err }].
let lastListErrors = [];
// With the local copy the lists come from it: what `screen fleet` (40 s and more) had not answered when the window opened is
// no failure to show (message 28).
// Nor while the made-up data is on (the tour): no list is read then, and a failure from before stood over the made-up projects.
export const spacedockListErrors = () => (demo() || liveListed() || liveUsable() ? [] : lastListErrors);
// Read spacedocks from each reachable fleet's registry (`fleetctl spacedock ls --json`),
// grouped by fleet in the one order every machine shows (task P10.SS1.SH1.T93).
export async function listSpacedockGroups() {
  if (demo()) {
    const items = [...DEMO_LOOSE, DEMO_PROJECT, { ...DEMO_PROJECT, name: "AI Research", slug: "demo-ai", color: "#6f9fd0", status: "active", agents: [] }, { ...DEMO_PROJECT, name: "DevOps Tools", slug: "demo-devops", color: "#c98a62", agents: [] }, { ...DEMO_PROJECT, name: "Data Pipeline", slug: "demo-data", color: "#5fa89a", agents: [] }];
    return [{ fleet: "local", displayName: "local", label: "This fleet", local: true, ok: true, err: "", spacedocks: items }];
  }
  // One fleet-wide refresh lists every fleet's spacedocks and roster (plan task 157).
  const data = await fleetData();
  settleGone(data);
  const fleets = await listFleets();
  const byFleet = new Map(arr(data?.groups).map((g) => [isLocalFleet(g?.fleet) ? "local" : String(g?.fleet), g]));
  const groups = await Promise.all(
    fleets.map(async (f) => {
      const g = byFleet.get(isLocalFleet(f.name) ? "local" : f.name);
      const sdRes = g ? { ok: Boolean(g.ok), json: g.spacedocks, err: String(g.err ?? "") } : { ok: false, json: null, err: data ? "not listed" : "fleetctl did not answer" };
      const agRes = { ok: Array.isArray(g?.agents), json: g?.agents ?? null };
      const rawList = sdRes.ok && Array.isArray(sdRes.json) ? sdRes.json : [];
      const fleetAgents = keepAgents(agRes.ok && Array.isArray(agRes.json) ? agRes.json.map((a) => normalizeAgent(a, f.name)) : [], f.name, answerAt(data));
      const listed = rawList.filter((s) => s && typeof s === "object" && s.name);
      // Bug B45: two spacedocks of one name in one fleet (the Mac's plan clone and build checkout of wipEout)
      // each keep their own slug, snapshot and group, told apart by their folder.
      const seen = new Map();
      for (const s of listed) seen.set(String(s.name).toLowerCase(), (seen.get(String(s.name).toLowerCase()) ?? 0) + 1);
      const spacedocks = listed
        .map((s) => ({ s, dupe: seen.get(String(s.name).toLowerCase()) > 1 }))
        .map(({ s, dupe }) => ({
          name: String(s.name),
          slug: spacedockSlug(f.name, s.name, dupe ? String(s.path ?? "") : undefined),
          dupe,
          ...(dupe ? { label: `${String(s.name)} (${shortPath(s)})` } : {}),
          path: String(s.path ?? ""),
          dir: String(s.path ?? ""),
          // The folder as every machine writes it (`~/<rest>` under that machine's projects folder).
          portable: String(s.portable ?? ""),
          // The project's remote (what makes two copies one project) and the other clones of it on that machine.
          remote: String(s.remote ?? ""),
          strays: Array.isArray(s.strays) ? s.strays.map(String) : [],
          fleet: f.name,
          fleetName: f.displayName,
          fleetLabel: f.label,
          local: f.local,
          exists: s.exists !== false,
          missing: Boolean(s.missing || s.gone || s.exists === false),
          status: s.status ?? "active",
          desc: s.desc ?? "",
          registered_at: s.registered_at ?? null,
          writable: true,
          machines: [],
          agents: withAsleep(withTerminals(withCommanders(fleetAgents, f.name, String(s.name)), f.name, String(s.name)), g?.asleep, f.name, String(s.name)),
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
      return {
        fleet: f.name,
        displayName: f.displayName,
        label: f.label,
        local: f.local,
        ok: sdRes.ok,
        err: sdRes.ok ? "" : sdRes.err,
        spacedocks,
      };
    }),
  );
  cacheSpacedocks(groups.flatMap((g) => g.spacedocks));
  lastListErrors = groups.filter((g) => !g.ok).map((g) => ({ fleet: g.fleet, label: g.label, local: g.local, err: String(g.err || "fleetctl failed") }));
  return groups;
}

export async function listProjects() {
  if (demo()) return [...DEMO_LOOSE, DEMO_PROJECT, { ...DEMO_PROJECT, name: "AI Research", slug: "demo-ai", color: "#6f9fd0", status: "active", agents: [] }, { ...DEMO_PROJECT, name: "DevOps Tools", slug: "demo-devops", color: "#c98a62", agents: [] }, { ...DEMO_PROJECT, name: "Data Pipeline", slug: "demo-data", color: "#5fa89a", agents: [] }];
  // Task P26.SS4.SH1.T2: every spacedock of every machine from the live values, no fleet-wide read.
  if (liveUsable()) return liveProjectsNow();
  const groups = await listSpacedockGroups();
  return groups.flatMap((g) => g.spacedocks);
}

export async function loadProject(slug) {
  if (!slug) return null;
  if (demo()) return slug === DEMO_PROJECT.slug ? (shared("mp.demoBig") ? demoBigProject() : DEMO_PROJECT) : DEMO_LOOSE.find((x) => x.slug === slug) ?? { ...DEMO_PROJECT, slug, name: slug, agents: [], tasks: [] };
  if (String(slug).startsWith("herdr-fm-")) return stripPast(withAttached((await fmProjects()).find((x) => x.slug === slug) ?? null, await localAttached()));
  if (String(slug).startsWith(LOOSE_PREFIX)) { await fleetData(); return looseProjects().find((x) => x.slug === slug) ?? null; }
  if (isHerdrSlug(slug)) return withAttached(herdrProjects(await listProjects(), await fmProjects()).find((x) => x.slug === slug) ?? null, await localAttached());
  // Task P26.SS4.SH1.T2: a spacedock that is not open in the center view is its live values: its plan, tasks and agents are
  // already built from memory. The one on screen too in a window that loads page by page (task P30.SS1.SH1.T13); without
  // the page caches it reads its own snapshot below.
  // A plain name ("FleetCommand", a command given before the projects were read) finds its project too, this machine's first:
  // the view then takes the full key. It waited for ever on a name that never matched (message 28, Activity).
  if (liveUsable() && (livePaged() || slugOnScreen() !== slug)) {
    const all = liveProjectsNow();
    return all.find((x) => x.slug === slug) ?? all.find((x) => x.local && x.name === slug) ?? all.find((x) => x.name === slug) ?? null;
  }
  let sd = cachedSpacedock(slug);
  if (!sd) {
    await listProjects();
    sd = cachedSpacedock(slug);
  }
  if (!sd) return null;
  const fleet = sd.fleet;
  // One snapshot per spacedock answers everything a screen needs (plan tasks 152 and 157); no screen asks
  // fleetctl anything else. The plan built from one snapshot is kept, so a screen that asks again before
  // the next refresh does not build it again.
  const S = await spacedockData(sd);
  const part = (k) => ({ ok: S ? S[k] != null : false, json: S ? S[k] : null });
  const [planRes, showRes, agRes, shipRes, berthRes, holdRes, healthRes, resvRes] =
    [part("plan"), part("show"), part("agents"), part("ships"), part("berths"), part("holds"), part("health"), part("reservations")];
  const rawPlan = planRes.ok && Array.isArray(planRes.json) ? planRes.json : null;
  const planItems = arr(rawPlan).filter((x) => x && typeof x === "object");
  const view = (S && ST.built.get(S)?.machine === fleet ? ST.built.get(S).view : null) ?? buildPlanView(planItems, {
    ships: shipRes.ok && Array.isArray(shipRes.json) ? shipRes.json : [],
    berths: berthRes.ok && Array.isArray(berthRes.json) ? berthRes.json : [],
    holds: holdRes.ok && Array.isArray(holdRes.json) ? holdRes.json : [],
    health: healthRes.ok && healthRes.json && typeof healthRes.json === "object" ? healthRes.json : null,
    reservations: resvRes.ok && Array.isArray(resvRes.json) ? resvRes.json : [],
    machine: isLocalFleet(fleet) ? "" : fleet,
  });
  const sprints = planItems.filter((x) => x.level === "sprint");
  const { tasks, spaceStations, ships } = view;
  const show = showRes.ok && showRes.json && typeof showRes.json === "object" ? showRes.json : null;
  const roster = agRes.ok && Array.isArray(agRes.json) ? keepAgents(agRes.json.map((a) => normalizeAgent(a, fleet)), fleet, answerAt(S)) : arr(sd.agents).filter((a) => !a.commander && !a.term);
  const agentList = withListed(withTerminals(withCommanders(roster, fleet, sd.name), fleet, sd.name, S?.terminals), sd.agents);
  const out = {
    ...sd,
    dir: sd.path,
    status: show?.status ?? sd.status ?? "active",
    desc: show?.desc ?? sd.desc ?? "",
    berths: arr(show?.berths),
    sources: arr(show?.sources),
    machines: arr(sd.machines),
    agents: agentList,
    planItems,
    // Where each skill the plan names comes from on the spacedock's machine (task P20.SS4.SH1.T2).
    skillSources: arr(S?.skillSources),
    sprints,
    spaceStations,
    ships,
    holds: holdRes.ok && Array.isArray(holdRes.json) ? holdRes.json : [],
    health: healthRes.ok && healthRes.json && typeof healthRes.json === "object" ? healthRes.json : null,
    tasks,
    // When this copy's plan file was last written (bug B19, taskCopies): null from a fleetctl older than that.
    planAt: typeof S?.planAt === "string" ? S.planAt : null,
    // What it lacks of an approved spec and a real breakdown (task P30.SS1.SH1.T40): { held, line }, or null.
    planGate: S?.planGate ?? null,
    // How each task's proof went last, by task id (task P29.SS2.SH1.T1).
    proofs: S?.proofs ?? {},
    memory: null,
  };
  if (S) ST.built.set(S, { machine: fleet, view });
  // One stopped from here has left the list (ticket W5); a roster member stays, with its Start button.
  out.agents = withoutStopped(out);
  return withHeldAttach([out])[0];
}
export const loadSpacedock = loadProject;

// The screens read HyperView event records ({type, from, to, text, thread, task}); the ledger
// writes {v, id, ts, kind, actor, data}. The Fleet Admiral is "admiral" in the ledger and "ty" on the screens.
const HUMAN = new Set(["admiral", "fleet-admiral"]);
const who = (n) => (HUMAN.has(n) ? "ty" : n);
export function mapLedgerEvent(rec) {
  if (!rec || typeof rec !== "object") return null;
  const d = rec.data && typeof rec.data === "object" && !Array.isArray(rec.data) ? rec.data : {};
  const base = { id: rec.id, ts: rec.ts, kind: rec.kind };
  // Another machine's older record, cut down to its time and kind (bug B19, `screen events --older-days`).
  if (rec.brief) return { ...base, type: "system", from: "", to: "all", text: "", task: null, brief: true };
  const from = who(String(d.from ?? d.officer ?? rec.actor ?? ""));
  const task = d.task ?? null;
  if (rec.kind === "message.say") {
    return { ...base, type: "message", from, to: who(String(d.to ?? "all")), text: String(d.text ?? ""), thread: d.thread ?? rec.id, task, ...(d.hold ? { hold: d.hold } : {}), ...(d.input ? { input: d.input } : {}) };
  }
  if (rec.kind === "approval.ask") {
    // approvalId: what `fleetctl approve|reject <id>` takes (the request's record id).
    return { ...base, type: "approval", approvalId: rec.id, from, to: who(String(d.to ?? "all")), text: String(d.prompt ?? ""), thread: d.thread ?? rec.id, task, ...(d.hold ? { hold: d.hold } : {}) };
  }
  if (rec.kind === "approval.decide") {
    // answers: the approval request this decision closes (the Mailbox drops it).
    return { ...base, type: "system", from: who(String(d.by ?? rec.actor ?? "")), to: "all", text: `${d.decision ?? "decided"} ${d.request ?? ""}`.trim(), answers: d.request ?? null, task };
  }
  if (rec.kind === "ship.report" || rec.kind === "ship.status") {
    return { ...base, type: "task", from, to: "all", text: String(d.line ?? ""), task: d.task ?? null };
  }
  return { ...base, type: "system", from, to: "all", text: String(d.line ?? d.text ?? rec.kind ?? ""), task };
}
export const mapLedgerEvents = (records) => arr(records).map(mapLedgerEvent).filter(Boolean);

// A ledger read by the app (task P10.SS1.SH1.T132): its text when it is surely the whole file, else null. The app's
// readTextFile reads at most 1 MiB and its fs reads only inside the home folder, so a ledger over 1 MiB outside it
// (every PC spacedock is on W:) came back cut, the newest records missing, or not at all, and the chat showed none
// of the First Mate's lines although the ledger held all of them. A text near the limit is not trusted.
export const APP_READ_LIMIT = 1024 * 1024;
const TRUST_BELOW = APP_READ_LIMIT - 64 * 1024;
/** `screen events` for a ledger the app cannot read whole: the last this many records, every message whole. */
export const LEDGER_TAIL = 2000;
const LEDGER_OLDER_DAYS = 31;
export function utf8Bytes(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}
export async function readLedgerWhole(path) {
  if (keptFolder(path)) return readKept(path).catch(() => null); // herdr-core's file read has no 1 MiB limit
  const t = await readTextFile(path).catch(() => undefined);
  // Refused: the app's errors read "... exceeds 1 MiB" (its binary's strings); or out of reach.
  if (t === undefined) return null;
  // null is "absent" in the app's contract: a copy with no ledger yet (just commissioned) has no records.
  if (t === null) return "";
  if (t !== "" && !/\n\s*$/.test(t.slice(-4))) return null;
  return utf8Bytes(t) < TRUST_BELOW ? t : null;
}
// `brief`: also another machine's older records that came as a time and a kind only (bug B19): the Dashboard
// counts them a day, as that machine counts them from its whole ledger; no list shows them.
export async function loadEvents(slug, { brief = false } = {}) {
  if (!slug) return [];
  if (demo()) return slug === DEMO_PROJECT.slug ? DEMO_EVENTS : DEMO_LOOSE_EVENTS[slug] ?? [];
  if (isHerdrSlug(slug)) return [...arr(LOCAL_CHAT[slug])];
  const sd = cachedSpacedock(slug);
  if (!sd || !sd.path) return [];
  // A read that failed is not an empty chat (task P10.SS1.SH1.T164: the owner, 19 Dec 12:09 on the PC, "why i smy
  // chat window empty again?"). The PC's 2.9 MB ledger on W: is read through fleetctl, a call that waits its turn
  // behind the screens' reads of every machine and can time out, after the window starts most of all; it then gave
  // [] and the reload drew an empty chat over the lines it had. Now the last read that worked stands until a read
  // works again.
  const kept = (all) => { LAST_EVENTS.set(slug, all); EVENTS_UNREAD.delete(slug); return brief ? all : all.filter((e) => !e.brief); };
  const failed = (why = "failed", all = LAST_EVENTS.get(slug) ?? []) => { EVENTS_UNREAD.set(slug, why); return brief ? all : all.filter((e) => !e.brief); };
  // The live copy's lines of it, marked as a part: the newest of each machine only (eventsRead).
  const livePart = () => { const part = mapLedgerEvents(livePages.liveLogRecords(LIVE.values, liveCtx(), sd)); LIVE_PART.set(part, liveLogCut(sd)); return part; };
  // Task P30.SS1.SH1.T13 (message 29): the project in view's messages, on every machine, are in the local copy: no program
  // is asked, here or there. Not read yet, or not to be read now, is said (chatUnread), never "No messages yet".
  // Task P30.SS1.SH1.T26: the open Task's project too, whose chat is in the side panel.
  if (chatFromCopy(sd.name)) {
    // Task P30.SS1.SH1.T19: its cache is going in right now; asked once and given up, Activity said "Reading…" for good.
    for (let n = 0; n < 100 && !chatHere(sd.name) && LIVE.pages.opening?.(); n++) await pause(20);
    if (!chatHere(sd.name)) return failed(LIVE.state?.phase === "down" ? "down" : "reading");
    return kept(livePart());
  }
  if (isLocalFleet(sd.fleet)) {
    // Task P30.SS2.SH2.T8: read once for every caller, and only again when it can hold something new (heldLedgerRead).
    const got = await heldLedgerRead(`events|${slug}`, sd.name, LEDGER_BASE.has(slug), async () => {
      const whole = await readLedgerWhole(`${slash(sd.path)}/.fleet/ledger/events.jsonl`);
      if (whole !== null) return { all: mapLedgerEvents(jsonl(whole)) };
      // Not read whole (task P10.SS1.SH1.T132): fleetctl reads it, every message whole, as for another machine's copy.
      // The first read of a spacedock since the window started (nothing to show yet) starts at once, never queued
      // behind the screens' reads (T164); later ones wait their turn, the last read standing meanwhile.
      // Task P30.SS2.SH2.T8: after the first read, only its last records, joined onto what was read (ledgerTail).
      const had = LEDGER_BASE.get(slug);
      if (had?.length) {
        const t = await runFleetctlNow(["screen", "events", "--limit", String(LEDGER_NEW)], { json: true, root: sd.path }, 60000, undefined, true).catch(() => null);
        if (!t?.ok || !Array.isArray(t.json)) return { all: null };
        const joined = ledgerTail(had, mapLedgerEvents(t.json), LEDGER_NEW, t.json.length);
        if (joined) return { all: joined };
      }
      const positional = ["screen", "events", "--limit", String(LEDGER_TAIL), "--older-days", String(LEDGER_OLDER_DAYS)];
      const r = LAST_EVENTS.has(slug)
        ? await fleetctlFor(sd.fleet, positional, { json: true, root: sd.path }, 60000).catch(() => null)
        : await runFleetctlNow(positional, { json: true, root: sd.path }, 60000, undefined, true).catch(() => null);
      return r?.ok && Array.isArray(r.json) ? { all: mapLedgerEvents(r.json) } : { all: null };
    });
    if (got === null) return kept(LEDGER_BASE.get(slug)); // held: the last read stands
    if (got.all) LEDGER_BASE.set(slug, got.all);
    return got.all ? kept(got.all) : failed("failed", wholeRead(slug) ?? LAST_EVENTS.get(slug));
  }
  // A spacedock of another fleet: its snapshot carries the last ledger records (plan task 157).
  const S = await spacedockData(sd, { events: true });
  if (Array.isArray(S?.events)) return kept(mapLedgerEvents(S.events));
  // Task P30.SS2.SH2.T8 (supervisor, message 13): with the live store joined its snapshot is the live copy's, which carries no
  // records, so this is no failed read: its lines come from the live copy, and one not in it yet is being read. The note
  // "could not be read just now" stood over the First Mate's lines after a change of project, both machines online.
  if (liveUsable()) return chatHere(sd.name) ? kept(livePart()) : failed("reading");
  return failed();
}
// Why a spacedock's messages could not be read last time, by slug: "reading" (not here yet), "down" (the store cannot be
// reached and this machine never read them) or "failed".
const EVENTS_UNREAD = (globalThis.__fvEventsUnread ??= new Map());
// Whether the messages of `slug` came from a cache only, which may be older than the agent asked for (task P30.SS1.SH1.T26).
function cacheOnly(slug) {
  const name = demo() ? null : parseSpacedockSlug(slug)?.name;
  return chatFromCopy(name) && LIVE.state?.phase !== "down" && LIVE.pages?.chatRead?.(name) === false;
}
/** What the chat says in place of "No messages yet" while `slug`'s messages were not read, or null when they were. */
export function chatUnread(slug) {
  const why = EVENTS_UNREAD.get(slug) ?? (cacheOnly(slug) ? "reading" : null);
  if (!why) return null;
  const { fleet, name } = parseSpacedockSlug(slug) ?? {};
  const where = `${name ?? "this project"}${fleet && !isLocalFleet(fleet) ? ` on ${fleet}` : ""}`;
  return why === "reading" ? `Reading the messages of ${where}…`
    : why === "down" ? `The messages of ${where} could not be read: the live store cannot be reached, and this machine has not read them before.`
      : `The messages of ${where} could not be read. FleetView tries again by itself.`;
}
/**
 * What was sent to a Task's inbox, from the local copy (task P30.SS1.SH1.T26; livepages.js liveInbox), or null when the copy
 * does not hold that project's log. `here` on a row: it is in this machine's own inbox.
 */
export function liveInboxNow(name, task) {
  if (!chatFromCopy(name) || !chatHere(name)) return null;
  return liveMemo(`inbox\0${name}\0${task}`, () => livePages.liveInbox(LIVE.values, name, task).map((r) => ({ ...r, here: r.machine === LIVE.here })));
}
// A watcher writes its machine's state every few seconds; this much older than the newest value here, nothing comes from it.
const QUIET_MS = 3 * 60 * 1000;
/**
 * Why nothing new comes from the machine `fleet`, or null while its lines come in (and for this machine): { why, at }, `at` when
 * it last wrote to the store (ms, or null). `why`: "link" (this computer's own link to it is down), "store" (the live store
 * does not answer) or "quiet" (the store answers, that machine writes nothing to it).
 */
export function machineCut(fleet) {
  if (demo() || isLocalFleet(fleet)) return null;
  const name = String(fleet), key = liveToken(name);
  const passed = Date.parse(String(LIVE.values.get("fleet", `${key}._.machine`)?.watcher?.lastPassAt ?? ""));
  const newest = LIVE.values.asOf ?? null;
  const at = Number.isFinite(passed) ? passed : newest;
  let link = null; // as Herdr has it now: the first to know of a cut
  try { link = arr(herdrMachineStates()).find((m) => m?.name && liveToken(String(m.name)) === key) ?? null; } catch {}
  if (link?.layout === "unavailable" || /^herdr-core: /.test(String(FM.sync?.[name]?.err ?? ""))) return { why: "link", at };
  if (!liveJoined()) return null;
  if (LIVE.state?.phase === "down") return { why: "store", at };
  return Number.isFinite(passed) && newest != null && newest - passed > QUIET_MS ? { why: "quiet", at } : null;
}
/**
 * Task P30.SS1.SH1.T26: what the chat says when the lines of the copies `slugs` are not the newest: a machine that cannot be
 * reached, or a read that failed; null when every one was read. `lines`: whether any line is on screen.
 */
export function chatNote(slugs, lines = true, now = new Date()) {
  const said = new Set(), out = [];
  for (const slug of slugs) {
    const { fleet, name } = parseSpacedockSlug(slug) ?? {};
    const cut = fleet == null ? null : machineCut(fleet), why = EVENTS_UNREAD.get(slug);
    if (cut) {
      if (said.has(fleet)) continue;
      said.add(fleet);
      const at = cut.at ? asOfText(cut.at, now) : "as of earlier";
      const what = cut.why === "quiet" ? `Nothing new comes from ${fleet}` : `Cannot reach ${fleet}${cut.why === "store" ? ": the live store does not answer" : ""}`;
      out.push(`${what}. ${lines ? `These are its last lines, ${at}.` : `No message of it is kept here, ${at}.`}`);
    } else if (why && why !== "reading") {
      out.push(lines ? `The messages of ${name}${isLocalFleet(fleet) ? "" : ` on ${fleet}`} could not be read just now. These are the last lines read.` : chatUnread(slug));
    }
  }
  return out.length ? out.join(" ") : null;
}
// The last ledger read that worked, per spacedock (task P10.SS1.SH1.T164).
const LEDGER_BASE = (globalThis.__fvLedgerBase ??= new Map()); // the last whole read of a local ledger, never the live copy's part
const LAST_EVENTS = (globalThis.__fvLastEvents ??= new Map());
/**
 * Task P30.SS2.SH2.T8: the owner's window crashed when its script heap filled. The Mailbox, the Dashboard, the sidebar, the
 * notifier and the chat each read every local project's conversation, every few seconds; the PC's ledger, over the app's
 * 1 MiB read, was then asked of fleetctl (about 3 MiB of answer, which herdr-app 0.1.21 does not let go of, issue 1953) 14 to
 * 21 times a minute in a hidden window of his size, and each answer raised the heap by about 25 MiB.
 * So one read of a local ledger (or chat file) runs at a time for every caller. While the live store is joined, none runs
 * again until a line of that project comes into the live values (another line than a chat line: at most one read every
 * `gapMs`) or `againMs` passed: the lines of a project not in view come only with the store's poll (every 5 minutes), so
 * `againMs` is what keeps the Mailbox and the notifier within seconds of the ledger. A chat line (CHAT_LINE_KINDS) or a line
 * written from this window (`say`, `recordChatLine`) reads it at once, also while a read is running: then once more after
 * it. A read that failed is not kept: the next load reads again. With no store joined every load reads, as before. And a
 * ledger that fleetctl reads is asked only for its last LEDGER_NEW records (about 0.1 MiB), joined onto the last read where
 * they overlap (ledgerTail). Measured over 10 minutes with a 3 MiB ledger and a line every 3 s: 36-58 MiB a minute of
 * fleetctl answers before, 0.4 after, the peaks 76-88 MiB before and 59-79 after (dev/p30-heap-holders.ts).
 */
export const LEDGER_HOLD = (globalThis.__fvLedgerHold ??= { gapMs: 20000, againMs: 20000, reads: new Map(), values: null, off: null, written: 0 });
/** The kinds of a log line the chat shows (livepages.js CHAT_KINDS): one ends the hold of its project's ledger at once. */
const CHAT_LINE_KINDS = new Set(["message.say", "approval.ask", "approval.decide", "ship.report"]);
// The last read of each local spacedock's chat-only file (null: it has none), for loadChatEvents.
const LAST_CHAT = (globalThis.__fvLastChat ??= new Map());
/** Counts the lines of each of this machine's spacedocks that come into the live values (by its token), chat lines apart. */
function heedLedgerLines() {
  const v = LIVE.values;
  if (!v?.onChange || LEDGER_HOLD.values === v) return;
  LEDGER_HOLD.off?.();
  LEDGER_HOLD.values = v;
  LEDGER_HOLD.off = v.onChange((bucket, key, value) => {
    if (bucket !== "log" || !LIVE.here) return;
    const at = liveSplitKey(key);
    if (!at || at.machine !== LIVE.here) return;
    const chat = CHAT_LINE_KINDS.has(value?.kind);
    for (const e of LEDGER_HOLD.reads.values()) if (e.token === at.spacedock) { e.lines++; if (chat) e.chat++; }
  });
}
/** A line was written from here: every local ledger is read again at its next load. */
function ledgerWritten() { LEDGER_HOLD.written++; }
/** What a read gave when it failed: null, or { all: null }. */
const ledgerFailed = (got) => got == null || (typeof got === "object" && !Array.isArray(got) && "all" in got && got.all == null);
/**
 * Runs `read()` for `key` (a read of the local spacedock `name`) and resolves with what it gives, or with null when the read
 * `had` before still holds; a read still running is shared.
 */
export function heldLedgerRead(key, name, had, read, now = Date.now()) {
  heedLedgerLines();
  const R = LEDGER_HOLD.reads;
  let e = R.get(key);
  if (!e) R.set(key, (e = { token: liveToken(name), at: Number.NEGATIVE_INFINITY, lines: 0, seen: 0, chat: 0, chatSeen: 0, written: LEDGER_HOLD.written, p: null }));
  // A line written from here or a chat line after the running read began: it may not hold them, so once more after it.
  if (e.p) return e.written === LEDGER_HOLD.written && e.chat === e.chatSeen ? e.p : e.p.catch(() => null).then(() => heldLedgerRead(key, name, true, read));
  const age = now < e.at ? Number.POSITIVE_INFINITY : now - e.at;
  const urgent = e.written !== LEDGER_HOLD.written || e.chat !== e.chatSeen;
  const fresh = e.lines === e.seen;
  if (had && liveJoined() && !urgent && (age < LEDGER_HOLD.gapMs || (fresh && age < LEDGER_HOLD.againMs))) return Promise.resolve(null);
  e.at = now;
  e.seen = e.lines;
  e.chatSeen = e.chat;
  e.written = LEDGER_HOLD.written;
  const p = (e.p = Promise.resolve()
    .then(read)
    .then((got) => { if (ledgerFailed(got)) e.at = Number.NEGATIVE_INFINITY; return got; }, (err) => { e.at = Number.NEGATIVE_INFINITY; throw err; })
    .finally(() => { if (e.p === p) e.p = null; }));
  return p;
}
/** Task P30.SS2.SH2.T8: how many of a ledger's last records fleetctl is asked for after its first read. */
export const LEDGER_NEW = 200;
/**
 * The events `had` (a whole read) with `tail` (the last `limit` records, read now) in place of their end, or null when they do
 * not overlap (more than `limit` records came, or the ledger was written anew): then it is read whole. `records`: how many
 * records fleetctl gave (some may make no event).
 */
export function ledgerTail(had, tail, limit = LEDGER_NEW, records = tail?.length ?? 0, keep = LEDGER_TAIL, now = Date.now()) {
  if (!Array.isArray(tail)) return null;
  if (records < limit) return tail; // fewer records than asked for: that is all of it
  const first = tail[0]?.id;
  if (!first || !Array.isArray(had)) return null;
  // From there on `had` must go as the tail goes, up to its own last one: an id that stands twice was joined at the wrong place.
  const end = had.length - 1;
  for (let i = end; i >= 0 && end - i < tail.length; i--) if (had[i]?.id === first && had[end].id === tail[end - i].id) return ledgerBound([...had.slice(0, i), ...tail], keep, now);
  return null;
}
/** The records `screen events --older-days` keeps whole however old (src/screen-helpers.ts MAIL_KINDS). */
const LEDGER_MAIL = new Set(["message.say", "approval.ask", "approval.decide"]);
/**
 * Events joined line by line held no more than a whole read does: the last `keep` whole, and before them as `screen events
 * --older-days` cuts them (eventsForScreen) a message or approval whole, another event of the last LEDGER_OLDER_DAYS days
 * as its time and kind only, an older one not at all.
 */
export function ledgerBound(list, keep = LEDGER_TAIL, now = Date.now()) {
  if (list.length <= keep) return list;
  const since = now - LEDGER_OLDER_DAYS * 86400000;
  const cut = list.length - keep, out = [];
  for (let i = 0; i < cut; i++) {
    const e = list[i];
    if (LEDGER_MAIL.has(e?.kind) && !e.brief) out.push(e);
    else if (Date.parse(String(e?.ts ?? "")) >= since) out.push(e.brief ? e : { id: e.id, ts: e.ts, kind: e.kind, type: "system", from: "", to: "all", text: "", task: null, brief: true });
  }
  for (let i = cut; i < list.length; i++) out.push(list[i]);
  return out;
}
// The lists that came from the live copy, which holds a project's newest log lines only: whether lines before them are left out.
const LIVE_PART = new WeakMap();
const WHOLE_READ = new WeakMap(); // a live part -> { base, all }, so the same list is given again
/**
 * Whether the live copy holds as many log lines of the project `p` as it ever does, so there may be older ones. Another machine's
 * lines have a read of their own, with its own limit; this machine's come with everyone's, so there all lines count (pagereads.js
 * chatReads).
 */
function liveLogCut(p) {
  const sd = liveToken(p.name), here = isLocalFleet(p.fleet), m = here ? LIVE.here : liveToken(String(p.fleet));
  let n = 0;
  const lim = liveChatLimit(p.name);
  for (const [k] of LIVE.values.entries("log")) { const at = liveSplitKey(k); if (at?.spacedock === sd && (here || at.machine === m) && ++n >= lim) return true; }
  return false;
}
/**
 * The last read of `slug` as a whole (task P30.SS2.SH1.T11): a part from the live copy gives the last whole read of the ledger
 * with the part's newer lines, or itself where nothing is left out of it; null when lines are, and none was read whole or the
 * read and the part do not meet: of 500 lines that came while the project was in view the part has 400 (P30.SS2.SH2.T8, 3b836ad6).
 */
function wholeRead(slug) {
  const last = LAST_EVENTS.get(slug), base = LEDGER_BASE.get(slug);
  if (!last || !LIVE_PART.has(last)) return last ?? null;
  if (!base) return LIVE_PART.get(last) ? null : last;
  let w = WHOLE_READ.get(last);
  if (w?.base !== base) {
    const ids = new Set(base.map((e) => e.id)), from = String(base.at(-1)?.ts ?? "");
    WHOLE_READ.set(last, (w = { base, all: !LIVE_PART.get(last) || last.some((e) => ids.has(e.id)) ? [...base, ...last.filter((e) => !ids.has(e.id) && String(e.ts) >= from)] : null }));
  }
  return w.all;
}
/** The messages of a project this window has read, as its own page lists them; null when it has not read them whole. Asks no program. */
const SHOWN_EVENTS = new WeakMap(); // the same list again for the same read, so what is made of it is kept
export function eventsRead(slug) {
  const all = wholeRead(slug);
  if (!all) return null;
  if (!SHOWN_EVENTS.has(all)) SHOWN_EVENTS.set(all, all.filter((e) => !e.brief));
  return SHOWN_EVENTS.get(all);
}
// The chat's records of a spacedock on this machine, read from its chat-only file (task P10.SS1.SH1.T176: the owner,
// 19 Dec 15:54, "chat window is empty AGAIN.. when are we going to have apermenant fix for this??"). fleetctl writes
// every message, approval and Ship report to `.fleet/ledger/chat.jsonl` as it writes the ledger, and keeps that file
// under 512 KiB (src/chat-log.ts), so the window reads it itself in one go: no fleetctl call, however big the ledger
// and however busy the machine. No such file yet (a fleetctl older than this, or nothing written since): the ledger,
// as loadEvents reads it. Another machine's copy: loadEvents (its snapshot).
export const CHAT_FILE = "chat.jsonl";
/** The records of the chat file of the copy at `path` on this machine, or null when there is none (or no read). */
export async function readChatFile(path) {
  if (!path) return null;
  const text = await readHere(`${slash(path)}/.fleet/ledger/${CHAT_FILE}`).catch(() => null);
  return typeof text === "string" ? mapLedgerEvents(jsonl(text)) : null;
}
/**
 * The folder of this machine's spacedock `slug`, read from the fleet home's `spacedocks.json` (src/fleet-home.ts) with
 * no fleetctl call: a window just started knows no spacedock yet (task P10.SS1.SH1.T176). null for another machine's
 * slug, or when it is not listed there.
 */
export async function localSpacedockPath(slug) {
  const { fleet, name } = parseSpacedockSlug(slug);
  if (!name || !isLocalFleet(fleet)) return null;
  const list = parse(await readHere(`${knownFleetHome() ?? fleetHome()}/spacedocks.json`).catch(() => null), []);
  const hit = arr(list).find((e) => e && e.name === name && typeof e.path === "string");
  return hit ? slash(hit.path) : null;
}
/**
 * Task P30.SS1.SH1.T91: this machine's copy of FleetCommand, where the conversation with the First Mate is kept, from the
 * fleet home's `spacedocks.json` with no fleetctl call (a window just started knows no spacedock yet): { name, path }, or
 * null when it is not listed there.
 */
export async function firstMateHomeCopy() {
  const known = knownFleetHome();
  const list = parse(await readHere(`${known ?? fleetHome()}/spacedocks.json`).catch(() => null), []);
  const hit = arr(list).find((e) => e && String(e.name).toLowerCase() === "fleetcommand" && typeof e.path === "string");
  return hit ? { name: String(hit.name), path: slash(hit.path), sure: known !== null } : null;
}
// The fleet home as fleetctl named it, now or for an earlier window (livestart.js remembers it); null while it is only guessed
// (task P30.SS1.SH1.T96: the guess listed another copy of FleetCommand, and its lines stood in the chat).
function knownFleetHome() {
  if (FH.dir) return FH.dir;
  try { const h = shared(COPY_HOME_KEY); if (typeof h === "string" && h) return h; } catch {}
  return null;
}
export async function loadChatEvents(slug) {
  if (!slug || demo() || isHerdrSlug(slug)) return loadEvents(slug);
  const sd = cachedSpacedock(slug);
  if (!sd?.path || !isLocalFleet(sd.fleet)) return loadEvents(slug);
  // Task P30.SS2.SH2.T8: read once for every caller, and only again when it can hold something new (heldLedgerRead).
  const got = await heldLedgerRead(`chat|${slug}`, sd.name, LAST_CHAT.has(slug), async () => {
    const all = await readChatFile(sd.path);
    LAST_CHAT.set(slug, all);
    return all;
  });
  const own = got === null ? LAST_CHAT.get(slug) : got;
  if (own) EVENTS_UNREAD.delete(slug); // read now: an earlier failure is over
  return own ?? loadEvents(slug);
}
// Firstmate projects and Herdr spaces have no team log; a message to one of their agents is typed into
// its terminal. What was sent from here (and why a send failed) is kept for this session so the chat shows it.
const LOCAL_CHAT = (globalThis.__fvLocalChat ??= {});
export function logLocalChat(slug, ev) {
  const list = (LOCAL_CHAT[slug] ??= []);
  const entry = { type: "message", from: "ty", ts: new Date().toISOString(), ...ev };
  list.push(entry);
  // One written earlier (kept before a restart of the window) goes back to its place: the list is oldest first.
  if (ev.ts && list.length > 1 && String(list.at(-2).ts) > String(entry.ts)) list.sort((a, b) => (String(a.ts) < String(b.ts) ? -1 : String(a.ts) > String(b.ts) ? 1 : 0));
  if (list.length > 200) list.splice(0, list.length - 200);
  return entry;
}
// A line to a First Mate shows in the chat the moment it is sent, marked `wait` until hc send returns
// (P1.SS2.SH1.T19: hc send to a First Mate in its turn was held until the turn ended, about 20 minutes once, and the
// chat showed nothing, so the owner sent it again and it arrived twice). The same line still waiting is not sent again.
// A line typed while the First Mate was working sits in its harness's queue: it still waits while `busy`.
export function waitingLine(key, text, busy = false) {
  const want = String(text ?? "").trim();
  return arr(LOCAL_CHAT[key]).find((e) => e.from === "ty" && (e.wait || (e.queued && busy)) && String(e.text ?? "").trim() === want) ?? null;
}
// Its terminal is in a turn now (the fleet-wide list, else the core's own list): what is typed waits for that turn.
export function firstMateBusy(address) {
  const a = String(address ?? "");
  if (!a) return false;
  const same = (x) => x && (String(x.address) === a || (x.machine && `${x.machine}/${x.address}` === a));
  const st = (t) => String(t?.status?.state ?? t?.status ?? t?.state ?? "");
  try { const t = (fleetTerminals() ?? []).find(same); if (t) return st(t) === "working"; } catch {}
  try { const t = (terminals() ?? []).find(same); if (t) return st(t) === "working"; } catch {}
  return false;
}
/** A line that no terminal has taken for this long is said to be not delivered yet. */
export const SEND_LIMIT_MS = 30000;
/**
 * Why a line is marked whose views went while it was typed into a terminal (mateline.js, ownerkeep.js takeOver). Nobody knows
 * whether it arrived, so it is never called "not delivered".
 */
export const UNSURE = "the window changed while it was typed. Look in its terminal; it is not typed again.";
export const unsureText = `May have arrived: ${UNSURE}`;
// The line under a sent First Mate line: waiting (queued for its turn), delivered, or not delivered.
export function sentLineState(e, now = Date.now(), busy = true) {
  if (e?.failed === UNSURE) return { kind: "failed", text: unsureText };
  // Task P10.SS1.SH1.T234: not shown as sent until the owner-input backup holds it; a line kept there is sent again
  // until it lands.
  if (e?.saving) return { kind: "waiting", text: "Saving…" };
  if (e?.failed) return { kind: "failed", text: e.input && !e.once ? `Not yet delivered, retrying: ${e.failed}` : `Not delivered: ${e.failed}` };
  // Task P30.SS1.SH1.T96: nothing was typed, and it is not lost.
  const whose = e?.once ? String(e.to) : String(e?.to ?? "").toLowerCase() === ORCHESTRATOR ? "the Orchestrator" : "the First Mate";
  if (e?.wait === "away") return { kind: "waiting", text: e.waitWhy ? `Not delivered yet · nothing typed: ${e.waitWhy}. It is kept, and goes in as soon as it can` : `Not delivered yet · ${whose} is not running. The line is kept, and it gets it when it is back` };
  if (e?.wait) {
    const age = now - new Date(e.ts).getTime();
    // Task P30.SS2.SH4.T7: the core holds a line while someone's own words stand unsent in that terminal. It is not sent a
    // second time meanwhile: both would arrive.
    if (e.wait !== "queued" && age > SEND_LIMIT_MS) return { kind: "failed", text: "Not delivered yet · its terminal has not taken the line. It is kept, and goes in as soon as the terminal takes it" };
    const held = e.wait === "queued" || age > 3000;
    return { kind: "waiting", text: held ? `Waiting · queued for ${whose}'s turn` : "Sending…" };
  }
  if (e?.delivered) {
    const said = e.queued && busy ? "Delivered · in its queue until the step it is on ends" : "Delivered";
    return { kind: "delivered", text: e.unkept ? `${said} · ${e.unkept}` : said };
  }
  return null;
}
// What was sent from here under `key` this session (a Herdr space's slug, or "fm:<name>" for a First Mate).
export const localChat = (key) => [...arr(LOCAL_CHAT[key])];
/** The one of them that carries the owner input `id` (ownerkeep.js), or null. */
export const localLine = (key, id) => arr(LOCAL_CHAT[key]).find((e) => e.input === id) ?? null;
// The First Mate's agent name: the watcher hands it a team message when the roster has no lead (src/supervisor.ts teamAnswerer).
export const FIRST_MATE = "first-mate";
// ------------------------------------------------------------ native handles kept across renders
// Bug B31 (task P2.SS1.SH1.T54): an InputState or ScrollHandle belongs to the view that was running when it was
// made, and is released when that view closes (a layout swap, a reload, the other layout's copy of the screen).
// Using it afterwards throws ("this input state has been released and can no longer be rendered"), which took
// the whole page down. A handle kept in module state can outlive its view, so check it before drawing or reusing
// it: a released handle throws on its first read. Returns the handle, or null when it is gone.
export function liveHandle(h) {
  if (!h) return null;
  try {
    if (typeof h.value === "function") h.value();
    else if (typeof h.offset === "function") h.offset();
    return h;
  } catch {
    return null;
  }
}
// ------------------------------------------------------------ background work (leak guards)
const JOBS = (globalThis.__fvJobs ??= {});
export function claimJob(key) {
  const tok = {};
  JOBS[key] = tok;
  return () => JOBS[key] === tok;
}
// Task P10.SS1.SH1.T223: a mod has no setTimeout (it is there, and throws "`setTimeout` is not available in the shell"), so
// work that waits outside any view (the Decisions page's check of an answer, made from the dialog) uses a timer a
// long-lived view lends: lendTimer(cx, alive) from the notifier's loop. Tests and Bun have setTimeout.
export function lendTimer(cx, alive) {
  // Task P30.SS1.SH1.T13: the work of no view (freeTask) waits in a queue; this view's own timer starts it, so it is this
  // long-lived view's work and never that of the view that asked (work started from a closing dialog never ran).
  // Its own queue; what a lender before it (a reload) left waiting moves here.
  const queue = [...(globalThis.__fvTimer?.queue?.splice(0) ?? [])];
  let pumping = false;
  if (typeof cx.timer?.every === "function") {
    try {
      cx.timer.every(100, (tcx) => {
        if (!alive()) return;
        const t = globalThis.__fvTimer;
        if (t) t.pumpedAt = Date.now();
        if (!queue.length) return;
        const c = tcx && typeof tcx.spawn === "function" ? tcx : cx;
        while (queue.length) {
          const job = queue.shift();
          if (job.started) continue; // freeTask's own time limit ran it while it moved here from a dropped view's queue
          job.started = true;
          c.spawn(async () => { try { job.resolve(await job.fn()); } catch (e) { job.reject(e); } }, { owner: null });
        }
      });
      pumping = true;
    } catch {}
  }
  globalThis.__fvTimer = { after: (ms, f) => cx.timer.after(ms, f), alive, queue: pumping ? queue : null, lentAt: Date.now() };
}
/**
 * Task P30.SS1.SH1.T13: runs `fn` as work of the long-lived view that lent its timer (lendTimer), and resolves with its
 * answer. Work started from a dialog is that dialog's and ends when it closes, whatever owner it is given: on the Mac the
 * first answer's "delivered" line, started as its dialog closed, never ran, and the next answer waited on it for ever.
 * With no timer lent (tests, or its view gone) `fn` runs as it is.
 */
export function freeTask(fn) {
  const t = globalThis.__fvTimer;
  // Queued only while the pump ticks (it ticks every 100 ms): when its ticks stopped (a test's stand-in timer that never
  // fires), the work runs as it is rather than wait for ever. Queued from the moment the timer is lent, before its first
  // tick (task P30.SS1.SH1.T133): at a layout switch, work begun one step after the new views was still the dropped views'
  // in the window, and no program or read it started was ever answered.
  if (!t?.queue || (t.alive && !t.alive()) || !(Date.now() - (t.pumpedAt ?? t.lentAt ?? -Infinity) < 1000)) return Promise.resolve().then(fn);
  return new Promise((resolve, reject) => {
    const job = { fn, resolve, reject, started: false };
    t.queue.push(job);
    // Where setTimeout runs (tests and Bun; never the window), a job the pump has not started within a second runs as it
    // is: a stand-in timer that ticked once and never again left a test's backup writes waiting for ever.
    try {
      setTimeout(() => {
        if (job.started) return;
        job.started = true;
        const i = t.queue.indexOf(job);
        if (i >= 0) t.queue.splice(i, 1);
        Promise.resolve().then(fn).then(resolve, reject);
      }, 1000);
    } catch {}
  });
}
/** Runs `fn` after `ms`. False when no timer could be had (nothing runs then). */
export function later(ms, fn) {
  const t = globalThis.__fvTimer;
  const wait = Math.max(1, Math.round(Number(ms) || 0));
  if (t && (!t.alive || t.alive())) {
    try { t.after(wait, () => { try { fn(); } catch {} }); return true; } catch {}
  }
  try { setTimeout(fn, wait); return true; } catch { return false; }
}
/** Waits `ms`; at once when no timer could be had. */
export const pause = (ms) => new Promise((resolve) => { if (!later(ms, resolve)) resolve(); });
// cx.timer.every that cancels itself once alive() turns false (or its owner's cx throws).
export function repeat(cx, ms, fn, alive) {
  let task = null;
  task = cx.timer.every(ms, (cx) => {
    if (alive && !alive()) { try { task?.cancel(); } catch {} return; }
    fn(cx);
  });
  return task;
}
// One folder watch on the fleet home shared by every view (instead of one pending watcher per view per build).
// The watch is recursive and the fleet home holds berths and logs that change all the time: only changes to
// the files the UI reads count, or a busy agent would reload every view several times a second.
const WATCH = (globalThis.__fvWatch ??= { p: null });
// A mod reload (an upgrade) keeps these stores on globalThis, but a call the old copy was waiting on never answers
// this copy: every refresh still marked running is dropped, or each read after it waits for ever (task 166: the
// Commission form stayed on "Working…" after the spacedock was made, and screens stopped refreshing).
export function dropOldRuns() {
  SLOTS.held.clear(); SLOTS.queue.length = 0;
  dropAskedRuns();
}
/** How long a program whose answer no one gets any more still counts as running (ms): most take under a second. */
const ENDING_MS = 3000;
/**
 * Task P30.SS1.SH1.T62: the same without the programs still queued, which start for whoever asked. A layout switch drops views
 * as an upgrade does: the window opens in one layout and goes to LCARS, and the program the first views had started ("fleet
 * home") never answered. The LCARS views' same question was merged into it, so after a restart the live copy never started,
 * Plan said "Reading this page…" and the chat had no project.
 */
export function dropAskedRuns() {
  for (const e of [ST.fleet, ST.snaps, ST.secrets, ...ST.sd.values()]) if (e?.p) { e.p = null; e.fresh = true; }
  FB.p = null; FB.at = 0;
  FH.p = FH.dir ? Promise.resolve() : null;
  WATCH.p = null;
  // The old copy's programs are never answered here either: their slots, their queued starts and the reads
  // merged into them would hold every later call until their time limit (task 166: the second Commission
  // after an upgrade waited on a `screen fleet` no program was running for). One may still run for a moment, and counts so long.
  for (const [tok, until] of SLOTS.held) SLOTS.held.set(tok, Math.min(until, Date.now() + ENDING_MS));
  SLOTS.same.clear();
  RC.flight.clear();
}
// Task P30.SS2.SH2.T7: what new views ask in the first moments after a layout switch (seen up to 160 ms after it) never answers,
// and a timer begun beside it never fires, one with owner null either: 10 of 10 switches left 2 to 9 such reads. So a program,
// a file call, a folder watch or the live store's connection asked then starts CALL_HOLD_MS later.
export const CALL_HOLD_MS = 400;
const HOLD = (globalThis.__fvHold ??= { until: 0, p: null, go: null });
function holdCalls() {
  const until = (HOLD.until = Date.now() + CALL_HOLD_MS);
  HOLD.p ??= new Promise((go) => { HOLD.go = go; });
  try { setTimeout(() => endHold(until), CALL_HOLD_MS); } catch {} // tests and Bun; in the window the new status bar's timer ends it
}
function endHold(until) {
  if (!HOLD.p || until !== HOLD.until) return; // another switch came: its own timer ends the wait
  const go = HOLD.go;
  HOLD.p = HOLD.go = null;
  go();
}
/** The new status bar lends the timer that ends the hold: one begun in a view's init does fire. */
export function lendHoldTimer(cx) {
  const until = HOLD.until;
  if (HOLD.p) cx.timer.after(CALL_HOLD_MS, () => endHold(until), { owner: null });
}
// The first call after the time ends the hold too, so nothing waits on a timer that was lost.
export function held(call) {
  if (HOLD.p && Date.now() >= HOLD.until) endHold(HOLD.until);
  return HOLD.p ? HOLD.p.then(call) : call();
}
export function exec(...a) { return held(() => execNow(...a)); }
export function readTextFile(...a) { return held(() => readTextNow(...a)); }
export function writeTextFile(...a) { return held(() => writeTextNow(...a)); }
function hc(...a) { return held(() => hcNow(...a)); }
function watchFolder(...a) { return held(() => watchFolderNow(...a)); }
// The parts both layouts have, once each, and the one the LCARS layout begins with: a part begun again is another set of views.
const PARTS = new Set(["lcars-top", "lights", "sidebar", "header", "view", "tabs", "chat", "status"]);
const BEGUN = (globalThis.__fvPartsBegun ??= new Set());
/**
 * Called as each view begins, before it reads: the first of a new set of views forgets what the set before it had asked.
 * Herdr begins a layout's views in no fixed order (task P30.SS2.SH2.T7): an "lcars-top" that came after others of its own set
 * wiped them from the list, and the switch back to the standard look was then not seen, by 3 of 8 windows.
 */
export function viewBegins(role) {
  if (!PARTS.has(role)) return;
  const again = BEGUN.has(role);
  const holding = HOLD.p && Date.now() < HOLD.until; // the set it belongs to began a moment ago
  if (again || (role === "lcars-top" && BEGUN.size && !holding)) {
    if (again || BEGUN.size >= PARTS.size - 1) BEGUN.clear(); // fewer: they may be of its own set, so they stay listed
    dropAskedRuns(); holdCalls();
  }
  BEGUN.add(role);
}
if ((globalThis.__fvRun = (globalThis.__fvRun ?? 0) + 1) > 1) dropOldRuns();
export function herdrRelevant(paths) {
  const root = fleetHome().toLowerCase();
  for (const raw of paths ?? []) {
    const p = slash(raw).toLowerCase();
    if (p === root || !p.startsWith(`${root}/`)) return true;
    const parts = p.slice(root.length + 1).split("/");
    const data = (n) => /\.(json|jsonl|md)$/.test(n) && !/^activity-cache|\.tmp$/.test(n);
    if (parts.length === 1) { if (data(parts[0])) return true; continue; } // secrets.json, spacedocks.json, locks.json, mailbox.json…
    if (parts[0] !== "screen" || parts[1] !== "projects") continue; // editor/, nvim/, logs…
    if (parts.length === 3) return true; // a project folder added or removed
    if (parts.length === 4 && data(parts[3])) return true; // status.json, nudges.json…
    if (parts[3] === "handoff" && parts.length <= 5) return true;
  }
  return false;
}
function herdrChanged() {
  if (!WATCH.p) {
    WATCH.p = (async () => { await primeFleetHome(); for (;;) { const paths = await watchFolder(fleetHome()); if (herdrRelevant(paths)) return paths; } })()
      .finally(() => { WATCH.p = null; });
  }
  return WATCH.p;
}
// A hidden app window (not the active one) reads nothing on screen timers.
export function windowHidden() { try { return herdrApp.window?.().active === false; } catch { return false; } }
// Task P30.SS1.SH1.T33: an endless pulse (`loop`) redraws the whole window about 30 times a second while it is drawn. A
// FleetCommand Linux container has no graphics card, so one pulse there costs about a core, seen or not: its window draws
// them still. The mark is the keeper the containers' images install (src/container-self.ts). Kept in the window's shared
// values, so the first frame after a restart knows, and every view draws again when it changes.
const CONTAINER_KEEPER = "/usr/local/bin/fleet-install";
/** Whether endless pulses run in this window: `.when(moving(), (e) => e.loop(...))`. */
export const moving = () => shared("mp.still") !== true;
export async function findStill() {
  // The file alone decides: at a cold start the window does not say its platform yet.
  const still = Boolean(await readTextFile(CONTAINER_KEEPER).catch(() => null));
  if (still !== !moving()) setShared("mp.still", still);
}
// Decides, for one timer, whether this tick should read: while the window is hidden at most every
// `hiddenEvery` ms (0 = never); otherwise every tick while answers keep changing and, after three quiet
// reads in a row, every 2x, 4x, then 8x the base interval. An event (`woke`) or a changed answer ends the quiet.
export function idleGate(every, hiddenEvery = 0, now = () => Date.now()) {
  let seen = RC.changed, quiet = 0, lastRun = now(); // a timer made now first reads at its first interval
  const gate = () => {
    const t = now();
    if (RC.changed !== seen) { seen = RC.changed; quiet = 0; }
    const hidden = windowHidden();
    if (hidden && !hiddenEvery) return false; // a hidden window reads nothing
    const wait = hidden ? hiddenEvery : every * Math.min(8, 2 ** Math.floor(quiet / 3)) * 0.9;
    if (t - lastRun < wait) return false;
    lastRun = t;
    quiet++;
    return true;
  };
  gate.woke = () => { quiet = 0; seen = RC.changed; };
  gate.due = () => { lastRun = -Infinity; }; // the first read was skipped: the next tick reads
  return gate;
}
// Reload now, every `every` ms (backing off while nothing changes) and after changes under the fleet home
// (a burst of writes = one reload). `key` names the view (one per window): a newer build's view supersedes
// the old one's loops. `shown()` false = a hidden screen reads nothing.
// A reload that returns a Task (cx.spawn) is not started again while the previous one still runs.
const COPY_WATCH = (globalThis.__fvCopyWatch ??= new Set());
/** Task P30.SS1.SH1.T13: the local copy changed; every screen's reader (watchData) reads it again at once. */
export function copyChanged() {
  RC.changed++;
  for (const w of [...COPY_WATCH]) { try { w(); } catch {} }
}
/**
 * The made-up data on or off (the tour, the palette). The side list is read again at once: nothing told it, and the tour stood
 * beside the owner's own projects until its next timer (task P30.SS2.SH2.T1).
 */
export function setDemo(on) {
  setShared("mp.demo", Boolean(on));
  for (const w of [...COPY_WATCH]) if (w.key === "sidebar") { try { w(true); } catch {} }
}
/**
 * Task P30.SS1.SH1.T64: the projects and machines a screen last read, kept for the window's life. A switch of the look makes every
 * screen anew: the side panel then listed no project and the bar said "No project" until its own first read came through.
 */
const LISTS = (globalThis.__fvLists ??= {});
/** `sure`: read with every value in. A read made meanwhile counts only when it lists no less than the one kept. */
export function keepLists(lists, sure = true) {
  if (demo()) return;
  for (const [k, list] of Object.entries(lists)) if (sure || (list.length && list.length >= (LISTS[k]?.length ?? 0))) LISTS[k] = list;
}
export const keptLists = () => (demo() ? {} : LISTS);
/** A screen's first read that has not ended after this long is made again: what it asked while the views changed may be lost. */
export const FIRST_AGAIN_MS = 6000;
export function watchData(cx, reload, every = 4000, key = null, shown = null) {
  primeFleetHome();
  // A loop ends when a newer build of the mod loads (it would race the new one), not when another copy of
  // the same screen starts: the fleet-view and LCARS layouts each keep their own copy of a screen alive, and
  // the copy started last took every other copy's loop, so the LCARS status bar kept "0 agents" (task 154).
  // Reads come from the shared store, so a second copy starts no program.
  const alive = isCurrentBuild;
  let last = null, lastAt = 0;
  // Plan task 157: a reload reads the store, which starts no program while the window is hidden, so a
  // hidden window still reloads (every 30 s) from what the store has; a screen made while hidden loads at once.
  const gate = idleGate(every, Math.max(every, 30000));
  const go = (cx) => {
    if (shown && !shown()) return; // a hidden screen reads nothing (plan task 152)
    if (last && typeof last.is_done === "function" && !last.is_done() && Date.now() - lastAt < 60000) return;
    lastAt = Date.now();
    last = reload(cx);
  };
  if (!shown || shown()) {
    gate(); go(cx);
    const first = last;
    try {
      cx.timer.after(FIRST_AGAIN_MS, (cx) => {
        if (!alive() || last !== first || typeof first?.is_done !== "function" || first.is_done()) return;
        last = null;
        go(cx);
      });
    } catch {}
  } else gate.due();
  repeat(cx, every, (cx) => { if (!shown || shown()) { if (gate()) go(cx); } }, alive);
  // Task P30.SS1.SH1.T13: the local copy changed (a fill, or the spacedocks built from it): read it again now. A screen
  // that read before the first build otherwise kept an empty list until its timer, backed off to minutes, came round.
  // It only wakes this screen's own loop below: the reload runs in that loop's task. Run here, it ran with this view's cx
  // inside the fill's job, and Herdr then reloaded the whole mod about 7 s after the first store read (every view of the
  // first copy said "Updating…" for good).
  let poke = null, pending = false, copied = false; // a wake before the loop waits is kept, not lost
  let hurry = false, rush = null; // woken with `now`: it waits neither for the pause between two reads nor for one still running
  const wake = function wake(now) { if (!alive()) { COPY_WATCH.delete(wake); return; } if (shown && !shown()) return; copied = true; if (now === true) { hurry = true; rush?.(); } const p = poke; poke = null; if (p) p(); else pending = true; };
  wake.key = key;
  COPY_WATCH.add(wake);
  cx.spawn(async (cx) => {
    let at = 0;
    for (;;) {
      const woke = pending ? Promise.resolve() : new Promise((resolve) => { poke = resolve; });
      pending = false;
      try { await Promise.race([herdrChanged(), woke]); } catch { await cx.sleep(10000); if (!alive()) return; continue; }
      if (!alive()) return;
      if (!hurry) await Promise.race([cx.sleep(copied && !(LIVE.state?.polling && LIVE.pages?.planReading?.()) ? Math.max(50, 500 - (Date.now() - at)) : Math.max(300, 1500 - (Date.now() - at))), new Promise((resolve) => { rush = resolve; })]);
      if (!alive()) return;
      // A reload still running read the copy as it was: the change waits for it, or go() below would drop it (the side
      // panel then listed no agents until its timer, backed off to minutes).
      while (!hurry && last && typeof last.is_done === "function" && !last.is_done() && Date.now() - lastAt < 60000) {
        await cx.sleep(200);
        if (!alive()) return;
      }
      if (hurry) last = null; // what the one still running finds is of the other data, and the side list drops it
      hurry = false;
      at = Date.now();
      // Task P30.SS1.SH1.T74: the owner reads this window while he types in another. What came into the copy is in memory, so it
      // is drawn then too; the answers of programs are kept, so none is started for it.
      const paused = refreshPaused(), own = copied; copied = false;
      if (paused && (!own || otherLayout())) continue;
      if (!paused) dropReads();
      gate.woke();
      go(cx);
    }
  });
}

// ------------------------------------------------------------ agents in Herdr
// A project's agents by name, indexed once per list, as taskIndexOf does: a scan of the whole list for every agent made each
// agent's step grow with the project (task P30.SS1.SH1.T13, message 24).
const BY_NAME = new WeakMap();
function agentsNamed(list, name) {
  if (!Array.isArray(list)) return [];
  let I = BY_NAME.get(list);
  if (!I || I.n !== list.length) {
    I = { n: list.length, m: new Map() };
    for (const x of list) if (x) pushTo(I.m, x.name, x);
    BY_NAME.set(list, I);
  }
  return I.m.get(name) ?? [];
}
/**
 * Whether the terminal now at a dispatched agent's address is another program's. An address is used again when the terminal
 * core starts anew: the Mac's agent of an ended Task held "t1" for days, and whatever ran in t1 made it "Working" (task
 * P30.SS1.SH1.T13). A terminal dispatch started has its Task and its agent's name; one with neither is a shell somebody opened.
 */
export function othersTerminal(x, agent) {
  if (!x || !agent?.task) return false;
  const task = x.labels?.["fleet.task"];
  if (task) return String(task) !== String(agent.task);
  return String(x.name ?? "") !== String(agent.name);
}
// ix: a liveIndex() shared by the lookups of one render (a view that looks up many agents builds it once).
export function liveAgent(project, name, ix = turnIndex()) {
  if (!project) return null;
  if (demo()) return DEMO_LIVE[name] && project.slug === DEMO_PROJECT.slug ? { address: `demo-${name}`, status: DEMO_LIVE[name] } : null;
  const byTerm = agentsNamed(project.agents, name).find((x) => x.term);
  if (byTerm) return terminalLive(byTerm.term, ix);
  if (project.fm) {
    const ag = (project.agents ?? []).find((x) => x.name === name);
    const mach = ag?.machine ?? project.fmMachine ?? null;
    if (!ag) return null;
    const inWindow = ag.address ? ix.agentsAt(ag.address).find((a) => (ix.spaceById(a.space)?.machine ?? null) === mach) : null;
    if (inWindow) return inWindow;
    const pool = FM.remoteLive ?? {};
    let live = ag.address ? pool[mach ? `${mach}/${ag.address}` : ag.address] : null;
    // firstmate's list can lag a restart: a terminal there that carries another worker's name is not this one,
    // and the worker is found by its name on its machine.
    if (live?.name && live.name !== ag.name && (FM.names ?? new Set()).has(live.name)) live = null;
    if (!live) live = Object.values(pool).find((x) => x.name === ag.name && machOfAddr(x.address) === (mach ?? null)) ?? null;
    return live ? { address: live.address, status: hcStatus(live), name: live.name, app: live.agent, remote: true, machine: mach } : null;
  }
  if (project.herdr) return ix.agentInTab(project.space, name) ?? null;
  // A dispatched Commander is known by its terminal: its tab is named after its Task, not after it.
  const known = agentsNamed(project.agents, name)[0];
  const mach = addrMachine(known?.address) ?? projectMachine(project);
  if (isAway(mach, ix)) return null; // nothing says it still runs (task P30.SS1.SH1.T63)
  let held;
  try { held = known?.address ? ix.terminalAt(known.address) : undefined; } catch { held = undefined; }
  // An agent dispatched or resumed since its project was read last has another terminal: the one labelled with its Task.
  if (known?.task && (!held || othersTerminal(held, known))) {
    try { const x = ix.terminalOfTask(mach, project.name, String(known.task).replace(/@.*$/, "")); if (x) return coreLive(x, ix); } catch {}
  }
  if (held && isLabelled(held) && noAgent(terminalState(held))) return null;
  if (known?.address && !othersTerminal(held, known)) {
    const w = ix.agentAt(known.address);
    if (w) return w;
    // Plan task 156: the window's agents() lists only terminals that reported a status, so a Commander that is
    // still starting was drawn in the Mothball Yard as "no terminal". The core's list knows it: live, starting.
    const x = held;
    if (x && String(x.state ?? "live") === "live") {
      const addr = String(x.address);
      return { address: addr, status: x.status ? hcStatus({ status: x.status, agent: x.agent }) : "idle",
        name: x.name ?? known.name, app: x.agent ?? null, remote: addr.includes("/"), machine: addr.includes("/") ? addr.split("/")[0] : null, starting: !x.status };
    }
  }
  const own = ix.agentInNamedTab(project.name, name, projectMachine(project));
  if (own) return own;
  // An agent started from the New Agent form with no prompt waits at its prompt and has reported no status yet, so
  // agents() does not list it and it was drawn stopped ("no terminal") while its terminal ran. Its named tab in the
  // spacedock's space still holds the terminal: live, idle.
  try {
    const sp = ix.spaceNamed(project.name, projectMachine(project));
    const tab = arr(sp?.tabs).find((x) => x.named && x.name === name);
    const pane = tab ? ix.paneInTab(tab.id) : null;
    if (pane) {
      const addr = String(pane.terminal);
      return { address: addr, pane: pane.pane, space: sp.id, space_name: sp.name, tab: tab.id, tab_name: tab.name, status: "idle", app: pane.app ?? null,
        title: pane.title, remote: addr.includes("/"), machine: sp.machine ?? null, starting: true };
    }
  } catch {}
  // Task P26.SS4.SH1.T1: no terminal of the window's holds it. A project drawn from the live values carries each agent's
  // state as the store holds it (the watcher's live status, else a report from the last half hour): that stands, but not
  // for a machine whose terminals this window's core lists itself: that value is up to five minutes old (P30.SS1.SH1.T63).
  const lv = project.liveAgents?.[name];
  if (lv?.status && !coreCovers(mach, ix) && Date.now() - (signAt(lv) ?? 0) < SIGN_MS)
    return { address: lv.address ?? `live:${name}`, status: lv.status, name, app: null, remote: !isLocalFleet(lv.fleet), machine: null, starting: false };
  return null;
}
// A terminal's state as the terminal manager reports it. A job started as a shell reports no agent status at all;
// while it is live it is running its job, so it counts as working.
const SHELL_RE = /(^|[\\/])(zsh|bash|sh|dash|ksh|fish|nu|pwsh|(?:power)?shell|cmd)(\.exe)?$/i;
export function hcStatus(t) {
  const s = String(t?.status ?? "");
  if (s && s !== "unknown") return s;
  return SHELL_RE.test(String(t?.agent ?? "")) ? "working" : "idle";
}
// When the machine that put this status last said it is there: its watcher's last pass, as this window's copy of the store has
// it. The status itself carries only the time it changed.
const signAt = (lv) => lv?.seenAt ?? (Date.parse(String(LIVE.values.get("fleet", `${isLocalFleet(lv?.fleet) ? LIVE.here : liveToken(String(lv.fleet))}._.machine`)?.watcher?.lastPassAt ?? "")) || null);
/** What the store last held of an agent, when that is too old to say it runs: { status, at }, else null (task P30.SS1.SH1.T63). */
function oldSign(p, a) {
  const lv = demo() ? null : p?.liveAgents?.[a?.name];
  return lv?.status ? { status: lv.status, at: signAt(lv) } : null;
}
// Which machine an agent runs on, shown next to it everywhere ("Mac", "PC", "Linux", or the machine's first word).
export function agentMachine(p, a, live, ix = turnIndex()) {
  let m = live?.machine ?? null;
  if (!m && live?.address && String(live.address).includes("/")) m = String(live.address).split("/")[0];
  if (!m && live?.space) { try { m = ix.spaceById(live.space)?.machine ?? null; } catch {} }
  if (!m) m = a?.machine ?? p?.fmMachine ?? null;
  if (!m && p?.herdr && p.space) { try { m = ix.spaceById(p.space)?.machine ?? null; } catch {} }
  // Task P10.SS1.SH1.T107: an agent of another machine's project with no terminal and no machine of its own (a
  // stood-down first-mate of a PC project) is on that project's machine. Left null it read as the viewing machine,
  // so the Mac drew the PC's first-mates as "Mac" and the ROG drew them as "ROG".
  if (!m && p?.local === false && p.fleet && !isLocalFleet(p.fleet)) m = p.fleet;
  return m || null;
}
// Compact label for hierarchical Commander names ("cmd-p1.ss2.sh1.t18" -> "cmd-p1…t18") in narrow rows where
// right-truncation makes every Commander in a sprint identical ("cmd-p1.ss2.sh..."). Full name stays in tooltips
// and wide tables (P1.SS2.SH1.T18).
// Task P30.SS2.SH4.T5: the short id in full, as the chat strip writes it ("cmd-p28.ss1.sh1.t2" -> "P28.1.1 T2"). The
// label was "cmd-p28…t2": the Space Station and the Ship were lost, so P28.SS1.SH1.T2 and P28.SS2.SH1.T2 read the same.
// It is as short as the old one (the level letters go, the numbers stay).
export function shortAgentName(name) {
  const s = String(name ?? "");
  const m = /^cmd-p(\d+)\.ss(\d+)\.sh(\d+)\.t(\d+)(@.*)?$/i.exec(s);
  if (m) return `P${m[1]}.${m[2]}.${m[3]} T${m[4]}`;
  const old = /^(cmd-[a-z0-9]+)\.(?:ss\d+\.)?(?:sh\d+\.)([a-z0-9]+)$/i.exec(s);
  return old ? `${old[1]}…${old[2]}` : s;
}
// This computer (no machine) is named by its own system: "PC" only on Windows (task 154: a Mac called itself PC).
export const thisMachineShort = (os = hostOs()) => (os === "windows" ? "PC" : os === "macos" ? "Mac" : "Linux");
// A machine known by any of its names gets one tag in every window (task P2.SS1.SH1.T73). The ROG laptop is "rog" to
// the other machines and its host name to itself; each fc-* container is named by its distribution.
function knownMachine(name) {
  const n = String(name ?? "").toLowerCase().replace(/\.local$/, "");
  if (/(^|[-_.])rog([-_.]|$)/.test(n) || n === "laptop-tp0nnl4l") return "ROG";
  if (n === "prince-desktop" || n === "windows") return "PC"; // "windows"/"macos": the Sector names machines give themselves
  if (n === "macos") return "Mac";
  const box = /^fc-(.+)$/.exec(n);
  if (box) return box[1].split("-").map((w, i) => (i ? w : w[0].toUpperCase() + w.slice(1))).join(" ");
  return null;
}
// What this computer calls itself (`sector here`): its set name and its host name.
const hereNames = () => { const h = HERE.m ?? ST.fleet?.val?.here; return [h?.name, h?.host]; };
// Task P10.SS1.SH1.T104: a machine's own name ("LAPTOP-TP0NNL4L") wins over the generic name the Sector gives it
// ("windows"): `sector here` on the ROG answers { name: "windows", host: "LAPTOP-TP0NNL4L" }, and "windows" is the
// PC's tag, so the ROG's Spend page said "PC not counted" for itself where every other machine said "ROG".
const GENERIC_HERE = new Set(["windows", "macos", "linux"]);
const isGenericHere = (n) => GENERIC_HERE.has(String(n ?? "").toLowerCase());
export function machineShort(m, os = hostOs(), here = hereNames()) {
  if (!m || isLocalFleet(m)) {
    const own = here.filter((n) => n && !isGenericHere(n)), generic = here.filter(isGenericHere);
    return [...own, ...generic].map(knownMachine).find(Boolean) ?? thisMachineShort(os);
  }
  return knownMachine(m) ?? (/mac/i.test(m) ? "Mac" : /(^|[-_.])pc([-_.]|$)/i.test(m) ? "PC" : (/^[^-_.]+[-_]\d+(?=[-_.]|$)/.exec(m) ?? String(m).split(/[-_.]/))[0]); // box-1 and box-2 are two machines, not two of "box"
}
export function machineChip(t, m, size = 10, name) {
  const tag = machineShort(m);
  const bg = tag === "Mac" ? "#3b4a63" : tag === "ROG" ? "#6a3440" : "#3d5345";
  return div().flex_none().px(4).rounded(3).text_size(size).font_medium().bg(bg).text_color("#e8edf3").child(name ?? tag);
}
// A model id as people say it: "claude-opus-5-5-high" -> "Opus 5.5", "gemini-4-neon-high" -> "Gemini 4 Neon".
// A local model keeps its own name, without the route's prefixes.
export function modelName(id) {
  const raw = String(id ?? "").trim();
  if (!raw) return "";
  if (/(^|\/)(omlx|ollama|lmstudio|local|fleet_local|omniroute)\//i.test(raw)) return raw.split("/").pop();
  const s = raw.split("/").pop().replace(/\[[^\]]*\]$/, "").replace(/-\d{8}$/, "").replace(/-(minimal|low|medium|high|xhigh|max|thinking)$/i, "");
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  const claude = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+(?:[-.]\d+)?))?$/i.exec(s);
  if (claude) return [cap(claude[1].toLowerCase()), claude[2]?.replace("-", ".")].filter(Boolean).join(" ");
  if (/^gemini-/i.test(s)) return s.split("-").map(cap).join(" ");
  if (/^gpt-/i.test(s)) return ["GPT", ...s.split("-").slice(1).map(cap)].join(" ");
  return s;
}
const HARNESS_TAGS = {
  "claude-code": ["Claude Code", "CC", "#8a4f36"], claude: ["Claude Code", "CC", "#8a4f36"],
  antigravity: ["Antigravity", "AG", "#35598c"], agy: ["Antigravity", "AG", "#35598c"],
  codex: ["Codex", "Codex", "#2f6b57"], opencode: ["OpenCode", "OpenCode", "#5b4a80"], gemini: ["Gemini CLI", "Gemini", "#5d4f7d"],
};
// The harness and model of an agent: { harness, short, color, model, route }; null for a terminal that is no agent
// harness. `rec` is a terminal record or agent row: { harness | class | app, model, route }.
export function harnessTags(rec) {
  const norm = (x) => String(x ?? "").trim().toLowerCase().replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "");
  const key = [rec?.harness, rec?.class, rec?.app].map(norm).find((x) => HARNESS_TAGS[x]);
  if (!key) return null;
  let [harness, short, color] = HARNESS_TAGS[key];
  const id = String(rec?.model ?? "");
  if (rec?.route === "local" || /^fleet_local\//i.test(id)) { harness += " · local"; short += " local"; }
  else if (rec?.route === "starfleet" || /^(starfleet|omniroute)\//i.test(id)) { harness += " · OmniRoute"; short += " OmniRoute"; }
  return { harness, short, color, model: modelName(id) || "default model", id };
}
const BY_ADDRESS = new WeakMap();
// What fleetctl read about the terminal at `address` (every machine's, `screen fleet`), or null.
function terminalRecord(address) {
  const list = fleetTerminals();
  if (!list || !address) return null;
  let m = BY_ADDRESS.get(list);
  if (!m) BY_ADDRESS.set(list, (m = new Map(list.map((x) => [String(x?.address), x]))));
  return m.get(String(address)) ?? null;
}
export function agentTags(a, live, ix) {
  const rec = terminalRecord(live?.address ?? a?.address ?? a?.term?.address) ?? a?.term;
  const own = terminalModel(live?.address ?? a?.address ?? a?.term?.address, ix);
  if (rec) return harnessTags({ harness: rec.harness ?? a?.class ?? rec.app, model: own ?? rec.model ?? a?.model, route: rec.route ?? a?.route });
  if (a) return harnessTags({ class: a.class, app: a.herdr ? a.app : null, model: own ?? a.model, route: a.route });
  return harnessTags({ app: live?.app, model: own });
}
// The model the agent's terminal was started with, read as `fleetctl agent ls` reads it (src/agent-model.ts modelOf), from the
// window's own list of every machine's terminals: with the live store `screen fleet` names none (task P32.SS1.SH2.T51).
export function terminalModel(address, ix = turnIndex()) {
  if (!address) return null;
  let t = null;
  try { t = ix.terminalAt(address); } catch {}
  if (!t) return null;
  const label = t.labels?.["fleet.model"];
  if (label) return label;
  for (const argv of [t.argv, t.foreground?.argv]) {
    const l = arr(argv);
    const i = l.findIndex((x) => x === "--model" || String(x).startsWith("--model="));
    const m = i < 0 ? null : l[i] === "--model" ? l[i + 1] : l[i].slice("--model=".length);
    if (m) return m;
  }
  return null;
}
// The two chips beside the machine's: harness (coloured) and model. `compact` (narrow rows): one chip, short words.
export function tagChips(t, tags, { size = 10, compact = false } = {}) {
  const row = h_flex().flex_none().gap(3).items_center();
  if (!tags) return row;
  const chip = (text, bg, color) => div().flex_none().px(4).rounded(3).text_size(size).font_medium().bg(bg).text_color(color).child(text);
  const model = tags.model === "default model" ? "" : tags.model;
  if (compact) return row.child(chip([tags.short, model].filter(Boolean).join(" · "), tags.color, "#e8edf3"));
  return row.child(chip(tags.harness, tags.color, "#e8edf3")).when(Boolean(model), (el) => el.child(chip(model, t.raised, t.foreground)));
}
// The address hc understands for a live agent ("t7" here, "<machine>/t7" on another machine).
export function hcAddress(project, name, live) {
  if (!live?.address) return null;
  const addr = String(live.address);
  if (live.remote || addr.includes("/")) return addr;
  const ag = (project?.agents ?? []).find((x) => x.name === name);
  let mach = null;
  try { mach = spaces().find((s) => s.id === live.space)?.machine ?? null; } catch {}
  mach = mach ?? ag?.machine ?? project?.fmMachine ?? null;
  return mach ? `${mach}/${addr}` : addr;
}
// Task P30.SS1.SH1.T96: the terminals found to hold no agent though the window's lists still show one (a shell in which it
// has ended keeps its last status). Until a later look finds an agent there, no First Mate runs in them.
const NO_AGENT_AT = (globalThis.__fvNoAgentAt ??= new Set());
/** Whether the last look at the terminal `address` found no agent in it. */
export const foundEmpty = (address) => NO_AGENT_AT.has(String(address ?? ""));
/**
 * Task P30.SS1.SH1.T96: whether an agent runs in the terminal `addr` now and can take a line: { here: true, status } or
 * { here: false, why, gone }. Asked before anything of the owner is typed there: on 25 Dec three of his lines were typed into
 * the bare shell that stood where the First Mate had been. `gone`: no agent is there; without it, it starts or it cannot be
 * told, and then nothing is typed either. Read from the core itself; its list in this window is only for when that fails.
 */
export async function agentInTerminal(addr) {
  const at = String(addr);
  const say = (r) => { if (r.here) NO_AGENT_AT.delete(at); else if (r.gone) NO_AGENT_AT.add(at); return r; };
  let t = null, live = null;
  try {
    const r = await hc(["get", "--json", at]);
    if (r.code === 0) t = JSON.parse(r.stdout || "null");
    if (!t?.address) t = null; else live = String(t.status?.state ?? "") || null;
  } catch {}
  if (!t) { try { t = (terminals() ?? []).find((x) => String(x?.address) === at) ?? null; } catch {} }
  if (!t) return say({ here: false, gone: true, why: "its terminal is gone" });
  const state = terminalState(t);
  if (state === "exited") return say({ here: false, gone: true, why: "its program has ended" });
  if (state === "lost") return say({ here: false, gone: true, why: "only a shell is left in its terminal" });
  if (state === "starting" && isLabelled(t)) return say({ here: false, gone: false, why: "it is still starting" });
  // An agent started by hand inside a shell: the core names the shell whether it runs or has ended. Its machine looks at
  // the programs in that shell (src/agent-here.ts).
  if (promptShell(t.argv) && (!t.foreground || promptShell(t.foreground.argv))) {
    const i = at.indexOf("/");
    const r = await fleetctlUrgent(i > 0 ? at.slice(0, i) : "local", ["screen", "agent-here", at.slice(i + 1)], { write: false, timeout: 20000 }).catch(() => null);
    const said = r?.ok ? parse(r.out, null) : null;
    if (typeof said?.here !== "boolean") return say({ here: false, gone: false, why: `it cannot be told whether it runs (${plainWords(r?.err) || "fleetctl did not answer"})` });
    if (!said.here) return say({ here: false, gone: /only a shell|has ended/.test(String(said.why)), why: String(said.why) });
  }
  return say({ here: true, status: live });
}
const plainWords = (e) => String(e ?? "").split(/\r?\n/)[0].trim().slice(0, 160);
// Typing to and stopping an agent's terminal.
export async function sendToAgent(project, name, live, text) {
  const addr = hcAddress(project, name, live);
  if (!addr) return `${name} has no live terminal to type into.`;
  const at = await agentInTerminal(addr);
  if (!at.here) return `${name} does not run there now: ${at.why}. Nothing was typed`;
  try {
    const r = await hc(["send", addr, String(text)]);
    return r.code === 0 ? null : (r.stderr || r.stdout || `hc send exited ${r.code}`).trim();
  } catch (e) { return String(e?.message ?? e); }
}
// A line for a First Mate: { err, queued }. queued: hc send typed it while the First Mate was still in its turn, so
// its harness holds it until the step it is on ends (P1.SS2.SH1.T19).
// Task P30.SS1.SH1.T96: typed only while the First Mate runs there, and { err: null } only when it has the line: `away` says
// that none runs (or none is ready yet), so nothing was typed.
export async function sendToFirstMate(f, text, typing = () => {}) {
  const addr = hcAddress(null, f.name, { address: f.address, remote: Boolean(f.machine) });
  if (!addr) return { err: `${f.name} has no live terminal to type into.`, queued: false, away: true, gone: true };
  try {
    for (let i = 0; ; i++) {
      const at = await agentInTerminal(addr);
      if (!at.here) return { err: at.why, queued: false, away: true, gone: at.gone };
      typing(); // it runs: from here the line is on its way
      // The core itself refuses the line when the status is another by then: a shell in its place has none.
      const only = at.status === "idle" || at.status === "working" ? ["--if", at.status] : [];
      const r = await hc(["send", "--json", addr, String(text), ...only]);
      if (r.code !== 0) {
        const err = (r.stderr || r.stdout || `hc send exited ${r.code}`).trim();
        if (only.length && i < 3 && /status_mismatch/.test(err)) continue;
        return { err, queued: false };
      }
      let j = {};
      try { j = JSON.parse(r.stdout || "{}"); } catch {}
      // The core did not see it start on the line: it may have ended just then, and the line with it.
      if (j?.started !== true) {
        const after = await agentInTerminal(addr);
        if (after.gone) return { err: after.why, queued: false, away: true, gone: true };
      }
      return { err: null, queued: j?.status === "working" };
    }
  } catch (e) { return { err: String(e?.message ?? e), queued: false }; }
}
// Ticket W5 (task P30.SS2.SH5.T5): stopping an agent ends everything it started. The core's own
// `terminal.kill` ends the terminal's program and leaves what that program started apart from it (a
// test run), so every Stop, Restart and Remove goes through `fleetctl agent stop`: it notes the
// program's tree, ends the terminal, then ends what is left of the tree, here or on the agent's machine.
// It is started in the same turn as the click.
//
// Resolves to null only when fleetctl looked at the machine after the ending and saw the terminal finished and
// none of its programs running. Anything else resolves to a sentence that says what is known: which programs
// still run, that the machine could not be read, that the stop was refused, or that no answer came in time. A
// caller says "Stopped" on null alone. Only a fleetctl from before `agent stop` leaves the old way (the
// terminal alone is ended), and that too is said, never passed off as a full stop.
const STOP_TREE_TIMEOUT = 40000;
const STOP_OLD_FLEETCTL = /^usage:|unknown (?:verb|command|option)|agent stop/i;
export function stopTreeOutcome(r, addr, seconds = STOP_TREE_TIMEOUT / 1000) {
  const said = tryJson(String(r?.out ?? "").trim());
  const j = r?.json ?? (said && typeof said === "object" ? said : null);
  if (j && typeof j.state === "string") {
    if (j.state === "finished" && j.checked === true && !(j.left?.length > 0)) return null;
    return String(j.line ?? `${addr} is not stopped`);
  }
  if (r?.ok) return `fleetctl agent stop ${addr} did not say what it found, so whether its programs ended is not known.`;
  if (isTimeoutError(r?.err)) return `No answer within ${seconds} s, so whether ${addr} and its programs ended is not known. Look with fleetctl agent ls.`;
  return String(r?.err || `fleetctl agent stop ${addr} failed`);
}
export function stopTree(address) {
  const addr = String(address ?? "");
  if (!addr) return Promise.resolve("no terminal to stop");
  // An agent known only from the live values, with no terminal named (liveAgent's `live:<name>`): there is nothing
  // to end from here, and saying "Stopped" would be untrue (seen 25 Dec: "terminal.kill failed" under "Stopped").
  if (addr.startsWith("live:")) return Promise.resolve("Its terminal is not known to this window, so nothing was stopped. Stop it on its own machine with fleetctl agent stop.");
  // The old way, for a fleetctl that has no `agent stop`: it ends the terminal and checks nothing, and says so.
  const OLD = "Its terminal was ended, but this fleetctl is too old to end and check what it started, so those programs may still run. Update fleetctl.";
  const plain = async () => {
    if (addr.includes("/")) {
      const r = await hc(["kill", addr]).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      return r.code === 0 ? OLD : (r.stderr || r.stdout || `hc kill exited ${r.code}`).trim();
    }
    try { run("terminal.kill", { terminal: addr }); return OLD; } catch (e) { return String(e?.message ?? e); }
  };
  let started;
  try { started = fleetctlUrgent(null, ["agent", "stop", addr, "--json"], { timeout: STOP_TREE_TIMEOUT }); } catch (e) { return Promise.resolve(`Could not run fleetctl: ${String(e?.message ?? e)}`); }
  return started.then((r) => {
    const why = stopTreeOutcome(r, addr);
    const old = why !== null && !r?.ok && !String(r?.out ?? "").trim().startsWith("{") && !isTimeoutError(r?.err) && STOP_OLD_FLEETCTL.test(String(r?.err ?? "")) && !/^refused:/i.test(String(r?.err ?? ""));
    return old ? plain() : why;
  }, (e) => `Could not run fleetctl: ${String(e?.message ?? e)}`);
}
// A Stop button that shows no message of its own when it works: a stop that failed, or that could not be
// checked, is still said, with what still runs.
// `p`: the agent's project; with it a confirmed stop takes the agent off the Agents list at once (agentStopped).
// What stands in the place of the Stop button while the stop runs.
export function stoppingButton(t) {
  return button(t, "mp-ag-stopping", "Stopping…", () => {}, { small: true, ghost: true, iconName: "square" }).tooltip("Its program and everything it started are being ended; this takes a few seconds");
}
export function stopTreeSaid(address, name, p = null) {
  markStopping(p, name, true);
  return stopTree(address).then((err) => {
    markStopping(p, name, false);
    if (err) toast(`${name} is not confirmed stopped`, err, "error"); else if (p) agentStopped(p, name, address);
    return err;
  });
}
// The same without a message of its own: the caller says how it went. `p`, `name`: whose stop it is, for the
// "Stopping…" it reads meanwhile and for leaving the Agents list when it is confirmed.
export function stopTreeFor(p, name, address) {
  markStopping(p, name, true);
  return stopTree(address).then((err) => {
    markStopping(p, name, false);
    if (!err) agentStopped(p, name, address);
    return err;
  });
}
export async function stopAgentTerminal(project, name, live) {
  if (!live?.address) return `${name} is not running.`;
  const address = !live.remote && !String(live.address).includes("/") ? live.address : hcAddress(project, name, live);
  markStopping(project, name, true);
  let err;
  try { err = await stopTree(address); } finally { markStopping(project, name, false); }
  if (!err) agentStopped(project, name, live.address);
  return err;
}
// The one way every control shows a worker's terminal, and it never shows another one.
export function showAgentTerminal(project, name, live) {
  if (demo()) { showCenter("mp-terms"); return true; }
  if (!live?.address) { toast(`${name} has no running terminal`, "It is stopped or finished, so there is nothing to show. Nothing else was opened.", "info"); return false; }
  if (!live.remote && live.space) { run("agent.focus", { terminal: live.address }); showCenter("mp-terms"); return true; }
  const addr = hcAddress(project, name, live);
  const mach = addr.includes("/") ? addr.split("/")[0] : null;
  let seen = true;
  try { seen = terminals().some((x) => x.address === addr && x.state === "live"); } catch {}
  if (!seen) {
    toast(`Cannot show ${name}'s terminal`, `${addr} is not reachable now (${mach ? `${mach} is offline or restarting, or ` : ""}the terminal has ended). Nothing else was opened.`, "error");
    return false;
  }
  // Task P10.SS1.SH1.T171: agents run headless (no herdr.space label, so no tab in any window). The owner asked
  // for this one: give it its tab here (`fleetctl agent show`) and focus it; a peek only if that fails.
  if (!mach && !live.remote) { showHeadlessAgent(addr, name); return true; }
  // P1.SS2.SH1.T17: not a pane of this window, so another window or machine shows it: a look-only view at its
  // own size (Herdr's peek resized it, and both windows garbled while they took the size in turn).
  openTermPeek(addr, name);
  return true;
}
const inThisWindow = (addr) => { try { return (agents() ?? []).some((a) => String(a.address) === addr && a.space); } catch { return false; } };
export async function showHeadlessAgent(addr, name) {
  let r = null;
  try { r = await execFleetctl(["agent", "show", addr, "--json"], { timeout: 30000, urgent: true }); } catch (e) { r = { code: 1, stderr: String(e?.message ?? e) }; }
  if (r?.code !== 0) { openTermPeek(addr, name); return false; }
  // The window adopts a newly labelled terminal on its next read of the core; wait for it, then focus it.
  for (let i = 0; i < 20 && !inThisWindow(addr); i++) await sleepMs(250);
  if (!inThisWindow(addr)) { openTermPeek(addr, name); return false; }
  run("agent.focus", { terminal: addr });
  showCenter("mp-terms");
  return true;
}
// The header's Terminals control and Ctrl+` on an agent's page mean that agent's terminal.
export async function showTerminalsFor(v = view()) {
  if (v?.kind === "project" && v.slug && (v.tab === "agent" || (globalThis.__fvLoose?.has?.(v.slug) ?? String(v.slug).startsWith("agent-")))) {
    const p = await loadProject(v.slug).catch(() => null);
    const name = v.tab === "agent" && v.agent ? v.agent : p?.loose ? p.agents?.[0]?.name : null;
    if (p && name) { showAgentTerminal(p, name, liveAgent(p, name)); return; }
  }
  showCenter("mp-terms");
}

// ------------------------------------------------------------ the terminal button (task 163)
// The button at the top right (and Ctrl+`) shows the lead agent's terminal of the space on screen, from any page.
// The lead: the agent in the space's first tab that runs one (when a spacedock owns the space, its lead's tab).
// What the button showed is remembered per space (shared "mp.leadTerm"), so the next press brings back the same
// terminal even when another tab became the space's active one; a press while it is on screen hides it.
export const activeSpace = () => { try { return (spaces() ?? []).find((s) => s.active) ?? null; } catch { return null; } };
// The space's terminals, in tab order: { address, tab, tabName, agent, app, title }.
export function spaceTerminals(sp) {
  if (!sp) return [];
  let ps = [], ags = [];
  try { ps = panes() ?? []; } catch {}
  try { ags = agents() ?? []; } catch {}
  const out = [];
  const tabs = [...arr(sp.tabs)].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  for (const tab of tabs) {
    for (const pn of ps.filter((x) => x.tab === tab.id && x.terminal)) {
      const ag = ags.find((a) => a.address === pn.terminal);
      out.push({ address: String(pn.terminal), tab: tab.id, tabName: tab.name, agent: Boolean(ag || pn.status), app: ag?.app ?? pn.app ?? null, title: pn.title ?? "" });
    }
  }
  // An agent the panes list does not hold (a sub-agent without a pane) is still one of the space's terminals.
  for (const a of ags) {
    if (a.space !== sp.id || out.some((x) => x.address === String(a.address))) continue;
    out.push({ address: String(a.address), tab: a.tab, tabName: a.tab_name ?? String(a.tab_index ?? ""), agent: true, app: a.app ?? null, title: a.title ?? "" });
  }
  return out;
}
const termLabel = (x) => x?.name ?? x?.tabName ?? x?.address ?? "";
// The terminal the button means in a space: { term } (live), or { gone } (the one it showed has ended), or neither
// (no agent runs there). `list` is every terminal of the space.
export function leadTerminal(sp, leadName = null) {
  const list = spaceTerminals(sp);
  const want = sp ? (shared("mp.leadTerm") ?? {})[sp.id] : null;
  if (want?.address) {
    const same = list.find((x) => x.address === want.address);
    if (same) return { term: same, list };
    // It ended and the space runs one terminal now (a worker space where the next worker took over): nothing to
    // choose, so that one is the terminal; with several left, the owner picks.
    return list.length === 1 ? { term: list[0], list } : { gone: want, list };
  }
  const ags = list.filter((x) => x.agent);
  const term = (leadName ? ags.find((x) => x.tabName === leadName) : null) ?? ags[0] ?? null;
  return { term, list };
}
function rememberLead(sp, term) {
  const all = { ...(shared("mp.leadTerm") ?? {}) };
  all[sp.id] = { address: term.address, name: term.tabName ?? term.address, at: Date.now() };
  setShared("mp.leadTerm", all);
}
// Puts one terminal of the space on screen: its tab, the terminal area, the keyboard on it.
function bringUp(term) {
  if (term.agent) run("agent.focus", { terminal: term.address });
  else { if (term.tab) run("tab.select", { id: term.tab }); run("pane.focus", { terminal: term.address }); }
  showCenter("mp-terms");
}
// The terminal on screen is this one: the terminal area is shown and its tab is the space's active tab.
function onScreen(sp, term) {
  if (centerShown() !== "mp-terms") return false;
  const tab = arr(sp?.tabs).find((x) => x.active);
  return Boolean(tab && tab.id === term.tab);
}
// One press of the button. `project`: the page's spacedock, when it is loaded (its lead names the tab).
// Answers what it did: "shown", "hidden", "gone" (it said so and offered the others) or "none".
// The First Mate's terminal on this machine: from fleetctl's fleet-wide list (role first-mate), else the app's own
// list (the space `fleetctl hq` gives it, fleet-hq, or a terminal named first-mate). null when none is running.
// Task P30.SS1.SH1.T96: a terminal that holds only a shell is no First Mate, whatever its name and labels say. `empty`: also
// one in which the last look found no agent (foundEmpty), for looking at it again.
export const firstMateTerminal = (o = {}) => mateTerminal(FIRST_MATE_ROLE, o);
/** Task P30.SS2.SH4.T7: the Orchestrator's terminal on this machine, found the same way; null when none runs here. */
export const ORCHESTRATOR = "orchestrator";
export const orchestratorTerminal = (o = {}) => { const t = mateTerminal(ORCHESTRATOR, o); return t ? { ...t, name: ORCHESTRATOR } : null; };
function mateTerminal(role, { empty = false } = {}) {
  const none = (x) => !empty && foundEmpty(x.address);
  try {
    const t = (fleetTerminals() ?? []).find((x) => x && x.role === role && x.launched === "fleetcommand" && (x.fleet ?? "local") === "local" && !terminalGone(x) && !none(x));
    if (t?.address) return { address: String(t.address), name: String(t.name || role) };
  } catch {}
  // Until the fleet-wide list has loaded: the terminal `fleetctl hq` started on this machine, from the core's own
  // list (its fleet.role label, else its name first-mate), then the agent in the First Mate's space and tab.
  // Only this machine's, and never a sub-agent (task P8.SS1.SH1.T41: any agent of the fleet-hq space or tab matched
  // before, so the First Mate's own sub-agents, which sit in its space, or another machine's could be called).
  const mine = (x) => x?.address && !String(x.address).includes("/") && !x.parent;
  const lost = new Set();
  try {
    for (const x of terminals() ?? []) if (x?.address && (noAgent(terminalState(x)) || none(x))) lost.add(String(x.address));
    const ts = (terminals() ?? []).filter((x) => mine(x) && !lost.has(String(x.address)));
    // The two sit in one space: the one is never taken for the other.
    for (const x of ts) { const r = x.labels?.["fleet.role"]; if (r && r !== role) lost.add(String(x.address)); }
    const t = ts.find((x) => x.labels?.["fleet.role"] === role) ?? ts.find((x) => x.name === role && !lost.has(String(x.address)));
    if (t) return { address: String(t.address), name: String(t.name || role) };
  } catch {}
  try {
    const ags = (agents() ?? []).filter((x) => mine(x) && !lost.has(String(x.address)) && !none(x));
    const other = role === ORCHESTRATOR ? FIRST_MATE_ROLE : ORCHESTRATOR;
    // In fleet-hq a tab is known by its own id, else by its name, as a label ("first-mate") or as shown ("First Mate").
    const inHq = (x, r) => x.space === "fleet-hq" && (x.tab === r || String(x.tab_name ?? "").toLowerCase().replace(/ /g, "-") === r);
    const a = ags.find((x) => inHq(x, role))
      ?? ags.find((x) => (x.space === "fleet-hq" && role === FIRST_MATE_ROLE && !inHq(x, other)) || x.tab_name === role);
    if (a) return { address: String(a.address), name: role };
  } catch {}
  return null;
}
// Task P31.SS1.SH1.T38: a window names the First Mate's and the Orchestrator's tabs (this machine's and another's) while
// they are still called by a number, each once; a name someone gave a tab stays.
const HQ_TAB_NAMES = { "first-mate": "First Mate", orchestrator: "Orchestrator" };
export function nameHqTabs() {
  const done = (globalThis.__fvTabNames ??= new Set());
  try {
    for (const s of spaces() ?? []) {
      if (String(s.id).split("/").pop() !== "fleet-hq") continue;
      for (const tab of arr(s.tabs)) {
        const name = HQ_TAB_NAMES[String(tab.id).split("/").pop()];
        if (!name || tab.named || !/^\d+$/.test(String(tab.name)) || done.has(tab.id)) continue;
        done.add(tab.id);
        run("tab.rename", { id: tab.id, name });
      }
    }
  } catch {}
}
// The fleet of the page on screen: a spacedock page's own fleet, else the fleet picked in the sidebar; "local" for
// this machine. A remote fleet is named after its machine.
// The fleet selector's choice (shared "mp.fleet": "all", "local" or a fleet's name), read for this app session.
// Bug B27: the PC had "local" saved in its shared.json from an earlier session, so every page showed the PC alone
// and the Mac stayed hidden, however often the owner said so; editing shared.json did not help, since the running
// app kept the value in memory and wrote it back. A one-fleet choice now lasts only for the session it was made in:
// `chooseFleet` marks it on globalThis (kept across a mod reload, gone when the app restarts), and a saved one-fleet
// value with no such mark (an earlier session's, or one from before an upgrade's hot reload) is read as "all" and
// written back as "all", with no click by the owner.
const FLEET_SESSION = (globalThis.__fvFleetSession ??= { chosen: null });
export function sessionFleet() {
  let f;
  try { f = shared("mp.fleet"); } catch { return "all"; }
  if (f == null || f === "" || f === "all") return "all";
  if (FLEET_SESSION.chosen === String(f)) return String(f);
  try { setShared("mp.fleet", "all"); } catch {}
  return "all";
}
export function chooseFleet(value) {
  const v = String(value || "all");
  FLEET_SESSION.chosen = v === "all" ? null : v;
  try { setShared("mp.fleet", v); } catch {}
}
// Load (and hot reload after an upgrade): put a saved one-fleet choice not made in this session back to "all".
try { sessionFleet(); } catch {}

export function pageFleet(v = view()) {
  if (v?.kind === "project" && v.slug && String(v.slug).includes(":")) return parseSpacedockSlug(v.slug).fleet;
  const f = sessionFleet();
  return f !== "all" ? f : "local";
}
// Every First Mate the fleet-wide list knows: this machine's first, then one per other machine (each fleet has its
// own, decision D17). Each is { address, name, machine, remote, label }; a remote address is `machine/tN`.
// On another machine's page (`fleet`), that machine's First Mate comes first and is named plainly; with none running
// there it is still listed, as { none: true }, so the button says so instead of calling this machine's.
export function firstMates(list = null, fleet = null, { empty = false } = {}) {
  const out = [];
  const page = fleet ?? (() => { try { return pageFleet(); } catch { return "local"; } })();
  const away = !isLocalFleet(page);
  const here = firstMateTerminal({ empty });
  if (here) out.push({ ...here, machine: null, remote: false, label: away ? `First Mate · ${hereName()}` : "First Mate" });
  try {
    for (const t of list ?? fleetTerminals() ?? []) {
      if (!t || t.role !== FIRST_MATE_ROLE || t.launched !== "fleetcommand" || !t.machine || terminalGone(t)) continue;
      const address = String(t.address).includes("/") ? String(t.address) : `${t.machine}/${t.address}`;
      if ((!empty && foundEmpty(address)) || out.some((x) => x.address === address)) continue;
      out.push({ address, name: String(t.name || "first-mate"), machine: String(t.machine), remote: true, label: `First Mate · ${t.machine}` });
    }
  } catch {}
  if (away) {
    const i = out.findIndex((x) => x.machine === page);
    if (i > 0) out.unshift(...out.splice(i, 1));
    else if (i < 0) out.unshift({ none: true, address: null, name: "first-mate", machine: page, remote: true, label: `First Mate · ${page}` });
  }
  return out;
}
// The First Mate a conversation was opened with, as it runs now: this machine's (or that machine's) live First Mate,
// whatever its address was when the button was pressed (a restarted First Mate has a new terminal). null when none runs.
export function liveFirstMate(fm, o = {}) {
  if (!fm) return null;
  const role = fm.role === ORCHESTRATOR ? ORCHESTRATOR : FIRST_MATE_ROLE;
  if (!fm.machine) return role === ORCHESTRATOR ? orchestratorTerminal(o) : firstMateTerminal(o);
  return matesElsewhere(role, o).find((x) => machKey(x.machine) === machKey(fm.machine)) ?? null;
}
/**
 * Task P31.SS1.SH1.T17: the First Mates (or Orchestrators) that run on the other machines: from fleetctl's fleet-wide list, and
 * from the window's own core, which lists the terminals of the machines it is connected to.
 */
function matesElsewhere(role, { empty = false } = {}) {
  const out = [];
  const add = (address, name, machine) => {
    if (!machine || (!empty && foundEmpty(address)) || out.some((x) => x.address === address)) return;
    out.push({ address, name: role === ORCHESTRATOR ? ORCHESTRATOR : String(name || role), machine: String(machine), remote: true, label: `${role === ORCHESTRATOR ? "Orchestrator" : "First Mate"} · ${machine}` });
  };
  try {
    for (const t of fleetTerminals() ?? []) {
      if (!t || t.role !== role || t.launched !== "fleetcommand" || !t.machine || terminalGone(t)) continue;
      add(String(t.address).includes("/") ? String(t.address) : `${t.machine}/${t.address}`, t.name, t.machine);
    }
  } catch {}
  try {
    for (const x of terminals() ?? []) {
      const address = String(x?.address ?? "");
      if (!address.includes("/") || x.labels?.["fleet.role"] !== role || noAgent(terminalState(x))) continue;
      add(address, x.name, address.slice(0, address.indexOf("/")));
    }
  } catch {}
  return out;
}
/** How long after this window last saw a First Mate run on this machine it is taken to be coming back (a restart, an upgrade). */
const MATE_BACK_MS = 10 * 60 * 1000;
const MATE_HERE = (globalThis.__fvMateHere ??= {});
/** Notes that the First Mate (or the Orchestrator) runs on this machine now; the chat asks every 3 s. */
export function noteMateHere(role = FIRST_MATE_ROLE, now = Date.now()) {
  if (liveFirstMate({ role })) MATE_HERE[role] = now;
}
/**
 * Task P31.SS1.SH1.T17: whether this machine is the one its First Mate comes back to: its terminal stands here though the
 * agent in it has ended, or it ran here a moment ago. Only then is a line kept for it. On 30 Dec 2026 an approval pressed on a machine
 * that never had one was kept there for a First Mate that could not come.
 */
export function mateComesBack(role = FIRST_MATE_ROLE, now = Date.now()) {
  if (liveFirstMate({ role }, { empty: true }) || now - (MATE_HERE[role] ?? 0) < MATE_BACK_MS) return true;
  // A bare shell in its place is no First Mate, but it is still its place.
  try { return (terminals() ?? []).some((x) => x?.address && !String(x.address).includes("/") && !x.parent && x.labels?.["fleet.role"] === role); } catch { return false; }
}
/**
 * Task P31.SS1.SH1.T17: who gets a line written to `fm` ({ role, machine }) now: { mate } as it runs, on this machine or, for a
 * conversation of no named machine, on the one that has it; else { mate: null, why } in plain words. `unread`: the lists that
 * would tell are not read yet, so nobody can say.
 */
export function reachMate(fm, o = {}) {
  const role = fm?.role === ORCHESTRATOR ? ORCHESTRATOR : FIRST_MATE_ROLE, who = role === ORCHESTRATOR ? "Orchestrator" : "First Mate";
  const machine = fm?.machine ?? null, here = machine ? null : liveFirstMate({ role }, o);
  if (here) return { mate: { ...here, machine: null } };
  const all = matesElsewhere(role, o).filter((x) => !machine || machKey(x.machine) === machKey(machine));
  const ix = turnIndex(), off = (m) => isAway(m, ix), mate = all.find((x) => !off(x.machine));
  if (mate) return { mate };
  const cut = all[0]?.machine ?? (machine && off(machine) ? machine : null);
  if (cut) return { mate: null, why: `${cut} is off or cannot be reached, and the ${who} runs there` };
  const unread = !terminalsKnown() || !fleetAnswered();
  return { mate: null, unread, why: unread ? `this window could not find out where the ${who} runs` : machine ? `no ${who} runs on ${machine}` : `no ${who} runs on this machine or on any other it can reach` };
}
/** Task P30.SS1.SH1.T96: the conversation with this machine's First Mate while none runs: what is written waits for it. */
export const awayFirstMate = () => ({ address: null, name: FIRST_MATE, machine: null, label: "First Mate", context: screenContext(), at: 0 });
/** Task P30.SS2.SH4.T7: the chat's writer to the Orchestrator, running or not: what is written waits for it. */
export function orchestratorTalk() {
  let t = null;
  try { t = reachMate({ role: ORCHESTRATOR }).mate; } catch {}
  return { address: t?.address ?? null, name: ORCHESTRATOR, role: ORCHESTRATOR, machine: t?.machine ?? null, label: t?.label ?? "Orchestrator", context: screenContext(), at: 0 };
}
// Another machine's page whose First Mate is not running: said plainly, with no Start (that would start one here).
function noFirstMateOn(machine) {
  toast(`No First Mate runs on ${machine}`, `${machine} has no First Mate running, so there is nobody there to talk to. This PC's First Mate has its own button.`, "info");
  return "none";
}
// The header's First Mate button (every page): bring a First Mate's terminal to the front, whatever space is open.
// With no argument it is this machine's (else the first one known); a remote one opens over the page.
// No First Mate runs in FleetCommand (one in a plain terminal window does not count): say so where it cannot be
// missed (a list over the page, not only a toast) with a one-click Start First Mate, which runs `fleetctl hq`.
export function noFirstMate() {
  toast("No First Mate runs in FleetCommand", "Pick Start First Mate in the list to start one.", "info");
  modOf("actions", () => import("./actions.js")).then((m) => m.openActions({ kind: "nofirstmate", label: "No First Mate" })).catch(() => {});
  return "none";
}
// `fleetctl hq`: starts the First Mate, or focuses the one that runs, in the Herdr window.
export async function startFirstMate() {
  if (demo()) { toast("Demo mode", "No First Mate is started.", "info"); return false; }
  toast("Starting the First Mate", "Running `fleetctl hq`…", "info");
  const r = await hp(["hq"], {}, 120000);
  if (!r.ok) { toast("The First Mate did not start", r.err || "fleetctl hq gave no reason.", "error"); return false; }
  toast("First Mate started", String(r.out ?? "").trim().split("\n")[0] || "It opens in the First Mate space.", "success");
  return true;
}
export function showFirstMate(fm = null) {
  if (demo()) { showCenter("mp-terms"); return "shown"; }
  const pick = fm ?? firstMates()[0] ?? null;
  if (!pick) return noFirstMate();
  if (pick.none) return noFirstMateOn(pick.machine);
  if (pick.remote) { openTermPeek(pick.address, pick.label ?? "First Mate"); return "shown"; }
  run("agent.focus", { terminal: pick.address });
  showCenter("mp-terms");
  return "shown";
}
// What the owner is looking at, as one line the First Mate can read: fleet, spacedock, page, selected task and agent.
// `over` ({ fleet, project, task }) replaces what is read from the app's shared state (the tests use it).
export function screenContext(v = view(), over = null) {
  const o = over ?? {};
  const fleet = o.fleet ?? sessionFleet();
  // A page outside a spacedock can still be about one (a spacedock's Decisions: { kind: "decisions", slug }).
  const project = o.project ?? (v?.slug ?? null);
  const tp = shared("mp.taskPanel");
  const task = o.task ?? (tp && (!v?.slug || tp.slug === v.slug) ? tp.id : null);
  // A spacedock's page is its tab; any other page is its kind, with its tab when it has one (Artifacts map, a
  // machine's editor), so the line names the very view (P1.SS2.SH1.T6: every page outside a spacedock said only
  // its kind).
  const page = v?.kind === "project" ? (v.tab ?? "overview") : [v?.kind ?? "dashboard", v?.tab].filter(Boolean).join(" ");
  const bits = [];
  if (fleet && fleet !== "all") bits.push(`fleet ${fleet}`);
  // One truth with the header (task P30.SS2.SH4.T5, review point 3): with a terminal on show the header says
  // "Terminals › space › tab", and this line said "page templates" for the page hidden behind it.
  let term = o.term;
  if (term === undefined) try { term = terminalOnShow(); } catch { term = null; }
  // A terminal area with no space and no tab names nothing to say: the page's line stands.
  const where = term ? terminalCrumbs(term).slice(1).join(" › ") : "";
  if (where) return `[Screen: ${[...bits, `terminal ${where}`].join(" · ")}]`;
  if (project) bits.push(`spacedock ${project}`);
  bits.push(`page ${page}`);
  if (v?.kind === "vm" && v.name) bits.push(`machine ${v.name}`);
  if (v?.plan) bits.push(`plan ${v.plan}`);
  if (task) bits.push(`task ${task}`);
  if (v?.kind === "project" && v.agent) bits.push(`agent ${v.agent}`);
  return `[Screen: ${bits.join(" · ")}]`;
}
// The message the First Mate receives: the screen line, then what the owner typed.
export const firstMateMessage = (context, text) => `${context}
${text}`;
/** How much of the message an answer is for goes along with it. */
const ANSWERS_MAX = 300;
/**
 * Task P31.SS1.SH1.T17: the screen line with the message this line answers ("Approved" alone does not say what). It stands in the
 * screen line, so the words after it are the owner's alone, as the First Mate's Stop hook reads them (src/chat-answer.ts).
 */
export function withAnswered(context, asked) {
  const words = String(asked?.text ?? "").replace(/\s+/g, " ").replace(/ · /g, " - ").trim();
  if (!words) return context;
  const cut = words.length > ANSWERS_MAX ? `${words.slice(0, ANSWERS_MAX).trimEnd()}…` : words;
  const at = Number.isFinite(Date.parse(asked.ts ?? "")) ? ` of ${new Date(asked.ts).toISOString().slice(0, 16)}Z` : "";
  return withChatKept(context, ` · answers the message${asked.id ? ` ${String(asked.id).slice(0, 8)}` : ""}${asked.from ? ` from ${asked.from}` : ""}${at}: "${cut}"`);
}
// The First Mate's answer to one line sent from the chat, read from its terminal (`hc read`): the last thing it wrote
// in words (not a tool call or its output) after the prompt that starts with `context`, the screen line the chat put
// in front of the message. Claude Code marks what it writes with "●" (Windows) or "⏺" (macOS) and a prompt with "❯".
// { text, done }: done once a later prompt follows the answer (its turn is over); text null while there is none yet.
// P1.SS2.SH1.T6: the First Mate's replies showed only in its terminal, so the conversation in the chat had one side.
const BULLET = /^[●⏺] /;
// A tool's heading stands alone while the tool starts: on 27 Dec 2026 "Read" was kept as the answer to the owner's line (P30.SS2.SH4.T7).
// `\w+Shell` is Windows' shell tool: this file names that program only where it runs it (test/fleet-view.test.ts).
const TOOL_CALL = /^[●⏺] [\w.-]+\(|\(ctrl\+o to expand\)|^[●⏺] (?:Read|Bash|Edit|MultiEdit|Write|Update|Grep|Glob|Search|Task|Agent|Skill|WebFetch|WebSearch|Web Search|Fetch|TodoWrite|NotebookEdit|ToolSearch|Monitor|\w+Shell|Explore)$/;
const COLLAPSED = /^ {2}(?:Ran|Read|Searched|Listed|Wrote|Updated|Edited|Fetched|Called|Waited|Found|Created)\b/;
const RULE = /^─{10,}/;
export function firstMateReply(screen, context) {
  const rows = String(screen ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/u, ""));
  const ctx = String(context ?? "").replace(/\s+/g, "");
  let at = -1;
  // A screen line longer than the terminal is wide stands on several rows (task P31.SS1.SH1.T17: it names the message answered).
  const isPrompt = (i) => {
    let said = "";
    for (let k = i; k < rows.length && said.length < ctx.length; k++) {
      const part = (k === i ? rows[k].slice(2) : rows[k]).replace(/\s+/g, "");
      if (!part || !ctx.startsWith(said + part)) return false;
      said += part;
    }
    return Boolean(ctx) && said === ctx;
  };
  for (let i = rows.length - 1; i >= 0; i--) if (/^[❯>] /.test(rows[i]) && isPrompt(i)) { at = i; break; }
  if (at < 0) return { text: null, done: false };
  let last = null, cur = null, done = false;
  const close = () => { if (cur) { while (cur.length && !cur[cur.length - 1].trim()) cur.pop(); if (cur.length) last = cur; } cur = null; };
  for (let i = at + 1; i < rows.length; i++) {
    const l = rows[i];
    if (RULE.test(l)) break; // the input box: the turn is still open (or nothing came after it)
    if (/^[❯>] \S/.test(l)) { done = true; break; } // a later prompt: this turn is over
    if (BULLET.test(l)) { close(); if (!TOOL_CALL.test(l)) cur = [l.slice(2)]; continue; }
    if (!cur) continue;
    if (l === "") { cur.push(""); continue; }
    if (!l.startsWith("  ") || l.startsWith("  ⎿") || COLLAPSED.test(l)) { close(); continue; }
    cur.push(l.slice(2));
  }
  close();
  return { text: last ? unwrapped(last, rows).join("\n").replace(/\n{3,}/g, "\n\n").trim() : null, done };
}
/**
 * `lines` of an answer without the breaks the terminal's width made (task P30.SS2.SH4.T10): one where the next word had no room.
 * The line over the input box is as wide as the terminal; on a screen without one the lines stay as they are.
 */
function unwrapped(lines, rows) {
  const width = Math.max(0, ...rows.filter((l) => RULE.test(l)).map((l) => l.length));
  const out = [];
  let end = 0; // where the last screen line of out's last one ends
  for (const l of lines) {
    const word = /^[^\s│┌├└|]\S*/.exec(l)?.[0] ?? "";
    if (width && end && word && !/^(?:[-*+]|\d+[.)])$/.test(word) && end + 1 + word.length >= width - 3) out[out.length - 1] += ` ${l}`;
    else out.push(l);
    end = l.trim() && !/^[│┌├└|]/.test(l) ? l.length + 2 : 0;
  }
  return out;
}
// Waits for that answer (every 3 s, up to 30 min) and hands it to `onReply` once. Read when the First Mate's turn
// is over: while it works `hc read` gives only its screen, so the answer is taken then only when a later prompt
// shows it ended. `alive()` false stops it.
export function watchFirstMateReply(cx, f, context, onReply, o = {}) {
  const every = o.every ?? 3000, until = Date.now() + (o.forMs ?? 30 * 60 * 1000);
  let busy = false, over = false;
  const task = repeat(cx, every, (cx) => {
    if (over || busy) return;
    if (Date.now() > until) { over = true; try { task?.cancel(); } catch {} return; }
    busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["read", "--json", "--lines", "3000", f.address]);
        if (r.code === 0) {
          const j = JSON.parse(r.stdout || "{}");
          const idle = j.why !== "working";
          const got = firstMateReply(j.text, context);
          if (got.text && (got.done || idle)) { over = true; try { task?.cancel(); } catch {} onReply(got.text, cx); }
        }
      } catch {}
      busy = false;
    });
  }, () => !over && (!o.alive || o.alive()));
  return task;
}
// The header's First Mate button: open the conversation with that First Mate. The chat panel opens (its terminal is
// one click away: right-click the button, or the terminal button on the chat's pill) and every message carries the
// screen the owner is on when it is sent; `context` here is the screen of the press, shown until the first send.
/**
 * Task P30.SS1.SH1.T13 (review 1): the conversation the chat shows with no project open: this machine's First Mate (else
 * the first one known), as talkToFirstMate opens it; null when none runs.
 */
export function firstMateTalk() {
  const pick = firstMates()[0] ?? null;
  if (!pick || pick.none) return null;
  return { address: pick.address, name: pick.name, machine: pick.machine ?? null, label: pick.label ?? "First Mate", context: screenContext(), at: 0 };
}
export function talkToFirstMate(fm = null) {
  const pick = fm ?? firstMates()[0] ?? null;
  // Task P30.SS1.SH1.T96: with none running the conversation opens all the same: it says so, has the button that starts one, and
  // keeps what is written. The list over the page took the owner's words from him instead.
  if (!pick) { setShared("mp.fmTalk", { ...awayFirstMate(), at: Date.now() }); return "opened"; }
  if (pick.none) return noFirstMateOn(pick.machine);
  setShared("mp.fmTalk", { address: pick.address, name: pick.name, machine: pick.machine ?? null, label: pick.label ?? "First Mate", context: screenContext(), at: Date.now() });
  return "opened";
}
export function terminalButton(project = null, v = null) {
  // An agent's page is open (an agent picked in the sidebar): the button means that agent's terminal, the First
  // Mate's when it is the First Mate, not the lead agent of whatever space happens to be open.
  if (!demo() && v?.kind === "project" && v.tab === "agent" && v.agent) {
    const fm = firstMateTerminal();
    const a = arr(project?.agents).find((x) => x?.name === v.agent);
    if (a?.firstMate || (fm && (v.agent === fm.name || v.agent === "first-mate" || a?.address === fm.address))) return showFirstMate();
    if (project) { showAgentTerminal(project, v.agent, liveAgent(project, v.agent)); return "shown"; }
  }
  if (demo()) { const on = centerShown() === "mp-terms"; showCenter(on ? "mp-view" : "mp-terms"); return on ? "hidden" : "shown"; }
  // No agent picked: the lead agent's terminal of the space on screen. Never the First Mate: it has its own button.
  const sp = activeSpace();
  if (!sp) { toast("No space is open", "Open a space in Herdr first: the terminal button shows its lead agent's terminal. The First Mate has its own button.", "info"); return "none"; }
  let leadName = null;
  try { if (project && !project.fm && !project.loose && projectSpace(project)?.id === sp.id) leadName = leadOf(project); } catch {}
  const { term, gone, list } = leadTerminal(sp, leadName);
  if (term) {
    if (onScreen(sp, term)) { showCenter("mp-view"); return "hidden"; }
    rememberLead(sp, term);
    bringUp(term);
    return "shown";
  }
  // The one it showed has ended (or no agent runs here): say so and offer the space's other terminals.
  const title = gone ? `${termLabel(gone)}'s terminal is gone` : `No agent is running in ${sp.name}`;
  const body = list.length ? `Pick one of ${sp.name}'s other terminals (${list.length}) in the list.` : `${sp.name} has no other terminal. The list can open a new one.`;
  toast(title, body, "info");
  setShared("mp.spaceTerms", { space: sp.id, name: sp.name, gone: gone ?? null, at: Date.now() });
  modOf("actions", () => import("./actions.js")).then((m) => m.openActions({ kind: "spaceterms", space: sp.id, label: sp.name })).catch(() => {});
  return "gone";
}
// The offer's rows: the space's terminals (the one that ended is not among them), and a new terminal.
export function spaceTermChoices(spaceId) {
  let sp = null;
  try { sp = (spaces() ?? []).find((s) => s.id === spaceId) ?? null; } catch {}
  if (!sp) return [];
  return spaceTerminals(sp).map((x) => ({ ...x, go: () => { rememberLead(sp, x); bringUp(x); } }));
}

// The one definition of the task counts every screen shows (dashboard tiles and Board, agent map
// header, legend and Ion Nebula). Tasks of every project except loose agents, each counted once.
// One project wherever it is: a spacedock is known by its name, so the clones of one project on several machines
// (wipEout on this PC and on the Mac) are one project in fleet-wide counts (plan task 159).
// The folder of a spacedock as the screens show it: the portable form, the same on every machine, when
// its fleet gives one; commands still get `path`, the folder's own name on the machine that holds it.
export const shownPath = (p) => String(p?.portable || p?.dir || p?.path || "");
// Same-named spacedocks of different fleets share one base (bug B28); two of one name in one fleet keep their
// own, by fleet and path (bug B45).
export const projectBase = (p) => (p?.fm ? `fm:${String(p.dir ?? p.name ?? "").split("/").pop()}` : p?.fleet != null && !p.loose && !p.herdr && p.name ? `sd:${String(p.name).toLowerCase()}${p.dupe ? `@${isLocalFleet(p.fleet) ? "local" : String(p.fleet)}:${String(p.path ?? "")}` : ""}` : p?.slug);
// The clones of one project on several machines hold the same task under the same id and title; two different
// plans that share a name (this PC's FleetCommand and the Mac's) reuse ids for other tasks, so the title is part
// of the key (task 166: a Mac task in review was hidden behind the PC's finished task with the same id).
export const taskKey = (p, x) => (demo() ? `${x.id}\t${x.title}` : `${projectBase(p)}\t${x.id}\t${x.title ?? ""}`);
export const isEpic = (x) => x?.kind === "epic";
// Task P4.SS1.SH1.T4: the plan has hundreds of tasks (363 in GambitFighters, on two machines) and one draw asks for
// taskSets / taskCopies about six times (tiles, board, decisionsWaiting -> build twice), which tripped the render
// watchdog. Both are kept per `projects` array and checked against each project's identity, task list and length, so
// a new load (new arrays) or a changed plan recomputes; code that edits a task in place calls dropTaskCache().
const memo = new WeakMap();
let memoGen = 0;
export const dropTaskCache = () => { memoGen++; dropTally(); };
// Task P4.SS1.SH1.T13: what another cache built from the tasks checks, so dropTaskCache() reaches it too.
export const taskCacheGen = () => memoGen;
const sameInputs = (c, projects) => c.gen === memoGen && c.sig.length === projects.length && c.sig.every((s, i) => s.p === projects[i] && s.tasks === projects[i]?.tasks && s.n === (projects[i]?.tasks?.length ?? 0) && s.loose === projects[i]?.loose && s.fleet === projects[i]?.fleet && s.planAt === projects[i]?.planAt);
function cached(projects, kind, compute) {
  if (!Array.isArray(projects)) return compute(projects);
  let c = memo.get(projects);
  if (!c || !sameInputs(c, projects)) {
    c = { gen: memoGen, sig: projects.map((p) => ({ p, tasks: p?.tasks, n: p?.tasks?.length ?? 0, loose: p?.loose, fleet: p?.fleet, planAt: p?.planAt })) };
    memo.set(projects, c);
  }
  return (c[kind] ??= compute(projects));
}
// Each project's task once, however many machines hold a clone of the project; `holders` names their fleets.
export function taskSets(projects) {
  return cached(projects, "sets", (ps) => {
    // `held`: the open decisions kept in the plan, apart from the Tasks.
    const out = { blocked: [], review: [], doing: [], todo: [], held: [], open: 0, board: 0 };
    for (const { x, p, holders } of planCopies(ps).values()) {
      if (isDecision(x)) { if (x.status === "blocked" && !heldBelow(x)) out.held.push({ x, p, holders }); continue; }
      if (x.status !== "done") out.open++;
      if (Array.isArray(out[x.status])) { out[x.status].push({ x, p, holders }); out.board++; } // board = To Do, In Progress, Review, Blocked
    }
    return out;
  });
}
// Bug B19: which copy of a task counts when two machines each hold a clone of one project. Each clone has its own
// plan file, and the two drift apart (the Mac's wipEout plan was last written 25 Nov, the PC's 2 Dec). The first
// copy listed used to win, and each machine lists its own first: the PC counted 8 blocked tasks and the Mac 13,
// 157 and 156 done in 7 days, 49 and 50 open. Now one rule, the same on every machine: the copy whose plan file was
// written last (`planAt`, from the snapshot); with no such time or the same one, the task changed last (taskStamp);
// then the status name, so the answer never depends on which machine lists first.
// Each time text parsed once (task P30.SS1.SH1.T13: taskCopies compares thousands of tasks, several times each, and the
// Mailbox's pass over them was cut off by the runtime's limit on the PC).
const STAMPS = new Map();
export const stampOf = (t) => {
  if (!t) return 0;
  const hit = STAMPS.get(t);
  if (hit !== undefined) return hit;
  const n0 = new Date(t).getTime(), n = Number.isFinite(n0) ? n0 : 0;
  if (STAMPS.size > 50000) STAMPS.clear();
  STAMPS.set(t, n);
  return n;
};
export const taskStamp = (x) => { const h = arr(x?.history); return Math.max(0, ...[h[h.length - 1]?.ts, x?.completed, x?.accepted?.at, x?.started, x?.created].map(stampOf)); };
export function newerCopy(a, b) {
  // Task P4.SS1.SH1.T1: a task finished on one machine is done on every machine, whichever plan file was written
  // last: a copy that was not changed after the other copy's completion cannot undo it (on 9 Dec the PC's later
  // plan, still saying review, hid GambitFighters' T5 merged and done on the Mac and asked the owner to decide it).
  const aDone = a.x?.status === "done";
  if (aDone !== (b.x?.status === "done")) {
    const [d, o] = aDone ? [a, b] : [b, a];
    const fin = stampOf(d.x?.completed ?? d.x?.accepted?.at);
    if (fin && fin >= taskStamp(o.x)) return aDone;
  }
  const plan = stampOf(a.p?.planAt) - stampOf(b.p?.planAt);
  if (plan) return plan > 0;
  const task = taskStamp(a.x) - taskStamp(b.x);
  if (task) return task > 0;
  // Task P30.SS1.SH1.T32: of two that read alike, never the copy of a machine not heard from: it is drawn with its age.
  const qa = silentSince(a.p?.fleet) !== undefined;
  if (qa !== (silentSince(b.p?.fleet) !== undefined)) return !qa;
  const sa = String(a.x?.status ?? ""), sb = String(b.x?.status ?? "");
  if (sa !== sb) return sa > sb;
  // Task P10.SS1.SH1.T112: copies that tie on all of that (the Linux containers, made from one image, carry plan
  // files written at the same moment) went to the copy listed first, and each machine lists in the order its reads
  // came back: on 16 Dec the PC showed fc-fedora's FleetCommand and the Mac and the ROG fc-rocky's. The last word is
  // the fleets' one order (real machines, then hosted containers, by the name every machine gives them), then the path.
  const order = fleetOrder(a.p?.fleet ?? "local", b.p?.fleet ?? "local");
  if (order) return order < 0;
  return String(a.p?.path ?? "") < String(b.p?.path ?? "");
}
// Each task once (Planets left out), as { x, p, holders }: the copy that counts, the spacedock that holds it and
// the fleets holding any copy. In the order the tasks are first met.
export function taskCopies(projects) {
  return cached(projects, "copies", (ps) => new Map([...planCopies(ps)].filter(([, c]) => !isDecision(c.x))));
}
// The same with the decisions kept in the plan.
function planCopies(projects) {
  return cached(projects, "planCopies", (ps) => {
    const by = new Map();
    const dm = demo();
    for (const p of ps ?? []) {
      if (!p || p.loose) continue;
      const base = dm ? "" : projectBase(p);
      const fleet = isLocalFleet(p.fleet) ? "local" : String(p.fleet);
      for (const x of p.tasks ?? []) {
        if (isEpic(x)) continue;
        const k = dm ? `${x.id}\t${x.title}` : `${base}\t${x.id}\t${x.title ?? ""}`; // = taskKey(p, x), worked out once per project
        const cur = by.get(k);
        if (!cur) { by.set(k, { x, p, holders: [fleet] }); continue; }
        if (!cur.holders.includes(fleet)) cur.holders.push(fleet);
        if (newerCopy({ x, p }, cur)) { cur.x = x; cur.p = p; }
      }
    }
    return by;
  });
}
// Agents working right now, one definition for every place: the crew (crew.js), as `fleetctl agent ls` lists them.
export const workingAgents = (projects) => crewNow(projects).working.length;
// Agents waiting for orders right now: the status bar and the Map ask this, so they say one number.
export const waitingNow = (projects) => countsOf(crewNow(projects).running).waiting;

// Team lead (answers team messages): flagged lead, else name/role says lead/architect/coordinator; otherwise none.
// Never simply the first agent: the roster is fleet-wide, so the first roster agent became "Team lead" of every
// spacedock (task P8.SS1.SH1.T10: a scratch agent joined by `fleetctl agent join` showed as FleetCommand's lead).
export function leadOf(project) {
  // A dispatched Commander works one Task for the supervisor; it never leads a team.
  const list = (project?.agents ?? []).filter((a) => !a?.commander && !a?.outside);
  return (list.find((a) => a.lead === true) ?? list.find((a) => /lead|architect|coordinator/i.test(`${a.name} ${a.role ?? ""}`)))?.name ?? null;
}
// Agent names @mentioned in a text.
export function mentionsOf(project, text) {
  const names = (project?.agents ?? []).map((a) => a.name);
  const out = [];
  for (const m of String(text ?? "").matchAll(/(?<![\w@])@([A-Za-z0-9][A-Za-z0-9_-]*)/g)) {
    const n = names.find((x) => x.toLowerCase() === m[1].toLowerCase());
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}
// A click on a tab of the window (the tab strip, the LCARS pills): shows it when it holds a terminal; an empty tab
// says so plainly instead of the click doing nothing (task P2.SS1.SH1.T74: two repos' P1.SS1.SH1.T1 shared one
// tab id, and the other repo's tab was left empty). Answers true when it selected the tab.
export function tabHasTerminal(tab) {
  if (!tab) return false;
  if (Array.isArray(tab.terminals)) return tab.terminals.length > 0;
  try { return arr(panes()).some((p) => p.tab === tab.id && p.terminal); } catch { return true; }
}
export function selectTab(tab) {
  if (!tab) return false;
  if (!tabHasTerminal(tab)) {
    toast(`${tab.name || tab.id} has no terminal`, "No terminal runs in this tab, so there is nothing to show. Close it, or open its task from its own repo.", "info");
    return false;
  }
  run("tab.select", { id: tab.id });
  return true;
}
// The machine a spacedock's terminals run on, as the window's spaces name it: null is this computer.
const projectMachine = (project) => (isLocalFleet(project?.fleet) ? null : String(project.fleet));
// A spacedock's space is the one of its name on its own machine, never another machine's (task P10.SS1.SH1.T73).
export const projectSpace = (project) => (project?.fm ? spaces().find((s) => s.id === (project.agents ?? []).map((x) => liveAgent(project, x.name)).find((l) => l?.space)?.space) : project?.herdr ? spaces().find((s) => s.id === project.space) : spaces().find((s) => s.named && s.name === project?.name && (s.machine ?? null) === projectMachine(project))) ?? null;
// The tabs a space's tab row shows. A tab whose id is a bare task id was made before task P2.SS1.SH1.T74 put the
// repo in it, by whichever repo had that id first; once its terminal has ended it is no repo's task and is left out.
const BARE_TASK_TAB = /^(?:[^/:]+\/)?P\d+(?:\.[A-Z]+\d+)+$/;
export const tabsShown = (space) => arr(space?.tabs).filter((tab) => !BARE_TASK_TAB.test(String(tab.id ?? "")) || tabHasTerminal(tab));
/**
 * The terminal the centre shows, or null while a page is on show (task P30.SS2.SH4.T5): { space, tab, address }, each
 * null when not known. The owner's header read "Agents > Templates, How each kind of agent is built" and Templates was
 * marked in the explorer while the body showed the First Mate's terminal: the header and the explorer followed the page
 * under the terminal. Both ask this now, so header, explorer and body name the same thing.
 */
export function terminalOnShow() {
  if (centerShown() !== "mp-terms") return null;
  const sp = activeSpace();
  const tab = sp ? tabsShown(sp).find((c) => c.active) ?? null : null;
  let address = null;
  if (tab) try {
    const ps = (panes() ?? []).filter((x) => x.tab === tab.id && x.terminal);
    const pn = ps.find((x) => x.focused) ?? ps[0];
    if (pn) address = String(pn.terminal);
  } catch {}
  return { space: sp?.name ?? null, tab: tab?.name ?? null, address };
}
/**
 * The agent whose terminal is on show (task P30.SS2.SH4.T12), or null for a page, a plain shell or the watcher: { address, name,
 * machine, role, slug }. `address` is as `hc` takes it ("<machine>/t7" on another machine), `machine` null here, `role` a First
 * Mate's or the Orchestrator's, `slug` the project or the Herdr space its lines belong to.
 */
export function agentOnShow(term = terminalOnShow()) {
  if (demo() || !term?.address) return null;
  const same = (x) => String(x?.address) === term.address;
  let sp = null, t = null, a = null;
  try { sp = activeSpace(); } catch {}
  try { t = (terminals() ?? []).find(same) ?? null; } catch {}
  try { a = (agents() ?? []).find(same) ?? null; } catch {}
  const cut = term.address.indexOf("/");
  const machine = cut > 0 ? term.address.slice(0, cut) : sp?.machine ?? null;
  const address = cut > 0 || !machine ? term.address : `${machine}/${term.address}`;
  const rec = terminalRecord(address), role = t?.labels?.["fleet.role"] ?? rec?.role ?? null;
  if (role === "watcher" || (t && noAgent(terminalState(t)))) return null;
  if (!a && !(t && isAgentTerminal(t)) && !rec?.role) return null; // a shell, or a program that is no agent
  const dock = t?.labels?.["fleet.spacedock"] || rec?.spacedock || null;
  return {
    address, machine, name: String(t?.name || rec?.name || a?.name || term.tab || address),
    role: role === FIRST_MATE_ROLE || role === ORCHESTRATOR ? role : null,
    slug: dock ? spacedockSlug(machine, dock) : sp ? `herdr-${String(sp.id).replace(/[^A-Za-z0-9]+/g, "-")}` : null,
  };
}
/** The header's breadcrumb for a terminal on show: "Terminals", its space, its tab (the parts that are known). */
export const terminalCrumbs = (term) => ["Terminals", term?.space, term?.tab].filter((x) => x != null && String(x) !== "").map(String);
/** An explorer row is marked while a terminal is on show only when it is that terminal's agent. */
export const rowShowsTerminal = (row, term) => Boolean(term?.address) && row?.addr != null && String(row.addr) === String(term.address);
export function openProjectSpace(project) {
  const sp = projectSpace(project);
  if (sp) run("space.select", { id: sp.id });
}
export function currentTask(project, name) {
  const mine = taskIndexOf(project.tasks).byAgent.get(name) ?? [];
  return mine.find((x) => x.status === "doing") ?? mine.find((x) => x.status === "blocked") ?? null;
}
const BY_ID = new WeakMap();
/** The first of `tasks` with that id, a Planet too, or null: looked up, for each agent's row asks it (task P30.SS1.SH1.T98). */
export function taskWithId(tasks, id) {
  if (!Array.isArray(tasks)) return null;
  let x = BY_ID.get(tasks);
  if (!x || x.n !== tasks.length) {
    x = { n: tasks.length, m: new Map() };
    for (const t of tasks) if (t && !x.m.has(String(t.id))) x.m.set(String(t.id), t);
    BY_ID.set(tasks, x);
  }
  return x.m.get(String(id)) ?? null;
}
export function nextTask(project, name) {
  const order = { urgent: 0, high: 1, normal: 2, low: 3 };
  return (taskIndexOf(project.tasks).byAgent.get(name) ?? []).filter((x) => x.status === "todo").sort((a, b) => (order[a.priority] ?? 2) - (order[b.priority] ?? 2))[0] ?? null;
}
// The engines an agent can run on. `argv` starts it, `login` signs it in.
export const ENGINES = {
  claude: { name: "Claude Code", short: "Claude", argv: ["claude"], login: ["claude"], color: "#c98a6c", glyph: "bot" },
  codex: { name: "Codex", short: "Codex", argv: ["codex", "--no-daemon"], login: ["codex", "login"], color: "#6aa58f", glyph: "terminal" },
  gemini: { name: "Gemini", short: "Gemini", argv: ["gemini"], login: ["gemini"], color: "#8e75b2", glyph: "zap" },
  antigravity: { name: "Antigravity", short: "Antigravity", argv: ["agy"], login: ["agy"], color: "#5f8fd0", glyph: "zap" },
};
export const engineOf = (app) => ENGINES[app] ?? ENGINES.claude;
export const ENGINE_CHOICES = Object.entries(ENGINES).map(([k, e]) => [k, e.name]);
// The Ship Class `fleetctl dispatch --class` takes for an agent's engine.
const ENGINE_CLASS = { claude: "claude-code", codex: "codex", gemini: "gemini", antigravity: "antigravity" };
// The Task an agent works when it is started: the one named by the caller, a Commander's own, else its current
// one, else its next one, else an open Task the plan assigns to it; null when it has none.
// The last covers its Ad hoc Task once that Task's Berth is in use: the plan view then shows the Task's agent as
// "Commander", but its assignee is still the agent, so a restart reuses it instead of adding a second one.
export function startTaskOf(project, agent, named) {
  if (named != null && named !== "") return String(named);
  if (agent?.task) return String(agent.task);
  const t = currentTask(project, agent?.name) ?? nextTask(project, agent?.name) ?? assignedOpenTask(project, agent?.name);
  return t?.id != null ? String(t.id) : null;
}
// The open (not done) Task the plan assigns to `name` (`task add|set --assignee`), whatever the view shows as its
// agent: in progress first, then blocked, review, to do, backlog.
function assignedOpenTask(project, name) {
  if (!name) return null;
  const order = { doing: 0, blocked: 1, review: 2, todo: 3, backlog: 4 };
  return arr(project?.tasks)
    .filter((x) => x && String(x.assignee ?? "") === name && x.status !== "done" && (!x.level || x.level === "task"))
    .sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5))[0] ?? null;
}
// The words an agent started with no Task asks for: the caller's message (the first chat
// message, the New Agent form's goal), else the agent's own instructions; "" when there are none.
export function adhocMessage(agent, goal) {
  for (const m of [goal, agent?.prompt]) if (typeof m === "string" && m.trim() !== "") return m;
  return "";
}
// What an ask is called: the message's first line with words in it.
export const adhocTitle = (message) => String(message ?? "").split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
// Every start goes through `fleetctl dispatch`, which gives the agent a Berth on its task branch, a brief and a
// record; no terminal is ever opened on the main checkout. `opts.task` names the Task to start the agent on.
// An agent with no Task (D20) is an ask like any other (D32, task P29.SS1.SH1.T1): `fleetctl ask` keeps the message as
// given and makes its Intake Task, assigned to the agent so a later Start or Restart finds and reuses it; then, as the
// owner pressed Start, that grill Task is dispatched. What it leads to waits for the owner's go. A message (`goal`) for an agent that already
// has a Task goes to that Task's inbox after the dispatch (`fleetctl inbox send`), or the user is told it was not sent.
// Why the last start of a Task was refused, whole, for its panel; "" when it was not. A new start forgets it.
const refusalKey = (project, id) => `${project?.slug}|${id}`;
export const startRefused = (project, id) => shared("mp.startRefused")?.[refusalKey(project, id)] ?? "";
// Whether a start of the Task is on its way: its panel says so until fleetctl answers, then the refusal or the agent.
export const startPending = (project, id) => Boolean(shared("mp.starting")?.[refusalKey(project, id)]);
const keepPending = (project, id, on) => setShared("mp.starting", { ...shared("mp.starting"), [refusalKey(project, id)]: on });
// A refusal as the page says it: plain words, no error code and no command (task P30.SS2.SH5.T4). The command line keeps both.
// The template a refusal for tools that cannot write offers, or undefined (a review is offered none).
export const fitTemplate = (why) => (/cannot_write: /.test(String(why)) ? /; use template ([\w-]+)/.exec(String(why))?.[1] : undefined);
// "Use <template>" under the refusal: gives the Task that template and forgets the refusal.
export function useFitTemplate(project, id) {
  const fit = fitTemplate(startRefused(project, id));
  if (!fit) return;
  const failed = (why) => toast(`Template not changed`, why, "error");
  return fleetctlFor(project?.fleet, ["plan", "set", id], { root: project?.path || projectDir(project.slug), agent: fit })
    .then((r) => {
      if (!r?.ok) return failed(r?.err || `fleetctl plan set ${id} failed`);
      keepRefusal(project, id, "");
      dropTaskCache(project.slug);
    })
    .catch((e) => failed(String(e?.message ?? e)));
}
export function refusalText(why) {
  const said = String(why ?? "").replace(/^(fleetctl dispatch: )?([a-z]+(_[a-z]+)+: )?/, "");
  const template = /cannot_write: .*? template (\S+) can only read/.exec(String(why))?.[1];
  if (!template) return said;
  const because = said.includes("writes a findings report") ? "it writes a findings report" : said.includes("Files line names files") ? "its Files line names files to change" : "it was started as a build";
  const fit = fitTemplate(why);
  const way = fit ? [`Press Use ${fit}, then Start as build.`]
    : said.includes("review template") ? ["If it must write, make a review template that can write."]
    : ["Make a Commander template that can write."];
  if (said.includes("take the Files line out")) way.push("If it writes no file, take the Files line out of its description.");
  else if (said.includes("--kind scout")) way.push("If it writes no file, press Start agent instead.");
  return [`The ${template} template can only read, and ${because}.`, ...way].join(" ");
}
function keepRefusal(project, id, why) {
  if (why || startRefused(project, id)) setShared("mp.startRefused", { ...shared("mp.startRefused"), [refusalKey(project, id)]: why });
}
export function startAgent(project, agent, goal, opts = {}) {
  const who = agent?.name ?? "agent";
  // Only the engine's own projects have a folder and a contract to start an agent in.
  if (!isEngineProject(project)) {
    toast(`Not started: ${who}`, engineRefusal(project, project?.name ?? "This project"), "info");
    return false;
  }
  if (project?.local === false) return false;
  // Demo mode starts nothing and dispatches nothing (bug B12).
  if (demo()) { toast(`Start: ${who}`, "Demo mode: nothing was sent.", "success"); return false; }
  const root = project?.path || projectDir(project.slug);
  const cls = ENGINE_CLASS[agent?.app];
  const dispatch = (id) => {
    keepRefusal(project, id, "");
    keepPending(project, id, true);
    // `opts.kind` is the kind the owner picked (the panel's Start as build); with none, fleetctl decides.
    return fleetctlFor(project?.fleet, ["dispatch", id], { root, ...(cls ? { class: cls } : {}), ...(opts?.kind ? { kind: opts.kind } : {}) })
      .then((r) => {
        if (r?.ok) return opts?.onStarted?.();
        const why = r?.err || `fleetctl dispatch ${id} failed`;
        keepRefusal(project, id, why);
        // A notice shows one short line of each, so this one leads with what to do (task P30.SS2.SH5.T4).
        const cannot = /cannot_write: .*? template (\S+) can only read/.exec(why);
        const fit = /; use template ([\w-]+)/.exec(why)?.[1];
        // A review is offered no template to build with: its way out is in the whole message.
        if (cannot && fit) toast(`Use the ${fit} template`, `${cannot[1]} cannot write files`, "error");
        else if (cannot) toast(`${cannot[1]} cannot write files`, "Way out: the Terminal tab", "error");
        else toast(`Not started: ${who}`, refusalText(why), "error");
      })
      .finally(() => keepPending(project, id, false));
  };
  const failed = (e) => toast(`Not started: ${who}`, String(e?.message ?? e), "error");
  const deliver = (id, text) => fleetctlFor(project?.fleet, ["inbox", "send", id, text, "--from", "admiral"], { root })
    .then((r) => { if (!r?.ok) toast(`Message not sent to ${who}`, r?.err || `fleetctl inbox send ${id} failed`, "error"); })
    .catch((e) => toast(`Message not sent to ${who}`, String(e?.message ?? e), "error"));
  const id = startTaskOf(project, agent, opts?.task);
  if (id) {
    const said = typeof goal === "string" && goal.trim() !== "" ? goal : "";
    dispatch(id).catch(failed).then(() => (said ? deliver(id, said) : undefined));
    return true;
  }
  const message = adhocMessage(agent, goal);
  if (message === "") {
    toast(`Not started: ${who}`, `${who} has no Task. Give it one, or send it a message to work on.`, "info");
    return false;
  }
  fleetctlFor(project?.fleet, ["ask"], { text: message, title: adhocTitle(message), root, ...(agent?.name ? { assignee: agent.name } : {}) })
    .then((r) => {
      const added = r?.ok ? String(r.out ?? "").match(/added\s+(\S+)/)?.[1] : undefined;
      if (!added) return toast(`Not started: ${who}`, r?.err || "fleetctl ask failed", "error");
      return dispatch(added);
    })
    .catch(failed);
  return true;
}
// Opening a machine = its view, Editor tab (nvim + optional terminal underneath).
export function openSsh(vm, _project) {
  setShared("mp.view", { kind: "vm", name: vm, tab: "editor" });
  modOf("editor", () => import("./editor.js")).then((m) => m.openEditor(vm));
}
/**
 * Task P30.SS1.SH1.T13 (message 28): a machine's figures as its own watcher put them in the store, in the shape the pages draw;
 * null when it has put none (a watcher older than this).
 */
export function statsOfMachine(m) {
  const s = m?.stats;
  if (!s || !Number.isFinite(s.cpu) || !Number.isFinite(s.memory)) return null;
  return { ok: true, cpu: s.cpu, rx: null, tx: null, ram: s.memory, memTotal: s.memTotal, memUsed: s.memUsed, disk: s.disk, diskTotal: s.diskTotal,
    diskUsed: s.diskUsed, os: m.os || "", cores: s.cores ?? null, uptime: s.uptime ?? null, asOf: s.at ?? null };
}
export const vmStats = () => (demo() ? demoStats() : shared("mp.vmstats") ?? {});

// ------------------------------------------------------------ design tokens
export const OK = "#7fb08a", WARN = "#d4a35a", BAD = "#d57c74", INFO = "#6f9fd0";
export const clear = "#00000000";
export const PALETTE = ["#8aa4c8", "#7c8fb5", "#6f9fd0", "#5fa89a", "#7fb08a", "#d4a35a", "#c98a62", "#c97a7a", "#c48aa3", "#a593c2", "#6fb0bb", "#9bb373"];
const PROJECT_GLYPHS = ["box", "rocket", "brain", "database", "globe", "cloud", "zap", "flame", "leaf", "gamepad", "wallet", "layers", "shopping", "compass", "shield", "git"];
const VM_GLYPHS = ["server", "cpu", "database", "hard-drive", "monitor", "cloud", "network", "terminal"];
function hashOf(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}
export const colorFor = (name) => PALETTE[hashOf(name) % PALETTE.length];
export const glyphFor = (name, kind = "project") => {
  const set = kind === "vm" ? VM_GLYPHS : PROJECT_GLYPHS;
  return set[hashOf(`${kind}:${name}`) % set.length];
};
// A colored rounded tile with a white glyph: the "app icon" of a project, VM or agent.
export function tile(name, { kind = "project", size = 24, color, glyph, radius } = {}) {
  const c = color ?? colorFor(`${kind}:${name}`);
  return h_flex().flex_none().size(size).rounded(radius ?? Math.round(size * 0.28)).bg(c).items_center().justify_center()
    .border_1().border_color("#ffffff22")
    .child(svg(icon(glyph ?? glyphFor(name, kind))).size(Math.round(size * 0.56)).text_color("#ffffff"));
}
export const initials = (name) => String(name ?? "?").split(/[\s\-_]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
// A terminal's status in the one table of words (crew.js); stateText() also knows the agent's Task.
export const STATUS_EN = Object.fromEntries(["working", "blocked", "done", "idle", "starting", "error"].map((s) => [s, wordText(agentWord(s))]));
export const TASK_EN = { backlog: "Backlog", todo: "To Do", doing: "In Progress", review: "Review", blocked: "Blocked", done: "Done" };
export const TASK_COLOR = { backlog: "#6b6b80", todo: "#9aa3ad", doing: "#8aa4c8", review: "#6f9fd0", blocked: BAD, done: OK };
export const PRIO = { urgent: ["Urgent", "#d57c74"], high: ["High", "#d4a35a"], normal: ["Normal", "#9aa3ad"], low: ["Low", "#6b6b80"] };
export const statusColor = (t, s) => (s === "working" ? OK : s === "blocked" ? WARN : s === "done" ? INFO : s === "idle" ? "#9aa3ad" : t.dim);

// Waiting for you: a thin amber ring 2 px outside the avatar.
export const waitRing = (size, on = true) => (el) => on ? el.child(div().absolute().top(-3).left(-3).size(size + 6).rounded_full().border_color(WARN).when(size >= 24, (d) => d.border_2()).when(size < 24, (d) => d.border_1())) : el;
export function agentAvatar(t, name, live, size = 28, slug = null) {
  return div().relative().flex_none()
    .map(waitRing(size, isWaiting(name, live, slug)))
    .child(h_flex().size(size).rounded_full().items_center().justify_center().bg(colorFor(`agent:${name}`))
      .border_1().border_color("#ffffff1f")
      .child(svg(icon("bot")).size(Math.round(size * 0.55)).text_color("#ffffff")))
    .child(div().absolute().right(-1).bottom(-1).size(Math.max(8, Math.round(size * 0.3))).rounded_full().border_2().border_color(t.surface)
      .bg(live ? statusColor(t, live.status) : "#55556a"));
}
export function iconEl(name, color, size = 14) {
  let el = svg(icon(name)).flex_none().size(size);
  if (color) el = el.text_color(color);
  return el;
}
export function meter(t, pct, color, height = 4) {
  const v = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  const c = color ?? (v > 90 ? BAD : v > 75 ? WARN : t.accent);
  return div().h(height).w_full().rounded_full().bg(t.hover).overflow_hidden()
    .child(div().h_full().w(`${v}%`).rounded_full().bg(c));
}
// Status label: a small dot + colored text, no filled background (quiet, scannable).
export function pill(t, text, color, { dot = true } = {}) {
  return h_flex().flex_none().h(T.h.chip).gap(T.sp.sm).items_center()
    .text_color(color).text_size(T.text.xs).font_medium()
    .when(dot, (el) => el.child(div().size(T.dot).rounded_full().bg(color))).child(text);
}
const stop = (_e, cx) => cx.stop_propagation();
export function button(t, id, label, onClick, { primary = false, danger = false, small = false, iconName = null, ghost = false, disabled = false } = {}) {
  // Off: grey, no hover and no click. Say why beside it.
  if (disabled) return h_flex().id(id).flex_none().gap(6).items_center().h(small ? T.h.btnSm : T.h.btn).px(small ? T.sp.md : T.sp.lg).rounded(T.r.ctrl)
    .border_1().border_color(t.border).bg(clear).text_color(t.dim).text_size(T.text.sm).font_medium().cursor_not_allowed().on_mouse_down("left", stop)
    .when(Boolean(iconName), (el) => el.child(iconEl(iconName, t.dim, small ? T.icon.sm : T.icon.row)))
    .when(Boolean(label), (el) => el.child(label));
  const bg = primary ? t.accent : danger ? `${BAD}22` : ghost ? clear : t.raised;
  const fg = primary ? t.accent_foreground : danger ? BAD : t.foreground;
  return h_flex().id(id).flex_none().gap(6).items_center().h(small ? T.h.btnSm : T.h.btn).px(small ? T.sp.md : T.sp.lg).rounded(T.r.ctrl)
    .border_1().border_color(primary ? `${t.accent.slice(0, 7)}` : ghost ? clear : t.border).bg(bg)
    .text_color(fg).text_size(T.text.sm).font_medium().cursor_pointer()
    .hover((s) => (primary ? s.opacity(0.9) : s.bg(t.hover)))
    .on_mouse_down("left", stop)
    .on_click((e, cx) => onClick(e, cx))
    .when(Boolean(iconName), (el) => el.child(iconEl(iconName, fg, small ? T.icon.sm : T.icon.row)))
    .when(Boolean(label), (el) => el.child(label));
}
export function iconButton(t, id, iconName, onClick, tip, { size = T.h.icon, color, filled = false } = {}) {
  let el = h_flex().id(id).flex_none().size(size).rounded(T.r.ctrl).items_center().justify_center().cursor_pointer()
    .bg(filled ? t.raised : clear).when(filled, (e) => e.border_1().border_color(t.border))
    .text_color(color ?? t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_click((e, cx) => onClick(e, cx))
    .child(svg(icon(iconName)).size(size <= T.h.icon ? T.icon.row : T.icon.toolbar));
  if (tip) el = el.tooltip(tip);
  return el;
}
export function tabsBar(t, idPrefix, items, active, onPick) {
  return h_flex().id(`${idPrefix}-tabs`).gap(4).items_end().children(items.map(([key, label, count]) =>
    v_flex().id(`${idPrefix}-${key}`).flex_none().cursor_pointer().on_mouse_down("left", stop).on_click((_e, cx) => onPick(key, cx))
      .child(h_flex().h(T.h.tab).px(T.sp.sm).gap(6).items_center().text_size(T.text.base).font_medium()
        .text_color(active === key ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
        .child(label)
        .when(count != null && count !== "" && count !== 0, (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(String(count)))))
      .child(div().h(2).mx(T.sp.sm).rounded_full().bg(active === key ? t.accent : clear))));
}
export function card(t, id) {
  return v_flex().id(id).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border);
}
export function cardHeader(t, title, right, sub) {
  return h_flex().px(T.pad.card).pt(T.pad.card).pb(T.sp.md).gap(T.sp.md).items_center()
    .child(v_flex().flex_1().min_w(0)
      .child(div().text_size(T.text.base).font_semibold().child(title))
      .when(Boolean(sub), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(sub))))
    .when(Boolean(right), (el) => el.child(right));
}
const SB_HOVER = (globalThis.__fvSbHover ??= {});
export function scrollY(id, el, { grow = true } = {}) {
  const area = el.id(id).overflow_y_scroll();
  const hot = Boolean(SB_HOVER[id]);
  return v_flex().relative().w_full().when(grow, (w) => w.flex_1().min_h(0))
    .child(grow ? area.flex_1().min_h(0) : area)
    .child(div().id(`${id}-sbzone`).absolute().top(2).bottom(2).right(0).w(10)
      .on_hover((h, cx) => { SB_HOVER[id] = h; cx.notify(); })
      .child(div().absolute().top(0).bottom(0).right(1).w(hot ? 6 : 3)
        .child(Scrollbar.vertical(id).mode(hot ? "always" : "scrolling").size_full())));
}
// The notice every screen shows above its content while fleetctl cannot be started (null when it can).
export function fleetctlBanner(t) {
  const text = fleetctlProblemText();
  if (!text || demo()) return null;
  return h_flex().id("mp-fleetctl-missing").gap(10).items_start().px(T.pad.card).py(10).rounded(T.r.panel)
    .bg(t.surface).border_1().border_color(BAD)
    .child(div().flex_none().pt(1).child(iconEl("alert", BAD, 14)))
    .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(text));
}
// Task P26.SS5.SH1.T1 (D4): the header of every page while the live store is down: "as of <time>" over the last values, or
// the plain sentence when there are none to show. Gone as soon as the connection is live again.
export function liveDownBanner(t, n = liveDownNote()) {
  if (!n) return null;
  return h_flex().id("mp-live-asof").gap(10).items_center().px(T.pad.card).py(6).rounded(T.r.panel)
    .bg(t.surface).border_1().border_color(n.kind === "reading" ? t.border : n.kind === "last" ? WARN : BAD)
    .child(div().flex_none().child(n.kind === "reading" ? iconEl("clock", t.dim, 14) : iconEl("alert", n.kind === "last" ? WARN : BAD, 14)))
    .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(n.text));
}
export function empty(t, text) {
  return div().px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(text);
}
export function fmtBytes(n) {
  if (!Number.isFinite(n)) return "?";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}
export const pct = (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : "–");
const pad = (n) => String(n).padStart(2, "0");
export function fmtTime(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fmtDate(iso) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (m) return `${months[Number(m[2]) - 1]} ${Number(m[3])}`;
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const today = new Date();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  return `${months[d.getMonth()]} ${d.getDate()}, ${time}`;
}
export function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
// opts.live (a liveAgent result) or opts.action makes the toast clickable: it takes you to that terminal
// (toast.js shows the terminal area and focuses it; a terminal outside this window opens as a peek).
export const termAction = (live) => (live?.address
  ? (live.remote || String(live.address).includes("/") ? { name: "terminal.peek", args: { terminal: live.address } } : { name: "agent.focus", args: { terminal: live.address } })
  : undefined);
// Task P4.SS1.SH1.T6: the same toast again while the first is still on screen is dropped, so repeated identical
// failures show one toast, not a stack of six ("That did not work / unknown option --machines").
export const TOAST_MS = 5000;
const TOASTS = (globalThis.__fvToasts ??= new Map());
export function toast(title, body, level = "info", opts = {}) {
  const now = opts?.now ?? Date.now();
  const key = `${level}\n${title}\n${body ?? ""}`;
  for (const [k, at] of TOASTS) if (now - at >= TOAST_MS) TOASTS.delete(k);
  if (TOASTS.has(key)) return false;
  TOASTS.set(key, now);
  const action = opts?.action ?? termAction(opts?.live);
  notify({ title, body, level, timeout: TOAST_MS, ...(action ? { action } : {}) });
  return true;
}
export function vmHealth(st, m = null) {
  // Task P10.SS1.SH1.T131: a degraded member (an upgrade that failed or has not finished) is Degraded, never Offline.
  if (m && machineDegraded(m)) return ["Degraded", WARN];
  // Task P10.SS1.SH1.T231: this window runs on this machine, so it is Online whatever its own stats read said (a read not
  // done yet or one that failed while the live store was down showed "prince-desktop (this machine) Offline").
  if (isHereMachine(m) && !st?.ok) return ["Online", OK];
  // Task P30.SS1.SH1.T32: nothing was heard from it, so whatever this window measured of it is old (its state says since when).
  if (m?.unheard) return ["Not connected", BAD];
  // From the local copy (T13); a connected machine with no recent watcher pass is Reachable with no stats, never Offline.
  // The copy's word wins over this window's own probe (the PC's probe of the containers failed and every row said Offline
  // beside "core: connected"); a good probe still tells Degraded.
  if (typeof m?.online === "boolean" && !(st?.ok)) return m.online ? (m.stale ? ["Reachable", OK] : ["Online", OK]) : ["Not connected", BAD];
  if (!st) return ["Checking", "#9aa3ad"];
  if (!st.ok) return st.err === "Measuring…" ? ["Checking", "#9aa3ad"] : ["Not connected", BAD];
  if (st.cpu > 90 || st.ram > 92 || st.disk > 92) return ["Degraded", WARN];
  return ["Online", OK];
}

// Balanced responsive grid: as many columns as fit (each at least `min` px), then rows are evened out.
export function gridCols(n, width, { min = 220, gap = 12, max = Infinity } = {}) {
  const fit = Math.max(1, Math.min(n, max, Math.floor((width + gap) / (min + gap))));
  const rows = Math.ceil(n / fit);
  const cols = Math.ceil(n / rows);
  return { cols, rows, w: Math.floor((width - gap * (cols - 1)) / cols) };
}
export function grid(id, items, width, opts = {}) {
  const n = items.length;
  if (!n) return div();
  const gap = opts.gap ?? 12;
  const { cols, rows, w } = gridCols(n, width, opts);
  const out = [];
  for (let r = 0; r < rows; r++) {
    const slice = items.slice(r * cols, r * cols + cols);
    const cells = slice.map((el, i) => v_flex().id(`${id}-c${r}-${i}`).flex_1().flex_basis(0).min_w(0).child(el.flex_1()));
    for (let k = slice.length; k < cols; k++) cells.push(div().id(`${id}-pad${r}-${k}`).flex_1().flex_basis(0));
    out.push(h_flex().id(`${id}-r${r}`).w_full().gap(gap).items_stretch().children(cells));
  }
  return v_flex().id(id).w_full().gap(gap).children(out);
}

// Main + side panel: side by side on wide views, stacked when narrow.
export const STACK_BELOW = 920;
export const splitRow = (width) => (width < STACK_BELOW ? v_flex().gap(16) : h_flex().gap(16).items_stretch());
export const sideCol = (el, width, w) => (width < STACK_BELOW ? el.w_full() : el.w(w).flex_none());

export function fmtTok(n) {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}K`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}
/**
 * Task P30.SS1.SH1.T63: the fleet's agents as every place names and counts them (crew.js crewOf): { running, working, asleep,
 * away }. The window's own live list of terminals says who runs, so the answer is the same whichever list of projects a page
 * holds, and it moves as soon as a terminal does. `projects`: the page's own list, else the last one the window read.
 */
export function crewNow(projects = crewProjects()) {
  const ix = turnIndex();
  let kept = CREWS.get(ix);
  if (!kept) CREWS.set(ix, (kept = new Map()));
  if (kept.has(projects)) return kept.get(projects);
  let list = null;
  try { if (!demo() && ix.terminalsListed() && ix.allTerminals().length) list = ix.allTerminals(); } catch {}
  const all = arr(projects), rows = all.flatMap((p) => arr(p?.agents).map((a) => ({ p, a })));
  const away = awayOf(ix), here = hereKeysNow();
  // Six places ask in their own draws, so the answer is kept while nothing it stands on moved. A terminal that starts, ends or
  // changes is seen at once; what only the projects' rows say may be CREW_KEEP_MS old.
  const sign = `${rows.length};${here};${[...away]};${SEEN.size};${list ? list.map((t) => [t.address, t.name, t.state, t.status?.state ?? t.status, t.foreground?.argv, Object.values(t.labels ?? {})].join("|")).join(";") : "none"}`;
  const last = LAST_CREW.get(all);
  if (last?.sign === sign && Date.now() - last.at < CREW_KEEP_MS) { kept.set(projects, last.crew); return last.crew; }
  CREW_WORK.crews++;
  const crew = crewOf({ rows, terminals: list, covers: (m) => coreCovers(m, ix), away, here,
    live: (p, a) => liveAgent(p, a.name, ix), old: oldSign, make: (t) => crewRowOf(t, all), seen: (k) => SEEN.get(k)?.at ?? null, ran: away.size ? [...SEEN.values()].filter((x) => x.on) : [] });
  LAST_CREW.set(all, { sign, at: Date.now(), crew });
  kept.set(projects, crew);
  return crew;
}
const CREWS = new WeakMap();
/**
 * Task P31.SS1.SH1.T5: a number that moves when an agent's state, name or place does, or one comes or goes, and stands still
 * otherwise. Herdr's lists give no such sign, so all that shows agents was worked out again at every draw. Read once a turn, from
 * the lists the turn has read. A title counts only where it is the name shown: a harness changes it several times a second.
 */
export function statusRev(ix = turnIndex()) {
  let rev = REVS.get(ix);
  if (rev !== undefined) return rev;
  const list = (read) => { try { return arr(read()); } catch { return []; } };
  const text = JSON.stringify([
    list(ix.allAgents).map((a) => [a.address, a.status, a.focused, a.space, a.space_name, a.tab, a.tab_name || a.title || a.program?.name, a.app ?? a.program?.name]),
    list(ix.allTerminals).map((t) => [t.address, t.name, t.state, t.status?.state ?? t.status, t.foreground?.argv, t.labels]),
    list(() => [...ix.machineLinks()]), [...awayOf(ix)], hereKeysNow(),
  ]);
  if (text !== STATUS_SIGN.text) { STATUS_SIGN.text = text; STATUS_SIGN.rev++; }
  REVS.set(ix, STATUS_SIGN.rev);
  return STATUS_SIGN.rev;
}
const REVS = new WeakMap();
const STATUS_SIGN = { text: null, rev: 0 };
/** How often the crew was worked out and gone through by project (test/p30-t62-crew-once.test.ts checks that a draw does each once). */
export const crewWork = () => ({ ...CREW_WORK });
const CREW_WORK = { crews: 0, indexes: 0 };
const LAST_CREW = new WeakMap(); // a list of projects -> its last crew
const CREW_KEEP_MS = 1000;
// The agents whose terminals this window saw, by crew.js agentKey: { at: when last, on: ran at the last look at its machine, name,
// p, a, machine, task, word } (crewBrief). It names the agents of a machine that was cut off, one no project listed yet too.
const SEEN = (globalThis.__fvCrewSeen ??= new Map());
export const hereKeysNow = () => [LIVE.here, HERE.m?.name, HERE.m?.host, hereFleetName()].filter(Boolean);
/** The projects for a place that holds no list of its own (the LCARS bars, Topology, Machines). */
export const crewProjects = () => (liveUsable() && liveProjectsReady() ? liveProjectsNow() : LAST_ALL.list);
const LAST_ALL = (globalThis.__fvLastAll ??= { list: [] });
// An agent whose terminal runs and that no project lists yet (it started a moment ago): under its spacedock, else loose.
function crewRowOf(t, projects) {
  const machine = addrMachine(t.address), dock = String(t.labels?.["fleet.spacedock"] ?? "");
  const a = terminalAgent({ address: t.address, machine, name: t.name ?? null, app: t.labels?.["fleet.class"], state: null, folder: t.cwd ?? "", fleet: machine ?? "local",
    launched: "fleetcommand", role: t.labels?.["fleet.role"] ?? null, task: t.labels?.["fleet.task"] ?? null });
  const named = dock ? projects.filter((p) => p && !p.loose && String(p.name).toLowerCase() === dock.toLowerCase()) : [];
  const p = named.find((x) => machKey(x.fleet, hereKeysNow()) === machKey(machine)) ?? named[0]
    ?? (dock ? { name: dock, slug: spacedockSlug(machine ?? "local", dock), fleet: machine ?? "local", local: !machine, agents: [a], tasks: [], machines: [] }
      : { name: a.name, slug: looseSlugOf(t.address), loose: true, fleet: machine ?? "local", agents: [a], tasks: [], machines: [] });
  return { p, a };
}
// A terminal of the core as the pages take a live agent.
function coreLive(x, ix = turnIndex()) {
  const address = String(x.address), machine = addrMachine(address);
  try { const w = ix.agentAt(address); if (w) return w; } catch {}
  return { address, status: x.status ? hcStatus({ status: x.status, agent: x.agent }) : "idle", starting: !x.status, name: x.name ?? null, app: x.labels?.["fleet.class"] ?? x.agent ?? null, remote: Boolean(machine), machine };
}
/** Whether the window has the core's list of terminals, so the crew is the live one. */
export const terminalsKnown = (ix = turnIndex()) => { try { return !demo() && ix.terminalsListed() && ix.allTerminals().length > 0; } catch { return false; } };
/** The live view of an agent the crew says runs. */
export function crewLive(r) {
  if (r?.terminal) return coreLive(r.terminal);
  return r ? liveAgent(r.p, r.a.name) ?? { address: r.address, status: r.state, starting: r.state === "starting", remote: Boolean(r.machine), machine: r.machine } : null;
}
/** The crew of one project, on every machine that holds a copy of it. */
export function crewOfProject(p, projects = crewProjects()) {
  const ix = crewIndex(crewNow(projects));
  return ix.by.get(p?.loose ? `slug\0${p.slug}` : `name\0${String(p?.name).toLowerCase()}`) ?? ix.none;
}
// A crew by project, made once for each crew: a list of projects asks for every one of them in one draw, and each asking went
// through every agent of the fleet (task P30.SS1.SH1.T62). `off`: the ended ones by project and name.
const CREW_INDEX = new WeakMap();
function crewIndex(c) {
  let ix = CREW_INDEX.get(c);
  if (ix) return ix;
  CREW_WORK.indexes++;
  const fresh = () => ({ running: [], working: [], asleep: [], ended: [], away: c.away.map((m) => ({ ...m, rows: [] })) });
  ix = { by: new Map(), none: fresh(), off: new Map() };
  const put = (r, add) => {
    for (const k of [`slug\0${r.p?.slug}`, ...(r.p?.loose ? [] : [`name\0${String(r.p?.name).toLowerCase()}`])]) {
      let g = ix.by.get(k);
      if (!g) ix.by.set(k, (g = fresh()));
      add(g);
    }
  };
  for (const what of ["running", "working", "asleep", "ended"]) for (const r of c[what]) put(r, (g) => g[what].push(r));
  c.away.forEach((m, i) => { for (const r of m.rows) put(r, (g) => g.away[i].rows.push(r)); });
  for (const r of c.ended) { const k = `${r.p?.slug}\0${r.a?.name}`; if (!ix.off.has(k)) ix.off.set(k, r); }
  CREW_INDEX.set(c, ix);
  return ix;
}
/** "4 agents": how many of a project run now, for a list of projects (it was every row kept of it, the ended ones too). */
export const agentsText = (p) => { const n = crewOfProject(p).running.length; return `${n} agent${n === 1 ? "" : "s"}`; };
const clockText = (ms) => asOfText(ms).replace(/^as of /, "");
/** Since when a machine was not heard from: "since 14:20", or "since 21 Dec 14:20" when it is not today. */
export const sinceText = (ms) => (ms ? `since ${clockText(ms)}` : "");
/**
 * An agent that does not run, in words: "Asleep since 21 Dec 14:20", "Ended since 09:37" when this window saw it end, else
 * "Ended · last word 09:12": when it ended is not known then, and is not made up.
 */
export const offText = (r) => { const w = wordText(r.word); return r.since ? `${w} ${sinceText(r.since)}` : r.heard ? `${w} · last word ${clockText(r.heard)}` : w; };
/** "since 10:05" or "since 21 Dec": the explorer's second line has room for one of them; its hint has the whole. */
export const shortSince = (ms) => (ms ? sinceText(ms).replace(/( [A-Z][a-z]{2}),? \d\d:\d\d$/, "$1") : "");
export const offShort = (r) => (r.since ? shortSince(r.since) : r.heard ? `last word ${clockText(r.heard)}`.replace(/( [A-Z][a-z]{2}),? \d\d:\d\d$/, "$1") : wordText(r.word));
/** The same for a project's row that is in no list of the crew. */
export const offTextOf = (a) => { const ms = Date.parse(a?.asleepSince || a?.at || "") || null; return offText({ word: a?.asleep ? "asleep" : "ended", since: a?.asleep ? ms : null, heard: ms }); };
/** The topology's fleets with the agents as the crew has them, a machine not heard from marked so. */
export function topologyWithCrew(fleets) {
  if (!terminalsKnown() && !(liveUsable() && liveProjectsReady())) return arr(fleets); // no list to go by: the tree as fleetctl answered it
  const c = crewNow(), lost = new Map(c.away.filter((x) => !x.old).map((x) => [machKey(x.machine), x.since]));
  const heard = arr(fleets).map((f) => (f?.reachable && !f.local && lost.has(machKey(f.name)) ? { ...f, reachable: false, unheard: true, reason: heardText(lost.get(machKey(f.name))), spacedocks: [] } : f));
  return topologyOfCrew(heard, c, hereKeysNow());
}
/**
 * The crew in short: who runs (`who`), what each does and which machines are away (`all`), and what the window says of it
 * outside itself (`said`, shared "mp.crew"): livestart.js looks at it every second.
 */
export function crewBrief() {
  try {
    const c = crewNow();
    agentsKnown(); // whatever page is open: the last counts are at hand when the store goes
    // When each terminal was seen last: since when an agent that ends from now on is stopped.
    const now = Date.now(), here = hereKeysNow();
    const on = new Set(), lost = new Set(c.away.filter((m) => !m.old).map((m) => machKey(m.machine, here)));
    for (const r of c.running) if (r.terminal) {
      const k = agentKey(machKey(r.machine, here), r.p, r.name, r.a);
      on.add(k);
      SEEN.set(k, { at: now, on: true, name: r.name, p: r.p, a: r.a, machine: r.machine, task: r.task, word: r.word });
    }
    for (const [k, x] of SEEN) {
      const heard = !lost.has(k.split("\0")[0]) && coreCovers(x.machine, turnIndex());
      if (heard && !on.has(k)) x.on = false; // its machine is heard from and it does not run: it ended
      if (heard && now - x.at > 24 * 3600000) SEEN.delete(k);
    }
    return { who: c.running.map((r) => r.key).join("|"), all: signOf(c),
      said: { working: c.working.length, running: c.running.length, asleep: c.asleep.length, names: c.working.map((r) => r.name), away: c.away.filter((m) => !m.old).map((m) => m.machine), unheard: c.away.reduce((n, m) => n + m.rows.length, 0) } };
  } catch { return null; }
}
/**
 * The agents running now and of them the ones working, each once: what every bar and tile shows (the crew, crew.js). A
 * finished agent is in neither, nor is one that is starting in the working ones, as `fleetctl agent ls` says it.
 */
export function runningAgents(projects, live = liveAgent) {
  const c = live === liveAgent ? crewNow(projects) : crewOf({ rows: arr(projects).flatMap((p) => arr(p?.agents).map((a) => ({ p, a }))), live: (p, a) => live(p, a.name) });
  return { running: c.running.length, working: c.working.length };
}
/**
 * The same while the store does not answer (task P30.SS2.SH1.T11): an agent only the store tells of was dropped from the count a
 * minute after the store went, "0 of 0 running" under a banner that said the last values stand. Those counted last and not heard
 * of since stay, and `at` is when they were; null when every one is known now. So too for the moment after the store is back,
 * until the machines have said something new. `kept`: the rows of those that stay, as the crew had them, the sleeping ones too
 * (word "asleep"; they are not among the running): every figure and list that names what the agents do adds them, or the card
 * said "26 working" over "0 waiting for orders" and a list of none.
 */
export function agentsKnown(projects) {
  const c = crewNow(projects), out = { running: c.running.length, working: c.working.length, at: null, kept: [] };
  if (!storeAway()) {
    noteHeard(c);
    return out;
  }
  // One of a machine not heard from may stand in no list at all: what the store held of it says "ended" then (livepages.js pageValues).
  const on = new Set([...c.running, ...c.asleep].map(heardKey)), unheard = new Set(c.away.flatMap((m) => m.rows.map((r) => r.key))), gone = new Set(c.away.filter((m) => !m.old).map((m) => machKey(m.machine, hereKeysNow())));
  for (const [k, r] of HEARD.by) if (!on.has(k) && (unheard.has(k) || gone.has(k.split("\0")[0]))) {
    out.kept.push(r); out.at = HEARD.at;
    if (r.word !== "asleep") out.running++;
    if (r.word === "working") out.working++;
  }
  return out;
}
/** Whether the store does not answer, or is back so lately that the machines may have said nothing new yet. */
function storeAway(now = Date.now()) {
  if (demo() || !liveJoined()) return false;
  return liveDown() || (LIVE.backAt != null && now >= LIVE.backAt && now - LIVE.backAt < 2 * SIGN_MS);
}
/**
 * What was last known of a machine while the store does not answer (task P30.SS2.SH1.T11), for a page that shows the last values
 * and says of when they are; null when what the pages have is current. A machine that is off while the store answers gives null
 * too: it is gone, not unheard. { agents, agentsAt, spend, spendAt }:
 *  - agents: [{ slug, project, name, task, word }], those that ran or slept when the crew was counted last (`agentsAt`, ms) and
 *    were not heard of since; `word` is crew.js agentWord's. [] when it had none; null, with agentsAt null, when this window
 *    never saw them: that is "not known", never "none".
 *  - spend: { panel, usage, history }, each report's JSON as the store held it last, or null for one that is not there or that
 *    failed; `spendAt`: up to when the store told everything (ms), or null. null for this machine, whose own are current.
 */
export function lastKnown(fleet) {
  if (!storeAway()) return null;
  const here = fleet == null || isLocalFleet(fleet), silent = !here && silentSince(fleet) !== undefined;
  const mine = machKey(here ? null : fleet, hereKeysNow());
  // A sleeping agent of a machine not heard from is still in the crew's own list, so it is not among the kept ones.
  const asleep = silent ? crewNow().asleep.map((r) => ({ ...r, name: r.a?.name, word: "asleep" })) : [];
  const kept = [...agentsKnown().kept, ...asleep].filter((r) => machKey(r.machine, hereKeysNow()) === mine);
  if (!kept.length && !silent) return null;
  const read = (kind) => { const r = liveSpendRead(fleet, kind); return r.ok ? r.json : null; };
  return {
    agents: HEARD.at ? kept.map((r) => ({ slug: r.p?.slug ?? null, project: r.p?.name ?? null, name: String(r.name), task: String(r.task || r.a?.task || "").replace(/@.*$/, "") || null, word: r.word })) : null,
    agentsAt: HEARD.at || null,
    spend: silent ? { panel: read("panel"), usage: read("usage"), history: read("history") } : null,
    // Its own last time until it reports: once the store is back, "up to when the store told" is now, and its old
    // figures are not of now (task P30.SS2.SH3.T5).
    spendAt: silent ? (silentSince(fleet) ?? (LIVE.state?.phase === "live" ? null : storeHeardAt())) : null,
  };
}
const heardKey = (r) => agentKey(machKey(r.machine, hereKeysNow()), r.p, r.name ?? r.a?.name, r.a);
/**
 * What is kept of a crew row for the time the store is away: the names, numbers and words a list shows, and no more. The
 * rows themselves hold their whole project with its plan, and keeping them kept every one of those (task P30.SS2.SH3.T5).
 */
const heardRow = (r) => ({
  machine: r.machine, word: r.word, name: r.name ?? r.a?.name, task: r.task, listed: r.listed, address: r.address, state: r.state,
  p: { slug: r.p?.slug, name: r.p?.name, fleet: r.p?.fleet, path: r.p?.path, loose: r.p?.loose },
  a: { name: r.a?.name, role: r.a?.role, task: r.a?.task },
});
// By the crew itself, and weakly: the same crew is not cut down again, and none is held here.
const HEARD_OF = new WeakMap();
/** Keeps the crew `c` as the last one counted, while the store answers: one crew, the newest. */
function noteHeard(c) {
  HEARD.at = Date.now();
  let by = HEARD_OF.get(c);
  if (!by) HEARD_OF.set(c, (by = new Map([...c.running, ...c.asleep.map((r) => ({ ...r, name: r.a?.name, word: "asleep" }))].map((r) => [heardKey(r), heardRow(r)]))));
  HEARD.by = by;
}
const HEARD = (globalThis.__fvCrewHeard ??= { at: 0, by: new Map() });
/** The agents running now by class ({ "claude-code": 3 }), each once, as runningAgents counts them. */
/** The Director's numbers as the local copy holds them, with the machine whose charter has them; null when no copy has any. */
export function liveDirector(projects = liveProjectsNow()) {
  const p = arr(projects).find((x) => x?.director);
  return p ? { doc: p.director, fleet: p.fleet } : null;
}
/**
 * The copy of a project that holds a task's berth: this one, else another machine's of the same name. A Task worked on the PC
 * said "No berth yet" on the Mac (task P30.SS1.SH1.T13). { p, berth } or null.
 */
export function berthHome(p, id, projects = liveProjectsNow()) {
  for (const q of [p, ...arr(projects).filter((x) => x && x !== p && x.name === p?.name && x.fleet !== p?.fleet)]) {
    const berth = arr(q?.berths).find((b) => String(b?.task) === String(id) && b.branch);
    if (berth) return { p: q, berth };
  }
  return null;
}
export function runningByClass(projects, live = liveAgent) {
  const out = {};
  const rows = live === liveAgent ? crewNow(projects).running : fleetAgents(projects).filter(({ p, a }) => live(p, a.name));
  for (const r of rows) {
    const c = String(r.terminal?.labels?.["fleet.class"] || r.a.class || "claude-code");
    out[c] = (out[c] ?? 0) + 1;
  }
  return out;
}
// Agents are fleet-wide in fleetctl (one registry per fleet home), and every spacedock of a fleet carries
// the same list. Fleet-wide counts and lists take each agent once: [{ p, a }] with the first spacedock.
export function fleetAgents(projects) {
  const seen = new Set();
  const out = [];
  for (const p of projects ?? []) {
    for (const a of p?.agents ?? []) {
      if (isWatcher(a)) continue;
      const k = a.term ? `term\0${a.term.address}` : p.loose ? `loose\0${p.slug}` : `${p.fleet ?? "local"}\0${a.name}`;
      // The First Mate is in its spacedock's list and, by its terminal, among the loose agents: one agent (P30.SS1.SH1.T63).
      const at = a.term?.address ?? a.address, same = at ? `at\0${at}\0${a.name}` : k;
      if (seen.has(k) || seen.has(same)) continue;
      seen.add(k); seen.add(same);
      out.push({ p, a });
    }
  }
  return out;
}

/** Whether a page lists this agent: one whose terminal ended is history, not an agent (task P30.SS1.SH1.T27). */
export const isListed = (p, a) => !a?.ended || Boolean(liveAgent(p, a.name));
export const listedAgents = (projects) => fleetAgents(projects).filter(({ p, a }) => isListed(p, a));
/** One project's agents as its pages list and count them. */
export const agentsOf = (p) => arr(p?.agents).filter((a) => isListed(p, a));

// `fleetctl usage --json` is per day and provider ({days:[{agents:{claude:{...}}}]}), not per agent name.
// Totals per provider, in the shape the screens read ({engine, input, output, cache_read, cache_write, sessions, last}).
export function usageByEngine(report) {
  const out = {};
  for (const d of arr(report?.days)) {
    for (const [engine, u] of Object.entries(d?.agents ?? {})) {
      const t = (out[engine] ??= { engine, input: 0, output: 0, cache_read: 0, cache_write: 0, sessions: 0, last: null });
      t.input += Number(u?.input) || 0;
      t.output += Number(u?.output) || 0;
      t.cache_read += Number(u?.cacheRead) || 0;
      t.cache_write += Number(u?.cacheWrite) || 0;
      if (!t.last || String(d.day) > t.last) t.last = String(d.day);
    }
  }
  return out;
}
// What the spacedock's folder used, by provider (`fleetctl usage --json --under <path> --repo <path>`), with the
// per-folder totals (`folders`) and the terminals of the fleet (`terminals`, from `agent ls --json`) that
// `agentUsageFrom` needs to tell the agents apart. Both ride along as hidden properties, so the object still
// lists only providers. Null when the usage call fails.
export async function loadUsageByEngine(project) {
  const fleet = isLocalFleet(project?.fleet) ? {} : { fleet: project.fleet };
  const [u, t] = await Promise.all([
    hp(["usage"], { ...fleet, json: true, repo: project?.path || undefined, under: project?.path || undefined }, 120000),
    hp(["agent", "ls"], { ...fleet, json: true }, 20000).catch(() => ({ ok: false, json: null })),
  ]);
  if (!(u.ok && u.json)) return null;
  const out = usageByEngine(u.json);
  Object.defineProperty(out, "folders", { value: arr(u.json.folders), enumerable: false });
  Object.defineProperty(out, "terminals", { value: t.ok ? arr(t.json) : [], enumerable: false });
  return out;
}
// Local processor, memory and disk (`fleetctl stats --json --path <home>`): the disk is the home folder's, not the app's current folder.
// It comes with the fleet-wide refresh (plan task 157): no program of its own.
export async function loadLocalStats() {
  // Beside the local copy nothing asks `screen fleet`, which carried these: this machine's own figures alone (0.2 s).
  if (liveListed() || liveUsable()) {
    await primeFleetHome();
    const r = await readNow(["stats"], { json: true, path: statsPath() }, 15000).catch(() => null); // shared by every window (T237)
    return r?.ok && r.json && typeof r.json === "object" ? { ok: true, out: "", json: r.json } : { ok: false, out: "", json: null };
  }
  const f = await fleetData();
  return f?.stats && typeof f.stats === "object" ? { ok: true, out: "", json: f.stats } : { ok: false, out: "", json: null };
}
// The usage of one agent: the sessions that ran in the folder of one of its own terminals (its berth), and
// nothing else. The logs say where a session ran, not who the agent was, so an agent with no terminal in the
// list, or with no session there, has no figures (null) rather than its provider's totals.
const folderKey = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export function agentUsageFrom(usage, agents, name) {
  const a = arr(agents).find((x) => x.name === name);
  if (!a) return null;
  const engine = a.app === "codex" || a.class === "codex" ? "codex" : "claude";
  const roots = arr(usage?.terminals).filter((t) => String(t?.name ?? "") === name && t?.cwd).map((t) => folderKey(t.cwd));
  if (!roots.length) return null;
  const mine = arr(usage?.folders).filter((f) => f?.agent === engine && roots.some((r) => folderKey(f.cwd) === r || folderKey(f.cwd).startsWith(`${r}/`)));
  if (!mine.length) return null;
  const sum = (k) => mine.reduce((n, f) => n + (Number(f[k]) || 0), 0);
  return { engine, input: sum("input"), output: sum("output"), cache_read: sum("cacheRead"), cache_write: sum("cacheWrite"), sessions: sum("sessions"), last: null };
}
export const usageTotal = (u) => (u ? (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write || 0) : 0);

// ------------------------------------------------------------ machine terminal (VM view → Terminal tab)
const termName = (vm) => `vm-${vm}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }
export function bindBlocks(children, { gap = 0 } = {}) {
  const tree = JSON.parse(JSON.stringify(layout()));
  const walk = function walk(n) { if (!n || typeof n !== "object") return null; if (n.id === "mp-vmterm") return n; for (const c of n.children ?? []) { const f = walk(c); if (f) return f; } return null; };
  const col = walk(tree);
  if (!col) return false;
  const key = (list) => JSON.stringify((list ?? []).map((c) => [c.id, c.content, c.size ?? null]));
  if (key(col.children) === key(children) && (col.gap ?? 0) === gap) return true;
  col.children = children;
  col.gap = gap;
  keepCenter(tree);
  return exec("herdr-app", ["do", "layout.set", "--layout", JSON.stringify(tree)], { timeout: 20000 }).then(() => true).catch(() => { run("layout.set", { layout: tree }); return true; });
}
export const termBlock = (id, content, size) => ({ id, type: "block", radius: 10, border: { width: 1, color: "border" }, background: "background", content, ...(size ? { size: { px: size } } : {}) });
function bindTerminalBlock(content) { return bindBlocks([termBlock("mp-vmterm-term", content)]); }
export { parseJson, sleepMs, termName };
export async function connectVm(vm) {
  setShared("mp.vmterm", { vm, state: "connecting", at: Date.now() });
  await bindTerminalBlock({ mod: MOD, props: { role: "vmterm-empty" } });
  showCenter("mp-vmterm");
  const name = termName(vm);
  let t = parseJson((await hc(["get", name, "--json"]).catch(() => ({ stdout: "" }))).stdout);
  if (!t || t.state !== "live") {
    if (t) await hc(["rm", name]).catch(() => {});
    const r = await hc(["run", "--bg", "--json", "--name", name, "--no-parent", "--outlive-parent", "--", "ssh", sshAlias(vm)]).catch((e) => ({ stdout: "", stderr: String(e) }));
    t = parseJson(r.stdout);
    if (!t?.address) { setShared("mp.vmterm", { vm, state: "error", err: (r.stderr || "Could not start ssh").trim(), at: Date.now() }); return; }
  }
  for (let i = 0; i < 6; i++) {
    const g = parseJson((await hc(["get", name, "--json"]).catch(() => ({ stdout: "" }))).stdout);
    if (g && g.state !== "live") {
      const out = (await hc(["read", t.address, "--lines", "6"]).catch(() => ({ stdout: "" }))).stdout.trim().split("\n").filter(Boolean).slice(-3).join(" ");
      setShared("mp.vmterm", { vm, state: "error", err: out || `ssh exited (${g.exit_code ?? "?"})`, at: Date.now() });
      await bindTerminalBlock({ mod: MOD, props: { role: "vmterm-empty" } });
      return;
    }
    if (i >= 2) break;
    await sleepMs(500);
  }
  setShared("mp.vmterm", { vm, state: "live", address: t.address, at: Date.now() });
  await bindTerminalBlock({ terminal: t.address });
  run("pane.focus", { terminal: t.address });
}
function sleepMs(ms) { return execFleetctl(["screen", "sleep", String(ms)], { timeout: ms + 5000 }).catch(() => null); }

// Installs the SSH key on a machine in the same full-size block as its terminal.
export async function installKey(vm) {
  if (!engineHas("vm", "trust")) { toast("Not available yet", engineMissing(["vm", "trust"]).err, "error"); return; }
  setShared("mp.view", { kind: "vm", name: vm, tab: "editor" });
  setShared("mp.vmterm", { vm, state: "connecting", label: `Installing SSH key on ${vm}…`, at: Date.now() });
  await bindTerminalBlock({ mod: MOD, props: { role: "vmterm-empty" } });
  showCenter("mp-vmterm");
  const name = `vmkey-${vm}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
  await hc(["rm", name]).catch(() => {});
  const r = await hc(["run", "--bg", "--json", "--name", name, "--no-parent", "--outlive-parent", "--",
    fleetctlBin(), ...fleetctlArgv(), "vm", "trust", vm]).catch((e) => ({ stdout: "", stderr: String(e) }));
  const t = parseJson(r.stdout);
  if (!t?.address) { setShared("mp.vmterm", { vm, state: "error", err: (r.stderr || "Could not start").trim(), retry: "key", at: Date.now() }); return; }
  await bindTerminalBlock({ terminal: t.address });
  run("pane.focus", { terminal: t.address });
  for (let i = 0; i < 300; i++) {
    await sleepMs(2000);
    const g = parseJson((await hc(["get", name, "--json"]).catch(() => ({ stdout: "" }))).stdout);
    if (!g || g.state === "live") continue;
    const out = (await hc(["read", t.address, "--lines", "8"]).catch(() => ({ stdout: "" }))).stdout.trim().split("\n").filter(Boolean).slice(-3).join(" ");
    if (g.exit_code === 0) {
      setShared("mp.vmterm", { vm, state: "connecting", label: "SSH key installed. Opening the editor…", at: Date.now() });
      await (await modOf("editor", () => import("./editor.js"))).openEditor(vm);
    } else {
      setShared("mp.vmterm", { vm, state: "error", err: out || `exit code ${g.exit_code}`, retry: "key", at: Date.now() });
      await bindTerminalBlock({ mod: MOD, props: { role: "vmterm-empty" } });
    }
    return;
  }
}

// ------------------------------------------------------------ loose agents and logins
export const looseSlug = (name) => `agent-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

// Runs a program in the full-size terminal block (same block the machine terminal uses).
export async function runInBlock(view, name, argv, afterStart) {
  setShared("mp.view", view);
  setShared("mp.vmterm", { vm: view.title ?? name, state: "connecting", label: view.label ?? "Starting…", at: Date.now() });
  await bindTerminalBlock({ mod: MOD, props: { role: "vmterm-empty" } });
  showCenter("mp-vmterm");
  await hc(["kill", name]).catch(() => {});
  await hc(["rm", name]).catch(() => {});
  const r = await hc(["run", "--bg", "--json", "--name", name, "--no-parent", "--outlive-parent", "--", ...argv]).catch((e) => ({ stdout: "", stderr: String(e) }));
  const t = parseJson(r.stdout);
  if (!t?.address) { setShared("mp.vmterm", { vm: view.title ?? name, state: "error", err: (r.stderr || "Could not start").trim(), at: Date.now() }); return null; }
  await bindTerminalBlock({ terminal: t.address });
  run("pane.focus", { terminal: t.address });
  if (afterStart) await afterStart(t.address);
  return t.address;
}

// Log in to an engine provider: its own login flow opens the provider's page in the browser.
export async function loginProvider(provider) {
  const claude = provider === "claude";
  const eng = engineOf(provider);
  await runInBlock({ kind: "login", provider, title: eng.name, label: `Starting ${eng.name} login…` },
    `login-${provider}`, eng.login,
    claude ? async (addr) => { await sleepMs(2500); await hc(["send", addr, "/login"]).catch(() => {}); } : null);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./lib.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("lib", SELF_MOD);
