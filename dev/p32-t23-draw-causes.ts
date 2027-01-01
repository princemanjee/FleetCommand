// Task P32.SS1.SH2.T23: who asked for each draw of a window. `countDraws` changes a trial's own copy of FleetView, never the
// mod itself, so that the window's log names every live value that came in, every write of a shared value, every
// cx.notify() by its file and line, and every draw with its time in script. `sayCauses` reads that log back: the draws
// that follow each other within FRAME_GAP_MS are one frame, and what was asked since the frame before is its cause.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FRAME_GAP_MS = 30;

const COUNTER = `import * as h from "herdr";
const say = (w, x, n) => { try { console.warn("fvsay " + JSON.stringify([Date.now(), w, x, n ?? 0])); } catch {} };
globalThis.__fvN = (x) => say("notify", x);
globalThis.__fvD = (x, ms) => say("draw", x, ms);
const was = (globalThis.__fvWas ??= new WeakMap());
const diff = (a, b) => (a && b && typeof a === "object" && typeof b === "object" ? [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort().join("+") : "all");
globalThis.__fvV = (values, bucket, key, v) => {
  const kind = ["fleet", "spacedocks", "spend"].includes(bucket) ? key.split(".").slice(2).join(".").replace(/\\d+/g, "N") : "item";
  const had = values.buckets.get(bucket)?.get(key);
  say("value", bucket + " " + kind + ": " + (v === undefined ? "deleted" : had === undefined ? "new" : diff(had, v).slice(0, 60)));
};
export function setShared(k, v) { say("shared", k); if (k === "mp.live") say("link", v?.phase + (v?.quiet ? " quiet" : "") + (v?.error ? " " + v.cause : "")); return h.setShared(k, v); }
`;

const one = (text: string, from: string, to: string, where: string) => {
  if (text.split(from).length !== 2)
    throw new Error(`${where} has not one: ${from}`);
  return text.replace(from, () => to);
};

/** Makes the copy in `mod` name on the window's log what asks for its draws. */
export function countDraws(mod: string): void {
  for (const file of readdirSync(mod).filter((f) => f.endsWith(".js"))) {
    const path = join(mod, file);
    const text = readFileSync(path, "utf8");
    let out = text
      .split("\n")
      .map((line, i) =>
        line
          .replace(
            /^import \{([^}]*)\} from "herdr";/,
            (all, names: string) => {
              const list = names.split(",").map((n) => n.trim());
              if (!list.includes("setShared")) return all;
              const rest = list.filter((n) => n && n !== "setShared");
              return `import { ${rest.join(", ")} } from "herdr"; import { setShared } from "./fvcount.js";`;
            },
          )
          .replace(
            /(^|[^\w.)?])(cx2?|tcx|\(c \?\? cx\))\.notify\(/g,
            (_all, before: string, cx: string) =>
              `${before}(globalThis.__fvN?.("${file.slice(0, -3)}:${i + 1}"), ${cx}).notify(`,
          ),
      )
      .join("\n");
    if (file === "livestore.js")
      out = one(
        out,
        "    const m = this.bucket(bucket);\n",
        "    globalThis.__fvV?.(this, bucket, key, value);\n    const m = this.bucket(bucket);\n",
        file,
      );
    if (file === "views.js")
      out = one(
        out,
        "  v.drawing = false;\n",
        "  v.drawing = false; globalThis.__fvD?.(name, ms);\n",
        file,
      );
    if (file === "drawpace.js")
      out = one(
        out,
        "    c.ms = Date.now() - from;\n",
        "    c.ms = Date.now() - from; globalThis.__fvD?.(`panel ${c.p.host.name}#${c.p.name}`, c.ms);\n",
        file,
      );
    if (out !== text) writeFileSync(path, out);
  }
  writeFileSync(join(mod, "fvcount.js"), COUNTER);
}

type Said = [
  number,
  "notify" | "shared" | "value" | "draw" | "link",
  string,
  number,
];

/** What the log says of the time from `from` to `to`: lines to print. */
export function sayCauses(
  log: string,
  from: number,
  to: number,
  rows = 14,
): string[] {
  const all: Said[] = [];
  for (const m of log.matchAll(/fvsay (\[.*\])\s*$/gm)) {
    const s = JSON.parse(m[1] as string) as Said;
    if (s[0] >= from && s[0] < to) all.push(s);
  }
  const causes = new Map<string, number>();
  const views = new Map<string, { n: number; ms: number; most: number }>();
  const values = new Map<string, number>();
  const links = new Map<string, number>();
  const add = (m: Map<string, number>, k: string) =>
    m.set(k, (m.get(k) ?? 0) + 1);
  let asked = new Set<string>();
  let came = new Set<string>();
  let frames = 0;
  let lastDraw = -Infinity;
  for (const [t, what, x, ms] of all) {
    if (what === "value") {
      add(values, x);
      came.add(x.split(":")[0] as string);
    } else if (what === "link") add(links, x);
    else if (what === "draw") {
      if (t - lastDraw > FRAME_GAP_MS) {
        frames++;
        add(causes, [...asked].sort().join(" + ") || "the window itself");
        asked = new Set();
      }
      lastDraw = t;
      const v = views.get(x) ?? { n: 0, ms: 0, most: 0 };
      views.set(x, { n: v.n + 1, ms: v.ms + ms, most: Math.max(v.most, ms) });
    } else if (what === "shared" && x === "mp.live") {
      asked.add(
        `mp.live (${[...came].sort().join(", ") || "no value changed"})`,
      );
      came = new Set();
    } else asked.add(what === "shared" ? `shared ${x}` : x);
  }
  const top = (m: Map<string, number>) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, rows)
      .map(([k, n]) => `    ${String(n).padStart(4)}  ${k}`);
  let script = 0;
  let draws = 0;
  for (const v of views.values()) {
    script += v.ms;
    draws += v.n;
  }
  return [
    `  frames ${frames}, draws ${draws}, in script ${script} ms`,
    "  the link said, by write of mp.live:",
    ...top(links),
    "  asked for by:",
    ...top(causes),
    "  views drawn (times, ms in all, longest):",
    ...[...views]
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, rows)
      .map(
        ([k, v]) =>
          `    ${String(v.n).padStart(4)}  ${k}  ${v.ms} ms, ${v.most}`,
      ),
    "  values that came in:",
    ...top(values),
  ];
}
