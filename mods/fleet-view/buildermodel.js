// The New agent builder (task P27.SS4.SH1.T3; mock-up 5, owner decisions D1 and D5, ADR 0013): the pure part.
// One draft holds every choice; every way of building (one page now, step by step and describe the job in
// P27.SS4.SH1.T5) reads and writes that same draft, so a user can switch way without losing a choice.
// A draft turns into the `fleetctl agent template new` call (dry-run for the live preview, real for the save);
// the preview is fleetctl's own `--dry-run --json` answer, never a copy of its rules made here.
// No UI and no fleetctl in this file, so a test can check all of it.
import { oneLine } from "./templatesmodel.js";

export const WAYS = [
  { id: "page", title: "One page", ready: true },
  { id: "steps", title: "Step by step", ready: true },
  { id: "describe", title: "Describe the job", ready: true },
];
// Step by step (task P27.SS4.SH1.T5): the owner's five steps. Each is a section of the same draft.
export const STEPS = [
  { id: "from", title: "Start from", hint: "Pick the template to copy, and name the new agent." },
  { id: "role", title: "Role and model", hint: "What it does and which model runs it." },
  { id: "kits", title: "Kits and tools", hint: "Kits, skills, tools and MCP servers." },
  { id: "machines", title: "Machines and done", hint: "Where it may run, and what done means." },
  { id: "review", title: "Review and save", hint: "Read the agent this makes, then save it." },
];

// What stops Next on a step (empty: go on). Step one needs a valid name; the steps after it need the check, which is
// fleetctl's own dry run, to pass for the choices made so far (a choice that fails is shown before the user goes on).
export function stepProblems(step, draft, preview) {
  const id = STEPS[step]?.id;
  if (id === "from") { const s = slugProblem(draft?.slug); return s ? [s] : []; }
  if (id === "review") return saveBlockers(draft, preview);
  if (!preview) return ["Checking…"];
  if (preview.refused) return [preview.refused];
  if (!preview.ok) return preview.problems.length ? preview.problems : ["The check fails."];
  return [];
}
// The name the preview uses until the user has typed one (fleetctl needs a name to build anything).
export const PREVIEW_SLUG = "new-agent-preview";
// The same rule as fleetctl's (src/agent-template-new.ts): lower-case words joined by -.
export const SLUG_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
// Every rank of the chain a template can have, top first (src/agent-templates.ts TEMPLATE_RANKS; its older name `first-mate`
// is `machine`), each with the rule the guard holds it to (src/level-bash.ts, src/level-template.ts). A test keeps the two alike.
const OWNER_FACING = "Plans and delegates; edits no code. Edit, Write, MultiEdit and NotebookEdit are refused.";
const held = (below) => `Plans and delegates; edits no code. Every tool call is checked: only the tools listed run, the shell runs only the fleetctl and read-only commands listed, and it sets done only what is below its ${below}. Runs on claude-code or perplexity.`;
export const RANKS = [
  ["orchestrator", "Orchestrator", OWNER_FACING],
  ["machine", "First Mate", OWNER_FACING],
  ["admiral", "Admiral", held("Planet")],
  ["commodore", "Commodore", held("Space Station")],
  ["captain", "Captain", held("Ship")],
  ["commander", "Commander", "Builds one Task in its own isolated copy; may edit files and run commands there."],
  ["lieutenant", "Lieutenant (flies a Fighter)", "Does one narrow job for its Commander, with only the tools that job needs."],
];
export const rankId = (rank) => (rank === "first-mate" ? "machine" : rank);
export const rankRule = (rank) => RANKS.find(([id]) => id === rankId(rank))?.[2] ?? "";
// An orchestrator's rank on another kind of template fails the check (it may edit): the template to start from instead.
export const rankStart = (rank, from, preview) => {
  const id = rankId(rank);
  return preview?.fields && !preview.ok && id !== from && !["commander", "lieutenant"].includes(id) && RANKS.some(([r]) => r === id) ? id : "";
};

