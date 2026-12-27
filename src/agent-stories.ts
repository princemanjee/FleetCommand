// Build an agent backwards from user stories (task P27.SS4.SH1.T6). The owner writes stories in
// the standard form "As a <role> I want to <action> <object> so that <benefit>", each with
// Given/When/Then acceptance criteria and an expected outcome, typed freely or assembled from the
// drop-downs below. `analyseStories` reads them and proposes an agent template: a starting
// template, model, effort, skills, tools and MCP servers, each tied to the stories that need it
// and the reason. The proposal is plain rules over the stories' words (no model call), so the
// same stories always give the same proposal. The owner edits and saves it (decision D4):
// `fleetctl agent template from-stories <file> [--save]`.
// Standard library plus the template, suggestion and TOML modules.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_TEMPLATE, suggestTemplate } from "./agent-suggest.ts";
import {
  type AgentTemplate,
  loadTemplates,
  REPO_TEMPLATES_DIR,
  toAgentTemplate,
  validateTemplateTable,
} from "./agent-templates.ts";
import { flagString, parseArgs } from "./args.ts";
import { joinPath, type Platform } from "./paths.ts";
import { parseToml, stringifyToml } from "./toml.ts";

/** The drop-down choices of the story builder: common roles, actions and objects. */
export const STORY_ROLES: readonly string[] = [
  "user",
  "client",
  "customer",
  "employee",
  "admin",
  "manager",
  "developer",
  "owner",
  "guest",
];

export const STORY_ACTIONS: readonly string[] = [
  "view",
  "create",
  "edit",
  "delete",
  "approve",
  "export",
  "import",
  "search",
  "share",
  "notify",
  "schedule",
  "review",
  "summarise",
];

export const STORY_OBJECTS: readonly string[] = [
  "a record in a table",
  "a file",
  "a report",
  "a document",
  "a web page",
  "a form",
  "a dashboard",
  "a message",
  "an email",
  "an invoice",
  "a schedule",
  "a list of items",
];

/** The three acceptance-criteria keywords of a story. */
export const CRITERIA_WORDS = ["Given", "When", "Then"] as const;

export interface Story {
  /** 1-based, in file order; the proposal names stories as S1, S2... */
  n: number;
  role: string;
  action: string;
  object: string;
  benefit: string;
  givens: string[];
  whens: string[];
  thens: string[];
  outcome: string;
}

export interface StoryProblem {
  /** The story's number, or 0 for the file as a whole. */
  story: number;
  message: string;
}

