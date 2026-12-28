// Agent templates (task P23.SS1.SH1.T1; spec .scratch/agent-templates/spec.md, sections 4 and 6).
// One TOML file holds the six section-13 fields of one kind of agent. The built-in library is
// embedded in fleetctl (src/agent-templates-embedded.ts, made by scripts/embed-agent-templates.ts
// from agents/templates/*.toml); a repo adds or overrides templates in <repo>/.fleet/agents/<slug>.toml.
// Standard library plus ./toml.ts; paths go through ./paths.ts.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname } from "node:path";
import { applyKits, type LoadedKit, loadKits } from "./agent-kits.ts";
import { EMBEDDED_AGENT_TEMPLATES } from "./agent-templates-embedded.ts";
import { flagString, parseArgs } from "./args.ts";
import { fleetCommandRepo, getFleetHome, repoName } from "./fleet-home.ts";
import { levelBashProblems } from "./level-bash.ts";
import { joinPath, type Platform } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import { addItem, findRepoRoot, type Plan, readPlan } from "./plan-store.ts";
import {
  type LadderState,
  ladderLines,
  ladderState,
  parseRoute,
  routeInForce,
  setRouteMode,
} from "./route-ladder.ts";
import { resolveTemplateSkills, type SkillsLibraryOptions } from "./skills.ts";
import { parseToml, stringifyToml, type TomlTable } from "./toml.ts";

/**
 * The ranks a template may name, top first: the D31 chain's (src/chain.ts) from the Orchestrator
 * to the Captain, then the Commander and the Fighter's `lieutenant`. `machine` is the First Mate
 * of a machine; `first-mate` is its older name and still passes.
 */
export const TEMPLATE_RANKS = [
  "orchestrator",
  "machine",
  "first-mate",
  "admiral",
  "commodore",
  "captain",
  "commander",
  "lieutenant",
] as const;
export type TemplateRank = (typeof TEMPLATE_RANKS)[number];

/**
 * The ranks of the orchestrator levels (1 to 6 of the chain, spec
 * .scratch/orchestration-layers/spec.md section 2): each plans and delegates and edits no code,
 * so a template of one of these ranks may not allow a tool that edits files.
 */
export const ORCHESTRATOR_RANKS: readonly TemplateRank[] = [
  "orchestrator",
  "machine",
  "first-mate",
  "admiral",
  "commodore",
  "captain",
];

/** The tools that edit files: refused on an orchestrator-level template. */
export const EDIT_TOOLS: readonly string[] = [
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
];

/** The ranks that may name `xhigh` or `max`: the Orchestrator and the First Mate of a machine. */
const TOP_RANKS: readonly string[] = ["orchestrator", "machine", "first-mate"];

/** Efforts a template may name; `xhigh` and `max` are for the First Mate only. */
export const TEMPLATE_EFFORTS = ["low", "medium", "high"] as const;
export const FIRST_MATE_EFFORTS = ["xhigh", "max"] as const;

/** The effort words each Ship Class's program takes (spec section 3). Gemini and Pi take none. */
export const CLASS_EFFORTS: Readonly<Record<string, readonly string[] | null>> =
  {
    "claude-code": ["low", "medium", "high", "xhigh", "max"],
    perplexity: ["low", "medium", "high", "xhigh", "max"],
    antigravity: ["none", "low", "medium", "high", "xhigh", "max"],
    codex: ["low", "medium", "high", "xhigh"],
    opencode: ["low", "medium", "high", "xhigh", "max"],
    // These two say "not supported" when dispatched; any template effort is accepted for them.
    gemini: null,
    pi: null,
  };

/** The models each Ship Class has: a pattern per class. */
export const CLASS_MODELS: Readonly<Record<string, RegExp>> = {
  "claude-code": /^(sonnet|opus|haiku|fable|claude-[a-z0-9.-]+)$/,
  perplexity: /^(sonnet|opus|haiku|fable|claude-[a-z0-9.-]+)$/,
  antigravity: /^(Gemini [A-Z][a-z]+|gemini-[a-z0-9.-]+)$/,
  codex: /^gpt-[a-z0-9.-]+$/,
  opencode: /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9._/-]+$/,
  gemini: /^gemini-[a-z0-9.-]+$/,
  pi: /^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9._/-]+$/,
};

/** MCP servers FleetCommand knows how to give a launch. */
export const KNOWN_MCP_SERVERS: readonly string[] = [
  "context7",
  "chrome-devtools",
  "claude-in-chrome",
  "supabase",
  "rea",
];

/** Tools that change files or run arbitrary commands: refused on a `read_only` template. */
export const WRITE_TOOLS: readonly string[] = [
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "Bash",
];

export const TEMPLATE_MACHINES: readonly string[] = ["pc", "mac", "rog"];

export const REPO_TEMPLATES_DIR = ".fleet/agents";

/** Where a saved template goes: `<repo>/.fleet/agents/<slug>.toml`. */
export function savedTemplatePath(
  repoRoot: string,
  slug: string,
  o: { platform?: Platform; home?: string } = {},
): string {
  return joinPath(
    { platform: o.platform ?? (process.platform as Platform), home: o.home },
    repoRoot,
    ...REPO_TEMPLATES_DIR.split("/"),
    `${slug}.toml`,
  );
}

export class TemplateError extends Error {}

