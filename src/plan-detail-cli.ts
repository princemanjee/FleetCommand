// `fleetctl plan detail <id>` and `fleetctl plan mine` (task P10.SS1.SH1.T84): show what the plans page's detail
// view shows for one task or work item, and fill the detail of work done before recording began from the ledger
// and the agents' chat transcripts.

import { homedir } from "node:os";
import { thisSector } from "./fleet-home.ts";
import {
  defaultProjectsDir,
  emptyFound,
  fromTaskTokens,
  fromTokenRecords,
  isAntigravityHome,
  isFolder,
  mineHistory,
  type TranscriptRoot,
} from "./item-detail.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  findItem,
  PlanError,
  type PlanItem,
  type PlanOptions,
  requirePlan,
} from "./plan-store.ts";
import { type TaskTokens, tokensByTask } from "./token-views.ts";

interface Io {
  out: (line: string) => void;
}

/**
 * The items with the token fields of every Task that has `usage.tokens` records taken from them (`plan list --json`,
 * the rows FleetView's plans page shows). An item with no records is returned as it is.
 */
export function withTokenDetail(
  rows: PlanItem[],
  root: string,
  o: PlanOptions,
): PlanItem[] {
  let byTask: Map<string, TaskTokens>;
  try {
    byTask = new Map(
      tokensByTask(readLedger(ledgerPath(root, o)).records).map((t) => [
        t.task,
        t,
      ]),
    );
  } catch {
    return rows;
  }
  return rows.map((i) => {
    const f = fromTaskTokens(byTask.get(i.id));
    if (Object.keys(f.values).length === 0) return i;
    return {
      ...i,
      detail: { ...(i.detail ?? {}), ...f.values },
      detail_sources: { ...(i.detail_sources ?? {}), ...f.sources },
    };
  });
}

/** `fleetctl plan detail <id> [--json]`: the item's recorded and mined detail, each value with its source. */
export function runPlanDetail(
  root: string,
  id: string,
  json: boolean,
  o: PlanOptions,
  io: Io,
): number {
  const stored = findItem(requirePlan(root, o), id);
  // Token fields read the `usage.tokens` records first (ADR 0009); the recorded ones stay for a Task with none.
  let tokens = emptyFound();
  try {
    tokens = fromTokenRecords(id, readLedger(ledgerPath(root, o)).records);
  } catch {
    // no readable ledger: the plan's own detail stands
  }
  const item = {
    ...stored,
    detail: { ...(stored.detail ?? {}), ...tokens.values },
    detail_sources: { ...(stored.detail_sources ?? {}), ...tokens.sources },
  };
  if (json) {
    io.out(
      JSON.stringify({
        id: item.id,
        level: item.level,
        title: item.title,
        status: item.status,
        machine: item.machine ?? null,
        started: item.started ?? null,
        completed: item.completed ?? null,
        detail: item.detail ?? {},
        detail_sources: item.detail_sources ?? {},
      }),
    );
    return 0;
  }
  io.out(`${item.id} ${item.title}`);
  const d = item.detail ?? {};
  const keys = Object.keys(d).sort();
  if (!keys.length) io.out("  no detail recorded yet");
  for (const k of keys) {
    const v = d[k];
    const text = Array.isArray(v) ? v.join("; ") : String(v);
    io.out(
      `  ${k}: ${text}  (${item.detail_sources?.[k] ?? "source not recorded"})`,
    );
  }
  return 0;
}

/** This machine's transcript folders: Claude Code's `projects`, and each Antigravity home that holds conversations. */
export function defaultTranscriptRoots(here: string): TranscriptRoot[] {
  const out: TranscriptRoot[] = [{ dir: defaultProjectsDir(), machine: here }];
  for (const name of ["antigravity-cli", "antigravity"]) {
    const dir = joinPath(
      { platform: process.platform as Platform },
      homedir(),
      ".gemini",
      name,
    );
    if (isAntigravityHome(dir)) out.push({ dir, machine: here });
  }
  return out.filter((r) => isFolder(r.dir));
}

/** `dir@machine,dir@machine` (a dir with no machine is this machine's). */
export function parseTranscriptRoots(
  text: string | undefined,
  here: string,
): TranscriptRoot[] {
  if (text === undefined || text.trim() === "")
    return defaultTranscriptRoots(here);
  return text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => {
      const at = s.lastIndexOf("@");
      // a Windows drive (C:\...) has no @; an @ inside the folder name is unlikely and needs a machine after it
      return at > 0
        ? { dir: s.slice(0, at), machine: s.slice(at + 1) }
        : { dir: s, machine: here };
    });
}

/**
 * `fleetctl plan mine [--task <id>] [--ledger <file[@machine],...>] [--transcripts <dir[@machine],...>] [--dry-run] [--json]`:
 * fill the missing detail of every dispatched task from this spacedock's ledger (and any other machine's ledger
 * given) and the transcripts. A value already there, recorded or mined, is kept.
 */
export async function runPlanMine(
  root: string,
  flags: {
    task?: string;
    ledger?: string;
    transcripts?: string;
    dryRun: boolean;
    json: boolean;
  },
  o: PlanOptions,
  io: Io,
): Promise<number> {
  const here = thisSector();
  const roots = parseTranscriptRoots(flags.transcripts, here);
  for (const r of roots)
    if (!isFolder(r.dir))
      throw new PlanError(`no transcript folder at ${r.dir}`);
  // A dispatch from before the machine was recorded ran on the machine whose ledger holds it.
  const tag = (recs: LedgerRecord[], machine: string): LedgerRecord[] =>
    recs.map((r) =>
      r.kind === "ship.dispatch" && r.data?.machine === undefined
        ? { ...r, data: { ...r.data, machine } }
        : r,
    );
  const records: LedgerRecord[] = tag(
    readLedger(ledgerPath(root, o)).records,
    here,
  );
  for (const entry of (flags.ledger ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")) {
    const at = entry.lastIndexOf("@");
    const [f, machine] =
      at > 0 ? [entry.slice(0, at), entry.slice(at + 1)] : [entry, here];
    const got = readLedger(f);
    if (!got.records.length) throw new PlanError(`no ledger records in ${f}`);
    records.push(...tag(got.records, machine));
  }
  const r = await mineHistory(root, records, roots, o, {
    only: flags.task,
    dryRun: flags.dryRun,
  });
  if (flags.json) {
    io.out(JSON.stringify({ dryRun: flags.dryRun, ...r }));
    return 0;
  }
  const n = Object.keys(r.filled).length;
  io.out(
    `${flags.dryRun ? "would fill" : "filled"} the detail of ${n} task${n === 1 ? "" : "s"}`,
  );
  for (const [id, keys] of Object.entries(r.filled))
    io.out(`  ${id}: ${keys.join(", ")}`);
  if (r.noTranscript.length)
    io.out(
      `no transcript found for ${r.noTranscript.length} task${r.noTranscript.length === 1 ? "" : "s"} (ledger values only): ${r.noTranscript.join(", ")}`,
    );
  return 0;
}
