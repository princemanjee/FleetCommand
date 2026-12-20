// Measures the largest live-store value per bucket on this machine's real data (task P26.SS2.SH1.T1).
//
//   bun scripts/livestore-measure.ts --fleet <screen fleet --json output> [--machine <name>]
//       [--bugs <machine>=<bug list --json output>]... [--write]
//
// - Records and plans: every spacedock of this machine that the fleet answer lists ("local" group, existing
//   folders) has its whole `.fleet/ledger/events.jsonl` replayed through the mapping, and its `plan.json` and
//   `bugs.json` put, exactly as the rebuild will put them.
// - What the watcher reads: from the `fleetctl screen fleet --json` answer given, each fleet's spacedock entries
//   (with that spacedock's bearings) as listings, and each fleet's state (sectors, supervisor, stats, plan
//   home, terminals) as one machine value: more than a machine's own value will hold, so an upper bound.
// --write saves .scratch/live-store/measurements/key-sizes.json (names only, never a path), which the spec's
// table reads. Nothing is sent anywhere and nothing but that file is written.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LedgerRecord } from "../src/ledger.ts";
import {
  applyChange,
  bugChanges,
  dockPassChanges,
  largestPerBucket,
  type LogLine,
  machinePassChanges,
  nameToken,
  planChanges,
  replayLedger,
  VALUE_LIMIT,
} from "../src/livestore-keys.ts";
import { SIZES } from "./livestore-keys-table.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

function readRecords(path: string): LedgerRecord[] {
  const out: LedgerRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

if (import.meta.main) {
  const fleetFile = arg("--fleet");
  if (!fleetFile) {
    console.error(
      "Usage: bun scripts/livestore-measure.ts --fleet <screen fleet --json output> [--machine <name>] [--write]",
    );
    process.exit(2);
  }
  const machine = arg("--machine") ?? "mac";
  const fleet = JSON.parse(readFileSync(fleetFile, "utf8"));
  const values = new Map<string, unknown>();
  const log: LogLine[] = [];
  const sources: string[] = [];
  let records = 0;
  let ledgerBytes = 0;

  const local = (fleet.groups ?? []).find(
    (g: { fleet: string }) => g.fleet === "local",
  );
  for (const sd of local?.spacedocks ?? []) {
    if (!sd?.exists || !sd.path) continue;
    const w = { machine, spacedock: sd.name };
    const ledger = join(sd.path, ".fleet", "ledger");
    const events = join(ledger, "events.jsonl");
    if (existsSync(events)) {
      const recs = readRecords(events);
      records += recs.length;
      ledgerBytes += readFileSync(events).length;
      const r = replayLedger(w, recs, values);
      for (const [k, v] of r.values) values.set(k, v);
      log.push(...r.log);
    }
    for (const c of planChanges(w, null, readJson(join(ledger, "plan.json"))))
      applyChange(values, log, c);
    for (const c of bugChanges(
      w,
      [],
      readJson(join(ledger, "bugs.json")) ?? [],
    ))
      applyChange(values, log, c);
  }
  const docks = (local?.spacedocks ?? []).filter(
    (s: { exists?: boolean }) => s?.exists,
  ).length;
  sources.push(
    `this Mac's ${docks} spacedocks: ${records} ledger records (${(ledgerBytes / 1048576).toFixed(2)} MB) and their plans and bugs`,
  );

  let listings = 0;
  for (const g of fleet.groups ?? []) {
    const m = g.fleet === "local" ? machine : String(g.fleet);
    const b = g.bearings ?? {};
    const forDock = (list: unknown, name: string) =>
      Array.isArray(list)
        ? list.filter((x) => (x as { spacedock?: string })?.spacedock === name)
        : [];
    for (const sd of g.spacedocks ?? []) {
      const pass = {
        ...sd,
        decisions: forDock(b.decisions, sd.name),
        work: forDock(b.work, sd.name),
        heldShips: forDock(b.heldShips, sd.name),
        unsynced: forDock(b.unsynced, sd.name),
      };
      for (const c of dockPassChanges({ machine: m, spacedock: sd.name }, pass))
        applyChange(values, log, c);
      listings++;
    }
    const state = {
      reachable: Boolean(g.ok),
      sectors: fleet.sectors,
      supervisor: fleet.supervisor,
      stats: fleet.stats,
      planHome: fleet.planHome,
      terminals: fleet.terminals,
      asleep: g.asleep,
    };
    for (const c of machinePassChanges(nameToken(m), state))
      applyChange(values, log, c);
  }
  sources.push(
    `\`fleetctl screen fleet --json\` on the Mac: ${(fleet.groups ?? []).length} fleets, ${listings} spacedock listings (with their bearings), each fleet's state with the whole fleet-wide sectors, supervisor and terminals (an upper bound)`,
  );

  // `fleetctl --fleet <machine> bug list --json` answers ({ machine, bugs }), given as --bugs <machine>=<file>.
  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] !== "--bugs") continue;
    const [m, file] = String(process.argv[i + 1]).split("=");
    if (!m || !file) continue;
    const list =
      (readJson(file) as { bugs?: Array<{ project?: string }> } | null)?.bugs ??
      [];
    for (const project of new Set(list.map((b) => String(b.project ?? "")))) {
      const mine = list.filter((b) => String(b.project ?? "") === project);
      for (const c of bugChanges({ machine: m, spacedock: project }, [], mine))
        applyChange(values, log, c);
    }
    sources.push(
      `\`fleetctl --fleet ${m} bug list --json\`: ${list.length} bugs`,
    );
  }

  const buckets = largestPerBucket(values, log);
  const over = Object.entries(buckets).filter(
    ([, b]) => b.bytes >= VALUE_LIMIT,
  );
  const result = {
    measuredAt: new Date().toISOString().slice(0, 10),
    sources,
    buckets,
    notes: [
      over.length
        ? `Over the limit: ${over.map(([k, b]) => `${k} ${b.bytes} B`).join(", ")}.`
        : "No value reached the 64 KB limit.",
      "No assimilation exists on the Mac or the PC yet (`assimilation list --json` answered `[]` on both): one `assimilations` value is one `Assimilation` record of `src/assimilations.ts` (names, states and a report path; the report itself stays in its file), a few hundred bytes.",
      "`agents` values here come from records only; the watcher's live status adds under 200 bytes to each.",
      "The PC's FleetCommand ledger (2.93 MB, the largest) was not replayed here: run this script there to measure it. Spend and activity values are per day and do not grow with the ledger; `agents` grows by one key per Task, not in size.",
    ],
  };
  console.log(JSON.stringify(result, null, 1));
  if (process.argv.includes("--write")) {
    mkdirSync(dirname(SIZES), { recursive: true });
    writeFileSync(SIZES, `${JSON.stringify(result, null, 1)}\n`);
    console.error(`wrote ${SIZES}`);
  }
}