const AS_A =
  /^(?:#+\s*)?(?:story\s*\d*\s*[:.-]\s*)?as\s+an?\s+(.+?),?\s+i\s+want\s+to\s+(.+)$/i;

/** The first word of a story's "I want to" part names the action; the rest is the object. */
function splitWant(want: string): { action: string; object: string } {
  const [action = "", ...rest] = want.trim().split(/\s+/);
  return { action: action.toLowerCase(), object: rest.join(" ") };
}

/** Compose one story's sentence in the standard form. */
export function composeStory(
  s: Pick<Story, "role" | "action" | "object" | "benefit">,
): string {
  const article = /^[aeiou]/i.test(s.role) ? "an" : "a";
  const want = [s.action, s.object].filter((x) => x !== "").join(" ");
  const so = s.benefit === "" ? "" : ` so that ${s.benefit}`;
  return `As ${article} ${s.role} I want to ${want}${so}.`;
}

/** The text of a list of stories as the file `from-stories` reads; the exact reverse of `parseStories`. */
export function formatStories(stories: readonly Story[]): string {
  return stories
    .map((s) => {
      const lines = [composeStory(s)];
      const crit = (word: string, items: string[]) => {
        items.forEach((x, i) => {
          lines.push(`${i === 0 ? word : "And"} ${x}`);
        });
      };
      crit("Given", s.givens);
      crit("When", s.whens);
      crit("Then", s.thens);
      lines.push(`Outcome: ${s.outcome}`);
      return lines.join("\n");
    })
    .join("\n\n")
    .concat("\n");
}

/**
 * Read stories from text. A story starts at a line "As a <role> I want to ..." (a heading mark or
 * "Story 1:" before it is fine); the lines after it that start with Given, When, Then, And or
 * Outcome belong to it. Anything else is ignored. A story needs a role, an action, a Then line
 * and an outcome; what is missing is named in `problems`, never guessed.
 */
export function parseStories(text: string): {
  stories: Story[];
  problems: StoryProblem[];
} {
  const stories: Story[] = [];
  let cur: Story | undefined;
  let section: "givens" | "whens" | "thens" | undefined;
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    if (line === "") continue;
    const m = AS_A.exec(line);
    if (m !== null) {
      let want = (m[2] as string).trim().replace(/[.]+$/, "");
      let benefit = "";
      const so = /\s+so\s+that\s+(.+)$/i.exec(want);
      if (so !== null) {
        benefit = (so[1] as string).trim();
        want = want.slice(0, so.index);
      }
      const { action, object } = splitWant(want);
      cur = {
        n: stories.length + 1,
        role: (m[1] as string).trim().toLowerCase(),
        action,
        object,
        benefit,
        givens: [],
        whens: [],
        thens: [],
        outcome: "",
      };
      stories.push(cur);
      section = undefined;
      continue;
    }
    if (cur === undefined) continue;
    const k =
      /^(given|when|then|and|but|outcome|expected outcome)\b:?\s*(.*)$/i.exec(
        line,
      );
    if (k === null) continue;
    const word = (k[1] as string).toLowerCase();
    const rest = (k[2] as string).trim();
    if (word === "outcome" || word === "expected outcome") {
      cur.outcome = rest;
      section = undefined;
    } else if (word === "and" || word === "but") {
      if (section !== undefined && rest !== "") cur[section].push(rest);
    } else {
      section = `${word}s` as "givens" | "whens" | "thens";
      if (rest !== "") cur[section].push(rest);
    }
  }
  const problems: StoryProblem[] = [];
  if (stories.length === 0)
    problems.push({
      story: 0,
      message:
        'no story found: a story starts "As a <role> I want to <action> <object> so that <benefit>"',
    });
  for (const s of stories) {
    if (s.role === "") problems.push({ story: s.n, message: "no role" });
    if (s.action === "") problems.push({ story: s.n, message: "no action" });
    if (s.thens.length === 0)
      problems.push({
        story: s.n,
        message: "no Then line (the acceptance criteria say what must be true)",
      });
    if (s.outcome === "")
      problems.push({
        story: s.n,
        message: "no Outcome line (the expected outcome of the story)",
      });
  }
  return { stories, problems };
}

// ---- the analysis ----------------------------------------------------------------------------

/** One thing the proposal gives the agent and why: the stories that need it. */
export interface Need {
  name: string;
  /** Story numbers, ascending. */
  stories: number[];
  why: string;
}

export interface Proposal {
  slug: string;
  title: string;
  role: string;
  /** The built-in or repo template the stories most resemble, and the words that matched. */
  startFrom: { slug: string; words: string[] };
  class: string;
  model: string;
  modelWhy: string;
  effort: string;
  effortWhy: string;
  skills: Need[];
  tools: Need[];
  mcp: Need[];
  readOnly: boolean;
  doneSteps: string;
  briefLines: string[];
}

/** What a story's words ask of an agent. */
interface Rule {
  /** Matches the story's action, object, benefit and criteria text. */
  match: RegExp;
  skills?: string[];
  tools?: string[];
  mcp?: string[];
  why: string;
}

const WRITE_ACTIONS = new Set([
  "create",
  "edit",
  "delete",
  "approve",
  "export",
  "import",
  "share",
  "notify",
  "schedule",
  "update",
  "add",
  "remove",
  "build",
]);

