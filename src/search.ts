// `fleetctl search` (task P19.SS2.SH1.T1, ticket 28): one search across the plan, the Commanders'
// reports, held decisions, the ledger's other kinds, MemPalace (Memory Alpha) and Hindsight recall,
// ranked together and labelled by source. A remote source that cannot be reached is skipped with a
// note, never an error. Every read here is read-only: the plan file is read straight from disk (not
// through `readPlan`, which may take in the shared plan) and the ledger with `readLedger`.
import { existsSync, readFileSync } from "node:fs";
import { optionTexts } from "./decision-options.ts";
import { getFleetHome } from "./fleet-home.ts";
import {
  type HindsightOptions,
  type HindsightRecallResult,
  isHindsightEnabled,
  recallFromHindsight,
} from "./hindsight.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { SAY_KIND } from "./mailbox.ts";
import { type RemoteOptions, searchMemory } from "./memory-remote.ts";
import { findInPastChats, type PastChatOptions } from "./past-chats.ts";
import type { Platform } from "./paths.ts";
import { type Plan, type PlanItem, planPath } from "./plan-store.ts";
import { REPORT_KIND } from "./report.ts";
import { redactSecrets } from "./secrets-check.ts";
import { tokenize } from "./team-memory.ts";

export const SEARCH_SOURCES = [
  "plan",
  "report",
  "decision",
  "ledger",
  "mempalace",
  "hindsight",
  "mailbox",
  "chat",
] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

export interface SearchHit {
  source: SearchSource;
  /** The record id: a plan item id, a ledger record id, a MemPalace drawer or a Hindsight memory id. */
  id: string;
  /** A short label: the item title, the report's Berth and state, the ledger kind, the drawer's wing/room. */
  title: string;
  /** The matched text, cut to one line. */
  text: string;
  /** 0..1, higher is better; comparable across sources. */
  score: number;
  ts?: string;
}

export interface SearchResult {
  query: string;
  hits: SearchHit[];
  /** One line per source that was skipped or failed, e.g. `Hindsight skipped: not reachable (...)`. */
  notes: string[];
  /** The sources that were searched and answered (a remote one with no match is still listed). */
  searched: SearchSource[];
}

export interface SearchOptions {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  /** Most hits returned (default 20). */
  limit?: number;
  /** Only these sources (default all). */
  sources?: readonly SearchSource[];
  /** Time limit for each remote source (default 20 s). */
  remoteTimeoutMs?: number;
  /** Test seams for the remote sources. */
  memPalaceSearch?: (query: string, limit: number) => Promise<unknown>;
  hindsightRecall?: (
    query: string,
  ) => Promise<{ results: HindsightRecallResult[] }>;
  hindsight?: HindsightOptions;
  /** How to reach MemPalace (Memory Alpha); default: this fleet's route. */
  memPalace?: RemoteOptions;
  /** Where the past chats are (task P15.SS3.SH1.T3); default: this Sector's Claude Code transcripts. */
  pastChats?: PastChatOptions;
}

const SNIPPET_DEFAULT = 160;

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** A past chat's hit shows more: its one best line is the fact the Director may need. */
const CHAT_SNIPPET = 400;

/** The part of `text` around the first matched term, cut to one line. */
export function snippet(
  text: string,
  terms: readonly string[],
  SNIPPET = SNIPPET_DEFAULT,
): string {
  const flat = oneLine(text);
  if (flat.length <= SNIPPET) return flat;
  const low = flat.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = low.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const start = Math.max(
    0,
    Math.min(at < 0 ? 0 : at - 40, flat.length - SNIPPET),
  );
  return `${start > 0 ? "..." : ""}${flat.slice(start, start + SNIPPET)}${start + SNIPPET < flat.length ? "..." : ""}`;
}

interface Field {
  text: string;
  /** How much a match here counts: a title outweighs a description. */
  weight: number;
}

/**
 * Score fields against the query terms: each term found (as the start of a word) in a field adds that
 * field's weight, counted once per term at its best field; the whole phrase found verbatim adds a
 * bonus. 0 means no term matched. The result is scaled to 0..1.
 */
