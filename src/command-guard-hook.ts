// The command guard in a Berth (task P17.SS1.SH1.T1; ADR 0007). Three parts:
//   - the setting `command_guard` in the fleet home's settings.json (on by default; turning it
//     off is the owner's alone: `fleetctl guard off` refuses inside a Commander, and the rules
//     refuse a Commander's own `fleetctl guard off`);
//   - the hook: `fleetctl guard hook`, run by Claude Code and Codex before each shell command.
//     It reads the harness's JSON from standard input, asks `checkCommand`, and on a refusal
//     appends `guard.refused` to the ledger, files it to MemPalace, tells the agent not to retry
//     and to report blocked, and exits 2 (both harnesses stop the command on exit 2);
//   - the install: dispatch writes the hook into the Berth's Claude Code and Codex settings.
// The guard fails open: a hook that cannot read its input or its ledger lets the command run,
// because it is an accident net and not a sandbox. Standard library only.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  checkCommand,
  type GuardRefusal,
  refusalMessage,
} from "./command-guard.ts";
import {
  ensureFleetHome,
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import {
  checkHeredocWrite,
  type HeredocRefusal,
  heredocRefusalMessage,
} from "./heredoc-guard.ts";
import { herdrHomeDir } from "./install.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import { selfCommand } from "./self-command.ts";
import {
  checkFileWrite,
  checkShellWrite,
  patchTargets,
  type WriteScope,
  writeRefusalMessage,
} from "./write-guard.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const GUARD_REFUSED_EVENT = "guard.refused";
/** Set in every Commander's environment: a Commander may not change the guard setting. */
export const COMMANDER_ENV = "FLEET_COMMANDER_TASK";
export const GUARD_USAGE =
  "Usage: fleetctl guard [on|off] [--json] | fleetctl guard check <command...> | fleetctl guard hook --repo <path> --task <id> [--harness claude-code|codex|antigravity|opencode] | fleetctl guard level --level <admiral|commodore|captain> [--repo <path>] [--ship|--station|--planet <id>]";

export type GuardSetting = "on" | "off";

/** The saved setting; on unless the owner turned it off. */
export function readGuardSetting(o: FleetHomeOptions = {}): GuardSetting {
  return readFleetSettings(getFleetHome(o))?.command_guard === "off"
    ? "off"
    : "on";
}

export class GuardSettingError extends Error {}

/** Save the setting. Refused inside a Commander (owner-only). */
export function writeGuardSetting(
  value: GuardSetting,
  o: FleetHomeOptions & { env?: Record<string, string | undefined> } = {},
): GuardSetting {
  const env = o.env ?? process.env;
  if ((env[COMMANDER_ENV] ?? "") !== "")
    throw new GuardSettingError(
      "the command guard setting is the owner's alone; a Commander cannot change it",
    );
  const { homeDir, settings } = ensureFleetHome(o);
  writeFleetSettings(homeDir, { ...settings, command_guard: value });
  return value;
}

// ---- Writing the hook into a Berth -----------------------------------------------------------

export type Json = Record<string, unknown>;

/** One word of a command line, quoted when it has a space; slashes forward so no shell eats them. */
export function shellWord(w: string): string {
  const s = w.replace(/\\/g, "/");
  return /[\s"'$`&|;()<>]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

/** The harnesses a guard hook is written for (task P10.SS1.SH1.T148 added the last two). */
export type GuardHarness = "claude-code" | "codex" | "antigravity" | "opencode";

/** The program and arguments that run the hook, as separate words (no shell involved). */
export function hookArgv(
  repo: string,
  task: string,
  harness: GuardHarness,
  program: string[] = selfCommand(),
): string[] {
  return [
    ...program,
    "guard",
    "hook",
    "--repo",
    repo,
    "--task",
    task,
    "--harness",
    harness,
  ];
}

/** The command a harness runs for the hook. */
export function hookCommandLine(
  repo: string,
  task: string,
  harness: GuardHarness,
  program: string[] = selfCommand(),
): string {
  return hookArgv(repo, task, harness, program).map(shellWord).join(" ");
}

/** What marks a hook entry as this guard's, so a second install replaces it and never doubles it. */
const OWNED = /\bguard hook\b/;

export function readJsonObject(file: string): Json {
  if (!existsSync(file)) return {};
  const v = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (v === null || typeof v !== "object" || Array.isArray(v))
    throw new Error(`${file} does not hold a JSON object`);
  return v as Json;
}

function withGuardHook(doc: Json, matcher: string, command: string): Json {
  const hooks = (
    typeof doc.hooks === "object" &&
    doc.hooks !== null &&
    !Array.isArray(doc.hooks)
      ? doc.hooks
      : {}
  ) as Record<string, unknown[]>;
  const kept = (Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : []).filter(
    (g) => {
      const inner = (g as { hooks?: { command?: unknown }[] })?.hooks;
      return !(
        Array.isArray(inner) &&
        inner.some(
          (h) => typeof h?.command === "string" && OWNED.test(h.command),
        )
      );
    },
  );
  kept.push({ matcher, hooks: [{ type: "command", command }] });
  hooks.PreToolUse = kept;
  return { ...doc, hooks };
}

/** Keep the written files out of the Berth's commits: add them to the repository's exclude file. */
export function excludeFromCommits(berth: string, patterns: string[]): void {
  try {
    const raw = execFileSync(
      "git",
      ["rev-parse", "--git-path", "info/exclude"],
      {
        cwd: berth,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    ).trim();
    const file = isAbsolute(raw) ? raw : resolve(berth, raw);
    const have = existsSync(file) ? readFileSync(file, "utf8") : "";
    const add = patterns.filter((p) => !have.split(/\r?\n/).includes(p));
    if (add.length === 0) return;
    mkdirSync(dirname(file), { recursive: true });
    refuseRealWrite(file, "the real fleet home");
    appendFileSync(
      file,
      `${have === "" || have.endsWith("\n") ? "" : "\n"}${add.join("\n")}\n`,
    );
  } catch {
    // Not a git folder, or git is missing: nothing to exclude.
  }
}

export interface InstalledGuard {
  file: string;
  command: string;
}

/** The name Antigravity's hooks.json keeps this guard under, so a second install replaces it. */
export const AGY_HOOK_NAME = "fleet-command-guard";
/** The OpenCode plugin file this guard writes (in both plugin folder spellings OpenCode has used). */
export const OPENCODE_PLUGIN_FILE = "fleet-command-guard.js";
export const OPENCODE_PLUGIN_DIRS = [
  join(".opencode", "plugins"),
  join(".opencode", "plugin"),
];

/**
 * The OpenCode plugin (task P10.SS1.SH1.T148): a `tool.execute.before` hook that hands each
 * `bash` call to the same `fleetctl guard hook` the other harnesses run, in Claude Code's JSON
 * shape, and throws the hook's words when it exits 2 (OpenCode stops the tool when a plugin
 * throws). It fails open: a hook that cannot start or answers anything but 2 lets the call run.
 */
export function opencodePluginSource(argv: string[]): string {
  return [
    "// Written by `fleetctl dispatch` (the command guard). Do not edit; a dispatch replaces it.",
    'import { spawnSync } from "node:child_process";',
    `const HOOK = ${JSON.stringify(argv)};`,
    "export const FleetCommandGuard = async ({ directory }) => ({",
    '  "tool.execute.before": async (input, output) => {',
    "    const command = output?.args?.command;",
    "    const file_path = output?.args?.filePath;",
    '    const shell = input?.tool === "bash";',
    '    if (!shell && input?.tool !== "write" && input?.tool !== "edit") return;',
    '    if (typeof (shell ? command : file_path) !== "string") return;',
    "    let r;",
    "    try {",
    "      r = spawnSync(HOOK[0], HOOK.slice(1), {",
    "        input: JSON.stringify({",
    '          tool_name: shell ? "Bash" : "Write",',
    "          tool_input: shell ? { command } : { file_path },",
    "          cwd: directory,",
    "        }),",
    '        encoding: "utf8",',
    "        timeout: 20000,",
    "        windowsHide: true,",
    "      });",
    "    } catch {",
    "      return;",
    "    }",
    "    if (r && r.status === 2)",
    '      throw new Error((r.stderr || "refused by the command guard").trim());',
    "  },",
    "});",
    "",
  ].join("\n");
}

/** Antigravity's hooks.json with this guard's entry set, every other hook kept. */
function withAgyHook(doc: Json, command: string): Json {
  return {
    ...doc,
    [AGY_HOOK_NAME]: {
      PreToolUse: [
        {
          matcher: "run_command",
          hooks: [{ type: "command", command, timeout: 30 }],
        },
      ],
    },
  };
}

/**
 * Write the guard hook into a Berth for a harness: Claude Code's `.claude/settings.local.json`
 * (PreToolUse on Bash and PowerShell), Codex's `.codex/hooks.json` (PreToolUse on Bash),
 * Antigravity's `.agents/hooks.json` (PreToolUse on `run_command`) or an OpenCode plugin under
 * `.opencode/plugins/` (`tool.execute.before` on `bash`). Other harnesses have no hook to
 * write; null is returned. What was in the file stays.
 */
export function installGuard(o: {
  berth: string;
  repo: string;
  task: string;
  harness: string;
  program?: string[];
}): InstalledGuard | null {
  if (o.harness === "antigravity") {
    const file = join(o.berth, ".agents", "hooks.json");
    const command = hookCommandLine(o.repo, o.task, "antigravity", o.program);
    mkdirSync(dirname(file), { recursive: true });
    refuseRealWrite(file, "the real fleet home");
    writeFileSync(
      file,
      `${JSON.stringify(withAgyHook(readJsonObject(file), command), null, 2)}\n`,
    );
    excludeFromCommits(o.berth, [".agents/hooks.json"]);
    return { file, command };
  }
  if (o.harness === "opencode") {
    const argv = hookArgv(o.repo, o.task, "opencode", o.program);
    const source = opencodePluginSource(argv);
    let first = "";
    for (const d of OPENCODE_PLUGIN_DIRS) {
      const file = join(o.berth, d, OPENCODE_PLUGIN_FILE);
      mkdirSync(dirname(file), { recursive: true });
      refuseRealWrite(file, "the real fleet home");
      writeFileSync(file, source);
      if (first === "") first = file;
    }
    excludeFromCommits(
      o.berth,
      OPENCODE_PLUGIN_DIRS.map(
        (d) => `${d.replace(/\\/g, "/")}/${OPENCODE_PLUGIN_FILE}`,
      ),
    );
    return { file: first, command: argv.map(shellWord).join(" ") };
  }
  if (o.harness !== "claude-code" && o.harness !== "codex") return null;
  const file =
    o.harness === "claude-code"
      ? join(o.berth, ".claude", "settings.local.json")
      : join(o.berth, ".codex", "hooks.json");
  const command = hookCommandLine(o.repo, o.task, o.harness, o.program);
  const doc = withGuardHook(
    readJsonObject(file),
    o.harness === "claude-code"
      ? "Bash|PowerShell|Write|Edit|MultiEdit|NotebookEdit"
      : "Bash|apply_patch",
    command,
  );
  mkdirSync(dirname(file), { recursive: true });
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  excludeFromCommits(o.berth, [
    o.harness === "claude-code"
      ? ".claude/settings.local.json"
      : ".codex/hooks.json",
  ]);
  return { file, command };
}

// ---- The hook --------------------------------------------------------------------------------

export interface HookInput {
  tool_name?: string;
  tool_input?: {
    command?: unknown;
    file_path?: unknown;
    notebook_path?: unknown;
  };
  /** Antigravity's spelling of the same call (camelCase JSON): `run_command` with `CommandLine`. */
  toolCall?: { name?: unknown; args?: { CommandLine?: unknown } };
  cwd?: string;
}

export interface HookDeps extends FleetHomeOptions {
  ledger?: LedgerOptions;
  /** Files the refusal to MemPalace; best effort. Default: Memory Alpha's hub when one is recorded. */
  file?: (info: {
    repo: string;
    task: string;
    id: string;
    rule: string;
    reason: string;
    tool: string;
    command: string;
  }) => Promise<void>;
}

/** The command text in what a harness sent, or null when there is none. */
export function commandOf(input: HookInput): string | null {
  const c = input.tool_input?.command ?? input.toolCall?.args?.CommandLine;
  return typeof c === "string" ? c : null;
}

const SHOWN = 300;

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** The folders no Commander writes: the installed app's home and the fleet home. */
function writeScope(cwd: string, deps: HookDeps): WriteScope {
  return {
    roots: [herdrHomeDir(deps), getFleetHome(deps)],
    cwd,
    ...(deps.home === undefined ? {} : { home: deps.home }),
    ...(deps.env === undefined ? {} : { env: deps.env }),
  };
}

/** The shell command rules: wrecks, then writes outside the Berth, then heredoc writes. */
function judgeCommand(
  command: string,
  repo: string,
  input: HookInput,
  deps: HookDeps,
): GuardRefusal | null {
  const wrecks = checkCommand(command);
  if (wrecks.blocked) return wrecks;
  const write = checkShellWrite(command, writeScope(input.cwd ?? repo, deps));
  if (write !== null) return write;
  // The edit guard (task P10.SS1.SH1.T146): a file written through a heredoc or here-string is
  // refused with its own words, which send the agent to its edit tool instead of to "blocked".
  const heredoc = checkHeredocWrite(command, {
    inside: [repo, ...(input.cwd === undefined ? [] : [input.cwd])],
  });
  return heredoc.blocked ? heredoc : null;
}

/**
 * Judge one hook call. Returns the exit code and the words for the agent (standard error).
 * 0: let it run. 2: refused.
 */
export async function runGuardHook(
  stdin: string,
  o: { repo: string; task: string; harness: string },
  deps: HookDeps = {},
): Promise<{ code: 0 | 2; message?: string; refusal?: GuardRefusal }> {
  let input: HookInput;
  try {
    input = JSON.parse(stdin) as HookInput;
  } catch {
    return { code: 0 };
  }
  // An edit tool names a file; Codex's apply_patch carries a patch, which is not a command.
  const patch = input.tool_name === "apply_patch";
  const edit = patch || EDIT_TOOLS.has(input.tool_name ?? "");
  const text = commandOf(input);
  const files = patch
    ? patchTargets(text ?? "")
    : [input.tool_input?.file_path, input.tool_input?.notebook_path].filter(
        (f): f is string => typeof f === "string",
      );
  const command = edit ? files.join(" ") : text;
  if (command === null || command === "") return { code: 0 };
  if (readGuardSetting(deps) === "off") return { code: 0 };
  let verdict: GuardRefusal | null = null;
  if (edit) {
    const scope = writeScope(input.cwd ?? o.repo, deps);
    for (const f of files) verdict ??= checkFileWrite(f, scope);
  } else verdict = judgeCommand(command, o.repo, input, deps);
  if (verdict === null) return { code: 0 };

  const tool =
    input.tool_name ??
    (typeof input.toolCall?.name === "string" ? input.toolCall.name : "Bash");
  let id = "";
  try {
    const r = await appendEvent(
      o.repo,
      {
        kind: GUARD_REFUSED_EVENT,
        data: {
          task: o.task,
          harness: o.harness,
          tool,
          rule: verdict.rule,
          reason: verdict.reason,
          command:
            command.length > SHOWN ? `${command.slice(0, SHOWN)}...` : command,
        },
      },
      deps.ledger ?? (deps.home === undefined ? {} : { home: deps.home }),
    );
    id = r.record.id;
  } catch {
    // The refusal stands even when the ledger cannot be written.
  }
  try {
    await deps.file?.({
      repo: o.repo,
      task: o.task,
      id,
      rule: verdict.rule,
      reason: verdict.reason,
      tool,
      command,
    });
  } catch {
    // Filing is best effort.
  }
  return {
    code: 2,
    message:
      verdict.rule === "heredoc-file-write"
        ? heredocRefusalMessage(verdict as HeredocRefusal, o.task)
        : verdict.rule === "write-outside-berth"
          ? writeRefusalMessage(verdict, o.task)
          : refusalMessage(verdict, o.task),
    refusal: verdict,
  };
}
