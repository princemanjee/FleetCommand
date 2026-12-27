// Starting an orchestrator level from its agent template (task P28.SS2.SH1.T1; spec
// .scratch/orchestration-layers/spec.md, section 2). The Orchestrator, the First Mate of a
// machine, an Admiral, a Commodore and a Captain each have a built-in template named after the
// level (the project's copy in .fleet/agents/ wins). A start loads it, launches with its class,
// model, effort, skills and tools, and puts the "How you are built" block in the brief.
// `--class` and `--model` change one run only, as `fleetctl dispatch` does (`runChoice`).

import {
  findShipClass,
  harnessLimits,
  probeProgram,
  SHIP_CLASSES,
  type ShipClass,
} from "./adapters.ts";
import { type AgentTemplate, EDIT_TOOLS } from "./agent-templates.ts";
import { DispatchError } from "./dispatch.ts";
import {
  builtBlockLines,
  loadChosenTemplate,
  runChoice,
} from "./dispatch-template.ts";
import {
  type LimitsLaunch,
  withLimitsEnv,
  writeLimitsFiles,
} from "./harness-limits.ts";
import { BASH_LIMITED_RANKS, levelTemplateSource } from "./level-bash.ts";
import { selfCommand } from "./self-command.ts";
import type { SkillsLibraryOptions } from "./skills.ts";
import {
  missingSkillsWarning,
  type PluginInstaller,
} from "./template-skills.ts";

/** The orchestrator levels that start from a template, top first; each names its template. */
export const TEMPLATE_LEVELS = [
  "orchestrator",
  "machine",
  "admiral",
  "commodore",
  "captain",
] as const;
export type TemplateLevel = (typeof TEMPLATE_LEVELS)[number];

/** The screen name of each level. */
export const LEVEL_TITLES: Readonly<Record<TemplateLevel, string>> = {
  orchestrator: "Orchestrator",
  machine: "First Mate",
  admiral: "Admiral",
  commodore: "Commodore",
  captain: "Captain",
};

