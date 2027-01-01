// The First Mate picks an agent template for every Task (task P23.SS1.SH1.T7; spec
// .scratch/agent-templates/spec.md, section 5). `fleetctl plan add` suggests one from the Task's
// title, description and skills by a word match against each Commander template's role and
// skills (`builder` when nothing matches), the one-time `fleetctl plan backfill-agents` sets one
// on every open Task, and once it has run on a plan, dispatch refuses a Task with no template.
// Standard library plus the template loader and the plan store.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  type AgentTemplate,
  loadTemplates,
  toAgentTemplate,
  trialTask,
  validateTemplateTable,
} from "./agent-templates.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { type Plan, type PlanItem, readPlan } from "./plan-store.ts";

/** The template suggested when no word matches, and the one a dispatch used before the backfill. */
export const DEFAULT_TEMPLATE = "builder";

/**
 * Agents for one standing job, which somebody chooses by name (task P32.SS1.SH2.T35). They take no part in the word
 * match: "project", "planet", "fleet" and "docs" are in Tasks of every kind, and all but `new-project` cannot write,
 * so a build given to one would not start. A dry run over the real plan moved a third of its Tasks before this.
 */
export const CHOSEN_BY_NAME: ReadonlySet<string> = new Set([
  "new-project",
  "register-project",
  "deregister-project",
  "retrospective",
  "hindsight",
  "omniroute",
  "fleet-architect",
  "agent-builder",
]);

/**
 * Words that say nothing about the kind of work: articles, joining words, the words every
 * template's role shares ("agent", "builds", "proves", "its own copy"), and words of roles and
 * skill names that every Task's description uses too ("report", "file", "write", "code", "model":
 * a dry run over the real plans matched them on Tasks of every kind).
 */
const STOP_WORDS = new Set(
  (
    "a an the and or of for to in on at by with from into onto as is are be it its this that these those " +
    "what which who when where how all any every each some no not one two three it's them they their " +
    "nothing something anything everything " +
    "agent agents task tasks build builds built make add new run runs use uses using own copy repo " +
    "prove proves work works first test fleetctl bun check pass passes step steps try then " +
    "change changes update updates fix fixes set get show plan does do done via per " +
    "report reports found file files start starts write writes code model models large language " +
    "specialist expert developer terminal terminals real out"
  ).split(" "),
);

/** A rough English stem: enough to make "queries" meet "query" and "migrations" meet "migration". */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && /(ss|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss"))
    w = w.slice(0, -1);
  return w;
}

/** The stemmed, distinct words of a text that can tell one kind of work from another. */
export function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || /^\d+$/.test(raw) || STOP_WORDS.has(raw)) continue;
    const w = stem(raw);
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    out.add(w);
  }
  return out;
}

/** A template's words: its role (without `{task}`) and the skill part of each skill name. */
export function templateWords(
  t: Pick<AgentTemplate, "role" | "skills">,
): Set<string> {
  const skills = t.skills.map((s) => s.split(":").pop() ?? s).join(" ");
  return wordsOf(`${t.role.replace(/\{task\}/g, " ")} ${skills}`);
}

export interface Suggestion {
  /** Undefined when the Task is of a kind `builder` is not for and no one template fits it (`kind`). */
  slug: string | undefined;
  /** The Task's words that matched the template, in the order they scored; empty for the default. */
  words: string[];
  /** The kind of a Task that builds nothing. */
  kind?: TaskKindWord;
}

/**
 * The kinds of work that build nothing (task P28.SS4.SH1.T1), with the words of a template that does it. Such a Task
 * gets the template of its kind or none, never `builder`.
 */
const KINDS = {
  grill: ["grill"],
  spec: ["spec"],
  research: ["research"],
  review: ["review"],
  docs: ["doc", "documentation"],
} as const;
export type TaskKindWord = keyof typeof KINDS;

/**
 * The kind word a title starts with, after a "Name:" in front and after "write the", "do a" and the like. A kind word
 * further on says nothing: "Fix the review page" is a build.
 */
