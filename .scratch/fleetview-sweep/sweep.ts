// FleetView sweep harness (task P10.SS1.SH1.T13, report-only). NOT product code and not a test the
// suite runs: run by hand with `bun test .scratch/fleetview-sweep/sweep.ts` from the berth.
// It renders every FleetView view through the stub harness (test/herdr-mod-mock.ts) with element
// recording, walks the built tree for text and controls, clicks each control, and logs what the
// click did. fleetctl READS go to the real fleetctl (both fleets); every other command is
// intercepted, logged as "would run" and answered with a fake success. Nothing is written.
import { mock, test } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as M from "../../test/herdr-mod-mock.ts";

const REAL_HOME = process.env.SWEEP_FLEET_HOME ?? "W:\\Code\\Github\\FleetCommand\\.fleet\\home";
const OUT = process.env.SWEEP_OUT ?? `${import.meta.dir}/sweep-out.json`;
const ONLY = process.env.SWEEP_ONLY ?? "";
const NOCLICK = Boolean(process.env.SWEEP_NOCLICK);

// ---------- recorded gpui elements (always on, plus popover contents and virtual-list rows)
type Op = [string, unknown[]];
const REC = Symbol("rec");
function rec(): any {
  const ops: Op[] = [];
  const self: any = new Proxy(function r() {}, {
    get: (_t, prop) => {
      if (prop === "__ops") return ops;
      if (prop === REC) return true;
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === "then") return undefined;
      const name = String(prop);
      return (...args: unknown[]) => {
        ops.push([name, args]);
        if (name === "when" && args[0] && typeof args[1] === "function") return (args[1] as any)(self) ?? self;
        if (name === "when_some" && args[0] != null && typeof args[1] === "function") return (args[1] as any)(self, args[0]) ?? self;
        if (name === "map" && typeof args[0] === "function") return (args[0] as any)(self) ?? self;
        return self;
      };
    },
    apply: () => self,
    construct: () => self,
  });
  return self;
}
mock.module("gpui-kit", () => ({ View: class {}, PathBuilder: rec(), div: () => rec(), svg: () => rec(), image: () => rec(), canvas: () => rec() }));
const st = () => ({ value: () => "", set_value: () => {}, on: () => {}, focus: () => {}, set_masked: () => {}, set_placeholder: () => {} });
mock.module("gpui-base", () => ({
  h_flex: () => rec(), v_flex: () => rec(),
  v_virtual_list: (...a: any[]) => {
    const el = rec();
    const n = Number(a[1]) || 0; const fn = a.find((x: any, i: number) => i >= 3 && typeof x === "function" && i === a.length - 1);
    try { const rows = fn?.({ start: 0, end: Math.min(n, 60) }) ?? []; for (const r of rows) el.child(r); } catch (e) { el.child(`[virtual-list render threw: ${String(e)}]`); errors.push({ where: "virtual-list", err: String((e as Error)?.stack ?? e) }); }
    return el;
  },
  Scrollbar: { vertical: () => rec() },
  InputState: { new: () => st() }, Input: { new: () => rec() },
  TextareaState: { new: () => st() }, Textarea: { new: () => rec() },
  Popover: { new: () => rec() },
  ScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
  VirtualListScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
}));