export class LevelTemplateError extends Error {
  /** `unknown_template`, `bad_template`, `wrong_rank`, `model_not_allowed` or `unknown_class`. */
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** A level's template as one run uses it. */
export interface LevelBuild {
  level: TemplateLevel;
  template: AgentTemplate;
  /** The class and model this run uses (after `--class` and `--model`). */
  className: string;
  model: string | undefined;
  /** Template skills not on this machine: the run starts without them. */
  missingSkills: string[];
  /** What to say to whoever started it (a missing skill, an installed plugin). */
  warnings: string[];
  /** The project the template was read for: the shell hook reads the same copy. */
  repoRoot?: string;
}

export interface LevelTemplateOptions extends SkillsLibraryOptions {
  /** The project whose `.fleet/agents/<level>.toml` wins over the built-in template. */
  repoRoot?: string;
  /** `--class` and `--model`: this run only; the template is not changed. */
  class?: string;
  model?: string;
  /** Ship Classes to choose from; default SHIP_CLASSES. */
  classes?: readonly ShipClass[];
  /** Installs a template's missing plugin; false never installs. Default: `claude plugin install`. */
  install?: PluginInstaller | false;
}

/**
 * The levels the owner works through: the Orchestrator and the First Mate of a machine. Their
 * launch takes nothing away: every built-in tool stays (Write among them, for its own memory
 * and notes) and so does every MCP server of the user's. The template's tool list is approved
 * without a prompt, and its model and effort are set. The levels below them (Admiral, Commodore,
 * Captain) keep their built-in tools too, but the tools that edit files are turned off and only
 * the template's MCP servers are on.
 */
export const OWNER_FACING_LEVELS: readonly TemplateLevel[] = [
  "orchestrator",
  "machine",
];

/** The tools turned off below the owner-facing levels: those that edit files, and the second shell. */
export const LOWER_LEVEL_OFF: readonly string[] = [...EDIT_TOOLS, "PowerShell"];

/**
 * One word of a hook's command line, quoted when it has a space; slashes forward, so the shell
 * that runs the hook eats none of a Windows path (as `word` in src/command-guard-hook.ts does).
 * With backslashes left in, bash could not find the program, the hook ended with 127 and every
 * command passed (review 0008, finding 1).
 */
export function hookWord(w: string): string {
  const s = w.replace(/\\/g, "/");
  return /[\s"'$`&|;()<>]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

/** The classes whose launch can carry the shell hook: Claude Code's own hooks. */
export const SHELL_HELD_CLASSES: readonly string[] = [
  "claude-code",
  "perplexity",
];

/** What a level below the First Mate is told about its shell, in its brief. */
export const SHELL_FORM_LINES: readonly string[] = [
  "  Your shell takes one plain form only: one line; words of letters, digits and _ . / : = , @ % + -; any other text as one piece inside single quotes; commands joined by && or | only.",
  "  Write a message without an apostrophe and without a backslash: do not, never the short form. A dollar sign is fine inside the single quotes.",
  "  Your shell reads no files: read with the Read, Grep and Glob tools. head, tail, grep and wc only narrow what another command prints (git log --oneline | head -5).",
  "  Give a tool a plain path, whole or inside the project (src/file), and give a search a folder (src, docs, test): no search goes through the fleet home.",
];

/**
 * The tools the level hook is run before: every one (review 0021, point 5). The hook lets a
 * tool through only when it is on the level's list, so a tool the harness gains later, such as
 * one that runs shell commands, is refused until it is added.
 */
export const LEVEL_HOOK_TOOLS = "*";

/** What the agent reads when the hook itself could not run: no shell command runs without it. */
export const HOOK_DID_NOT_RUN =
  "Refused: the guard that holds your shell to your template's commands did not run (an older fleetctl has no `guard level`, or fleetctl could not be started). No shell command runs without it. Do not try another way: tell the rank above you in one line that fleetctl on this machine needs upgrading.";

/** What the agent reads when the guard gave no answer in time. */
export const HOOK_TOO_SLOW =
  "Refused: the guard that checks each of your tool calls gave no answer in time, and nothing runs unchecked. Try the same call once more; if it is refused like this again, tell the rank above you in one line that fleetctl on this machine is too slow or stuck.";

/**
 * The guard's time limits, each inside the next. The guard stops its own look at git after
 * LEVEL_GUARD_LIMIT_MS (src/level-bash.ts); the hook line stops a guard that does not end after
 * HOOK_LIMIT_S and refuses; HOOK_TIMEOUT_S is Claude Code's own limit, which must never be
 * reached: a hook that overruns it does not stop the call (seen on Claude Code 2.1.358).
 */
export const HOOK_LIMIT_S = 25;
export const HOOK_TIMEOUT_S = 60;

/** How the guard is told which plan item a level holds. */
const HOLDS_FLAG: Readonly<Partial<Record<TemplateLevel, string>>> = {
  captain: "--ship",
  commodore: "--station",
  admiral: "--planet",
};

/**
 * The settings that hold a launch's shell to its template (`fleetctl guard level`, run by
 * Claude Code before each shell command; src/level-bash.ts), as the JSON `--settings` takes.
 */
export function levelHookSettings(
  level: TemplateLevel,
  repoRoot: string | undefined,
  program: string[] = selfCommand(),
  /** The plan item the level holds (a Ship, a Space Station, a Planet): it sets done only what is below it. */
  holds?: string,
  limitS: number = HOOK_LIMIT_S,
): string {
  const flag = HOLDS_FLAG[level];
  const guard = [
    ...program,
    "guard",
    "level",
    "--level",
    level,
    ...(repoRoot === undefined ? [] : ["--repo", repoRoot]),
    ...(holds === undefined || flag === undefined ? [] : [flag, holds]),
  ]
    .map(hookWord)
    .join(" ");
  // Fails closed in the shell itself (review 0009, finding 4): only exit 0 lets a command run.
  // The guard's own refusal is exit 2 with its words; any other end (an older fleetctl that has
  // no `guard level`, a program that is not found) is turned into a refusal that says why.
  // The guard runs beside a clock that ends it after `limitS`: a killed program ends above 128.
  // The clock's own sleep is stopped with it, and holds none of the hook's pipes open.
  const timed = [
    `exec 3<&0; ${guard} <&3 & g=$!`,
    `{ sleep ${limitS} & s=$!; trap "kill $s; exit 0" TERM; wait $s; kill -9 $g; } >/dev/null 2>&1 3<&- & w=$!`,
    "wait $g; c=$?; kill $w 2>/dev/null",
  ].join("; ");
  const command = `${timed}; [ "$c" = 0 ] && exit 0; if [ "$c" -gt 128 ]; then echo "${HOOK_TOO_SLOW}" >&2; elif [ "$c" != 2 ]; then echo "${HOOK_DID_NOT_RUN.replace(/`/g, "'")}" >&2; fi; exit 2`;
  return JSON.stringify({
    hooks: {
      // Every tool goes through the guard: the shell is held to the template, the reading tools
      // are kept off the secret files, and a tool that is not on the level's list is refused.
      PreToolUse: [
        {
          matcher: LEVEL_HOOK_TOOLS,
          hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_S }],
        },
      ],
    },
  });
}