const RULES: readonly Rule[] = [
  {
    match: /\b(table|record|database|sql|query|schema|row|column)s?\b/i,
    skills: ["pl-terminals:sql-terminal"],
    tools: ["Bash"],
    why: "works with database records, so it needs the SQL skill and a shell to run queries",
  },
  {
    match: /\b(web ?page|page|form|dashboard|screen|button|ui|site)s?\b/i,
    skills: ["pl-frontend-design:ux-ui-developer"],
    mcp: ["chrome-devtools"],
    why: "touches something the user sees, so it needs front-end design skill and a browser to look at the result",
  },
  {
    match: /\b(report|document|summar\w+|write|explain|guide|invoice)s?\b/i,
    skills: ["pl-nonfiction-writing:tech-writer"],
    why: "produces written text, so it needs the writing skill",
  },
  {
    match:
      /\b(search|research|look ?up|library|libraries|api docs?|external|web)\b/i,
    tools: ["WebSearch", "WebFetch"],
    mcp: ["context7"],
    why: "needs facts from outside the repo, so it may search the web and read library docs",
  },
  {
    match:
      /\b(login|sign ?in|password|permission|role|access|auth\w*|secure|private|encrypt\w*)\b/i,
    skills: ["pl-security:cyber-security-specialist"],
    why: "involves who may do what, so it needs the security skill",
  },
  {
    match:
      /\b(test|tests|tested|regression|bug|fix|code|function|feature|script|command)s?\b/i,
    skills: ["mattpocock-skills:tdd"],
    tools: ["Bash"],
    why: "changes code or files, so it works test-first and runs the tests",
  },
];

function storyText(s: Story): string {
  return [
    s.action,
    s.object,
    s.benefit,
    ...s.givens,
    ...s.whens,
    ...s.thens,
    s.outcome,
  ].join(" ");
}

function addNeed(
  into: Map<string, Need>,
  name: string,
  story: number,
  why: string,
): void {
  const have = into.get(name);
  if (have === undefined) into.set(name, { name, stories: [story], why });
  else if (!have.stories.includes(story)) have.stories.push(story);
}

function ordered(m: Map<string, Need>): Need[] {
  return [...m.values()].map((n) => ({
    ...n,
    stories: [...n.stories].sort((a, b) => a - b),
  }));
}

/** "S1, S3" for a list of story numbers. */
export function storyRefs(n: readonly number[]): string {
  return n.map((x) => `S${x}`).join(", ");
}

function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[0-9-]+/, "");
  const small = new Set(["a", "an", "the", "in", "of", "to", "on", "for"]);
  return s
    .split("-")
    .filter((w) => !small.has(w))
    .slice(0, 5)
    .join("-");
}

export interface AnalyseOptions {
  /** The templates the stories may start from; default none, so `builder`. */
  templates?: readonly AgentTemplate[];
  slug?: string;
  title?: string;
}

/**
 * The proposal for a set of stories. Every skill, tool and MCP server carries the stories that
 * need it. Reading is always needed; the write tools only when some story creates, edits, deletes
 * or the like; with none the template is read-only. A delete or an approval raises the effort, and
 * so do many stories.
 */
