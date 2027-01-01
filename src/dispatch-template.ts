// Starting a Commander from an agent template (task P23.SS1.SH1.T5; spec
// .scratch/agent-templates/spec.md, sections 5 and 6). Which template a dispatch uses, in order
// (`--agent`, the Task's `agent` field, the assignee's card), what `--class` and `--model` may
// change for one run, every refusal that comes before anything is created, and the "How you are
// built" block of the brief. Standard library plus the template loader.

import type { ShipClass } from "./adapters.ts";
import {
  type AgentTemplate,
  CLASS_MODELS,
  type LoadedTemplate,
  loadTemplates,
  templateSkills,
  toAgentTemplate,
  validateTemplateTable,
  WRITE_TOOLS,
} from "./agent-templates.ts";
import type { BriefKind } from "./brief.ts";
import { DispatchError } from "./dispatch.ts";
import { toolName } from "./harness-limits.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";
import type { RosterAgent } from "./roster.ts";
import { ladderState, parseRoute, routeInForce } from "./route-ladder.ts";
import { resolveTemplateSkills, type SkillsLibraryOptions } from "./skills.ts";
import {
  isWellFormedSkillName,
  type PluginInstaller,
  settleTemplateSkills,
  type WantedSkills,
} from "./template-skills.ts";

/** The template a dispatch falls back to, with a warning, until the backfill (ticket 07) is done. */
export const FALLBACK_TEMPLATE = "builder";

/** Where the template in force was named. */
export type TemplateSource = "flag" | "task" | "card" | "fallback" | "level";

export interface TemplateChoice {
  slug: string;
  source: TemplateSource;
  /** The model the Task was prepared with for this template: somebody's own choice, so no route record applies. */
  prepared?: string;
}

/**
 * The template slug for a dispatch: `--agent`, else the Task's `agent`, else the template of the
 * assignee's card. Undefined when none names one (the caller falls back to `builder`).
 */
export function chooseTemplateSlug(
  flag: string | undefined,
  item: Pick<PlanItem, "agent" | "assignee" | "prepared">,
  roster: readonly RosterAgent[],
): TemplateChoice | undefined {
  if (flag !== undefined) return { slug: flag, source: "flag" };
  if (item.agent !== undefined)
    return {
      slug: item.agent,
      source: "task",
      ...(item.prepared?.model === undefined
        ? {}
        : { prepared: item.prepared.model }),
    };
  if (item.assignee !== undefined) {
    const card = roster.find((a) => a.name === item.assignee);
    if (card?.template !== undefined && card.template !== "")
      return { slug: card.template, source: "card" };
  }
  return undefined;
}

/** Plain words for where a template was named. */
export function sourceWords(source: TemplateSource, task?: string): string {
  switch (source) {
    case "flag":
      return "--agent";
    case "task":
      return `the agent field of ${task ?? "the Task"}`;
    case "card":
      return "the assignee's card";
    case "fallback":
      return "no template named";
    case "level":
      return "its level in the chain of command";
  }
}

export interface LoadedChoice {
  template: AgentTemplate;
  source: TemplateSource;
  /** What to say to the owner (the fallback's warning). */
  warnings: string[];
}

/** A chosen template and what its (wanted) skills came to on this machine. */
export interface ChosenTemplate {
  template: AgentTemplate;
  /** Missing skills the run starts without, plugins installed for it, installs that failed. */
  skills: WantedSkills;
}

/**
 * Load the template a choice names (the repo's over the built-in one) and check it on this
 * machine. An unknown template, or one whose fields fail the check, is refused and the message
 * says what to run. Its skills are wanted, not required (task P10.SS1.SH1.T177): a missing
 * plugin skill is installed when this machine can, else the run starts without it and the
 * result says which; only a malformed skill name refuses.
 */
