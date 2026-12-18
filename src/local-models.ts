// Local models in rank routes (plan task 122). A route entry written `<provider>/<model>`,
// where `<provider>` is one of the providers in `providers.json` (oMLX on the Mac Studio is
// `omlx`), is a local model. A route may hold one, or a fallback chain with a hosted model
// behind it (`omlx/qwen3-coder,starfleet/commander`). `resolveRank` says which entry to use:
// when the local server does not answer, the charter's `[routes] local_down` decides between
// going on to the next entry (`fallback`, the default) and holding the Ship (`hold`), and the
// change is written once to the ledger (`route.local_down`, then `route.local_up` when it
// answers again). Nothing is called for a route with no local entry. Standard library only.
import {
  type Charter,
  type LocalDownPolicy,
  loadCharter,
  type RouteRank,
} from "./charter.ts";
import type { FleetHomeOptions } from "./fleet-home.ts";
import {
  appendEvent,
  type LedgerOptions,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import {
  type ProbeDeps,
  type Provider,
  type ProviderStatus,
  probeProvider,
  readProviders,
} from "./providers.ts";
import { routeModels } from "./route-sync.ts";

export const LOCAL_DOWN_EVENT = "route.local_down";
export const LOCAL_UP_EVENT = "route.local_up";

export interface RouteEntry {
  /** The entry as written in the charter. */
  entry: string;
  /** The provider's name when the entry names one from `providers.json`, else null (hosted). */
  provider: string | null;
  /** The model's id at the provider (the part after `<provider>/`), or the whole entry when hosted. */
  model: string;
}

/** Split a route into its entries and mark the local ones. */
export function parseRoute(
  route: string,
  providers: readonly Pick<Provider, "name">[],
): RouteEntry[] {
  return routeModels(route).map((entry) => {
    const slash = entry.indexOf("/");
    const head = slash > 0 ? entry.slice(0, slash) : "";
    const p = providers.find((x) => x.name === head);
    return p === undefined || entry.length === slash + 1
      ? { entry, provider: null, model: entry }
      : { entry, provider: p.name, model: entry.slice(slash + 1) };
  });
}

export interface Skipped {
  entry: string;
  reason: string;
}

export interface Resolution {
  rank: RouteRank;
  policy: LocalDownPolicy;
  /** `hosted` (no local entry used), `local` (the first choice is local and answers), `fallback` or `hold`. */
  status: "hosted" | "local" | "fallback" | "hold";
  /** The entry to use; null when the Ship is held or the rank has no route. */
  use: string | null;
  skipped: Skipped[];
  /** The ledger record written by this call, when the local server's state changed. */
  recorded: string | null;
}

export interface ResolveOptions extends FleetHomeOptions {
  /** The Ship the route is for; it goes in the ledger record. */
  ship?: string | null;
  probe?: ProbeDeps;
  /** Ledger options (tests pass a home and no mirror). */
  ledger?: LedgerOptions;
  /** Do not write the ledger record (a dry look). */
  noRecord?: boolean;
}

/** The last state written for a Ship, rank and provider: `down`, `up` or null. */
function lastState(
  root: string,
  key: { ship: string | null; rank: string; provider: string },
  o: ResolveOptions,
): "down" | "up" | null {
  let state: "down" | "up" | null = null;
  for (const r of readLedger(ledgerPath(root, o.ledger)).records) {
    if (r.kind !== LOCAL_DOWN_EVENT && r.kind !== LOCAL_UP_EVENT) continue;
    const d = r.data ?? {};
    if (
      (d.ship ?? null) === key.ship &&
      d.rank === key.rank &&
      d.provider === key.provider
    )
      state = r.kind === LOCAL_DOWN_EVENT ? "down" : "up";
  }
  return state;
}

/** Which entry of a rank's route to use now. Never throws on a server that does not answer. */
export async function resolveRank(
  root: string,
  rank: RouteRank,
  o: ResolveOptions = {},
  loaded?: Charter,
): Promise<Resolution> {
  const charter = loaded ?? loadCharter(root, { home: o.home }).charter;
  const policy: LocalDownPolicy = charter.local_down ?? "fallback";
  const route = charter.routes[rank];
  const none = { rank, policy, skipped: [], recorded: null };
  if (route === undefined) return { ...none, status: "hosted", use: null };
  const providers = readProviders(o);
  const entries = parseRoute(route, providers);
  if (!entries.some((e) => e.provider !== null))
    return { ...none, status: "hosted", use: entries[0]?.entry ?? null };

  const ship = o.ship ?? null;
  const skipped: Skipped[] = [];
  const down = new Map<string, ProviderStatus>();
  const probed = new Map<string, ProviderStatus>();
  let use: string | null = null;
  let status: Resolution["status"] = "hold";
  for (const e of entries) {
    if (e.provider === null) {
      // A hosted entry behind a local one is used unless the charter says to hold.
      if (skipped.length > 0 && policy === "hold") break;
      use = e.entry;
      status = skipped.length === 0 ? "hosted" : "fallback";
      break;
    }
    let st = probed.get(e.provider);
    if (st === undefined) {
      st = await probeProvider(
        providers.find((p) => p.name === e.provider) as Provider,
        { ...o.probe, secrets: { ...o, ...o.probe?.secrets } },
      );
      probed.set(e.provider, st);
    }
    if (st.reachable && st.models.includes(e.model)) {
      use = e.entry;
      status = skipped.length === 0 ? "local" : "fallback";
      break;
    }
    down.set(e.provider, st);
    skipped.push({
      entry: e.entry,
      reason: st.reachable ? `the server does not list ${e.model}` : st.detail,
    });
    if (policy === "hold") break;
  }
  if (use === null) status = "hold";

  // One record when a provider starts failing and one when it answers again, not one per look.
  let recorded: string | null = null;
  if (o.noRecord !== true)
    for (const [provider, st] of probed) {
      const isDown = down.has(provider);
      const last = lastState(root, { ship, rank, provider }, o);
      if (isDown === (last === "down")) continue;
      if (!isDown && last === null) continue;
      const r = await appendEvent(
        root,
        {
          kind: isDown ? LOCAL_DOWN_EVENT : LOCAL_UP_EVENT,
          data: {
            ...(ship === null ? {} : { ship }),
            rank,
            provider,
            policy,
            ...(isDown
              ? {
                  action: status === "hold" ? "hold" : "fallback",
                  use,
                  reason: skipped.find((s) =>
                    s.entry.startsWith(`${provider}/`),
                  )?.reason,
                }
              : { detail: st.detail }),
          },
        },
        o.ledger ?? { home: o.home },
      );
      recorded = r.record.id;
    }
  return { rank, policy, status, use, skipped, recorded };
}

// ---------------------------------------------------------------------------
// The commands: `route resolve` and `route prove`

import { flagString, parseArgs } from "./args.ts";
import { ROUTE_RANKS } from "./charter.ts";
import { findRepoRoot } from "./plan-store.ts";
import { PROOF_CLASSES, proveHarness, readProofs } from "./local-proof.ts";

export const LOCAL_USAGE =
  "Usage: fleetctl route resolve <rank> [--ship <sprint-id>] [--repo <path>] [--json] | route prove --class claude-code|codex --model <provider/model> [--url <address>] [--key <secret-name>] [--program <path>] [--timeout <seconds>] [--keep] [--json] | route prove ls [--json]";

export interface LocalCommandOptions extends ResolveOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** The address of StarFleet Command for `route prove`. */
  gatewayUrl: (flagUrl: string | undefined) => string;
}

