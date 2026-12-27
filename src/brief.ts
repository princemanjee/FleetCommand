// The Commander's brief (plan task 43): the text a Commander is handed when it takes a
// task — the task, the rules, the reporting commands and the definition of done. Rendered
// from the plan store and the charter, never typed by hand. The build and the scout kinds
// share one template (`BRIEF_TEMPLATES`, in one place so later tasks can extend it).
// The rendered text is a pure function of the stored values: it names no path of the
// running machine, so the same input gives byte-identical text on every system.
// Standard library only; every real path goes through ./paths.ts.
import { existsSync } from "node:fs";
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import { type Charter, CharterError, loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import { repoName } from "./fleet-home.ts";
import type { LedgerOptions } from "./ledger.ts";
import { joinPath, type Platform, toForwardSlashes } from "./paths.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import { countedPriority } from "./plan-order.ts";
import {
  article,
  findItem,
  findPlanRoot,
  lentPlanLine,
  type Plan,
  PlanError,
  type PlanItem,
  requirePlan,
} from "./plan-store.ts";
import { proofFile } from "./proof.ts";
import { reaOfferLines } from "./rea-tool.ts";
import { launchRuleCard } from "./rule-cards.ts";
import {
  defaultSitrepFetch,
  insertSitrep,
  recordSitrep,
  type SitrepFetch,
} from "./sitrep.ts";

/** The kinds of brief: a task that builds, and a task that scouts. */
export const BRIEF_KINDS = ["build", "scout"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];

export class BriefError extends Error {}

/** In every brief (the owner's D8; task P29.SS2.SH1.T1). */
export const UNKNOWN_LINE =
  "If you cannot establish something, say so with `fleetctl report unknown`; a guess reported as fact is a failure.";

/**
 * The brief's text, in one place: everything that is fixed, plus the lines that differ
 * between the build and the scout kinds. Later tasks extend the brief here.
 */
export const BRIEF_TEMPLATES = {
  aim: {
    build: "You are to build this task; the work ships from your berth.",
    scout:
      "You are to scout this task; answer it and report back, shipping no code.",
  },
  /**
   * Plan task P8.SS1.SH1.T67: work never sits uncommitted in a berth. Every Commander
   * commits at each step, and every report pushes the branch to origin.
   */
  commit: [
    "commit: commit on your branch at each working step (WIP commits are fine), not only at the end",
    "  every fleetctl report pushes your branch to origin; never leave work uncommitted",
  ],
  reporting: [
    'fleetctl report working "what you are doing"',
    'fleetctl report needs-decision "the question" --key <slug> --option "<text>" --reason "<why>" --option "<text>" --reason "<why>" --recommend <number> [--multi] [--category taste|money|application|destructive|outside]',
    "  A decision gives 2 to 4 options, each with its own --reason; --recommend marks the option(s) you advise; add --multi when more than one may be chosen.",
    "  Give --category when it is about taste, money, submitting an application, a destructive or irreversible step, or something outside the ask: only the owner answers those.",
    'fleetctl report unknown "what you could not establish" --key <slug> [--step "<what would settle it>"]',
    'fleetctl report blocked "what is stuck" --key <slug>',
    'fleetctl report paused "what you are waiting for"',
    'fleetctl report resolved "what closed it" --key <slug>',
  ],
  /** How a run ends: a build Task's done report needs its proof (task P29.SS2.SH1.T1). */
  finish: {
    build: (task: string) => [
      'fleetctl proof run  (runs the try-it commands and keeps what they said; --command "<command>" adds a test of your own; commit first)',
      `fleetctl report done "what you delivered" --proof ${proofFile(task)}`,
    ],
    scout: () => ['fleetctl report done "what you delivered"'],
  },
  done: {
    build: [
      "The task's description says what done means for this task; meet it.",
      "The work is committed on the berth's branch. Before done, run only the test files that cover the lines you changed (at most 15 files, one run at a time; say which in your report), then the lint and the type check; all pass.",
      "A run of more than 5 test files waits its turn in the machine's test queue. Do not run the project's whole check yourself: the landing runs it once, on your branch combined with the default branch.",
      "Report done with its proof and a line that says what you delivered.",
    ],
    scout: [
      "The task's description says what to scout; answer it.",
      "Leave your notes on the berth's branch where the task says.",
      "Report done with a line that says what you found.",
    ],
  },
} as const;

/**
 * The REA task's brief wording (REA ticket 04). The owner's words go in as written and
 * nothing is added about what the worker may or may not study (docs/adr/0001).
 */
export const REA_REPORT_SECTIONS = [
  "Summary",
  "How it works",
  "Where it lives",
  "Evidence",
  "Confidence",
  "Suggested follow-up tasks",
] as const;
export const REA_REPORT_DIR = ".scratch/assimilations";

/**
 * The REA worker's stages, in order (plan task P9.SS1.SH3.T7). Each writes one file under
 * `.scratch/assimilations/<task>/`. The analysis file is the findings report as before, so
 * the done gate (src/report.ts) is unchanged. A null skill is a stage the worker does itself.
 */
export const REA_STAGES = [
  { name: "Analysis", skill: null, file: "report.md" },
  { name: "Plan", skill: null, file: "plan.md" },
  { name: "Grill", skill: "grill-with-docs", file: "grill.md" },
  { name: "Spec", skill: "to-spec", file: "spec.md" },
  { name: "Tickets", skill: "to-tickets", file: "tickets.md" },
  { name: "Implement", skill: "implement", file: "implement.md" },
  { name: "Retro", skill: "retro", file: "retro.md" },
] as const;

export interface BriefInput {
  kind: BriefKind;
  /** The whole plan: the brief looks the task's dependencies up in it. */
  plan: Plan;
  /** The task the brief is for. */
  item: PlanItem;
  /** The spacedock's charter with defaults applied. */
  charter: Charter;
  /** The Subspace Sitrep text (src/sitrep.ts); placed as a marked block near the top. */
  sitrep?: string;
  /** Skills copied into the Berth (Task + agent card); defaults to `item.skills`. */
  skills?: string[];
  /** The "How you are built" block, made from the agent template (src/dispatch-template.ts); placed before the Rules. */
  built?: string[];
  /** The Fighter templates this Commander may start with `fleetctl fighter launch --agent` (src/dispatch-template.ts). */
  fighters?: string[];
  /**
   * The Commander's rule card as brief lines (src/rule-cards.ts; task P29.SS5.SH1.T1); placed before
   * the Rules. Absent: the brief says nothing about cards, and the launch keeps the global instructions.
   */
  card?: string[];
}

/** The item must be a task; otherwise throw naming what it is. */
export function requireBriefTask(item: PlanItem): PlanItem {
  if (item.level !== "task")
    throw new BriefError(
      `${item.id} is ${article(item.level)} ${item.level}, not a task`,
    );
  return item;
}

/**
 * The task's berth per the charter: its location joined forward-slash with the task's
 * berth name. Forward slashes keep the brief's text identical on every system.
 */
export function berthOf(charter: Charter, taskId: string): string {
  const loc = toForwardSlashes(charter.berth.location).replace(/\/+$/, "");
  return `${loc}/${BERTH_PREFIX}${taskId}`;
}

/** One line naming the tasks the task waits on, with their titles. */
function dependenciesOf(plan: Plan, item: PlanItem): string {
  const after = item.after ?? [];
  if (after.length === 0) return "none";
  return after
    .map((id) => {
      const dep = plan.items.find((i) => i.id === id);
      return dep === undefined ? id : `${dep.title} (${id})`;
    })
    .join("; ");
}

/** The Stages block of a REA brief. Nothing here limits what the worker may study (docs/adr/0001). */
function reaStages(id: string): string[] {
  const dir = `${REA_REPORT_DIR}/${id.toLowerCase()}`;
  const lines = [
    "Stages (run in order; write each to its file, and report working at the start of each)",
  ];
  REA_STAGES.forEach((s, i) => {
    const how =
      s.name === "Analysis"
        ? `the REA analysis, with these sections in this order: ${REA_REPORT_SECTIONS.join(", ")}`
        : s.name === "Plan"
          ? "your plan for building what the analysis found"
          : `run the ${s.skill} skill (mattpocock-skills plugin, engineering/${s.skill})`;
    lines.push(`  ${i + 1}. ${s.name}: ${how}. File: ${dir}/${s.file}`);
  });
  lines.push(
    "  Grill: run grill-with-docs on the analysis and the plan. A question the analysis and the docs answer, you answer yourself and record in grill.md. A question only the owner can answer, report as needs-decision with 2 to 4 options, each with a --reason and a recommendation, then wait for the answer in fleetctl inbox list.",
    "  Implement: build the tickets that to-tickets wrote, one by one, test first, committing on the berth's branch.",
    "  Retro: run retro to check that what was produced is of quality. Put its findings in your final report. A real defect it finds, fix; if you cannot, report failed. Do not report a defect as passed.",
    "  If a skill is missing on this machine, report blocked, naming the skill and the mattpocock-skills plugin, and stop.",
  );
  return lines;
}

/**
 * The Stages block of a Scan (a REA task with a findings path: one Species of an Assimilation,
 * src/assimilation.ts). It writes the findings report and nothing else; grilling, the spec and the
 * tickets are later Tasks. Nothing here limits what the worker may study (docs/adr/0001).
 */
function scanStages(findings: string, program?: string): string[] {
  return [
    "Stages",
    ...(program === undefined ? [] : reaOfferLines(program)),
    ...reaRunLines(findings),
    `  1. Analysis: the REA analysis, with these sections in this order: ${REA_REPORT_SECTIONS.join(", ")}. File: ${findings}`,
    "  This is a Scan: write the findings report and change nothing else in the project. Grilling, the spec and the tickets are later Tasks.",
  ];
}

/** Where `fleetctl assimilation rea` puts its run for this Scan, beside the findings (task P10.SS1.SH1.T89). */
function reaRunLines(findings: string): string[] {
  const m = /^(.*)\/findings-([^/]+)\.md$/.exec(findings);
  if (m === null) return [];
  return [
    `  If FleetCommand ran REA on this program for the Scan (fleetctl assimilation rea), its page is ${m[1]}/rea-${m[2]}.md and its Evidence ${m[1]}/rea-${m[2]}.json: read them first and build on them.`,
  ];
}

function scanDone(findings: string): string[] {
  return [
    `The findings report is written at ${findings} and committed on the berth's branch. Before done, run only the test files that cover the lines you changed (at most 15 files, one run at a time; say which in your report), then the lint and the type check; all pass. The landing runs the project's whole check, not you.`,
    "Report done with a line that says what you found. If you cannot or will not do the study, report failed in your own words.",
  ];
}

/** Whether a task is the Ship 2 grilling task of an Assimilation (src/assimilation.ts). */
export function isGrillTask(plan: Plan, item: PlanItem): boolean {
  if (item.level !== "task") return false;
  if (item.title.startsWith("Grill, spec and tickets:")) return true;
  const parent = plan.items.find((i) => i.id === item.parent);
  if (parent?.title === "Grilling, spec and tickets") return true;
  return item.desc.includes("Grill the owner in rounds");
}

function grillStages(): string[] {
  return [
    "Stages (run in order)",
    "  1. Grill: run grill-with-docs using all findings and the desired outcome. Ask questions in grilling rounds; each round becomes a held decision (fleetctl hold) that pauses until the owner answers in the view or on the Decisions page.",
    "  2. Spec: after the last round, run to-spec automatically to write the specification at docs/assimilations/<assimilation>/spec.md.",
    "  3. Tickets: run to-tickets automatically to generate the implementation tickets with acceptance steps.",
    "  The tickets are added as build-Ship Tasks, the First Mate merges this branch, and the build Ship then waits for Build.",
  ];
}

function grillDone(): string[] {
  return [
    "Grilling is complete, the specification is written and committed on the berth's branch, and the tickets are generated.",
    "The First Mate merges this branch into the default branch.",
  ];
}

function reaDone(id: string): string[] {
  return [
    `All seven stages are written under ${REA_REPORT_DIR}/${id.toLowerCase()}/, the first being the findings report at ${REA_REPORT_DIR}/${id.toLowerCase()}/report.md.`,
    "The implementation and the stage files are committed on the berth's branch. Before done, run only the test files that cover the lines you changed (at most 15 files, one run at a time; say which in your report), then the lint and the type check; all pass. The landing runs the project's whole check, not you.",
    "Report done with a line that says what you found and built, plus the retro's findings, once the retro has run.",
  ];
}

/**
 * Render the brief. Pure: the output depends only on the stored data, so the same input
 * gives byte-identical text on Windows and on macOS (plan task 43).
 */
export function renderBrief(input: BriefInput): string {
  const { kind, plan, item, charter } = input;
  requireBriefTask(item);
  const rea = item.kind === "rea";
  const budget =
    charter.ship.default_budget_usd === undefined
      ? "none"
      : `${charter.ship.default_budget_usd} USD`;
  const lines: string[] = [
    `Commander's brief: ${item.id} (${kind})`,
    "",
    "Task",
    `  ${rea ? "You are to study a program with REA's tools, plan, build and check what you find; the work ships from your berth." : BRIEF_TEMPLATES.aim[kind]}`,
    `  id: ${item.id}`,
    `  title: ${item.title}`,
    `  priority: ${countedPriority(plan, item).priority}`,
    `  status: ${item.status}`,
    `  depends on: ${dependenciesOf(plan, item)}`,
  ];
  if (rea) {
    if (item.program !== undefined) lines.push(`  program: ${item.program}`);
    if (item.feature !== undefined) lines.push(`  feature: ${item.feature}`);
  }
  const skills = input.skills ?? item.skills ?? [];
  if (skills.length > 0) lines.push(`  skills: ${skills.join(", ")}`);
  if (item.desc !== "") lines.push(`  ${item.desc}`);
  // What the layer above gave it with `fleetctl task prepare` (task P28.SS4.SH1.T1).
  const read = item.prepared?.read ?? [];
  if (item.prepared !== undefined)
    lines.push(
      "",
      "Read first",
      ...(read.length === 0
        ? ["  nothing beyond this brief and the project's own instructions"]
        : read.map((r) => `  ${r}`)),
    );
  const scan = rea ? item.findings : undefined;
  const grill = isGrillTask(plan, item);
  if (scan !== undefined) lines.push("", ...scanStages(scan, item.program));
  else if (grill) lines.push("", ...grillStages());
  else if (rea) lines.push("", ...reaStages(item.id));
  if (input.built !== undefined && input.built.length > 0)
    lines.push("", ...input.built);
  if (input.fighters !== undefined && input.fighters.length > 0)
    lines.push("", ...input.fighters);
  // The owner's standing rules for a Commander, in place of the whole rule pack: such a launch has
  // the global instructions off (task P29.SS5.SH1.T1).
  if (input.card !== undefined && input.card.length > 0)
    lines.push("", ...input.card);
  lines.push(
    "",
    "Rules",
    `  berth: ${berthOf(charter, item.id)} on branch ${BERTH_BRANCH_PREFIX}${item.id}`,
    `  merge: ${charter.merge.policy}`,
    `  harness: ${charter.ship.default_class}`,
    `  shell: ${charter.ship.default_shell ?? "none"}`,
    `  budget: ${budget}`,
    `  route: ${charter.routes.commander ?? "none"}`,
  );
  for (const l of BRIEF_TEMPLATES.commit) lines.push(`  ${l}`);
  lines.push(`  ${UNKNOWN_LINE}`);
  lines.push("", "Reporting  (run from the berth)");
  for (const l of BRIEF_TEMPLATES.reporting) lines.push(`  ${l}`);
  // A REA or grilling Task finishes with a written report, checked on its own (src/empty-done.ts).
  const finish = kind === "scout" || rea || grill ? "scout" : "build";
  for (const l of BRIEF_TEMPLATES.finish[finish](item.id)) lines.push(`  ${l}`);
  lines.push('  fleetctl report failed "what went wrong"');
  lines.push(`  fleetctl inbox list ${item.id}`, "", "Definition of done");
  for (const l of scan !== undefined
    ? scanDone(scan)
    : grill
      ? grillDone()
      : rea
        ? reaDone(item.id)
        : BRIEF_TEMPLATES.done[kind])
    lines.push(`  ${l}`);
  if (item.prepared !== undefined)
    lines.push(
      "  Try it: run each step yourself; the work is judged by them.",
      ...item.prepared.try.map((s, i) => `    ${i + 1}. ${s}`),
    );
  const text = `${lines.join("\n")}\n`;
  return input.sitrep === undefined ? text : insertSitrep(text, input.sitrep);
}

// ---------------------------------------------------------------------------
// Command line

export const BRIEF_USAGE =
  "Usage: fleetctl brief render --task <id> [--kind build|scout] [--root <path>]";

export interface BriefCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  home?: string;
  platform?: Platform;
  fleetHome?: string;
  /** Fetches the Subspace Sitrep; defaults to Memory Alpha's hub. */
  sitrep?: SitrepFetch;
  /** Ledger options for the Sitrep's record. */
  ledger?: LedgerOptions;
  /** Merges the project's plan with the plan home's first; tests pass a stand-in. */
  homePull?: (root: string) => Promise<HomePullResult>;
}