export function analyseStories(
  stories: readonly Story[],
  o: AnalyseOptions = {},
): Proposal {
  const skills = new Map<string, Need>();
  const tools = new Map<string, Need>();
  const mcp = new Map<string, Need>();
  const writers: number[] = [];
  const risky: number[] = [];
  for (const s of stories) {
    const text = storyText(s);
    addNeed(tools, "Read", s.n, "reads the repo to answer any story");
    addNeed(tools, "Grep", s.n, "finds what each story refers to");
    addNeed(tools, "Glob", s.n, "finds files by name");
    if (WRITE_ACTIONS.has(s.action)) {
      writers.push(s.n);
      addNeed(tools, "Edit", s.n, `changes things (${s.action})`);
      addNeed(tools, "Write", s.n, `creates things (${s.action})`);
      addNeed(tools, "Bash", s.n, `runs commands to ${s.action} and check it`);
    }
    if (s.action === "delete" || s.action === "approve") risky.push(s.n);
    for (const r of RULES) {
      if (!r.match.test(text)) continue;
      for (const k of r.skills ?? []) addNeed(skills, k, s.n, r.why);
      for (const t of r.tools ?? []) {
        // a shell is only for stories that change things; a view-only story never needs one
        if (
          t === "Bash" &&
          !WRITE_ACTIONS.has(s.action) &&
          !/\b(test|run)\b/i.test(text)
        )
          continue;
        addNeed(tools, t, s.n, r.why);
      }
      for (const m of r.mcp ?? []) addNeed(mcp, m, s.n, r.why);
    }
  }
  // Every non-lieutenant template needs a skill: fall back to the general builder's.
  if (skills.size === 0)
    for (const s of stories)
      addNeed(
        skills,
        "mattpocock-skills:tdd",
        s.n,
        "no story needs a special craft, so it uses the general test-first builder skill",
      );
  const readOnly = writers.length === 0;
  const toolNeeds = ordered(tools);
  if (readOnly)
    for (const t of toolNeeds)
      if (t.name === "Bash" || t.name === "Edit" || t.name === "Write")
        t.name = "";
  const finalTools = toolNeeds.filter((t) => t.name !== "");
  // model and effort
  let effort = "medium";
  let effortWhy = "an ordinary build from clear stories";
  if (risky.length > 0) {
    effort = "high";
    effortWhy = `${storyRefs(risky)} delete or approve something, so it thinks harder before acting`;
  } else if (stories.length >= 6) {
    effort = "high";
    effortWhy = `${stories.length} stories is a wide job`;
  } else if (readOnly) {
    effort = "low";
    effortWhy = "every story only reads, searches or reports";
  }
  let model = "sonnet";
  let modelWhy = "ordinary features with clear acceptance criteria";
  if (effort === "high") {
    model = "opus";
    modelWhy = "judgement matters here: " + effortWhy;
  } else if (readOnly) {
    model = "haiku";
    modelWhy = "read-only work needs no heavy model";
  }
  const first = stories[0];
  const titleSeed =
    o.title ??
    (first === undefined
      ? "stories"
      : `${first.role} ${first.action} ${first.object}`);
  const slug = o.slug ?? (slugify(titleSeed) || "story-agent");
  const title =
    o.title ??
    `${titleSeed.charAt(0).toUpperCase()}${titleSeed.slice(1)} agent`;
  const start = suggestTemplate(o.templates ?? [], {
    title: stories.map((s) => `${s.action} ${s.object}`).join(" "),
    desc: stories.map(storyText).join(" "),
  });
  const roles = [...new Set(stories.map((s) => s.role))];
  const outcomes = stories.map((s) => `S${s.n}: ${s.outcome}`);
  const brief = stories.flatMap((s) => [
    `S${s.n}: ${composeStory(s)}`,
    ...s.givens.map((x) => `  Given ${x}`),
    ...s.whens.map((x) => `  When ${x}`),
    ...s.thens.map((x) => `  Then ${x}`),
    `  Expected outcome: ${s.outcome}`,
  ]);
  return {
    slug,
    title,
    role: `Agent for {task}: serves ${roles.join(", ")} in ${stories.length} stor${stories.length === 1 ? "y" : "ies"} and proves each one's acceptance criteria.`,
    startFrom: { slug: start.slug ?? DEFAULT_TEMPLATE, words: start.words },
    class: "claude-code",
    model,
    modelWhy,
    effort,
    effortWhy,
    skills: ordered(skills),
    tools: finalTools,
    mcp: ordered(mcp),
    readOnly,
    doneSteps: `Each story's expected outcome holds and its Then lines are shown true: ${outcomes.join("; ")}.`,
    briefLines: [
      "Work only in your own copy and on your task branch.",
      "The stories this agent was built from:",
      ...brief,
    ],
  };
}

