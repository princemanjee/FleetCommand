// How many workers the local model servers can answer in time (task P10.SS1.SH1.T178).
// 19 Dec 2026, the Mac: four OpenCode workers on omniroute/local-coder sent 64k-context
// requests to one Ollama model, which answers one request at a time; each worker waited behind
// the others and ended at "[504] Fetch timeout after 110000ms". So:
//   - a local request may take as long as a 64k prompt needs (LOCAL_REQUEST_TIMEOUT_MS);
//   - the Director starts no more local workers than were measured to be answerable in that
//     time: one timed request per server (`measureServer`), kept in `local-capacity.json` in the
//     fleet home, and `localSlots` turns the latencies into a worker count;
//   - a worker whose model times out twice is moved to a cloud route, with a note.
// Standard library only.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

/** What one local request may take: a 64k-token prompt on a 30B model needs minutes, not 110 s. */
export const LOCAL_REQUEST_TIMEOUT_MS = 600_000;

/** A worker is moved to a cloud route at its second timeout. */
export const MOVE_AFTER_TIMEOUTS = 2;

/** The share of the timeout a queued request may use; the rest is margin for a slow answer. */
const SAFETY = 0.8;

export interface Measured {
  server: string;
  model: string;
  /** How long one request of the measured size took, start to answer. */
  latencyMs: number;
}

/**
 * The workers the servers can answer within the timeout. Each server answers one request at a
 * time, so with latency L the Nth worker's request waits N*L: a server takes
 * floor(timeout * SAFETY / L) workers, and the servers' slots add up.
 */
export function localSlots(
  servers: readonly { latencyMs: number }[],
  timeoutMs: number = LOCAL_REQUEST_TIMEOUT_MS,
): number {
  let n = 0;
  for (const s of servers) {
    if (!(s.latencyMs > 0)) continue;
    n += Math.floor((timeoutMs * SAFETY) / s.latencyMs);
  }
  return n;
}

export interface MeasureDeps {
  fetch?: typeof fetch;
  now?: () => number;
  /** Size of the prompt, in characters (4 per token: 64k tokens is about 256000). */
  promptChars?: number;
  timeoutMs?: number;
  /** The server's key, when it asks for one. */
  key?: string;
}

/**
 * Time one chat request of the given size against a server (`<base>/v1`); null when it did not
 * answer well. The prompt asks for a one-word reply, so the time is the server reading the prompt.
 */
export async function measureServer(
  s: { server: string; model: string },
  deps: MeasureDeps = {},
): Promise<Measured | null> {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const prompt = `${"The quick brown fox jumps over the lazy dog. ".repeat(
    Math.ceil((deps.promptChars ?? 256_000) / 45),
  )}\nReply with the single word: ok`;
  const start = now();
  try {
    const res = await f(`${s.server.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(deps.key === undefined
          ? {}
          : { authorization: `Bearer ${deps.key}` }),
      },
      body: JSON.stringify({
        model: s.model,
        max_tokens: 4,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? LOCAL_REQUEST_TIMEOUT_MS),
    });
    await res.text();
    if (!res.ok) return null;
  } catch {
    return null;
  }
  return { server: s.server, model: s.model, latencyMs: now() - start };
}

export interface CapacityFile {
  measuredAt: string;
  /** Per charter machine name. */
  machines: Record<string, Measured[]>;
}

const capacityPath = (fleetHome: string): string =>
  join(fleetHome, "local-capacity.json");

export function readCapacity(fleetHome: string): CapacityFile | undefined {
  try {
    const raw = JSON.parse(readFileSync(capacityPath(fleetHome), "utf8"));
    if (raw && typeof raw === "object" && raw.machines) return raw;
  } catch {
    // none measured yet
  }
  return undefined;
}

export function writeCapacity(
  fleetHome: string,
  machines: Record<string, Measured[]>,
  measuredAt: string,
): void {
  const p = capacityPath(fleetHome);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify({ measuredAt, machines }, null, 2)}\n`);
  renameSync(tmp, p);
}

/** The measured local slots of a machine; undefined when it was never measured (the charter rules). */
export function measuredSlots(
  file: CapacityFile | undefined,
  machine: string,
  timeoutMs: number = LOCAL_REQUEST_TIMEOUT_MS,
): number | undefined {
  const m = file?.machines[machine];
  if (m === undefined || m.length === 0) return undefined;
  return localSlots(m, timeoutMs);
}

const cloudOnlyPath = (fleetHome: string): string =>
  join(fleetHome, "local-timeouts.json");

/** Task keys (`<spacedock>#<id>`) moved off the local route; kept so a restart does not forget them. */
export function readCloudOnly(fleetHome: string): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(cloudOnlyPath(fleetHome), "utf8"));
    if (Array.isArray(raw)) return new Set(raw.map(String));
  } catch {
    // none yet
  }
  return new Set();
}

export function writeCloudOnly(fleetHome: string, keys: Set<string>): void {
  const p = cloudOnlyPath(fleetHome);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify([...keys].sort(), null, 2)}\n`);
  renameSync(tmp, p);
}

const TIMEOUT_RE = /\[504\]\s*Fetch timeout after \d+ms/gi;

/** How many fetch time-outs a worker's screen shows. */
export function countFetchTimeouts(screen: string): number {
  return screen.match(TIMEOUT_RE)?.length ?? 0;
}

export const shouldMoveToCloud = (timeouts: number): boolean =>
  timeouts >= MOVE_AFTER_TIMEOUTS;
