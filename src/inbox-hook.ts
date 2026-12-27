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
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { BERTH_PREFIX, berthRootOf } from "./berth.ts";
import { loadCharter } from "./charter.ts";
import {
  COMMANDER_ENV,
  excludeFromCommits,
  type Json,
  OPENCODE_PLUGIN_DIRS,
  readJsonObject,
  shellWord,
} from "./command-guard-hook.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { getFleetHome } from "./fleet-home.ts";
import {
  formatNumber,
  giveUnread,
  hasUnclaimed,
  type InboxMessage,
  type InboxOptions,
  tellDoubtOnce,
} from "./inbox.ts";
import { UNREAD_REASON } from "./inbox-unread.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { SESSION_EVENT } from "./native-session.ts";
import type { Platform } from "./paths.ts";
import { selfCommand } from "./self-command.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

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
  /** The session's own file, named after its id. */
  transcript_path?: unknown;
  cwd?: unknown;
  /** Set when the call is a subagent's. */
  agent_id?: unknown;
  /** Antigravity's spelling. */
  hookEventName?: unknown;
  conversationId?: unknown;
  rootConversationId?: unknown;
}

/** Whether `folder` is the Task's isolated copy or lies in it. */
function inTasksCopy(repo: string, task: string, folder: unknown): boolean {
  if (typeof folder !== "string" || folder === "") return false;
  try {
    const root = berthRootOf(repo, process.platform as Platform);
    const copy = realpathSync(join(root, `${BERTH_PREFIX}${task}`));
    const way = relative(copy, realpathSync(folder));
    // Another drive on Windows gives a whole path back.
    return !/^\.\.(?:[\\/]|$)|^[A-Za-z]:/.test(way);
  } catch {
    return false;
  }
}

/** The end of a transcript that is read: far more than one step. */
const TAIL_BYTES = 1024 * 1024;
/** Claude Code may still finish the old session's file as the new one begins. */
const HANDOVER_MS = 5_000;

/**
 * Whether the recorded session still works beside the one that calls: it waits for a tool, or its file was written
 * after the caller's began. Then the caller is a program the agent started, not the agent under a new id.
 */
