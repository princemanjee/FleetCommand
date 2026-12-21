// What the Spend page draws that no ledger record carries: the dollars, the Ships' shields and the gateway split from
// `fleetctl spend panel`, the history from `fleetctl spend --period history`, and the session-log usage from
// `fleetctl usage` (task P26.SS4.SH1.T3, decision D1). The watcher runs the three on this machine, at most once a
// minute, and puts each answer whole under `<machine>._.panel`, `._.history` and `._.usage` (spendReadChanges), so
// the page reads them from memory and no page starts a program on any machine. Standard library only.

export interface SpendRead {
  ok: boolean;
  /** What the program printed, parsed (when it answered). */
  json?: unknown;
  /** What it said when it failed: its own words, which name what to run. */
  err?: string;
}

export interface SpendReads {
  panel: SpendRead;
  history: SpendRead;
  usage: SpendRead;
  /** `waste --json`: the failure log's totals and entries. */
  waste: SpendRead;
}

/** Runs `fleetctl <args>` on this machine. */
export type RunFleetctl = (
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;

const day = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The first local day `usage` reads from: the earlier of this month's first day and the week's (session logs count local days). */
export function spendSince(now: Date): string {
  const week = day(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 12),
  );
  const month = day(new Date(now.getFullYear(), now.getMonth(), 1, 12));
  return month < week ? month : week;
}

async function one(run: RunFleetctl, args: string[]): Promise<SpendRead> {
  try {
    const r = await run(args);
    if (r.code === 0) return { ok: true, json: JSON.parse(r.stdout) };
    return {
      ok: false,
      err: r.stderr.trim() || `fleetctl ${args.join(" ")} exited ${r.code}`,
    };
  } catch (e) {
    return { ok: false, err: e instanceof Error ? e.message : String(e) };
  }
}

/** The four reads, each its answer or its error; the page tells the cases apart from the words. */
export async function readSpendValues(
  run: RunFleetctl,
  now: Date,
): Promise<SpendReads> {
  const panel = await one(run, ["spend", "panel", "--json"]);
  const history = await one(run, ["spend", "--period", "history", "--json"]);
  const usage = await one(run, ["usage", "--since", spendSince(now), "--json"]);
  // The Dashboard's failure-log tile and its dialog read this whole report (445 entries on the PC: about 110 KB, under the
  // store's 1 MB message limit).
  const waste = await one(run, ["waste", "--json"]);
  return { panel, history, usage, waste };
}
