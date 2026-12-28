// The launch arguments that give one agent the effort, tool allow list and MCP servers its
// template names (task P23.SS1.SH1.T3; spec .scratch/agent-templates/spec.md, section 3). Each
// harness takes them in its own way; what a program cannot take is said in plain words as "not
// supported", never a failed launch. Read from the programs on the PC, 19 Dec 2026 (Claude Code
// 2.1.353, agy 1.6.0, codex-cli 0.172.0, OpenCode 1.19.6) and Pi 0.73.1 on the Mac; the live
// proofs are in .scratch/agent-templates/proof-03.md. Standard library only.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { joinPath, type Platform } from "./paths.ts";

/** What a template asks of a launch: each field is left alone when absent. */
export interface HarnessLimits {
  /** low | medium | high (xhigh, max for the First Mate). */
  effort?: string;
  /** The tool allow list, in Claude Code's names (`Read`, `Bash(bun test:*)`). */
  tools?: readonly string[];
  /** The MCP servers the agent gets; every other one is off. Absent: the user's own stay on. */
  mcp?: readonly string[];
  /** The template is read-only. */
  readOnly?: boolean;
  /**
   * An orchestrator level (task P28.SS2.SH1.T1): the launch keeps the user's own settings, so
   * its plugin skills and the owner's instructions stay, and it keeps the program's built-in
   * tools (Agent, Skill, ToolSearch, AskUserQuestion and the rest): the tool list is approved
   * without a prompt and cuts nothing. A worker's launch is strict (D-AT1).
   */
  keepUserSettings?: boolean;
  /** Tools turned off for this launch whatever else is on (an orchestrator that edits no code). */
  denyTools?: readonly string[];
}

export interface LimitsContext {
  /** The model the launch asks for, as the class names it. */
  model?: string;
  /** The Berth: the folder a harness's per-launch files go in (agy's agent file). */
  berth?: string;
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  /** Reads a file of the user's settings; null when it is not there. */
  readText?: (path: string) => string | null;
  /** Runs a program and returns what it printed, or null (agy's model list). */
  probe?: (argv: string[]) => string | null;
  /** MCP servers other launch arguments already give this launch (a REA task's `rea`). */
  given?: readonly string[];
  /**
   * The skills copied into the Berth for the template. Empty or absent: a claude-code or
   * perplexity worker is launched with skills turned off, so it lists none.
   */
  skills?: readonly string[];
  /**
   * The launch's first message carries its level's rule card, or the whole rule pack in its place
   * (src/rule-cards.ts): the owner's global instructions are left out where the program can. False: it
   * carries neither, so his user scope stays, and his full rules with it (task P29.SS5.SH1.T2). Absent: the launch has no
   * brief of its own to say so, and a strict one leaves the user scope out as before.
   */
  ruleCard?: boolean;
}

/** A file written before the launch (absolute path). It never holds a key. */
export interface LimitsFile {
  path: string;
  content: string;
}

/** What one launch gets for the template's limits. */
export interface LimitsLaunch {
  extraArgs: string[];
  env: Record<string, string>;
  files: LimitsFile[];
  /** The model to launch with in place of the one asked for (agy keeps effort in the model's name). */
  model?: string;
  /** Settings merged into OpenCode's `OPENCODE_CONFIG_CONTENT`. */
  opencodeConfig?: Record<string, unknown>;
  /** The `env` of the owner's own settings, placed beneath the rest of the launch's environment. */
  userEnv?: Record<string, string>;
  /** What was set, in plain words. */
  applied: string[];
  /** What the program cannot take, in plain words: the dispatch result says each. */
  notSupported: string[];
}

/** An MCP server FleetCommand can give one launch by name. */
export type McpSpec =
  | { kind: "stdio"; command: string; args: string[] }
  | { kind: "http"; url: string }
  /** Claude Code's own Chrome connection, turned on with `--chrome`. */
  | { kind: "chrome" };

/** The MCP servers a template may name (KNOWN_MCP_SERVERS in src/agent-templates.ts). */
export function mcpSpec(
  name: string,
  platform: Platform = process.platform as Platform,
): McpSpec | undefined {
  // npx is a batch file on Windows: it runs through cmd, as the owner's own Codex settings do.
  const npx = (args: string[]): McpSpec =>
    platform === "win32"
      ? {
          kind: "stdio",
          command: "cmd.exe",
          args: ["/d", "/c", "npx", ...args],
        }
      : { kind: "stdio", command: "npx", args };
  switch (name) {
    case "context7":
      return npx(["-y", "@upstash/context7-mcp"]);
    case "chrome-devtools":
      return npx(["-y", "chrome-devtools-mcp@latest"]);
    case "supabase":
      return { kind: "http", url: "https://mcp.supabase.com/mcp" };
    case "rea":
      return { kind: "stdio", command: "rea", args: ["mcp"] };
    case "claude-in-chrome":
      return { kind: "chrome" };
    default:
      return undefined;
  }
}

function empty(): LimitsLaunch {
  return { extraArgs: [], env: {}, files: [], applied: [], notSupported: [] };
}

