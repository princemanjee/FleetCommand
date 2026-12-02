// Bug B19 harness (task P10.SS1.SH1.T23). NOT product code and not a test the suite runs.
// Run by hand from the berth:  B19_SIDE=pc|mac bun test ./.scratch/b19-dashboard-totals/tiles.ts
// It renders FleetView's Dashboard through the stub harness (test/herdr-mod-mock.ts), with no window,
// as one machine sees it, and writes every tile's figure to tiles-<side>.json.
//   pc:  every fleetctl read is this PC's installed fleetctl.
//   mac: every fleetctl read is the Mac's installed fleetctl, started on the Mac through
//        `hc exec --on macstudios-mac-studio` (the Mac's own view, its `--fleet prince-desktop` reads included).
// B19_CLI=branch runs the PC's reads through this branch's fleetctl (src/cli.ts) in place of the installed one.
// B19_DETAIL=1 adds every copy of every spacedock and the mailbox's open items. B19_TAG names the output file.
// B19_FLEET sets the saved fleet selector (shared "mp.fleet"): "local", "all" or "" (none saved).
// Reads only: every command that is not on the read list is intercepted, logged and answered with a fake success.
import { mock, test } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as M from "../../test/herdr-mod-mock.ts";

const SIDE = (process.env.B19_SIDE ?? "pc") as "pc" | "mac";
const MAC = "macstudios-mac-studio";
const PC_HOME = "W:\\Code\\Github\\FleetCommand\\.fleet\\home";
const OUT = process.env.B19_OUT ?? `${import.meta.dir}/tiles-${SIDE}${process.env.B19_TAG ? `-${process.env.B19_TAG}` : ""}.json`;

// ---------- recorded gpui elements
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
  h_flex: () => rec(), v_flex: () => rec(), v_virtual_list: () => rec(),
  Scrollbar: { vertical: () => rec() },
  InputState: { new: () => st() }, Input: { new: () => rec() },
  TextareaState: { new: () => st() }, Textarea: { new: () => rec() },
  Popover: { new: () => rec() },
  ScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
  VirtualListScrollHandle: { new: () => ({ scroll_to_item: () => {} }) },
}));

// ---------- fleetctl: real for reads, intercepted for everything else
const READ2 = new Set(["screen assimilations", "fleet ls", "fleet home", "sector ls", "sector here", "spacedock ls", "screen fleet", "screen snapshot", "screen events", "plan ls", "plan list", "plan export", "plan health", "ship ls", "berth ls", "hold list", "task list", "agent ls", "agent list", "secret list", "spend panel", "pr list", "bug list", "assimilation list", "inbox list", "watch supervisor"]);
const READ1 = new Set(["board", "shipslog", "waste", "spend", "bearings", "topology", "--version", "usage", "stats", "limits"]);
const words = (args: string[]) => { let a = args.map(String); if (a[0] === "--fleet") a = a.slice(2); return a; };
function isRead(args: string[]): boolean {
  const a = words(args).filter((w) => w !== "--json");
  if (READ2.has(`${a[0]} ${a[1] ?? ""}`)) return true;
  return READ1.has(a[0] ?? "") && (a[1] === undefined || a[1].startsWith("--"));
}
export const execLog: { cmd: string; args: string[]; read: boolean; code?: number; ms?: number; err?: string }[] = [];
const cache = new Map<string, Promise<M.ExecResult>>();
let inflight = 0;
function realRun(command: string, args: string[], timeout = 120000): Promise<M.ExecResult> {
  const key = JSON.stringify([command, args]);
  const hit = cache.get(key); if (hit) return hit;
  const p = new Promise<M.ExecResult>((res) => {
    // The test preload points FLEET_HOME at an empty folder and HC_SESSION at a private core, and turns the
    // MemPalace read off; the reads here want the real fleet as the installed FleetView sees it.
    const env: Record<string, string | undefined> = { ...process.env, FLEET_HOME: PC_HOME };
    for (const k of ["HC_SESSION", "FLEETCTL_NO_PALACE", "FLEET_GATE_SLACK", "FLEETCTL_NO_BG_SUGGEST"]) delete env[k];
    const c = spawn(command, args, { env, shell: false, windowsHide: true });
    inflight++; let so = "", se = ""; c.stdout.on("data", (d) => (so += d)); c.stderr.on("data", (d) => (se += d));
    const t = setTimeout(() => { try { c.kill(); } catch {} }, Math.min(timeout, 300000));
    c.on("error", (e) => { inflight--; clearTimeout(t); res({ code: 127, stdout: "", stderr: String(e) }); });
    c.on("close", (code) => { inflight--; clearTimeout(t); res({ code: code ?? 1, stdout: so, stderr: se }); });
  });
  cache.set(key, p);
  return p;
}
const onMac = (prog: string, a: string[], timeout = 120000) =>
  realRun("hc", ["exec", "--on", MAC, "--timeout", String(Math.min(600, Math.ceil(timeout / 1000))), "--", "/bin/sh", "-c", `exec "$HOME/.local/bin/${prog}" "$@"`, "sh", ...a], timeout + 5000);
