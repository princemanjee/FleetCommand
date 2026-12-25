// `bun scripts/savings-estimates.ts [--print] [--out <file>] [--repo <path>]` (task P24.SS2.SH1.T7, owner's D15).
//
// Computes the site's savings and productivity estimates from data FleetCommand already records and
// writes them as _data/savings.yml. Nothing here is typed in: a figure's value comes from the recorded
// data handed to `buildSavings`, and a figure with no data behind it is left out, never filled in.
//
//   - tokens, hours and percentages only: no money field and no dollar figure (D15);
//   - every figure and every calculator ratio carries the label "Estimate" and a basis (source, period,
//     sample size, method), spelled out in one line;
//   - a comparison figure (tokens not spent by skipped supervisor passes) is written only when both sides
//     are recorded;
//   - the file holds no clock time, so the same data gives the same bytes.
//
// Sources read: `fleetctl usage` (the session logs), the ledger (dispatch, report, merge and change-check
// skip records, and the token records). The plan's timings are not used: Tasks per week is not a token,
// hour or percentage figure. The cloudroom cost sheet is
// not a source: the owner named it, it was not found on 19 Dec 2026, and the First Mate is asked where it is
// before it is used. The failure log (`fleetctl waste`) is not read here: its entries carry dollar amounts,
// which this file never writes.
//
// `bun run pages:publish` runs this before the build, into the build copy's _data/, never into a commit.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { SWEEP_SKIPPED_KIND } from "../src/change-check.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "../src/ledger.ts";
import { buildUsage } from "../src/usage.ts";
import { mainCheckout } from "./fleet-numbers.ts";

export const LABEL = "Estimate";

/** What a figure is measured from: the four parts of a basis line. */
export interface Basis {
  source: string;
  /** First and last day of the data used, YYYY-MM-DD. */
  period: { from: string; to: string };
  sample: { n: number; unit: string };
  method: string;
}

export interface Entry {
  id: string;
  label: typeof LABEL;
  title: string;
  value: number;
  unit: "tokens" | "hours" | "percent";
  /** Ratios only: what one unit of the value is per, for the calculator ("Task", "supervisor pass"). */
  per?: string;
  basis: Basis;
  basis_line: string;
}

export interface Savings {
  figures: Entry[];
  ratios: Entry[];
}

/** The recorded data, as plain rows. `gather` fills it from the machine; a test fills it by hand. */
export interface SavingsInput {
  /** `fleetctl usage`: tokens per day. */
  usageDays: { day: string; tokens: number }[];
  /** The ledger's records. */
  ledger: LedgerRecord[];
}

const day = (ts: string) => ts.slice(0, 10);
const HOUR = 3_600_000;

