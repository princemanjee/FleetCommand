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
import { checkHeredocWrite, heredocRefusalMessage } from "./heredoc-guard.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import { selfCommand } from "./self-command.ts";

export const GUARD_REFUSED_EVENT = "guard.refused";
/** Set in every Commander's environment: a Commander may not change the guard setting. */
export const COMMANDER_ENV = "FLEET_COMMANDER_TASK";
export const GUARD_USAGE =
  "Usage: fleetctl guard [on|off] [--json] | fleetctl guard check <command...> | fleetctl guard hook --repo <path> --task <id> [--harness claude-code|codex]";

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

type Json = Record<string, unknown>;

/** One word of a command line, quoted when it has a space; slashes forward so no shell eats them. */
function word(w: string): string {
  const s = w.replace(/\\/g, "/");
  return /[\s"'$`&|;()<>]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s;
}

/** The command a harness runs for the hook. */
export function hookCommandLine(
  repo: string,
  task: string,
  harness: "claude-code" | "codex",
  program: string[] = selfCommand(),
): string {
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
  ]
    .map(word)
    .join(" ");
}

/** What marks a hook entry as this guard's, so a second install replaces it and never doubles it. */
const OWNED = /\bguard hook\b/;

function readJson(file: string): Json {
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
function exclude(berth: string, patterns: string[]): void {
  try {
    const raw = execFileSync(
      "git",
      ["rev-parse", "--git-path", "info/exclude"],
      { cwd: berth, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const file = isAbsolute(raw) ? raw : resolve(berth, raw);
    const have = existsSync(file) ? readFileSync(file, "utf8") : "";
    const add = patterns.filter((p) => !have.split(/\r?\n/).includes(p));
    if (add.length === 0) return;
    mkdirSync(dirname(file), { recursive: true });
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

/**
 * Write the guard hook into a Berth for a harness: Claude Code's `.claude/settings.local.json`
 * (PreToolUse on Bash and PowerShell) or Codex's `.codex/hooks.json` (PreToolUse on Bash).
 * Other harnesses have no hook to write; null is returned. What was in the file stays.
 */
export function installGuard(o: {
  berth: string;
  repo: string;
  task: string;
  harness: string;
  program?: string[];
}): InstalledGuard | null {
  if (o.harness !== "claude-code" && o.harness !== "codex") return null;
  const file =
    o.harness === "claude-code"
      ? join(o.berth, ".claude", "settings.local.json")
      : join(o.berth, ".codex", "hooks.json");
  const command = hookCommandLine(o.repo, o.task, o.harness, o.program);
  const doc = withGuardHook(
    readJson(file),
    o.harness === "claude-code" ? "Bash|PowerShell" : "Bash",
    command,
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  exclude(o.berth, [
    o.harness === "claude-code"
      ? ".claude/settings.local.json"
      : ".codex/hooks.json",
  ]);
  return { file, command };
}

// ---- The hook --------------------------------------------------------------------------------

export interface HookInput {
  tool_name?: string;
  tool_input?: { command?: unknown };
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
  const c = input.tool_input?.command;
  return typeof c === "string" ? c : null;
}

const SHOWN = 300;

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
  const command = commandOf(input);
  if (command === null) return { code: 0 };
  if (readGuardSetting(deps) === "off") return { code: 0 };
  const wrecks = checkCommand(command);
  // The edit guard (task P10.SS1.SH1.T146): a file written through a heredoc or here-string is
  // refused with its own words, which send the agent to its edit tool instead of to "blocked".
  const heredoc = wrecks.blocked
    ? ({ blocked: false } as const)
    : checkHeredocWrite(command, {
        inside: [o.repo, ...(input.cwd === undefined ? [] : [input.cwd])],
      });
  const verdict: GuardRefusal | null = wrecks.blocked
    ? wrecks
    : heredoc.blocked
      ? heredoc
      : null;
  if (verdict === null) return { code: 0 };

  const tool = input.tool_name ?? "Bash";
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
    message: heredoc.blocked
      ? heredocRefusalMessage(heredoc, o.task)
      : refusalMessage(verdict, o.task),
    refusal: verdict,
  };
}
