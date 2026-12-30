// Quota continue (plan task P15.SS4.SH1.T1): detect usage-limit notices on live Claude Code
// and Antigravity Commander screens, hold the Commander with its parsed reset time (`resets_at`)
// in `<fleetHome>/quota-holds.json`, and tell each held Commander once to keep working when its
// reset time arrives or when StarFleet Command (OmniRoute) recovers. Also drives `resumeExpiredShips`
// (`resumeShip`) on reset/recovery so budget-held Ships resume through the same path.
// Standard library only.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { agentMissing, agentState, CLASS_LABEL } from "./adapters.ts";
import { routeOf } from "./agent-model.ts";
import { codexUsageLimit } from "./codex-limit.ts";
import {
  LABEL_ROLE,
  LABEL_SHIP,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "./dispatch.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { HeldError } from "./herdr/held.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { recordedSession } from "./session-preflight.ts";
import { type ResumeResult, resumeExpiredShips } from "./shield.ts";
import { hashScreen, taskIsDone } from "./stale.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

const PLAT = { platform: process.platform as Platform };

/** File in `<fleetHome>` holding active quota holds and recent resume marks. */
export const QUOTA_HOLDS_FILE = "quota-holds.json";
/** Ledger event recorded when a Commander is held for a usage limit. */
export const QUOTA_HELD_EVENT = "quota.held";
/** Ledger event recorded when a held Commander is told to keep working. */
export const QUOTA_RESUMED_EVENT = "quota.resumed";
/** How often the watcher checks screens for usage limits and due resets. */
export const DEFAULT_QUOTA_SCAN_MS = 30_000;
/** Fallback reset delay when a usage-limit screen gives no explicit reset time. */
export const DEFAULT_QUOTA_RESET_MS = 15 * 60_000;
/** Lines of scrollback read above the visible screen when checking for usage-limit notices. */
const QUOTA_SCREEN_LINES = 40;
/** Number of trailing non-empty screen lines inspected for an active usage-limit notice. */
const TAIL_LINES = 30;

/** Ship Classes whose screens are scanned for usage-limit notices. */
export const QUOTA_WATCHED_CLASSES = new Set(["claude-code", "antigravity"]);

/** Message typed into a Commander once its usage limit resets. */
export const QUOTA_RESET_MESSAGE =
  "Your usage limit has reset; keep working on your Task.";
/** Message typed into a Commander when StarFleet Command (OmniRoute) answers again. */
export const ROUTE_RECOVERED_MESSAGE =
  "StarFleet Command answers again; keep working on your Task.";

const CONTINUE_MARKER_RE =
  /(?:(?:usage limit has reset|answers again);\s*keep working|budget hold cleared[^;\n]*;\s*continue your task)/i;

export interface UsageLimitHit {
  source: "claude-code" | "antigravity" | "codex";
  /** The trimmed screen line (or joined two-line notice) that matched. */
  line: string;
  /** UTC ISO 8601 timestamp when the usage limit resets. */
  resets_at: string;
  /** True when the screen gave a parseable reset time/duration; false when the default was used. */
  explicit_reset: boolean;
}

export interface QuotaHold {
  terminal: string;
  spacedock: string;
  root?: string;
  task?: string;
  ship?: string;
  ship_class: string;
  route: string | null;
  line: string;
  screen_hash: string;
  held_at: string;
  resets_at: string;
}

export interface QuotaResumedMark {
  terminal: string;
  line: string;
  screen_hash: string;
  resets_at: string;
  resumed_at: string;
  reason: "reset" | "route_recovered";
}

export interface QuotaHoldState {
  schema_version: 1;
  holds: QuotaHold[];
  resumed: QuotaResumedMark[];
}

export interface QuotaResumeEntry {
  terminal: string;
  spacedock: string;
  task?: string;
  ship?: string;
  ship_class: string;
  reason: "reset" | "route_recovered";
  held_at: string;
  resets_at: string;
  /** True when this call sent a continue message to the terminal; false when already told. */
  messaged: boolean;
}

export interface QuotaContinueResult {
  /** Commanders newly placed on quota hold during this pass. */
  held: QuotaHold[];
  /** Commanders resumed during this pass. */
  resumed: QuotaResumeEntry[];
  /** Budget-held Ships resumed via `resumeShip` during this pass. */
  resumedShips: ResumeResult[];
  /** Currently active quota holds after this pass. */
  activeHolds: QuotaHold[];
}

export interface QuotaContinueOptions {
  fleetHome?: string;
  home?: string;
  now?: Date;
  /** True for a task that is done: never held or resumed. Default: `taskIsDone`. */
  closed?: (spacedock: string, task: string | undefined) => boolean;
  /** Fallback delay when no reset time is parsed from screen text. */
  defaultResetMs?: number;
  /** Also drive `resumeExpiredShips` (`resumeShip`) for expired Ship budget holds. Default: true. */
  checkBudgetResets?: boolean;
  /** Codex's home folder, whose log shows a Codex Commander's usage limit. Default: CODEX_HOME, else ~/.codex. */
  codexHome?: string;
  log?: (line: string) => void;
}

// ---------------------------------------------------------------------------
// Screen text & reset-time parsing

const ANSI_RE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape codes from terminal screens
  /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])/g;