const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (typeof x === "string" ? x : "");
// "" and null mean "leave it to the template it starts from"; a value means "I chose this".
export function blankDraft() {
  return {
    slug: "", from: "", kits: [], title: "", rank: "", role: "", class: "", model: "", effort: "",
    skills: null, tools: null, mcp: null, readOnly: false, machines: null, done: "",
  };
}

export function slugProblem(slug) {
  const s = String(slug ?? "").trim();
  if (!s) return "Give it a name: lower-case words joined by -";
  if (!SLUG_RE.test(s)) return `"${s}" must be lower-case words joined by - (for example godot-netcode)`;
  return "";
}

// The `agent template new` call. `dryRun` is the live preview (nothing written); otherwise it is the save, with its scope.
export function newCall(draft, { dryRun = true, scope = "project", why = "", root = "" } = {}) {
  const d = draft ?? blankDraft();
  const slug = String(d.slug ?? "").trim() || PREVIEW_SLUG;
  const o = {};
  if (d.from) o.from = d.from;
  if (arr(d.kits).length) o.kit = d.kits;
  if (str(d.title).trim()) o.title = oneLine(d.title);
  for (const k of ["rank", "class", "model", "effort"]) if (str(d[k]).trim()) o[k] = d[k].trim();
  if (str(d.role).trim()) o.role = oneLine(d.role);
  if (d.skills) o.skills = d.skills.join(",");
  if (d.tools) o.tools = d.tools.join(",");
  if (d.mcp) o.mcp = d.mcp.join(",");
  if (d.machines) o.machines = d.machines.join(",");
  if (str(d.done).trim()) o.done = oneLine(d.done);
  if (d.readOnly) o["read-only"] = true;
  if (root) o.root = root;
  if (dryRun) o["dry-run"] = true;
  else {
    o.scope = scope === "fleet" ? "fleet" : "project";
    if (o.scope === "fleet" && str(why).trim()) o.why = why.trim();
  }
  o.json = true;
  return { positional: ["agent", "template", "new", slug], options: o };
}

// What fleetctl answered, as the page shows it. A check that fails still prints its JSON (exit 1), so the
// answer is read from the output too; no JSON at all is fleetctl refusing the call (a name already taken, an unknown kit).
export function previewOf(r) {
  let j = r?.json ?? null;
  if (!j && r?.out) { try { const p = JSON.parse(r.out); if (p && typeof p === "object") j = p; } catch {} }
  if (j && j.fields) {
    const problems = arr(j.check?.problems).map((p) => String(p?.message ?? p));
    return {
      ok: j.check?.ok === true, fields: j.fields, text: str(j.text), problems,
      dropped: arr(j.dropped_write_tools).map(String), saved: j.saved === true, path: str(j.path), task: str(j.task), error: str(j.error), refused: "",
    };
  }
  const reason = String(r?.err || r?.error?.message || "fleetctl gave no answer").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^usage:/i.test(l))[0] ?? "fleetctl gave no answer";
  return { ok: false, fields: null, text: "", problems: [], dropped: [], saved: false, path: "", task: "", error: "", refused: reason.replace(/^fleetctl agent template new:\s*/, "") };
}

// Every line the check panel shows: what passed (with ticks) is derived from the fields; what failed is fleetctl's words.
export function checkLines(p) {
  if (!p) return [];
  if (p.refused) return [{ ok: false, text: p.refused }];
  const out = p.problems.map((text) => ({ ok: false, text }));
  if (!p.fields) return out;
  if (p.ok) {
    const f = p.fields;
    out.push({ ok: true, text: `every skill is found on every machine${arr(f.skills).length ? "" : " (it has none)"}` });
    out.push({ ok: true, text: `${f.model} fits ${f.class}; ${f.effort} is allowed` });
    out.push({ ok: true, text: `${arr(f.tools?.mcp).length ? "every MCP server is one FleetCommand knows" : "no MCP server asked for"}` });
    out.push({ ok: true, text: f.tools?.read_only ? "read-only: no tool that changes files" : "has the tools its job needs" });
  }
  return out;
}