/** `Bash(bun test:*)` → `Bash`. */
export function toolName(entry: string): string {
  return (entry.split("(")[0] ?? entry).trim();
}

/** `Bash(bun test:*)` → `bun test`; null for a plain name. */
export function toolPattern(entry: string): string | null {
  const m = /^[^(]+\((.*)\)$/.exec(entry.trim());
  if (m === null) return null;
  return (m[1] as string).replace(/:\*$/, "").replace(/\*$/, "").trim();
}

function unique(xs: readonly string[]): string[] {
  return [...new Set(xs)];
}

/** Maps the template's tool names to the program's own; names it has no tool for are listed. */
function mapTools(
  tools: readonly string[],
  table: Readonly<Record<string, readonly string[]>>,
): { mapped: string[]; missing: string[]; patterns: string[] } {
  const mapped: string[] = [];
  const missing: string[] = [];
  const patterns: string[] = [];
  for (const entry of tools) {
    const name = toolName(entry);
    const to = table[name];
    if (to === undefined || to.length === 0) missing.push(entry);
    else mapped.push(...to);
    const p = toolPattern(entry);
    if (p !== null) patterns.push(p);
  }
  return { mapped: unique(mapped), missing: unique(missing), patterns };
}

function readOr(ctx: LimitsContext, path: string): string | null {
  if (ctx.readText !== undefined) return ctx.readText(path);
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function homeOf(ctx: LimitsContext): string {
  return ctx.home ?? homedir();
}

function platformOf(ctx: LimitsContext): Platform {
  return ctx.platform ?? (process.platform as Platform);
}

function envOf(ctx: LimitsContext): Record<string, string | undefined> {
  return ctx.env ?? process.env;
}

/** The named servers split into those this harness can be given and those it cannot. */
function namedServers(
  l: HarnessLimits,
  ctx: LimitsContext,
): { name: string; spec: McpSpec | undefined }[] {
  const given = new Set(ctx.given ?? []);
  return unique(l.mcp ?? [])
    .filter((n) => !given.has(n))
    .map((name) => ({ name, spec: mcpSpec(name, platformOf(ctx)) }));
}

// ---------------------------------------------------------------- Claude Code (and Perplexity)
/**
 * The settings of the owner's file a launch with no template does not get back through
 * `--settings`, each left out on purpose. Every other key comes back, one this program has never
 * heard of included (his sandbox, how long conversations are kept, anything added later).
 */
export const CLAUDE_LEFT_OUT: Readonly<Record<string, string>> = {
  env: "it goes into the launch's own environment, never onto a command line",
  attribution: "replaced: never a co-author line",
  includeCoAuthoredBy: "replaced: never a co-author line",
};

/** The owner's own global instruction files, as Claude Code is told to skip them. */
export function claudeGlobalFiles(ctx: LimitsContext): string[] {
  const home = homeOf(ctx).replace(/\\/g, "/").replace(/\/+$/, "");
  return [`${home}/.claude/CLAUDE.md`, `${home}/.claude/rules/**`];
}

/**
 * What a launch takes back from the owner's user settings (`~/.claude/settings.json`) when
 * `--setting-sources project,local` leaves that file out.
 *
 * Strict (a templated launch, decision D-AT1): the hooks, what he has refused (his deny rules and
 * the MCP servers he denied), and the commit and pull request lines. Nothing else comes back:
 * the user's allow rules, plugins, MCP servers and model stay off.
 *
 * `all` (a launch with no template, task P29.SS5.SH1.T1): every setting but those of
 * `CLAUDE_LEFT_OUT`. His `env` goes into the launch's environment (`claudeUserEnv`).
 *
 * `userScope` (a templated launch with neither a card nor the pack): the user scope is on, so his hooks and what he
 * refused are read from his own file and are not passed twice; his plugins are turned off here.
 *
 * `noGlobal`: his global instruction files are named in `claudeMdExcludes`. Leaving the user
 * scope out is not enough for a Berth under the home folder (every one on the Mac): real
 * launches on 25 Dec 2026 from a folder under the home folder still had `~/.claude/CLAUDE.md` with
 * the user scope left out, and no longer had it once `claudeMdExcludes` named it.
 */
export function claudeKeptSettings(
  ctx: LimitsContext,
  o: { all?: boolean; noGlobal?: boolean; userScope?: boolean } = {},
): Record<string, unknown> {
  const kept: Record<string, unknown> = {
    // Never a Claude co-author line, on any machine (rule pack section 3), whether or not the
    // owner's file says so: his own two keys are in `CLAUDE_LEFT_OUT`.
    attribution: { commit: "", pr: "" },
    includeCoAuthoredBy: false,
  };
  const user = claudeUserSettings(ctx);
  if (user !== null) {
    if (o.all === true) {
      for (const [key, value] of Object.entries(user))
        if (!Object.hasOwn(CLAUDE_LEFT_OUT, key)) kept[key] = value;
    } else if (o.userScope === true) {
      if (isObject(user.enabledPlugins))
        kept.enabledPlugins = Object.fromEntries(
          Object.keys(user.enabledPlugins).map((name) => [name, false]),
        );
    } else {
      if (user.hooks !== undefined && typeof user.hooks === "object")
        kept.hooks = user.hooks;
      // What he has refused stays refused, on a strict launch too.
      const deny = isObject(user.permissions) ? user.permissions.deny : null;
      if (Array.isArray(deny) && deny.length > 0) kept.permissions = { deny };
      if (user.deniedMcpServers !== undefined)
        kept.deniedMcpServers = user.deniedMcpServers;
    }
  }
  if (o.noGlobal === true) {
    const own = Array.isArray(kept.claudeMdExcludes)
      ? kept.claudeMdExcludes.filter((x): x is string => typeof x === "string")
      : [];
    kept.claudeMdExcludes = unique([...own, ...claudeGlobalFiles(ctx)]);
  }
  return kept;
}

/** The owner's `~/.claude/settings.json`, or null when it is not there or cannot be read. */
function claudeUserSettings(
  ctx: LimitsContext,
): Record<string, unknown> | null {
  const text = readOr(
    ctx,
    joinPath(
      { platform: platformOf(ctx) },
      homeOf(ctx),
      ".claude",
      "settings.json",
    ),
  );
  if (text === null) return null;
  try {
    const user: unknown = JSON.parse(text);
    return isObject(user) ? user : null;
  } catch {
    return null;
  }
}

/**
 * True when the owner's settings file was read. When it was not (missing, or not JSON), nothing
 * of it can be passed back, so the user scope is never left out: his hooks, deny rules and
 * denied servers would be lost with it.
 */
export function claudeSettingsRead(ctx: LimitsContext): boolean {
  return claudeUserSettings(ctx) !== null;
}

/** The `env` of the owner's settings file, for the launch's own environment. */
export function claudeUserEnv(ctx: LimitsContext): Record<string, string> {
  const env = claudeUserSettings(ctx)?.env;
  const out: Record<string, string> = {};
  if (isObject(env))
    for (const [k, v] of Object.entries(env))
      if (typeof v === "string") out[k] = v;
  return out;
}

/** OpenCode reads `~/.claude/CLAUDE.md` as global instructions unless this is `1`. */
export const OPENCODE_NO_GLOBAL_ENV = "OPENCODE_DISABLE_CLAUDE_CODE_PROMPT";

/**
 * A launch with the owner's global instructions off and nothing else changed (task
 * P29.SS5.SH1.T1), for a Task agent or a work item agent started with no template. It is asked
 * for only when the launch's brief carries its level's rule card (`launchRuleCard` in
 * src/rule-cards.ts); with no card the launch is left as it was and the global instructions stay.
 * Claude Code and Perplexity skip his global instruction files (`claudeMdExcludes`) and leave the
 * user scope out (`--setting-sources project,local`; `local` stays for the Berth's guard hooks),
 * with the rest of his settings passed back through `--settings` and his `env` in the launch's
 * environment. When his settings file cannot be read the user scope stays on, so nothing of his
 * is lost. OpenCode is told not to read `~/.claude/CLAUDE.md`. Every other class has no such
 * option (ADR 0002's table says so) and gets nothing. A templated launch gets the same from its
 * limits when `ctx.ruleCard` is set.
 */
export function globalInstructionsOff(
  className: string,
  ctx: LimitsContext = {},
): LimitsLaunch {
  const r = empty();
  if (className === "claude-code" || className === "perplexity") {
    const read = claudeSettingsRead(ctx);
    if (read) r.extraArgs.push("--setting-sources", "project,local");
    r.extraArgs.push(
      "--settings",
      JSON.stringify(claudeKeptSettings(ctx, { all: true, noGlobal: true })),
    );
    r.userEnv = claudeUserEnv(ctx);
    r.applied.push(
      read
        ? "global instructions off; the rest of the owner's settings passed back (--setting-sources, --settings)"
        : "global instruction files skipped (--settings); the user scope stays on: the owner's settings file could not be read",
    );
  } else if (className === "opencode") {
    r.env[OPENCODE_NO_GLOBAL_ENV] = "1";
    r.applied.push(`global instructions off (${OPENCODE_NO_GLOBAL_ENV}=1)`);
  }
  return r;
}

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/**
 * Claude Code: `--effort`, `--tools` (the built-in tools there are), `--allowedTools` (the same
 * entries, with their patterns, approved without a prompt) and `--strict-mcp-config`, which
 * drops every MCP server but those given with `--mcp-config` on this launch (the claude.ai
 * connectors too). Perplexity's worker keeps its Chrome tools: `--chrome` is in its arguments.
 */
export function claudeLimits(
  l: HarnessLimits,
  ctx: LimitsContext,
  o: { chromeInArgs?: boolean; harness?: string } = {},
): LimitsLaunch {
  const r = empty();
  const harness = o.harness ?? "claude-code";
  if (l.effort !== undefined) {
    if (CLAUDE_EFFORTS.includes(l.effort)) {
      r.extraArgs.push("--effort", l.effort);
      r.applied.push(`effort ${l.effort} (--effort)`);
    } else
      r.notSupported.push(
        `effort ${l.effort}: ${harness} takes ${CLAUDE_EFFORTS.join(", ")}`,
      );
  }
  if (l.tools !== undefined && l.keepUserSettings === true) {
    // An orchestrator level: `--tools` would take away every built-in tool it does not name
    // (Agent, Skill, ToolSearch, AskUserQuestion, Monitor), so the list only approves.
    r.extraArgs.push(`--allowedTools=${l.tools.join(",")}`);
    r.applied.push(
      `tools ${l.tools.join(", ")} approved without a prompt (--allowedTools); the built-in tools stay`,
    );
  } else if (l.tools !== undefined) {
    const names = unique(l.tools.map(toolName));
    // The `=` form: both options take a list and would swallow a following argument.
    r.extraArgs.push(`--tools=${names.join(",")}`);
    r.extraArgs.push(`--allowedTools=${l.tools.join(",")}`);
    r.applied.push(`tools ${l.tools.join(", ")} (--tools, --allowedTools)`);
  }
  if (l.denyTools !== undefined && l.denyTools.length > 0) {
    r.extraArgs.push(`--disallowedTools=${l.denyTools.join(",")}`);
    r.applied.push(
      `tools turned off: ${l.denyTools.join(", ")} (--disallowedTools)`,
    );
  }
  if (l.mcp !== undefined) {
    r.extraArgs.push("--strict-mcp-config");
    const servers: Record<string, unknown> = {};
    let chrome = false;
    for (const { name, spec } of namedServers(l, ctx)) {
      if (spec === undefined)
        r.notSupported.push(`MCP server ${name}: FleetCommand cannot start it`);
      else if (spec.kind === "chrome") chrome = true;
      else if (spec.kind === "stdio")
        servers[name] = { command: spec.command, args: spec.args };
      else servers[name] = { type: "http", url: spec.url };
    }
    if (Object.keys(servers).length > 0)
      r.extraArgs.push("--mcp-config", JSON.stringify({ mcpServers: servers }));
    // Claude in Chrome is a built-in server `--strict-mcp-config` keeps, and the user's
    // settings may turn it on for every session (seen on the PC's first real launch, which
    // listed its 21 tools): it is turned off unless named.
    if (o.chromeInArgs !== true)
      r.extraArgs.push(chrome ? "--chrome" : "--no-chrome");
    const named = unique(l.mcp);
    r.applied.push(
      named.length === 0
        ? "MCP servers: none (--strict-mcp-config)"
        : `MCP servers: only ${named.join(", ")} (--strict-mcp-config)`,
    );
  }
  if (l.keepUserSettings === true) {
    r.applied.push(
      "settings: the user's own kept, with its plugins and skills (an orchestrator level)",
    );
    return r;
  }
  // Strict (D-AT1): the user's settings, plugins and skills are left out. `local` stays: the
  // Berth's guard and permission hooks are in `.claude/settings.local.json`. What the owner
  // keeps on every session comes back through `--settings`.
  // When his settings file cannot be read, nothing of it can be passed back, so the user scope
  // stays on: his hooks, deny rules and denied servers are never lost (task P29.SS5.SH1.T1).
  // Neither a rule card nor the pack: the user scope stays on, because the owner's global rules are
  // read with it and any doubt means the full rules (task P29.SS5.SH1.T2).
  const settingsRead = claudeSettingsRead(ctx);
  const noCard = ctx.ruleCard === false;
  if (settingsRead && !noCard)
    r.extraArgs.push("--setting-sources", "project,local");
  r.extraArgs.push(
    "--settings",
    JSON.stringify(
      claudeKeptSettings(ctx, {
        noGlobal: ctx.ruleCard === true,
        userScope: noCard,
      }),
    ),
  );
  r.applied.push(
    settingsRead && noCard
      ? "settings: the user scope stays on with the owner's full rules and his allow rules, because there is no rule card and the rule pack could not be read; his plugins are off and the no-co-author lines passed (--settings)"
      : settingsRead
        ? "settings: project and local only; the owner's hooks, what he refused and the no-co-author lines passed back (--setting-sources, --settings)"
        : "settings: the user scope stays on, because the owner's settings file could not be read; the no-co-author lines passed (--settings)",
  );
  if ((ctx.skills ?? []).length === 0) {
    r.extraArgs.push("--disable-slash-commands");
    r.applied.push("skills: none (--disable-slash-commands)");
  } else
    r.applied.push(
      `skills: only ${(ctx.skills ?? []).join(", ")} (Claude Code's own bundled skills stay)`,
    );
  return r;
}

// ---------------------------------------------------------------- Antigravity (agy)

/** The custom agent agy is started as (`--agent`); its file sits in the Berth. */
export const AGY_AGENT_NAME = "fleet-worker";
export const AGY_AGENT_DIR = ".agents/agents";

/** agy 1.6's tools for a custom agent, by the template's names. Grep and Glob have none. */
const AGY_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ["read_file"],
  Edit: ["edit_file"],
  MultiEdit: ["edit_file"],
  Write: ["write_file"],
  Bash: ["run_command"],
  WebSearch: ["search_web"],
};

const AGY_EFFORT_WORD: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
};