// ---------- fleetctl: real for reads, intercepted for everything else
const READ2 = new Set(["screen assimilations", "fleet ls", "fleet home", "sector ls", "spacedock ls", "screen fleet", "screen snapshot", "screen events", "plan ls", "plan list", "plan export", "plan health", "ship ls", "berth ls", "hold list", "hold show", "task list", "task show", "agent ls", "agent list", "secret list", "secret uses", "spend panel", "pr list", "bug list", "bug ls", "bug show", "assimilation list", "assimilation show", "inbox list", "waste list", "waste show", "log list", "log show", "shipslog list", "decision list"]);
const READ1 = new Set(["board", "shipslog", "waste", "spend", "bearings", "topology", "--version", "version", "status", "fleet", "help", "--help"]);
const words = (args: string[]) => { let a = args.map(String); if (a[0] === "--fleet") a = a.slice(2); return a; };
function isRead(args: string[]): boolean {
  const a = words(args).filter((w) => w !== "--json");
  const two = `${a[0]} ${a[1] ?? ""}`;
  if (READ2.has(two) || (READ1.has(a[0] ?? "") && (a[1] === undefined || a[1].startsWith("--")))) return true;
  if (a[0] === "screen" && a[1] === "editor" && a[2] === "list") return true;
  if ((a[0] === "sandbox" || a[0] === "colors" || a[0] === "editor") && a.length <= 1) return true;
  if (a[0] === "usage" && (a[1] === undefined || a[1].startsWith("--"))) return true; // usage reads only
  return false;
}
export const execLog: { cmd: string; args: string[]; read: boolean; code?: number; ms?: number }[] = [];
const cache = new Map<string, Promise<M.ExecResult>>();
let inflight = 0;
function realRun(command: string, args: string[], timeout = 60000): Promise<M.ExecResult> {
  const key = JSON.stringify([command, args]);
  const hit = cache.get(key); if (hit) return hit;
  const p = new Promise<M.ExecResult>((res) => {
    const env: Record<string, string | undefined> = { ...process.env, FLEET_HOME: REAL_HOME }; delete env.HC_SESSION; // the preload points HC_SESSION at a private, empty core
    const c = spawn(command, args, { env, shell: false, windowsHide: true });
    inflight++; let so = "", se = ""; c.stdout.on("data", (d) => (so += d)); c.stderr.on("data", (d) => (se += d));
    const t = setTimeout(() => { try { c.kill(); } catch {} }, Math.min(timeout, 90000));
    c.on("error", (e) => { inflight--; clearTimeout(t); res({ code: 127, stdout: "", stderr: String(e) }); });
    c.on("close", (code) => { inflight--; clearTimeout(t); res({ code: code ?? 1, stdout: so, stderr: se }); });
  });
  cache.set(key, p);
  return p;
}
const CLI = `${import.meta.dir}/../../src/cli.ts`;
M.setExecHandler(async (command, args = [], options) => {
  const a = (args ?? []).map(String);
  const isF = /fleetctl/i.test(command);
  if (isF && words(a)[0] === "screen" && words(a)[1] === "sleep") return new Promise((r) => setTimeout(() => r({ code: 0, stdout: "", stderr: "" }), 30000));
  const read = isF ? isRead(a) : /^(git)$/i.test(command) && /^(status|log|rev-parse|branch|remote|show|diff)$/.test(a[0] ?? "");
  const row: any = { cmd: command, args: a, read };
  execLog.push(row);
  if (!read) return { code: 0, stdout: "{}", stderr: "" };
  const t0 = Date.now();
  const r = isF ? await realRun("bun", [CLI, ...a], options?.timeout) : await realRun(command, a, options?.timeout);
  row.code = r.code; row.ms = Date.now() - t0;
  return r;
}, { raw: true } as any);
M.setHcHandler(async (args) => {
  const a = args.map(String);
  const read = a[0] === "ls" || a[0] === "status" || (["machine", "agent", "terminal", "space"].includes(a[0] ?? "") && ["ls", "list"].includes(a[1] ?? ""));
  const row: any = { cmd: "hc", args: a, read }; execLog.push(row);
  if (!read) return { code: 0, stdout: "{}", stderr: "" };
  const r = await realRun("hc", a); row.code = r.code; return r;
});