/** Whether a template's rank is the level's own (`first-mate` is the older name of `machine`). */
function rankFits(level: TemplateLevel, rank: string): boolean {
  return rank === level || (level === "machine" && rank === "first-mate");
}

/**
 * Load the template of an orchestrator level and settle what one run uses. Refuses, before
 * anything is started, a template that is missing, fails its check or has another level's rank,
 * and a `--class` or `--model` the template cannot take; the message says what to run.
 */
export function loadLevelTemplate(
  level: TemplateLevel,
  o: LevelTemplateOptions = {},
): LevelBuild {
  // From the base branch or the built-in set, never from a file in the working folder: a
  // level could write that file, and the start and the guard must read the same template.
  const source = levelTemplateSource(level, o.repoRoot);
  if (typeof source === "string")
    throw new LevelTemplateError(
      "bad_template",
      `agent template ${level} cannot be read: ${source}`,
    );
  try {
    const { template, skills } = loadChosenTemplate(
      { slug: level, source: "level" },
      { ...o, templates: [source] },
    );
    if (!rankFits(level, template.rank))
      throw new LevelTemplateError(
        "wrong_rank",
        `agent template ${level} has rank ${template.rank}, and the ${LEVEL_TITLES[level]} starts only from a template of rank ${level}; set rank = "${level}" in it (fleetctl agent template show ${level})`,
      );
    const classes = o.classes ?? SHIP_CLASSES;
    const run = runChoice(
      template,
      {
        ...(o.class === undefined ? {} : { class: o.class }),
        ...(o.model === undefined ? {} : { model: o.model }),
      },
      (name) => findShipClass(name, classes),
    );
    if (
      BASH_LIMITED_RANKS.includes(level) &&
      !SHELL_HELD_CLASSES.includes(run.className)
    )
      throw new LevelTemplateError(
        "shell_not_held",
        `the ${LEVEL_TITLES[level]} on ${run.className} cannot be held to its template's commands (only ${SHELL_HELD_CLASSES.join(" and ")} take the hook), so it would start with the full shell; nothing was started. Run it with --class claude-code`,
      );
    const missing = missingSkillsWarning(template.slug, skills);
    return {
      level,
      template,
      className: run.className,
      model: run.model,
      missingSkills: skills.missing.map((m) => m.name),
      ...(o.repoRoot === undefined ? {} : { repoRoot: o.repoRoot }),
      warnings: [
        ...skills.installed.map(
          (p) => `template ${template.slug}: installed plugin ${p}`,
        ),
        ...(missing === undefined ? [] : [missing]),
      ],
    };
  } catch (e) {
    if (e instanceof DispatchError)
      throw new LevelTemplateError(e.kind, e.message);
    throw e;
  }
}

/**
 * The six fields as lines of the level's brief (`builtBlockLines`). `subject` is what the level
 * holds, in place of `{task}` in the role: a Ship, a Planet, this machine, the whole mesh.
 */
export function levelBuiltLines(
  b: LevelBuild,
  subject: string,
  /** Who checks this agent's work, when the brief knows better than the template's words. */
  checkedBy?: string,
): string[] {
  return [
    ...builtBlockLines({
      template:
        checkedBy === undefined
          ? b.template
          : {
              ...b.template,
              done: { ...b.template.done, checked_by: checkedBy },
            },
      source: "level",
      className: b.className,
      model: b.model,
      title: subject,
      missingSkills: b.missingSkills,
    }),
    ...(OWNER_FACING_LEVELS.includes(b.level)
      ? [
          "  The tools in field 5 are approved without a prompt. Your other built-in tools, your skills and your own MCP servers stay on.",
        ]
      : [
          `  Only the tools in field 5 run, with your skills, ToolSearch, your to-do list and BashOutput beside them; they are approved without a prompt. Every other tool is refused by name (${LOWER_LEVEL_OFF.join(", ")} are off altogether), and so is a shell command outside field 5.`,
          ...SHELL_FORM_LINES,
        ]),
  ];
}