/** `route resolve ...` and `route prove ...`; returns the exit code (3: the Ship is held). */
export async function runLocalCommand(
  verb: "resolve" | "prove",
  args: string[],
  o: LocalCommandOptions,
): Promise<number> {
  const a = parseArgs(
    args,
    ["ship", "repo", "class", "model", "url", "key", "program", "timeout"],
    ["json", "keep"],
  );
  if (a.error !== undefined) {
    o.err(a.error);
    return 1;
  }
  const json = a.flags.has("json");
  try {
    if (verb === "resolve") {
      const rank = a.positional[0] as RouteRank | undefined;
      if (
        a.positional.length !== 1 ||
        !ROUTE_RANKS.includes(rank as RouteRank)
      ) {
        o.err(LOCAL_USAGE);
        return 1;
      }
      const repo = findRepoRoot(flagString(a.flags, "repo") ?? ".", {
        home: o.home,
      });
      const r = await resolveRank(repo, rank as RouteRank, {
        ...o,
        ship: flagString(a.flags, "ship") ?? null,
      });
      if (json) o.out(JSON.stringify(r));
      else {
        o.out(
          r.status === "hold"
            ? `${r.rank}: held (${r.policy}); ${r.skipped.map((s) => `${s.entry}: ${s.reason}`).join("; ")}`
            : `${r.rank}: ${r.status} ${r.use ?? "(no route)"}${r.skipped.length > 0 ? ` (skipped ${r.skipped.map((s) => `${s.entry}: ${s.reason}`).join("; ")})` : ""}`,
        );
      }
      return r.status === "hold" ? 3 : 0;
    }
    if (a.positional[0] === "ls" && a.positional.length === 1) {
      const list = readProofs(o);
      if (json) o.out(JSON.stringify(list));
      else if (list.length === 0) o.out("no runs recorded");
      else
        for (const p of list)
          o.out(
            `${p.at} ${p.class} ${p.model} ${p.passed ? "finished" : "did not finish"}: ${p.detail}`,
          );
      return 0;
    }
    const cls = flagString(a.flags, "class");
    const model = flagString(a.flags, "model");
    if (
      a.positional.length > 0 ||
      cls === undefined ||
      !(PROOF_CLASSES as readonly string[]).includes(cls) ||
      model === undefined
    ) {
      o.err(LOCAL_USAGE);
      return 1;
    }
    const seconds = flagString(a.flags, "timeout");
    const r = await proveHarness({
      ...o,
      shipClass: cls,
      model,
      url: o.gatewayUrl(flagString(a.flags, "url")),
      keyName: flagString(a.flags, "key"),
      program: flagString(a.flags, "program"),
      timeoutMs: seconds === undefined ? undefined : Number(seconds) * 1000,
      keep: a.flags.has("keep"),
    });
    o.out(
      json
        ? JSON.stringify(r)
        : `${r.class} on ${r.model}: ${r.passed ? "finished the task, the check passes" : `did not finish: ${r.detail}`}`,
    );
    return r.passed ? 0 : 1;
  } catch (e) {
    o.err(`fleetctl route: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** The check `fleetctl dispatch` makes before a Commander is put on a Task (a `routeGate` for `dispatchTask`). */
export function commanderGate(o: ResolveOptions) {
  return async (ctx: {
    repo: string;
    ship: string | null;
    charter: Charter;
  }): Promise<{ hold?: string; note?: string }> => {
    const r = await resolveRank(
      ctx.repo,
      "commander",
      { ...o, ship: ctx.ship },
      ctx.charter,
    );
    const why = r.skipped.map((x) => `${x.entry}: ${x.reason}`).join("; ");
    if (r.status === "hold")
      return {
        hold: `the Ship is held: its local model does not answer (${why}) and the charter says to ${r.policy === "hold" ? "hold" : "hold when no model is left"}; start the server, or add a hosted model to the route and set routes.local_down to "fallback"`,
      };
    return r.status === "fallback"
      ? {
          note: `the local model does not answer (${why}); the Commander uses ${r.use}`,
        }
      : {};
  };
}