// ---------- cx stand-in
export const errors: { where: string; err: string }[] = [];
const pending = new Set<Promise<unknown>>();
let where = "";
const handle = () => ({ focus: () => {}, is_focused: () => false, blur: () => {} });
const cx: any = new Proxy({}, {
  get: (_t, k) => {
    if (k === "spawn") return (fn: any) => { const w = where; const p = (async () => fn(cx))().catch((e) => errors.push({ where: `${w} (async)`, err: String(e?.stack ?? e) })); pending.add(p); p.finally(() => pending.delete(p)); return { cancel() {}, detach() {} }; };
    if (k === "timer") return { after: () => ({ cancel() {} }), every: () => ({ cancel() {} }) };
    if (k === "focus_handle") return handle;
    if (k === "then") return undefined;
    return () => undefined;
  },
});
async function settle(ms = 45000) {
  // Quiet = no real fleetctl/hc read in flight and no new command asked for 600 ms (screen loops never end).
  const end = Date.now() + ms; let last = execLog.length; let quietSince = Date.now();
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    if (execLog.length !== last || inflight > 0) { last = execLog.length; quietSince = Date.now(); continue; }
    if (Date.now() - quietSince > 600) break;
  }
  return inflight;
}
// ---------- tree reading
const ops = (e: any): Op[] => (e && (typeof e === "object" || typeof e === "function") && e[REC] ? e.__ops : []);
const kids = (e: any): any[] => ops(e).flatMap(([n, a]) => n === "child" || n === "content" || n === "trigger" ? [a[0]] : n === "children" ? (Array.isArray(a[0]) ? a[0] : []) : []);
function texts(e: any, out: string[] = [], depth = 0): string[] {
  if (depth > 200) return out;
  if (typeof e === "string" || typeof e === "number") { const s = String(e).trim(); if (s) out.push(s); return out; }
  if (Array.isArray(e)) { for (const x of e) texts(x, out, depth + 1); return out; }
  for (const k of kids(e)) texts(k, out, depth + 1);
  return out;
}
type Ctl = { id: string; label: string; tip: string; kind: string; fn: (...a: any[]) => any };
function controls(e: any, out: Ctl[] = [], depth = 0): Ctl[] {
  if (depth > 200 || !ops(e).length) { if (Array.isArray(e)) for (const x of e) controls(x, out, depth + 1); return out; }
  const o = ops(e);
  const id = String(o.find(([n]) => n === "id")?.[1][0] ?? "");
  const tip = String(o.find(([n]) => n === "tooltip")?.[1][0] ?? "");
  const click = o.find(([n]) => n === "on_click")?.[1].find((x) => typeof x === "function") as any;
  const down = o.find(([n, a]) => n === "on_mouse_down" && a[0] === "left" && typeof a[1] === "function" && (a[1] as any).name !== "stop")?.[1][1] as any;
  const fn = click ?? down;
  if (fn) out.push({ id, label: texts(e).join(" ").slice(0, 90), tip: tip.slice(0, 120), kind: click ? "click" : "mousedown", fn });
  for (const k of kids(e)) controls(k, out, depth + 1);
  return out;
}

// ---------- the sweep
const dir = `${import.meta.dir}/../../mods/fleet-view`;
const load = (f: string) => import(pathToFileURL(`${dir}/${f}`).href);
const report: any[] = [];
function snapshotShared() { return new Map(M.sharedStore); }
function restoreShared(s: Map<string, unknown>) { M.sharedStore.clear(); for (const [k, v] of s) M.sharedStore.set(k, v); }

async function renderOnce(name: string, make: () => any) {
  where = name;
  let el: any = null; let err: string | null = null;
  try { el = make(); } catch (e) { err = String((e as Error)?.stack ?? e); errors.push({ where: name, err }); }
  return { el, err };
}

