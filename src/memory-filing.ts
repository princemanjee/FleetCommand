// Plan task 89: file each finished Task's report and each answered decision in Memory Alpha.
// An entry goes to its Planet's Star Sector (a MemPalace wing), on the Deck of its Space
// Station (a room), and carries its Log Channel in its text: a decision is an Engineering
// Spec and a report is a Captain's Log. A Task with no Space Station above it lands on the
// Planet's general Deck, and one with no Planet on the spacedock's general Star Sector.
// The hub (src/memory-alpha.ts) is the one writer, so entries are sent to it over HTTP as
// MCP tool calls (`mempalace_add_drawer`, `mempalace_search`); this module never touches the
// archive's files. Standard library only.

import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { optionTexts, type StoredOption } from "./decision-options.ts";
import { listSpacedocks } from "./fleet-home.ts";
import {
  isDesignatedHere,
  MemoryError,
  type MemoryOptions,
  nameFor,
  readRecord,
} from "./memory-alpha.ts";
import { findItem, type Plan, type PlanItem, readPlan } from "./plan-store.ts";
import { readSecret } from "./secret-store.ts";

export const LOG_CHANNELS = {
  report: "Captain's Log",
  decision: "Engineering Spec",
} as const;
export type EntryKind = keyof typeof LOG_CHANNELS;
export const GENERAL_DECK = "general";
/** The secret that holds the hub's token, when the hub has one. */
export const HUB_TOKEN_SECRET = "memory-alpha-token";

export interface Placement {
  starSector: string;
  deck: string;
  /** True when no Space Station was found above the item and the general Deck was used. */
  fallback: boolean;
}

function ancestors(plan: Plan, item: PlanItem): PlanItem[] {
  const chain: PlanItem[] = [];
  let cur: PlanItem | undefined = item;
  while (cur?.parent) {
    cur = plan.items.find((i) => i.id === cur?.parent);
    if (cur === undefined) break;
    chain.push(cur);
    if (chain.length > 16) break;
  }
  return chain;
}

/** Where an item of the plan is filed. `plan` and `item` may be undefined: general fallback. */
export function placeFor(
  spacedock: string,
  plan: Plan | undefined,
  itemId: string,
): Placement {
  let item: PlanItem | undefined;
  if (plan !== undefined) {
    try {
      item = findItem(plan, itemId);
    } catch {
      item = plan.items.find(
        (i) => i.id.toLowerCase() === itemId.toLowerCase(),
      );
    }
  }
  const chain =
    plan === undefined || item === undefined ? [] : ancestors(plan, item);
  const all = item === undefined ? chain : [item, ...chain];
  const planet = all.find((i) => i.level === "epic");
  const station = all.find((i) => i.level === "feature");
  const starSector = planet
    ? nameFor(spacedock, planet.id)
    : nameFor(spacedock, GENERAL_DECK);
  return station
    ? { starSector, deck: nameFor(spacedock, station.id), fallback: false }
    : { starSector, deck: `${starSector}-${GENERAL_DECK}`, fallback: true };
}

export interface Entry {
  kind: EntryKind;
  /** Stable key: filing the same entry twice stores it once. */
  key: string;
  title: string;
  body: string;
  /** The date shown on the entry, YYYY-MM-DD. */
  date: string;
  placement: Placement;
}

/** The text stored in the archive. */
export function entryText(e: Entry): string {
  return [
    `${LOG_CHANNELS[e.kind]}: ${e.title}`,
    `Log Channel: ${LOG_CHANNELS[e.kind]}`,
    `Star Sector: ${e.placement.starSector}`,
    `Deck: ${e.placement.deck}`,
    `Date: ${e.date}`,
    `Entry: ${e.key}`,
    "",
    e.body,
  ].join("\n");
}

export function reportEntry(
  placement: Placement,
  task: string,
  lines: readonly string[],
  date: string,
  title?: string,
): Entry {
  return {
    kind: "report",
    key: `report:${task}`,
    title: title ?? `Report for ${task}`,
    body: lines.join("\n"),
    date,
    placement,
  };
}

