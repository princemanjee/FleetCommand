// Copies real ledger samples into test fixtures for the live store's key mapping (task P26.SS2.SH1.T1).
//
//   bun scripts/livestore-fixtures.ts <spacedock root> <fixture name> [--tasks <n>]
//
// Reads <root>/.fleet/ledger/events.jsonl and plan.json and writes test/fixtures/livestore/<name>.events.jsonl
// and <name>.plan.json. No private text is kept: every free-text field (words, lines, prompts, titles,
// descriptions, reasons, commands) becomes "<text>", every absolute path "<path>", every file list "<file>".
// Ids, kinds, times, states, task ids, models and counts are kept as they are, which is all the mapping reads.
//
// What is kept, in the ledger's own order: every record of the last <n> dispatched Tasks (default 6), the
// first three records of every kind, and the last 120 records. The plan keeps those Tasks with their parents,
// five held items and three items of every level.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TEXT = new Set([
  "text",
  "line",
  "prompt",
  "words",
  "reasons",
  "reason",
  "detail",
  "command",
  "error",
  "desc",
  "title",
  "why",
  "notes",
  "blocked_reason",
  "detail_sources",
  "happens",
  "should",
  "steps",
  "finding",
  "report",
  "where",
  "label",
  "chosen",
  "option",
]);
const PATHISH = /^(\/Users\/|\/home\/|[A-Za-z]:[\\/]|\/private\/|\/tmp\/|~\/)/;
// A path anywhere inside a longer string (a "where" or a message): the whole string goes.
const HAS_PATH =
  /(\/Users\/|\/home\/|[A-Za-z]:\\|\/private\/|Application Support)/;

export function scrub(x: unknown, key = ""): unknown {
  if (TEXT.has(key) && x !== null && x !== undefined)
    return typeof x === "string"
      ? "<text>"
      : Array.isArray(x)
        ? x.map(() => "<text>")
        : "<text>";
  if (key === "files" && Array.isArray(x)) return x.map(() => "<file>");
  // A machine's host name names its owner's computer.
  if ((key === "machine" || key === "host") && typeof x === "string")
    return "<machine>";
  if (typeof x === "string")
    return PATHISH.test(x) ? "<path>" : HAS_PATH.test(x) ? "<text>" : x;
  if (Array.isArray(x)) return x.map((v) => scrub(v));
  if (x && typeof x === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) o[k] = scrub(v, k);
    return o;
  }
  return x;
}

interface Rec {
  id: string;
  ts: string;
  kind: string;
  actor?: string;
  data?: Record<string, unknown>;
}

const taskOf = (r: Rec): string | undefined => {
  const t = r.data?.task;
  if (typeof t === "string") return t;
  const tail = /^[a-z]+-(P\d+(\.[A-Z]+\d+)*)$/i.exec(r.actor ?? "")?.[1];
  return tail?.toUpperCase();
};

export function pickRecords(records: Rec[], tasks: number): Rec[] {
  const dispatched = records
    .filter((r) => r.kind === "ship.dispatch")
    .map(taskOf);
  const chosen = new Set(dispatched.filter(Boolean).slice(-tasks) as string[]);
  const perKind = new Map<string, number>();
  const keep = records.map((r, i) => {
    const n = perKind.get(r.kind) ?? 0;
    perKind.set(r.kind, n + 1);
    return n < 3 || i >= records.length - 120 || chosen.has(taskOf(r) ?? "");
  });
  return records.filter((_, i) => keep[i]);
}

interface Item {
  id: string;
  level?: string;
  parent?: string | null;
  hold?: unknown;
}

export function pickPlan(plan: { items?: Item[] }, tasks: Set<string>): Item[] {
  const items = plan.items ?? [];
  const byId = new Map(items.map((it) => [it.id, it]));
  const want = new Set<string>();
  const withParents = (id: string) => {
    for (
      let at: string | null | undefined = id;
      at && !want.has(at);
      at = byId.get(at)?.parent
    )
      want.add(at);
  };
  for (const t of tasks) if (byId.has(t)) withParents(t);
  for (const it of items.filter((x) => x.hold).slice(-5)) withParents(it.id);
  const perLevel = new Map<string, number>();
  for (const it of items) {
    const n = perLevel.get(it.level ?? "") ?? 0;
    if (n < 3) withParents(it.id);
    perLevel.set(it.level ?? "", n + 1);
  }
  return items.filter((it) => want.has(it.id));
}

if (import.meta.main) {
  const [root, name, ...rest] = process.argv.slice(2);
  if (!root || !name) {
    console.error(
      "Usage: bun scripts/livestore-fixtures.ts <spacedock root> <fixture name> [--tasks <n>]",
    );
    process.exit(2);
  }
  const n = rest[0] === "--tasks" ? Number(rest[1]) : 6;
  const ledger = join(root, ".fleet", "ledger");
  const records: Rec[] = [];
  for (const line of readFileSync(join(ledger, "events.jsonl"), "utf8").split(
    "\n",
  )) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {}
  }
  const picked = pickRecords(records, n);
  const tasks = new Set(picked.map(taskOf).filter(Boolean) as string[]);
  const plan = JSON.parse(readFileSync(join(ledger, "plan.json"), "utf8"));
  const out = join(import.meta.dir, "..", "test", "fixtures", "livestore");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, `${name}.events.jsonl`),
    `${picked.map((r) => JSON.stringify(scrub(r))).join("\n")}\n`,
  );
  const items = pickPlan(plan, tasks);
  writeFileSync(
    join(out, `${name}.plan.json`),
    `${JSON.stringify({ title: "<text>", project: name, labels: scrub(plan.labels ?? []), items: scrub(items) }, null, 2)}\n`,
  );
  // Laid out as the repository's formatter lays out JSON, so `bun run format:check` passes.
  Bun.spawnSync(
    ["bunx", "biome", "format", "--write", join(out, `${name}.plan.json`)],
    {
      cwd: join(import.meta.dir, ".."),
    },
  );
  console.log(
    `${name}: ${picked.length} of ${records.length} records, ${items.length} of ${(plan.items ?? []).length} plan items`,
  );
}
