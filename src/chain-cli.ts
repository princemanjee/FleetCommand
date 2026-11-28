// `fleetctl chain [<item>] [--repo DIR] [--json]` (plan task P1.SS2.SH1.T7): the chain of command,
// read from the plan alone. It needs no core and changes nothing.
import {
  CHAIN_RANKS,
  CHAIN_USAGE,
  chainOf,
  RANKS,
  renderChain,
  renderRanks,
  scopedContext,
} from "./chain.ts";
import { findRepoRoot, PlanError, requirePlan } from "./plan-store.ts";

export interface ChainCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  cwd?: string;
}

export function runChainCommand(
  args: string[],
  o: ChainCommandOptions,
): number {
  let json = false;
  let repo: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (a === "--repo") {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) {
        o.err(CHAIN_USAGE);
        return 1;
      }
      repo = v;
    } else if (a === "--help" || a === "-h") {
      o.out(CHAIN_USAGE);
      return 0;
    } else if (a.startsWith("--")) {
      o.err(`fleetctl chain: unknown option ${a}\n${CHAIN_USAGE}`);
      return 1;
    } else positional.push(a);
  }
  if (positional.length > 1) {
    o.err(CHAIN_USAGE);
    return 1;
  }
  const id = positional[0];
  if (id === undefined) {
    if (json)
      o.out(JSON.stringify({ ranks: CHAIN_RANKS.map((r) => RANKS[r]) }));
    else o.out(renderRanks().trimEnd());
    return 0;
  }
  try {
    const root = findRepoRoot(repo ?? o.cwd ?? process.cwd(), {
      home: o.home,
    });
    const plan = requirePlan(root, { home: o.home });
    if (json)
      o.out(
        JSON.stringify({
          item: id,
          chain: chainOf(plan, id),
          context: scopedContext(plan, id),
        }),
      );
    else o.out(renderChain(plan, id).trimEnd());
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const kind = e instanceof PlanError ? "plan" : "error";
    if (json) o.err(JSON.stringify({ error: { kind, message } }));
    else o.err(`fleetctl chain: ${message}`);
    return 1;
  }
}