/** The template TOML of a proposal, with a comment per choice naming the stories that need it. */
export function renderProposal(p: Proposal): string {
  const table = {
    slug: p.slug,
    title: p.title,
    rank: "commander",
    role: p.role,
    class: p.class,
    model: p.model,
    effort: p.effort,
    skills: p.skills.map((s) => s.name),
    machines: [] as string[],
    tools: {
      allow: p.tools.map((t) => t.name),
      mcp: p.mcp.map((m) => m.name),
      read_only: p.readOnly,
    },
    done: { checked_by: "the First Mate", steps: p.doneSteps },
    brief: { lines: p.briefLines },
  };
  const why = (label: string, needs: Need[]): string[] =>
    needs.map((n) => `# ${label} ${n.name}: ${storyRefs(n.stories)}: ${n.why}`);
  const head = [
    `# Proposed from stories (fleetctl agent template from-stories). Edit, then keep it in ${REPO_TEMPLATES_DIR}/${p.slug}.toml.`,
    `# Starts from the ${p.startFrom.slug} template${p.startFrom.words.length > 0 ? ` (matched: ${p.startFrom.words.join(", ")})` : ""}.`,
    `# model ${p.model}: ${p.modelWhy}.`,
    `# effort ${p.effort}: ${p.effortWhy}.`,
    ...why("skill", p.skills),
    ...why("tool", p.tools),
    ...why("mcp", p.mcp),
  ];
  return `${head.join("\n")}\n${stringifyToml(table)}`;
}

/** The plain-words proposal a person reads before saving it. */
export function describeProposal(
  p: Proposal,
  stories: readonly Story[],
): string[] {
  const out: string[] = [];
  out.push(`Proposed agent: ${p.slug} (${p.title})`);
  out.push(
    `  stories: ${stories.map((s) => `S${s.n} ${composeStory(s)}`).join(" | ")}`,
  );
  out.push(
    `  starting template: ${p.startFrom.slug}${p.startFrom.words.length > 0 ? ` (matched: ${p.startFrom.words.join(", ")})` : " (nothing matched, so the general builder)"}`,
  );
  out.push(`  class: ${p.class}`);
  out.push(`  model: ${p.model}: ${p.modelWhy}`);
  out.push(`  effort: ${p.effort}: ${p.effortWhy}`);
  const list = (label: string, needs: Need[]) => {
    out.push(`  ${label}:`);
    if (needs.length === 0) out.push("    none");
    for (const n of needs)
      out.push(`    ${n.name}  [${storyRefs(n.stories)}]  ${n.why}`);
  };
  list("skills", p.skills);
  list("tools", p.tools);
  list("MCP servers", p.mcp);
  return out;
}

export class StoriesError extends Error {}

/** Check a proposal's TOML as a template; the problems found, none when it is a valid template. */
export function checkProposal(toml: string, slug: string): string[] {
  try {
    return validateTemplateTable(parseToml(toml), slug);
  } catch (e) {
    return [`not valid TOML: ${e instanceof Error ? e.message : String(e)}`];
  }
}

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

/**
 * Save a proposal as a repo template. Refuses a template that does not check, and one that would
 * replace a file already there unless `force` (the owner's edits are never overwritten silently).
 */
export function saveProposal(
  repoRoot: string,
  slug: string,
  toml: string,
  o: { force?: boolean; platform?: Platform; home?: string } = {},
): string {
  const bad = checkProposal(toml, slug);
  if (bad.length > 0)
    throw new StoriesError(
      `the proposal is not a valid template: ${bad.join("; ")}`,
    );
  const file = savedTemplatePath(repoRoot, slug, o);
  if (existsSync(file) && o.force !== true)
    throw new StoriesError(
      `${file} already exists; pass --force to replace it`,
    );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, toml);
  return file;
}