async function sweepView(name: string, setup: () => void, part: any, opts: { clicks?: boolean } = {}) {
  if (ONLY && !name.includes(ONLY)) return;
  setup();
  const e0 = errors.length;
  // two renders with a settle between: the first starts the loads, the second shows the data
  await renderOnce(name, () => part.render(cx));
  const left = await settle();
  const { el, err } = await renderOnce(name, () => part.render(cx));
  await settle(5000);
  const { el: el2 } = await renderOnce(name, () => part.render(cx));
  const tx = texts(el2 ?? el);
  const ctls = controls(el2 ?? el);
  const row: any = { view: name, renderError: err, unsettled: left, renderErrors: errors.slice(e0).map((x) => x.err.split("\n").slice(0, 4).join(" | ")), text: tx.join(" ¦ ").slice(0, 6000), controlCount: ctls.length, clicks: [], viewAfter: M.sharedStore.get("mp.view"), projectSlug: part.project?.slug, loadedKey: part.loadedKey, wanted: part.wanted };
  if (opts.clicks !== false && !NOCLICK) {
    const base = snapshotShared();
    const seen = new Set<string>();
    for (const c of ctls) {
      const sig = `${c.id}|${c.label}`; if (seen.has(sig)) continue; seen.add(sig);
      if (seen.size > Number(process.env.SWEEP_MAXCLICK ?? 60)) break;
      const x0 = execLog.length, n0 = M.notifyCalls.length, o0 = M.openOverlayCalls.length, r0 = M.runCalls.length, er0 = errors.length;
      const v0 = JSON.stringify(M.sharedStore.get("mp.view") ?? null);
      where = `${name} click ${c.id || c.label}`;
      let threw: string | null = null;
      try { await Promise.race([new Promise((r) => setTimeout(r, 5000)), (async () => c.fn({ stop_propagation() {}, click_count: 1, modifiers: {}, position: { x: 0, y: 0 } }, cx))()]); } catch (e) { threw = String((e as Error)?.stack ?? e).split("\n").slice(0, 3).join(" | "); }
      await settle(4000);
      let rerender: string | null = null;
      try { part.render(cx); } catch (e) { rerender = String(e).slice(0, 300); }
      const v1 = JSON.stringify(M.sharedStore.get("mp.view") ?? null);
      row.clicks.push({
        id: c.id, label: c.label, tip: c.tip, threw, rerender,
        writes: execLog.slice(x0).filter((x) => !x.read).map((x) => `${x.cmd} ${x.args.join(" ")}`),
        toasts: M.notifyCalls.slice(n0).map((t: any) => `${t.level}: ${t.title} — ${t.body ?? ""}`.slice(0, 200)),
        overlays: M.openOverlayCalls.slice(o0).map((o: any) => JSON.stringify(o.props ?? o).slice(0, 200)),
        runs: M.runCalls.slice(r0).map((r) => `${r.name} ${JSON.stringify(r.args).slice(0, 120)}`),
        view: v1 !== v0 ? v1 : undefined,
        asyncErrors: errors.slice(er0).map((x) => x.err.split("\n").slice(0, 2).join(" | ")),
      });
      restoreShared(base);
    }
  }
  report.push(row);
  writeFileSync(OUT, JSON.stringify({ report, errors, execLog: summarizeExec() }, null, 1));
}
function summarizeExec() {
  const m = new Map<string, { n: number; read: boolean; codes: Set<number> }>();
  for (const x of execLog) { const k = `${x.cmd.replace(/.*[\\/]/, "")} ${words(x.args).slice(0, 3).join(" ")}${x.args[0] === "--fleet" ? ` [--fleet ${x.args[1]}]` : ""}`; const e = m.get(k) ?? { n: 0, read: x.read, codes: new Set() }; e.n++; if (x.code != null) e.codes.add(x.code); m.set(k, e); }
  return [...m].map(([k, v]) => ({ k, n: v.n, read: v.read, codes: [...v.codes] }));
}