export function loadChosenTemplate(
  choice: TemplateChoice,
  o: {
    repoRoot?: string;
    home?: string;
    install?: PluginInstaller | false;
    /** The templates to choose from, in place of the repo's files (an orchestrator level's). */
    templates?: readonly LoadedTemplate[];
  } & SkillsLibraryOptions,
): ChosenTemplate {
  const all =
    o.templates ??
    loadTemplates({
      repoRoot: o.repoRoot,
      ...(o.home === undefined ? {} : { home: o.home }),
      ...(o.platform === undefined ? {} : { platform: o.platform }),
    });
  const found = all.find((t) => t.slug === choice.slug);
  if (found === undefined)
    throw new DispatchError(
      "unknown_template",
      `no agent template "${choice.slug}" (named by ${sourceWords(choice.source)}); known: ${all.map((t) => t.slug).join(", ")}; run fleetctl agent template list`,
    );
  const problems =
    found.table === undefined
      ? [`not valid TOML: ${found.parseError ?? "unreadable"}`]
      : validateTemplateTable(found.table, found.slug);
  const names = found.table === undefined ? [] : templateSkills(found.table);
  for (const name of names)
    if (!isWellFormedSkillName(name, o.platform))
      problems.push(`invalid skill name "${name}"`);
  if (problems.length > 0)
    throw new DispatchError(
      "bad_template",
      `agent template ${choice.slug} fails its check: ${problems.join("; ")}; run fleetctl agent template check ${choice.slug}`,
    );
  // The fallback's skills are not looked up: it only warns until the backfill is done.
  const skills: WantedSkills =
    choice.source === "fallback"
      ? { missing: [], installed: [], installFailed: [] }
      : settleTemplateSkills(names, found.slug, o);
  const template = toAgentTemplate(found);
  return {
    template:
      o.templates === undefined && o.repoRoot !== undefined
        ? onItsRoute(template, o.repoRoot, { ...o, prepared: choice.prepared })
        : template,
    skills,
  };
}

/**
 * The template with the class and model of the route in force (task P29.SS4.SH1.T1), read from the plan home's route
 * record. A template with no `routes` whose mode was never set comes back as it is. No other route is ever tried.
 */
export function onItsRoute(
  template: AgentTemplate,
  repoRoot: string,
  o: {
    home?: string;
    platform?: SkillsLibraryOptions["platform"];
    /** The Task's prepared model: the template keeps its own class and model and says why. */
    prepared?: string;
  } = {},
): AgentTemplate {
  const at = { home: o.home, platform: o.platform };
  // An isolated copy has no plan of its own: it is its repository's.
  let root = repoRoot;
  try {
    root = resolveSpacedock(repoRoot, o.platform, o.home).root;
  } catch {
    // not a repository: the folder itself
  }
  const routes = template.routes ?? [];
  let now: ReturnType<typeof routeInForce>;
  try {
    const state = ladderState(
      readPlan(root, at),
      root,
      template.slug,
      routes,
      at,
    );
    now =
      state === undefined
        ? undefined
        : routeInForce(state, routes, template.rank);
  } catch (e) {
    throw new DispatchError(
      "bad_route",
      e instanceof Error ? e.message : String(e),
    );
  }
  const route = now === undefined ? undefined : parseRoute(now.route);
  if (now === undefined || route === undefined) return template;
  return o.prepared !== undefined
    ? {
        ...template,
        route: {
          why: `the Task was prepared with model ${o.prepared}, so the route record is out for this start and it counts neither up nor down`,
          off: o.prepared,
        },
      }
    : {
        ...template,
        class: route.class,
        model: route.model,
        route: { why: now.why },
      };
}

/** Whether a run is on the template's route, so its outcome counts for the ladder. */
export function onLadderRoute(
  template: Pick<AgentTemplate, "class" | "model" | "route">,
  className: string,
  model: string | undefined,
): boolean {
  return (
    template.route !== undefined &&
    template.route.off === undefined &&
    className === template.class &&
    model === template.model
  );
}

/** Whether a class can hold a tool list that keeps a worker read-only (spec section 6). */
export function enforcesReadOnly(cls: Pick<ShipClass, "limits">): boolean {
  return cls.limits !== undefined;
}

export interface RunChoice {
  /** The class the run uses. */
  className: string;
  /** The model the run uses; undefined lets the class pick its own. */
  model: string | undefined;
}

