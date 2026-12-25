// A message reaches a busy agent at its next step (task P30.SS1.SH1.T83). The watcher types only at an idle prompt, so
// an agent in a long turn used to finish and report before it saw its orders. `fleetctl inbox hook` is run by the
// agent's own program and hands over every unread message:
//   - Claude Code and Codex: after each tool call (`PostToolUse`), and when a turn is about to end (`Stop`);
//   - Antigravity: before each model call (`PreInvocation`), and `Stop`;
//   - OpenCode: a plugin that adds the messages to the tool's result (`tool.execute.after`).
// Other programs have no such hook: they get their messages at the next prompt, and `report done` is refused until
// they have them. The hook fails open: whatever goes wrong, the agent's work goes on and the message stays unread.
// Only the Task's own agent is given its messages: never a subagent, a Fighter in the same isolated copy, or another
// session started there, since the agent itself would then never see them. Standard library only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  COMMANDER_ENV,
  excludeFromCommits,
  type Json,
  OPENCODE_PLUGIN_DIRS,
  readJsonObject,
  shellWord,
} from "./command-guard-hook.ts";
import { giveUnread, hasUnclaimed, type InboxOptions } from "./inbox.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { SESSION_EVENT } from "./native-session.ts";
import { selfCommand } from "./self-command.ts";

export const INBOX_HOOK_USAGE =
  "fleetctl inbox hook --repo <path> --task <id> [--harness claude-code|codex|antigravity|opencode]";
/** The name Antigravity's hooks.json keeps this hook under. */
export const AGY_INBOX_NAME = "fleet-inbox";
export const OPENCODE_INBOX_FILE = "fleet-inbox.js";

/** Seconds a harness lets the hook run; the lock wait inside it is shorter. */
const TIMEOUT_S = 60;
const LOCK_WAIT_MS = 20_000;
const OWNED = /\binbox hook\b/;

interface HookInput {
  hook_event_name?: unknown;
  session_id?: unknown;
  /** Set when the call is a subagent's. */
  agent_id?: unknown;
  /** Antigravity's spelling. */
  hookEventName?: unknown;
  conversationId?: unknown;
  rootConversationId?: unknown;
}

/** Whether `session` is the one recorded for the Task's agent; yes when either is not known. */
function agentsSession(repo: string, task: string, session: unknown): boolean {
  if (typeof session !== "string" || session === "") return true;
  const file = ledgerPath(repo);
  if (!existsSync(file)) return true;
  const last = readLedger(file)
    .records.filter((r) => r.kind === SESSION_EVENT && r.data?.task === task)
    .at(-1)?.data?.session;
  return typeof last !== "string" || last === session;
}

/** Answer one hook call: what to print on standard output for the harness. */
export async function runInboxHook(
  stdin: string,
  a: { repo: string; task: string; harness: string },
  o: InboxOptions & { env?: Record<string, string | undefined> } = {},
): Promise<string> {
  const agy = a.harness === "antigravity";
  const nothing = agy ? "{}" : "";
  try {
    const input = JSON.parse(stdin) as HookInput;
    if ((o.env ?? process.env)[COMMANDER_ENV] !== a.task) return nothing;
    if (
      input.agent_id !== undefined ||
      (agy &&
        input.rootConversationId !== undefined &&
        input.rootConversationId !== input.conversationId)
    )
      return nothing;
    const event = String(input.hook_event_name ?? input.hookEventName ?? "");
    const ending = event === "Stop";
    // Most steps have nothing waiting: say so without reading the ledger.
    if (!ending && !hasUnclaimed(a.repo, a.task, o)) return nothing;
    if (!agentsSession(a.repo, a.task, input.session_id)) return nothing;
    const { text } = await giveUnread(a.repo, a.task, "hook", {
      lockTimeoutMs: LOCK_WAIT_MS,
      ...o,
      doubtful: ending,
    });
    if (text === "") return nothing;
    if (agy)
      return JSON.stringify(
        ending
          ? { decision: "continue", reason: text }
          : { injectSteps: [{ userMessage: text }] },
      );
    if (a.harness === "opencode") return text;
    return JSON.stringify(
      ending
        ? { decision: "block", reason: text }
        : {
            // Shown on the agent's screen too: a hook's context alone is seen only by the model.
            systemMessage: text,
            hookSpecificOutput: {
              hookEventName: event,
              additionalContext: text,
            },
          },
    );
  } catch {
    return nothing;
  }
}

/** `fleetctl inbox hook`; reads the harness's JSON from standard input. */
export async function runInboxHookCommand(
  args: string[],
  io: { out: (l: string) => void; err: (l: string) => void },
): Promise<number> {
  const flag = (n: string) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const repo = flag("repo");
  const task = flag("task");
  if (repo === undefined || task === undefined) {
    io.err(`Usage: ${INBOX_HOOK_USAGE}`);
    return 1;
  }
  const harness = flag("harness") ?? "claude-code";
  const text = await runInboxHook(await Bun.stdin.text(), {
    repo,
    task,
    harness,
  });
  if (text !== "") io.out(text);
  return 0;
}

