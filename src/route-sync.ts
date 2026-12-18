// `fleetctl route sync` (plan task 83): rank routes and key provisioning. For each of
// the ranks that call a model (Captain, Commander, Lieutenant) with a route in the
// charter, one StarFleet Command combo; for each launched Ship, one API key per
// rank allowed only that rank's combo. The key values go to the secret store and
// nowhere else. A second sync, or `--dry-run`, reports no changes. The Vice Admiral
// calls no model and the First Mate's route is the Fleet Admiral's own, so neither
// gets a combo. The service is reached over its management API at the address the
// fleet's settings name; an optional admin key is read from the secret store entry
// `starfleet-admin` when the fleet has one. Standard library only.
import { loadCharter } from "./charter.ts";
import type { Discovery } from "./local-discovery.ts";
import { type RouteTarget, resolveTarget } from "./route.ts";
import {
  checkSecretName,
  listSecrets,
  readSecret,
  type SecretOptions,
  storeSecret,
} from "./secret-store.ts";
import { listShips } from "./ship.ts";

/** The ranks that call models and so get a combo and keys. */
export const SYNC_RANKS = ["captain", "commander", "lieutenant"] as const;
export type SyncRank = (typeof SYNC_RANKS)[number];

export const COMBOS_PATH = "/api/combos";
export const KEYS_PATH = "/api/keys";
export const ADMIN_SECRET = "starfleet-admin";

export const comboName = (rank: SyncRank): string => `fleet-${rank}`;
export const keyName = (ship: string, rank: SyncRank): string =>
  `fleet-${ship}-${rank}`;
/** The secret store name of a Ship's key for a rank. */
export function keySecretName(ship: string, rank: SyncRank): string {
  const n = `starfleet-key-${ship}-${rank}`.replace(/[^A-Za-z0-9_.-]/g, "-");
  checkSecretName(n);
  return n;
}

export interface Change {
  kind: "combo" | "key" | "provider";
  name: string;
  action: "create" | "update";
  detail: string;
}

/** A local model server found by discovery, as `route sync` lists it. */
export interface LocalListing {
  sector: string;
  kind: string;
  server: string;
  models: string[];
  /** The provider node's prefix in StarFleet Command: models are called `<prefix>/<model>`. */
  prefix: string;
  /** `registered` (made by this run), `present` (a node with the prefix exists and is left as it is), `would register` (dry run) or `not registered`. */
  state: "registered" | "present" | "would register" | "not registered";
  /** Why it was not registered, or the fixed route it keeps. */
  note?: string;
  /** It answers but asks for a key: its models are not listed and it is not registered. */
  needsKey?: true;
}

export interface SyncResult {
  changes: Change[];
  problems: string[];
  applied: boolean;
  /** Local model servers found on the Mac (and the ROG); absent when discovery was not run. */
  local?: LocalListing[];
  /** The machines discovery left out, with why (the PC, always). */
  notProbed?: { sector: string; why: string }[];
}

interface Combo {
  id?: string;
  name: string;
  models?: unknown;
}
interface ApiKey {
  id?: string;
  name: string;
  allowedModels?: unknown;
}

const sameList = (a: unknown, b: string[]): boolean =>
  Array.isArray(a) &&
  a.length === b.length &&
  a.every(
    (x, i) =>
      (typeof x === "string" ? x : (x as { model?: string })?.model) === b[i],
  );

