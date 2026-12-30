// Task P30.SS2.SH2.T9, for a copy of the mod only: bun dev/build-holders.ts <mod folder, changed in place> <output folder>
// 1) three small tasks, each holding a list of its own: one that ends, one that waits for good, one the runtime cuts off.
// 2) every build of the projects (lib.js runProjectsBuild): how it ended, and whether what it made is still alive.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
swap("lib.js", [
  [
    "  const mine = (LIVE.building = {});\n",
    `  const mine = (LIVE.building = {});
  const note = { at: Date.now(), end: "went on", refs: [] };
  (globalThis.__builds ??= []).push(note);
`,
  ],
  [
    "{ LIVE.building = null; return false; }\n  const d = (LIVE.dirty",
    '{ LIVE.building = null; note.end = "nothing to do"; return false; }\n  const d = (LIVE.dirty',
  ],
  [
    "    const steps = livePages.liveProjectSteps(pageVals(), opts);\n    for (;;) {\n      const r = steps.next();\n",
    `    const steps = livePages.liveProjectSteps(pageVals(), opts);
    note.steps = new WeakRef(steps);
    for (;;) {
      const r = steps.next();
      if (r.value?.machine) { const c = d.cache.get(r.value.machine + "\\0" + r.value.spacedock); if (c) note.refs.push([c.project.planItems.length, new WeakRef(c.project)]); }
`,
  ],
  [
    "  d.doing = null;\n  LIVE.projBuilt",
    '  note.end = LIVE.projError ? "failed" : done ? "done" : "not done";\n  d.doing = null;\n  LIVE.projBuilt',
  ],
  [
    "export function projectsBuildLost() {\n",
    `export function projectsBuildLost() {
  for (const b of (globalThis.__builds ?? []).slice(-1)) if (b.end === "went on") b.end = "LOST after " + (Date.now() - b.at) + " ms";
`,
  ],
]);
swap("livestart.js", [
  [
    "  FILL.restarts++;\n",
    "  FILL.restarts++;\n  (globalThis.__restarts ??= []).push(Date.now());\n",
  ],
]);
writeFileSync(
  join(mod, "cutprobe.js"),
  `import { writeTextFile, liveProjectsNow } from "./lib.js";
const FREE = { owner: null };
const OUTDIR = ${JSON.stringify(`${out}/`)};
const from = Date.now(), tests = [];
let n = 0;
const list = () => Array.from({ length: 2000 }, (_, i) => ({ i }));
const task = (cx, name, f) => {
  const t = { name, got: false };
  tests.push(t);
  cx.spawn(async (cx) => {
    const held = list();
    t.ref = new WeakRef(held);
    await cx.sleep(20);
    t.got = true;
    await f(held, cx);
    t.ended = held.length;
  }, FREE);
};
const step = (cx) => {
  cx.timer.after(5000, step, FREE);
  try { look(cx); } catch (e) { writeTextFile(OUTDIR + "error-" + n + ".txt", String(e?.stack ?? e)).catch(() => {}); }
};
const look = (cx) => {
  n++;
  if (n === 2) task(cx, "ends", async () => {});
  if (n === 2) task(cx, "waits for good", async () => { await new Promise(() => {}); });
  if (n === 3) task(cx, "cut off by the runtime", async (held) => { for (let i = 0; ; i++) held[i % 2000].i++; });
  const now = new Set(liveProjectsNow());
  const s = (t) => ((t - from) / 1000).toFixed(0) + " s";
  const rows = (globalThis.__builds ?? []).filter((b) => b.end !== "nothing to do").map((b) => {
    let live = 0, old = 0, items = 0;
    for (const [k, r] of b.refs) { const p = r.deref(); if (p) { live++; if (!now.has(p)) { old++; items += k; } } }
    return s(b.at) + " " + b.end + ": made " + b.refs.length + " projects, " + live + " alive, " + old + " of them old, with " + items + " plan items; its steps " + (b.steps?.deref() ? "ALIVE" : "gone");
  });
  writeTextFile(${JSON.stringify(`${out}/`)} + "now-" + String(n).padStart(3, "0") + ".txt", [
    "at " + s(Date.now()),
    ...tests.map((t) => t.name + ": started " + t.got + ", ended " + (t.ended !== undefined) + ", its list " + (t.ref?.deref() ? "ALIVE" : "gone")),
    "restarts of the link: " + (globalThis.__restarts ?? []).map(s).join(", "),
    ...rows,
  ].join("\\n") + "\\n").catch(() => {});
};
export const startCutProbe = (cx) => cx.timer.after(5000, step, FREE);
`,
);
const views = readFileSync(join(mod, "views.js"), "utf8");
if (views.split("startNotifier(cx);").length !== 2) throw new Error("views.js");
writeFileSync(
  join(mod, "views.js"),
  `import { startCutProbe } from "./cutprobe.js";\n${views.replace("startNotifier(cx);", "startCutProbe(cx); startNotifier(cx);")}`,
);
