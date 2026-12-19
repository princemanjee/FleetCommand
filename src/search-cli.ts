// `fleetctl search <words> [--deep] [--source <s>]... [--limit N] [--json] [--root <path>]` and the
// hidden `fleetctl search mcp --root <path>` (the read-only tool deep search's model uses).
// Task P19.SS2.SH1.T1, ticket 28.
import { type DeepResult, deepSearch, serveMcp } from "./deep-search.ts";
import type { Platform } from "./paths.ts";
import { findSpacedockRoot, PlanError } from "./plan-store.ts";
import {
  renderHit,
  SEARCH_SOURCES,
  type SearchOptions,
  type SearchSource,
  search,
} from "./search.ts";

export const SEARCH_USAGE = [
  "Usage: fleetctl search <words> [--source <plan|report|decision|ledger|mempalace|hindsight|mailbox|chat>]... [--limit N] [--json] [--root <path>]",
  '       fleetctl search --deep "<question>" [--json] [--root <path>]',
  "Searches the plan, reports, held decisions, the ledger, MemPalace, Hindsight, the team chat and past chats (this project's First Mate and Commander transcripts on this machine), ranked together.",
  "--deep asks Claude Haiku (the owner's login) whose only tool is read-only fleetctl; it answers with the record ids it used.",
];

export interface SearchCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  platform?: Platform;
  env?: Record<string, string | undefined>;
  /** Tests: stand-ins for the remote sources and the model run. */
  search?: Partial<SearchOptions>;
  deep?: (question: string, root: string) => Promise<DeepResult>;
}

class UsageError extends Error {}

export async function runSearchCommand(
  args: string[],
  o: SearchCommandOptions,
): Promise<number> {
  const platform = o.platform ?? (process.platform as Platform);
  try {
    if (args[0] === "--help" || args[0] === "-h") {
      for (const l of SEARCH_USAGE) o.out(l);
      return 0;
    }
    const isMcp = args[0] === "mcp";
    const rest = isMcp ? args.slice(1) : args;
    let json = false;
    let deep = false;
    let limit: number | undefined;
    let rootFlag: string | undefined;
    const sources: SearchSource[] = [];
    const pos: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--json") json = true;
      else if (a === "--deep") deep = true;
      else if (a === "--limit" || a === "--root" || a === "--source") {
        const v = rest[++i];
        if (v === undefined || v.startsWith("--"))
          throw new UsageError(`${a} needs a value`);
        if (a === "--root") rootFlag = v;
        else if (a === "--limit") {
          limit = Number(v);
          if (!(Number.isInteger(limit) && limit > 0))
            throw new UsageError("--limit needs a positive whole number");
        } else {
          for (const s of v.split(",")) {
            if (!(SEARCH_SOURCES as readonly string[]).includes(s))
              throw new UsageError(
                `unknown source ${s}: one of ${SEARCH_SOURCES.join(", ")}`,
              );
            sources.push(s as SearchSource);
          }
        }
      } else if (a.startsWith("--"))
        throw new UsageError(`unknown option ${a}`);
      else pos.push(a);
    }
    let root: string | undefined;
    try {
      root = findSpacedockRoot(rootFlag ?? ".", { platform, home: o.home });
    } catch (e) {
      if (!(e instanceof PlanError)) throw e;
      if (rootFlag !== undefined || isMcp || deep)
        throw new UsageError(e.message);
    }
    if (isMcp) return await serveMcp(root as string);
    const query = pos.join(" ").trim();
    if (query === "")
      throw new UsageError(SEARCH_USAGE[deep ? 1 : 0] as string);

    if (deep) {
      const r = await (
        o.deep ??
        ((q: string, r0: string) =>
          deepSearch(q, { root: r0, platform, env: o.env }))
      )(query, root as string);
      if (json) o.out(JSON.stringify(r, null, 2));
      else {
        if (r.answer !== "") for (const l of r.answer.split("\n")) o.out(l);
        o.out("");
        o.out(`record ids: ${r.ids.length === 0 ? "none" : r.ids.join(", ")}`);
        if (r.unverifiedIds.length > 0)
          o.out(
            `cited but not found in any tool answer: ${r.unverifiedIds.join(", ")}`,
          );
        for (const c of r.calls)
          o.out(
            `${c.refused ? "refused" : "ran"}: fleetctl ${c.args.join(" ")}`,
          );
        for (const d of r.denied) o.out(`denied by claude: ${d}`);
        if (r.error !== undefined) o.err(`fleetctl search --deep: ${r.error}`);
      }
      return r.ok ? 0 : 1;
    }

    const res = await search(root, query, {
      platform,
      home: o.home,
      env: o.env,
      ...(limit === undefined ? {} : { limit }),
      ...(sources.length === 0 ? {} : { sources }),
      ...(o.search ?? {}),
    });
    if (json) o.out(JSON.stringify(res, null, 2));
    else {
      if (res.hits.length === 0) o.out("nothing found");
      for (const h of res.hits) o.out(renderHit(h));
      for (const n of res.notes) o.out(`note: ${n}`);
    }
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      o.err(`fleetctl search: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