/** The valid Commander templates in force for a repo, for the starting-template match. */
export function startingTemplates(
  repoRoot: string,
  o: { platform?: Platform; home?: string } = {},
): AgentTemplate[] {
  const out: AgentTemplate[] = [];
  for (const t of loadTemplates({
    repoRoot,
    ...(o.platform === undefined ? {} : { platform: o.platform }),
    ...(o.home === undefined ? {} : { home: o.home }),
  })) {
    if (
      t.table === undefined ||
      validateTemplateTable(t.table, t.slug).length > 0
    )
      continue;
    out.push(toAgentTemplate(t));
  }
  return out;
}

export const FROM_STORIES_USAGE = `Usage: fleetctl agent template from-stories <file> [--root <repo>] [--slug <slug>] [--title <text>] [--save] [--force] [--json]
  The file holds stories: "As a <role> I want to <action> <object> so that <benefit>", then Given / When / Then
  lines and an "Outcome:" line each. Without --save the proposed template is only printed.`;

export interface FromStoriesOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
  /** Reads the story file; default the disk. Tests pass their own. */
  readFile?: (path: string) => string;
}

/** Run `fleetctl agent template from-stories`; returns the exit code. */
export function runFromStories(args: string[], o: FromStoriesOptions): number {
  const parsed = parseArgs(
    args,
    ["root", "slug", "title"],
    ["save", "force", "json"],
  );
  if (parsed.error !== undefined) {
    o.err(`fleetctl agent template from-stories: ${parsed.error}`);
    o.err(FROM_STORIES_USAGE);
    return 1;
  }
  const [file, ...extra] = parsed.positional;
  if (file === undefined || extra.length > 0) {
    o.err(FROM_STORIES_USAGE);
    return 1;
  }
  let text: string;
  try {
    text = (o.readFile ?? ((p) => readFileSync(p, "utf8")))(file);
  } catch (e) {
    o.err(
      `fleetctl agent template from-stories: cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
  const { stories, problems } = parseStories(text);
  if (problems.length > 0) {
    for (const p of problems)
      o.err(
        `fleetctl agent template from-stories: ${p.story === 0 ? "file" : `story S${p.story}`}: ${p.message}`,
      );
    return 1;
  }
  const repoRoot = flagString(parsed.flags, "root") ?? o.cwd ?? process.cwd();
  const slug = flagString(parsed.flags, "slug");
  const title = flagString(parsed.flags, "title");
  if (slug !== undefined && !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) {
    o.err(
      `fleetctl agent template from-stories: slug "${slug}" must be lower-case words joined by -`,
    );
    return 1;
  }
  const proposal = analyseStories(stories, {
    templates: startingTemplates(repoRoot, o),
    ...(slug === undefined ? {} : { slug }),
    ...(title === undefined ? {} : { title }),
  });
  const toml = renderProposal(proposal);
  const bad = checkProposal(toml, proposal.slug);
  if (bad.length > 0) {
    for (const b of bad) o.err(`fleetctl agent template from-stories: ${b}`);
    return 1;
  }
  let saved: string | undefined;
  if (parsed.flags.has("save")) {
    try {
      saved = saveProposal(repoRoot, proposal.slug, toml, {
        force: parsed.flags.has("force"),
        ...(o.platform === undefined ? {} : { platform: o.platform }),
        ...(o.home === undefined ? {} : { home: o.home }),
      });
    } catch (e) {
      o.err(
        `fleetctl agent template from-stories: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    }
  }
  if (parsed.flags.has("json")) {
    o.out(JSON.stringify({ proposal, toml, saved: saved ?? null }, null, 2));
    return 0;
  }
  for (const line of describeProposal(proposal, stories)) o.out(line);
  o.out("");
  for (const line of toml.trimEnd().split("\n")) o.out(line);
  o.out("");
  if (saved === undefined)
    o.out(
      `not saved: edit it if you like, then run again with --save (it is written to ${savedTemplatePath(repoRoot, proposal.slug, o)})`,
    );
  else
    o.out(
      `saved ${saved}; check it with fleetctl agent template check ${proposal.slug}; start a Task with it: fleetctl dispatch <task> --agent ${proposal.slug}`,
    );
  return 0;
}