/**
 * What one run uses: the template's class and model, unless `--class` or `--model` is given. The
 * override is allowed only to a model the class has (`CLASS_MODELS`), and a read-only template
 * only to a class that can enforce read-only. Anything else is refused with what to run.
 */
export function runChoice(
  template: AgentTemplate,
  flags: { class?: string; model?: string },
  classOf: (name: string) => Pick<ShipClass, "limits" | "name">,
  /** The builder fallback: `--class` and `--model` keep their old, unchecked meaning. */
  lenient = false,
): RunChoice {
  if (lenient)
    return {
      className: flags.class ?? template.class,
      model:
        flags.model ??
        (flags.class === undefined || flags.class === template.class
          ? template.model
          : undefined),
    };
  const className = flags.class ?? template.class;
  let model: string | undefined;
  if (flags.model !== undefined) model = flags.model;
  else if (className === template.class) model = template.model;
  else model = undefined;
  if (className !== template.class && template.tools.read_only) {
    if (!enforcesReadOnly(classOf(className)))
      throw new DispatchError(
        "read_only_class",
        `template ${template.slug} is read-only and ${className} cannot hold a read-only tool list; run without --class ${className} (the template's class is ${template.class})`,
      );
  }
  if (model !== undefined) {
    const allowed = CLASS_MODELS[className];
    if (allowed !== undefined && !allowed.test(model))
      throw new DispatchError(
        "model_not_allowed",
        `--model ${model}: ${className} has no such model for template ${template.slug}; run with a ${className} model (the template's is ${template.model})`,
      );
  }
  return { className, model };
}

/** Whether a Task's description has try-it steps: a "Try it" heading or line with something after it. */
export function hasTryItSteps(desc: string): boolean {
  const m = /(^|\n|\s)try it\b[:.]?\s*([\s\S]*)/i.exec(desc);
  if (m === null) return false;
  return /\S/.test(m[2] ?? "");
}

/** Whether a Task has try-it steps: those it was prepared with, or its description's. */
export const hasTrySteps = (
  item: Pick<PlanItem, "desc" | "prepared">,
): boolean => item.prepared !== undefined || hasTryItSteps(item.desc);

/** The fleet's machine names and aliases, as the charter names them (task P10.SS1.SH1.T180). */
const MACHINE_ALIASES: Record<string, readonly string[]> = {
  mac: ["mac", "macos", "darwin", "macstudios-mac-studio"],
  pc: ["pc", "windows", "win32", "prince-desktop"],
  rog: ["rog", "linux"],
};

/** Whether a template's machine (mac, pc, rog) names `here`, a Sector or OS name, by any alias. */
export function machineMatches(templateMachine: string, here: string): boolean {
  const want = templateMachine.toLowerCase();
  const got = here.toLowerCase();
  return want === got || (MACHINE_ALIASES[want] ?? []).includes(got);
}

/** Whether two machine names are one machine's, by any alias. */
export function sameMachine(a: string, b: string): boolean {
  return (
    a.toLowerCase() === b.toLowerCase() ||
    Object.keys(MACHINE_ALIASES).some(
      (m) => machineMatches(m, a) && machineMatches(m, b),
    )
  );
}

/**
 * Whether a template's tools can change a file: not read-only, and its allow list (when it has
 * one, the harness is held to it) names a write tool. A `Bash(...)` pattern is not one.
 */
export function canWrite(template: Pick<AgentTemplate, "tools">): boolean {
  const { read_only, allow } = template.tools;
  return (
    !read_only &&
    (allow.length === 0 || allow.some((t) => WRITE_TOOLS.includes(t)))
  );
}

/** Why a Task must change files. */
export type WritesBecause = "findings" | "files" | "build";

/** A `Files:` line of a description that names something. */
const FILES_LINE = /^[ \t]*files:[ \t]*(?!(?:none|no files?)\b)\S/im;

/**
 * Why a Task must change files (task P30.SS2.SH5.T4), or undefined when nothing says it must: a
 * REA or findings Task writes its report, its `Files:` line names what it changes, or `--kind
 * build` was asked for. The words of a description are never guessed from.
 */