export function decisionEntry(
  placement: Placement,
  id: string,
  hold: { prompt: string; reasons: string; options: StoredOption[] },
  answer: { option: string; words: string; at: string; by?: string },
): Entry {
  return {
    kind: "decision",
    key: `decision:${id}`,
    title: `Decision ${id}`,
    date: answer.at.slice(0, 10),
    placement,
    body: [
      `Question: ${hold.prompt}`,
      `Options: ${optionTexts(hold.options).join("; ")}`,
      `Recommendation: ${hold.reasons}`,
      `Answer: ${answer.option}`,
      ...(answer.by === "first-mate"
        ? [
            `Answered by: the First Mate`,
            `The First Mate's words: ${answer.words}`,
          ]
        : answer.by === "proof"
          ? [
              `Answered by: a proof window (not the Fleet Admiral)`,
              `The proof's words: ${answer.words}`,
            ]
          : [
              ...(answer.by === "fleet-admiral"
                ? ["Answered by: the Fleet Admiral"]
                : []),
              `The Fleet Admiral's words: ${answer.words}`,
            ]),
      `Answered on: ${answer.at.slice(0, 10)}`,
    ].join("\n"),
  };
}

export interface HubTarget {
  address: string;
  token?: string;
}

export interface FilingOptions extends MemoryOptions {
  fetchFn?: typeof fetch;
  /** Test seam for the hub token; defaults to the secret store. */
  token?: string;
  timeoutMs?: number;
}

/** The hub's address from this Sector, and its token when one is stored. */
export async function hubTarget(o: FilingOptions = {}): Promise<HubTarget> {
  const hub = readRecord(o).hub;
  if (hub === undefined)
    throw new MemoryError(
      "Memory Alpha has no hub recorded; run fleetctl memory hub start on the designated Sector",
    );
  const address = isDesignatedHere(o)
    ? hub.address
    : (hub.public_address ?? hub.address);
  let token = o.token;
  if (token === undefined) {
    try {
      token = await readSecret(HUB_TOKEN_SECRET, o);
    } catch {
      token = undefined;
    }
  }
  return { address, ...(token === undefined ? {} : { token }) };
}

let rpcId = 0;

async function callTool(
  target: HubTarget,
  name: string,
  args: Record<string, unknown>,
  o: FilingOptions,
): Promise<string> {
  const f = o.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await f(`${target.address.replace(/\/+$/, "")}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(target.token === undefined
          ? {}
          : { authorization: `Bearer ${target.token}` }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 10000),
    });
  } catch (e) {
    throw new MemoryError(
      `Memory Alpha hub at ${target.address} did not answer: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!res.ok)
    throw new MemoryError(
      `Memory Alpha hub at ${target.address} refused ${name}: HTTP ${res.status}`,
    );
  const body = (await res.json()) as {
    result?: { content?: { text?: string }[]; isError?: boolean };
    error?: { message?: string };
  };
  if (body.error !== undefined || body.result?.isError === true)
    throw new MemoryError(
      `Memory Alpha hub failed ${name}: ${body.error?.message ?? body.result?.content?.[0]?.text ?? "error"}`,
    );
  return (body.result?.content ?? []).map((c) => c.text ?? "").join("\n");
}

/** Search one Star Sector for a phrase; resolves with the text of what the hub returned. */
export async function searchStarSector(
  starSector: string,
  phrase: string,
  o: FilingOptions = {},
): Promise<string> {
  const target = await hubTarget(o);
  return callTool(
    target,
    "mempalace_search",
    { query: phrase, wing: starSector },
    o,
  );
}