/** Strip ANSI CSI/OSC escape sequences from a terminal screen dump. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function cleanLine(raw: string): string {
  return raw
    .replace(/^[│┃║┆┇┊┋╭╮╰╯┌┐└┘├┤┬┴┼─━═⎿⚠✗×•·>*\s]+/, "")
    .replace(/[│┃║┆┇┊┋╭╮╰╯┌┐└┘├┤┬┴┼─━═\s]+$/, "")
    .trim();
}

function looksLikeCode(rawTrimmed: string): boolean {
  return (
    /^(?:\/\/|\/\*|\* |#|\+\s*(?:\/\/|const |let |var |import |export |return |expect\(|["'`])|-\s*(?:\/\/|const |let |var |import |export |return |expect\(|["'`])|@@ |import |export |const |let |var |function |class |return |throw |expect\(|test\(|describe\(|it\(|if\s*\(|switch\s*\(|case\s+["'`])/.test(
      rawTrimmed,
    ) || /\\["'`]/.test(rawTrimmed)
  );
}

const CLAUDE_LIMIT_PATTERNS: readonly RegExp[] = [
  /\bclaude\s+ai\s+usage\s+limit\s+reached(?:\|\d+)?/i,
  /\byou(?:'ve| have)\s+hit\s+your\s+(?:usage\s+|session\s+|weekly\s+|daily\s+|5-?hour\s+)?limit\b/i,
  /\b(?:5-?hour|session|weekly|daily|spending|plan)\s+limit\s+(?:reached|exceeded|hit)\b/i,
  /\bout\s+of\s+extra\s+usage\b/i,
  /\breached\s+(?:your\s+|the\s+)?claude\s+(?:usage|session|weekly|5-?hour)\s+limit\b/i,
];

const ANTIGRAVITY_LIMIT_PATTERNS: readonly RegExp[] = [
  /\bexhausted\s+your\s+capacity\b/i,
  /\byour\s+quota\s+(?:will\s+)?reset/i,
  /\b(?:model\s+|daily\s+|api\s+|usage\s+)?quota\s+(?:exhausted|exceeded|reached|depleted|limit\s+(?:reached|exceeded))\b/i,
  /\bcapacity\s+(?:exhausted|limit\s+reached)\b/i,
  /\bquota\s+resets?\s+(?:at|in|after)\b/i,
  /\bwait\s+until\s+(?:the\s+)?quota\s+resets?\b/i,
  /\bindividual\s+quota\s+reached\b/i,
  /\bresource[_\s]*exhausted\b/i,
  /\bresource[_\s]+exhausted\b.*\b(?:quota|limit|reset|try\s+again|retry)\b/i,
];

const SHARED_LIMIT_PATTERNS: readonly RegExp[] = [
  /\b(?:usage|quota|rate)\s+limit\s+(?:reached|exceeded|hit)\b/i,
  /\byou(?:'ve| have)\s+reached\s+(?:your\s+|the\s+)?(?:usage|quota|rate)\s+limit\b/i,
  /\btoo\s+many\s+requests\b.*\b(?:reset|try\s+again|retry)\b/i,
];

const RESET_CONTINUATION_RE =
  /\b(?:resets?|will\s+reset|try\s+again|retry\s+(?:in|after)|available\s+(?:at|in)|wait)\b|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/i;

const TZ_OFFSETS_MIN: Record<string, number> = {
  UTC: 0,
  GMT: 0,
  EST: -5 * 60,
  EDT: -4 * 60,
  CST: -6 * 60,
  CDT: -5 * 60,
  MST: -7 * 60,
  MDT: -6 * 60,
  PST: -8 * 60,
  PDT: -7 * 60,
};

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const WEEKDAYS: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function zonedParts(
  ms: number,
  tz: string,
): { y: number; m: number; d: number; dow: number } | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
    const map: Record<string, string> = {};
    for (const p of fmt.formatToParts(new Date(ms)))
      if (p.type !== "literal") map[p.type] = p.value;
    const dow = WEEKDAYS[(map.weekday ?? "").slice(0, 3).toLowerCase()];
    if (
      map.year === undefined ||
      map.month === undefined ||
      map.day === undefined ||
      dow === undefined
    )
      return null;
    return {
      y: Number(map.year),
      m: Number(map.month),
      d: Number(map.day),
      dow,
    };
  } catch {
    return null;
  }
}

function zonedToUtcMs(
  y: number,
  m: number,
  d: number,
  h: number,
  min: number,
  tz: string,
): number | null {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const partsMs = (utcMs: number): number => {
      const p: Record<string, number> = {};
      for (const x of fmt.formatToParts(new Date(utcMs)))
        if (x.type !== "literal") p[x.type] = Number(x.value);
      return Date.UTC(
        p.year ?? 0,
        (p.month ?? 1) - 1,
        p.day ?? 1,
        p.hour === 24 ? 0 : (p.hour ?? 0),
        p.minute ?? 0,
        p.second ?? 0,
      );
    };
    const want = Date.UTC(y, m - 1, d, h, min, 0);
    let guess = want;
    for (let i = 0; i < 2; i++) guess += want - partsMs(guess);
    return guess;
  } catch {
    return null;
  }
}

function wallClockToMs(
  y: number,
  m: number,
  d: number,
  h: number,
  min: number,
  tz: string | undefined,
): number | null {
  if (tz === undefined) return new Date(y, m - 1, d, h, min, 0, 0).getTime();
  const upper = tz.toUpperCase();
  if (upper in TZ_OFFSETS_MIN) {
    const off = TZ_OFFSETS_MIN[upper] as number;
    return Date.UTC(y, m - 1, d, h, min, 0) - off * 60_000;
  }
  return zonedToUtcMs(y, m, d, h, min, tz);
}

function todayInZone(
  now: Date,
  tz: string | undefined,
): { y: number; m: number; d: number; dow: number } | null {
  if (tz === undefined)
    return {
      y: now.getFullYear(),
      m: now.getMonth() + 1,
      d: now.getDate(),
      dow: now.getDay(),
    };
  const upper = tz.toUpperCase();
  if (upper in TZ_OFFSETS_MIN) {
    const shifted = new Date(
      now.getTime() + (TZ_OFFSETS_MIN[upper] as number) * 60_000,
    );
    return {
      y: shifted.getUTCFullYear(),
      m: shifted.getUTCMonth() + 1,
      d: shifted.getUTCDate(),
      dow: shifted.getUTCDay(),
    };
  }
  return zonedParts(now.getTime(), tz);
}

function addDaysYmd(
  y: number,
  m: number,
  d: number,
  delta: number,
): { y: number; m: number; d: number } {
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return {
    y: dt.getUTCFullYear(),
    m: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
  };
}

function parseDurationMs(segment: string): number | null {
  const re =
    /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi;
  let total = 0;
  let matched = false;
  let m: RegExpExecArray | null = re.exec(segment);
  while (m !== null) {
    const n = Number(m[1]);
    const u = (m[2] as string).toLowerCase();
    if (!Number.isFinite(n) || n < 0) return null;
    matched = true;
    if (u.startsWith("d")) total += n * 86_400_000;
    else if (u.startsWith("h")) total += n * 3_600_000;
    else if (u.startsWith("m")) total += n * 60_000;
    else total += n * 1000;
    m = re.exec(segment);
  }
  return matched && total > 0 ? Math.round(total) : null;
}

/** Parse an explicit reset timestamp or duration from usage-limit text, or null when none is found. */
export function parseExplicitResetTime(
  text: string,
  now: Date = new Date(),
): string | null {
  // 1. Pipe Unix epoch: "Claude AI usage limit reached|1797613200"
  const pipeEpoch = /\|(\d{10,13})\b/.exec(text);
  if (pipeEpoch !== null) {
    const digits = pipeEpoch[1] ?? "";
    const raw = Number(digits);
    const ms = digits.length === 13 ? raw : raw * 1000;
    if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  }

  // 2. ISO 8601 timestamp: "2026-12-18T18:00:00Z", "2026-12-18T12:00:00-06:00", "2026-12-18 18:00 UTC"
  const iso =
    /\b(\d{4}-\d{2}-\d{2})([T ])(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2}|\s*(?:UTC|GMT))\b/i.exec(
      text,
    );
  if (iso !== null) {
    const zone = (iso[4] as string).trim().toUpperCase();
    const normZone = zone === "UTC" || zone === "GMT" ? "Z" : zone;
    const ms = Date.parse(`${iso[1]}T${iso[3]}${normZone}`);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }

  // 3. Relative duration: "will reset after 2h15m", "resets in 45 minutes", "try again in 1h 30m"
  const rel =
    /\b(?:(?:will\s+)?resets?\s+(?:in|after)|try\s+again\s+(?:in|after)|retry\s+(?:in|after)|available\s+(?:in|after)|wait(?:ing)?(?:\s+for)?)\s+([0-9.,\s]+(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:[\s,and]*[0-9.,\s]+(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s))*)/i.exec(
      text,
    );
  if (rel !== null) {
    const dur = parseDurationMs(rel[1] as string);
    if (dur !== null) return new Date(now.getTime() + dur).toISOString();
  }

  // 4. Wall-clock time (with optional date/weekday and optional timezone):
  //    "resets 3pm (UTC)", "resets 5:30pm (America/Chicago)", "resets Dec 20, 3pm (UTC)",
  //    "resets Mon 12am (UTC)", "resets at 14:30 UTC"
  const wall =
    /\b(?:(?:will\s+)?resets?|available|try\s+again|until)(?:\s+at)?\s+(?:(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?|(Sun|Mon|Tue|Wed|Thu|Fri|Sat)[a-z]*)(?:,?\s*(?:at\s+)?)?)?(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|([01]?\d|2[0-3]):([0-5]\d)\b)(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*)\)|\s+(UTC|GMT|EST|EDT|CST|CDT|MST|MDT|PST|PDT)\b)?/i.exec(
      text,
    );
  if (wall !== null) {
    const monthStr = wall[1];
    const dayStr = wall[2];
    const yearStr = wall[3];
    const weekdayStr = wall[4];
    let hour: number;
    let minute: number;
    if (wall[5] !== undefined && wall[7] !== undefined) {
      const h12 = Number(wall[5]);
      if (h12 < 1 || h12 > 12) return null;
      minute = wall[6] !== undefined ? Number(wall[6]) : 0;
      const ampm = wall[7].toLowerCase();
      hour =
        ampm === "pm" ? (h12 === 12 ? 12 : h12 + 12) : h12 === 12 ? 0 : h12;
    } else if (wall[8] !== undefined && wall[9] !== undefined) {
      hour = Number(wall[8]);
      minute = Number(wall[9]);
    } else {
      return null;
    }
    if (minute < 0 || minute > 59) return null;
    const tz = wall[10] ?? wall[11];
    const today = todayInZone(now, tz);
    if (today === null) return null;

    if (monthStr !== undefined && dayStr !== undefined) {
      const m = MONTHS[monthStr.slice(0, 3).toLowerCase()];
      const d = Number(dayStr);
      if (m === undefined || d < 1 || d > 31) return null;
      let y = yearStr !== undefined ? Number(yearStr) : today.y;
      let ms = wallClockToMs(y, m, d, hour, minute, tz);
      if (ms === null) return null;
      if (yearStr === undefined && ms < now.getTime() - 86_400_000) {
        y += 1;
        ms = wallClockToMs(y, m, d, hour, minute, tz);
      }
      return ms === null ? null : new Date(ms).toISOString();
    }

    if (weekdayStr !== undefined) {
      const wantDow = WEEKDAYS[weekdayStr.slice(0, 3).toLowerCase()];
      if (wantDow === undefined) return null;
      for (let delta = 0; delta <= 7; delta++) {
        if ((today.dow + delta) % 7 !== wantDow) continue;
        const { y, m, d } = addDaysYmd(today.y, today.m, today.d, delta);
        const ms = wallClockToMs(y, m, d, hour, minute, tz);
        if (ms !== null && ms > now.getTime())
          return new Date(ms).toISOString();
      }
      return null;
    }

    let ms = wallClockToMs(today.y, today.m, today.d, hour, minute, tz);
    if (ms === null) return null;
    if (ms <= now.getTime()) {
      const next = addDaysYmd(today.y, today.m, today.d, 1);
      ms = wallClockToMs(next.y, next.m, next.d, hour, minute, tz);
    }
    return ms === null ? null : new Date(ms).toISOString();
  }

  return null;
}