export interface AgentTemplate {
  slug: string;
  title: string;
  rank: TemplateRank;
  role: string;
  class: string;
  model: string;
  effort: string;
  skills: string[];
  machines: string[];
  tools: { allow: string[]; mcp: string[]; read_only: boolean };
  done: { checked_by: string; steps: string };
  brief: { lines: string[] };
  /** The kits the template lists, already merged into the fields above; absent when it lists none. */
  kits?: string[];
  /** A trial template: the one Task it is being proven on (task P29.SS3.SH1.T1). */
  trial?: string;
  /** Cheaper routes by proof (task P29.SS4.SH1.T1): `class:model` entries, most capable first. */
  routes?: string[];
  /** Set when `class` and `model` come from the route record: why this route is in force. */
  route?: {
    why: string;
    /** The prepared model that put the route record out of this start. */
    off?: string;
  };
}

/**
 * The Task a template is still on trial for, or undefined when it is a normal one. A trial ends when that Task is
 * accepted with the template as its agent; with no plan to show that, it is still a trial.
 */
export function trialTask(
  slug: string,
  trial: unknown,
  plan: Plan | undefined,
): string | undefined {
  if (typeof trial !== "string") return undefined;
  const item = plan?.items.find((i) => i.id === trial);
  return item?.accepted !== undefined && item.agent === slug
    ? undefined
    : trial;
}

/**
 * Why a level agent (Admiral, Commodore, Captain) may not save this template (task P29.SS3.SH1.T1): it could widen
 * its own rights or another level's with it. It saves a Commander or Fighter template with nothing the built-in
 * `builder` does not have, and only as a trial.
 */
export function levelSaveProblems(table: TomlTable): string[] {
  const base = parseToml(
    EMBEDDED_AGENT_TEMPLATES.find(([slug]) => slug === "builder")?.[1] ?? "",
  );
  const out: string[] = [];
  const rank = TEMPLATE_RANKS.indexOf(table.rank as TemplateRank);
  if (rank < TEMPLATE_RANKS.indexOf("commander"))
    out.push(`rank "${String(table.rank)}" is above commander`);
  if (table.class !== base.class)
    out.push(`class "${String(table.class)}" is not builder's`);
  for (const key of Object.keys(table))
    if (!(key in base) && key !== "trial")
      out.push(`builder has no setting "${key}"`);
  const tools = isTable(table.tools) ? table.tools : {};
  const mine = base.tools as TomlTable;
  for (const key of Object.keys(tools))
    if (!(key in mine)) out.push(`builder has no setting "tools.${key}"`);
  const allowed = strList(mine.allow) ?? [];
  // A pattern of a tool builder has whole, such as Bash(godot:*), is narrower than that tool.
  for (const entry of strList(tools.allow) ?? [])
    if (
      !allowed.includes(entry) &&
      !(entry.endsWith(")") && allowed.includes(entry.split("(")[0] ?? ""))
    )
      out.push(`builder does not have the tool ${entry}`);
  for (const server of strList(tools.mcp) ?? [])
    if (!(strList(mine.mcp) ?? []).includes(server))
      out.push(`builder does not have the MCP server ${server}`);
  if (typeof table.trial !== "string")
    out.push("it must be saved as a trial: add --trial <task>");
  return out;
}

export interface LoadedTemplate {
  slug: string;
  /** `built-in`, or `repo` for a file in the repo's `.fleet/agents/`. */
  source: "built-in" | "repo";
  /** The file for a repo copy; `agents/templates/<slug>.toml` for a built-in one. */
  path: string;
  /** The text of the file. */
  text: string;
  /** True when this repo copy replaces a built-in template with the same slug. */
  overrides: boolean;
  /** Set when the file is not valid TOML. */
  parseError?: string;
  table?: TomlTable;
  /** Set when a listed kit is unknown or invalid (task P27.SS4.SH1.T1). */
  kitProblems?: string[];
}

/** The built-in templates, from the embedded copy. */
export function builtinTemplates(): LoadedTemplate[] {
  return EMBEDDED_AGENT_TEMPLATES.map(([slug, text]) =>
    loadedTemplate(
      slug,
      "built-in",
      `agents/templates/${slug}.toml`,
      text,
      false,
    ),
  );
}

export function loadedTemplate(
  slug: string,
  source: "built-in" | "repo",
  path: string,
  text: string,
  overrides: boolean,
): LoadedTemplate {
  const t: LoadedTemplate = { slug, source, path, text, overrides };
  try {
    t.table = parseToml(text);
  } catch (e) {
    t.parseError = e instanceof Error ? e.message : String(e);
  }
  return t;
}

/**
 * The templates in force for a repo: the built-in ones, each replaced by the repo's own file of
 * the same slug, plus the repo's extra templates. Sorted by slug.
 */
export function loadTemplates(
  opts: {
    repoRoot?: string;
    builtin?: readonly LoadedTemplate[];
    platform?: Platform;
    home?: string;
    /** Replaces the kit library (tests). */
    kits?: readonly LoadedKit[];
  } = {},
): LoadedTemplate[] {
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home ?? homedir() };
  const bySlug = new Map<string, LoadedTemplate>();
  for (const t of opts.builtin ?? builtinTemplates()) bySlug.set(t.slug, t);
  if (opts.repoRoot !== undefined) {
    const dir = joinPath(p, opts.repoRoot, ...REPO_TEMPLATES_DIR.split("/"));
    if (existsSync(dir)) {
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith(".toml")) continue;
        const slug = name.slice(0, -".toml".length);
        const file = joinPath(p, dir, name);
        bySlug.set(
          slug,
          loadedTemplate(
            slug,
            "repo",
            file,
            readFileSync(file, "utf8"),
            bySlug.has(slug),
          ),
        );
      }
    }
  }
  const out = [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  // A template that lists kits has them merged into its fields (task P27.SS4.SH1.T1).
  if (!out.some((t) => t.table?.kits !== undefined)) return out;
  const kits =
    opts.kits ?? loadKits({ repoRoot: opts.repoRoot, platform, home: p.home });
  return out.map((t) => {
    if (t.table === undefined || t.table.kits === undefined) return t;
    const r = applyKits(t.table, kits);
    return {
      ...t,
      table: r.table,
      ...(r.problems.length > 0 ? { kitProblems: r.problems } : {}),
    };
  });
}

