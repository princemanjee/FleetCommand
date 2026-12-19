// The report-time edit check (task P10.SS1.SH1.T148). The edit guard (src/heredoc-guard.ts)
// refuses a heredoc-written file before it happens, but only in a harness that has a hook the
// guard can use: Claude Code, OpenCode (a plugin) and Antigravity (hooks.json). Codex has a hook
// file it does not trust yet, and Gemini CLI, Pi and Perplexity have none. For a berth with no
// enforced hook, a `done` report reads the agent's own chat transcript, runs every shell command
// in it through the same `checkHeredocWrite`, and flags the ones that wrote a file through a
// heredoc. It flags; it never stops the report. A harness with no hook and no transcript this
// program can read (Gemini CLI, Pi, Perplexity) cannot be checked, and the docs say so.
// Standard library only.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AGY_HOOK_NAME,
  OPENCODE_PLUGIN_DIRS,
  OPENCODE_PLUGIN_FILE,
} from "./command-guard-hook.ts";
import { checkHeredocWrite } from "./heredoc-guard.ts";
import { findTranscriptDir, transcriptFiles } from "./item-detail.ts";

export const HEREDOC_FLAGGED_EVENT = "guard.heredoc-flagged";

export interface HeredocFlag {
  /** The transcript file and line the command is on. */
  source: string;
  reason: string;
  /** The command, cut to a readable length. */
  command: string;
}

const SHOWN = 200;

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** The shell commands one parsed transcript line carries, in Claude Code's, Codex's or Antigravity's shape. */
export function commandsOfLine(o: Record<string, unknown>): string[] {
  const out: string[] = [];
  // Claude Code: an assistant message with tool_use blocks (Bash, PowerShell).
  const m = o.message as Record<string, unknown> | undefined;
  if (m && Array.isArray(m.content))
    for (const c of m.content as Record<string, unknown>[]) {
      if (c?.type !== "tool_use") continue;
      const name = str(c.name);
      if (name !== "Bash" && name !== "PowerShell") continue;
      const cmd = str(
        (c.input as Record<string, unknown> | undefined)?.command,
      );
      if (cmd !== undefined) out.push(cmd);
    }
  // Antigravity: a step with tool_calls whose args name a CommandLine.
  if (Array.isArray(o.tool_calls))
    for (const c of o.tool_calls as Record<string, unknown>[]) {
      const args = (c?.args ?? {}) as Record<string, unknown>;
      const cmd = str(args.CommandLine) ?? str(args.command);
      if (cmd !== undefined) out.push(cmd);
    }
  // Codex: a response_item function_call whose arguments are a JSON string with `command`.
  const p = o.payload as Record<string, unknown> | undefined;
  if (p && p.type === "function_call" && typeof p.arguments === "string") {
    try {
      const a = JSON.parse(p.arguments) as Record<string, unknown>;
      const c = a.command ?? a.cmd;
      if (typeof c === "string") out.push(c);
      else if (Array.isArray(c) && c.length > 0)
        out.push(String(c[c.length - 1]));
    } catch {
      // not JSON: no command to read
    }
  }
  return out;
}

/** Every heredoc file write in these transcripts (each `{ path, text }` is one `.jsonl` file). */
export function heredocWritesIn(
  files: { path: string; text: string }[],
): HeredocFlag[] {
  const flags: HeredocFlag[] = [];
  for (const { path, text } of files) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] as string;
      if (l === "" || l[0] !== "{" || !/<<|@['"]/.test(l)) continue;
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(l);
      } catch {
        continue;
      }
      for (const command of commandsOfLine(o)) {
        const v = checkHeredocWrite(command);
        if (!v.blocked) continue;
        flags.push({
          source: `${path}#${i + 1}`,
          reason: v.reason,
          command:
            command.length > SHOWN ? `${command.slice(0, SHOWN)}...` : command,
        });
      }
    }
  }
  return flags;
}

/**
 * Whether the berth has a guard hook its harness enforces: Claude Code's settings, Antigravity's
 * hooks.json or OpenCode's plugin. Codex's file is not counted: Codex asks to trust a hook file
 * it has not seen and the adapter declines, so its guard does not run.
 */
export function berthHasEnforcedGuard(berth: string): boolean {
  const has = (file: string, needle: RegExp): boolean => {
    try {
      return needle.test(readFileSync(file, "utf8"));
    } catch {
      return false;
    }
  };
  if (has(join(berth, ".claude", "settings.local.json"), /\bguard hook\b/))
    return true;
  if (has(join(berth, ".agents", "hooks.json"), new RegExp(AGY_HOOK_NAME)))
    return true;
  return OPENCODE_PLUGIN_DIRS.some((d) =>
    existsSync(join(berth, d, OPENCODE_PLUGIN_FILE)),
  );
}

function readFiles(paths: string[]): { path: string; text: string }[] {
  return paths.map((path) => {
    try {
      return { path, text: readFileSync(path, "utf8") };
    } catch {
      return { path, text: "" };
    }
  });
}

/** Codex rollouts under `<home>/.codex/sessions` that name this folder as their working folder. */
function codexFilesFor(sessionsDir: string, folder: string): string[] {
  const want = folder.replace(/\\/g, "/").toLowerCase();
  const found: string[] = [];
  const walk = (d: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = `${d}/${n}`;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (st.isFile() && n.endsWith(".jsonl")) {
        try {
          const head = readFileSync(p, "utf8")
            .slice(0, 4000)
            .replace(/\\\\/g, "/")
            .replace(/\\/g, "/")
            .toLowerCase();
          if (head.includes(want)) found.push(p);
        } catch {
          // unreadable: skip
        }
      }
    }
  };
  walk(sessionsDir, 0);
  return found;
}

export interface HeredocScanDirs {
  /** Claude Code's `projects` folder. */
  claudeProjects?: string;
  /** Codex's `sessions` folder. */
  codexSessions?: string;
}

/**
 * The heredoc file writes in the agent's transcripts for a berth, when the berth has no enforced
 * hook; an empty list when it has one (the guard refused them as they came) or no transcript is found.
 */
export function scanBerthForHeredocWrites(
  berth: string,
  dirs: HeredocScanDirs,
): HeredocFlag[] {
  if (berthHasEnforcedGuard(berth)) return [];
  const files: { path: string; text: string }[] = [];
  if (dirs.claudeProjects !== undefined) {
    const d = findTranscriptDir(dirs.claudeProjects, berth);
    if (d !== undefined) files.push(...readFiles(transcriptFiles(d)));
  }
  if (dirs.codexSessions !== undefined)
    files.push(...readFiles(codexFilesFor(dirs.codexSessions, berth)));
  return heredocWritesIn(files);
}