const KIND_TITLE =
  /^\s*(?:[^:]*:\s*)?(?:(?:write|draft|update|do|run|make|prepare|finish|revise)\s+(?:up\s+)?(?:(?:the|a|an|its|our)\s+)?)?(grill|spec|research|review|doc)(?:s|ed|ing|ification|ifications|umentation|ument)?\b/i;

/** The kind of a Task that builds nothing, by the start of its title or by its skills; undefined for a build. */
export function taskKind(input: SuggestInput): TaskKindWord | undefined {
  const word = KIND_TITLE.exec(input.title)?.[1]?.toLowerCase();
  if (word !== undefined)
    return word === "doc" ? "docs" : (word as TaskKindWord);
  const skills = wordsOf(
    (input.skills ?? []).map((s) => s.split(":").pop() ?? s).join(" "),
  );
  return (["grill", "spec", "research"] as const).find((k) => skills.has(k));
}

/** What a suggestion is made from: the Task's title, description and skills. */
export interface SuggestInput {
  title: string;
  desc?: string;
  skills?: readonly string[];
}

/** How much a word found only in the description counts, against one in the title or skills. */
export const DESC_WEIGHT = 0.5;
/** The least score that names a template; below it the suggestion is `builder`. */
export const MIN_SCORE = 1;

/**
 * The template for a Task: the Commander template whose role and skills share the most of the
 * Task's words, each word weighted by how few templates have it (`1 / templates with it`) and
 * halved when it is only in the description. `builder` when no template reaches `MIN_SCORE` or
 * two templates tie for the top. A word of the title alone is enough when only one template has
 * it; a description needs two such words, so one stray word in a long description decides nothing.
 * A Task that builds nothing (`taskKind`) chooses among the templates of its kind only, and gets none when none stands out.
 */
export function suggestTemplate(
  templates: readonly Pick<
    AgentTemplate,
    "slug" | "rank" | "role" | "skills"
  >[],
  input: SuggestInput,
): Suggestion {
  const strong = wordsOf(
    [
      input.title,
      ...(input.skills ?? []).map((s) => s.split(":").pop() ?? s),
    ].join(" "),
  );
  const task = new Set([...strong, ...wordsOf(input.desc ?? "")]);
  const kind = taskKind(input);
  const commanders = templates.filter(
    (t) =>
      t.rank === "commander" &&
      !CHOSEN_BY_NAME.has(t.slug) &&
      (kind === undefined ||
        KINDS[kind].some((w: string) => templateWords(t).has(w))),
  );
  if (kind !== undefined && commanders.length === 1)
    return { slug: commanders[0]?.slug, words: [kind], kind };
  const words = new Map(commanders.map((t) => [t.slug, templateWords(t)]));
  const df = new Map<string, number>();
  for (const ws of words.values())
    for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
  const scored = commanders
    .map((t) => {
      const ws = words.get(t.slug) ?? new Set<string>();
      const hits = [...task].filter((w) => ws.has(w));
      const score = hits.reduce(
        (s, w) => s + (strong.has(w) ? 1 : DESC_WEIGHT) / (df.get(w) ?? 1),
        0,
      );
      return { slug: t.slug, hits, score };
    })
    .filter((s) => s.score >= MIN_SCORE - 1e-9)
    .sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));
  const top = scored[0];
  const next = scored[1];
  if (
    top === undefined ||
    (next !== undefined && Math.abs(top.score - next.score) < 1e-9)
  )
    return kind === undefined
      ? { slug: DEFAULT_TEMPLATE, words: [] }
      : { slug: undefined, words: [], kind };
  return { slug: top.slug, words: top.hits, ...(kind && { kind }) };
}