export function scoreFields(
  fields: readonly Field[],
  terms: readonly string[],
  phrase: string,
): number {
  if (terms.length === 0) return 0;
  const words = fields.map((f) => tokenize(f.text));
  let total = 0;
  for (const t of terms) {
    let best = 0;
    fields.forEach((f, i) => {
      if ((words[i] as string[]).some((w) => w.startsWith(t)))
        best = Math.max(best, f.weight);
    });
    total += best;
  }
  if (total === 0) return 0;
  const maxWeight = Math.max(...fields.map((f) => f.weight));
  let s = total / (terms.length * maxWeight);
  const p = phrase.trim().toLowerCase();
  if (terms.length > 1 && fields.some((f) => f.text.toLowerCase().includes(p)))
    s += 0.25;
  return Math.min(1, s * 0.8 + 0.1);
}

function readPlanFile(root: string, o: SearchOptions): Plan | undefined {
  const file = planPath(root, { platform: o.platform, home: o.home });
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Plan;
  } catch {
    return undefined;
  }
}

function holdTexts(item: PlanItem): string {
  const h = item.hold;
  if (h === undefined) return "";
  return [
    h.prompt,
    ...optionTexts(h.options),
    h.reasons,
    h.answer?.words ?? "",
    ...(h.answer?.chosen ?? []),
  ].join(" \n ");
}

/** Plan items and held decisions matching the query. */
export function searchPlan(plan: Plan, query: string): SearchHit[] {
  const terms = tokenize(query);
  const hits: SearchHit[] = [];
  for (const item of plan.items) {
    const isDecision = item.hold !== undefined;
    const fields: Field[] = [
      { text: item.title, weight: 3 },
      { text: item.desc ?? "", weight: 1 },
      { text: (item.notes ?? []).map((n) => n.text).join(" \n "), weight: 1 },
      { text: item.blocked_reason ?? "", weight: 1 },
    ];
    if (isDecision) fields.push({ text: holdTexts(item), weight: 2 });
    const score = scoreFields(fields, terms, query);
    if (score === 0) continue;
    const label = isDecision
      ? `${item.title} (${item.hold?.state})`
      : `${item.title} [${item.status}]`;
    const body = isDecision
      ? holdTexts(item)
      : [item.desc ?? "", ...(item.notes ?? []).map((n) => n.text)].join(" ");
    hits.push({
      source: isDecision ? "decision" : "plan",
      id: item.id,
      title: label,
      text: snippet(body === "" ? item.title : body, terms),
      score,
      ...(item.created === undefined ? {} : { ts: item.created }),
    });
  }
  return hits;
}

/** Every string inside a ledger record's data, flattened for matching. */
function dataText(v: unknown, depth = 0): string {
  if (depth > 4) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => dataText(x, depth + 1)).join(" ");
  if (v !== null && typeof v === "object")
    return Object.values(v as Record<string, unknown>)
      .map((x) => dataText(x, depth + 1))
      .join(" ");
  return "";
}

