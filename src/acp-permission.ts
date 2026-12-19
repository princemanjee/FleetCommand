// A permission request from an ACP program (`session/request_permission`) becomes a hold of kind permission on the
// Task the program works on, shown on the Decisions page's Prompts tab (task P21.SS1.SH1.T2). The answer (Allow
// once, Allow for the session, Deny) picks the program's option that means it; an unanswered prompt is denied after
// the expiry. "Allow for the session" is also remembered here, so the same tool is not asked again in this session
// when the program offers no "always" option of its own.
import type { DecisionFileOptions } from "./decision-files.ts";
import { holdPermission, waitForPermission } from "./permission.ts";
import { resolveSpacedock } from "./report.ts";
import { taskOfBerth } from "./reported-decisions.ts";

export interface PermissionRequest {
  sessionId: string;
  title: string;
  options: { optionId: string; name?: string; kind?: string }[];
}

export interface PermissionOutcome {
  /** The program's option to pick, or null to answer `cancelled`. */
  optionId: string | null;
  /** One line for the terminal. */
  note: string;
}

export type PermissionHandler = (
  req: PermissionRequest,
  signal?: AbortSignal,
) => Promise<PermissionOutcome>;

export interface HandlerInput {
  root: string;
  /** The Task the program works on. */
  task: string;
  /** The program's name, for the prompt's words. */
  program: string;
  /** The berth, for the prompt's source. */
  berth?: string;
  /** Minutes before an unanswered prompt is denied; the setting by default. */
  expiryMin?: number;
  options?: DecisionFileOptions;
  pollMs?: number;
}

/** The option of the program that means `kinds`, first match in order. */
function pick(req: PermissionRequest, kinds: string[]): string | null {
  for (const k of kinds) {
    const o = req.options.find((x) => x.kind === k && x.optionId !== "");
    if (o !== undefined) return o.optionId;
  }
  return null;
}

let seq = 0;

/** The handler for one ACP program on one Task. */
export function permissionHandler(i: HandlerInput): PermissionHandler {
  const stamp = Date.now().toString(36);
  const allowed = new Set<string>();
  return async (req, signal) => {
    const once = pick(req, ["allow_once", "allow_always"]);
    if (allowed.has(req.title) && once !== null)
      return {
        optionId: once,
        note: `allowed (earlier "allow for the session")`,
      };
    let id: string;
    try {
      const held = await holdPermission(
        i.root,
        {
          origin: i.task,
          prompt: `${i.program} asks permission: ${req.title}`,
          reasons: `Requested by ${i.program} on ${i.task}; it offers ${req.options.map((o) => o.name ?? o.optionId).join(", ")}.`,
          source: `acp:${i.berth ?? i.task}#${req.sessionId}#${stamp}-${++seq}`,
          expiryMin: i.expiryMin,
        },
        i.options,
      );
      id = held.id;
    } catch (e) {
      return {
        optionId: null,
        note: `refused: the prompt could not be held (${(e as Error).message})`,
      };
    }
    const a = await waitForPermission(i.root, id, i.options, {
      signal,
      pollMs: i.pollMs,
    });
    if (a === undefined) return { optionId: null, note: "cancelled" };
    if (a.verdict === "deny")
      return {
        optionId: pick(req, ["reject_once", "reject_always"]),
        note: a.expired ? `denied: ${a.words}` : "denied",
      };
    if (a.verdict === "session") {
      const always = pick(req, ["allow_always"]);
      if (always === null) allowed.add(req.title);
      return {
        optionId: always ?? once,
        note: "allowed for the session",
      };
    }
    return { optionId: once, note: "allowed once" };
  };
}

/** The handler for a program started in a berth (`cmd-<task>`), or undefined outside one or without a plan task. */
export function berthHandler(
  cwd: string,
  program: string,
): PermissionHandler | undefined {
  try {
    const { root, berth } = resolveSpacedock(cwd);
    const task = taskOfBerth(berth);
    if (task === undefined) return undefined;
    return permissionHandler({ root, task, program, berth });
  } catch {
    return undefined;
  }
}