/** Why a `class:model` entry is no route, or undefined when it is one. */
export function routeProblem(route: string): string | undefined {
  const r = parseRoute(route);
  if (r === undefined) return `route "${route}" must be written class:model`;
  const pattern = CLASS_MODELS[r.class];
  if (pattern === undefined)
    return `route "${route}": "${r.class}" is not a Ship Class (${Object.keys(CLASS_MODELS).join(", ")})`;
  if (!pattern.test(r.model))
    return `route "${route}": "${r.model}" is not a model of class ${r.class}`;
  return undefined;
}

const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function isTable(v: unknown): v is TomlTable {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function strList(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string")
    ? (v as string[])
    : undefined;
}

/** Whether a tool-list entry is a write tool: `Edit`, or `Bash` with no pattern. A pattern like `Bash(bun test:*)` is not. */
export function writeToolOf(entry: string): string | undefined {
  const name = entry.split("(")[0]?.trim() ?? entry;
  if (!WRITE_TOOLS.includes(name)) return undefined;
  if (name === "Bash" && entry.includes("(")) return undefined;
  return name;
}

/**
 * Every problem with a template's fields (spec sections 4 and 6), without touching the disk:
 * a missing field is named by its path (`effort`, `tools.allow`), a bad value by what it is.
 * The skills are checked on disk by `checkTemplate`.
 */
export function validateTemplateTable(
  table: TomlTable,
  slugOfFile: string,
): string[] {
  const out: string[] = [];
  const str = (key: string): string | undefined => {
    const v = table[key];
    if (v === undefined) {
      out.push(`missing field: ${key}`);
      return undefined;
    }
    if (typeof v !== "string" || v.trim() === "") {
      out.push(`field ${key} must be a non-empty string`);
      return undefined;
    }
    return v;
  };
  const slug = str("slug");
  if (slug !== undefined) {
    if (!SLUG.test(slug))
      out.push(`slug "${slug}" must be lower-case words joined by -`);
    else if (slug !== slugOfFile)
      out.push(`slug "${slug}" does not match its file name "${slugOfFile}"`);
  }
  const rank = str("rank");
  if (
    rank !== undefined &&
    !(TEMPLATE_RANKS as readonly string[]).includes(rank)
  )
    out.push(`rank "${rank}" must be one of ${TEMPLATE_RANKS.join(", ")}`);
  str("role");
  if (table.kits !== undefined && strList(table.kits) === undefined)
    out.push("field kits must be a list of kit names");
  if (table.title !== undefined && typeof table.title !== "string")
    out.push("field title must be a string");
  const cls = str("class");
  const knownClass = cls !== undefined && cls in CLASS_MODELS;
  if (cls !== undefined && !knownClass)
    out.push(
      `class "${cls}" is not a Ship Class (${Object.keys(CLASS_MODELS).join(", ")})`,
    );
  const model = str("model");
  if (knownClass && model !== undefined) {
    const pattern = CLASS_MODELS[cls] as RegExp;
    if (!pattern.test(model))
      out.push(`model "${model}" is not a model of class ${cls}`);
  }
  const effort = str("effort");
  if (effort !== undefined) {
    const firstMate = rank !== undefined && TOP_RANKS.includes(rank);
    const allowed: readonly string[] = firstMate
      ? [...TEMPLATE_EFFORTS, ...FIRST_MATE_EFFORTS]
      : TEMPLATE_EFFORTS;
    if (!allowed.includes(effort))
      out.push(
        `effort "${effort}" must be one of ${allowed.join(", ")}${firstMate ? "" : " (xhigh and max are for the first-mate rank only)"}`,
      );
    else if (knownClass) {
      const takes = CLASS_EFFORTS[cls];
      if (takes !== null && takes !== undefined && !takes.includes(effort))
        out.push(`effort "${effort}" is not taken by class ${cls}`);
    }
  }
  // skills: may be empty only for a lieutenant
  if (table.skills === undefined) out.push("missing field: skills");
  else {
    const skills = strList(table.skills);
    if (skills === undefined) out.push("field skills must be a list of names");
    else if (skills.length === 0 && rank !== undefined && rank !== "lieutenant")
      out.push(
        "skills is empty: only a lieutenant template may have no skills",
      );
  }
  if (table.machines !== undefined) {
    const machines = strList(table.machines);
    if (machines === undefined) out.push("field machines must be a list");
    else
      for (const m of machines)
        if (!TEMPLATE_MACHINES.includes(m))
          out.push(
            `machine "${m}" must be one of ${TEMPLATE_MACHINES.join(", ")}`,
          );
  }
  if (
    table.trial !== undefined &&
    (typeof table.trial !== "string" || table.trial.trim() === "")
  )
    out.push("field trial must be the id of the Task it is proven on");
  if (table.routes !== undefined) {
    const routes = strList(table.routes);
    if (routes === undefined || routes.length === 0)
      out.push("field routes must be a list of class:model entries");
    else
      for (const r of routes) {
        const bad = routeProblem(r);
        if (bad !== undefined) out.push(bad);
      }
  }
  // [tools]
  const tools = table.tools;
  if (tools === undefined) {
    out.push("missing field: tools.allow", "missing field: tools.mcp");
  } else if (!isTable(tools)) out.push("field tools must be a table");
  else {
    const allow = tools.allow === undefined ? undefined : strList(tools.allow);
    if (tools.allow === undefined) out.push("missing field: tools.allow");
    else if (allow === undefined)
      out.push("field tools.allow must be a list of tool names");
    const mcp = tools.mcp === undefined ? undefined : strList(tools.mcp);
    if (tools.mcp === undefined) out.push("missing field: tools.mcp");
    else if (mcp === undefined)
      out.push("field tools.mcp must be a list of server names");
    else
      for (const s of mcp)
        if (!KNOWN_MCP_SERVERS.includes(s))
          out.push(
            `MCP server "${s}" is not one FleetCommand knows (${KNOWN_MCP_SERVERS.join(", ")})`,
          );
    if (tools.read_only !== undefined && typeof tools.read_only !== "boolean")
      out.push("field tools.read_only must be true or false");
    if (tools.read_only === true && allow !== undefined)
      for (const entry of allow) {
        const w = writeToolOf(entry);
        if (w !== undefined)
          out.push(
            `read_only template has the write tool ${w} on its tool list (${entry})`,
          );
      }
    // An orchestrator level plans and delegates; only task and work item agents change files.
    if (
      allow !== undefined &&
      rank !== undefined &&
      (ORCHESTRATOR_RANKS as readonly string[]).includes(rank)
    )
      for (const entry of allow) {
        const name = entry.split("(")[0]?.trim() ?? entry;
        if (EDIT_TOOLS.includes(name))
          out.push(
            `orchestrator-level template (rank ${rank}) allows ${name} on its tool list (${entry}): an orchestrator edits no code, so take ${name} off tools.allow`,
          );
      }
    // Below the First Mate the shell is held to named commands, or the rule above guards nothing.
    if (allow !== undefined && rank !== undefined)
      out.push(...levelBashProblems(rank, allow));
  }
  // [done]
  const done = table.done;
  if (done === undefined) out.push("missing field: done.steps");
  else if (!isTable(done)) out.push("field done must be a table");
  else if (done.steps === undefined) out.push("missing field: done.steps");
  else if (typeof done.steps !== "string" || done.steps.trim() === "")
    out.push("field done.steps must be a non-empty string");
  if (table.brief !== undefined) {
    const b = table.brief;
    if (
      !isTable(b) ||
      (b.lines !== undefined && strList(b.lines) === undefined)
    )
      out.push("field brief.lines must be a list of lines");
  }
  return out;
}

/** The skill names a (valid enough) template table names. */
export function templateSkills(table: TomlTable): string[] {
  return strList(table.skills) ?? [];
}

export interface TemplateProblem {
  slug: string;
  path: string;
  message: string;
}

/**
 * Check one template: its fields, then each skill it names on this machine (plain names in the
 * skills library, `plugin:skill` names in the plugin cache and the synced plugin folder).
 */
export function checkTemplate(
  t: LoadedTemplate,
  opts: SkillsLibraryOptions = {},
): TemplateProblem[] {
  const at = (message: string): TemplateProblem => ({
    slug: t.slug,
    path: t.path,
    message,
  });
  if (t.parseError !== undefined || t.table === undefined)
    return [at(`not valid TOML: ${t.parseError ?? "unreadable"}`)];
  const problems = [
    ...(t.kitProblems ?? []),
    ...validateTemplateTable(t.table, t.slug),
  ].map(at);
  const names = templateSkills(t.table);
  if (names.length > 0) {
    const { missing } = resolveTemplateSkills(
      names.map((name) => ({ name, sources: [`template ${t.slug}`] })),
      opts,
    );
    for (const m of missing) problems.push(at(m.reason));
  }
  return problems;
}

/** The skill names every template in the list names, with the templates that name each. */
export function allTemplateSkills(
  templates: readonly LoadedTemplate[],
): { name: string; sources: string[] }[] {
  const by = new Map<string, string[]>();
  for (const t of templates) {
    if (t.table === undefined) continue;
    for (const name of templateSkills(t.table)) {
      const list = by.get(name) ?? [];
      list.push(`template ${t.slug}`);
      by.set(name, list);
    }
  }
  return [...by].map(([name, sources]) => ({ name, sources }));
}

/** Parse a loaded template into its typed form; throws TemplateError when it does not check. */
export function toAgentTemplate(t: LoadedTemplate): AgentTemplate {
  if (t.table === undefined)
    throw new TemplateError(`template ${t.slug}: not valid TOML`);
  const bad = [
    ...(t.kitProblems ?? []),
    ...validateTemplateTable(t.table, t.slug),
  ];
  if (bad.length > 0)
    throw new TemplateError(`template ${t.slug}: ${bad.join("; ")}`);
  const g = t.table;
  const tools = g.tools as TomlTable;
  const done = g.done as TomlTable;
  return {
    slug: g.slug as string,
    title: typeof g.title === "string" ? g.title : (g.slug as string),
    rank: g.rank as TemplateRank,
    role: g.role as string,
    class: g.class as string,
    model: g.model as string,
    effort: g.effort as string,
    skills: strList(g.skills) ?? [],
    machines: strList(g.machines) ?? [],
    tools: {
      allow: strList(tools.allow) ?? [],
      mcp: strList(tools.mcp) ?? [],
      read_only: tools.read_only === true,
    },
    done: {
      checked_by: typeof done.checked_by === "string" ? done.checked_by : "",
      steps: done.steps as string,
    },
    brief: {
      lines: strList((g.brief as TomlTable | undefined)?.lines) ?? [],
    },
    ...(strList(g.kits) === undefined ? {} : { kits: strList(g.kits) }),
    ...(typeof g.trial === "string" ? { trial: g.trial } : {}),
    ...(strList(g.routes) === undefined ? {} : { routes: strList(g.routes) }),
  } as AgentTemplate;
}

export interface TemplateCommandOptions extends SkillsLibraryOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  /** Replaces the embedded library (tests). */
  builtin?: readonly LoadedTemplate[];
  /**
   * The connected machines whose skills are checked, each with the skills library it has. Default: this
   * machine only (there is no remote skill lookup yet); a caller that can reach others passes them.
   */
  machines?: readonly TemplateMachine[];
}