/**
 * agy: `--effort` is refused for every model agy 1.6 lists ("--effort is not supported for
 * model ..."); the effort is part of the model's name instead (`Gemini Hydrogen (Low)`), so the
 * model is renamed when agy's own list (`agy models`) has that name. `--settings` cannot hold MCP
 * servers ("unknown setting"), and agy has no tool flag; a custom agent can: a Markdown agent in
 * the Berth with `tools:` and `inheritMcp: false`, started with `--agent`, sees only those tools
 * and no MCP server. agy adds a few fixed tools of its own (manage_task, list_resources,
 * read_resource).
 */
export function agyLimits(l: HarnessLimits, ctx: LimitsContext): LimitsLaunch {
  const r = empty();
  if (l.effort !== undefined) {
    const word = AGY_EFFORT_WORD[l.effort];
    const model = ctx.model;
    if (word === undefined)
      r.notSupported.push(
        `effort ${l.effort}: agy names its models with Low, Medium, High or XHigh`,
      );
    else if (model === undefined) {
      r.extraArgs.push("--effort", l.effort);
      r.applied.push(`effort ${l.effort} (--effort, agy's default model)`);
    } else if (/\([A-Za-z]+\)\s*$/.test(model))
      r.notSupported.push(
        `effort ${l.effort}: the model ${model} already names its effort; kept`,
      );
    else {
      const named = `${model} (${word})`;
      // `agy models` prints `<id>\t<name>` per model (agy 1.6); anything else is not a list.
      const raw = (ctx.probe ?? (() => null))(["agy", "models"]);
      const names =
        raw
          ?.split(/\r?\n/)
          .filter((line) => line.includes("\t"))
          .map((line) => (line.split("\t").at(-1) as string).trim()) ?? [];
      const list = names.length === 0 ? null : names;
      const has = list?.includes(named) ?? false;
      if (has) {
        r.model = named;
        r.applied.push(`effort ${l.effort} (model ${named})`);
      } else
        r.notSupported.push(
          list === null
            ? `effort ${l.effort}: agy's model list could not be read, so ${model} runs at its own effort`
            : `effort ${l.effort}: agy has no model ${named}, so ${model} runs at its own effort`,
        );
    }
  }
  if (l.tools === undefined && l.mcp === undefined) return r;
  if (ctx.berth === undefined) {
    r.notSupported.push(
      "tools and MCP: agy needs the Berth for its agent file; not set",
    );
    return r;
  }
  const front = [
    "---",
    `name: ${AGY_AGENT_NAME}`,
    "description: FleetCommand worker started from an agent template.",
    "mainAgent: true",
  ];
  if (l.mcp !== undefined) {
    front.push("inheritMcp: false");
    const named = namedServers(l, ctx).map((s) => s.name);
    if (named.length > 0)
      r.notSupported.push(
        `MCP servers ${named.join(", ")}: agy cannot be given one for a single launch; none given`,
      );
    r.applied.push("MCP servers: none (agent inheritMcp: false)");
  }
  if (l.tools !== undefined) {
    const m = mapTools(l.tools, AGY_TOOLS);
    if (m.mapped.length > 0) {
      front.push("tools:");
      for (const t of m.mapped) front.push(`  - ${t}`);
    } else front.push("tools: []");
    r.applied.push(
      `tools ${m.mapped.join(", ") || "none"} (agent ${AGY_AGENT_NAME}, --agent)`,
    );
    if (m.missing.length > 0)
      r.notSupported.push(
        `tools ${m.missing.join(", ")}: agy 1.6 has no such tool for a custom agent`,
      );
    if (m.patterns.length > 0)
      r.notSupported.push(
        `command patterns (${m.patterns.join(", ")}): agy runs any command once run_command is allowed`,
      );
  }
  front.push("---");
  const dir = joinPath(
    { platform: platformOf(ctx) },
    ctx.berth,
    ...AGY_AGENT_DIR.split("/"),
  );
  r.files.push({
    path: joinPath({ platform: platformOf(ctx) }, dir, `${AGY_AGENT_NAME}.md`),
    content: `${[
      ...front,
      "# FleetCommand worker",
      "",
      "You are a FleetCommand worker in this folder. Use only the tools you are given, and work the brief in your first message.",
    ].join("\n")}\n`,
  });
  // Kept out of the Task's commits, as the skills folder is (src/skills.ts).
  r.files.push({
    path: joinPath({ platform: platformOf(ctx) }, dir, ".gitignore"),
    content: "*\n",
  });
  r.extraArgs.push("--agent", AGY_AGENT_NAME);
  return r;
}

