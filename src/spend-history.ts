// Spend history (P8.SS1.SH1.T47): money spent since the first record, as an estimate. Two kinds
// of source: this machine's Claude Code and Codex session logs (the same estimate as Spent today),
// and the AI histories filed in MemPalace, read once (read only) and cached in the fleet home, so
// the screens never search MemPalace. Per MemPalace wing: where the files it was filed from are
// Claude Code logs, their token counts are used (a session already in this machine's logs is not
// counted twice); where it holds only text, tokens are estimated from the text length and priced
// at the service's model list price; local models cost nothing.
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { type FleetHomeOptions, getFleetHome } from "./fleet-home.ts";
import { readMemPalaceSettings } from "./memory-alpha.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  claudeLogDir,
  claudeSessionIds,
  readClaudeLogFile,
} from "./session-logs.ts";
import { buildUsage, isUnder, priceFor, rowCost } from "./usage.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const HISTORY_CACHE_VERSION = 2;
/** The MemPalace part is read again after this long, or with `--refresh`. */
export const HISTORY_MAX_AGE_MS = 7 * 86_400_000;
/** Characters per token for text with no counts (the usual rule of thumb for English). */
export const CHARS_PER_TOKEN = 4;

export type HistoryMethod =
  | "session-logs"
  | "log-tokens"
  | "text-estimate"
  | "local"
  | "free"
  | "duplicate";

export interface HistorySource {
  /** `session-logs:claude`, `session-logs:codex`, or the MemPalace wing name. */
  id: string;
  label: string;
  /** First and last day it holds (YYYY-MM-DD); null when its files carry no date. */
  since: string | null;
  until: string | null;
  tokens: number;
  cost_usd: number;
  method: HistoryMethod;
  /** How the number was worked out, in words. */
  how: string;
  /** How it was priced and what the service really bills. */
  priced: string;
  /** Whether it is in the total (a duplicate is listed, not counted). */
  counted: boolean;
  drawers?: number;
  files?: number;
}

export interface SpendHistory {
  /** First day of any counted source. */
  since: string | null;
  until: string;
  total: { tokens: number; cost_usd: number };
  estimate: true;
  sources: HistorySource[];
  /** When the MemPalace part was read; null when there is no palace. */
  palace_read_at: string | null;
  palace: string | null;
  /** Why MemPalace is not in it, when it is not. */
  palace_note?: string;
}

interface Rate {
  model: string;
  input: number;
  output: number;
}

/** List prices, dollars per million tokens, for text with no counts; matched in order. */
const TEXT_RATES: { match: RegExp; rate: Rate }[] = [
  {
    match: /gpt-4o-mini/,
    rate: { model: "gpt-4o-mini", input: 0.15, output: 0.6 },
  },
  { match: /gpt-4o|gpt-4/, rate: { model: "gpt-4o", input: 2.5, output: 10 } },
  {
    match: /davinci|gpt-3/,
    rate: { model: "gpt-3.5", input: 0.5, output: 1.5 },
  },
  {
    match: /gemini-3|3 pro/,
    rate: { model: "gemini-3-pro", input: 2, output: 12 },
  },
  {
    match: /gemini.*flash/,
    rate: { model: "gemini-2.5-flash", input: 0.3, output: 2.5 },
  },
  {
    match: /gemini/,
    rate: { model: "gemini-2.5-pro", input: 1.25, output: 10 },
  },
  { match: /grok/, rate: { model: "grok-4", input: 3, output: 15 } },
  {
    match: /sonar|perplexity/,
    rate: { model: "sonar-pro", input: 3, output: 15 },
  },
];

/** The list price for a model name, or undefined when neither table knows it. */
export function textRate(model: string): Rate | undefined {
  const m = model.toLowerCase();
  const t = TEXT_RATES.find((r) => r.match.test(m));
  if (t !== undefined) return t.rate;
  const p = priceFor(m);
  return p === undefined
    ? undefined
    : { model: m, input: p.input, output: p.output };
}

