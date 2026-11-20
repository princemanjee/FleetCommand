// Shared by every part of the fleet-view layout: paths, fleetctl calls, data loading,
// navigation, design tokens and small UI building blocks.
import { T } from "./tokens.js";
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { exec, home, appHome, readTextFile, shared, setShared, agents, spaces, panes, run, notify, watchFolder, hc, layout } from "herdr";
import * as fs from "fs/promises";
import { DEMO_MACHINES, DEMO_STATS, DEMO_PROJECT, DEMO_EVENTS, DEMO_LIVE, DEMO_SECRETS, DEMO_USES, DEMO_LOOSE, DEMO_LOOSE_EVENTS, DEMO_LOCKS, demoBigProject, demoMachines, demoStats, DEMO_MANY_LOCKS } from "./demo.js";

// Design preview mode (set by the dev bridge): in-memory demo data, nothing on disk.
export const demo = () => Boolean(shared("mp.demo"));
// Live sizes of the parts the tutorial points at (filled by on_size_change in each part).
export const tourSizes = () => (globalThis.__fvRects ??= {});
export const measure = (key) => (size) => { tourSizes()[key] = { w: size.width, h: size.height }; };

export const MOD = "fleet-view";
export const icon = (name) => `mods/${MOD}/icons/${name}.svg`;
const slash = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
// The disk the status bar measures: the one holding the user's home folder (not fleetctl's current folder).
export const statsPath = () => String(home() ?? "") || undefined;
export const fleetctlBin = () => "fleetctl";
// The fleet home (settings, secrets, the screens' own files): `fleetctl fleet home` says where it is, so a
// FLEET_HOME override is honoured. Until that answer is in (primeFleetHome), the platform default is used.
const FH = (globalThis.__fvFleetHome ??= { dir: null, p: null });
export function defaultFleetHome(platform = (typeof process !== "undefined" ? process.platform : "")) {
  const h = slash(home());
  if (platform === "win32") return `${h}/AppData/Local/FleetCommand`;
  if (platform === "darwin") return `${h}/Library/Application Support/FleetCommand`;
  return `${h}/.local/share/fleetcommand`;
}
export const fleetHome = () => FH.dir ?? defaultFleetHome();
export function primeFleetHome() {
  FH.p ??= (async () => {
    const r = await fleetctl(["fleet", "home"], { json: true });
    const dir = r.ok && typeof r.json?.home === "string" ? slash(r.json.home) : "";
    if (dir) FH.dir = dir; else FH.p = null; // not answered: use the default now, ask again next time
  })();
  return FH.p;
}
export function resetFleetHome() { FH.dir = null; FH.p = null; }
// Files the screens keep for one spacedock (activity cache, nudges, handoff notes, status), in the fleet home.
export const projectsRoot = () => `${fleetHome()}/screen/projects`;
export const projectDir = (slug) => `${projectsRoot()}/${String(slug ?? "").replace(/[^A-Za-z0-9._-]/g, "-")}`;
export const hpCmd = () => fleetctlBin();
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
export async function openPath(target) {
  const r = await exec(openerFor(hostOs()), [String(target)]);
  // explorer.exe exits 1 even when it opened the folder.
  if (r && r.code && hostOs() !== "windows") throw new Error(String(r.stderr || `exit ${r.code}`));
  return r;
}