// "Sent each turn: 2 skills, 6 tools, 1 MCP server", counted from the preview's fields (the same counts `template list` gives).
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many ?? `${one}s`}`;
export function loadOf(fields) {
  return { skills: arr(fields?.skills).length, tools: arr(fields?.tools?.allow).length, mcp_servers: arr(fields?.tools?.mcp).length };
}
export const loadLine = (l) => `${plural(l.skills, "skill")}, ${plural(l.tools, "tool")}, ${plural(l.mcp_servers, "MCP server")}`;

// Can it be saved? Only a named agent whose check passes; the reasons it cannot are returned.
export function saveBlockers(draft, preview) {
  const out = [];
  const s = slugProblem(draft?.slug);
  if (s) out.push(s);
  if (!preview) out.push("Checking…");
  else if (preview.refused) out.push(preview.refused);
  else if (!preview.ok) out.push(...(preview.problems.length ? preview.problems : ["The check fails."]));
  return out;
}

// The same in a few words, for the line beside Save: a missing name, a check still running, or how many problems it found.
export function whyNotSaved(draft, preview) {
  const name = slugProblem(draft?.slug);
  if (name) return name;
  if (!preview) return "Checking…";
  if (preview.refused || preview.ok) return preview.refused;
  const n = preview.problems.length;
  return n ? `The check fails: fix the ${n === 1 ? "problem" : `${n} problems`} listed above` : "The check fails";
}

// `fleetctl agent kit list` prints a table: SLUG, TITLE, COPY, WHAT, separated by two or more spaces.
export function kitsOfList(text) {
  const lines = String(text ?? "").split(/\r?\n/).filter((l) => l.trim());
  return lines.filter((l) => !/^SLUG\s/.test(l)).map((l) => {
    const c = l.trim().split(/\s{2,}/);
    return c.length >= 4 ? { slug: c[0], title: c[1], copy: c[2], what: c.slice(3).join("  ") } : null;
  }).filter(Boolean);
}
// `fleetctl agent kit show <slug>`: a header line, then `skills = [...]`, `tools = [...]`, `mcp = [...]`, `read_only = ...`.
export function kitDetailOf(text) {
  const out = { skills: [], tools: [], mcp: [], readOnly: false };
  for (const l of String(text ?? "").split(/\r?\n/)) {
    const m = /^(skills|tools|mcp)\s*=\s*(\[.*\])\s*$/.exec(l.trim());
    if (m) { try { out[m[1]] = arr(JSON.parse(m[2])).map(String); } catch {} }
    if (/^read_only\s*=\s*true/.test(l.trim())) out.readOnly = true;
  }
  return out;
}
// One line for a kit chip: "tdd skill; Bash(bun test:*)".
export function kitSummary(d) {
  const parts = [];
  if (d.skills.length) parts.push(d.skills.map((s) => s.split(":").pop()).join(", "));
  if (d.tools.length) parts.push(d.tools.join(", "));
  if (d.mcp.length) parts.push(`${d.mcp.join(", ")} MCP`);
  if (d.readOnly) parts.push("read-only");
  return parts.join("; ");
}

// The list a chip row edits. The first change copies what the preview shows (the template's own list and what the kits add),
// then the draft owns the list and sends it whole; kits chosen later still add to it.
export const listOf = (draft, key, preview) => draft[key] ?? (key === "tools" ? arr(preview?.fields?.tools?.allow) : key === "mcp" ? arr(preview?.fields?.tools?.mcp) : arr(preview?.fields?.[key])).map(String);
export const addTo = (draft, key, preview, word) => {
  const w = String(word ?? "").trim();
  const cur = listOf(draft, key, preview);
  return !w || cur.includes(w) ? cur : [...cur, w];
};
export const removeFrom = (draft, key, preview, word) => listOf(draft, key, preview).filter((x) => x !== word);
export const toggled = (list, word) => (list.includes(word) ? list.filter((x) => x !== word) : [...list, word]);

// "Use on a Task...": the call that sets a Task's agent field.
export const useOnTaskCall = (taskId, slug, root = "") => ({ positional: ["plan", "set", String(taskId).trim()], options: { agent: slug, ...(root ? { root } : {}) } });

// ---- Describe the job (task P27.SS4.SH1.T5): `fleetctl agent template draft "<the job>" [--from <slug>] --json`.
// It asks one cheap model and prints a draft with its check; it never saves. Names that do not exist are dropped and listed.
export function draftCall(job, { from = "", root = "" } = {}) {
  const o = { json: true };
  if (from) o.from = from;
  if (root) o.root = root;
  return { positional: ["agent", "template", "draft", String(job ?? "").trim()], options: o };
}

// What the draft command answered. It prints its JSON even when the check fails (exit 1), so the output is read too;
// no JSON is fleetctl refusing (no job, the model not reachable, an answer that was not a template).
export function draftOf(r) {
  let j = r?.json ?? null;
  if (!j && r?.out) { try { const p = JSON.parse(r.out); if (p && typeof p === "object") j = p; } catch {} }
  if (j && j.draft) {
    const d = j.draft;
    return {
      ok: true, refused: "", check: j.check?.ok === true,
      draft: {
        slug: str(d.slug), from: str(d.from), kits: arr(d.kits).map(String), role: str(d.role), model: str(d.model), effort: str(d.effort),
        skills: arr(d.skills).map(String), tools: arr(d.tools).map(String), mcp: arr(d.mcp).map(String), read_only: d.read_only === true, done: str(d.done),
      },
      dropped: arr(j.dropped).map((x) => ({ kind: str(x?.kind), name: str(x?.name) })).filter((x) => x.name),
    };
  }
  const reason = String(r?.err || r?.error?.message || "fleetctl gave no answer").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^usage:/i.test(l))[0] ?? "fleetctl gave no answer";
  return { ok: false, refused: reason.replace(/^fleetctl agent template draft:\s*/, ""), check: false, draft: null, dropped: [] };
}

// Put a drafted template into the shared draft. What the draft says replaces what was there; what it does not cover (title, rank,
// program, machines) stays as the user had it, and a name the user typed is kept. An empty list means "the template's own", as the
// command line's draft does. The text boxes (name, role, model, done) are set by the caller from the result.
export function applyDraft(draft, drafted) {
  const d = { ...(draft ?? blankDraft()) };
  const x = drafted;
  if (!x) return d;
  if (!str(d.slug).trim() && x.slug) d.slug = x.slug;
  d.from = x.from; d.kits = [...x.kits];
  d.role = x.role; d.model = x.model; d.effort = x.effort; d.done = x.done;
  d.skills = x.skills.length ? [...x.skills] : null;
  d.tools = x.tools.length ? [...x.tools] : null;
  d.mcp = x.mcp.length ? [...x.mcp] : null;
  d.readOnly = x.read_only === true;
  return d;
}

// "skill foo, tool Bar" for the list of what was dropped.
export const droppedLine = (xs) => arr(xs).map((x) => `${x.kind ? `${x.kind} ` : ""}${x.name}`).join(", ");

// What the real save said, from fleetctl's JSON.
export function savedLine(p, scope) {
  if (!p?.saved) return "";
  return scope === "fleet"
    ? `Opened FleetCommand Task ${p.task || "(see the plan)"}: the built-in template is added when that Task is reviewed and shipped.`
    : `Saved to this project: ${p.path}`;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./buildermodel.js";
import { registerMod } from "./modreg.js";
registerMod("buildermodel", SELF_MOD);