/** File an entry; resolves false when the Star Sector already holds that key. */
export async function fileEntry(
  e: Entry,
  o: FilingOptions = {},
): Promise<boolean> {
  const target = await hubTarget(o);
  const seen = await callTool(
    target,
    "mempalace_search",
    { query: e.key, wing: e.placement.starSector },
    o,
  );
  if (seen.includes(`Entry: ${e.key}`)) return false;
  await callTool(
    target,
    "mempalace_add_drawer",
    {
      wing: e.placement.starSector,
      room: e.placement.deck,
      content: entryText(e),
      added_by: "fleetctl",
    },
    o,
  );
  return true;
}

/** The registered name of the spacedock whose repository root is `root`. */
export function spacedockNameOf(root: string, o: MemoryOptions = {}): string {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const want = real(root);
  const hit = listSpacedocks(o).find((s) => real(s.path) === want);
  return hit?.name ?? basename(root);
}

export type FilingResult = "filed" | "already" | "skipped";

function hasHub(o: MemoryOptions): boolean {
  return readRecord(o).hub !== undefined;
}

/**
 * File a finished Task's report as a Captain's Log. Skipped, silently, when this fleet has no
 * Memory Alpha hub recorded; a hub that fails is an error for the caller to turn into a warning.
 */
export async function fileTaskReport(
  root: string,
  task: string,
  reports: readonly { ts: string; state: string; line: string }[],
  o: FilingOptions & { plan?: Plan } = {},
): Promise<FilingResult> {
  if (!hasHub(o) || reports.length === 0) return "skipped";
  const sd = spacedockNameOf(root, o);
  const last = reports[reports.length - 1] as { ts: string };
  const entry = reportEntry(
    placeFor(sd, o.plan, task),
    task,
    reports.map((r) => `${r.ts.slice(0, 10)} ${r.state}: ${r.line}`),
    last.ts.slice(0, 10),
  );
  return (await fileEntry(entry, o)) ? "filed" : "already";
}

/** File an answered decision (a held Task of the plan) as an Engineering Spec. */
export async function fileDecision(
  root: string,
  plan: Plan,
  id: string,
  o: FilingOptions = {},
): Promise<FilingResult> {
  const item = findItem(plan, id);
  const hold = item.hold;
  if (hold === undefined || hold.answer === undefined)
    throw new MemoryError(`${id} is not an answered decision`);
  if (!hasHub(o)) return "skipped";
  const sd = spacedockNameOf(root, o);
  return (await fileEntry(
    decisionEntry(placeFor(sd, plan, id), id, hold, hold.answer),
    o,
  ))
    ? "filed"
    : "already";
}

/** The `fileReport` step of a teardown: reads the plan and files the Task's reports. */
export function reportFiler(
  o: FilingOptions = {},
): (info: {
  root: string;
  task: string;
  reports: { ts: string; state: string; line: string }[];
}) => Promise<void> {
  return async ({ root, task, reports }) => {
    await fileTaskReport(root, task, reports, {
      ...o,
      plan: readPlan(root, { home: o.home }),
    });
  };
}

/**
 * File a command-guard refusal (`guard.refused`) as a Captain's Log entry under the Task's
 * place. Skipped when this fleet has no Memory Alpha hub; the caller turns an error into nothing.
 */
export async function fileGuardRefusal(
  root: string,
  info: {
    task: string;
    id: string;
    rule: string;
    reason: string;
    command: string;
  },
  o: FilingOptions & { plan?: Plan } = {},
): Promise<FilingResult> {
  if (!hasHub(o)) return "skipped";
  const sd = spacedockNameOf(root, o);
  const entry = reportEntry(
    placeFor(sd, o.plan ?? readPlan(root, { home: o.home }), info.task),
    info.task,
    [
      `guard.refused: ${info.rule}: ${info.reason}`,
      `command: ${info.command.slice(0, 300)}`,
    ],
    new Date().toISOString().slice(0, 10),
    `Command guard refused a command in ${info.task}`,
  );
  entry.key = `guard:${info.task}:${info.id || Date.now()}`;
  return (await fileEntry(entry, o)) ? "filed" : "already";
}