export function median(xs: number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

const round = (n: number, places = 1) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

function periodOf(days: string[]): { from: string; to: string } {
  const s = [...days].sort();
  return { from: s[0] as string, to: s[s.length - 1] as string };
}

/** The one-line basis shown beside a figure. */
export function basisLine(b: Basis): string {
  return `${LABEL}. Basis: ${b.method} Source: ${b.source}; ${b.period.from} to ${b.period.to}; ${b.sample.n} ${b.sample.unit}.`;
}

function entry(e: Omit<Entry, "label" | "basis_line">): Entry {
  return { ...e, label: LABEL, basis_line: basisLine(e.basis) };
}

const tokensOf = (d: Record<string, unknown>) =>
  ["input", "cached", "cacheWrite", "output"].reduce(
    (a, k) => a + (Number(d[k]) || 0),
    0,
  );

interface TaskRun {
  dispatchTs: number;
  doneTs: number;
  waitMs: number;
}

/** Tasks dispatched once and then reported done: the span, and the part of it spent waiting on a person. */
function cleanRuns(ledger: LedgerRecord[]): Map<string, TaskRun> {
  const dispatches = new Map<string, number[]>();
  const reports = new Map<string, { ts: number; state: string }[]>();
  for (const r of ledger) {
    // A report names its Task in the actor (`cmd-<task id>`); a dispatch in its data.
    const task =
      r.kind === "ship.report"
        ? r.actor?.replace(/^cmd-/i, "")
        : (r.data as { task?: unknown } | undefined)?.task;
    if (typeof task !== "string" || task === "") continue;
    const ts = Date.parse(r.ts);
    if (r.kind === "ship.dispatch")
      dispatches.set(task, [...(dispatches.get(task) ?? []), ts]);
    else if (r.kind === "ship.report") {
      const state = String((r.data as { state?: unknown }).state);
      reports.set(task, [...(reports.get(task) ?? []), { ts, state }]);
    }
  }
  const out = new Map<string, TaskRun>();
  for (const [task, ds] of dispatches) {
    if (ds.length !== 1) continue;
    const start = ds[0] as number;
    const rs = (reports.get(task) ?? [])
      .filter((x) => x.ts >= start)
      .sort((a, b) => a.ts - b.ts);
    const done = rs.find((x) => x.state === "done");
    if (done === undefined) continue;
    let wait = 0;
    let from: number | undefined;
    for (const x of rs) {
      if (x.ts > done.ts) break;
      if (from !== undefined) {
        wait += x.ts - from;
        from = undefined;
      }
      if (["needs-decision", "blocked", "paused"].includes(x.state))
        from = x.ts;
    }
    out.set(task, { dispatchTs: start, doneTs: done.ts, waitMs: wait });
  }
  return out;
}

/** Everything the page can say, from the recorded data; an entry whose data is not recorded is left out. */
export function buildSavings(input: SavingsInput): Savings {
  const figures: Entry[] = [];
  const ratios: Entry[] = [];
  const both = (e: Entry) => {
    figures.push(e);
    ratios.push(e);
  };

  // Tokens recorded by `fleetctl usage`.
  const usage = input.usageDays.filter((d) => d.tokens > 0);
  if (usage.length > 0)
    figures.push(
      entry({
        id: "tokens-recorded",
        title: "Tokens the fleet's agents used",
        value: usage.reduce((a, d) => a + d.tokens, 0),
        unit: "tokens",
        basis: {
          source: "fleetctl usage (the agents' session logs)",
          period: periodOf(usage.map((d) => d.day)),
          sample: { n: usage.length, unit: "days with usage" },
          method: "the sum of every token the logs record.",
        },
      }),
    );

  // Tokens per Task, from the per-Task token records.
  const perTask = new Map<string, { tokens: number; days: string[] }>();
  const supervisorSessions = new Map<string, number>();
  const supervisorDays: string[] = [];
  for (const r of input.ledger) {
    if (r.kind !== "usage.tokens") continue;
    const d = (r.data ?? {}) as Record<string, unknown>;
    const task =
      typeof d.task === "string" && d.task !== "" ? d.task : undefined;
    if (task === undefined) {
      const s = String(d.session ?? "");
      supervisorSessions.set(s, (supervisorSessions.get(s) ?? 0) + tokensOf(d));
      supervisorDays.push(day(r.ts));
      continue;
    }
    const cur = perTask.get(task) ?? { tokens: 0, days: [] };
    cur.tokens += tokensOf(d);
    cur.days.push(day(r.ts));
    perTask.set(task, cur);
  }
  if (perTask.size > 0)
    ratios.push(
      entry({
        id: "tokens-per-task",
        title: "Median tokens one Task takes",
        value: Math.round(
          median([...perTask.values()].map((t) => t.tokens)) as number,
        ),
        unit: "tokens",
        per: "Task",
        basis: {
          source: "the ledger's per-Task token records",
          period: periodOf([...perTask.values()].flatMap((t) => t.days)),
          sample: { n: perTask.size, unit: "Tasks" },
          method: "the median over Tasks of the tokens recorded for each Task.",
        },
      }),
    );

  // Hours agents worked without a person, per Task, and the share of time spent waiting on one.
  const runs = cleanRuns(input.ledger);
  if (runs.size > 0) {
    const period = periodOf(
      [...runs.values()].flatMap((r) => [
        new Date(r.dispatchTs).toISOString().slice(0, 10),
        new Date(r.doneTs).toISOString().slice(0, 10),
      ]),
    );
    const sample = {
      n: runs.size,
      unit: "Tasks dispatched once and reported done",
    };
    const source = "the ledger's dispatch and report records";
    const unattended = [...runs.values()].map(
      (r) => (r.doneTs - r.dispatchTs - r.waitMs) / HOUR,
    );
    const total = unattended.reduce((a, b) => a + b, 0);
    const span = [...runs.values()].reduce(
      (a, r) => a + (r.doneTs - r.dispatchTs) / HOUR,
      0,
    );
    const wait = [...runs.values()].reduce((a, r) => a + r.waitMs / HOUR, 0);
    figures.push(
      entry({
        id: "unattended-agent-hours",
        title: "Hours agents worked with no person holding them up",
        value: round(total),
        unit: "hours",
        basis: {
          source,
          period,
          sample,
          method:
            "the hours from each Task's dispatch to its done report, less the time it spent reported as needing a decision, blocked or paused.",
        },
      }),
    );
    ratios.push(
      entry({
        id: "unattended-hours-per-task",
        title: "Unattended agent hours per Task",
        value: round(total / runs.size),
        unit: "hours",
        per: "Task",
        basis: {
          source,
          period,
          sample,
          method:
            "the mean over Tasks of the hours from dispatch to the done report, less the time reported as needing a decision, blocked or paused.",
        },
      }),
    );
    if (span > 0)
      both(
        entry({
          id: "share-time-waiting-on-a-person",
          title: "Share of agent time spent waiting on a person",
          value: round((wait / span) * 100),
          unit: "percent",
          basis: {
            source,
            period,
            sample,
            method:
              "the hours reported as needing a decision, blocked or paused, over the hours from dispatch to the done report.",
          },
        }),
      );
  }

  // Tasks merged without a redo.
  const dispatchCount = new Map<string, number>();
  const mergedTasks = new Map<string, string>();
  for (const r of input.ledger) {
    const task = (r.data as { task?: unknown } | undefined)?.task;
    if (typeof task !== "string") continue;
    if (r.kind === "ship.dispatch")
      dispatchCount.set(task, (dispatchCount.get(task) ?? 0) + 1);
    else if (r.kind === "ship.merge") mergedTasks.set(task, day(r.ts));
  }
  const merged = [...mergedTasks.keys()].filter((t) => dispatchCount.has(t));
  if (merged.length > 0) {
    const clean = merged.filter((t) => dispatchCount.get(t) === 1).length;
    both(
      entry({
        id: "share-merged-without-redo",
        title: "Share of Tasks merged without a redo",
        value: round((clean / merged.length) * 100),
        unit: "percent",
        per: "Task",
        basis: {
          source: "the ledger's dispatch and merge records",
          period: periodOf(merged.map((t) => mergedTasks.get(t) as string)),
          sample: { n: merged.length, unit: "merged Tasks" },
          method:
            "the merged Tasks that were dispatched once, over all merged Tasks (a second dispatch is a redo).",
        },
      }),
    );
  }

  // Supervisor passes the change check skipped: the comparison needs both sides.
  const skips = new Set<number>();
  const skipDays: string[] = [];
  for (const r of input.ledger) {
    if (r.kind !== SWEEP_SKIPPED_KIND) continue;
    skips.add(Number((r.data as { count?: unknown } | undefined)?.count));
    skipDays.push(day(r.ts));
  }
  const delivered = median([...supervisorSessions.values()]);
  if (skips.size > 0 && delivered !== undefined && delivered > 0) {
    const period = periodOf([...skipDays, ...supervisorDays]);
    ratios.push(
      entry({
        id: "tokens-not-spent-per-skipped-pass",
        title: "Tokens not spent each time a supervisor pass is skipped",
        value: Math.round(delivered),
        unit: "tokens",
        per: "supervisor pass skipped",
        basis: {
          source:
            "the ledger's change-check skip records and the supervisor's token records",
          period,
          sample: { n: supervisorSessions.size, unit: "supervisor sessions" },
          method:
            "the median tokens of a supervisor session that ran (a delivered pass), taken as the tokens a skipped pass would have used.",
        },
      }),
    );
    figures.push(
      entry({
        id: "tokens-not-spent-by-skips",
        title: "Tokens the change check kept from being spent",
        value: Math.round(delivered) * skips.size,
        unit: "tokens",
        basis: {
          source:
            "the ledger's change-check skip records and the supervisor's token records",
          period,
          sample: { n: skips.size, unit: "supervisor passes skipped" },
          method:
            "passes skipped times the median tokens of a supervisor session that ran.",
        },
      }),
    );
  }

  return { figures, ratios };
}

/** Problems that would stop the file being published: a missing label or basis, or any money. */
export function validateSavings(s: Savings): string[] {
  const problems: string[] = [];
  for (const [list, es] of [
    ["figures", s.figures],
    ["ratios", s.ratios],
  ] as const)
    for (const e of es) {
      const at = `${list}/${e.id}`;
      if (e.label !== LABEL) problems.push(`${at}: no "${LABEL}" label`);
      const b = e.basis;
      if (!b?.source) problems.push(`${at}: no basis source`);
      if (!b?.period?.from || !b?.period?.to)
        problems.push(`${at}: no basis period`);
      if (!(b?.sample?.n > 0)) problems.push(`${at}: no basis sample size`);
      if (!b?.method) problems.push(`${at}: no basis method`);
      if (!e.basis_line.includes("Basis:"))
        problems.push(`${at}: no basis line`);
      if (!["tokens", "hours", "percent"].includes(e.unit))
        problems.push(`${at}: unit ${e.unit} is not tokens, hours or percent`);
      if (!Number.isFinite(e.value))
        problems.push(`${at}: value is not a number`);
    }
  return problems;
}

const q = (s: string) => JSON.stringify(s);

/** The file's text. Same data, same bytes. */
export function toYaml(s: Savings): string {
  const lines = [
    "# Written by scripts/savings-estimates.ts at publish from recorded data. Never edited by hand, never committed.",
    "# Tokens, hours and percentages only (owner, D15).",
  ];
  const block = (name: string, es: Entry[]) => {
    if (es.length === 0) {
      lines.push(`${name}: []`);
      return;
    }
    lines.push(`${name}:`);
    for (const e of es) {
      lines.push(`  - id: ${q(e.id)}`);
      lines.push(`    label: ${q(e.label)}`);
      lines.push(`    title: ${q(e.title)}`);
      lines.push(`    value: ${e.value}`);
      lines.push(`    unit: ${q(e.unit)}`);
      if (e.per !== undefined) lines.push(`    per: ${q(e.per)}`);
      lines.push("    basis:");
      lines.push(`      source: ${q(e.basis.source)}`);
      lines.push(`      period_from: ${q(e.basis.period.from)}`);
      lines.push(`      period_to: ${q(e.basis.period.to)}`);
      lines.push(`      sample_n: ${e.basis.sample.n}`);
      lines.push(`      sample_unit: ${q(e.basis.sample.unit)}`);
      lines.push(`      method: ${q(e.basis.method)}`);
      lines.push(`    basis_line: ${q(e.basis_line)}`);
    }
  };
  block("figures", s.figures);
  block("ratios", s.ratios);
  return `${lines.join("\n")}\n`;
}

/**
 * Read the recorded data of the repository at `root` on this machine. The ledger is the main checkout's: a berth
 * has none of its own, so a dry run there must read the same records as the publish.
 */
export function gather(root: string, home: string = homedir()): SavingsInput {
  let usageDays: SavingsInput["usageDays"] = [];
  try {
    usageDays = buildUsage({ home }).days.map((d) => ({
      day: d.day,
      tokens: d.tokens,
    }));
  } catch {
    // no session logs on this machine: no usage figure
  }
  let ledger: LedgerRecord[] = [];
  try {
    ledger = readLedger(ledgerPath(mainCheckout(root))).records;
  } catch {
    // no ledger here: nothing from it
  }
  return { usageDays, ledger };
}

/** Compute, check and write the file. Throws when the result would break the rules. */
export function writeSavings(root: string, out: string): Savings {
  const s = buildSavings(gather(root));
  const problems = validateSavings(s);
  if (problems.length) throw new Error(problems.join("; "));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, toYaml(s));
  return s;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const arg = (n: string) => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = resolve(arg("--repo") ?? resolve(import.meta.dir, ".."));
  const s = buildSavings(gather(root));
  const problems = validateSavings(s);
  if (problems.length) {
    for (const p of problems) console.error(`PROBLEM: ${p}`);
    process.exit(1);
  }
  const out = arg("--out");
  if (out !== undefined) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), toYaml(s));
  }
  if (argv.includes("--print") || out === undefined) {
    for (const [name, es] of [
      ["Figures", s.figures],
      ["Calculator ratios", s.ratios],
    ] as const) {
      console.log(`${name}:`);
      if (es.length === 0) console.log("  (none recorded)");
      for (const e of es)
        console.log(
          `  ${e.title}: ${e.value} ${e.unit}${e.per ? ` per ${e.per}` : ""}\n    ${e.basis_line}`,
        );
    }
  }
}