export async function main(mode: "real" | "demo") {
  const lib = await load("lib.js");
  const { Workspace } = await load("workspace.js");
  const { Sidebar } = await load("sidebar.js");
  M.resetSharedStore();
  if (mode === "demo") M.sharedStore.set("mp.demo", true);
  const ws = new Workspace(); where = "Workspace.init"; try { ws.init(cx); } catch (e) { errors.push({ where, err: String((e as Error)?.stack ?? e) }); }
  const sb = new Sidebar(); where = "Sidebar.init"; try { sb.init(cx); } catch (e) { errors.push({ where, err: String((e as Error)?.stack ?? e) }); }
  await settle();
  const setView = (v: any) => () => { M.sharedStore.set("mp.view", v); };
  await sweepView(`${mode}:sidebar`, () => {}, sb);
  const simple = ["dashboard", "map", "machines", "decisions", "tasks-page", "shipslog", "bugs", "assimilations", "mailbox", "settings", "secrets", "topology", "spend", "clipboard", "artifacts"];
  for (const k of simple) await sweepView(`${mode}:${k}`, setView({ kind: k }), ws);
  // spacedocks: every tab of every spacedock found (both fleets)
  const projects = await lib.listAllProjects();
  const tabs = ["overview", "agents", "tasks", "plan", "board", "epics", "activity", "prs", "machines", "settings"];
  const want = (process.env.SWEEP_PROJECTS ?? "").split(",").filter(Boolean);
  const pick = want.length ? (projects ?? []).filter((p: any) => want.includes(p.slug)) : (projects ?? []).slice(0, Number(process.env.SWEEP_MAXP ?? 4));
  for (const p of pick) for (const tab of tabs) await sweepView(`${mode}:spacedock ${p.slug} @${tab}`, setView({ kind: "project", slug: p.slug, tab }), ws, { clicks: tab !== "overview" || true });
  // machines pages
  const machines = await lib.loadMachines();
  for (const m of (machines ?? []).slice(0, 3)) await sweepView(`${mode}:machine ${m.name}`, setView({ kind: "vm", name: m.name }), ws);
  return { projects: (projects ?? []).map((p: any) => `${p.slug} (${p.fleet ?? "?"})`), machines: (machines ?? []).map((m: any) => m.name) };
}

export async function overlays(mode: "real" | "demo") {
  const { default: Main } = await load("main.js");
  M.resetSharedStore();
  if (mode === "demo") M.sharedStore.set("mp.demo", true);
  const proj = process.env.SWEEP_PROJECT ?? "local:FleetCommand";
  M.sharedStore.set("mp.project", proj);
  M.sharedStore.set("mp.view", { kind: "project", slug: proj, tab: "overview" });
  const forms = ["project-new", "project-edit", "project-secrets", "task-add", "task-assign", "agent-new", "loose-agent", "message", "snippet", "secret-add", "bug-report", "assimilation", "decision", "editor-custom", "vm-add", "vm-attach", "vm-edit", "vm-import", "vm-password"];
  const roles: [string, any][] = [
    ["status", { role: "status" }], ["header", { role: "header" }], ["tabs", { role: "tabs" }], ["lights", { role: "lights" }],
    ["chat", { role: "chat" }], ["pmenu", { role: "pmenu", project: proj }], ["splash", { role: "splash" }], ["tour", { role: "tour" }],
    ["waste", { role: "waste" }], ["termpeek", { role: "termpeek" }], ["editor-bar", { role: "editor-bar" }],
    ["palette", { role: "palette" }], ["palette keys", { role: "palette", mode: "keys" }],
    ["lcars-top", { role: "lcars-top" }], ["lcars-side", { role: "lcars-side" }], ["lcars-machines", { role: "lcars-machines" }],
    ...forms.map((k) => [`form ${k}`, { role: "form", kind: k, project: proj, agent: "claude", task: "P10.SS1.SH1.T13", vm: "macstudios-mac-studio", name: "macstudios-mac-studio" }] as [string, any]),
  ];
  for (const [name, props] of roles) {
    if (ONLY && !`${mode}:overlay ${name}`.includes(ONLY)) continue;
    M.setProps(props);
    const v = name === "status" ? new (await load("status.js")).Status() : new Main();
    where = `${mode}:overlay ${name} init`;
    try { name === "status" ? v.init(cx) : v.init(props, cx); } catch (e) { errors.push({ where, err: String((e as Error)?.stack ?? e) }); }
    console.log(`overlay ${name}`);
    await settle(20000);
    await sweepView(`${mode}:overlay ${name}`, () => M.setProps(props), v, { clicks: !["status"].includes(name) });
  }
}