interface WingRule {
  label: string;
  kind: "claude-logs" | "text" | "local" | "free";
  /** The model priced when a file names none (text wings). */
  model?: string;
  /** What the service bills, said plainly. */
  billing: string;
}

/** The MemPalace wings that hold AI history, and how each is counted. */
export const HISTORY_WINGS: Record<string, WingRule> = {
  claude_code: {
    label: "Claude Code (MemPalace copy)",
    kind: "claude-logs",
    billing: "Claude subscription; priced at Anthropic API list price",
  },
  claude_code_2026q1: {
    label: "Claude Code, old profile",
    kind: "claude-logs",
    billing: "Claude subscription; priced at Anthropic API list price",
  },
  claude_cowork: {
    label: "Claude Cowork",
    kind: "claude-logs",
    billing: "Claude subscription; priced at Anthropic API list price",
  },
  claude_ai: {
    label: "Claude.ai chat",
    kind: "text",
    model: "claude-sonnet",
    billing:
      "Claude subscription, no per-token bill; priced at Claude Sonnet API list price",
  },
  chatgpt: {
    label: "ChatGPT",
    kind: "text",
    model: "gpt-4o",
    billing:
      "ChatGPT subscription, no per-token bill; priced at the OpenAI API list price of the model each chat used (gpt-4o when none)",
  },
  gemini_cli: {
    label: "Gemini CLI",
    kind: "text",
    model: "gemini-2.5-flash",
    billing:
      "Gemini CLI on a Google account (free tier); priced at Gemini API list price",
  },
  gemini_workspace: {
    label: "Gemini in Workspace",
    kind: "text",
    model: "gemini-2.5-pro",
    billing:
      "Google Workspace subscription, no per-token bill; priced at Gemini 2.5 Pro API list price",
  },
  antigravity: {
    label: "Antigravity",
    kind: "text",
    model: "gemini-3-pro",
    billing:
      "Antigravity (free preview); priced at Gemini 3 Pro API list price",
  },
  perplexity: {
    label: "Perplexity",
    kind: "text",
    model: "sonar-pro",
    billing:
      "Perplexity subscription, no per-token bill; priced at Sonar Pro API list price",
  },
  grok: {
    label: "Grok",
    kind: "text",
    model: "grok-4",
    billing:
      "Grok subscription, no per-token bill; priced at Grok 4 API list price",
  },
  lmarena: {
    label: "LMArena",
    kind: "text",
    model: "claude-sonnet",
    billing:
      "LMArena is free to use; priced at the API list price of the first model each chat names",
  },
  vscode: {
    label: "VS Code chat (Copilot, Gemini Code Assist)",
    kind: "text",
    model: "gpt-5-mini",
    billing:
      "Copilot / Code Assist plans, no per-token bill; priced at the named model's API list price",
  },
  trae: {
    label: "Trae",
    kind: "text",
    model: "claude-sonnet",
    billing: "Trae IDE (free plan); priced at Claude Sonnet API list price",
  },
  lmstudio: {
    label: "LM Studio",
    kind: "local",
    billing: "local model on own hardware: $0",
  },
  jan: {
    label: "Jan",
    kind: "local",
    billing: "local model on own hardware: $0",
  },
  open_webui: {
    label: "Open WebUI",
    kind: "local",
    billing: "local model on own hardware: $0",
  },
  pi: {
    label: "Pi agent",
    kind: "free",
    billing: "routed to a free model: $0",
  },
};

/** What one source file contributed to a wing. */
export interface PalaceFile {
  file: string;
  drawers: number;
  /** Characters in lines the transcript marks as the person's ("> ..."), and the rest. */
  inChars: number;
  outChars: number;
  /** The start of the file's first chunk (headers carry the service, model and start date). */
  head: string;
}