function recordedWorks(transcript: unknown, recorded: string): boolean {
  if (typeof transcript !== "string" || transcript === "") return false;
  let fd: number;
  try {
    fd = openSync(join(dirname(transcript), `${recorded}.jsonl`), "r");
  } catch {
    return false; // no such session here
  }
  try {
    const { size, mtimeMs } = fstatSync(fd);
    const began = statSync(transcript, { throwIfNoEntry: false })?.birthtimeMs;
    if (began && mtimeMs > began + HANDOVER_MS) return true;
    const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const got = readSync(fd, buf, 0, buf.length, size - buf.length);
    const open = new Set<unknown>();
    for (const l of buf.toString("utf8", 0, got).split("\n")) {
      let said: { type?: string; message?: { content?: unknown } };
      try {
        said = JSON.parse(l);
      } catch {
        continue; // cut at the start, or empty
      }
      const content = said?.message?.content;
      const parts = (Array.isArray(content) ? content : []) as {
        type?: string;
        id?: unknown;
        tool_use_id?: unknown;
      }[];
      if (said?.type === "assistant") {
        for (const p of parts) if (p.type === "tool_use") open.add(p.id);
      } else if (said?.type === "user") {
        const results = parts.filter((p) => p.type === "tool_result");
        // Words of the owner's: whatever was left open before them was stopped.
        if (results.length === 0) open.clear();
        for (const p of results) open.delete(p.tool_use_id);
      }
    }
    return open.size > 0;
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether the call comes from the Task's own agent: its session is the recorded one, or either is not known. After a
 * `/clear` the id is a new one (task P30.SS1.SH1.T84); the agent is then the session in the Task's isolated copy, unless
 * the recorded one still works.
 */
function agentsSession(
  repo: string,
  task: string,
  input: HookInput,
  env: Record<string, string | undefined>,
): boolean {
  const session = input.session_id;
  if (typeof session !== "string" || session === "") return true;
  const file = ledgerPath(repo);
  if (!existsSync(file)) return true;
  const last = readLedger(file)
    .records.filter((r) => r.kind === SESSION_EVENT && r.data?.task === task)
    .at(-1)?.data?.session;
  if (typeof last !== "string" || last === session) return true;
  // The folder the program was started in, where it says so: its shell may have gone elsewhere since.
  return (
    inTasksCopy(repo, task, env.CLAUDE_PROJECT_DIR ?? input.cwd) &&
    !recordedWorks(input.transcript_path, last)
  );
}

/** Wake the First Mate, once per message, for those the agent was shown with no record that it read them. */
function tellStuck(
  repo: string,
  task: string,
  stuck: InboxMessage[],
  fleetHome: string,
  o: InboxOptions,
): void {
  let spacedock = basename(repo);
  try {
    const platform = process.platform as Platform;
    spacedock = spacedockNameOf(loadCharter(repo).charter, repo, platform);
  } catch {
    // the folder's name stands
  }
  for (const m of stuck)
    tellDoubtOnce(
      repo,
      task,
      m.num,
      () =>
        enqueueWake(wakeQueuePaths(fleetHome), {
          id: `doubt-${m.request}`,
          ts: new Date().toISOString(),
          spacedock,
          actor: task,
          state: "unread",
          line: `its turn ended and there is no record that it read message ${formatNumber(m.num)}, which it was shown; the ledger may not be writable (fleetctl inbox list ${task})`,
          reason: UNREAD_REASON,
        }),
      o,
    );
}

/**
 * Answer one hook call: what to print on standard output for the harness. With `print` the messages are put out through
 * it before they are recorded as read; the same answer is returned.
 */
export async function runInboxHook(
  stdin: string,
  a: { repo: string; task: string; harness: string },
  o: InboxOptions & {
    env?: Record<string, string | undefined>;
    print?: (answer: string) => void;
  } = {},
): Promise<string> {
  const env = o.env ?? process.env;
  const agy = a.harness === "antigravity";
  const nothing = agy ? "{}" : "";
  try {
    const input = JSON.parse(stdin) as HookInput;
    if (env[COMMANDER_ENV] !== a.task) return nothing;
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
    if (!agentsSession(a.repo, a.task, input, env)) return nothing;
    let answer = nothing;
    const { stuck } = await giveUnread(a.repo, a.task, "hook", {
      lockTimeoutMs: LOCK_WAIT_MS,
      ...o,
      doubtful: ending,
      once: ending,
      print: (text) => {
        answer = answerOf(text, event, a.harness);
        o.print?.(answer);
      },
    });
    if (stuck.length > 0)
      try {
        tellStuck(a.repo, a.task, stuck, getFleetHome({ env }), o);
      } catch {
        // tried again at the end of the next turn
      }
    return answer;
  } catch {
    return nothing;
  }
}

/** The messages in the shape the harness reads. */
function answerOf(text: string, event: string, harness: string): string {
  const ending = event === "Stop";
  if (harness === "antigravity")
    return JSON.stringify(
      ending
        ? { decision: "continue", reason: text }
        : { injectSteps: [{ userMessage: text }] },
    );
  if (harness === "opencode") return text;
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
}

/** Write one line to standard output, all of it before this returns; throws when nobody can read it. */
function printNow(line: string): void {
  const bytes = Buffer.from(`${line}\n`);
  for (let at = 0; at < bytes.length; )
    try {
      at += writeSync(1, bytes, at);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e;
      Bun.sleepSync(5); // the pipe is full; the harness ends a hook that takes too long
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
  let tried = false;
  const answer = await runInboxHook(
    await Bun.stdin.text(),
    { repo, task, harness },
    {
      print: (l) => {
        tried = true;
        printNow(l);
      },
    },
  );
  if (!tried && answer !== "") io.out(answer);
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