// ------------------------------------------------------------ navigation
// shared("mp.view"): { kind: "project", slug, tab } | { kind: "vm", name, tab } | { kind: "secrets" } | { kind: "settings" }
// | { kind: "dashboard" } (global overview; the start view when no project is open)
export const view = () => shared("mp.view") ?? (shared("mp.project") ? { kind: "project", slug: shared("mp.project"), tab: "overview" } : { kind: "dashboard" });
// The project whose conversation and data are shown: the open project, else the last one opened.
export const currentSlug = () => { const v = shared("mp.view"); return (v?.kind === "project" && v.slug) || (shared("mp.project") ?? null); };
export function selectProject(slug, tab) {
  setShared("mp.project", slug);
  const v = view();
  setShared("mp.view", { kind: "project", slug, tab: tab ?? (v.kind === "project" ? v.tab : null) ?? "overview" });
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
    import("./shortcuts.js").then((s) => s.focusTo(z, { by: "restore" })).catch(() => {});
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
export const openMailbox = () => setShared("mp.view", { kind: "mailbox" });
export const openDashboard = () => setShared("mp.view", { kind: "dashboard" });
// Command palette (Ctrl+K; again closes). Lazy import: palette.js imports this file.
export const openPalette = () => import("./palette.js").then((m) => m.openPaletteToggle());
// An agent that needs you: live "blocked" or an open question/approval (attention.js publishes mp.waiting).
export const isWaiting = (name, live) => live?.status === "blocked" || (shared("mp.waiting") ?? []).some((w) => w.name === name);
export function showCenter(child) {
  run("layout.select", { stack: "mp-center", child });
  setShared("mp.center", child);
}
export const centerShown = () => shared("mp.center") ?? "mp-view";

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
const NO_ENGINE_COMMAND = new Set([
  "lock", "unlock", "limits", "maintain", "install",
  "vm add", "vm set", "vm sudo", "vm password", "vm rm", "vm trust",
  "project attach", "project detach", "project docs", "project rm",
  "worktree merge", "worktree prune", "worktree diff",
  "mr show", "mr approve", "mr comment",
  "task note", "task assign", "task release", "task handoff", "task rm",
  "nudges flush",
]);
const engineKey = (positional) => {
  const [a, b] = (positional ?? []).map(String);
  if (NO_ENGINE_COMMAND.has(a)) return a;
  return b !== undefined && NO_ENGINE_COMMAND.has(`${a} ${b}`) ? `${a} ${b}` : null;
};
export const engineHas = (...positional) => engineKey(positional) === null;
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
//   agent set|rm               the roster is fleet-wide: no spacedock option
//   secret share               --with <agent>: one call for each agent of the spacedock
//   say <text>                 say <to> <text> --from <name> --root <path>; no --task
//   usage                      --repo <path>
//   project set                spacedock set <name>
function spacedockOf(p, resolve) {
  const sd = resolve(p);
  if (!sd) throw new Error(`unknown spacedock ${p}`);
  return sd;
}
export function toFleetctlCalls(positional, options = {}, resolve = cachedSpacedock) {
  const pos = (positional ?? []).map(String);
  const opts = { ...(options ?? {}) };
  const [a, b] = pos;
  const scoped = (a === "task" && ["start", "block", "done", "set"].includes(b))
    || (a === "agent" && (b === "set" || b === "rm"))
    || (a === "secret" && b === "share")
    || (a === "say" && pos.length === 2)
    || a === "usage"
    || (a === "project" && b === "set");
  if (!scoped || !("p" in opts || "as" in opts)) return [{ positional: pos, options: opts }];
  const { p, as, to } = opts;
  for (const k of ["p", "as", "reason", "note", "to", "task"]) delete opts[k];
  const call = (words, extra, sd) => ({
    positional: sd && !isLocalFleet(sd.fleet) && opts.fleet === undefined ? ["--fleet", String(sd.fleet), ...words] : words,
    options: { ...opts, ...extra },
  });
  if (a === "agent") return [call(pos, {})];
  const sd = spacedockOf(p, resolve);
  if (a === "task") return [call(pos, { root: sd.path }, sd)];
  if (a === "usage") return [call(pos, { repo: sd.path }, sd)];
  if (a === "project") return [call(["spacedock", "set", sd.name], {}, sd)];
  if (a === "say") return [call(["say", to ? String(to) : "all", pos[1]], { ...(as ? { from: as } : {}), root: sd.path }, sd)];
  const who = opts.with ? [String(opts.with)] : (sd.agents ?? []).map((x) => String(x?.name ?? "")).filter(Boolean);
  return who.map((w) => call(pos, { with: w }, sd));
}

// `input`: text for the command's standard input (a secret goes here, never into the arguments).
export async function hp(positional, options = {}, timeout = 60000, input = undefined) {
  let calls;
  try { calls = toFleetctlCalls(positional, options); } catch (e) {
    const msg = String(e?.message ?? e);
    return { ok: false, out: "", json: null, err: msg, error: { kind: "unknown_spacedock", message: msg } };
  }
  let last = { ok: true, out: "", json: null, err: "", error: null };
  for (const c of calls) {
    last = await runFleetctl(c.positional, c.options, timeout, input);
    if (!last.ok) return last;
  }
  return last;
}
async function runFleetctl(positional, options, timeout, input) {
  const missing = engineMissing(positional);
  if (missing) return missing;
  const args = buildEngineArgs(positional, options);
  try {
    const r = await exec(fleetctlBin(), args, input === undefined ? { timeout } : { timeout, stdin: String(input) });
    return parseEngineResult(r, { json: Boolean(options?.json), command: (positional ?? []).map(String) });
  } catch (e) {
    const msg = String(e?.message ?? e);
    return { ok: false, out: "", json: null, err: msg, error: { kind: "exec_failed", message: msg } };
  }
}
export const fleetctl = hp;
export const isLocalFleet = (fleet) => !fleet || fleet === "local";
export function fleetctlFor(fleet, positional, options = {}, timeout = 60000, input = undefined) {
  const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];
  return fleetctl([...prefix, ...(positional ?? [])], options, timeout, input);
}
// The name the human speaks under in the mailbox.
export const HUMAN_NAME = "ty";
// `fleetctl say <to> <text> --from <human> [--thread <task>] [--root <path>]` as [positional, options].
export function sayArgs(slug, to, text, task, from) {
  const sd = cachedSpacedock(slug);
  return [
    ["say", String(to || "all"), String(text)],
    { from: from || HUMAN_NAME, thread: task ? String(task) : undefined, root: sd?.path || undefined },
  ];
}
// Send one message from the human, in the spacedock `slug` (a task's id becomes the thread).
export function say(slug, to, text, task, timeout, from) {
  const [positional, options] = sayArgs(slug, to, text, task, from);
  const fleet = cachedSpacedock(slug)?.fleet ?? parseSpacedockSlug(slug).fleet;
  return fleetctlFor(fleet, positional, options, timeout);
}

