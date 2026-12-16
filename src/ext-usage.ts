// Usage of the tools that keep no session logs fleetctl reads, from their own files in the home folder
// (task P10.SS1.SH1.T93). FleetView's Dashboard read these files on the machine it was drawn on only
// (mods/fleet-view/extusage.js), so its Tokens chart and the Antigravity prompt count differed from machine to
// machine. `fleetctl usage --json` now carries them as `ext`, and the Dashboard sums every machine's answer.
//
//   Gemini CLI:      ~/.gemini/tmp/<project>/chats/session-*.json(l), tokens per model message.
//   Antigravity CLI: ~/.gemini/antigravity-cli/history.jsonl, one line per prompt (no token counts there).
//
// Days are this machine's local days (YYYY-MM-DD), as the session-log days are (session-logs.ts localDay); a
// timestamp may be an ISO string or milliseconds, as the FleetView reader took both.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ExtUsage {
  /** Gemini CLI tokens per local day. */
  gemini: Record<string, number>;
  /** Antigravity CLI prompts per local day. */
  agy: Record<string, number>;
}

/** Days kept, counted back from today. */
export const EXT_KEEP_DAYS = 45;

/** This machine's local day of a timestamp (ISO text or milliseconds), or undefined. */
export function extDay(ts: unknown): string | undefined {
  if (typeof ts !== "string" && typeof ts !== "number") return undefined;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

type Msg = {
  id?: unknown;
  timestamp?: unknown;
  tokens?: Record<string, unknown>;
};

// Every object with a timestamp and tokens, however the file nests it (a plain session or $set patches).
function walk(x: unknown, out: Map<string, Msg>): void {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) {
    for (const y of x) walk(y, out);
    return;
  }
  const o = x as Record<string, unknown>;
  if (o.tokens && typeof o.tokens === "object" && o.timestamp)
    out.set(String(o.id ?? o.timestamp), o as Msg);
  for (const [k, v] of Object.entries(o))
    if (k !== "tokens" && v && typeof v === "object") walk(v, out);
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const text = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** Gemini CLI tokens per local day from `<home>/.gemini/tmp/<project>/chats/session-*`. */
export function readGemini(
  home: string,
  now = Date.now(),
): Record<string, number> {
  const days: Record<string, number> = {};
  const since = now - EXT_KEEP_DAYS * 86400000;
  const tmp = join(home, ".gemini", "tmp");
  for (const d of list(tmp)) {
    const chats = join(tmp, d, "chats");
    for (const f of list(chats)) {
      const m = /^session-(\d{4}-\d{2}-\d{2})/.exec(f);
      if (!m || new Date(m[1] as string).getTime() < since) continue;
      const body = text(join(chats, f));
      if (body === null) continue;
      const msgs = new Map<string, Msg>();
      if (f.endsWith(".jsonl")) {
        for (const line of body.split("\n"))
          if (line.trim())
            try {
              walk(JSON.parse(line), msgs);
            } catch {}
      } else
        try {
          walk(JSON.parse(body), msgs);
        } catch {}
      for (const x of msgs.values()) {
        const t = new Date(x.timestamp as string | number).getTime();
        if (!t || t < since) continue;
        const day = extDay(x.timestamp);
        if (!day) continue;
        const tk = x.tokens ?? {};
        const n =
          Number(tk.total) ||
          (Number(tk.input) || 0) + (Number(tk.output) || 0);
        days[day] = (days[day] ?? 0) + n;
      }
    }
  }
  return days;
}

/** Antigravity CLI prompts per local day from `<home>/.gemini/antigravity-cli/history.jsonl`. */
export function readAntigravity(home: string): Record<string, number> {
  const days: Record<string, number> = {};
  const body = text(join(home, ".gemini", "antigravity-cli", "history.jsonl"));
  if (body === null) return days;
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line) as { timestamp?: unknown; type?: unknown };
      if (!j.timestamp || j.type === "slash_command") continue;
      const day = extDay(j.timestamp);
      if (day) days[day] = (days[day] ?? 0) + 1;
    } catch {}
  }
  return days;
}

/** Both, for `fleetctl usage --json`'s `ext`. */
export function readExtUsage(home: string, now = Date.now()): ExtUsage {
  return { gemini: readGemini(home, now), agy: readAntigravity(home) };
}