/** Reports (`ship.report`) and every other ledger kind matching the query. */
export function searchLedger(file: string, query: string): SearchHit[] {
  if (!existsSync(file)) return [];
  const terms = tokenize(query);
  const hits: SearchHit[] = [];
  for (const r of readLedger(file).records) {
    const d = r.data ?? {};
    if (r.kind === REPORT_KIND) {
      const line = typeof d.line === "string" ? d.line : "";
      const score = scoreFields(
        [
          { text: line, weight: 3 },
          { text: `${r.actor ?? ""} ${String(d.key ?? "")}`, weight: 1 },
        ],
        terms,
        query,
      );
      if (score === 0) continue;
      hits.push({
        source: "report",
        id: r.id,
        title: `${r.actor ?? "?"} ${String(d.state ?? "")}`.trim(),
        text: snippet(line, terms),
        score,
        ts: r.ts,
      });
      continue;
    }
    if (r.kind === SAY_KIND) {
      // The team chat (task P15.SS3.SH1.T3): a message between the owner and the agents.
      const text = redactSecrets(typeof d.text === "string" ? d.text : "");
      const from = typeof d.from === "string" ? d.from : (r.actor ?? "?");
      const to = typeof d.to === "string" ? d.to : "?";
      const score = scoreFields(
        [
          { text, weight: 3 },
          { text: `${from} ${to}`, weight: 1 },
        ],
        terms,
        query,
      );
      if (score === 0) continue;
      hits.push({
        source: "mailbox",
        id: r.id,
        title: `team chat ${from} -> ${to}`,
        text: snippet(text, terms),
        score,
        ts: r.ts,
      });
      continue;
    }
    const body = dataText(d);
    const score = scoreFields(
      [
        { text: body, weight: 2 },
        { text: `${r.kind} ${r.actor ?? ""}`, weight: 1 },
      ],
      terms,
      query,
    );
    if (score === 0) continue;
    hits.push({
      source: "ledger",
      id: r.id,
      title: r.kind,
      text: snippet(body === "" ? r.kind : body, terms),
      // A plain ledger record ranks just below a report of the same strength.
      score: score * 0.9,
      ts: r.ts,
    });
  }
  return hits;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** MemPalace's `mempalace_search` answer as hits (its `results`, or a plain text answer). */
export function memPalaceHits(answer: unknown, query: string): SearchHit[] {
  const terms = tokenize(query);
  const list: unknown[] = Array.isArray(answer)
    ? answer
    : answer !== null &&
        typeof answer === "object" &&
        Array.isArray((answer as { results?: unknown }).results)
      ? (answer as { results: unknown[] }).results
      : [];
  return list.flatMap((x, i): SearchHit[] => {
    if (x === null || typeof x !== "object") return [];
    const r = x as Record<string, unknown>;
    const text = str(r.text) ?? str(r.content) ?? str(r.document) ?? "";
    if (text === "") return [];
    const wing = str(r.wing) ?? "?";
    const room = str(r.room) ?? "?";
    const entry = /^Entry: (.+)$/m.exec(text)?.[1]?.trim();
    const id =
      str(r.drawer_id) ??
      str(r.id) ??
      str(r.source_file) ??
      entry ??
      `${wing}/${room}#${i + 1}`;
    const sim =
      typeof r.similarity === "number"
        ? r.similarity
        : typeof r.score === "number"
          ? r.score
          : undefined;
    const lexical = scoreFields([{ text, weight: 1 }], terms, query);
    const score =
      sim !== undefined
        ? Math.max(0, Math.min(1, sim)) * 0.6 + lexical * 0.4
        : Math.max(lexical, 0.5 - i * 0.03);
    return [
      {
        source: "mempalace",
        id,
        title: `${wing}/${room}`,
        text: snippet(text, terms),
        score,
      },
    ];
  });
}

/** Hindsight recall results as hits, in the order Hindsight ranked them. */
export function hindsightHits(
  results: readonly HindsightRecallResult[],
  query: string,
): SearchHit[] {
  const terms = tokenize(query);
  return results.map((r, i) => {
    const lexical = scoreFields([{ text: r.text, weight: 1 }], terms, query);
    return {
      source: "hindsight" as const,
      id: r.document_id ?? r.id,
      title: r.context ?? r.type ?? "memory",
      text: snippet(r.text, terms),
      score: Math.max(lexical, 0.55 - i * 0.03),
      ...(r.mentioned_at ? { ts: r.mentioned_at } : {}),
    };
  });
}

function reason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return oneLine(m).slice(0, 200);
}

