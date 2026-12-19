// Permission prompts as held items (task P21.SS1.SH1.T2). A hold has a kind: `decision` (the default; absent reads
// as one) or `permission`. A permission prompt is an agent program asking to run a tool (ACP's
// `session/request_permission`, Claude Code's permission hook) or a `fleetctl ask` approval. It is a hold of kind
// permission on the Decisions page's Prompts tab, answered Allow once, Allow for the session or Deny, and the answer
// is sent back to the program. A prompt nobody answers is denied once its expiry passes (setting
// `permission_expiry_minutes` in the fleet home's settings.json, default 30), and the one waiting is told.
import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import {
  answerHold,
  type BearingHold,
  holdTask,
  openHolds,
} from "./hold.ts";
import type { DecisionFileOptions } from "./decision-files.ts";
import type { DecisionOption } from "./decision-options.ts";
import { type Hold, type PlanItem, readPlan } from "./plan-store.ts";

export const ALLOW_ONCE = "Allow once";
export const ALLOW_SESSION = "Allow for the session";
export const DENY = "Deny";
export const DEFAULT_EXPIRY_MINUTES = 30;

/** What an answer means to the program that asked. */
export type Verdict = "once" | "session" | "deny";

/** The three answers of every permission prompt; Deny is the one recommended, since nothing asked for more. */
export function permissionOptions(): DecisionOption[] {
  return [
    {
      text: ALLOW_ONCE,
      recommended: false,
      reason: "Let this one request through; the next asks again.",
    },
    {
      text: ALLOW_SESSION,
      recommended: false,
      reason: "Let this and the same kind of request through until the session ends.",
    },
    {
      text: DENY,
      recommended: true,
      reason: "Refuse it; the agent is told and goes on without it.",
    },
  ];
}

/**
 * The verdict an answer's option stands for. An approval held before kinds existed has `approve` and `reject`; any
 * other text that is not an allow reads as a deny, because a prompt is never allowed by accident.
 */
export function verdictOf(option: string): Verdict {
  if (option === ALLOW_SESSION) return "session";
  if (option === ALLOW_ONCE || option === "approve") return "once";
  return "deny";
}

/** The minutes a prompt waits: the setting when it is a positive number, else 30. */
export function expiryMinutes(o: FleetHomeOptions = {}): number {
  try {
    const v = readFleetSettings(getFleetHome(o))?.permission_expiry_minutes;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  } catch {
    // no readable settings: the default stands
  }
  return DEFAULT_EXPIRY_MINUTES;
}

export interface PermissionInput {
  /** The Task the program works on; its completion is gated until the prompt is answered. */
  origin: string;
  /** What the program asked to do, one line. */
  prompt: string;
  /** Who asked and what, kept as the hold's reasons. */
  reasons: string;
  /** Where the prompt came from (`acp:...`, `claude-hook:...`, `approval:<id>`); a prompt is held once per source. */
  source: string;
  now?: Date;
  /** Minutes to wait; the setting by default. */
  expiryMin?: number;
}

/** A hold of kind permission with its expiry; the one already held for the same source stands in for a new one. */
export async function holdPermission(
  root: string,
  input: PermissionInput,
  o: DecisionFileOptions & FleetHomeOptions = {},
): Promise<PlanItem> {
  const now = input.now ?? new Date();
  const minutes = input.expiryMin ?? expiryMinutes(o);
  return holdTask(
    root,
    {
      origin: input.origin,
      prompt: input.prompt,
      options: permissionOptions(),
      kind: "permission",
      expires: new Date(now.getTime() + minutes * 60_000).toISOString(),
      reasons: input.reasons,
      source: input.source,
      noAuto: true,
      reuse: (plan) =>
        plan.items.find((i) => i.hold?.source === input.source),
    },
    o,
  );
}

/** The words an expired prompt is answered with. */
export function expiredWords(minutes: number): string {
  return `Denied: no answer within ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * Deny every open permission hold whose expiry has passed; returns their ids. The answer is the First Mate's (nobody
 * answered), so the program waiting reads a deny with the words saying why.
 */
export async function expirePermissions(
  root: string,
  o: DecisionFileOptions & FleetHomeOptions = {},
  now: Date = new Date(),
): Promise<string[]> {
  const plan = readPlan(root, o);
  const out: string[] = [];
  for (const i of plan?.items ?? []) {
    const h = i.hold;
    if (h === undefined || h.kind !== "permission" || h.state === "answered")
      continue;
    if (h.expires === undefined || Date.parse(h.expires) > now.getTime())
      continue;
    const minutes = expiryMinutes(o);
    try {
      await answerHold(
        root,
        {
          id: i.id,
          option: DENY,
          words: expiredWords(minutes),
          by: "first-mate",
          now,
        },
        o,
      );
      out.push(i.id);
    } catch {
      // answered a moment ago by someone else: it stands
    }
  }
  return out;
}

export interface PermissionAnswer {
  verdict: Verdict;
  words: string;
  /** True when the prompt was denied for want of an answer. */
  expired: boolean;
}

/** The answer of a permission hold, or undefined while it is open. */
export function answerOfPermission(
  root: string,
  id: string,
  o: DecisionFileOptions = {},
): PermissionAnswer | undefined {
  const item = readPlan(root, o)?.items.find((i) => i.id === id);
  const h: Hold | undefined = item?.hold;
  if (h === undefined || h.state !== "answered" || h.answer === undefined)
    return undefined;
  return {
    verdict: verdictOf(h.answer.option),
    words: h.answer.words,
    expired: h.answer.words.startsWith("Denied: no answer within"),
  };
}

export interface WaitDeps {
  pollMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Stop waiting (the program ended). */
  signal?: AbortSignal;
}

/**
 * Wait for a permission hold to be answered, denying it once its expiry passes. Returns undefined when `signal`
 * aborts first.
 */
export async function waitForPermission(
  root: string,
  id: string,
  o: DecisionFileOptions & FleetHomeOptions = {},
  d: WaitDeps = {},
): Promise<PermissionAnswer | undefined> {
  const sleep =
    d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (;;) {
    const a = answerOfPermission(root, id, o);
    if (a !== undefined) return a;
    if (d.signal?.aborted) return undefined;
    await expirePermissions(root, o, d.now?.() ?? new Date());
    const b = answerOfPermission(root, id, o);
    if (b !== undefined) return b;
    await sleep(d.pollMs ?? 1000);
  }
}

/** The open permission holds of a repository: the Prompts tab's rows. */
export function openPrompts(
  root: string,
  o: DecisionFileOptions = {},
): BearingHold[] {
  return openHolds(root, o).filter((h) => h.kind === "permission");
}