/** The templates a suggestion may name: the valid Commander templates in force for a repo. */
export function suggestableTemplates(o: {
  repoRoot: string;
  home?: string;
  platform?: Platform;
}): AgentTemplate[] {
  const out: AgentTemplate[] = [];
  let plan: Plan | undefined;
  try {
    plan = readPlan(o.repoRoot);
  } catch {
    // no plan to read: a trial template stays out
  }
  for (const t of loadTemplates({
    repoRoot: o.repoRoot,
    ...(o.home === undefined ? {} : { home: o.home }),
    ...(o.platform === undefined ? {} : { platform: o.platform }),
  })) {
    if (
      t.table === undefined ||
      validateTemplateTable(t.table, t.slug).length > 0
    )
      continue;
    const a = toAgentTemplate(t);
    // A template on trial is never suggested: it is used for its one Task only (task P29.SS3.SH1.T1).
    if (a.rank === "commander" && !trialTask(a.slug, a.trial, plan))
      out.push(a);
  }
  return out;
}

/** The plain-words line `plan add` prints for a suggestion. */
export function suggestionLine(s: Suggestion, id?: string): string {
  const set = `fleetctl plan set ${id ?? "<id>"} --agent <slug>`;
  if (s.slug === undefined)
    return `no agent is set: this is a ${s.kind} Task and no one template fits it; name one with ${set}`;
  const why =
    s.words.length > 0
      ? `suggested from: ${s.words.join(", ")}`
      : `suggested: no template's role or skills matched, so ${DEFAULT_TEMPLATE}`;
  return `agent ${s.slug} (${why}; change it with ${set})`;
}

/** Whether a Task is open: not done. */
export function isOpenTask(i: Pick<PlanItem, "level" | "status">): boolean {
  return i.level === "task" && i.status !== "done";
}

export interface BackfillRow {
  id: string;
  title: string;
  /** Undefined for `none`. */
  slug: string | undefined;
  /** `set`: chosen now; `kept`: the Task already named a template; `none`: no template fits its `kind`. */
  state: "set" | "kept" | "none";
  words: string[];
  kind?: TaskKindWord;
}

/**
 * Every open Task of a plan with the template it gets: its own when it names one, otherwise the
 * suggestion. `plan` is the plan with the suggestions recorded, or undefined when none was needed.
 */
export function backfillPlan(
  plan: Plan,
  templates: readonly AgentTemplate[],
): { plan: Plan | undefined; rows: BackfillRow[] } {
  const rows: BackfillRow[] = [];
  let changed = false;
  const items = plan.items.map((i) => {
    if (!isOpenTask(i)) return i;
    if (i.agent !== undefined && i.agent !== "") {
      rows.push({
        id: i.id,
        title: i.title,
        slug: i.agent,
        state: "kept",
        words: [],
      });
      return i;
    }
    const s = suggestTemplate(templates, {
      title: i.title,
      desc: i.desc,
      ...(i.skills === undefined ? {} : { skills: i.skills }),
    });
    rows.push({
      id: i.id,
      title: i.title,
      slug: s.slug,
      state: s.slug === undefined ? "none" : "set",
      words: s.words,
      ...(s.kind === undefined ? {} : { kind: s.kind }),
    });
    if (s.slug === undefined) return i;
    changed = true;
    return { ...i, agent: s.slug };
  });
  return { plan: changed ? { ...plan, items } : undefined, rows };
}

/** The file that records that the backfill ran on a repo's plan: beside the plan, never in git. */
export function backfillMarkerPath(
  root: string,
  o: { platform?: Platform; home?: string } = {},
): string {
  const p = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
  return joinPath(
    p,
    normalizePath(root, p),
    ".fleet",
    "ledger",
    "agents-backfilled.json",
  );
}

/** Whether `fleetctl plan backfill-agents` has run on this repo's plan (on this machine). */
export function agentsBackfilled(
  root: string,
  o: { platform?: Platform; home?: string } = {},
): boolean {
  const file = backfillMarkerPath(root, o);
  if (!existsSync(file)) return false;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { at?: unknown };
    return typeof v.at === "string";
  } catch {
    return false;
  }
}

/** Record that the backfill ran on this repo's plan. */
export function writeBackfillMarker(
  root: string,
  info: { at: string; set: number; kept: number },
  o: { platform?: Platform; home?: string } = {},
): void {
  writeFileSync(
    backfillMarkerPath(root, o),
    `${JSON.stringify(info, null, 2)}\n`,
  );
}