// ---------------------------------------------------------------- Codex

const CODEX_EFFORTS = ["minimal", "low", "medium", "high", "xhigh"];

/** The names of the MCP servers in Codex's own settings (`[mcp_servers.<name>]`). */
export function codexUserServers(text: string): string[] {
  const out: string[] = [];
  const re =
    /^\s*\[\s*mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*[\].]/gm;
  for (const m of text.matchAll(re)) out.push((m[1] ?? m[2] ?? m[3]) as string);
  const inline = /^\s*mcp_servers\.([A-Za-z0-9_-]+)\s*=/gm;
  for (const m of text.matchAll(inline)) out.push(m[1] as string);
  return unique(out);
}

/**
 * Codex: `-c model_reasoning_effort=<level>` (the key, read from codex 0.172: it runs with it),
 * `--sandbox read-only` for a read-only template (Codex has no per-tool allow list), and every
 * MCP server in the user's `config.toml` turned off for this launch with
 * `-c mcp_servers.<name>.enabled=false`; `--disable apps` drops the ChatGPT connectors Codex
 * serves as MCP tools. `-c mcp_servers={}` does not: an override merges into the table.
 */
export function codexLimits(
  l: HarnessLimits,
  ctx: LimitsContext,
): LimitsLaunch {
  const r = empty();
  const c = (kv: string) => r.extraArgs.push("-c", kv);
  if (l.effort !== undefined) {
    if (CODEX_EFFORTS.includes(l.effort)) {
      c(`model_reasoning_effort=${JSON.stringify(l.effort)}`);
      r.applied.push(`effort ${l.effort} (model_reasoning_effort)`);
    } else
      r.notSupported.push(
        `effort ${l.effort}: codex takes ${CODEX_EFFORTS.join(", ")}`,
      );
  }
  if (l.tools !== undefined)
    r.notSupported.push(
      `tools ${l.tools.join(", ")}: codex has no per-tool allow list; not enforced`,
    );
  if (l.readOnly === true) {
    r.extraArgs.push("--sandbox", "read-only");
    r.applied.push("read-only (--sandbox read-only)");
  }
  if (l.mcp !== undefined) {
    const env = envOf(ctx);
    const codexHome =
      env.CODEX_HOME ??
      joinPath({ platform: platformOf(ctx) }, homeOf(ctx), ".codex");
    const text = readOr(
      ctx,
      joinPath({ platform: platformOf(ctx) }, codexHome, "config.toml"),
    );
    const keep = new Set([...(l.mcp ?? []), ...(ctx.given ?? [])]);
    const off = (text === null ? [] : codexUserServers(text)).filter(
      (n) => !keep.has(n),
    );
    for (const n of off) c(`mcp_servers.${n}.enabled=false`);
    r.extraArgs.push("--disable", "apps");
    for (const { name, spec } of namedServers(l, ctx)) {
      const p = `mcp_servers.${name}`;
      if (spec === undefined || spec.kind === "chrome")
        r.notSupported.push(`MCP server ${name}: codex cannot be given it`);
      else if (spec.kind === "stdio") {
        c(`${p}.command=${JSON.stringify(spec.command)}`);
        c(`${p}.args=${JSON.stringify(spec.args)}`);
        c(`${p}.enabled=true`);
      } else {
        c(`${p}.url=${JSON.stringify(spec.url)}`);
        c(`${p}.enabled=true`);
      }
    }
    const named = unique(l.mcp);
    r.applied.push(
      `MCP servers: ${named.length === 0 ? "none" : `only ${named.join(", ")}`} (${off.length} of the user's turned off, apps off)`,
    );
  }
  return r;
}