async function inTime<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, rej) => {
        t = setTimeout(
          () =>
            rej(
              new Error(
                `${what} did not answer within ${Math.round(ms / 1000)} s`,
              ),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    if (t !== undefined) clearTimeout(t);
  }
}

/** Search every source and rank the hits together. */
export async function search(
  root: string | undefined,
  query: string,
  o: SearchOptions = {},
): Promise<SearchResult> {
  const env = o.env ?? process.env;
  const want = new Set<SearchSource>(o.sources ?? SEARCH_SOURCES);
  const limit = o.limit ?? 20;
  const timeoutMs = o.remoteTimeoutMs ?? 20_000;
  const notes: string[] = [];
  const searched = new Set<SearchSource>();
  const hits: SearchHit[] = [];

  if (root !== undefined) {
    for (const s of [
      "plan",
      "decision",
      "report",
      "ledger",
      "mailbox",
    ] as const)
      if (want.has(s)) searched.add(s);
    if (want.has("plan") || want.has("decision")) {
      const plan = readPlanFile(root, o);
      if (plan === undefined) notes.push("plan: this project has no plan yet");
      else
        hits.push(...searchPlan(plan, query).filter((h) => want.has(h.source)));
    }
    if (want.has("report") || want.has("ledger") || want.has("mailbox"))
      hits.push(
        ...searchLedger(
          ledgerPath(root, { platform: o.platform, home: o.home }),
          query,
        ).filter((h) => want.has(h.source)),
      );
  } else if (
    want.has("plan") ||
    want.has("decision") ||
    want.has("report") ||
    want.has("ledger") ||
    want.has("mailbox")
  )
    notes.push(
      "plan, reports, decisions, ledger and team chat: not inside a project",
    );

  if (want.has("chat")) {
    // Past chats (task P15.SS3.SH1.T3): this project's First Mate and Commander transcripts on this
    // Sector, read as data with secrets removed.
    // FLEETCTL_NO_PAST_CHATS=1 (set for every test) leaves them out without a note.
    if (!(env.FLEETCTL_NO_PAST_CHATS === "1" && o.pastChats === undefined)) {
      let fleetHome: string | undefined;
      try {
        fleetHome = getFleetHome({
          platform: o.platform,
          home: o.home,
          env,
        });
      } catch {
        fleetHome = undefined;
      }
      try {
        const terms = tokenize(query);
        const lines = findInPastChats(query, {
          home: o.home,
          env,
          ...(root === undefined ? {} : { root }),
          ...(fleetHome === undefined ? {} : { fleetHome }),
          ...(o.pastChats ?? {}),
        });
        searched.add("chat");
        for (const l of lines) {
          // The words found together in one line count more than words scattered through a long message.
          const score = scoreFields(
            [
              { text: l.best, weight: 2 },
              { text: l.text, weight: 1 },
            ],
            terms,
            query,
          );
          if (score === 0) continue;
          hits.push({
            source: "chat",
            id: l.id,
            title: `${l.where} ${l.role}${l.ts === undefined ? "" : ` ${l.ts.slice(0, 16)}`}`,
            text: snippet(l.best, terms, CHAT_SNIPPET),
            // A chat line ranks just below a record of the same strength.
            score: score * 0.85,
            ...(l.ts === undefined ? {} : { ts: l.ts }),
          });
        }
      } catch (e) {
        notes.push(`past chats skipped: ${reason(e)}`);
      }
    }
  }

  const remote: Promise<void>[] = [];
  if (want.has("mempalace")) {
    const run =
      o.memPalaceSearch ??
      ((q: string, n: number) =>
        searchMemory(q, { ...(o.memPalace ?? {}), limit: n, env, timeoutMs }));
    if (
      o.memPalaceSearch === undefined &&
      o.memPalace === undefined &&
      env.FLEETCTL_NO_PALACE === "1"
    )
      notes.push("MemPalace skipped: turned off (FLEETCTL_NO_PALACE=1)");
    else
      remote.push(
        inTime(
          run(query, Math.max(5, Math.min(limit, 20))),
          timeoutMs,
          "MemPalace",
        )
          .then((a) => {
            searched.add("mempalace");
            hits.push(...memPalaceHits(a, query));
          })
          .catch((e) => {
            notes.push(`MemPalace skipped: ${reason(e)}`);
          }),
      );
  }
  if (want.has("hindsight")) {
    const hopts: HindsightOptions = { ...(o.hindsight ?? {}), env };
    if (o.hindsightRecall === undefined && !isHindsightEnabled(hopts))
      notes.push("Hindsight skipped: turned off for this fleet");
    else {
      const run =
        o.hindsightRecall ??
        ((q: string) =>
          recallFromHindsight(q, { ...hopts, budget: "low", timeoutMs }));
      remote.push(
        inTime(run(query), timeoutMs, "Hindsight")
          .then((a) => {
            searched.add("hindsight");
            hits.push(...hindsightHits(a.results, query));
          })
          .catch((e) => {
            notes.push(`Hindsight skipped: ${reason(e)}`);
          }),
      );
    }
  }
  await Promise.all(remote);

  hits.sort(
    (a, b) =>
      b.score - a.score ||
      (b.ts ?? "").localeCompare(a.ts ?? "") ||
      a.id.localeCompare(b.id),
  );
  return {
    query,
    hits: hits.slice(0, limit),
    notes,
    searched: SEARCH_SOURCES.filter((s) => searched.has(s)),
  };
}

/** One line per hit: `[source] id  title: text`. */
export function renderHit(h: SearchHit): string {
  return `[${h.source}] ${h.id}  ${h.title}: ${h.text}`;
}