/** One connected machine and the skills library options that find its skills. */
export interface TemplateMachine {
  name: string;
  skills?: SkillsLibraryOptions;
}

/** Where a template came from: the built-in library, the project's copy of one, or the project's own. */
export type TemplateSource = "built-in" | "project-override" | "project";

export function templateSource(t: LoadedTemplate): TemplateSource {
  if (t.source === "built-in") return "built-in";
  return t.overrides ? "project-override" : "project";
}

export interface TemplateProblemJson {
  kind: "file" | "field" | "missing-skill";
  message: string;
  /** The skill, for a missing-skill problem. */
  skill?: string;
  /** The machine that lacks it, for a missing-skill problem. */
  machine?: string;
}

export interface TemplateJson {
  slug: string;
  title: string;
  source: TemplateSource;
  path: string;
  /** Every field the file sets (null when the file is not valid TOML). */
  fields: TomlTable | null;
  check: { ok: boolean; problems: TemplateProblemJson[] };
  /** For each skill the template names: found or not on each machine. */
  skills: { name: string; machines: { machine: string; found: boolean }[] }[];
  /** What the template sends on each turn: counts of its skills, tools and MCP servers. */
  load: { skills: number; tools: number; mcp_servers: number };
}

/** The JSON view of one template (`agent template list|show --json`). */
export function templateJson(
  t: LoadedTemplate,
  machines: readonly TemplateMachine[],
): TemplateJson {
  const g = t.table;
  const problems: TemplateProblemJson[] = [];
  if (g === undefined)
    problems.push({
      kind: "file",
      message: `not valid TOML: ${t.parseError ?? "unreadable"}`,
    });
  else
    for (const message of validateTemplateTable(g, t.slug))
      problems.push({ kind: "field", message });
  const names = g === undefined ? [] : templateSkills(g);
  const seen = new Map<string, { machine: string; found: boolean }[]>(
    names.map((n) => [n, []]),
  );
  for (const m of machines) {
    const { missing } =
      names.length === 0
        ? { missing: [] }
        : resolveTemplateSkills(
            names.map((name) => ({ name, sources: [`template ${t.slug}`] })),
            m.skills ?? {},
          );
    const gone = new Map(missing.map((x) => [x.name, x.reason]));
    for (const name of names) {
      const reason = gone.get(name);
      seen.get(name)?.push({ machine: m.name, found: reason === undefined });
      if (reason !== undefined)
        problems.push({
          kind: "missing-skill",
          message: `${reason} on machine ${m.name}`,
          skill: name,
          machine: m.name,
        });
    }
  }
  const tools = isTable(g?.tools) ? g.tools : undefined;
  return {
    slug: t.slug,
    title: typeof g?.title === "string" ? g.title : t.slug,
    source: templateSource(t),
    path: t.path,
    fields: g ?? null,
    check: { ok: problems.length === 0, problems },
    skills: names.map((name) => ({ name, machines: seen.get(name) ?? [] })),
    load: {
      skills: names.length,
      tools: strList(tools?.allow)?.length ?? 0,
      mcp_servers: strList(tools?.mcp)?.length ?? 0,
    },
  };
}