/** The same block as a section of a Markdown contract (AGENTS.md): a heading and a list. */
export function builtBlockSection(lines: readonly string[]): string {
  const [head, ...rest] = lines;
  return [
    `## ${head ?? "How you are built"}`,
    "",
    ...rest.map((l) => `- ${l.trim()}`),
    "",
  ].join("\n");
}

/** What a level's launch is given for its template, and what the result says about it. */
export interface LevelLaunch {
  /** The model to launch with (agy keeps the effort in the model's name). */
  model: string | undefined;
  extraArgs: string[];
  /** The launch environment with the template's own on top. */
  env: (base: Record<string, string>) => Record<string, string>;
  /** For the start's result: the template, model and effort, what was set and what was not. */
  report: LevelReport;
}

export interface LevelReport {
  template: string;
  model: string | null;
  effort: string;
  applied: string[];
  notSupported: string[];
}

/**
 * The launch arguments for a level's template, on this launch only: its effort, and its tool
 * list approved without a prompt. No built-in tool is cut (Agent, Skill, ToolSearch and the rest
 * stay) and the user's own settings stay (its plugins hold the template's skills). Below the
 * owner-facing levels the tools that edit files are turned off and only the template's MCP
 * servers are on; the Orchestrator and the First Mate keep everything (OWNER_FACING_LEVELS).
 * What the harness cannot take is said in `notSupported`, never a failure.
 */
export function levelLaunch(
  cls: ShipClass,
  b: LevelBuild,
  ctx: {
    probe?: (argv: string[]) => string | null;
    /** The command that runs fleetctl, for the hook (tests); default: this program. */
    program?: string[];
    /** The plan item the level holds: a Captain's Ship, an Admiral's Planet. */
    holds?: string;
  } = {},
): LevelLaunch {
  const t = b.template;
  const ownerFacing = OWNER_FACING_LEVELS.includes(b.level);
  const limits: LimitsLaunch = harnessLimits(
    cls,
    {
      effort: t.effort,
      tools: t.tools.allow,
      ...(ownerFacing ? {} : { mcp: t.tools.mcp, denyTools: LOWER_LEVEL_OFF }),
      readOnly: t.tools.read_only,
      keepUserSettings: true,
    },
    {
      ...(b.model === undefined ? {} : { model: b.model }),
      probe: ctx.probe ?? probeProgram,
    },
  );
  writeLimitsFiles(limits);
  // Below the First Mate the shell is held to the template's commands (review finding 5).
  if (BASH_LIMITED_RANKS.includes(b.level)) {
    if (SHELL_HELD_CLASSES.includes(cls.name)) {
      limits.extraArgs.push(
        "--settings",
        levelHookSettings(b.level, b.repoRoot, ctx.program, ctx.holds),
      );
      limits.applied.push(
        "shell: only the template's commands run (fleetctl guard level, a hook before each)",
      );
    } else
      throw new LevelTemplateError(
        "shell_not_held",
        `the ${LEVEL_TITLES[b.level]} on ${cls.name} cannot be held to its template's commands; nothing was started. Run it with --class claude-code`,
      );
  }
  const model = limits.model ?? b.model;
  return {
    model,
    extraArgs: limits.extraArgs,
    env: (base) => withLimitsEnv(base, limits),
    report: {
      template: t.slug,
      model: model ?? null,
      effort: t.effort,
      applied: limits.applied,
      notSupported: limits.notSupported,
    },
  };
}

/** The lines a start prints for its template: one naming it, then what was set and what was not. */
export function levelReportLines(r: LevelReport | undefined): string[] {
  if (r === undefined) return [];
  return [
    `template ${r.template}: model ${r.model ?? "the harness's own"}, effort ${r.effort}`,
    ...r.applied.map((a) => `template ${r.template}: ${a}`),
    ...r.notSupported.map((n) => `template ${r.template}: not supported: ${n}`),
  ];
}