/** Read every drawer of `wings` from a MemPalace (Chroma) database, read only, grouped by file. */
export function readPalaceFiles(
  dbFile: string,
  wings: readonly string[],
): Record<string, PalaceFile[]> {
  const db = new Database(dbFile, { readonly: true });
  try {
    const seg = db
      .prepare(
        "SELECT s.id AS id FROM segments s JOIN collections c ON c.id = s.collection WHERE c.name = 'mempalace_drawers' AND s.scope = 'METADATA'",
      )
      .get() as { id: string } | null;
    if (seg === null) throw new Error("no mempalace_drawers collection");
    const q = db.prepare(
      `SELECT f.string_value AS file, d.string_value AS doc, c.int_value AS chunk
       FROM embedding_metadata m
       JOIN embeddings e ON e.id = m.id AND e.segment_id = ?1
       LEFT JOIN embedding_metadata f ON f.id = m.id AND f.key = 'source_file'
       LEFT JOIN embedding_metadata d ON d.id = m.id AND d.key = 'chroma:document'
       LEFT JOIN embedding_metadata c ON c.id = m.id AND c.key = 'chunk_index'
       WHERE m.key = 'wing' AND m.string_value = ?2`,
    );
    const out: Record<string, PalaceFile[]> = {};
    for (const w of wings) {
      const files = new Map<string, PalaceFile & { chunk: number }>();
      for (const r of q.iterate(seg.id, w) as Iterable<{
        file: string | null;
        doc: string | null;
        chunk: number | null;
      }>) {
        const name = r.file ?? "";
        let f = files.get(name);
        if (f === undefined) {
          f = {
            file: name,
            drawers: 0,
            inChars: 0,
            outChars: 0,
            head: "",
            chunk: Number.POSITIVE_INFINITY,
          };
          files.set(name, f);
        }
        f.drawers += 1;
        const doc = r.doc ?? "";
        for (const line of doc.split("\n")) {
          if (line.startsWith("> ")) f.inChars += line.length + 1;
          else f.outChars += line.length + 1;
        }
        const chunk = r.chunk ?? 0;
        if (chunk < f.chunk) {
          f.chunk = chunk;
          f.head = doc.slice(0, 1200);
        }
      }
      out[w] = [...files.values()].map(({ chunk: _c, ...f }) => f);
    }
    q.finalize();
    return out;
  } finally {
    // Release the file at once (Windows keeps it locked while a statement is open).
    db.close(true);
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const sane = (d: string, today: string): boolean =>
  DAY_RE.test(d) && d >= "2015-01-01" && d <= today;
const dayOfMs = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Files larger than this are not opened for their dates (the header and name are used). */
const SCAN_LIMIT = 512 * 1024 * 1024;

/** The days a file holds: from its header, its name, or the dates in it. */
export function fileDays(f: PalaceFile, today: string): string[] {
  const days = new Set<string>();
  const add = (d: string | undefined) => {
    if (d !== undefined && sane(d, today)) days.add(d);
  };
  for (const m of f.head.matchAll(
    /^(?:Started|Last updated): *(\d{4}-\d{2}-\d{2})/gm,
  ))
    add(m[1]);
  for (const m of f.head.matchAll(
    /"(?:createdAt|userLastMessagedAt)": *(\d{13})/g,
  ))
    add(dayOfMs(Number(m[1])));
  const base = f.file.split(/[\\/]/).pop() ?? "";
  add(/^(\d{4}-\d{2}-\d{2})[_T]/.exec(base)?.[1]);
  if (days.size > 0) return [...days];
  let size = 0;
  try {
    size = statSync(f.file).size;
  } catch {
    return [];
  }
  if (size > SCAN_LIMIT) return [];
  let text = "";
  try {
    text = readFileSync(f.file, "utf8");
  } catch {
    return [];
  }
  for (const m of text.matchAll(
    /"(?:created_at|timestamp|createdAt)": *"(\d{4}-\d{2}-\d{2})/g,
  ))
    add(m[1]);
  for (const m of text.matchAll(/"create_time": *(\d{10})(?:\.\d+)?/g))
    add(dayOfMs(Number(m[1]) * 1000));
  for (const m of text.matchAll(/"(?:createdAt|created_at)": *(\d{13})/g))
    add(dayOfMs(Number(m[1])));
  return [...days];
}

/** The model a file's header names (the first one of a side-by-side), if any. */
export function headModel(head: string): string | undefined {
  const m = /^Models?: *([^\n,•]+)/m.exec(head);
  return m?.[1]?.trim() || undefined;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

function range(days: Iterable<string>): {
  since: string | null;
  until: string | null;
} {
  let since: string | null = null;
  let until: string | null = null;
  for (const d of days) {
    if (since === null || d < since) since = d;
    if (until === null || d > until) until = d;
  }
  return { since, until };
}

export interface HistoryOptions extends FleetHomeOptions {
  /** The Chroma database of MemPalace; default from MemPalace's own settings. */
  palaceFile?: string;
  /** Read MemPalace again even when the cache is fresh. */
  refresh?: boolean;
  now?: Date;
  /** Override the Claude Code log folder (tests). */
  claudeDir?: string;
  codexDir?: string;
  /** Override the session-log cache file (tests). */
  usageCacheFile?: string;
}

/** Count one MemPalace wing. `sessionIds` are the sessions already in this machine's logs. */
export function wingSource(
  wing: string,
  files: readonly PalaceFile[],
  o: {
    today: string;
    sessionIds: Set<string>;
    logDir: string;
    platform?: Platform;
  },
): HistorySource {
  const rule = HISTORY_WINGS[wing] ?? {
    label: wing,
    kind: "text" as const,
    model: "claude-sonnet",
    billing: "priced at Claude Sonnet API list price",
  };
  const drawers = files.reduce((n, f) => n + f.drawers, 0);
  const base = {
    id: wing,
    label: rule.label,
    drawers,
    files: files.length,
  };
  if (rule.kind === "claude-logs") {
    const days: string[] = [];
    let tokens = 0;
    let cost = 0;
    let unpricedTokens = 0;
    const unpriced = new Set<string>();
    let dup = 0;
    let other = 0;
    let read = 0;
    const seen = new Set<string>();
    for (const f of files) {
      if (!/\.jsonl$/i.test(f.file)) continue;
      const id = (f.file.split(/[\\/]/).pop() ?? "").replace(/\.jsonl$/i, "");
      if (
        isUnder(f.file, o.logDir, o.platform) ||
        o.sessionIds.has(id) ||
        seen.has(id)
      ) {
        dup++;
        continue;
      }
      // Another machine's live Claude Code logs, reached over the network: that machine's fleet
      // counts them. A copy kept in an archive on this machine is counted here.
      if (
        /^(\\\\|\/\/|\/Volumes\/)/.test(f.file) &&
        /[\\/]\.claude[\\/]projects[\\/]/i.test(f.file)
      ) {
        other++;
        continue;
      }
      seen.add(id);
      const rows = readClaudeLogFile(f.file);
      if (rows.length > 0) read++;
      for (const r of rows) {
        const n = r.input + r.output + r.cacheRead + r.cacheWrite;
        tokens += n;
        const c = rowCost(r);
        if (c === undefined) {
          if (n > 0 && r.model !== "<synthetic>") {
            unpricedTokens += n;
            unpriced.add(r.model);
          }
        } else cost += c;
        days.push(r.day);
      }
    }
    const notCounted = read === 0 && dup + other > 0;
    const parts = [
      read > 0
        ? `token counts from the ${read} Claude Code session log(s) it was filed from`
        : "no session log of its own",
      dup > 0
        ? `${dup} already in this machine's session logs, not counted again`
        : "",
      other > 0
        ? `${other} in another machine's live session logs (that machine's fleet counts them), not counted here`
        : "",
      unpricedTokens > 0
        ? `${unpricedTokens} tokens on models with no list price (${[...unpriced].sort().join(", ")}), not priced`
        : "",
    ].filter(Boolean);
    return {
      ...base,
      ...range(days.filter((d) => sane(d, o.today))),
      tokens,
      cost_usd: round4(cost),
      method: notCounted ? "duplicate" : "log-tokens",
      how: parts.join("; "),
      priced: rule.billing,
      counted: !notCounted,
    };
  }
  const days = files.flatMap((f) => fileDays(f, o.today));
  if (rule.kind === "local" || rule.kind === "free") {
    const tokens = Math.round(
      files.reduce((n, f) => n + f.inChars + f.outChars, 0) / CHARS_PER_TOKEN,
    );
    return {
      ...base,
      ...range(days),
      tokens,
      cost_usd: 0,
      method: rule.kind,
      how: `text length ÷ ${CHARS_PER_TOKEN} for tokens; no charge`,
      priced: rule.billing,
      counted: true,
    };
  }
  let tokens = 0;
  let cost = 0;
  const models = new Set<string>();
  for (const f of files) {
    const rate = textRate(headModel(f.head) ?? "") ??
      textRate(rule.model ?? "") ?? {
        model: "claude-sonnet",
        input: 3,
        output: 15,
      };
    models.add(rate.model);
    const tin = f.inChars / CHARS_PER_TOKEN;
    const tout = f.outChars / CHARS_PER_TOKEN;
    tokens += tin + tout;
    cost += (tin * rate.input + tout * rate.output) / 1e6;
  }
  return {
    ...base,
    ...range(days),
    tokens: Math.round(tokens),
    cost_usd: round4(cost),
    method: "text-estimate",
    how: `text only: characters ÷ ${CHARS_PER_TOKEN} for tokens, the person's lines priced as input and the replies as output, at ${[...models].sort().join(", ")} rates; context sent again each turn is not in the text, so this is a floor`,
    priced: rule.billing,
    counted: true,
  };
}

interface HistoryCache {
  v: number;
  palace: string;
  read_at: string;
  sources: HistorySource[];
}

export function historyCacheFile(o: FleetHomeOptions): string {
  const p = { platform: o.platform ?? (process.platform as Platform) };
  return joinPath(p, getFleetHome(o), "spend-history.json");
}

function readHistoryCache(file: string): HistoryCache | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as HistoryCache;
    return v?.v === HISTORY_CACHE_VERSION && Array.isArray(v.sources)
      ? v
      : null;
  } catch {
    return null;
  }
}

function writeHistoryCache(file: string, c: HistoryCache): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    refuseRealWrite(tmp, "the real fleet home");
    writeFileSync(tmp, JSON.stringify(c));
    renameSync(tmp, file);
  } catch {
    // Without the cache the next read reads MemPalace again; the numbers are the same.
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Leave cleanup failure quiet; the cache write already failed.
    }
  }
}