M.setExecHandler(async (command, args = [], options) => {
  const a = (args ?? []).map(String);
  const isF = /fleetctl/i.test(command);
  if (isF && words(a)[0] === "screen" && words(a)[1] === "sleep") return new Promise((r) => setTimeout(() => r({ code: 0, stdout: "", stderr: "" }), 30000));
  const read = isF && isRead(a);
  const row: any = { cmd: command, args: a, read };
  execLog.push(row);
  if (!read) return { code: 0, stdout: "{}", stderr: "" };
  const t0 = Date.now();
  // B19_CLI=branch: the PC's reads go to this branch's fleetctl (src/cli.ts), not the installed one.
  const r = SIDE === "mac" ? await onMac("fleetctl", a, options?.timeout)
    : process.env.B19_CLI === "branch" ? await realRun("bun", [`${import.meta.dir}/../../src/cli.ts`, ...a], options?.timeout)
    : await realRun("fleetctl", a, options?.timeout);
  row.code = r.code; row.ms = Date.now() - t0; if (r.code) row.err = String(r.stderr).slice(0, 200);
  return r;
}, { raw: true } as any);
M.setHcHandler(async (args) => {
  const a = args.map(String);
  const read = a[0] === "ls" || a[0] === "status" || (["machine", "agent", "terminal", "space"].includes(a[0] ?? "") && ["ls", "list"].includes(a[1] ?? ""));
  const row: any = { cmd: "hc", args: a, read }; execLog.push(row);
  if (!read) return { code: 0, stdout: "{}", stderr: "" };
  const r = SIDE === "mac" ? await onMac("hc", a) : await realRun("hc", a); row.code = r.code; return r;
});
if (SIDE === "mac") {
  // The Mac's own home folder, asked of the Mac (no home path is written here).
  const h = (await realRun("hc", ["exec", "--on", MAC, "--", "/bin/sh", "-c", "printf %s \"$HOME\""])).stdout.trim();
  M.setHomes({ home: h, appHome: `${h}/.config/herdr-app` });
  M.setReadTextFileHandler(async (path) => {
    const r = await realRun("hc", ["file", "read", "--on", MAC, String(path)]);
    return r.code === 0 ? r.stdout : null;
  });
}

// ---------- cx stand-in
export const errors: { where: string; err: string }[] = [];
const cx: any = new Proxy({}, {
  get: (_t, k) => {
    if (k === "spawn") return (fn: any) => { (async () => fn(cx))().catch((e) => errors.push({ where: "async", err: String(e?.stack ?? e) })); return { cancel() {}, detach() {} }; };
    if (k === "timer") return { after: () => ({ cancel() {} }), every: () => ({ cancel() {} }) };
    if (k === "focus_handle") return () => ({ focus: () => {}, is_focused: () => false, blur: () => {} });
    if (k === "then") return undefined;
    return () => undefined;
  },
});
async function settle(ms = 400000) {
  const end = Date.now() + ms; let last = execLog.length; let quietSince = Date.now();
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    if (execLog.length !== last || inflight > 0) { last = execLog.length; quietSince = Date.now(); continue; }
    if (Date.now() - quietSince > 1500) break;
  }
}
const ops = (e: any): Op[] => (e && (typeof e === "object" || typeof e === "function") && e[REC] ? e.__ops : []);
const kids = (e: any): any[] => ops(e).flatMap(([n, a]) => (n === "child" ? [a[0]] : n === "children" ? (Array.isArray(a[0]) ? a[0] : []) : []));
function texts(e: any, out: string[] = [], depth = 0): string[] {
  if (depth > 200) return out;
  if (typeof e === "string" || typeof e === "number") { const s = String(e).trim(); if (s) out.push(s); return out; }
  if (Array.isArray(e)) { for (const x of e) texts(x, out, depth + 1); return out; }
  for (const k of kids(e)) texts(k, out, depth + 1);
  return out;
}
const idOf = (e: any) => String(ops(e).find(([n]) => n === "id")?.[1][0] ?? "");
function byId(e: any, want: RegExp, out: Record<string, string[]> = {}, depth = 0) {
  if (depth > 200) return out;
  if (Array.isArray(e)) { for (const x of e) byId(x, want, out, depth + 1); return out; }
  const id = idOf(e);
  if (id && want.test(id)) { out[id] = texts(e); return out; }
  for (const k of kids(e)) byId(k, want, out, depth + 1);
  return out;
}