interface BriefArgs {
  task: string;
  kind: BriefKind;
  root: string;
}

function parseBriefArgs(rest: string[]): BriefArgs {
  const flags = new Map<string, string>();
  let positional = 0;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (!a.startsWith("--")) {
      positional++;
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (name !== "task" && name !== "kind" && name !== "root")
      throw new BriefError(`unknown option --${name} for render`);
    let value: string;
    if (eq !== -1) value = a.slice(eq + 1);
    else {
      const next = rest[i + 1];
      if (next === undefined) throw new BriefError(`--${name} needs a value`);
      value = next;
      i++;
    }
    if (flags.has(name)) throw new BriefError(`--${name} given twice`);
    flags.set(name, value);
  }
  if (positional > 0) throw new BriefError("render takes options only");
  const task = flags.get("task");
  if (task === undefined) throw new BriefError("--task needs the task's id");
  let kind: BriefKind = "build";
  const kindRaw = flags.get("kind");
  if (kindRaw !== undefined) {
    if (!(BRIEF_KINDS as readonly string[]).includes(kindRaw))
      throw new BriefError(
        `--kind: expected one of ${BRIEF_KINDS.map((k) => `"${k}"`).join(", ")}, got "${kindRaw}"`,
      );
    kind = kindRaw as BriefKind;
  }
  return { task, kind, root: flags.get("root") ?? "." };
}