export const TEMPLATE_USAGE = `Usage: fleetctl agent template list [--root <repo>] [--json]
       fleetctl agent template show <slug> [--root <repo>] [--json]
       fleetctl agent template check [slug] [--root <repo>] [--skills-dir <dir>]
       fleetctl agent template route <slug> <class:model> | --mode step-down|fixed [--root <repo>]
       fleetctl agent template set <slug> [--model <model>] [--class <class>] [--effort <effort>] [--skills <skills>] [--tools <tools>] [--mcp <mcp>] [--machines <machines>] [--done <steps>] [--role <role>] [--scope <project|fleet>] [--why <reason>] [--read-only] [--dry-run]`;

function column(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, i) =>
    Math.max(...rows.map((r) => (r[i] ?? "").length)),
  );
  return rows.map((r) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] as number)))
      .join("  "),
  );
}

function summary(t: LoadedTemplate, plan: Plan | undefined): string[] {
  const g = t.table ?? {};
  const s = (k: string): string =>
    typeof g[k] === "string" ? (g[k] as string) : "-";
  const copy =
    t.source === "repo"
      ? t.overrides
        ? `repo copy (overrides built-in) ${t.path}`
        : `repo copy ${t.path}`
      : "built-in";
  const trial = trialTask(t.slug, g.trial, plan);
  return [
    t.slug,
    s("rank"),
    s("class"),
    s("model"),
    s("effort"),
    trial === undefined ? copy : `TRIAL, proving on ${trial}; ${copy}`,
  ];
}

