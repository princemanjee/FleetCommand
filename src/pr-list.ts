// `fleetctl pr list`: the open pull requests of one spacedock with each one's verification
// result from the ledger (plan task 97). Nothing is read from GitHub: a pull request is a task
// or Ship with a stored `pr`, and its verification is the latest `pr.verify` record for each
// machine at the head commit. The FleetView pull request screens read `--json`.
// Standard library only; every path goes through ./paths.ts.

import { CharterError } from "./charter.ts";
import { findRepoRoot, PlanError } from "./plan-store.ts";
import {
  branchOf,
  headCommit,
  itemsWithPullRequests,
  type PrOptions,
  PrVerifyError,
  readFacts,
  SECTORS,
  type Verdict,
} from "./pr-verify.ts";

/** A machine's result for the head commit: a recorded verdict, or `none` when nothing is recorded. */
export type ListedVerdict = Verdict | "none";

export interface ListedPr {
  item: string;
  level: string;
  title: string;
  status: string;
  url: string;
  branch: string;
  /** The branch tip, or null when the branch does not exist. */
  head: string | null;
  approved: boolean;
  verification: { windows: ListedVerdict; macos: ListedVerdict };
}

/** The open pull requests of the spacedock at `root`, in plan order. */
export function listPullRequests(root: string, o: PrOptions = {}): ListedPr[] {
  return itemsWithPullRequests(root, o).map((item) => {
    let head: string | null = null;
    try {
      head = headCommit(root, item);
    } catch {
      head = null;
    }
    const facts =
      head === null
        ? { verdicts: {}, approved: false }
        : readFacts(root, item.pr as string, head, o);
    const verification = { windows: "none", macos: "none" } as {
      windows: ListedVerdict;
      macos: ListedVerdict;
    };
    for (const s of SECTORS)
      verification[s] = (facts.verdicts[s] ?? "none") as ListedVerdict;
    return {
      item: item.id,
      level: item.level,
      title: item.title,
      status: item.status,
      url: item.pr as string,
      branch: branchOf(item),
      head,
      approved: facts.approved,
      verification,
    };
  });
}

export const PR_LIST_USAGE = "Usage: fleetctl pr list [--json] [--root <path>]";

/** `pr list`; returns the exit code. */
export function runPrListCommand(
  args: string[],
  o: PrOptions & { out: (line: string) => void; err: (line: string) => void },
): number {
  try {
    let json = false;
    let root: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--json") json = true;
      else if (a === "--root" || a.startsWith("--root=")) {
        const v = a === "--root" ? args[++i] : a.slice("--root=".length);
        if (v === undefined) throw new PrVerifyError("--root needs a value");
        root = v;
      } else throw new PrVerifyError(`unexpected argument ${a}`);
    }
    const rows = listPullRequests(findRepoRoot(root ?? ".", o), o);
    if (json) o.out(JSON.stringify(rows, null, 2));
    else if (rows.length === 0) o.out("no open pull requests");
    else
      for (const r of rows)
        o.out(
          `${r.item}  windows:${r.verification.windows}  macos:${r.verification.macos}${r.approved ? "  approved" : ""}  ${r.url}  ${r.title}`,
        );
    return 0;
  } catch (e) {
    if (
      e instanceof PrVerifyError ||
      e instanceof CharterError ||
      e instanceof PlanError
    ) {
      o.err(`fleetctl pr list: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
