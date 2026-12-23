// Usage of the tools Fleet-View has no project logs for, read from their own files on this computer.
// Gemini CLI: ~/.gemini/tmp/<project>/chats/session-*.json(l), tokens per model message.
// Antigravity CLI: ~/.gemini/antigravity-cli/history.jsonl, one line per prompt (no token counts there).
// extDays() answers from memory and reloads in the background every few minutes.
import * as fs from "./safefs.js";
import { home } from "herdr";
import { dayOf } from "./activity.js";

const EVERY = 3 * 60 * 1000, KEEP_DAYS = 45;
const G = (globalThis.__fvExt ??= { at: 0, busy: false, gemini: {}, agy: {} });
const root = () => `${String(home()).split("\\").join("/").replace(/\/+$/, "")}/.gemini`;

// Every object with a timestamp and tokens.total, however the file nests it (plain session or $set patches).
function walk(x, out) {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) { for (const y of x) walk(y, out); return; }
  if (x.tokens && typeof x.tokens === "object" && x.timestamp) out.set(x.id ?? `${x.timestamp}`, x);
  for (const k of Object.keys(x)) if (k !== "tokens" && typeof x[k] === "object") walk(x[k], out);
}
async function loadGemini() {
  const days = {};
  const since = Date.now() - KEEP_DAYS * 86400000;
  let dirs = [];
  try { dirs = await fs.readdir(`${root()}/tmp`); } catch { return days; }
  for (const d of dirs) {
    let files = [];
    try { files = await fs.readdir(`${root()}/tmp/${d}/chats`); } catch { continue; }
    for (const f of files) {
      const m = /^session-(\d{4}-\d{2}-\d{2})/.exec(f);
      if (!m || new Date(m[1]).getTime() < since) continue;
      let text = "";
      try { text = await fs.readFile(`${root()}/tmp/${d}/chats/${f}`, "utf8"); } catch { continue; }
      const msgs = new Map();
      if (f.endsWith(".jsonl")) { for (const line of text.split("\n")) { if (line.trim()) { try { walk(JSON.parse(line), msgs); } catch {} } } }
      else { try { walk(JSON.parse(text), msgs); } catch {} }
      for (const x of msgs.values()) {
        const t = new Date(x.timestamp).getTime();
        if (!t || t < since) continue;
        const n = Number(x.tokens.total) || (Number(x.tokens.input) || 0) + (Number(x.tokens.output) || 0);
        days[dayOf(t)] = (days[dayOf(t)] ?? 0) + n;
      }
    }
  }
  return days;
}
async function loadAgy() {
  const days = {};
  let text = "";
  try { text = await fs.readFile(`${root()}/antigravity-cli/history.jsonl`, "utf8"); } catch { return days; }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const j = JSON.parse(line); if (j.timestamp && j.type !== "slash_command") days[dayOf(j.timestamp)] = (days[dayOf(j.timestamp)] ?? 0) + 1; } catch {}
  }
  return days;
}
async function reload() {
  if (G.busy && Date.now() - Number(G.busy) < 180000) return; // a read a reload stranded counts as gone (bug B7)
  G.busy = Date.now();
  try { G.gemini = await loadGemini(); G.agy = await loadAgy(); } catch {}
  G.at = Date.now(); G.busy = 0;
}
// When the files were last read (the dashboard recomputes its series when this changes).
export const extAt = () => G.at;
// For each day key ("YYYY-MM-DD"): Gemini tokens and Antigravity prompts.
export function extDays(dayKeys) {
  if (Date.now() - G.at > EVERY) reload();
  return { gemini: dayKeys.map((d) => G.gemini[d] ?? 0), agy: dayKeys.map((d) => G.agy[d] ?? 0) };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./extusage.js";
import { registerMod } from "./modreg.js";
registerMod("extusage", SELF_MOD);