/**
 * The Task description a fleet-scope template change opens with: the whole new template, then the
 * reason, so the reviewer sees what ships and why without reading the flags.
 */
function templateTaskDesc(
  slug: string,
  newText: string,
  reason: string,
): string {
  const text = newText.trimEnd();
  const lines = [
    `Fleet-wide change to agent template ${slug}.`,
    ``,
    `New template:`,
    text,
  ];
  if (reason !== "") lines.push(``, `Why: ${reason}`);
  return lines.join("\n");
}

/** Run `fleetctl agent template list|show|check|set`; returns the exit code. */
export async function runTemplateCommand(
  args: string[],
  o: TemplateCommandOptions,
): Promise<number> {
  const parsed = parseArgs(
    args,
    [
      "root",
      "skills-dir",
      "model",
      "class",
      "effort",
      "skills",
      "tools",
      "mcp",
      "machines",
      "done",
      "role",
      "scope",
      "why",
      "mode",
    ],
    ["json", "read-only", "dry-run"],
  );
  if (parsed.error !== undefined) {
    o.err(`fleetctl agent template: ${parsed.error}`);
    o.err(TEMPLATE_USAGE);
    return 1;
  }
  const [verb, slug, ...extra] = parsed.positional;
  if (
    (verb !== "list" &&
      verb !== "show" &&
      verb !== "check" &&
      verb !== "set" &&
      verb !== "route") ||
    extra.length > (verb === "route" ? 1 : 0) ||
    (verb === "route" && slug === undefined) ||
    (verb === "list" && slug !== undefined) ||
    (verb === "show" && slug === undefined) ||
    (verb === "set" && slug === undefined)
  ) {
    o.err(TEMPLATE_USAGE);
    return 1;
  }
  const repoRoot = flagString(parsed.flags, "root") ?? o.cwd ?? process.cwd();
  const skillsDir = flagString(parsed.flags, "skills-dir");
  const all = loadTemplates({
    repoRoot,
    builtin: o.builtin,
    platform: o.platform,
    home: o.home,
  });
  const json = parsed.flags.get("json") === true;
  let plan: Plan | undefined;
  try {
    plan = readPlan(repoRoot);
  } catch {
    // no plan to read: every trial template is still on trial
  }
  if (json && verb === "check") {
    o.err(TEMPLATE_USAGE);
    return 1;
  }
  const machines: readonly TemplateMachine[] = o.machines ?? [
    {
      name: hostname(),
      skills: {
        ...(skillsDir === undefined ? {} : { skillsDir }),
        platform: o.platform,
        home: o.home,
        fleetHome: o.fleetHome,
        env: o.env,
        ...(o.builtinDir === undefined ? {} : { builtinDir: o.builtinDir }),
      },
    },
  ];
  if (verb === "list" && json) {
    const rows = all.map((t) => {
      const j = templateJson(t, machines);
      const g = t.table ?? {};
      const s = (k: string): string | null =>
        typeof g[k] === "string" ? (g[k] as string) : null;
      return {
        slug: j.slug,
        title: j.title,
        rank: s("rank"),
        class: s("class"),
        model: s("model"),
        effort: s("effort"),
        source: j.source,
        path: j.path,
        check: { ok: j.check.ok, problems: j.check.problems.length },
        load: j.load,
        trial: trialTask(t.slug, g.trial, plan) ?? null,
      };
    });
    o.out(JSON.stringify({ templates: rows }, null, 2));
    return 0;
  }
  if (verb === "list") {
    if (all.length === 0) {
      o.out("no agent templates");
      return 0;
    }
    for (const line of column([
      ["SLUG", "RANK", "HARNESS", "MODEL", "EFFORT", "COPY"],
      ...all.map((t) => summary(t, plan)),
    ]))
      o.out(line);
    return 0;
  }
  const picked = slug === undefined ? all : all.filter((t) => t.slug === slug);
  if (verb === "show" && slug !== undefined && picked.length === 0) {
    o.err(
      `fleetctl agent template: no template named ${slug} (known: ${all.map((t) => t.slug).join(", ") || "none"})`,
    );
    return 1;
  }
  if (verb === "route")
    return await routeVerb(
      all.find((t) => t.slug === slug),
      slug as string,
      { route: extra[0], mode: flagString(parsed.flags, "mode") },
      repoRoot,
      o,
    );
  if (verb === "show" && json) {
    const t = picked[0] as LoadedTemplate;
    const kept = shownRoute(t, repoRoot, o);
    o.out(
      JSON.stringify(
        {
          ...templateJson(t, machines),
          ...(kept === undefined
            ? {}
            : {
                route: {
                  ...kept.state,
                  ladder: kept.routes,
                  in_force: routeInForce(kept.state, kept.routes, kept.rank),
                },
              }),
        },
        null,
        2,
      ),
    );
    return 0;
  }
  if (verb === "show") {
    const t = all.find((t) => t.slug === slug);
    if (!t) {
      o.err(
        `fleetctl agent template: no template named ${slug} (known: ${all.map((t) => t.slug).join(", ") || "none"})`,
      );
      return 1;
    }
    o.out(
      `# ${t.slug}: ${t.source === "repo" ? `repo copy${t.overrides ? " (overrides the built-in one)" : ""}` : "built-in"}, ${t.path}`,
    );
    for (const line of t.text.replace(/\r\n/g, "\n").trimEnd().split("\n"))
      o.out(line);
    // As comments, so what is printed is still the template's TOML.
    const kept = shownRoute(t, repoRoot, o);
    if (kept !== undefined)
      for (const line of ladderLines(kept.state, kept.routes, kept.rank))
        o.out(`# ${line}`);
    return 0;
  }

  // Handle check verb - but exclude set from it
  if (verb === "check") {
    const picked =
      slug === undefined ? all : all.filter((t) => t.slug === slug);
    if (slug !== undefined && picked.length === 0) {
      o.err(
        `fleetctl agent template: no template named ${slug} (known: ${all.map((t) => t.slug).join(", ") || "none"})`,
      );
      return 1;
    }
    let bad = 0;
    for (const t of picked) {
      const problems = checkTemplate(t, {
        ...(skillsDir === undefined ? {} : { skillsDir }),
        platform: o.platform,
        home: o.home,
        fleetHome: o.fleetHome,
        env: o.env,
      });
      for (const x of problems)
        o.err(
          `fleetctl agent template check: template ${x.slug} (${x.path}): ${x.message}`,
        );
      if (problems.length > 0) bad++;
      else o.out(`template ok: ${t.slug} (${t.source})`);
    }
    return bad > 0 ? 1 : 0;
  }

  // Handle the set verb
  if (verb === "set") {
    const scope = flagString(parsed.flags, "scope");
    const why = flagString(parsed.flags, "why");
    const dryRun = parsed.flags.has("dry-run");

    // Validate scope
    if (scope !== undefined && scope !== "project" && scope !== "fleet") {
      o.err(
        `fleetctl agent template set: scope must be 'project' or 'fleet', got '${scope}'`,
      );
      return 1;
    }

    const sl = slug as string;

    // Find the existing template to modify
    const existingTemplate = all.find((t) => t.slug === sl);
    if (!existingTemplate) {
      o.err(`fleetctl agent template set: no template named ${sl}`);
      return 1;
    }

    // Create a deep copy of the template table to make changes
    const table: TomlTable = existingTemplate.table
      ? JSON.parse(JSON.stringify(existingTemplate.table))
      : {};

    applyFieldFlags(table, parsed.flags);

    // Validate the updated template
    const problems = validateTemplateTable(table, sl);
    if (problems.length > 0) {
      o.err(`fleetctl agent template set: invalid changes to ${sl}:`);
      for (const problem of problems) {
        o.err(`  ${problem}`);
      }
      return 1;
    }

    // Check skills on disk
    const checkProblems = checkTemplate(
      { ...existingTemplate, table },
      {
        ...(skillsDir === undefined ? {} : { skillsDir }),
        platform: o.platform,
        home: o.home,
        fleetHome: o.fleetHome,
        env: o.env,
      },
    );

    if (checkProblems.length > 0) {
      o.err(`fleetctl agent template set: template ${sl} has problems:`);
      for (const problem of checkProblems) {
        o.err(`  ${problem.message}`);
      }
      return 1;
    }

    const newText = `${stringifyToml(table)}\n`;
    const reason = why ?? "";

    // If --dry-run, just print what would be done
    if (dryRun) {
      o.out(`Template would be updated with the following content:`);
      o.out(newText);
      if (scope === "fleet") {
        o.out(
          `This would create a FleetCommand Task for the change with reason: ${reason || "(no reason provided)"}`,
        );
      }
      return 0;
    }

    const saved = await saveTemplate({
      slug: sl,
      text: newText,
      scope: scope ?? "project",
      reason,
      repoRoot,
      o,
    });
    if (!saved.ok) {
      o.err(`fleetctl agent template set: ${saved.error}`);
      return 1;
    }
    o.out(
      saved.scope === "project"
        ? `Template ${sl} updated in ${saved.path}`
        : `Task ${saved.taskId} created in FleetCommand's plan for the ${sl} change`,
    );
    return 0;
  }

  return 0;
}

