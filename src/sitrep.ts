// The Subspace Sitrep (plan task 88): MemPalace's wake-up output for the Star Sector of a
// task's Planet, asked of Memory Alpha's hub, placed as a marked block near the top of the
// rendered brief, with its token estimate recorded in the ledger. MemPalace puts the size at
// about 600 to 900 tokens. A hub that is not set up or cannot be reached leaves the brief
// without the block and says why; it never stops a dispatch. Standard library only.
import { getFleetHome } from "./fleet-home.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import {
  isDesignatedHere,
  type MemoryOptions,
  readRecord,
  starSectorName,
} from "./memory-alpha.ts";
import type { Plan, PlanItem } from "./plan-store.ts";

export const SITREP_BEGIN = "--- Subspace Sitrep (begin) ---";
export const SITREP_END = "--- Subspace Sitrep (end) ---";
export const SITREP_EVENT = "brief.sitrep";
export const SITREP_PATH = "/wake-up";

/** A rough token count: one token per four characters, rounded up. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** The Planet (a level `epic` ancestor) a task belongs to, or null. */
export function planetOf(plan: Plan, item: PlanItem): PlanItem | null {
  let at: PlanItem | undefined = item;
  const seen = new Set<string>();
  while (at !== undefined && !seen.has(at.id)) {
    seen.add(at.id);
    if (at.level === "epic") return at;
    at =
      at.parent === null
        ? undefined
        : plan.items.find((i) => i.id === at?.parent);
  }
  return null;
}

/**
 * The block as it stands in the brief: a begin marker, the text, an end marker. Text is
 * normalised to LF so the brief is the same on every system.
 */
export function sitrepBlock(text: string): string {
  const body = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  return [SITREP_BEGIN, ...body.split("\n"), SITREP_END].join("\n");
}

/** Put the block after the brief's first line (its title). */
export function insertSitrep(brief: string, text: string): string {
  const nl = brief.indexOf("\n");
  if (nl === -1) return `${brief}\n\n${sitrepBlock(text)}\n`;
  return `${brief.slice(0, nl + 1)}\n${sitrepBlock(text)}\n${brief.slice(nl + 1)}`;
}

export interface SitrepResult {
  /** The Sitrep text, when there is one. */
  text?: string;
  starSector: string | null;
  tokens?: number;
  /** Why there is none: no hub, no Planet, or the hub's answer. */
  skipped?: string;
  /** True when there is nothing to say about it: Memory Alpha has no hub. */
  quiet?: boolean;
}

export interface SitrepOptions extends MemoryOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** The fetch the brief uses; tests and callers can replace it. */
export type SitrepFetch = (
  plan: Plan,
  item: PlanItem,
  spacedock: string,
) => Promise<SitrepResult>;

/**
 * Ask the hub for the wake-up of the task's Star Sector: `POST <hub>/wake-up` with
 * `{"wing": "<star sector>"}`; the answer is the text, or JSON holding `text`.
 */
export async function fetchSitrep(
  plan: Plan,
  item: PlanItem,
  spacedock: string,
  o: SitrepOptions = {},
): Promise<SitrepResult> {
  const planet = planetOf(plan, item);
  if (planet === null)
    return {
      starSector: null,
      skipped: `${item.id} has no Planet`,
      quiet: true,
    };
  const starSector = starSectorName(spacedock, planet.id);
  const hub = readRecord(o).hub;
  if (hub === undefined)
    return { starSector, skipped: "Memory Alpha has no hub", quiet: true };
  const address = isDesignatedHere(o)
    ? hub.address
    : (hub.public_address ?? hub.address);
  try {
    const r = await (o.fetchFn ?? fetch)(
      `${address.replace(/\/+$/, "")}${SITREP_PATH}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wing: starSector }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 15000),
      },
    );
    if (!r.ok)
      return { starSector, skipped: `the hub answered HTTP ${r.status}` };
    let text = await r.text();
    if ((r.headers.get("content-type") ?? "").includes("json")) {
      const v = JSON.parse(text) as { text?: unknown };
      text = typeof v.text === "string" ? v.text : "";
    }
    if (text.trim() === "")
      return { starSector, skipped: "the hub's wake-up was empty" };
    return { starSector, text, tokens: estimateTokens(text) };
  } catch (e) {
    return {
      starSector,
      skipped: `the hub could not be reached: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Record the Sitrep's size in the ledger (`brief.sitrep`). */
export async function recordSitrep(
  repo: string,
  task: string,
  r: SitrepResult,
  ledger: LedgerOptions,
): Promise<void> {
  if (r.text === undefined) return;
  await appendEvent(
    repo,
    {
      kind: SITREP_EVENT,
      data: {
        task,
        star_sector: r.starSector,
        tokens_estimate: r.tokens,
        chars: r.text.length,
      },
    },
    ledger,
  );
}

/** The default fetch: the hub of this fleet home. */
export function defaultSitrepFetch(o: SitrepOptions = {}): SitrepFetch {
  return (plan, item, spacedock) =>
    fetchSitrep(plan, item, spacedock, {
      ...o,
      fleetHome: o.fleetHome ?? getFleetHome(o),
    });
}