// ---------------------------------------------------------------- OpenCode

/** The agent OpenCode is started as (`--agent`), written into its launch settings. */
export const OPENCODE_AGENT_NAME = "fleet";

const OPENCODE_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ["read"],
  Grep: ["grep"],
  Glob: ["glob", "list"],
  Edit: ["edit"],
  MultiEdit: ["edit"],
  Write: ["write"],
  Bash: ["bash"],
  WebFetch: ["webfetch"],
  WebSearch: ["websearch"],
  TodoWrite: ["todowrite"],
};

/** Removes `//` and `/* *\/` comments and trailing commas outside strings (an opencode.jsonc). */
function stripJsonc(text: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (inStr) {
      out += ch;
      if (ch === "\\") out += text[++i] ?? "";
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** OpenCode 2 calls its shell tool `shell` (read from 2.4.3 on the Mac); 1.x calls it `bash`. */
const OPENCODE2_TOOLS: Readonly<Record<string, readonly string[]>> = {
  ...OPENCODE_TOOLS,
  Bash: ["shell"],
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The names of the MCP servers in OpenCode's own settings (opencode.json or .jsonc): 1.x keeps
 * them as `mcp.<name>`, 2.x as `mcp.servers.<name>` (and ignores the 1.x shape).
 */
export function opencodeUserServers(text: string, major = 1): string[] {
  try {
    const d = JSON.parse(stripJsonc(text)) as { mcp?: unknown };
    const mcp = d.mcp;
    if (!isObject(mcp)) return [];
    if (major >= 2)
      return isObject(mcp.servers) ? Object.keys(mcp.servers) : [];
    return Object.keys(mcp).filter((k) => k !== "servers");
  } catch {
    return [];
  }
}

/**
 * Which OpenCode is installed, from its `run --help`: 1.x has `--variant`, 2.x takes the
 * variant in the model (`provider/model#variant`). Unread help counts as 1.x, the class's own
 * fallback for its version flags.
 */
export function opencodeMajor(help: string | null): number {
  if (help === null) return 1;
  if (help.includes("--variant")) return 1;
  if (help.includes("#variant")) return 2;
  return 1;
}

/**
 * OpenCode: an agent `fleet` in the launch settings whose `tools` turn everything off
 * (`"*": false`) but the allowed tools (in 1.x a command pattern is held by `permission.bash`),
 * started with `--agent fleet`, and each of the user's MCP servers turned off: `enabled: false`
 * in 1.x, `mcp.servers.<name>.disabled` in 2.x. Effort: 1.x `--variant <effort>`; 2.x has no
 * such flag, and a `model#variant` that the model lacks fails the launch ("Variant unavailable
 * for opencode/big-pickle: low", read on the Mac), so it is said "not supported". The settings
 * are merged into the `OPENCODE_CONFIG_CONTENT` the route writes.
 */
export function opencodeLimits(
  l: HarnessLimits,
  ctx: LimitsContext,
): LimitsLaunch {
  const r = empty();
  const major = opencodeMajor(
    (ctx.probe ?? (() => null))(["opencode", "run", "--help"]),
  );
  if (l.effort !== undefined) {
    if (major >= 2)
      r.notSupported.push(
        `effort ${l.effort}: OpenCode 2 has no --variant, and a model variant differs per model; not set`,
      );
    else {
      r.extraArgs.push("--variant", l.effort);
      r.applied.push(`effort ${l.effort} (--variant)`);
    }
  }
  const config: Record<string, unknown> = {};
  const mcp: Record<string, unknown> = {};
  const named = namedServers(l, ctx);
  if (l.mcp !== undefined) {
    const p = { platform: platformOf(ctx) };
    const env = envOf(ctx);
    const dir =
      env.XDG_CONFIG_HOME === undefined
        ? joinPath(p, homeOf(ctx), ".config", "opencode")
        : joinPath(p, env.XDG_CONFIG_HOME, "opencode");
    const keep = new Set([...(l.mcp ?? []), ...(ctx.given ?? [])]);
    const user = unique(
      ["opencode.json", "opencode.jsonc"].flatMap((f) => {
        const text = readOr(ctx, joinPath(p, dir, f));
        return text === null ? [] : opencodeUserServers(text, major);
      }),
    ).filter((n) => !keep.has(n));
    const on = major >= 2 ? {} : { enabled: true };
    for (const n of user)
      mcp[n] = major >= 2 ? { disabled: true } : { enabled: false };
    for (const { name, spec } of named) {
      if (spec === undefined || spec.kind === "chrome")
        r.notSupported.push(`MCP server ${name}: opencode cannot be given it`);
      else if (spec.kind === "stdio")
        mcp[name] = {
          type: "local",
          command: [spec.command, ...spec.args],
          ...on,
        };
      else mcp[name] = { type: "remote", url: spec.url, ...on };
    }
    const list = unique(l.mcp);
    r.applied.push(
      `MCP servers: ${list.length === 0 ? "none" : `only ${list.join(", ")}`} (${user.length} of the user's turned off)`,
    );
  }
  if (Object.keys(mcp).length > 0)
    config.mcp = major >= 2 ? { servers: mcp } : mcp;
  if (l.tools !== undefined) {
    const m = mapTools(l.tools, major >= 2 ? OPENCODE2_TOOLS : OPENCODE_TOOLS);
    const tools: Record<string, boolean> = { "*": false };
    for (const t of m.mapped) tools[t] = true;
    for (const { name, spec } of named)
      if (spec !== undefined && spec.kind !== "chrome")
        tools[`${name}_*`] = true;
    // A server dispatch itself gives (the ask tool, a REA task's rea) keeps its tools.
    for (const name of ctx.given ?? []) tools[`${name}_*`] = true;
    const agent: Record<string, unknown> = {
      mode: "primary",
      description: "FleetCommand worker started from an agent template",
      tools,
    };
    const bashPatterns = l.tools
      .filter((t) => toolName(t) === "Bash")
      .map(toolPattern);
    const patterns = bashPatterns.filter((p): p is string => p !== null);
    if (patterns.length > 0 && major >= 2)
      r.notSupported.push(
        `command patterns (${patterns.join(", ")}): OpenCode 2 runs any command once shell is allowed`,
      );
    else if (patterns.length > 0 && patterns.length === bashPatterns.length) {
      const bash: Record<string, string> = {};
      for (const p of patterns) bash[`${p}*`] = "allow";
      bash["*"] = "deny";
      agent.permission = { bash };
    }
    config.agent = { [OPENCODE_AGENT_NAME]: agent };
    r.extraArgs.push("--agent", OPENCODE_AGENT_NAME);
    r.applied.push(
      `tools ${m.mapped.join(", ") || "none"} (agent ${OPENCODE_AGENT_NAME}, --agent)`,
    );
    if (m.missing.length > 0)
      r.notSupported.push(
        `tools ${m.missing.join(", ")}: opencode has no such tool`,
      );
  }
  // The owner's global instructions stay out of a worker whose brief carries its rule card (task
  // P29.SS5.SH1.T1); with no card they stay.
  if (ctx.ruleCard === true) {
    r.env[OPENCODE_NO_GLOBAL_ENV] = "1";
    r.applied.push(`global instructions off (${OPENCODE_NO_GLOBAL_ENV}=1)`);
  }
  if (Object.keys(config).length > 0) r.opencodeConfig = config;
  return r;
}

/** Merges limits settings into an `OPENCODE_CONFIG_CONTENT` value (the route's, or none). */
export function mergeOpencodeConfig(
  current: string | undefined,
  extra: Record<string, unknown>,
): string {
  let base: Record<string, unknown> = {};
  if (current !== undefined) {
    try {
      base = JSON.parse(current) as Record<string, unknown>;
    } catch {
      base = {};
    }
  }
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    const b = base[k];
    out[k] =
      typeof b === "object" &&
      b !== null &&
      !Array.isArray(b) &&
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v)
        ? {
            ...(b as Record<string, unknown>),
            ...(v as Record<string, unknown>),
          }
        : v;
  }
  return JSON.stringify(out);
}

/** A launch environment with the limits' own on top and their OpenCode settings merged in. */
export function withLimitsEnv(
  env: Record<string, string>,
  limits: LimitsLaunch | undefined,
): Record<string, string> {
  // The owner's own env sits beneath everything: a route's key and address are never replaced by it.
  const extra = { ...limits?.userEnv, ...env, ...limits?.env };
  if (limits?.opencodeConfig !== undefined)
    extra.OPENCODE_CONFIG_CONTENT = mergeOpencodeConfig(
      extra.OPENCODE_CONFIG_CONTENT,
      limits.opencodeConfig,
    );
  return extra;
}

/** Writes the files a launch's limits need, before it starts. */
export function writeLimitsFiles(limits: LimitsLaunch): void {
  for (const f of limits.files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.content);
  }
}