export async function probe() {
  const lib = await load("lib.js");
  M.resetSharedStore();
  const fleets = await lib.listFleets();
  const groups = await lib.listSpacedockGroups();
  const all = await lib.listAllProjects();
  const machines = await lib.loadMachines();
  const sfArgs = execLog.find((x) => x.args.includes("screen"))?.args ?? []; const raw = await realRun("bun", [CLI, ...sfArgs]); let rawFleets: any = null; try { rawFleets = JSON.parse(raw.stdout.replace(/^﻿/, "")).fleets; } catch (e) { rawFleets = String(e) + raw.stdout.slice(0, 300) + raw.stderr.slice(0, 300); }
  return { sfArgs, rawFleets, fleets, groups: groups.map((g: any) => ({ fleet: g.fleet, ok: g.ok, err: g.err, n: g.spacedocks?.length })), all: all.map((p: any) => `${p.slug}|${p.fleet}|${p.loose ?? ""}`), machines, errs: lib.spacedockListErrors?.(), unreach: lib.unreachableFleets?.() };
}

export async function probe2() {
  const lib = await load("lib.js");
  M.resetSharedStore();
  await lib.listAllProjects();
  const out: any = {};
  for (const slug of (process.env.SWEEP_PROJECTS ?? "").split(",")) {
    const t0 = Date.now();
    let p: any; let err = "";
    try { p = await lib.loadProject(slug); } catch (e) { err = String((e as Error)?.stack ?? e); }
    out[slug] = { ms: Date.now() - t0, err, isNull: p == null, keys: p ? Object.keys(p) : null, tasks: p?.tasks?.length, agents: p?.agents?.length, name: p?.name, path: p?.path };
  }
  out.exec = execLog.filter((x) => x.args.includes("--fleet")).map((x) => `${x.code} ${x.args.join(" ")}`);
  return out;
}

// Repro: open a slow spacedock (A, on the Mac), then at once a fast one (B, on the PC).
export async function race() {
  const { Workspace } = await load("workspace.js");
  M.resetSharedStore();
  const ws = new Workspace(); ws.init(cx); await settle();
  const [A, B] = (process.env.SWEEP_PROJECTS ?? "").split(",");
  M.sharedStore.set("mp.view", { kind: "project", slug: A, tab: "overview" }); ws.render(cx);
  await new Promise((r) => setTimeout(r, Number(process.env.SWEEP_GAP ?? 50)));
  M.sharedStore.set("mp.view", { kind: "project", slug: B, tab: "overview" }); ws.render(cx);
  await settle(30000); await new Promise((r) => setTimeout(r, 5000));
  const states = [];
  for (const tab of ["overview", "tasks", "plan"]) { M.sharedStore.set("mp.view", { kind: "project", slug: B, tab }); const el = ws.render(cx); await settle(3000); states.push({ tab, shown: ws.project?.slug, loadedKey: ws.loadedKey, wanted: ws.wanted, text: texts(ws.render(cx)).join(" ").slice(0, 120) }); }
  return { A, B, states };
}

test("sweep", async () => {
  const mode = (process.env.SWEEP_MODE ?? "real") as "real" | "demo";
  const info = process.env.SWEEP_PHASE === "race" ? await race() : process.env.SWEEP_PHASE === "probe2" ? await probe2() : process.env.SWEEP_PHASE === "probe" ? await probe() : process.env.SWEEP_PHASE === "overlays" ? await overlays(mode) : await main(mode);
  writeFileSync(OUT, JSON.stringify({ info, report, errors, execLog: summarizeExec() }, null, 1));
}, 60 * 60 * 1000);
