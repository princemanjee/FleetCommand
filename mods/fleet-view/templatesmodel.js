// Agents > Templates (task P27.SS3.SH1.T3; mock-up 4, decision D1, ADR 0013): the pure part. It turns
// `fleetctl agent template list|show --json` into rows and an editable draft, and a draft into the
// `fleetctl agent template set` call. No UI and no fleetctl here, so a test can check all of it.

export const RANKS = ["orchestrator", "machine", "first-mate", "admiral", "commodore", "captain", "commander", "lieutenant"];
export const CLASSES = ["claude-code", "codex", "gemini", "opencode", "antigravity", "perplexity", "pi"];
export const EFFORTS = ["low", "medium", "high"];
// Models offered as buttons; the box beside them takes any name, and fleetctl says whether the class has it.
export const MODEL_SUGGESTIONS = ["sonnet", "opus", "haiku", "fable", "gpt-5.5", "gemini-3-pro"];
// Mirrors KNOWN_MCP_SERVERS and TEMPLATE_MACHINES in src/agent-templates.ts (a test keeps them equal).
export const MCP_SERVERS = ["context7", "chrome-devtools", "claude-in-chrome", "supabase", "rea"];
export const MACHINES = ["pc", "mac", "rog"];
export const SCOPES = [["project", "This project"], ["fleet", "Every project"]];

/**
 * How the page stands in the width it has (task P30.SS1.SH1.T27). Under 900 the list goes over the picked template: side by side
 * the fields ran out of their card. Under 560 each label also goes over its field.
 */
export function layoutOf(width) {
  const known = Number.isFinite(width);
  return { narrow: known && width < 900, slim: known && width < 560 };
}

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (typeof x === "string" ? x : "");

export const SOURCE_WORDS = { "built-in": "Built in", "project-override": "This project's copy", project: "This project's own" };
export const sourceWord = (s) => SOURCE_WORDS[s] ?? String(s ?? "");

// The list's rows, in the order `agent template list --json` gave them.
export function rowsOf(doc) {
  return arr(doc?.templates).filter((t) => t && typeof t === "object" && t.slug).map((t) => ({
    slug: String(t.slug),
    title: str(t.title) || String(t.slug),
    rank: str(t.rank),
    class: str(t.class),
    model: str(t.model),
    effort: str(t.effort),
    source: str(t.source),
    ok: t.check?.ok !== false,
    problems: Number(t.check?.problems) || 0,
  }));
}

// The editable copy of a template (`agent template show --json`): every field the page has a control for.
export function draftOf(show) {
  const f = show?.fields ?? {};
  const tools = f.tools ?? {};
  return {
    role: str(f.role),
    class: str(f.class),
    model: str(f.model),
    effort: str(f.effort),
    skills: arr(f.skills).map(String),
    tools: arr(tools.allow).map(String),
    mcp: arr(tools.mcp).map(String),
    readOnly: tools.read_only === true,
    machines: arr(f.machines).map(String),
    done: str(f.done?.steps),
  };
}

const same = (a, b) => (Array.isArray(a) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b);
const KEYS = ["role", "class", "model", "effort", "skills", "tools", "mcp", "readOnly", "machines", "done"];
// The fields the draft changed from the template as it was: the only ones the save sends.
export function changesOf(draft, orig) {
  const out = {};
  for (const k of KEYS) if (!same(draft?.[k], orig?.[k])) out[k] = draft[k];
  return out;
}
export const isDirty = (draft, orig) => Object.keys(changesOf(draft, orig)).length > 0;