// ---------------------------------------------------------------- Pi

const PI_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ["read"],
  Grep: ["grep"],
  Glob: ["find", "ls"],
  Edit: ["edit"],
  MultiEdit: ["edit"],
  Write: ["write"],
  Bash: ["bash"],
};

/**
 * Pi 0.73 (read on the Mac): `--tools <list>`, an allow list over the built-in, extension and
 * custom tools. Pi has `--thinking <level>`, but its only models are the route's, whose provider
 * file says `supportsReasoningEffort: false`; with it the request Pi sends carries no effort
 * (read from that request on the Mac), so the effort is said "not supported", not passed. Pi has
 * no MCP client, so it never has a server it was not given, and cannot be given one.
 */
export function piLimits(l: HarnessLimits, ctx: LimitsContext): LimitsLaunch {
  const r = empty();
  if (l.effort !== undefined)
    r.notSupported.push(
      `effort ${l.effort}: pi's OmniRoute route sends no reasoning effort to the model`,
    );
  if (l.tools !== undefined) {
    const m = mapTools(l.tools, PI_TOOLS);
    // Pi's --tools filters extension tools too, so the ask tool's extension (ask_owner, which
    // dispatch writes for every Pi launch) is named or it would be cut off.
    r.extraArgs.push(
      "--tools",
      [...m.mapped, "ask_owner", "report_status"].join(","),
    );
    r.applied.push(`tools ${m.mapped.join(", ") || "none"} (--tools)`);
    if (m.missing.length > 0)
      r.notSupported.push(`tools ${m.missing.join(", ")}: pi has no such tool`);
    if (m.patterns.length > 0)
      r.notSupported.push(
        `command patterns (${m.patterns.join(", ")}): pi runs any command once bash is allowed`,
      );
  }
  if (l.mcp !== undefined) {
    r.applied.push("MCP servers: none (pi has no MCP client)");
    const named = namedServers(l, ctx).map((s) => s.name);
    if (named.length > 0)
      r.notSupported.push(
        `MCP servers ${named.join(", ")}: pi has no MCP client; none given`,
      );
  }
  return r;
}

// ---------------------------------------------------------------- any other class

/** A class whose program takes none of the limits: each asked for is said, nothing is set. */
export function unsupportedLimits(
  harness: string,
  l: HarnessLimits,
): LimitsLaunch {
  const r = empty();
  if (l.effort !== undefined)
    r.notSupported.push(`effort ${l.effort}: ${harness} has no effort setting`);
  if (l.tools !== undefined)
    r.notSupported.push(
      `tools ${l.tools.join(", ")}: ${harness} has no tool allow list; not enforced`,
    );
  if (l.mcp !== undefined)
    r.notSupported.push(
      `MCP servers: ${harness} cannot turn its MCP servers off for one launch`,
    );
  return r;
}
