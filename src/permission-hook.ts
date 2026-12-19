// Claude Code's permission hook (task P21.SS1.SH1.T2). Claude Code runs a `PermissionRequest` hook when it is about
// to show a permission dialog (checked against its hooks reference, https://code.claude.com/docs/en/hooks: the event,
// its stdin with `tool_name`, `tool_input`, `session_id`, and the `hookSpecificOutput.decision` it reads back with
// `behavior` allow or deny, `message`, and `updatedPermissions` whose destination `session` lasts until the session
// ends). `fleetctl permission hook --repo <path> --task <id>` is that hook: it holds the prompt as a permission hold
// on the Task (the Decisions page's Prompts tab), waits for the answer or the expiry, and prints the decision. A hook
// that cannot hold the prompt prints nothing and exits 0, so Claude Code shows its own dialog as it would without it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  expiryMinutes,
  holdPermission,
  waitForPermission,
} from "./permission.ts";
import { selfCommand } from "./self-command.ts";

const OWNED = /\bpermission hook\b/;
const SHOWN = 200;

export interface PermissionHookInput {
  tool_name?: unknown;
  tool_input?: Record<string, unknown>;
  session_id?: unknown;
}

function word(w: string): string {
  return /^[A-Za-z0-9_./:\\=@+,-]+$/.test(w)
    ? w
    : `"${w.replace(/"/g, '\\"')}"`;
}

/** One line saying what the tool asks to do. */
export function summaryOf(i: PermissionHookInput): string {
  const tool = typeof i.tool_name === "string" ? i.tool_name : "a tool";
  const t = i.tool_input ?? {};
  const main =
    [t.command, t.file_path, t.path, t.url, t.pattern].find(
      (v) => typeof v === "string" && v !== "",
    ) ?? JSON.stringify(t);
  const one = String(main).replace(/\s+/g, " ").trim();
  return `${tool}: ${one.length > SHOWN ? `${one.slice(0, SHOWN - 3)}...` : one}`;
}

export interface PermissionHookDeps {
  /** Tests stand in for the wait. */
  pollMs?: number;
  home?: string;
  platform?: import("./paths.ts").Platform;
}

let seq = 0;

/** Judge one hook call; returns what to print on standard output (empty: let Claude Code ask as usual). */
export async function runPermissionHook(
  stdin: string,
  o: { repo: string; task: string },
  deps: PermissionHookDeps = {},
): Promise<string> {
  let input: PermissionHookInput;
  try {
    input = JSON.parse(stdin) as PermissionHookInput;
  } catch {
    return "";
  }
  const po = { home: deps.home, platform: deps.platform };
  const summary = summaryOf(input);
  let id: string;
  try {
    const held = await holdPermission(
      o.repo,
      {
        origin: o.task,
        prompt: `Claude Code asks permission: ${summary}`,
        reasons: `Requested by Claude Code on ${o.task}.`,
        source: `claude-hook:${o.task}#${String(input.session_id ?? "")}#${Date.now().toString(36)}-${++seq}`,
      },
      po,
    );
    id = held.id;
  } catch {
    return "";
  }
  const a = await waitForPermission(o.repo, id, po, { pollMs: deps.pollMs });
  const out = (decision: Record<string, unknown>) =>
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision },
    });
  if (a === undefined || a.verdict === "deny")
    return out({
      behavior: "deny",
      message:
        a?.expired === true
          ? `The owner did not answer in time (${a.words}); go on without it.`
          : `The owner denied this${a !== undefined && a.words !== "" ? `: ${a.words}` : ""}.`,
    });
  if (a.verdict === "session") {
    const cmd = input.tool_input?.command;
    return out({
      behavior: "allow",
      updatedPermissions: [
        {
          type: "addRules",
          rules: [
            {
              toolName: String(input.tool_name ?? ""),
              ...(typeof cmd === "string" ? { ruleContent: cmd } : {}),
            },
          ],
          behavior: "allow",
          destination: "session",
        },
      ],
    });
  }
  return out({ behavior: "allow" });
}

/** The command line a harness runs. */
export function permissionHookCommand(
  repo: string,
  task: string,
  program: string[] = selfCommand(),
): string {
  return [...program, "permission", "hook", "--repo", repo, "--task", task]
    .map(word)
    .join(" ");
}

/**
 * Write the hook into a Berth's `.claude/settings.local.json` (Claude Code only); what was in the file stays, and a
 * second install replaces this hook's entry. Its timeout outlasts the expiry, so the hook ends by the answer.
 */
export function installPermissionHook(o: {
  berth: string;
  repo: string;
  task: string;
  harness: string;
  program?: string[];
  home?: string;
}): { file: string; command: string } | null {
  if (o.harness !== "claude-code") return null;
  const file = join(o.berth, ".claude", "settings.local.json");
  let doc: Record<string, unknown> = {};
  if (existsSync(file)) {
    const v = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
    if (v === null || typeof v !== "object" || Array.isArray(v))
      throw new Error(`${file} does not hold a JSON object`);
    doc = v as Record<string, unknown>;
  }
  const hooks = (
    typeof doc.hooks === "object" &&
    doc.hooks !== null &&
    !Array.isArray(doc.hooks)
      ? doc.hooks
      : {}
  ) as Record<string, unknown[]>;
  const command = permissionHookCommand(o.repo, o.task, o.program);
  const kept = (
    Array.isArray(hooks.PermissionRequest) ? hooks.PermissionRequest : []
  ).filter((g) => {
    const inner = (g as { hooks?: { command?: unknown }[] })?.hooks;
    return !(
      Array.isArray(inner) &&
      inner.some((h) => typeof h?.command === "string" && OWNED.test(h.command))
    );
  });
  kept.push({
    matcher: "",
    hooks: [
      {
        type: "command",
        command,
        timeout: Math.ceil((expiryMinutes({ home: o.home }) + 1) * 60),
      },
    ],
  });
  hooks.PermissionRequest = kept;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...doc, hooks }, null, 2)}\n`);
  return { file, command };
}

export const PERMISSION_USAGE =
  "Usage: fleetctl permission hook --repo <path> --task <id>   (Claude Code's PermissionRequest hook: holds the prompt on the Decisions page's Prompts tab and prints the owner's answer)";

/** `fleetctl permission hook`; reads the hook's JSON from standard input. */
export async function runPermissionCommand(
  args: string[],
  o: { out: (l: string) => void; err: (l: string) => void; stdin?: string },
): Promise<number> {
  if (args[0] !== "hook") {
    o.err(PERMISSION_USAGE);
    return 2;
  }
  const flag = (n: string) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const repo = flag("repo");
  const task = flag("task");
  if (repo === undefined || task === undefined) {
    o.err(PERMISSION_USAGE);
    return 2;
  }
  const stdin = o.stdin ?? (await Bun.stdin.text());
  const text = await runPermissionHook(stdin, { repo, task });
  if (text !== "") o.out(text);
  return 0;
}