// ---- Writing the hook into an isolated copy ---------------------------------------------------

/** `doc` with this hook as the one entry of ours under each of `events`; every other hook stays. */
function withHooks(doc: Json, events: string[], command: string): Json {
  const hooks = {
    ...(typeof doc.hooks === "object" && !Array.isArray(doc.hooks)
      ? doc.hooks
      : {}),
  } as Record<string, unknown>;
  for (const e of events) {
    const had = Array.isArray(hooks[e]) ? (hooks[e] as unknown[]) : [];
    hooks[e] = [
      ...had.filter((g) => !OWNED.test(JSON.stringify(g))),
      { hooks: [{ type: "command", command, timeout: TIMEOUT_S }] },
    ];
  }
  return { ...doc, hooks };
}

/**
 * The OpenCode plugin. The hook runs only when the result has a place for the text, since a message it hands over
 * counts as read.
 */
function pluginSource(argv: string[]): string {
  return [
    "// Written by `fleetctl dispatch` (the steering inbox). Do not edit; a dispatch replaces it.",
    'import { spawnSync } from "node:child_process";',
    `const HOOK = ${JSON.stringify(argv)};`,
    "export const FleetInbox = async () => ({",
    '  "tool.execute.after": async (input, output) => {',
    '    const text = typeof output?.output === "string";',
    "    if (!text && !Array.isArray(output?.content)) return;",
    "    let r;",
    "    try {",
    "      r = spawnSync(HOOK[0], HOOK.slice(1), {",
    '        input: JSON.stringify({ hook_event_name: "PostToolUse", session_id: input?.sessionID }),',
    '        encoding: "utf8",',
    `        timeout: ${TIMEOUT_S * 1000},`,
    "        windowsHide: true,",
    "      });",
    "    } catch {",
    "      return;",
    "    }",
    '    const got = (r?.stdout || "").trim();',
    '    if (got === "") return;',
    '    if (text) output.output += "\\n\\n" + got;',
    '    else output.content.push({ type: "text", text: got });',
    "  },",
    "});",
    "",
  ].join("\n");
}

const CLAUDE_FILE = join(".claude", "settings.local.json");
const CODEX_FILE = join(".codex", "hooks.json");
const AGY_FILE = join(".agents", "hooks.json");

/**
 * Write the hook into an isolated copy for its harness, keeping what is in the file; a second install replaces it.
 * Null for a harness with no hook that can hand the agent a message.
 */
export function installInboxHook(o: {
  berth: string;
  repo: string;
  task: string;
  harness: string;
  program?: string[];
}): { file: string; command: string } | null {
  const argv = [
    ...(o.program ?? selfCommand()),
    "inbox",
    "hook",
    "--repo",
    o.repo,
    "--task",
    o.task,
    "--harness",
    o.harness,
  ];
  const command = argv.map(shellWord).join(" ");
  const write = (rel: string, text: string): string => {
    const file = join(o.berth, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    excludeFromCommits(o.berth, [rel.replace(/\\/g, "/")]);
    return file;
  };
  const json = (rel: string, change: (doc: Json) => Json) => ({
    file: write(
      rel,
      `${JSON.stringify(change(readJsonObject(join(o.berth, rel))), null, 2)}\n`,
    ),
    command,
  });
  switch (o.harness) {
    case "claude-code":
      return json(CLAUDE_FILE, (d) =>
        withHooks(d, ["PostToolUse", "PostToolUseFailure", "Stop"], command),
      );
    case "codex":
      return json(CODEX_FILE, (d) =>
        withHooks(d, ["PostToolUse", "Stop"], command),
      );
    case "antigravity": {
      const handlers = [{ type: "command", command, timeout: TIMEOUT_S }];
      return json(AGY_FILE, (d) => ({
        ...d,
        [AGY_INBOX_NAME]: { PreInvocation: handlers, Stop: handlers },
      }));
    }
    case "opencode": {
      const [file] = OPENCODE_PLUGIN_DIRS.map((d) =>
        write(join(d, OPENCODE_INBOX_FILE), pluginSource(argv)),
      );
      return { file: file as string, command };
    }
    default:
      return null;
  }
}

/**
 * Whether the agent of this isolated copy is handed messages at its next step. Codex is left out: it runs a hook only
 * once somebody trusted it, which cannot be seen from here.
 */
export function inboxHookInstalled(berth: string): boolean {
  if (
    OPENCODE_PLUGIN_DIRS.some((d) =>
      existsSync(join(berth, d, OPENCODE_INBOX_FILE)),
    )
  )
    return true;
  return [CLAUDE_FILE, AGY_FILE].some((f) => {
    try {
      return OWNED.test(readFileSync(join(berth, f), "utf8"));
    } catch {
      return false;
    }
  });
}