/** Parse a reset timestamp from usage-limit text, falling back to `now + defaultResetMs`. */
export function parseResetTime(
  text: string,
  now: Date = new Date(),
  defaultResetMs: number = DEFAULT_QUOTA_RESET_MS,
): { resets_at: string; explicit: boolean } {
  const explicit = parseExplicitResetTime(text, now);
  if (explicit !== null) return { resets_at: explicit, explicit: true };
  return {
    resets_at: new Date(now.getTime() + defaultResetMs).toISOString(),
    explicit: false,
  };
}

function matchLimitLine(
  line: string,
  shipClass?: string,
): "claude-code" | "antigravity" | null {
  if (CLAUDE_LIMIT_PATTERNS.some((re) => re.test(line))) return "claude-code";
  if (ANTIGRAVITY_LIMIT_PATTERNS.some((re) => re.test(line)))
    return "antigravity";
  if (SHARED_LIMIT_PATTERNS.some((re) => re.test(line)))
    return shipClass === "antigravity" ? "antigravity" : "claude-code";
  return null;
}

/**
 * Inspect the tail of a Claude Code or Antigravity terminal screen for a usage-limit notice.
 * Returns the matched line and parsed `resets_at`, or null when no active usage-limit notice is shown.
 */
export function detectUsageLimit(
  screenText: string,
  o: {
    now?: Date;
    shipClass?: string;
    defaultResetMs?: number;
  } = {},
): UsageLimitHit | null {
  const now = o.now ?? new Date();
  const defaultResetMs = o.defaultResetMs ?? DEFAULT_QUOTA_RESET_MS;
  const rawLines = stripAnsi(screenText)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim() !== "");
  const tail = rawLines.slice(-TAIL_LINES);

  // Anything above our own continue message is an already-handled older notice.
  let start = 0;
  for (let i = 0; i < tail.length; i++) {
    if (CONTINUE_MARKER_RE.test(tail[i] as string)) start = i + 1;
  }
  const active = tail.slice(start);

  // Scan bottom-up so the most recent usage-limit notice on screen wins.
  for (let i = active.length - 1; i >= 0; i--) {
    const raw = (active[i] as string).trim();
    if (looksLikeCode(raw)) continue;
    const cleaned = cleanLine(raw);
    if (cleaned === "") continue;
    const source = matchLimitLine(cleaned, o.shipClass);
    if (source === null) continue;

    let combined = cleaned;
    let parsed = parseExplicitResetTime(combined, now);
    if (parsed === null) {
      // Check up to two following lines in case the harness wrapped the reset time onto the next line.
      for (let j = i + 1; j < Math.min(active.length, i + 3); j++) {
        const nextRaw = (active[j] as string).trim();
        if (looksLikeCode(nextRaw)) break;
        const nextClean = cleanLine(nextRaw);
        if (nextClean === "" || !RESET_CONTINUATION_RE.test(nextClean))
          continue;
        const candidate = `${combined} ${nextClean}`;
        const nextParsed = parseExplicitResetTime(candidate, now);
        if (nextParsed !== null) {
          combined = candidate;
          parsed = nextParsed;
          break;
        }
      }
    }

    if (parsed === null) {
      // Antigravity menus show the reset time on a line above the headline ("Wait until quota
      // resets 4:47 PM" over "Individual quota reached"); look up to two lines back too.
      for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
        const prevRaw = (active[j] as string).trim();
        if (looksLikeCode(prevRaw)) break;
        const prevClean = cleanLine(prevRaw);
        if (prevClean === "" || !RESET_CONTINUATION_RE.test(prevClean))
          continue;
        const candidate = `${prevClean} ${combined}`;
        const prevParsed = parseExplicitResetTime(candidate, now);
        if (prevParsed !== null) {
          combined = candidate;
          parsed = prevParsed;
          break;
        }
      }
    }

    if (parsed !== null) {
      return {
        source,
        line: combined,
        resets_at: parsed,
        explicit_reset: true,
      };
    }
    const fallback = parseResetTime(combined, now, defaultResetMs);
    return {
      source,
      line: combined,
      resets_at: fallback.resets_at,
      explicit_reset: fallback.explicit,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Persistent hold state (`<fleetHome>/quota-holds.json`)

function stateFile(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, QUOTA_HOLDS_FILE);
}

