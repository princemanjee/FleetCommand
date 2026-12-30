// Task P31.SS1.SH1.T13, for a copy of the mod only: bun dev/t13-holders.ts <mod folder, changed in place> <output folder>
// Every 5 s one line: of the plan's values, projects, models, views, trees and drawn parts made so far, how many are still alive.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [mod, out] = process.argv.slice(2) as [string, string];
mkdirSync(out, { recursive: true });
const swap = (f: string, pairs: [string, string][]) => {
  let s = readFileSync(join(mod, f), "utf8");
  for (const [a, b] of pairs) {
    if (s.split(a).length !== 2) throw new Error(`${f} has not one: ${a}`);
    s = s.replace(a, () => b);
  }
  writeFileSync(join(mod, f), s);
};
const W = (kind: string, x: string) =>
  `(globalThis.__w ??= []).push(["${kind}", new WeakRef(${x})]);`;
swap("pagecache.js", [
  [
    "        put(b, k, undefined);\n        fresh.delete",
    `        ${W("value-gone", "values.get(b, k) ?? {}")}\n        put(b, k, undefined);\n        fresh.delete`,
  ],
]);
swap("livepages.js", [
  [
    "    yield { built: sd };\n",
    `    if (planItems.length > 500) { ${W("planItems", "planItems")} for (let i = 0; i < planItems.length; i += 50) ${W("item", "planItems[i]")} }\n    yield { built: sd };\n`,
  ],
]);
swap("livepages.js", [
  [
    "    cache?.set(ck(m, sd), { m, project });\n",
    "    if (planItems.length > 1000) globalThis.__trap?.(project);\n    cache?.set(ck(m, sd), { m, project });\n",
  ],
]);
swap("planview.js", [
  [
    "      Object.assign(s, { model, view, viewOf: model,",
    `      ${W("model", "model")} ${W("view", "view")} ${W("cols", "cols")} ${W("tree", "tree")}\n      Object.assign(s, { model, view, viewOf: model,`,
  ],
]);
swap("drawpace.js", [
  [
    "    const el = draw(cx);\n",
    `    const el = draw(cx); ${W("element", "el")}\n`,
  ],
  [
    "  init(props) { this.p = PLACES.by.get(props?.no); }",
    `  init(props) { ${W("Place", "this")} this.p = PLACES.by.get(props?.no); }`,
  ],
  [
    "  init(props) { this.c = PLACES.by.get",
    `  init(props) { ${W("Copy", "this")} this.c = PLACES.by.get`,
  ],
]);
writeFileSync(
  join(mod, "t13probe.js"),
  `import { writeTextFile, liveValues } from "./lib.js";
import * as K0 from "gpui-kit";
import * as K1 from "gpui-base";
// Every handler an element is given, with the place it came from: what the app holds is seen by nothing else.
const FNS = (globalThis.__fns = []); let patchedFns = 0;
function patchHandlers() {
  const protos = new Set();
  const from = (o) => { for (let i = 0; o && o !== Object.prototype && o !== Function.prototype && i < 6; i++, o = Object.getPrototypeOf(o)) protos.add(o); };
  for (const K of [K0, K1]) for (const k of Object.keys(K)) { try { from(K[k].prototype); } catch {} }
  for (const f of [() => K0.div(), () => K1.h_flex(), () => K1.v_flex()]) { try { from(f()); } catch {} }
  for (const o of protos) for (const k of Object.getOwnPropertyNames(o)) if (/^on_/.test(k)) { try {
    const was = o[k]; if (typeof was !== "function") continue;
    o[k] = function (...a) { const at = a.findIndex((x) => typeof x === "function"); if (at >= 0) { const box = { f: a[at], k, at: Date.now() }; FNS.push(new WeakRef(box)); a[at] = (...x) => box.f?.(...x); } return was.apply(this, a); };
    patchedFns++;
  } catch {} }
}
patchHandlers();
const OUTDIR = ${JSON.stringify(`${out}/`)};
const FREE = { owner: null }, from = Date.now();
let n = 0, high = 0, lowAt = 0, walked = false;
// Whether a WeakMap lets go of an entry whose value leads back to its key.
const WM = new WeakMap(), ring = (() => { const k = []; WM.set(k, { k }); return new WeakRef(k); })(), plain = (() => { const k = []; WM.set(k, {}); return new WeakRef(k); })();
// The way from what the window keeps by name to each plan list, model and project still alive; a closure's own cannot be seen.
function* walk(targets) {
  const weak = [];
  for (const [f, g] of globalThis.__mods ?? []) { try { for (const [k, x] of Object.entries(g())) if (x instanceof WeakMap) weak.push([x, f + " " + k]); } catch {} }
  const seen = new Set([globalThis.__w]), found = new Map(), todo = [[globalThis, "global"], ...(globalThis.__mods ?? []).map(([f, g]) => { try { return [g(), f]; } catch { return [{}, f]; } }), ...(globalThis.__v ?? []).map((v, i) => [v, "view" + i + ":" + (v?.constructor?.name ?? "?") + ":" + (v?.role ?? "")])];
  let waiting = 0, idle = 0;
  for (let at = 0; at < todo.length || (waiting > 0 && idle < 200); at++) {
    if (at >= todo.length) { at--; idle++; yield "wait"; continue; }
    const [o, path] = todo[at];
    todo[at] = null;
    if (at % 10 === 0) yield;
    if (seen.has(o)) continue;
    seen.add(o);
    const add = (x, name) => {
      if (x === null || (typeof x !== "object" && typeof x !== "function")) return;
      const t = targets.get(x);
      if (t) { const l = found.get(t) ?? found.set(t, []).get(t); if (l.length < 8) l.push(path + name); }
      if (!seen.has(x) && path.length < 300) todo.push([x, path + name]);
    };
    for (const [w, name] of weak) { let x; try { x = w.get(o); } catch {} if (x) add(x, "[[weak " + name + "]]"); }
    // A promise that ended keeps its value; it comes in a later turn, so the walk goes on until none is left.
    if (o instanceof Promise) { waiting++; const got = (x) => { waiting--; add(x, "[[promise]]"); }; o.then(got, got); }
    try {
      if (o instanceof Map) { let i = 0; for (const [k, v] of o) { add(k, "{key" + i + "}"); add(v, "{" + String(typeof k === "string" ? k.slice(0, 40) : i) + "}"); i++; } }
      else if (o instanceof Set) { for (const v of o) add(v, "{set}"); }
      for (const k of Reflect.ownKeys(o)) { const d = Object.getOwnPropertyDescriptor(o, k); if (d && "value" in d) add(d.value, "." + String(k).slice(0, 40)); }
    } catch {}
  }
  return { found, seen: seen.size };
}
// The engine cleans up once its heap grew by half: rings of small objects until one made first is gone.
const clean = (cx, then) => {
  const canary = (() => { const o = {}; o.o = o; return new WeakRef(o); })();
  let ended = false;
  const go = (cx) => {
    if (ended) return;
    if (canary.deref() === undefined) { cx.timer.after(50, then, FREE); return; }
    cx.timer.after(3, go, FREE);
    for (const to = Date.now() + 8; Date.now() < to; ) for (let i = 0; i < 200; i++) { const a = {}; a.a = a; }
  };
  go(cx);
};
const lookFor = (cx) => {
  const targets = new Map(), count = {};
  for (const [k, r] of globalThis.__w ?? []) { if (k === "item" || k === "element" || k === "Place" || k === "Copy") continue; const o = r.deref(); count[k] = (count[k] ?? 0) + 1; if (o) targets.set(o, k + "#" + count[k] + (Array.isArray(o) ? "(" + o.length + ")" : "")); }
  TR.forEach((t, i) => { const p = t.ref.deref(); if (p) targets.set(p, "PROJECT " + i + "(" + t.n + ")"); });
  let steps = walk(targets);
  let ended = false;
  const go = (cx) => {
    if (ended) return;
    cx.timer.after(4, go, FREE);
    for (const to = Date.now() + 10; Date.now() < to; ) {
      let r; try { r = steps.next(); } catch (e) { globalThis.__why = String(e); steps = walk(targets); return; }
      if (!r.done) { if (r.value === "wait") return; continue; }
      ended = true;
      const lines = [r.value.seen + " objects walked; a WeakMap entry whose value holds its key: " + (ring.deref() ? "ALIVE" : "gone") + ", a plain one: " + (plain.deref() ? "ALIVE" : "gone")];
      for (const t of targets.values()) lines.push(t + ": " + (r.value.found.get(t)?.join("\\n      ") ?? "NO NAMED WAY (a closure or a task)"));
      cx.timer.after(5, (cx) => say(lines), FREE);
      return;
    }
  };
  const say = (lines) => {
      const now = Date.now(), s = (t) => ((now - t) / 1000).toFixed(0) + " s ago";
      lines.push("-- draws of places kept:");
      const old = {};
      for (const p of globalThis.__fvPlaces.by.values()) { const k = p.host.name + "#" + p.name + (p.off ? ", off" : "") + ", old " + p.copies.map((c) => c ? String(Boolean(c.old)) : "-").join("/"); old[k] = 1; }
      lines.push(...Object.keys(old).map((x) => "   " + x));
      lines.push("-- tasks not ended, begun more than 8 s ago (" + (globalThis.__patched ?? "not patched") + "):");
      for (const t of globalThis.__tasks ?? []) if (now - t.at > 8000) lines.push("   " + s(t.at) + " " + t.who);
      writeTextFile(${JSON.stringify(`${out}/`)} + "ways.txt", lines.join("\\n") + "\\n").catch(() => {});
  };
  go(cx);
};
// Who read each large build, and when last: one that is still alive says who may hold it.
const TR = [];
globalThis.__trap = (p) => {
  const t = { ref: new WeakRef(p), made: Date.now(), n: p.planItems.length, by: new Map() };
  TR.push(t);
  for (const k of ["slug", "planItems", "name", "agents", "tasks"]) {
    let v = p[k];
    Object.defineProperty(p, k, { enumerable: true, configurable: true, set(x) { v = x; }, get() {
      t.by.set(k + " " + String(new Error().stack ?? "").split("\\n").slice(1, 4).map((l) => l.trim().replace(/^at /, "").split("/").pop()).join(" <- "), Date.now());
      return v;
    } });
  }
};
const handlers = (cx) => {
  const lines = [], s = (t) => ((t - from) / 1000).toFixed(1);
  // Timers not run and tasks not ended that began before the plan went; the timers' closures are then let go.
  if (!globalThis.__cut) {
    globalThis.__cut = true;
    const pend = [];
    for (const b of globalThis.__pend ?? []) if (b.at < lowAt + 2000) { pend.push(s(b.at) + " " + (b.f ? "WAITS " : "runs ") + b.who); if (b.f) b.f = null; }
    writeTextFile(OUTDIR + "pending.txt", "now " + s(Date.now()) + ", plan gone at " + s(lowAt) + "\\n" + pend.join("\\n") + "\\n").catch(() => {});
    globalThis.__why = "timers cut at " + s(Date.now()) + " ";
    cx.timer.after(17000, handlers, FREE);
    return;
  }
  for (const t of TR) {
    const on = t.ref.deref() !== undefined;
    lines.push("== made " + s(t.made) + " s, " + t.n + " items, " + (on ? "ALIVE" : "gone"));
    // What it is worth: the build that stays is emptied where it is, whoever holds it.
    if (on && t.n > 2000) { const p = t.ref.deref(); for (const k of Object.keys(p)) if (p[k] && typeof p[k] === "object") p[k] = Array.isArray(p[k]) ? [] : {}; globalThis.__why = "emptied at " + s(Date.now()) + " "; }
    if (on) for (const [w, at] of [...t.by].sort((a, b) => b[1] - a[1]).slice(0, 60)) lines.push("  " + s(at) + " " + w);
  }
  writeTextFile(OUTDIR + "readers.txt", "plan gone at " + s(lowAt) + "\\n" + lines.join("\\n") + "\\n").catch(() => {});
};
const step = (cx) => {
  cx.timer.after(2000, step, FREE);
  const held = liveValues().size();
  high = Math.max(high, held);
  if (high > 2500 && held < 2000) lowAt ||= Date.now(); else lowAt = 0;
  if (lowAt && !walked && Date.now() - lowAt > 7000) { walked = true; globalThis.__walked = true; cx.timer.after(150000, handlers, FREE); }
  // The newest ring that is gone says when the engine last collected.
  for (const r of (globalThis.__rings ??= [])) if (!r.gone && r.ref.deref() === undefined) { r.gone = true; globalThis.__lastGc = r.at; }
  { const o = {}; o.o = o; globalThis.__rings.push({ at: ((Date.now() - from) / 1000).toFixed(0), ref: new WeakRef(o) }); }
  const by = {};
  const w = (globalThis.__w ??= []);
  for (const [k, r] of w) { const e = (by[k] ??= [0, 0]); e[0]++; if (r.deref() !== undefined) e[1]++; }
  writeTextFile(${JSON.stringify(`${out}/`)} + "alive-" + String(++n).padStart(3, "0") + ".txt", ((Date.now() - from) / 1000).toFixed(0) + " s, " + liveValues().size() + " values, last collection after " + (globalThis.__lastGc ?? "-") + " s: " + (globalThis.__why ?? "") + (walked ? "walked " : "") + Object.entries(by).map(([k, e]) => k + " " + e[1] + "/" + e[0]).join(", ") + "\\n").catch(() => {});
};
const who = () => String(new Error().stack ?? "").split("\\n").slice(3, 6).map((l) => l.trim().replace(/^at /, "").split("/").pop()).join(" <- ");
function patch(cx) {
  try {
    let o = cx;
    while (o && !Object.getOwnPropertyDescriptor(o, "spawn")) o = Object.getPrototypeOf(o);
    // A closure that ran is let go here, whatever the app keeps of it.
    
    const was = o.spawn, all = (globalThis.__tasks = new Set());
    o.spawn = function (f, ...rest) {
      const t = { at: Date.now(), who: who() }, b = { f };
      f = null;
      all.add(t);
      return was.call(this, async (cx) => { const g = b.f; b.f = null; try { return await g(cx); } finally { all.delete(t); } }, ...rest);
    };
    globalThis.__patched = "patched " + (cx.spawn === o.spawn);
  } catch (e) { globalThis.__patched = "no: " + e; }
}
export const startT13 = (cx) => { patch(cx); cx.timer.after(5000, step, FREE); };
`,
);
swap("drawpace.js", [
  [
    "  p.want = { sig, draw };\n",
    "  p.want = { sig, draw };\n  (globalThis.__draws ??= []).push([`${host.name}#${name}`, new WeakRef(draw), Date.now()]);\n",
  ],
]);
// Every file's own variables too: a list kept in one is named by nothing else.
for (const f of readdirSync(mod)) {
  if (!f.endsWith(".js") || f === "t13probe.js") continue;
  // Each WeakMap behind a wrapper, so that it can be emptied.
  let js = readFileSync(join(mod, f), "utf8").replaceAll(
    "new WeakMap()",
    `((file) => { const o = { file, w: new WeakMap(), get(k) { return this.w.get(k); }, set(k, v) { this.w.set(k, v); return this; }, has(k) { return this.w.has(k); }, delete(k) { return this.w.delete(k); } }; (globalThis.__wms ??= []).push(o); return o; })("${f}")`,
  );
  js = js
    .replace(/\b([\w$]+)\.timer\.after\(/g, "globalThis.__ta($1, ")
    .replace(/\b([\w$]+)\.spawn\((?!process)/g, "globalThis.__sp($1, ");
  js = `globalThis.__at ??= () => String(new Error().stack ?? "").split("\\n").slice(3, 5).map((l) => l.trim().replace(/^at /, "").split("/").pop()).join(" <- "); globalThis.__pend ??= new Set();
globalThis.__ta ??= (cx, ms, f, ...r) => { const b = { f, ms, at: Date.now(), who: "timer " + ms + " " + globalThis.__at() }; f = null; globalThis.__pend.add(b); return cx.timer.after(ms, (cx) => { const g = b.f; b.f = null; globalThis.__pend.delete(b); return g?.(cx); }, ...r); };
globalThis.__sp ??= (o, f, ...r) => { if (typeof f !== "function") return o.spawn(f, ...r); const b = { f, at: Date.now(), who: "task " + globalThis.__at() }; f = null; globalThis.__pend.add(b); return o.spawn((cx) => { const g = b.f; b.f = null; const x = g(cx); if (x && typeof x.then === "function") { const end = () => globalThis.__pend.delete(b); x.then(end, end); } else globalThis.__pend.delete(b); return x; }, ...r); };
${js}`;
  const names = [
    ...js.matchAll(/^(?:export )?(?:let|const|var) ([A-Za-z_$][\w$]*) =/gm),
  ].map((m) => m[1] as string);
  writeFileSync(
    join(mod, f),
    `${js}\n(globalThis.__mods ??= []).push(["${f}", () => ({ ${names.join(", ")} })]);\n`,
  );
}
// Every view says itself, so that the walk begins at each.
for (const f of [
  "chat",
  "lcars",
  "sidebar",
  "status",
  "toolbar",
  "workspace",
  "termpeek",
  "toast",
  "palette",
]) {
  const js = readFileSync(join(mod, `${f}.js`), "utf8");
  writeFileSync(
    join(mod, `${f}.js`),
    js.replace(
      "  init(cx) {",
      "  init(cx) { (globalThis.__v ??= []).push(this);",
    ),
  );
}
const views = readFileSync(join(mod, "views.js"), "utf8");
if (views.split("startNotifier(cx);").length !== 2) throw new Error("views.js");
writeFileSync(
  join(mod, "views.js"),
  `import { startT13 } from "./t13probe.js";\n${views.replace("startNotifier(cx);", "startT13(cx); startNotifier(cx);")}`,
);