export function mustChangeFiles(
  item: Pick<PlanItem, "desc" | "findings" | "kind">,
  buildNamed: boolean,
): WritesBecause | undefined {
  if (item.kind === "rea" || item.findings !== undefined) return "findings";
  if (FILES_LINE.test(item.desc)) return "files";
  return buildNamed ? "build" : undefined;
}

/**
 * The kind a start is. A template that cannot write is a scout start by itself when nothing says
 * the Task must change files: the Director, loops, workflows and FleetView name no kind.
 */
export function startKind(o: {
  kind: BriefKind;
  named: boolean;
  template: Pick<AgentTemplate, "tools"> | undefined;
  item: Pick<PlanItem, "desc" | "findings" | "kind">;
}): BriefKind {
  return o.kind === "build" &&
    o.template !== undefined &&
    !canWrite(o.template) &&
    mustChangeFiles(o.item, o.named) === undefined
    ? "scout"
    : o.kind;
}

/** Whether a start of `item` from its own template, with no kind named, changes no file: a scout start. */
export function startsAsScout(root: string, item: PlanItem): boolean {
  if (item.agent === undefined) return false;
  try {
    const t = loadTemplates({ repoRoot: root }).find(
      (x) => x.slug === item.agent,
    );
    if (t === undefined) return false;
    const template = toAgentTemplate(t);
    return (
      startKind({ kind: "build", named: false, template, item }) === "scout"
    );
  } catch {
    return false;
  }
}

/** The refusal of a template that cannot write, with the way out for this Task and this template. */
function cannotWrite(
  template: Pick<AgentTemplate, "slug" | "title">,
  id: string,
  why: WritesBecause,
  writingTemplate: () => string | undefined,
): DispatchError {
  const because = {
    findings: "it writes a findings report",
    files: "its Files line names files",
    build: "--kind build was asked for",
  }[why];
  const readsOnly = {
    findings: undefined,
    files: `if it writes no file, take the Files line out of its description (fleetctl plan set ${id} --desc "<text>")`,
    build: `if it writes no file: fleetctl dispatch ${id} --kind scout`,
  }[why];
  const head = `${id} must change files (${because}) and template ${template.slug} can only read`;
  // A review is not handed to a builder: whoever builds is not the one to review.
  if (/review/i.test(`${template.slug} ${template.title}`))
    return new DispatchError(
      "cannot_write",
      `${head}; ${readsOnly === undefined ? "" : `${readsOnly}; `}if it must write, make a review template that can (fleetctl agent template new)`,
    );
  const fit = writingTemplate();
  const use =
    fit === undefined
      ? "no Commander template here can write; make one (fleetctl agent template new)"
      : `use template ${fit}: fleetctl plan set ${id} --agent ${fit}, then start it again`;
  return new DispatchError(
    "cannot_write",
    `${head}; ${use}${readsOnly === undefined ? "" : `. Or ${readsOnly}`}`,
  );
}

/**
 * The template to name instead of one that cannot write: a Commander template that can, and runs
 * on this machine. `builder`, the general one, when it is such a template.
 */
export function writingTemplateFor(o: {
  repoRoot: string;
  home?: string;
  machine: string;
}): string | undefined {
  const fits = loadTemplates({
    repoRoot: o.repoRoot,
    ...(o.home === undefined ? {} : { home: o.home }),
  })
    .filter((t) => t.table !== undefined)
    .map((t) => toAgentTemplate(t))
    .filter(
      (t) =>
        t.rank === "commander" &&
        canWrite(t) &&
        (t.machines.length === 0 ||
          t.machines.some((m) => machineMatches(m, o.machine))),
    );
  return (fits.find((t) => t.slug === FALLBACK_TEMPLATE) ?? fits[0])?.slug;
}

export interface Refusals {
  shipClass: Pick<ShipClass, "name" | "limits">;
  /** The machine this dispatch starts the Commander on (a Sector name, lower case). */
  machine: string;
  item: Pick<PlanItem, "id" | "desc" | "findings" | "kind" | "prepared">;
  /** Whether `--kind build` was asked for. */
  buildNamed?: boolean;
  /** The template to name in that refusal; asked only when it refuses. */
  writingTemplate?: () => string | undefined;
  /** The template was named (not the builder fallback): then the try-it check is part of it. */
  tryIt: boolean;
}