/** A route is one model or a comma-separated fallback chain. */
export function routeModels(route: string): string[] {
  return route
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

export interface SyncOptions extends SecretOptions {
  root?: string;
  url?: string;
  sector?: string;
  dryRun?: boolean;
  fetch?: typeof fetch;
  /** Find the local model servers to list and register (`fleetctl route sync` passes the real probe); unset, none. */
  discover?: () => Promise<Discovery>;
}

export const PROVIDER_NODES_PATH = "/api/provider-nodes";

interface ProviderNode {
  id?: string;
  prefix?: string;
  name?: string;
  baseUrl?: string;
}

/**
 * List what discovery found and register each server StarFleet Command can reach as an
 * OpenAI-compatible provider node named by its kind (`ollama/<model>`). Only a server on the
 * machine that runs StarFleet Command is registered (it reaches its own loopback address);
 * a node whose prefix exists already is left exactly as it is, so a fixed route never moves.
 */
async function syncLocal(
  d: Discovery,
  f: typeof fetch,
  target: RouteTarget,
  token: string | null,
  doApply: boolean,
  result: SyncResult,
): Promise<void> {
  result.local = [];
  result.notProbed = d.skipped;
  if (d.found.length === 0) return;
  let nodes: ProviderNode[] | null = null;
  try {
    nodes = listOf(
      await call(f, target.url, PROVIDER_NODES_PATH, token, "GET"),
      "nodes",
    ) as ProviderNode[];
  } catch (e) {
    result.problems.push(
      `the provider nodes of StarFleet Command cannot be read: ${(e as Error).message}`,
    );
  }
  const made = new Set<string>();
  for (const s of d.found) {
    const prefix = s.kind;
    const listing: LocalListing = {
      sector: s.sector,
      kind: s.kind,
      server: s.server,
      models: s.models,
      prefix,
      state: "not registered",
      ...(s.kind === "omlx" ? { note: "oMLX runs only through OpenCode" } : {}),
    };
    result.local.push(listing);
    if (s.needsKey === true) {
      // No key is given to StarFleet Command by discovery; a node with the prefix is still seen.
      listing.needsKey = true;
      listing.note = `asks for a key, so its models are not listed${s.kind === "omlx" ? "; oMLX runs only through OpenCode" : ""}`;
      if (
        s.sector === target.sector &&
        nodes?.some((n) => n.prefix === prefix) === true
      )
        listing.state = "present";
      continue;
    }
    if (target.sector === null) {
      listing.note =
        "the machine StarFleet Command runs on is not known; set starfleet_command_sector";
      continue;
    }
    if (s.sector !== target.sector) {
      listing.note = `StarFleet Command runs on ${target.sector} and reaches only that machine's own servers`;
      continue;
    }
    if (nodes === null) continue;
    if (made.has(prefix) || nodes.some((n) => n.prefix === prefix)) {
      listing.state = "present";
      continue;
    }
    result.changes.push({
      kind: "provider",
      name: prefix,
      action: "create",
      detail: `${s.server} on ${s.sector}: ${s.models.join(", ")}`,
    });
    made.add(prefix);
    if (!doApply) {
      listing.state = "would register";
      continue;
    }
    await call(f, target.url, PROVIDER_NODES_PATH, token, "POST", {
      name: `${s.kind} on ${s.sector}`,
      prefix,
      type: "openai-compatible",
      apiType: "chat",
      baseUrl: s.server,
      providerIdSuffix: `fleet-${s.kind}`,
    });
    listing.state = "registered";
  }
}

export async function call(
  f: typeof fetch,
  base: string,
  path: string,
  token: string | null,
  method: string,
  body?: unknown,
): Promise<unknown> {
  const res = await f(new URL(path, base).toString(), {
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}`);
  try {
    return text === "" ? {} : JSON.parse(text);
  } catch {
    throw new Error(`${method} ${path} did not answer JSON`);
  }
}

export const listOf = (data: unknown, field: string): unknown[] => {
  if (Array.isArray(data)) return data;
  const v = (data as Record<string, unknown> | null)?.[field];
  return Array.isArray(v) ? v : [];
};

/** Compare the charter's routes and the launched Ships with the service, and apply the difference. */
export async function syncRoutes(o: SyncOptions = {}): Promise<SyncResult> {
  const root = o.root ?? ".";
  const { charter } = loadCharter(root);
  const target: RouteTarget = resolveTarget(o);
  const f = o.fetch ?? fetch;
  const ranks = SYNC_RANKS.filter((r) => charter.routes[r] !== undefined);
  const { ships } = listShips(root);
  const result: SyncResult = { changes: [], problems: [], applied: false };
  for (const r of SYNC_RANKS)
    if (charter.routes[r] === undefined)
      result.problems.push(`the charter has no route for ${r}`);

  let token: string | null = null;
  if (listSecrets(o).some((s) => s.name === ADMIN_SECRET))
    token = await readSecret(ADMIN_SECRET, o);

  const combos = listOf(
    await call(f, target.url, COMBOS_PATH, token, "GET"),
    "combos",
  ) as Combo[];
  const keys = listOf(
    await call(f, target.url, KEYS_PATH, token, "GET"),
    "keys",
  ) as ApiKey[];
  const known = new Set(listSecrets(o).map((s) => s.name));

  const doApply = o.dryRun !== true;
  for (const rank of ranks) {
    const name = comboName(rank);
    const models = routeModels(charter.routes[rank] as string);
    const have = combos.find((c) => c.name === name);
    if (have !== undefined && sameList(have.models, models)) continue;
    result.changes.push({
      kind: "combo",
      name,
      action: have === undefined ? "create" : "update",
      detail: models.join(", "),
    });
    if (!doApply) continue;
    if (have === undefined)
      await call(f, target.url, COMBOS_PATH, token, "POST", { name, models });
    else
      await call(
        f,
        target.url,
        `${COMBOS_PATH}/${encodeURIComponent(have.id ?? name)}`,
        token,
        "PUT",
        { name, models },
      );
  }

  for (const ship of ships) {
    for (const rank of ranks) {
      const name = keyName(ship.sprint, rank);
      const secret = keySecretName(ship.sprint, rank);
      const combo = comboName(rank);
      const have = keys.find((k) => k.name === name);
      const stored = known.has(secret);
      if (have === undefined) {
        result.changes.push({
          kind: "key",
          name,
          action: "create",
          detail: `allowed only ${combo}`,
        });
        if (!doApply) continue;
        const made = (await call(f, target.url, KEYS_PATH, token, "POST", {
          name,
          allowedModels: [combo],
        })) as { key?: unknown; id?: unknown };
        if (typeof made.key !== "string" || made.key === "")
          throw new Error(`creating ${name} returned no key`);
        await storeSecret(secret, made.key, {
          ...o,
          kind: "key",
          agent: "fleet",
        });
        continue;
      }
      if (!stored)
        result.problems.push(
          `${name} exists in StarFleet Command but its value is not in the secret store; revoke it there and sync again`,
        );
      if (!sameList(have.allowedModels, [combo])) {
        result.changes.push({
          kind: "key",
          name,
          action: "update",
          detail: `allowed only ${combo}`,
        });
        if (doApply)
          await call(
            f,
            target.url,
            `${KEYS_PATH}/${encodeURIComponent(have.id ?? name)}`,
            token,
            "PUT",
            { allowedModels: [combo] },
          );
      }
    }
  }
  // Local servers last: the combos and keys above come from the charter alone, so what
  // discovery finds never changes a rank's route.
  if (o.discover !== undefined)
    await syncLocal(await o.discover(), f, target, token, doApply, result);
  result.applied = doApply;
  return result;
}
