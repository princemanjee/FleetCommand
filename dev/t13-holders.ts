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
const FREE = { owner: null }, from = Date.now();
let n = 0, high = 0, lowAt = 0, walked = false;
// Whether a WeakMap lets go of an entry whose value leads back to its key.
const WM = new WeakMap(), ring = (() => { const k = []; WM.set(k, { k }); return new WeakRef(k); })(), plain = (() => { const k = []; WM.set(k, {}); return new WeakRef(k); })();
// The way from what the window keeps by name to each plan list, model and project still alive; a closure's own cannot be seen.
function* walk(targets) {
  const weak = [];
  for (const [f, g] of globalThis.__mods ?? []) { try { for (const [k, x] of Object.entries(g())) if (x instanceof WeakMap) weak.push([x, f + " " + k]); } catch {} }
  const seen = new Set([globalThis.__w]), found = new Map(), todo = [[globalThis, "global"], ...(globalThis.__mods ?? []).map(([f, g]) => { try { return [g(), f]; } catch { return [{}, f]; } }), ...(globalThis.__v ?? []).map((v, i) => [v, "view" + i + ":" + (v?.constructor?.name ?? "?") + ":" + (v?.role ?? "")])];
  for (let at = 0; at < todo.length; at++) {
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
  let steps = walk(targets);
  let ended = false;
  const go = (cx) => {
    if (ended) return;
    cx.timer.after(4, go, FREE);
    for (const to = Date.now() + 10; Date.now() < to; ) {
      let r; try { r = steps.next(); } catch (e) { globalThis.__why = String(e); steps = walk(targets); return; }
      if (!r.done) continue;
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
const step = (cx) => {
  cx.timer.after(2000, step, FREE);
  const held = liveValues().size();
  high = Math.max(high, held);
  if (high > 4000 && held < 2000) lowAt ||= Date.now(); else lowAt = 0;
  if (lowAt && !walked && Date.now() - lowAt > 7000) { walked = true; lookFor(cx); }
  const by = {};
  const w = (globalThis.__w ??= []);
  for (const [k, r] of w) { const e = (by[k] ??= [0, 0]); e[0]++; if (r.deref() !== undefined) e[1]++; }
  writeTextFile(${JSON.stringify(`${out}/`)} + "alive-" + String(++n).padStart(3, "0") + ".txt", ((Date.now() - from) / 1000).toFixed(0) + " s, " + liveValues().size() + " values: " + (globalThis.__why ?? "") + (walked ? "walked " : "") + Object.entries(by).map(([k, e]) => k + " " + e[1] + "/" + e[0]).join(", ") + "\\n").catch(() => {});
};
const who = () => String(new Error().stack ?? "").split("\\n").slice(3, 6).map((l) => l.trim().replace(/^at /, "").split("/").pop()).join(" <- ");
function patch(cx) {
  try {
    let o = cx;
    while (o && !Object.getOwnPropertyDescriptor(o, "spawn")) o = Object.getPrototypeOf(o);
    const was = o.spawn, all = (globalThis.__tasks = new Set());
    o.spawn = function (f, ...rest) {
      const t = { at: Date.now(), who: who() };
      all.add(t);
      return was.call(this, async (cx) => { try { return await f(cx); } finally { all.delete(t); } }, ...rest);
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
  const js = readFileSync(join(mod, f), "utf8");
  const names = [
    ...js.matchAll(/^(?:export )?(?:let|const|var) ([A-Za-z_$][\w$]*) =/gm),
  ].map((m) => m[1] as string);
  if (names.length)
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