/**
 * Everything dispatch refuses on a template before anything is created (spec section 6): a
 * Commander only starts a Commander template, a read-only template needs a class that can enforce
 * it, `machines` must allow this machine, and the Task needs try-it steps. Throws a DispatchError
 * that says what to run.
 */
export function assertDispatchable(template: AgentTemplate, r: Refusals): void {
  if (template.rank !== "commander") {
    const who =
      template.rank === "lieutenant"
        ? "a Fighter template; a Commander starts it with fleetctl fighter launch --agent " +
          template.slug
        : `a ${template.rank} template, not a Commander template; run fleetctl agent template list and pick a Commander template`;
    throw new DispatchError(
      "wrong_rank",
      `${template.slug} is ${who}; fleetctl dispatch starts Commanders only`,
    );
  }
  const writes = mustChangeFiles(r.item, r.buildNamed === true);
  if (writes !== undefined && !canWrite(template))
    throw cannotWrite(
      template,
      r.item.id,
      writes,
      r.writingTemplate ?? (() => undefined),
    );
  if (template.tools.read_only && !enforcesReadOnly(r.shipClass))
    throw new DispatchError(
      "read_only_class",
      `template ${template.slug} is read-only and ${r.shipClass.name} cannot hold a read-only tool list; run fleetctl dispatch ${r.item.id} --agent ${template.slug} --class ${template.class}`,
    );
  if (
    template.machines.length > 0 &&
    !template.machines.some((m) => machineMatches(m, r.machine))
  )
    throw new DispatchError(
      "wrong_machine",
      `template ${template.slug} runs only on ${template.machines.join(", ")} and this machine is ${r.machine}; run the dispatch on ${template.machines.join(" or ")}, or pick another template (fleetctl agent template list)`,
    );
  if (r.tryIt && !hasTrySteps(r.item))
    throw new DispatchError(
      "no_try_it",
      `${r.item.id} has no try-it steps in its description, so nobody can check what ${template.slug} builds; add them with fleetctl plan set ${r.item.id} --desc "<what it does>. Try it: 1. <step> 2. <step>"`,
    );
}

/** The warning for a dispatch that named no template: it uses `builder` until the backfill is done. */
export function fallbackWarning(task: string): string {
  return `no agent template named for ${task}; using ${FALLBACK_TEMPLATE} (set one with fleetctl plan set ${task} --agent <slug>; dispatch will refuse a Task with no template once fleetctl plan backfill-agents has run)`;
}

/** The refusal for a Task with no template once the backfill has run on its plan (task P23.SS1.SH1.T7). */
export function noTemplateRefusal(task: string): string {
  return `${task} names no agent template, and the backfill has run on this plan, so dispatch no longer falls back to ${FALLBACK_TEMPLATE}; set one with fleetctl plan set ${task} --agent <slug> (fleetctl agent template list), or run fleetctl dispatch ${task} --agent <slug>`;
}

/** What the brief's "How you are built" block is made from: the template as this run uses it. */
export interface BuiltBlock {
  template: AgentTemplate;
  source: TemplateSource;
  /** The class and model this run uses (after `--class` and `--model`). */
  className: string;
  model: string | undefined;
  /** The Task's title: `{task}` in the role. */
  title: string;
  /** Template skills not on this machine: the run started without them (task P10.SS1.SH1.T177). */
  missingSkills?: readonly string[];
  /** Whose skills are looked up, and the library folder in place of their own; default: this user's. */
  home?: string;
  skillsDir?: string | string[];
}

/**
 * In a template's brief line: the SKILL.md of each of its skills on this machine. For a template that says when to
 * read them; any other gets the files in field 4.
 */
export const SKILL_FILES = "{skill_files}";

