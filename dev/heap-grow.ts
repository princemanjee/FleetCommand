// Task P30.SS2.SH2.T9: bun dev/heap-grow.ts <earlier> <later>, two files of `malloc_history <memgraph> -allBySize -q` of one Mac window with
// MallocStackLogging=lite: live bytes by who made them, later minus earlier.
import { readFileSync } from "node:fs";
const read = (f: string) => {
  const rows: { n: number; b: number; fr: string[] }[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    const m = /^(\d+) calls? for (\d+) bytes: (.*)$/.exec(l);
    if (!m) continue;
    const fr = (m[3] as string).split(" | ").map((x) =>
      x
        .replace(/^0x[0-9a-f]+ /, "")
        .replace(/::h[0-9a-f]{16}.*$/, "")
        .replace(/_\$LT\$|\$GT\$|\$u20\$|\$u7b\$|\$u7d\$|\$RF\$/g, " ")
        .trim(),
    );
    rows.push({ n: Number(m[1]), b: Number(m[2]), fr });
  }
  return rows;
};
const JS =
  /\(Herdr\) (_?JS_|js_|_js_|__JS|add_property|build_|free_|resize_|find_|init_|map_|string_buffer|lre_|gc_|mark_|quickjs|async_func|OP_)/;
const ALLOC =
  /malloc|calloc|realloc|alloc::|RawVec|raw_vec|hashbrown|finish_grow|reserve|_rdl_|__rust|Arc|String|to_vec|clone/i;
const kind = (fr: string[]) => {
  const own = fr.filter((x) => x.includes("(Herdr)"));
  const last =
    own.filter((x) => !ALLOC.test(x)).at(-1) ?? own.at(-1) ?? fr.at(-1) ?? "?";
  const js = own.length > 0 && JS.test(own.at(-1) as string);
  return `${js ? "SCRIPT" : "app   "} ${last.replace("(Herdr) ", "")}`;
};
const sum = (rows: ReturnType<typeof read>, key: (fr: string[]) => string) => {
  const m = new Map<string, [number, number]>();
  for (const r of rows) {
    if (r.n === 1 && r.b > 5e6) continue; // a mapped region, not a block
    const k = key(r.fr),
      e = m.get(k) ?? [0, 0];
    e[0] += r.n;
    e[1] += r.b;
    m.set(k, e);
  }
  return m;
};
const [a, b] = process.argv.slice(2).map(read) as [
  ReturnType<typeof read>,
  ReturnType<typeof read>,
];
const show = (title: string, key: (fr: string[]) => string, top: number) => {
  const x = sum(a, key),
    y = sum(b, key);
  console.log(`== ${title}`);
  [...new Set([...x.keys(), ...y.keys()])]
    .map(
      (k) =>
        [
          k,
          (y.get(k)?.[1] ?? 0) - (x.get(k)?.[1] ?? 0),
          (y.get(k)?.[0] ?? 0) - (x.get(k)?.[0] ?? 0),
          y.get(k)?.[1] ?? 0,
        ] as const,
    )
    .sort((p, q) => q[1] - p[1])
    .slice(0, top)
    .forEach(([k, d, n, t]) => {
      console.log(
        `${(d / 1048576).toFixed(2).padStart(7)} MiB ${String(n).padStart(7)} blocks (now ${(t / 1048576).toFixed(1)}) ${k.slice(0, 150)}`,
      );
    });
};
show("script or app", (fr) => kind(fr).slice(0, 6), 3);
show("by the last function of the app", kind, 24);
const step = (fr: string[]) =>
  fr
    .filter((x) =>
      /herdr_app::|herdr_|gpui::(window|app|elements|view)/.test(x),
    )
    .slice(-3)
    .map((x) => x.replace("(Herdr) ", "").slice(0, 70))
    .join(" > ");
show("by the app's own last three steps", step, 14);