// Role and Done means wrap in a box of several rows; a line break typed there is a space in the template.
export const oneLine = (x) => String(x ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
// The `agent template set` call for a save: `--scope project|fleet`, and a reason for the Task a fleet save opens.
// An empty list is sent as an empty value, which clears the field.
export function setCall(slug, changes, { scope = "project", why = "", root = "" } = {}) {
  const options = { scope: scope === "fleet" ? "fleet" : "project" };
  if (root) options.root = root;
  if ("role" in changes) options.role = oneLine(changes.role);
  if ("class" in changes) options.class = changes.class;
  if ("model" in changes) options.model = changes.model;
  if ("effort" in changes) options.effort = changes.effort;
  if ("skills" in changes) options.skills = changes.skills.join(",");
  if ("tools" in changes) options.tools = changes.tools.join(",");
  if ("mcp" in changes) options.mcp = changes.mcp.join(",");
  if ("machines" in changes) options.machines = changes.machines.join(",");
  if ("done" in changes) options.done = oneLine(changes.done);
  if (changes.readOnly === true) options["read-only"] = true;
  if (scope === "fleet" && String(why).trim()) options.why = String(why).trim();
  return { positional: ["agent", "template", "set", slug], options };
}

// The same call, run on the machine that holds the project (`fleetctl --fleet <name> ...`); this computer's is left as it is.
export const onMachine = (call, fleet) => (fleet && fleet !== "local" ? { ...call, positional: ["--fleet", String(fleet), ...call.positional] } : call);

// What a refused save says: the reasons, one per line, without fleetctl's own prefix.
export function refusalOf(err) {
  const lines = String(err ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(error: script|\$ bun )/.test(l));
  // The heading line ("invalid changes to builder:") is dropped with or without fleetctl's own prefix (the app strips it).
  const reasons = lines.filter((l) => !/^(fleetctl agent template set:\s*)?(invalid changes to|template \S+ has problems)/.test(l))
    .map((l) => l.replace(/^fleetctl agent template set:\s*/, ""));
  return reasons.length ? reasons : ["fleetctl gave no reason"];
}

// What a save that worked says, from fleetctl's one line.
export function savedOf(out, scope) {
  const text = String(out ?? "");
  if (scope === "fleet") {
    const m = /Task (\S+) created in FleetCommand's plan/.exec(text);
    return { kind: "fleet", task: m ? m[1] : null, line: m ? `Opened FleetCommand Task ${m[1]}: the built-in template changes when that Task is reviewed and shipped.` : "Opened a FleetCommand Task for this change." };
  }
  const m = /updated in (.+?)\s*$/m.exec(text);
  return { kind: "project", file: m ? m[1] : null, line: m ? `Saved to this project: ${m[1]}` : "Saved to this project." };
}

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many ?? `${one}s`}`;
// "Sent each turn: 1 skill, 6 tools, 0 MCP servers".
export const loadLine = (load) => `${plural(load?.skills ?? 0, "skill")}, ${plural(load?.tools ?? 0, "tool")}, ${plural(load?.mcp_servers ?? 0, "MCP server")}`;

// The check's result as the page shows it: ok, and a line per problem.
export function checkOf(show) {
  const c = show?.check;
  if (!c) return { ok: false, lines: ["No check result."] };
  return { ok: c.ok === true, lines: arr(c.problems).map((p) => String(p?.message ?? p)) };
}

// Add or remove one word in a list (the skill, tool, MCP and machine chips).
export const without = (list, word) => list.filter((x) => x !== word);
export const withWord = (list, word) => {
  const w = String(word ?? "").trim();
  return !w || list.includes(w) ? list : [...list, w];
};
export const toggled = (list, word) => (list.includes(word) ? without(list, word) : [...list, word]);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./templatesmodel.js";
import { registerMod } from "./modreg.js";
registerMod("templatesmodel", SELF_MOD);

/** The project the page shows: the picked one; else the first project on this machine, else the first anywhere (task P30.SS2.SH4.T3: with none picked there was no New agent button). */
export function projectFor(picked, projects) {
  if (picked) return picked;
  const real = (projects ?? []).filter((p) => !p.loose && !p.herdr);
  return (real.find((p) => p.local !== false) ?? real[0])?.slug ?? null;
}