/** Where MemPalace's database is, or null when this machine has none. */
export function findPalaceFile(o: HistoryOptions): string | null {
  if (o.palaceFile !== undefined)
    return existsSync(o.palaceFile) ? o.palaceFile : null;
  // The test preload sets it, so a test through main() never opens a real palace.
  if ((o.env ?? process.env).FLEETCTL_NO_PALACE === "1") return null;
  try {
    const s = readMemPalaceSettings({ home: o.home, env: o.env });
    const p = { platform: process.platform as Platform };
    const f = joinPath(p, s.archivePath, "chroma.sqlite3");
    return existsSync(f) ? f : null;
  } catch {
    return null;
  }
}

/** Spend since the first record: session logs, plus MemPalace (from the cache when fresh). */
export function buildSpendHistory(o: HistoryOptions = {}): SpendHistory {
  const now = o.now ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const home = o.home ?? homedir();
  const logOpts = {
    home,
    platform: o.platform,
    claudeDir: o.claudeDir,
    codexDir: o.codexDir,
    cacheFile: usageCache(o),
  };
  const usage = buildUsage(logOpts);
  const sources: HistorySource[] = [];
  for (const agent of ["claude", "codex"] as const) {
    const days = usage.days.filter((d) => d.agents[agent] !== undefined);
    if (days.length === 0) continue;
    const tokens = days.reduce((n, d) => n + (d.agents[agent]?.tokens ?? 0), 0);
    const cost = days.reduce((n, d) => n + (d.agents[agent]?.costUsd ?? 0), 0);
    sources.push({
      id: `session-logs:${agent}`,
      label:
        agent === "claude" ? "Claude Code session logs" : "Codex session logs",
      ...range(days.map((d) => d.day)),
      tokens,
      cost_usd: round4(cost),
      method: "session-logs",
      how: "token counts in this machine's session logs (the Spent today estimate)",
      priced:
        agent === "claude"
          ? "Claude subscription; priced at Anthropic API list price"
          : "priced at OpenAI API list price",
      counted: true,
    });
  }
  const palace = findPalaceFile(o);
  let palaceReadAt: string | null = null;
  let palaceNote: string | undefined;
  if (palace === null) palaceNote = "no MemPalace on this machine";
  else {
    const cacheFile = historyCacheFile(o);
    let cache = o.refresh ? null : readHistoryCache(cacheFile);
    if (
      cache !== null &&
      (cache.palace !== palace ||
        now.getTime() - Date.parse(cache.read_at) > HISTORY_MAX_AGE_MS)
    )
      cache = null;
    if (cache === null) {
      try {
        const wings = Object.keys(HISTORY_WINGS);
        const byWing = readPalaceFiles(palace, wings);
        const ctx = {
          today,
          sessionIds: claudeSessionIds(logOpts),
          logDir: claudeLogDir(logOpts),
          platform: o.platform,
        };
        cache = {
          v: HISTORY_CACHE_VERSION,
          palace,
          read_at: now.toISOString(),
          sources: wings
            .filter((w) => (byWing[w]?.length ?? 0) > 0)
            .map((w) => wingSource(w, byWing[w] ?? [], ctx)),
        };
        writeHistoryCache(cacheFile, cache);
      } catch (e) {
        palaceNote = `MemPalace could not be read: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (cache !== null) {
      palaceReadAt = cache.read_at;
      sources.push(...cache.sources);
    }
  }
  const counted = sources.filter((s) => s.counted);
  return {
    ...{
      since: range(counted.flatMap((s) => (s.since ? [s.since] : []))).since,
    },
    until: today,
    total: {
      tokens: counted.reduce((n, s) => n + s.tokens, 0),
      cost_usd: round4(counted.reduce((n, s) => n + s.cost_usd, 0)),
    },
    estimate: true,
    sources,
    palace_read_at: palaceReadAt,
    palace,
    ...(palaceNote === undefined ? {} : { palace_note: palaceNote }),
  };
}

/** The first local day of `now`'s month, YYYY-MM-DD. */
export function localMonthStart(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
}

/** The month to date from the session logs: what the screens show when StarFleet Command cannot be read. */
export function buildMonthEstimate(o: HistoryOptions = {}) {
  const now = o.now ?? new Date();
  const since = localMonthStart(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const until = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const u = buildUsage({
    home: o.home ?? homedir(),
    platform: o.platform,
    claudeDir: o.claudeDir,
    codexDir: o.codexDir,
    cacheFile: usageCache(o),
    since,
  });
  const days = u.days.filter((d) => d.day <= until);
  const agents = (["claude", "codex"] as const)
    .map((agent) => ({
      agent,
      tokens: days.reduce((n, d) => n + (d.agents[agent]?.tokens ?? 0), 0),
      cost_usd: round4(
        days.reduce((n, d) => n + (d.agents[agent]?.costUsd ?? 0), 0),
      ),
    }))
    .filter((a) => a.tokens > 0);
  return {
    since,
    until,
    estimate: true as const,
    source: "session-logs" as const,
    total: {
      tokens: agents.reduce((n, a) => n + a.tokens, 0),
      cost_usd: round4(agents.reduce((n, a) => n + a.cost_usd, 0)),
    },
    agents,
    unpriced: u.total.unpriced.filter((m) => m !== "<synthetic>"),
  };
}

/** The session-log cache in the fleet home these options name. */
function usageCache(o: HistoryOptions): string {
  const p = { platform: o.platform ?? (process.platform as Platform) };
  return o.usageCacheFile ?? joinPath(p, getFleetHome(o), "usage-cache.json");
}