/**
 * Each skill of a template with its SKILL.md on this machine, if it is here (tasks P32.SS1.SH2.T35 and T39). A
 * Commander has no Skill tool (`--tools` names only the template's tools) and some skills refuse to be started by a
 * model at all, so every agent is given the files to read.
 */
function skillFiles(
  t: AgentTemplate,
  lib: SkillsLibraryOptions,
): { name: string; file: string | undefined }[] {
  return t.skills.map((name) => ({
    name,
    file: resolveTemplateSkills([{ name, sources: [] }], lib).found[0],
  }));
}

/**
 * The Fighter templates a Commander may start (rank lieutenant), as brief lines: one line each,
 * the repo's own templates included (task P23.SS1.SH1.T6).
 */
export function fighterTemplateLines(o: {
  repoRoot: string;
  home?: string;
}): string[] {
  const rows = loadTemplates({
    repoRoot: o.repoRoot,
    ...(o.home === undefined ? {} : { home: o.home }),
  })
    .filter((t) => t.table !== undefined)
    .map((t) => toAgentTemplate(t))
    .filter((t) => t.rank === "lieutenant");
  if (rows.length === 0) return [];
  return [
    "Fighter templates you may use",
    "  Start one with: fleetctl fighter launch --target <id> --agent <slug>",
    ...rows.map(
      (t) =>
        `  ${t.slug}: ${t.role.replace(/\{task\}/g, "your Task").replace(/\s+/g, " ")}`,
    ),
  ];
}

/** The six fields as lines of the brief, in section 13's order. */
export function builtBlockLines(b: BuiltBlock): string[] {
  const t = b.template;
  const role = t.role.replace(/\{task\}/g, b.title);
  const tools = t.tools.allow.length > 0 ? t.tools.allow.join(", ") : "none";
  const mcp = t.tools.mcp.length > 0 ? t.tools.mcp.join(", ") : "none";
  const skills = skillFiles(t, {
    ...(b.home === undefined ? {} : { home: b.home }),
    ...(b.skillsDir === undefined ? {} : { skillsDir: b.skillsDir }),
  });
  const missing = skills
    .filter((s) => s.file === undefined || b.missingSkills?.includes(s.name))
    .map((s) => s.name);
  const files = skills.flatMap((s) => s.file ?? []);
  const canRead = t.tools.allow.some((a) => toolName(a) === "Read");
  const ownLine = t.brief.lines.some((l) => l.includes(SKILL_FILES));
  let howToUse = "";
  if (files.length > 0 && !canRead)
    howToUse = "; you cannot read files, so work from this brief";
  else if (files.length > 0 && !ownLine)
    howToUse = `; read a skill's file when its work starts: ${files.join(", ")}`;
  const lines = [
    "How you are built",
    `  template: ${t.slug}${b.source === "fallback" ? " (the default; no template was named)" : ""}`,
    `  1. rank and role: ${t.rank}. ${role}`,
    `  2. provider and model: ${b.className}, ${b.model ?? "the harness's own model"}${
      t.route === undefined
        ? ""
        : onLadderRoute(t, b.className, b.model) || t.route.off === b.model
          ? `; ${t.route.why}`
          : "; named for this run with --class or --model, so it does not count for the ladder"
    }`,
    `  3. effort: ${t.effort}`,
    `  4. skills: ${t.skills.length > 0 ? t.skills.join(", ") : "none"}${
      missing.length > 0
        ? `; not on this machine, so you start without: ${missing.join(", ")}`
        : ""
    }${howToUse}`,
    `  5. tools and MCP: tools ${tools}; MCP servers ${mcp}${t.tools.read_only ? "; read-only" : ""}`,
    `  6. done means: ${t.done.steps}${t.done.checked_by === "" ? "" : ` Accepted by ${t.done.checked_by}.`}`,
  ];
  const list = skills
    .map(
      (s) => `${s.name.split(":").pop()}: ${s.file ?? "not on this machine"}`,
    )
    .join("; ");
  for (const l of t.brief.lines)
    if (canRead || !l.includes(SKILL_FILES))
      lines.push(`  ${l.replace(SKILL_FILES, () => list)}`);
  return lines;
}
