// Prints the live-store spec's "Keys and values" section from the source of truth (task P26.SS2.SH1.T1):
// the page fields in src/livestore-pages.ts, the record kinds in src/livestore-keys.ts and the sizes measured by
// scripts/livestore-measure.ts (.scratch/live-store/measurements/key-sizes.json).
//
//   bun scripts/livestore-keys-table.ts           prints the section
//   bun scripts/livestore-keys-table.ts --write   puts it into .scratch/live-store/spec.md (between its markers,
//                                                 or before "## Testing Decisions" the first time)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUCKETS,
  PUT_LIMIT,
  RECORD_KINDS,
  STORE_LIMIT,
  VALUE_LIMIT,
} from "../src/livestore-keys.ts";
import { PAGE_FIELDS } from "../src/livestore-pages.ts";
import { PAGES } from "../src/screen-check-render.ts";

const ROOT = join(import.meta.dir, "..");
export const SPEC = join(ROOT, ".scratch", "live-store", "spec.md");
export const SIZES = join(
  ROOT,
  ".scratch",
  "live-store",
  "measurements",
  "key-sizes.json",
);
const START =
  "<!-- keys-and-values:start (printed by scripts/livestore-keys-table.ts; do not edit by hand) -->";
const END = "<!-- keys-and-values:end -->";

const PAGE_TITLE: Record<string, string> = {
  decisions: "Decisions",
  dashboard: "Dashboard",
  tasks: "Tasks",
  machines: "Machines",
  map: "Map",
  spacedocks: "Spacedocks",
  shipslog: "Ship's Log",
  topology: "Topology",
  bugs: "Bugs",
  assimilations: "Assimilations",
  spend: "Spend",
};

const BUCKET_WHAT: Record<string, { one: string; key: string; set: string }> = {
  fleet: {
    one: "a machine's state: version, reachable, watcher, stats, sectors, feed lag, budgets",
    key: "`<m>._.machine`",
    set: "the watcher's pass (`machinePassChanges`)",
  },
  agents: {
    one: "an agent: its Task, rank, class, model, last report, asleep, quota, live status; marked gone when torn down",
    key: "`<m>.<sd>.<task id or agent name>`",
    set: "`ship.*`, `berth.*`, `quota.*`, `agent.local_model`; the watcher's pass (`agentPassChanges`)",
  },
  decisions: {
    one: "a held plan item (its hold), an approval, the open questions of one sender, or a hold's suggested options",
    key: "`<m>.<sd>.<hold id>`, `…approval-<record id>`, `…asks-<sender>`, `…suggest.<hold id>`",
    set: "the plan (`planChanges`), `approval.*`, `message.say`, the suggestion cache (`suggestionChanges`)",
  },
  tasks: {
    one: "a plan item (every field but its hold), and the plan's own name and labels",
    key: "`<m>.<sd>.<item id>`, `<m>.<sd>.plan`",
    set: "the plan (`planChanges`)",
  },
  spacedocks: {
    one: "a spacedock's listing (name, path, plan write time, berths, ships, unsynced answers), its dock (landing queue, routes, supervisor) and its activity (records per day, 31 days)",
    key: "`<m>.<sd>.listing`, `<m>.<sd>.dock`, `<m>.<sd>.activity`",
    set: "`land.*`, `route.*`, `supervisor.*`, `guard.refused`, `vice.ready`, `ship.merge*`, every record (activity); the watcher's pass (`dockPassChanges`)",
  },
  spend: {
    one: "one day's usage of a spacedock (totals by Task, model, class), a workflow run, or a day's session-log usage of a machine",
    key: "`<m>.<sd>.day.<YYYY-MM-DD>`, `<m>.<sd>.workflow.<run id>`, `<m>._.sessions.<YYYY-MM-DD>`",
    set: "`usage.tokens`, `workflow.*`; session logs (`sessionUsageChanges`)",
  },
  bugs: {
    one: "a bug as recorded (its state is read from its fix Task)",
    key: "`<m>.<sd>.<bug id>`",
    set: "`.fleet/ledger/bugs.json` (`bugChanges`)",
  },
  assimilations: {
    one: "an assimilation as `assimilation list --json` gives it",
    key: "`<m>.<project>.<assimilation id>`",
    set: "the watcher's pass (`assimilationChanges`)",
  },
  log: {
    one: "a Ship's Log line (a capped stream, not a bucket; subject `log.<m>.<sd>.<record id>`)",
    key: "`log.<m>.<sd>.<record id>`",
    set: "`message.*`, `ship.report`, `supervisor.*`, `inbox.*`, `approval.*`, `vice.finding`",
  },
};

interface Sizes {
  measuredAt: string;
  sources: string[];
  buckets: Record<string, { bytes: number; key: string; count: number }>;
  notes?: string[];
}