const emptyState = (): QuotaHoldState => ({
  schema_version: 1,
  holds: [],
  resumed: [],
});

export function readQuotaHolds(fleetHome: string): QuotaHoldState {
  const file = stateFile(fleetHome);
  if (!existsSync(file)) return emptyState();
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<QuotaHoldState>;
    if (v === null || typeof v !== "object") return emptyState();
    return {
      schema_version: 1,
      holds: Array.isArray(v.holds) ? (v.holds as QuotaHold[]) : [],
      resumed: Array.isArray(v.resumed)
        ? (v.resumed as QuotaResumedMark[])
        : [],
    };
  } catch {
    return emptyState();
  }
}

export function writeQuotaHolds(
  fleetHome: string,
  state: QuotaHoldState,
): void {
  mkdirSync(fleetHome, { recursive: true });
  const file = stateFile(fleetHome);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Active Commander quota holds recorded in `fleetHome`. */
export function heldCommandersOf(
  fleetHome: string = getFleetHome(),
): QuotaHold[] {
  return readQuotaHolds(fleetHome).holds;
}

/** The active quota hold for a terminal address (or task id), if any. */
export function isCommanderQuotaHeld(
  fleetHome: string,
  terminalOrTask: string,
): QuotaHold | undefined {
  return readQuotaHolds(fleetHome).holds.find(
    (h) => h.terminal === terminalOrTask || h.task === terminalOrTask,
  );
}

// ---------------------------------------------------------------------------
// Resume & scan passes

/** A Codex Commander's usage-limit wait, read from Codex's log for the Task's recorded session. */
function codexHit(
  root: string | undefined,
  task: string | undefined,
  now: Date,
  o: QuotaContinueOptions,
): UsageLimitHit | null {
  if (root === undefined || task === undefined) return null;
  let thread: string | undefined;
  try {
    const file = ledgerPath(root, { home: o.home });
    if (!existsSync(file)) return null;
    const s = recordedSession(
      readLedger(file).records,
      task,
      (a, b) => a === b,
    );
    if (s?.class === "codex") thread = s.session;
  } catch {
    return null;
  }
  if (thread === undefined) return null;
  const hit = codexUsageLimit({
    thread,
    now,
    ...(o.codexHome === undefined ? {} : { codexHome: o.codexHome }),
  });
  return hit === null
    ? null
    : {
        source: "codex",
        line: hit.line,
        resets_at: hit.resets_at,
        explicit_reset: true,
      };
}

function spacedockRootMap(
  fleetHome: string,
  home: string | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  try {
    for (const s of listSpacedocks({ fleetHome, home }))
      if (s.exists) map.set(s.name, s.path);
  } catch {
    // unregistered or missing spacedocks registry
  }
  return map;
}

export interface ResumeQuotaHoldsOptions {
  fleetHome?: string;
  home?: string;
  now?: Date;
  reason: "reset" | "route_recovered";
  /** When true, resume any non-local held Commander immediately (used on OmniRoute recovery). */
  onlyRouteRecoverable?: boolean;
  /** Terminal addresses already sent a continue message during this pass (avoid double-sending). */
  skipTerminals?: ReadonlySet<string>;
  /** Already-fetched terminal list (avoids a duplicate `terminal.list` call). */
  terminals?: Terminal[];
  log?: (line: string) => void;
}

/**
 * Resume due quota-held Commanders (either whose `resets_at <= now`, or held Commanders when
 * StarFleet Command / OmniRoute recovers). Sends at most one continue message per hold, clears
 * the hold, records a resume mark so an unchanged limit banner is not re-held, and appends
 * `quota.resumed` to the spacedock ledger.
 */
export async function resumeQuotaHolds(
  client: Pick<HcClient, "call">,
  o: ResumeQuotaHoldsOptions,
): Promise<QuotaResumeEntry[]> {
  const fleetHome = o.fleetHome ?? getFleetHome({ home: o.home });
  const now = o.now ?? new Date();
  const nowIso = now.toISOString();
  const state = readQuotaHolds(fleetHome);
  if (state.holds.length === 0) return [];

  const terminals =
    o.terminals ?? (await client.call("terminal.list", {})).terminals;
  const liveByAddr = new Map<string, Terminal>();
  // One left with only a shell counts as gone (task P30.SS1.SH1.T30).
  for (const t of terminals)
    if (t.state !== "finished" && !agentMissing(t))
      liveByAddr.set(t.address, t);

  const ops = createTerminalOps(client);
  const roots = spacedockRootMap(fleetHome, o.home);
  const message =
    o.reason === "route_recovered"
      ? ROUTE_RECOVERED_MESSAGE
      : QUOTA_RESET_MESSAGE;

  const resumed: QuotaResumeEntry[] = [];
  const remaining: QuotaHold[] = [];
  let changed = false;

  for (const hold of state.holds) {
    const live = liveByAddr.get(hold.terminal);
    if (live === undefined) {
      // Terminal finished, gone or left with only a shell: drop stale hold.
      changed = true;
      continue;
    }

    const due =
      o.reason === "route_recovered"
        ? hold.route !== "local"
        : Date.parse(hold.resets_at) <= now.getTime();
    if (!due) {
      remaining.push(hold);
      continue;
    }

    // Probe before typing: re-read the live screen. Never type into a quota menu whose reset
    // time is still ahead, or unknown on Antigravity, and never before the time the harness
    // itself shows has passed.
    if (o.reason === "reset" && o.skipTerminals?.has(hold.terminal) !== true) {
      let fresh: string | null = null;
      try {
        fresh = (await ops.read(hold.terminal, QUOTA_SCREEN_LINES)).text ?? "";
      } catch {
        fresh = null;
      }
      if (fresh !== null) {
        const hit = detectUsageLimit(fresh, {
          now,
          shipClass: hold.ship_class,
        });
        if (hit !== null) {
          const agy = hold.ship_class === "antigravity";
          const sameNotice = hit.line === hold.line;
          const stillClosed = sameNotice
            ? agy && !hit.explicit_reset
            : Date.parse(hit.resets_at) > now.getTime() ||
              (agy && !hit.explicit_reset);
          if (stillClosed) {
            hold.line = hit.line;
            hold.screen_hash = hashScreen(fresh);
            hold.resets_at = hit.resets_at;
            if (!hit.explicit_reset)
              hold.resets_at = new Date(
                now.getTime() + DEFAULT_QUOTA_RESET_MS,
              ).toISOString();
            remaining.push(hold);
            changed = true;
            o.log?.(
              `quota resume ${hold.task ?? hold.terminal}: limit still shown, held until ${hold.resets_at}`,
            );
            continue;
          }
        }
      }
    }

    const alreadyMessaged = o.skipTerminals?.has(hold.terminal) === true;
    if (!alreadyMessaged) {
      try {
        await ops.send(hold.terminal, message, {
          guard: "program",
          force: agentState(live) === "blocked",
          usageLimitOver: true,
        });
      } catch (e) {
        // Keep the hold so the next pass retries delivery.
        // Held for its screen: the First Mate looks, told once for this hold (task P30.SS2.SH5.T19).
        if (e instanceof HeldError)
          enqueueWake(wakeQueuePaths(fleetHome), {
            id: `quota-held-${hold.terminal}-${hold.held_at}`,
            ts: nowIso,
            spacedock: hold.spacedock,
            actor: hold.task ?? hold.terminal,
            state: "blocked",
            line: `${hold.task ?? hold.terminal} was not woken after its usage limit's reset (${e.message}). Look at its terminal; choose nothing that upgrades or pays`,
            reason: "supervisor-stuck",
          });
        o.log?.(
          `quota resume ${hold.task ?? hold.terminal}: ${e instanceof Error ? e.message : String(e)}`,
        );
        remaining.push(hold);
        continue;
      }
    }

    changed = true;
    // Record resume mark before anything else so an unchanged fake/live screen cannot re-hold.
    state.resumed = state.resumed.filter((m) => m.terminal !== hold.terminal);
    state.resumed.push({
      terminal: hold.terminal,
      line: hold.line,
      screen_hash: hold.screen_hash,
      resets_at: hold.resets_at,
      resumed_at: nowIso,
      reason: o.reason,
    });

    const entry: QuotaResumeEntry = {
      terminal: hold.terminal,
      spacedock: hold.spacedock,
      ...(hold.task === undefined ? {} : { task: hold.task }),
      ...(hold.ship === undefined ? {} : { ship: hold.ship }),
      ship_class: hold.ship_class,
      reason: o.reason,
      held_at: hold.held_at,
      resets_at: hold.resets_at,
      messaged: !alreadyMessaged,
    };
    resumed.push(entry);

    const root = hold.root ?? roots.get(hold.spacedock);
    if (root !== undefined) {
      await appendEvent(
        root,
        {
          kind: QUOTA_RESUMED_EVENT,
          actor: "fleetctl",
          data: {
            terminal: hold.terminal,
            ...(hold.task === undefined ? {} : { task: hold.task }),
            ...(hold.ship === undefined ? {} : { ship: hold.ship }),
            ship_class: hold.ship_class,
            reason: o.reason,
            held_at: hold.held_at,
            resets_at: hold.resets_at,
            line: message,
          },
        },
        { home: o.home },
      ).catch(() => {});
    }
  }

  if (changed) {
    state.holds = remaining;
    writeQuotaHolds(fleetHome, state);
  }

  return resumed;
}

/**
 * One quota-continue pass:
 * 1. Read every live Claude Code and Antigravity Commander's screen; hold any showing usage-limit
 *    text with its parsed `resets_at` (writing `<fleetHome>/quota-holds.json` and `quota.held`).
 * 2. Resume any budget-held Ship whose window has reset (driving `resumeShip` via `resumeExpiredShips`).
 * 3. Resume any quota-held Commander whose `resets_at <= now`, telling it to keep working once.
 */
export async function quotaContinuePass(
  client: Pick<HcClient, "call">,
  o: QuotaContinueOptions = {},
): Promise<QuotaContinueResult> {
  const fleetHome = o.fleetHome ?? getFleetHome({ home: o.home });
  const now = o.now ?? new Date();
  const nowIso = now.toISOString();
  const closed =
    o.closed ?? ((dock, task) => taskIsDone(dock, task, { fleetHome }));

  const { terminals } = await client.call("terminal.list", {});
  const liveByAddr = new Map<string, Terminal>();
  for (const t of terminals)
    if (t.state !== "finished" && !agentMissing(t))
      liveByAddr.set(t.address, t);

  const state = readQuotaHolds(fleetHome);
  const roots = spacedockRootMap(fleetHome, o.home);
  const ops = createTerminalOps(client);
  let dirty = false;

  // Prune holds and resume marks for terminals that are gone or tasks that are done.
  const beforeHolds = state.holds.length;
  state.holds = state.holds.filter(
    (h) => liveByAddr.has(h.terminal) && !closed(h.spacedock, h.task),
  );
  if (state.holds.length !== beforeHolds) dirty = true;

  const beforeResumed = state.resumed.length;
  state.resumed = state.resumed.filter((m) => liveByAddr.has(m.terminal));
  if (state.resumed.length !== beforeResumed) dirty = true;

  const newlyHeld: QuotaHold[] = [];

  for (const t of liveByAddr.values()) {
    if (t.labels?.[LABEL_ROLE] !== "commander") continue;
    const cls = t.labels?.[CLASS_LABEL];
    if (
      cls === undefined ||
      (!QUOTA_WATCHED_CLASSES.has(cls) && cls !== "codex")
    )
      continue;
    const spacedock = t.labels?.[LABEL_SPACEDOCK] ?? "unknown";
    const task = t.labels?.[LABEL_TASK];
    if (closed(spacedock, task)) continue;

    let text: string;
    try {
      text = (await ops.read(t.address, QUOTA_SCREEN_LINES)).text ?? "";
    } catch {
      continue;
    }

    const screenHash = hashScreen(text);
    // Codex shows nothing on screen at its limit and keeps reporting `working`; its own log
    // says so (src/codex-limit.ts, task P10.SS1.SH1.T147).
    const hit =
      cls === "codex"
        ? codexHit(roots.get(spacedock), task, now, o)
        : detectUsageLimit(text, {
            now,
            shipClass: cls,
            defaultResetMs: o.defaultResetMs,
          });

    if (hit === null) {
      // Limit banner is gone from the screen: allow a future limit to hold again.
      const prevLen = state.resumed.length;
      state.resumed = state.resumed.filter((m) => m.terminal !== t.address);
      if (state.resumed.length !== prevLen) dirty = true;
      continue;
    }

    const existing = state.holds.find((h) => h.terminal === t.address);
    if (existing !== undefined) {
      // Update reset time if a newer explicit reset time appeared on screen.
      if (
        hit.explicit_reset &&
        hit.line !== existing.line &&
        Date.parse(hit.resets_at) > Date.parse(existing.resets_at)
      ) {
        existing.line = hit.line;
        existing.resets_at = hit.resets_at;
        existing.screen_hash = screenHash;
        dirty = true;
      }
      continue;
    }

    // Do not re-hold an unchanged limit banner that we already resumed.
    const mark = state.resumed.find((m) => m.terminal === t.address);
    if (
      mark !== undefined &&
      (mark.screen_hash === screenHash || mark.line === hit.line)
    )
      continue;

    const ship = t.labels?.[LABEL_SHIP];
    const root = roots.get(spacedock);
    const hold: QuotaHold = {
      terminal: t.address,
      spacedock,
      ...(root === undefined ? {} : { root }),
      ...(task === undefined ? {} : { task }),
      ...(ship === undefined ? {} : { ship }),
      ship_class: cls,
      route: routeOf(t),
      line: hit.line,
      screen_hash: screenHash,
      held_at: nowIso,
      resets_at: hit.resets_at,
    };
    state.holds.push(hold);
    newlyHeld.push(hold);
    dirty = true;

    if (root !== undefined) {
      await appendEvent(
        root,
        {
          kind: QUOTA_HELD_EVENT,
          actor: "fleetctl",
          data: {
            terminal: hold.terminal,
            ...(hold.task === undefined ? {} : { task: hold.task }),
            ...(hold.ship === undefined ? {} : { ship: hold.ship }),
            ship_class: hold.ship_class,
            route: hold.route,
            resets_at: hold.resets_at,
            line: hold.line,
          },
        },
        { home: o.home },
      ).catch(() => {});
    }
  }

  if (dirty) writeQuotaHolds(fleetHome, state);

  // Drive budget-held Ship recovery via `resumeShip` (`resumeExpiredShips`), collecting any
  // terminal already messaged so a Commander held under both is still told only once.
  let resumedShips: ResumeResult[] = [];
  const skipTerminals = new Set<string>();
  if (o.checkBudgetResets !== false) {
    try {
      resumedShips = await resumeExpiredShips({
        fleetHome,
        home: o.home,
        client,
        now,
      });
      for (const r of resumedShips)
        for (const a of r.resumedAgents) skipTerminals.add(a);
    } catch (e) {
      o.log?.(
        `quota budget check: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  const resumed = await resumeQuotaHolds(client, {
    fleetHome,
    home: o.home,
    now,
    reason: "reset",
    skipTerminals,
    terminals,
    log: o.log,
  });

  return {
    held: newlyHeld,
    resumed,
    resumedShips,
    activeHolds: readQuotaHolds(fleetHome).holds,
  };
}
