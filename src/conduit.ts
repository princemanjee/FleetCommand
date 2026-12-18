// Subspace Conduits (plan task 91): a Subspace Conduit is a MemPalace tunnel between two Decks
// (a Deck is a room, its Star Sector the wing), made through Memory Alpha's hub. FleetCommand
// never writes the archive itself: every change is a tool call to the one hub, the one writing
// process. Standard library only.
import {
  deriveNames,
  type MemoryOptions,
  MemoryError,
  readRecord,
  isDesignatedHere,
} from "./memory-alpha.ts";

export interface DeckRef {
  /** The Deck's room name, for example `fleetcommand-p2-ss3`. */
  deck: string;
  /** Its Star Sector (the wing), for example `fleetcommand-p2`. */
  star_sector: string;
}

export interface Conduit {
  id: string;
  source: DeckRef;
  target: DeckRef;
  label: string;
}

/** Resolve a Deck name to its Star Sector from the plan store. */
export function resolveDeck(name: string, o: MemoryOptions = {}): DeckRef {
  for (const s of deriveNames(o))
    for (const d of s.decks)
      if (d.name === name) return { deck: d.name, star_sector: s.name };
  throw new MemoryError(`no Deck named ${name} in any commissioned spacedock`);
}

export type ConduitOptions = MemoryOptions & {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

function hubAddress(o: ConduitOptions): string {
  const hub = readRecord(o).hub;
  if (hub === undefined)
    throw new MemoryError(
      "Memory Alpha has no hub; run `fleetctl memory hub start`",
    );
  return (
    isDesignatedHere(o) ? hub.address : (hub.public_address ?? hub.address)
  ).replace(/\/+$/, "");
}

let nextId = 1;

/** One MemPalace tool call through the hub (JSON-RPC `tools/call`). */
async function callTool(
  tool: string,
  args: Record<string, unknown>,
  o: ConduitOptions,
): Promise<unknown> {
  const f = o.fetchFn ?? fetch;
  let r: Response;
  try {
    r = await f(`${hubAddress(o)}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 10000),
    });
  } catch (e) {
    throw new MemoryError(
      `Memory Alpha's hub did not answer: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!r.ok)
    throw new MemoryError(
      `Memory Alpha's hub refused ${tool}: HTTP ${r.status}`,
    );
  const body = (await r.json()) as {
    result?: { content?: { text?: string }[]; isError?: boolean };
    error?: { message?: string };
  };
  if (body.error)
    throw new MemoryError(`${tool}: ${body.error.message ?? "failed"}`);
  const text = body.result?.content?.[0]?.text;
  const value: unknown = text === undefined ? null : JSON.parse(text);
  if (body.result?.isError)
    throw new MemoryError(
      `${tool}: ${(value as { error?: string })?.error ?? text}`,
    );
  const err = (value as { error?: string } | null)?.error;
  if (typeof err === "string") throw new MemoryError(`${tool}: ${err}`);
  return value;
}

function toConduit(t: any): Conduit {
  return {
    id: String(t.id),
    source: { star_sector: t.source?.wing, deck: t.source?.room },
    target: { star_sector: t.target?.wing, deck: t.target?.room },
    label: t.label ?? "",
  };
}

/** Create a Subspace Conduit between two Decks (the same spacedock or two). */
export async function createConduit(
  from: string,
  to: string,
  label: string | undefined,
  o: ConduitOptions = {},
): Promise<Conduit> {
  if (from === to)
    throw new MemoryError("a Subspace Conduit joins two different Decks");
  const a = resolveDeck(from, o);
  const b = resolveDeck(to, o);
  const v = (await callTool(
    "mempalace_create_tunnel",
    {
      source_wing: a.star_sector,
      source_room: a.deck,
      target_wing: b.star_sector,
      target_room: b.deck,
      label: label ?? `${a.deck} -> ${b.deck}`,
    },
    o,
  )) as any;
  return toConduit({
    id: v?.id ?? v?.tunnel_id,
    source: { wing: a.star_sector, room: a.deck },
    target: { wing: b.star_sector, room: b.deck },
    label: label ?? v?.label ?? `${a.deck} -> ${b.deck}`,
  });
}

/** The Subspace Conduits that end at a Deck, from either end. */
export async function listConduits(
  deckName: string,
  o: ConduitOptions = {},
): Promise<Conduit[]> {
  const d = resolveDeck(deckName, o);
  const v = (await callTool(
    "mempalace_list_tunnels",
    { wing: d.star_sector },
    o,
  )) as any;
  const all: any[] = Array.isArray(v) ? v : (v?.tunnels ?? []);
  return all
    .map(toConduit)
    .filter((c) => c.source.deck === d.deck || c.target.deck === d.deck);
}

/** Delete one Subspace Conduit by its id. */
export async function removeConduit(
  id: string,
  o: ConduitOptions = {},
): Promise<void> {
  if (id === "") throw new MemoryError("a Subspace Conduit id is needed");
  await callTool("mempalace_delete_tunnel", { tunnel_id: id }, o);
}
