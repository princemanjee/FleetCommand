// `fleetctl route local-coder` (task P10.SS1.SH1.T178). 19 Dec 2026, the Mac: OmniRoute's
// `local-coder` combo ran on the `priority` strategy, so every worker's request went to the one
// Ollama model, which answers one at a time; OmniRoute gave up on each at its 110 s upstream
// wait ("[504] Fetch timeout after 110000ms"); and the combo's oMLX member named a model oMLX
// no longer serves (404). This brings OmniRoute to the state the Director plans for:
//   - the combo spreads workers over its members (`round-robin`);
//   - each local connection (Ollama, oMLX) waits as long as a 64k prompt needs
//     (`providerSpecificData.timeoutMs`, OmniRoute's own per-connection override);
//   - a member whose server no longer serves its model takes the closest model it does serve.
// Safe to run again: it changes only what differs. Standard library only.
import { LOCAL_REQUEST_TIMEOUT_MS } from "./local-capacity.ts";

// Not imported from route-sync.ts: that module sits in an import cycle (launch-route, ship) which
// breaks when this file is the entry point.
async function call(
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
  return text === "" ? {} : JSON.parse(text);
}

const listOf = (data: unknown, field: string): unknown[] => {
  if (Array.isArray(data)) return data;
  const v = (data as Record<string, unknown> | null)?.[field];
  return Array.isArray(v) ? v : [];
};

export const LOCAL_CODER_COMBO = "local-coder";
export const LOCAL_STRATEGY = "round-robin";
const PROVIDERS_PATH = "/api/providers";
const COMBOS_PATH = "/api/combos";

export interface LocalCoderChange {
  kind: "connection" | "combo";
  name: string;
  detail: string;
}

export interface LocalCoderResult {
  changes: LocalCoderChange[];
  problems: string[];
  applied: boolean;
}

export interface LocalCoderOptions {
  url: string;
  /** The admin key, or null for none. */
  token: string | null;
  fetch?: typeof fetch;
  dryRun?: boolean;
  timeoutMs?: number;
  /** The model ids a local server serves, by its `/v1` address and the member's prefix. */
  listModels?: (base: string, prefix: string) => Promise<string[]>;
}

interface Connection {
  id: string;
  provider: string;
  providerSpecificData?: Record<string, unknown>;
}

const isLocalConnection = (c: Connection): boolean =>
  c.provider === "ollama-local" ||
  /^openai-compatible-chat-omlx$/.test(c.provider);

/** The model of `have` that shares the most of the start and end of `missing`; undefined for none. */
export function closestModel(
  missing: string,
  have: readonly string[],
): string | undefined {
  const score = (m: string): number => {
    let p = 0;
    while (p < m.length && p < missing.length && m[p] === missing[p]) p++;
    let s = 0;
    while (
      s < m.length - p &&
      s < missing.length - p &&
      m[m.length - 1 - s] === missing[missing.length - 1 - s]
    )
      s++;
    return p + s;
  };
  let best: string | undefined;
  let bestScore = -1;
  for (const m of have) {
    const v = score(m);
    if (v > bestScore) {
      best = m;
      bestScore = v;
    }
  }
  return best;
}

/** The member names of a combo as `<prefix>/<model>` strings, from either shape the service uses. */
function memberNames(models: unknown): string[] {
  if (!Array.isArray(models)) return [];
  return models
    .map((m) =>
      typeof m === "string" ? m : ((m as { model?: unknown })?.model as string),
    )
    .filter((m): m is string => typeof m === "string");
}

async function defaultListModels(base: string): Promise<string[]> {
  const res = await fetch(`${base.replace(/\/+$/, "")}/models`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${base}/models answered ${res.status}`);
  const j = (await res.json()) as { data?: { id?: string }[] };
  return (j.data ?? []).map((x) => x.id ?? "").filter((x) => x !== "");
}

export async function syncLocalCoder(
  o: LocalCoderOptions,
): Promise<LocalCoderResult> {
  const f = o.fetch ?? fetch;
  const timeoutMs = o.timeoutMs ?? LOCAL_REQUEST_TIMEOUT_MS;
  const list = o.listModels ?? defaultListModels;
  const result: LocalCoderResult = {
    changes: [],
    problems: [],
    applied: o.dryRun !== true,
  };

  const conns = listOf(
    await call(f, o.url, PROVIDERS_PATH, o.token, "GET"),
    "connections",
  ) as Connection[];
  for (const c of conns.filter(isLocalConnection)) {
    const psd = c.providerSpecificData ?? {};
    if (psd.timeoutMs === timeoutMs) continue;
    result.changes.push({
      kind: "connection",
      name: c.provider,
      detail: `request timeout ${psd.timeoutMs ?? "default"} -> ${timeoutMs} ms`,
    });
    if (o.dryRun !== true)
      await call(
        f,
        o.url,
        `${PROVIDERS_PATH}/${encodeURIComponent(c.id)}`,
        o.token,
        "PUT",
        { providerSpecificData: { ...psd, timeoutMs } },
      );
  }

  const combos = listOf(
    await call(f, o.url, COMBOS_PATH, o.token, "GET"),
    "combos",
  ) as { id?: string; name: string; strategy?: string; models?: unknown }[];
  const combo = combos.find((c) => c.name === LOCAL_CODER_COMBO);
  if (combo === undefined) {
    result.problems.push(`OmniRoute has no ${LOCAL_CODER_COMBO} combo`);
    return result;
  }
  const before = memberNames(combo.models);
  const after: string[] = [];
  const notes: string[] = [];
  for (const entry of before) {
    const slash = entry.indexOf("/");
    const prefix = entry.slice(0, slash);
    const model = entry.slice(slash + 1);
    const conn = conns.find(
      (c) =>
        c.provider === prefix ||
        (c.providerSpecificData as { prefix?: string } | undefined)?.prefix ===
          prefix,
    );
    const base = (
      conn?.providerSpecificData as { baseUrl?: string } | undefined
    )?.baseUrl;
    if (slash <= 0 || base === undefined) {
      after.push(entry);
      continue;
    }
    let served: string[];
    try {
      served = await list(base, prefix);
    } catch (e) {
      result.problems.push(
        `${prefix}'s models could not be read (${(e as Error).message}); ${entry} is left as it is`,
      );
      after.push(entry);
      continue;
    }
    if (served.includes(model)) {
      after.push(entry);
      continue;
    }
    const near = closestModel(model, served);
    if (near === undefined) {
      result.problems.push(`${prefix} serves no model to replace ${model}`);
      after.push(entry);
      continue;
    }
    notes.push(`${model} (not served) -> ${near}`);
    after.push(`${prefix}/${near}`);
  }
  if (combo.strategy !== LOCAL_STRATEGY)
    notes.unshift(`strategy ${combo.strategy ?? "none"} -> ${LOCAL_STRATEGY}`);
  if (notes.length > 0) {
    result.changes.push({
      kind: "combo",
      name: LOCAL_CODER_COMBO,
      detail: notes.join("; "),
    });
    if (o.dryRun !== true)
      await call(
        f,
        o.url,
        `${COMBOS_PATH}/${encodeURIComponent(combo.id ?? combo.name)}`,
        o.token,
        "PUT",
        { name: combo.name, strategy: LOCAL_STRATEGY, models: after },
      );
  }
  return result;
}