// ------------------------------------------------------------ data
const parse = (text, fallback) => {
  if (!text) return fallback;
  try { return JSON.parse(text.replace(/^﻿/, "")); } catch { return fallback; }
};
// readTextFile reads at most 1 MiB: a bigger file (or one near that size) is read again with fs.
// hp keeps the files it writes below that (compact tasks.json, trimmed events.jsonl); this is the safety net.
export async function readBig(path) {
  const t = await readTextFile(path).catch(() => undefined);
  if (t === null) return null;
  // Complete when short, or when it ends like a whole file (hp ends jsonl with "\n", JSON with } or ]).
  if (t !== undefined && (t.length < 340000 || /[\n}\]]\s*$/.test(t.slice(-4)))) return t;
  return fs.readFile(path, "utf8").catch(() => t ?? null);
}
export async function readJson(path, fallback) { return parse(await readBig(path), fallback); }
export const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
function jsonl(text) {
  const out = [];
  if (!text) return out;
  for (const line of text.replace(/^﻿/, "").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}
// Machines are the Sectors the core knows (`fleetctl sector ls --json`: { machines: [...] }).
export async function loadMachines() {
  if (demo()) return demoMachines(); // 80 with shared "mp.demoMany"
  const r = await fleetctl(["sector", "ls"], { json: true });
  const list = arr(Array.isArray(r.json) ? r.json : r.json?.machines);
  return list.map((m) => {
    const target = String(m?.target ?? "");
    const at = target.lastIndexOf("@");
    return { ...m, name: String(m?.name ?? ""), user: m?.user ?? (at > 0 ? target.slice(0, at) : ""), host: m?.host ?? (at >= 0 ? target.slice(at + 1) : target) };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
// Secrets come from `fleetctl secret list --json` (never a value): { name, kind, owned_by, shared_with, created_at }.
export async function loadSecrets() {
  if (demo()) return DEMO_SECRETS;
  const r = await fleetctl(["secret", "list"], { json: true });
  return arr(r.ok ? r.json : []).map((s) => ({ ...s, projects: arr(s.projects), agents: arr(s.agents ?? s.shared_with) }));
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
export function spacedockSlug(fleet, name) {
  return `${isLocalFleet(fleet) ? "local" : String(fleet)}:${String(name)}`;
}
export function parseSpacedockSlug(slug) {
  const s = String(slug ?? "");
  const i = s.indexOf(":");
  if (i <= 0) return { fleet: "local", name: s };
  return { fleet: s.slice(0, i), name: s.slice(i + 1) };
}

const SPACEDOCK_CACHE = (globalThis.__fvSpacedocks ??= new Map());
export function clearSpacedockCache() { SPACEDOCK_CACHE.clear(); }
function cacheSpacedocks(list) {
  SPACEDOCK_CACHE.clear();
  for (const s of list ?? []) {
    if (s?.slug) SPACEDOCK_CACHE.set(s.slug, s);
  }
}
export function cachedSpacedock(slug) {
  if (!slug) return null;
  if (SPACEDOCK_CACHE.has(slug)) return SPACEDOCK_CACHE.get(slug);
  const all = [...SPACEDOCK_CACHE.values()];
  return all.find((s) => s.local && s.name === slug) ?? all.find((s) => s.name === slug) ?? null;
}

function normalizeAgent(a, fleet) {
  const cls = a?.class ?? a?.app ?? "claude-code";
  const app = cls === "codex" ? "codex" : "claude";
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
// Dates (created/started/completed), `lease`, `links` and `evidence` have no source in the fleet engine and stay unset,
// so the screens hide those rows.
export function buildPlanView(planItems, { ships, berths, holds, health } = {}) {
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
  const kidsOf = (id) => items.filter((y) => String(y.parent ?? "") === String(id));
  const leaves = (id) => kidsOf(id).flatMap((y) => (y.level === "task" || !y.level ? [y] : leaves(y.id)));
  const holdsOf = (id) => openHolds.filter((h) => String(h.gates?.id ?? "") === String(id) || String(h.id) === String(id));
  const unmetAfter = (x) => arr(x.after).filter((d) => byId.get(String(d))?.status !== "done");
  const blockedReason = (x) => {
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
  const enrich = (x) => {
    const n = normalizePlanItem(x);
    const berth = berthRecs.get(n.id);
    const out = { ...n, epic: n.level === "epic" ? null : ancestor(n, "epic"), progress: progress(n) };
    const reason = blockedReason(n);
    if (reason) out.blocked_reason = reason;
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

// `fleetctl fleet ls --json` -> { fleets, unreachable }: the reachable fleets (this fleet first, then each other
// compatible one) and the sectors that could not be reached, each with the reason fleetctl gave.
export function parseFleetListing(json) {
  const raw = Array.isArray(json?.fleets) ? json.fleets : [];
  const unreachable = [];
  const note = (name, reason) => { if (!unreachable.some((u) => u.name === name)) unreachable.push({ name, reason: String(reason ?? "").trim() || "no reason given" }); };
  for (const u of Array.isArray(json?.unreachable) ? json.unreachable : []) if (u && typeof u === "object" && u.name) note(String(u.name), u.reason);
  const out = [];
  let hasLocal = false;
  for (const f of raw) {
    if (!f || typeof f !== "object" || !f.name) continue;
    const local = Boolean(f.local || f.name === "local");
    if (local) hasLocal = true;
    if (!local && f.reachable === false) { note(String(f.name), f.reason ?? f.error); continue; }
    if (!local && f.compatible === false) continue;
    const displayName = String(f.name);
    out.push({
      name: local ? "local" : displayName,
      displayName,
      label: local ? (displayName !== "local" ? `${displayName} (this fleet)` : "This fleet") : displayName,
      local,
      version: f.version ?? null,
      reachable: true,
      compatible: f.compatible !== false,
    });
  }
  if (!hasLocal) {
    out.unshift({ name: "local", displayName: "local", label: "This fleet", local: true, version: null, reachable: true, compatible: true });
  }
  const mine = out.filter((f) => f.local);
  const others = out.filter((f) => !f.local).sort((a, b) => a.name.localeCompare(b.name));
  return { fleets: [...mine, ...others], unreachable };
}
// The sectors the last listing could not reach, for the sidebar: [{ name, reason }].
let lastUnreachable = [];
export const unreachableFleets = () => lastUnreachable;
export const unreachableText = (u) => `sector ${u.name} unreachable: ${u.reason}`;

// Reachable fleets: this fleet first, then each other compatible fleet herdr-core can reach.
// When herdr-core is not running, this fleet alone is returned so local spacedocks still work.
export async function listFleets() {
  if (demo()) return [{ name: "local", displayName: "local", label: "This fleet", local: true, version: null, reachable: true, compatible: true }];
  const r = await fleetctl(["fleet", "ls"], { json: true }, 20000);
  const { fleets, unreachable } = parseFleetListing(r.ok ? r.json : null);
  lastUnreachable = unreachable;
  return fleets;
}

// Group a flat spacedock list by fleet: this fleet first, then each other fleet in name order.
export function groupSpacedocksByFleet(spacedocks) {
  const byFleet = new Map();
  for (const s of spacedocks ?? []) {
    if (!s || s.loose) continue;
    const fleet = isLocalFleet(s.fleet) ? "local" : String(s.fleet);
    let g = byFleet.get(fleet);
    if (!g) {
      const local = isLocalFleet(fleet);
      g = { fleet, label: s.fleetLabel ?? (local ? "This fleet" : fleet), local, spacedocks: [] };
      byFleet.set(fleet, g);
    }
    g.spacedocks.push(s);
  }
  const groups = [...byFleet.values()];
  groups.sort((a, b) => (a.local !== b.local ? (a.local ? -1 : 1) : a.fleet.localeCompare(b.fleet)));
  for (const g of groups) g.spacedocks.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return groups;
}

// Read spacedocks from each reachable fleet's registry (`fleetctl spacedock ls --json`),
// grouped by fleet with this fleet first, then each other fleet.
export async function listSpacedockGroups() {
  if (demo()) {
    const items = [...DEMO_LOOSE, DEMO_PROJECT, { ...DEMO_PROJECT, name: "AI Research", slug: "demo-ai", color: "#6f9fd0", status: "active", agents: [] }, { ...DEMO_PROJECT, name: "DevOps Tools", slug: "demo-devops", color: "#c98a62", agents: [] }, { ...DEMO_PROJECT, name: "Data Pipeline", slug: "demo-data", color: "#5fa89a", agents: [] }];
    return [{ fleet: "local", displayName: "local", label: "This fleet", local: true, ok: true, err: "", spacedocks: items }];
  }
  const fleets = await listFleets();
  const groups = await Promise.all(
    fleets.map(async (f) => {
      const [sdRes, agRes] = await Promise.all([
        fleetctlFor(f.name, ["spacedock", "ls"], { json: true }, 20000),
        fleetctlFor(f.name, ["agent", "list"], { json: true }, 20000).catch(() => ({ ok: false, json: null })),
      ]);
      const rawList = sdRes.ok && Array.isArray(sdRes.json) ? sdRes.json : [];
      const fleetAgents = agRes.ok && Array.isArray(agRes.json) ? agRes.json.map((a) => normalizeAgent(a, f.name)) : [];
      const spacedocks = rawList
        .filter((s) => s && typeof s === "object" && s.name)
        .map((s) => ({
          name: String(s.name),
          slug: spacedockSlug(f.name, s.name),
          path: String(s.path ?? ""),
          dir: String(s.path ?? ""),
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
          agents: fleetAgents,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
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
  return groups;
}

export async function listProjects() {
  if (demo()) return [...DEMO_LOOSE, DEMO_PROJECT, { ...DEMO_PROJECT, name: "AI Research", slug: "demo-ai", color: "#6f9fd0", status: "active", agents: [] }, { ...DEMO_PROJECT, name: "DevOps Tools", slug: "demo-devops", color: "#c98a62", agents: [] }, { ...DEMO_PROJECT, name: "Data Pipeline", slug: "demo-data", color: "#5fa89a", agents: [] }];
  const groups = await listSpacedockGroups();
  return groups.flatMap((g) => g.spacedocks);
}

export async function loadProject(slug) {
  if (!slug) return null;
  if (demo()) return slug === DEMO_PROJECT.slug ? (shared("mp.demoBig") ? demoBigProject() : DEMO_PROJECT) : DEMO_LOOSE.find((x) => x.slug === slug) ?? { ...DEMO_PROJECT, slug, name: slug, agents: [], tasks: [] };
  let sd = cachedSpacedock(slug);
  if (!sd) {
    await listProjects();
    sd = cachedSpacedock(slug);
  }
  if (!sd) return null;
  const fleet = sd.fleet;
  const extra = (cmd, key, rootOpt) =>
    sd.path ? fleetctlFor(fleet, cmd, { json: true, [rootOpt]: sd.path }, 20000).catch(() => ({ ok: false, json: null })) : Promise.resolve({ ok: false, json: null });
  const [planRes, showRes, agRes, shipRes, berthRes, holdRes, healthRes] = await Promise.all([
    sd.path ? fleetctlFor(fleet, ["plan", "list"], { json: true, root: sd.path }, 20000) : Promise.resolve({ ok: false, json: null }),
    fleetctlFor(fleet, ["spacedock", "show", sd.name], { json: true }, 20000).catch(() => ({ ok: false, json: null })),
    fleetctlFor(fleet, ["agent", "list"], { json: true }, 20000).catch(() => ({ ok: false, json: null })),
    extra(["ship", "ls"], "ships", "repo"),
    extra(["berth", "ls"], "berths", "repo"),
    extra(["hold", "list"], "holds", "root"),
    extra(["plan", "health"], "health", "root"),
  ]);
  let rawPlan = planRes.ok && Array.isArray(planRes.json) ? planRes.json : null;
  if (rawPlan === null && sd.path) {
    const taskRes = await fleetctlFor(fleet, ["task", "list"], { json: true, root: sd.path }, 20000).catch(() => ({ ok: false, json: null }));
    if (taskRes.ok && Array.isArray(taskRes.json)) rawPlan = taskRes.json;
  }
  const planItems = arr(rawPlan).filter((x) => x && typeof x === "object");
  const view = buildPlanView(planItems, {
    ships: shipRes.ok && Array.isArray(shipRes.json) ? shipRes.json : [],
    berths: berthRes.ok && Array.isArray(berthRes.json) ? berthRes.json : [],
    holds: holdRes.ok && Array.isArray(holdRes.json) ? holdRes.json : [],
    health: healthRes.ok && healthRes.json && typeof healthRes.json === "object" ? healthRes.json : null,
  });
  const sprints = planItems.filter((x) => x.level === "sprint");
  const { tasks, spaceStations, ships } = view;
  const show = showRes.ok && showRes.json && typeof showRes.json === "object" ? showRes.json : null;
  const agentList = agRes.ok && Array.isArray(agRes.json) ? agRes.json.map((a) => normalizeAgent(a, fleet)) : arr(sd.agents);
  return {
    ...sd,
    dir: sd.path,
    status: show?.status ?? sd.status ?? "active",
    desc: show?.desc ?? sd.desc ?? "",
    berths: arr(show?.berths),
    sources: arr(show?.sources),
    machines: arr(sd.machines),
    agents: agentList,
    planItems,
    sprints,
    spaceStations,
    ships,
    holds: holdRes.ok && Array.isArray(holdRes.json) ? holdRes.json : [],
    health: healthRes.ok && healthRes.json && typeof healthRes.json === "object" ? healthRes.json : null,
    tasks,
    memory: null,
  };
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
  const from = who(String(d.from ?? d.officer ?? rec.actor ?? ""));
  const task = d.task ?? null;
  if (rec.kind === "message.say") {
    return { ...base, type: "message", from, to: who(String(d.to ?? "all")), text: String(d.text ?? ""), thread: d.thread ?? rec.id, task };
  }
  if (rec.kind === "approval.ask") {
    return { ...base, type: "approval", from, to: who(String(d.to ?? "all")), text: String(d.prompt ?? ""), thread: d.thread ?? rec.id, task };
  }
  if (rec.kind === "ship.report" || rec.kind === "ship.status") {
    return { ...base, type: "task", from, to: "all", text: String(d.line ?? ""), task: d.task ?? null };
  }
  return { ...base, type: "system", from, to: "all", text: String(d.line ?? d.text ?? rec.kind ?? ""), task };
}
export const mapLedgerEvents = (records) => arr(records).map(mapLedgerEvent).filter(Boolean);

export async function loadEvents(slug) {
  if (!slug) return [];
  if (demo()) return slug === DEMO_PROJECT.slug ? DEMO_EVENTS : DEMO_LOOSE_EVENTS[slug] ?? [];
  const sd = cachedSpacedock(slug);
  if (!sd || !sd.path) return [];
  if (isLocalFleet(sd.fleet)) return mapLedgerEvents(jsonl(await readBig(`${slash(sd.path)}/.fleet/ledger/events.jsonl`)));
  // A spacedock of another fleet: that fleet reads its own ledger.
  const r = await fleetctlFor(sd.fleet, ["screen", "events"], { json: true, root: sd.path }, 20000).catch(() => ({ ok: false, json: null }));
  return r.ok && Array.isArray(r.json) ? mapLedgerEvents(r.json) : [];
}
// ------------------------------------------------------------ background work (leak guards)
// A hot reload builds the script again while globalThis (and, for kept views, their timers) can
// survive, so every background job is claimed by key: starting it again supersedes the old one,
// whose timers cancel themselves on their next tick and whose loops exit. Module-level "started"
// flags are not enough (they reset with each build while the old build's timers keep running).
const JOBS = (globalThis.__fvJobs ??= {});
export function claimJob(key) {
  const tok = {};
  JOBS[key] = tok;
  return () => JOBS[key] === tok;
}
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
export function herdrRelevant(paths) {
  const root = fleetHome().toLowerCase();
  for (const raw of paths ?? []) {
    const p = slash(raw).toLowerCase();
    if (p === root || !p.startsWith(`${root}/`)) return true; // root = "refresh everything"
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
// Reload now, every `every` ms and after changes under the fleet home (a burst of writes = one reload).
// `key` names the view (one per window): a newer build's view supersedes the old one's loops.
// A reload that returns a Task (cx.spawn) is not started again while the previous one still runs.
export function watchData(cx, reload, every = 4000, key = null) {
  primeFleetHome();
  const alive = key ? claimJob(`watch:${key}`) : () => true;
  let last = null, lastAt = 0;
  const go = (cx) => {
    if (last && typeof last.is_done === "function" && !last.is_done() && Date.now() - lastAt < 60000) return;
    lastAt = Date.now();
    last = reload(cx);
  };
  go(cx);
  repeat(cx, every, go, alive);
  cx.spawn(async (cx) => {
    let at = 0;
    for (;;) {
      try { await herdrChanged(); } catch { return; }
      if (!alive()) return;
      // A burst of writes = one reload, and at most one watch reload per 1.5 s per view.
      await cx.sleep(Math.max(300, 1500 - (Date.now() - at)));
      if (!alive()) return;
      at = Date.now();
      go(cx);
    }
  });
}

// ------------------------------------------------------------ agents in Herdr
export function liveAgent(project, name) {
  if (!project) return null;
  if (demo()) return DEMO_LIVE[name] && project.slug === DEMO_PROJECT.slug ? { address: `demo-${name}`, status: DEMO_LIVE[name] } : null;
  return agents().find((a) => a.space_name === project.name && a.tab_name === name) ?? null;
}
// Team lead (answers team messages; same rule as hp's Lead-Of): flagged lead, else name/role says
// lead/architect/coordinator, else the first agent.
export function leadOf(project) {
  const list = project?.agents ?? [];
  return (list.find((a) => a.lead === true) ?? list.find((a) => /lead|architect|coordinator/i.test(`${a.name} ${a.role ?? ""}`)) ?? list[0])?.name ?? null;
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
export const projectSpace = (project) => spaces().find((s) => s.named && s.name === project?.name) ?? null;
export function openProjectSpace(project) {
  const sp = projectSpace(project);
  if (sp) run("space.select", { id: sp.id });
}
export function currentTask(project, name) {
  const mine = project.tasks.filter((x) => x.agent === name);
  return mine.find((x) => x.status === "doing") ?? mine.find((x) => x.status === "blocked") ?? null;
}
export function nextTask(project, name) {
  const order = { urgent: 0, high: 1, normal: 2, low: 3 };
  return project.tasks.filter((x) => x.agent === name && x.status === "todo").sort((a, b) => (order[a.priority] ?? 2) - (order[b.priority] ?? 2))[0] ?? null;
}
// The instructions a started agent gets. Only real fleetctl commands: the agent runs in the spacedock
// folder, so fleetctl finds the spacedock from the current folder and `--from`/`mailbox inbox` name the agent.
export function agentPrompt(project, agent, goal) {
  const risk = agent.risk ?? project.agents?.find((x) => x.name === agent.name)?.risk ?? "balanced";
  return [
    `You are agent "${agent.name}" in project "${project.name}".`,
    agent.role ? `Your role: ${agent.role}.` : "",
    `Read AGENTS.md in the current folder: it is your contract (sacred boundaries, principles, working loop). Your risk level: ${risk}. Use fleetctl for every fleet command; say who you are with --from ${agent.name} when you send a message.`,
    `First run: fleetctl task list (your tasks), fleetctl mailbox inbox ${agent.name} (messages for you).`,
    goal ? `Task from the human: ${goal}` : `Then: fleetctl agent list, and report progress with fleetctl report <state> <line>.`,
  ].filter(Boolean).join(" ");
}
export function startAgent(project, agent, goal) {
  if (project?.local === false) return;
  const argv = agent.app === "codex" ? ["codex", "--no-daemon"] : ["claude"];
  const task = agentPrompt(project, agent, goal);
  const folder = project?.path || projectDir(project.slug);
  const sp = projectSpace(project);
  if (sp) run("tab.new", { space: sp.id, name: agent.name, folder, argv, task });
  else run("space.new", { name: project.name, folder, tab: agent.name, argv, task });
}
// Opening a machine = its view, Editor tab (nvim + optional terminal underneath).
export function openSsh(vm, _project) {
  setShared("mp.view", { kind: "vm", name: vm, tab: "editor" });
  import("./editor.js").then((m) => m.openEditor(vm));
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
export const STATUS_EN = { working: "Working", blocked: "Waiting for you", done: "Finished", idle: "Idle" };
export const TASK_EN = { backlog: "Backlog", todo: "To Do", doing: "In Progress", review: "Review", blocked: "Blocked", done: "Done" };
export const TASK_COLOR = { backlog: "#6b6b80", todo: "#9aa3ad", doing: "#8aa4c8", review: "#6f9fd0", blocked: BAD, done: OK };
export const PRIO = { urgent: ["Urgent", "#d57c74"], high: ["High", "#d4a35a"], normal: ["Normal", "#9aa3ad"], low: ["Low", "#6b6b80"] };
export const statusColor = (t, s) => (s === "working" ? OK : s === "blocked" ? WARN : s === "done" ? INFO : s === "idle" ? "#9aa3ad" : t.dim);

// Waiting for you: a thin amber ring 2 px outside the avatar (offset, so it reads on any avatar color;
// absolute, so nothing shifts). Static: no pulsing.
export const waitRing = (size, on = true) => (el) => on ? el.child(div().absolute().top(-3).left(-3).size(size + 6).rounded_full().border_color(WARN).when(size >= 24, (d) => d.border_2()).when(size < 24, (d) => d.border_1())) : el;
export function agentAvatar(t, name, live, size = 28) {
  return div().relative().flex_none()
    .map(waitRing(size, isWaiting(name, live)))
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
export function button(t, id, label, onClick, { primary = false, danger = false, small = false, iconName = null, ghost = false } = {}) {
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
// A vertical scroll area with a slim, always-grabbable scrollbar on its right edge.
// `el` is the content column (it gets the id + overflow_y_scroll). grow: the area fills the
// remaining height of its flex column; otherwise it keeps its own height (h / max_h / content).
// Scroll areas: the bar is invisible (it only flashes thinly while you scroll); move the pointer to
// the right edge and a slim, grabbable bar appears. Hover state per area id.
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
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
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
export function toast(title, body, level = "info") { notify({ title, body, level, timeout: 5000 }); }
export function vmHealth(st) {
  if (!st) return ["Checking", "#9aa3ad"];
  if (!st.ok) return ["Offline", BAD];
  if (st.cpu > 90 || st.ram > 92 || st.disk > 92) return ["Degraded", WARN];
  return ["Online", OK];
}

// Balanced responsive grid: as many columns as fit (each at least `min` px), then rows are
// evened out (6 items that fit 5 per row become 3 + 3, never 5 + 1). Every cell gets the
// same width, so tiles line up and wrap cleanly as the window narrows.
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
    // Cells share the row exactly (flex 1 each); a short last row is padded with empty
    // cells so its tiles keep the same width as the rows above.
    const cells = slice.map((el, i) => v_flex().id(`${id}-c${r}-${i}`).flex_1().flex_basis(0).min_w(0).child(el.flex_1()));
    for (let k = slice.length; k < cols; k++) cells.push(div().id(`${id}-pad${r}-${k}`).flex_1().flex_basis(0));
    out.push(h_flex().id(`${id}-r${r}`).w_full().gap(gap).items_stretch().children(cells));
  }
  return v_flex().id(id).w_full().gap(gap).children(out);
}

// Main + side panel: side by side on wide views, stacked when narrow.
export const STACK_BELOW = 920;
// Side by side, both columns stretch to the same height so cards line up.
export const splitRow = (width) => (width < STACK_BELOW ? v_flex().gap(16) : h_flex().gap(16).items_stretch());
export const sideCol = (el, width, w) => (width < STACK_BELOW ? el.w_full() : el.w(w).flex_none());

export function fmtTok(n) {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}K`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
}
// Agents are fleet-wide in fleetctl (one registry per fleet home), and every spacedock of a fleet carries
// the same list. Fleet-wide counts and lists take each agent once: [{ p, a }] with the first spacedock.
export function fleetAgents(projects) {
  const seen = new Set();
  const out = [];
  for (const p of projects ?? []) {
    for (const a of p?.agents ?? []) {
      const k = p.loose ? `loose\0${p.slug}` : `${p.fleet ?? "local"}\0${a.name}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ p, a });
    }
  }
  return out;
}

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
// Provider totals for one spacedock's folder (`fleetctl usage --json --repo <path>`), or null when the call fails.
export async function loadUsageByEngine(project) {
  const r = await hp(["usage"], { ...(isLocalFleet(project?.fleet) ? {} : { fleet: project.fleet }), json: true, repo: project?.path || undefined }, 120000);
  return r.ok && r.json ? usageByEngine(r.json) : null;
}
// Local processor, memory and disk (`fleetctl stats --json --path <home>`): the disk is the home folder's, not the app's current folder.
export const loadLocalStats = () => hp(["stats"], { json: true, path: statsPath() }, 15000);
// The usage of one agent: its provider's totals, but only when it is the one agent of that provider
// in the list (the logs do not say which agent wrote what).
export function agentUsageFrom(byEngine, agents, name) {
  const a = arr(agents).find((x) => x.name === name);
  if (!a) return null;
  const engine = a.app === "codex" || a.class === "codex" ? "codex" : "claude";
  if (arr(agents).filter((x) => (x.app === "codex" || x.class === "codex" ? "codex" : "claude") === engine).length !== 1) return null;
  return byEngine?.[engine] ?? null;
}
export const usageTotal = (u) => (u ? (u.input || 0) + (u.output || 0) + (u.cache_read || 0) + (u.cache_write || 0) : 0);

// ------------------------------------------------------------ machine terminal (VM view → Terminal tab)
// Each machine gets one background ssh terminal in herdr-core (named vm-<machine>, not in any tab),
// shown full-size in the layout block "mp-vmterm-term" under the machine's header.
const termName = (vm) => `vm-${vm}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }
// Herdr drops a layout block whose terminal has ended, so the blocks are rebuilt every time.
// bindBlocks(children) replaces everything in the "mp-vmterm" column (editor: path bar, nvim, terminal).
export function bindBlocks(children, { gap = 0 } = {}) {
  const tree = JSON.parse(JSON.stringify(layout()));
  const walk = (n) => { if (!n || typeof n !== "object") return null; if (n.id === "mp-vmterm") return n; for (const c of n.children ?? []) { const f = walk(c); if (f) return f; } return null; };
  const col = walk(tree);
  if (!col) return false;
  const key = (list) => JSON.stringify((list ?? []).map((c) => [c.id, c.content, c.size ?? null]));
  if (key(col.children) === key(children) && (col.gap ?? 0) === gap) return true;
  col.children = children;
  col.gap = gap;
  // run("layout.set") from a mod did not apply the change; the CLI does.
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
  // ssh that fails (unknown host, no key) exits within a second or two: show why instead of a dead terminal.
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
function sleepMs(ms) { return exec(fleetctlBin(), ["screen", "sleep", String(ms)], { timeout: ms + 5000 }).catch(() => null); }

// Installs the SSH key on a machine in the same full-size block as its terminal: you type the
// password once, and when it succeeds the machine's terminal opens. No Herdr space needed.
export async function installKey(vm) {
  if (!engineHas("vm", "trust")) { toast("Not available yet", engineMissing(["vm", "trust"]).err, "error"); return; }
  setShared("mp.view", { kind: "vm", name: vm, tab: "editor" });
  setShared("mp.vmterm", { vm, state: "connecting", label: `Installing SSH key on ${vm}…`, at: Date.now() });
  await bindTerminalBlock({ mod: MOD, props: { role: "vmterm-empty" } });
  showCenter("mp-vmterm");
  const name = `vmkey-${vm}`.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 32);
  await hc(["rm", name]).catch(() => {});
  const r = await hc(["run", "--bg", "--json", "--name", name, "--no-parent", "--outlive-parent", "--",
    fleetctlBin(), "vm", "trust", vm]).catch((e) => ({ stdout: "", stderr: String(e) }));
  const t = parseJson(r.stdout);
  if (!t?.address) { setShared("mp.vmterm", { vm, state: "error", err: (r.stderr || "Could not start").trim(), retry: "key", at: Date.now() }); return; }
  await bindTerminalBlock({ terminal: t.address });
  run("pane.focus", { terminal: t.address });
  // Wait for it to finish (password prompt included), up to 10 minutes.
  for (let i = 0; i < 300; i++) {
    await sleepMs(2000);
    const g = parseJson((await hc(["get", name, "--json"]).catch(() => ({ stdout: "" }))).stdout);
    if (!g || g.state === "live") continue;
    const out = (await hc(["read", t.address, "--lines", "8"]).catch(() => ({ stdout: "" }))).stdout.trim().split("\n").filter(Boolean).slice(-3).join(" ");
    if (g.exit_code === 0) {
      setShared("mp.vmterm", { vm, state: "connecting", label: "SSH key installed. Opening the editor…", at: Date.now() });
      await (await import("./editor.js")).openEditor(vm);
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

// Log in to Claude Code or Codex: their own login flow opens the provider's page in the browser.
export async function loginProvider(provider) {
  const claude = provider === "claude";
  await runInBlock({ kind: "login", provider, title: claude ? "Claude Code" : "Codex", label: `Starting ${claude ? "Claude Code" : "Codex"} login…` },
    `login-${provider}`, claude ? ["claude"] : ["codex", "login"],
    claude ? async (addr) => { await sleepMs(2500); await hc(["send", addr, "/login"]).catch(() => {}); } : null);
}