/** The plan a folder belongs to: its repository; the folder itself when it is in none. */
function planHome(dir: string, o: TemplateCommandOptions): string {
  try {
    return findRepoRoot(dir, { platform: o.platform, home: o.home });
  } catch {
    return dir;
  }
}

const routesOf = (t: LoadedTemplate): string[] =>
  strList(t.table?.routes) ?? [];

/** A template's route state for `show`, or undefined when it has no ladder and no mode was set. */
function shownRoute(
  t: LoadedTemplate,
  repoRoot: string,
  o: TemplateCommandOptions,
): { state: LadderState; routes: string[]; rank: string } | undefined {
  const routes = routesOf(t);
  try {
    const root = planHome(repoRoot, o);
    const at = { platform: o.platform, home: o.home };
    const state = ladderState(readPlan(root, at), root, t.slug, routes, at);
    return state === undefined
      ? undefined
      : { state, routes, rank: String(t.table?.rank) };
  } catch (e) {
    o.err(
      `fleetctl agent template show: ${e instanceof Error ? e.message : e}`,
    );
    return undefined;
  }
}

/** `template route <slug> <class:model>` (mode `owner`) and `template route <slug> --mode step-down|fixed`. */
async function routeVerb(
  t: LoadedTemplate | undefined,
  slug: string,
  a: { route: string | undefined; mode: string | undefined },
  repoRoot: string,
  o: TemplateCommandOptions,
): Promise<number> {
  const fail = (why: string): number => {
    o.err(`fleetctl agent template route: ${why}`);
    return 1;
  };
  if (t === undefined) return fail(`no template named ${slug}`);
  if ((a.route === undefined) === (a.mode === undefined))
    return fail("name a route (class:model) or --mode step-down|fixed");
  if (a.mode !== undefined && a.mode !== "step-down" && a.mode !== "fixed")
    return fail(`--mode must be step-down or fixed, got "${a.mode}"`);
  const bad = a.route === undefined ? undefined : routeProblem(a.route);
  if (bad !== undefined) return fail(bad);
  try {
    const at = { platform: o.platform, home: o.home };
    const root = planHome(repoRoot, o);
    await setRouteMode(
      root,
      slug,
      a.route === undefined
        ? { mode: a.mode as "step-down" | "fixed" }
        : { owner: a.route },
      at,
    );
    const state = ladderState(
      readPlan(root, at),
      root,
      slug,
      routesOf(t),
      at,
    ) as LadderState;
    const now = routeInForce(state, routesOf(t), String(t.table?.rank));
    o.out(
      `${slug}: route mode ${state.mode}; ${now === undefined ? "its own class and model" : `route ${now.route}`}`,
    );
    return 0;
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

function csv(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Apply the field flags `template set` and `template new` share onto a template table, in place:
 * --model, --class, --effort, --role, --title, --skills, --tools, --mcp, --machines, --done and
 * --read-only. A list flag replaces the list (comma separated); a flag that is absent changes nothing.
 */
export function applyFieldFlags(
  table: TomlTable,
  flags: ReadonlyMap<string, string | true>,
): void {
  const text = (name: string): string | undefined => {
    const v = flags.get(name);
    return typeof v === "string" ? v : undefined;
  };
  for (const key of ["model", "class", "effort", "role", "title", "rank"]) {
    const v = text(key);
    if (v !== undefined) table[key] = v;
  }
  const skills = text("skills");
  if (skills !== undefined) table.skills = csv(skills);
  const machines = text("machines");
  if (machines !== undefined) table.machines = csv(machines);
  const tools = text("tools");
  const mcp = text("mcp");
  const toolsTable = (): TomlTable => {
    if (!isTable(table.tools)) table.tools = {};
    return table.tools as TomlTable;
  };
  if (tools !== undefined) toolsTable().allow = csv(tools);
  if (mcp !== undefined) toolsTable().mcp = csv(mcp);
  if (flags.get("read-only") === true) toolsTable().read_only = true;
  const done = text("done");
  if (done !== undefined) {
    if (!isTable(table.done)) table.done = {};
    (table.done as TomlTable).steps = done;
  }
}

export type SaveScope = "project" | "fleet";

export type SaveResult =
  | { ok: true; scope: "project"; path: string }
  | { ok: true; scope: "fleet"; taskId: string }
  | { ok: false; error: string };

/**
 * The one writer for a template that has passed its check (ADR 0013 / D4), used by `template set` and
 * `template new`. `project` writes <repo>/.fleet/agents/<slug>.toml at once. `fleet` writes no file:
 * it adds a Task to FleetCommand's plan whose description holds the whole template and the reason.
 * It prints nothing; the caller says what happened.
 */
export async function saveTemplate(a: {
  slug: string;
  text: string;
  scope: SaveScope;
  reason: string;
  repoRoot: string;
  o: Pick<TemplateCommandOptions, "platform" | "home" | "env" | "fleetHome">;
}): Promise<SaveResult> {
  const { slug, text, scope, reason, repoRoot, o } = a;
  if (scope === "project") {
    const file = savedTemplatePath(repoRoot, slug, {
      platform: o.platform,
      home: o.home,
    });
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text, "utf8");
    } catch (e) {
      return { ok: false, error: `failed to write template file: ${e}` };
    }
    return { ok: true, scope, path: file };
  }
  const fleetHome = o.home ?? homedir();
  // The fleet home is where FLEET_HOME or the repo layout says, not the user's home folder: with FLEET_HOME
  // set, the home folder never names a FleetCommand repo and the Task could not be opened.
  const fleetRepo =
    fleetCommandRepo(fleetHome, { env: o.env, fleetHome: o.fleetHome }) ??
    fleetCommandRepo(
      getFleetHome({
        env: o.env,
        fleetHome: o.fleetHome,
        home: o.home,
        platform: o.platform,
      }),
      { env: o.env, fleetHome: o.fleetHome, home: o.home },
    );
  if (fleetRepo === null)
    return {
      ok: false,
      error:
        "no FleetCommand repository found; a fleet-scope change needs one (run this inside a FleetCommand checkout, or set FLEET_HOME)",
    };
  try {
    const item = await addItem(
      fleetRepo,
      {
        level: "task",
        title: `Agent template ${slug}: fleet-wide change`,
        desc: templateTaskDesc(slug, text, reason),
        status: "todo",
      },
      {
        platform: o.platform,
        home: fleetHome,
        newPlan: emptyPlan(repoName(fleetRepo, o.platform)),
        adhoc: true,
      },
    );
    return { ok: true, scope, taskId: item.id };
  } catch (e) {
    return { ok: false, error: `failed to create FleetCommand Task: ${e}` };
  }
}