const kb = (b: number) =>
  b >= 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`;
const cell = (s: string) => s.replace(/\|/g, "\\|");

export function keysSection(
  sizes: Sizes | null = existsSync(SIZES)
    ? JSON.parse(readFileSync(SIZES, "utf8"))
    : null,
): string {
  const out: string[] = [START, "## Keys and values", ""];
  out.push(
    "Decided by Task P26.SS2.SH1.T1. Every field each FleetView page shows, the key it is read from, and the ledger records, plan fields, files or watcher reads that set it. A key is `<machine>.<spacedock>.<id>` (`<m>.<sd>.<id>`); a machine-wide key has `_` for its spacedock. Machine and spacedock names become one token (letters, digits, `-`, `_`); ids keep their dots.",
    "",
    "The mapping is pure functions in `src/livestore-keys.ts` (record, plan or watcher pass in, key changes out), tested over real ledger samples in `test/fixtures/livestore/` by `test/livestore-keys.test.ts`. A record sent twice changes nothing. The page list is `src/livestore-pages.ts`; this section is printed from it by `bun scripts/livestore-keys-table.ts --write`, and the test fails when the two differ.",
    "",
    `Each value is meant to stay under ${VALUE_LIMIT / 1024} KB; the store's limit is ${STORE_LIMIT / 1048576} MB per message. A watcher spend answer over ${VALUE_LIMIT / 1024} KB is put as parts (\`<key>.part.<i>\`) under a small head at the key, and the feed never sends a value over ${PUT_LIMIT} bytes: it leaves it out and logs it (task P10.SS1.SH1.T224).`,
    "",
    "### Buckets and the largest value measured",
    "",
  );
  if (sizes)
    out.push(
      `Measured ${sizes.measuredAt} by \`bun scripts/livestore-measure.ts\` over: ${sizes.sources.join("; ")}.`,
      "",
    );
  out.push(
    "| Bucket | One key is | Key | Set by | Keys measured | Largest value | Its key |",
    "| --- | --- | --- | --- | ---: | ---: | --- |",
  );
  for (const b of BUCKETS) {
    const w = BUCKET_WHAT[b] ?? { one: "", key: "", set: "" };
    const s = sizes?.buckets[b];
    out.push(
      `| \`${b}\` | ${cell(w.one)} | ${cell(w.key)} | ${cell(w.set)} | ${s ? s.count : "not measured"} | ${s ? kb(s.bytes) : "not measured"} | ${s ? `\`${s.key}\`` : ""} |`,
    );
  }
  if (sizes?.notes?.length) out.push("", ...sizes.notes.map((n) => `- ${n}`));
  out.push(
    "",
    "### Record kinds",
    "",
    "Every kind found in the Mac's ledgers. Every record also counts in its spacedock's activity.",
    "",
    "| Record kind | Buckets |",
    "| --- | --- |",
  );
  for (const [k, bs] of Object.entries(RECORD_KINDS).sort(([a], [b]) =>
    a.localeCompare(b),
  ))
    out.push(`| \`${k}\` | ${bs.map((b) => `\`${b}\``).join(", ")} |`);
  out.push(
    "",
    "Plan fields (`plan:<field>`) come from `.fleet/ledger/plan.json`, put by `planChanges` when the plan is written. `watcher:<what>` is read by the watcher each pass, as it is today.",
    "",
  );
  out.push("### Page by page", "");
  for (const page of PAGES) {
    out.push(
      `#### ${PAGE_TITLE[page] ?? page}`,
      "",
      "| Field | Screen check | Bucket | Key | Set by | Read in |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const f of PAGE_FIELDS.filter((x) => x.page === page))
      out.push(
        `| ${cell(f.field)} | ${f.recorded ? cell(f.recorded) : ""} | \`${f.bucket}\` | \`${cell(f.key)}\` | ${f.sources.map((s) => `\`${cell(s)}\``).join(", ")} | ${cell(f.code)} |`,
      );
    out.push("");
  }
  out.push(END);
  return out.join("\n");
}

export function writeSection(spec = SPEC): void {
  const text = readFileSync(spec, "utf8");
  const section = keysSection();
  const a = text.indexOf(START.slice(0, 30));
  const b = text.indexOf(END);
  let next: string;
  if (a >= 0 && b > a)
    next = `${text.slice(0, a)}${section}${text.slice(b + END.length)}`;
  else {
    const at = text.indexOf("## Testing Decisions");
    next =
      at >= 0
        ? `${text.slice(0, at)}${section}\n\n${text.slice(at)}`
        : `${text.trimEnd()}\n\n${section}\n`;
  }
  writeFileSync(spec, next);
}

if (import.meta.main) {
  if (process.argv.includes("--write")) {
    writeSection();
    console.log(`wrote 'Keys and values' into ${SPEC}`);
  } else console.log(keysSection());
}