const dir = `${import.meta.dir}/../../mods/fleet-view`;
const load = (f: string) => import(pathToFileURL(`${dir}/${f}`).href);

test("b19 tiles", async () => {
  M.resetSharedStore();
  const fleetSel = process.env.B19_FLEET ?? (SIDE === "pc" ? "local" : "");
  if (fleetSel) M.sharedStore.set("mp.fleet", fleetSel);
  const { Workspace } = await load("workspace.js");
  const spend = await load("spendview.js");
  const waste = await load("waste.js");
  const ws = new Workspace();
  try { ws.init(cx); } catch (e) { errors.push({ where: "init", err: String((e as Error)?.stack ?? e) }); }
  M.sharedStore.set("mp.view", { kind: "dashboard" });
  let el: any = null;
  const draw = () => { try { el = ws.render(cx); } catch (e) { errors.push({ where: "render", err: String((e as Error)?.stack ?? e) }); } };
  const lib = await load("lib.js");
  const mailbox = await load("mailbox.js");
  const counts = await load("counts.js");
  const row = (x: string[]) => ({ label: x[0] ?? "", value: x[1] ?? "", sub: x.slice(2).join(" ") });
  const snap = () => {
    const money = byId(el, /^mp-dk-money-(today|week|month|since)$/);
    const tiles = byId(el, /^mp-dk-t\d+$/);
    return {
      at: new Date().toISOString(),
      money: Object.fromEntries(Object.entries(money).map(([k, v]) => [k.replace("mp-dk-money-", ""), row(v)])),
      tiles: Object.values(tiles).map(row),
      statusLine: spend.moneyLine(),
    };
  };
  // Draw, wait for the reads the draw started, and draw again until a draw starts nothing new.
  const pass = async () => { for (let i = 0; i < 6; i++) { const n = execLog.length; draw(); await settle(); if (execLog.length === n && i > 1) break; } draw(); };
  await pass();
  const first = snap();
  // The spend read is kept 30 s and the task read 6 s: the second pass is what the window shows from then on.
  let steady = first;
  if (!process.env.B19_FIRST_ONLY) { await new Promise((r) => setTimeout(r, 32000)); cache.clear(); await pass(); steady = snap(); }
  // What is behind the task and mailbox tiles: every copy of every spacedock, and the mailbox's open items.
  const detail: any = {};
  if (process.env.B19_DETAIL) {
    const list = (await lib.listAllProjects()).filter((p: any) => !p.loose);
    const copies: any[] = [];
    const byKey = new Map<string, any[]>();
    for (const p0 of list) {
      const p = await lib.loadProject(p0.slug).catch(() => null);
      const tasks = (p?.tasks ?? []).filter((x: any) => !lib.isEpic(x));
      const n: Record<string, number> = {};
      for (const x of tasks) { n[x.status] = (n[x.status] ?? 0) + 1; const k = lib.taskKey(p0, x); (byKey.get(k) ?? byKey.set(k, []).get(k)!).push({ slug: p0.slug, status: x.status, completed: x.completed ?? null, updated: x.updated ?? x.updated_at ?? null }); }
      copies.push({ slug: p0.slug, fleet: p0.fleet ?? "local", name: p0.name, loaded: Boolean(p), tasks: tasks.length, byStatus: n, taskFields: tasks[0] ? Object.keys(tasks[0]) : [] });
    }
    detail.copies = copies;
    detail.differing = [...byKey].filter(([, v]) => v.length > 1 && new Set(v.map((c) => c.status)).size > 1).map(([k, v]) => ({ task: k.replace(/	/g, " | "), copies: v }));
    detail.onlyOneCopyOfShared = [...byKey].filter(([, v]) => v.length === 1).length;
    try {
      const mb = await mailbox.loadMailbox();
      detail.mailbox = counts.needsYouItems(mb.items, mb.done).map((it: any) => ({ slug: it.slug, kind: it.kind, status: it.status, from: it.from, taskId: it.taskId, text: String(it.text ?? "").slice(0, 80) }));
    } catch (e) { detail.mailboxErr = String(e); }
  }
  const out = {
    side: SIDE, savedFleetSelector: fleetSel || "(none saved: All fleets)",
    first, steady, detail,
    waste: waste.wasteTile(),
    errors,
    intercepted: execLog.filter((x) => !x.read).map((x) => `${x.cmd} ${x.args.join(" ")}`),
    failedReads: [...new Set(execLog.filter((x) => x.read && x.code).map((x) => `${x.code} ${x.args.join(" ")} :: ${x.err ?? ""}`))],
    reads: execLog.filter((x) => x.read).length,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}, 60 * 60 * 1000);