/** Run one `brief` command; returns the exit code. */
export async function runBriefCommand(
  args: string[],
  o: BriefCommandOptions,
): Promise<number> {
  const verb = args[0];
  if (verb !== "render") {
    o.err(BRIEF_USAGE);
    return 1;
  }
  try {
    const { task, kind, root } = parseBriefArgs(args.slice(1));
    const platform = o.platform ?? (process.platform as Platform);
    const opts = { platform, home: o.home };
    const from = findPlanRoot(root, opts);
    const repo = from.root;
    const lent = lentPlanLine(from);
    if (lent !== undefined) o.err(`fleetctl brief render: ${lent}`);
    if (!existsSync(joinPath(opts, repo, SILO_DIR)))
      throw new BriefError(
        `${repo} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    // Not the plan home: the home's plan first, as `task show` reads it (task P30.SS1.SH1.T87).
    const pulled = await (o.homePull ?? pullFromHome)(repo);
    if (pulled.state === "timed-out" || pulled.state === "failed")
      o.err(`fleetctl brief render: ${pulled.line}`);
    const plan = requirePlan(repo, opts);
    const item = requireBriefTask(findItem(plan, task));
    const { charter } = loadCharter(repo, opts);
    const spacedock = charter.name ?? repoName(repo, platform);
    const sitrep = await (
      o.sitrep ?? defaultSitrepFetch({ home: o.home, fleetHome: o.fleetHome })
    )(plan, item, spacedock);
    if (sitrep.skipped !== undefined && sitrep.quiet !== true)
      o.err(`fleetctl brief render: no Subspace Sitrep: ${sitrep.skipped}`);
    // The card a launch on this machine would get for a Commander. Nothing is written here: a card that
    // would be made again is made in memory only.
    const card = launchRuleCard("commander", {
      write: false,
      ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
    });
    const text = renderBrief({
      kind,
      plan,
      item,
      charter,
      ...(sitrep.text === undefined ? {} : { sitrep: sitrep.text }),
      ...(card === null ? {} : { card }),
    });
    await recordSitrep(repo, item.id, sitrep, o.ledger ?? opts);
    for (const l of text.replace(/\n$/, "").split("\n")) o.out(l);
    return 0;
  } catch (e) {
    if (e instanceof BriefError || e instanceof PlanError) {
      o.err(`fleetctl brief render: ${e.message}`);
      return 1;
    }
    if (e instanceof CharterError) {
      for (const problem of e.problems)
        o.err(`fleetctl brief render: ${problem}`);
      return 1;
    }
    throw e;
  }
}
