// Supervisor log notes (`fleetctl supervisor note <kind> <task> --why <text> [--sent <text>] [--rule <id>]`):
// append-only ledger records written by the First Mate for every check, nudge, retry, hand-off
// (`left_for_owner`) and skip, read back in the Ship's Log alongside the plain-code supervisor's
// records and the agents' conversation (ADR 0004, decision D3). Standard library only.
import { checkTaskName } from "./berth.ts";
import {
  type AppendResult,
  appendEvent,
  LedgerError,
  type LedgerOptions,
} from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { findSpacedockRoot, PlanError } from "./plan-store.ts";
import { MAX_LINE } from "./report.ts";

export const SUPERVISOR_CHECKED_KIND = "supervisor.checked";
export const SUPERVISOR_NUDGED_KIND = "supervisor.nudged";
export const SUPERVISOR_RETRIED_KIND = "supervisor.retried";
export const SUPERVISOR_LEFT_FOR_OWNER_KIND = "supervisor.left_for_owner";
export const SUPERVISOR_SKIPPED_KIND = "supervisor.skipped";
/** The Director started a ready Task (task P10.SS1.SH1.T165): the machine, the class and why. */
export const SUPERVISOR_STARTED_KIND = "supervisor.started";
/** The Director set a blocked Task back to todo because what it waited on is gone (task P10.SS1.SH1.T172). */
export const SUPERVISOR_UNBLOCKED_KIND = "supervisor.unblocked";
/** The Director raised a Task blocked with no recorded reason to the First Mate, once (task P10.SS1.SH1.T172). */
export const SUPERVISOR_RAISED_KIND = "supervisor.raised";
/** A timed override of a cap or machine limit ended and was removed from the charter (task P27.SS2.SH1.T2). */
export const SUPERVISOR_OVERRIDE_ENDED_KIND = "supervisor.override_ended";

/** The supervision verbs the First Mate (and the Director) can note with `fleetctl supervisor note`. */
export const SUPERVISOR_NOTE_VERBS = [
  "checked",
  "nudged",
  "retried",
  "left_for_owner",
  "skipped",
  "started",
  "unblocked",
  "raised",
  "override_ended",
] as const;
export type SupervisorNoteVerb = (typeof SUPERVISOR_NOTE_VERBS)[number];

export const SUPERVISOR_NOTE_KIND_MAP: Readonly<
  Record<SupervisorNoteVerb, string>
> = {
  checked: SUPERVISOR_CHECKED_KIND,
  nudged: SUPERVISOR_NUDGED_KIND,
  retried: SUPERVISOR_RETRIED_KIND,
  left_for_owner: SUPERVISOR_LEFT_FOR_OWNER_KIND,
  skipped: SUPERVISOR_SKIPPED_KIND,
  started: SUPERVISOR_STARTED_KIND,
  unblocked: SUPERVISOR_UNBLOCKED_KIND,
  raised: SUPERVISOR_RAISED_KIND,
  override_ended: SUPERVISOR_OVERRIDE_ENDED_KIND,
};

export const SUPERVISOR_NOTE_KINDS: ReadonlySet<string> = new Set(
  Object.values(SUPERVISOR_NOTE_KIND_MAP),
);

const MAX_RULE = 128;

export class SupervisorLogError extends Error {}

export interface SupervisorNoteInput {
  verb: string;
  task: string;
  why: string;
  sent?: string;
  rule?: string;
  /** Who wrote the note. Defaults to `first-mate`. */
  actor?: string;
}

export interface SupervisorNoteOptions extends LedgerOptions {
  platform?: Platform;
  home?: string;
}

export interface SupervisorCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  platform?: Platform;
  mirrorDir?: string | null;
}

export const SUPERVISOR_USAGE = [
  "Usage: fleetctl supervisor note <checked|nudged|retried|left_for_owner|skipped|started|unblocked|raised> <task> --why <text> [--sent <text>] [--rule <id>] [--root <path>] [--json]",
];

/** Normalize and validate the verb (accepts `left-for-owner` as a convenience for `left_for_owner`). */
export function normalizeNoteVerb(raw: string): SupervisorNoteVerb {
  const norm = raw === "left-for-owner" ? "left_for_owner" : raw;
  if (!(SUPERVISOR_NOTE_VERBS as readonly string[]).includes(norm)) {
    throw new SupervisorLogError(
      `unknown supervisor note kind "${raw}"; use one of: ${SUPERVISOR_NOTE_VERBS.join(", ")}`,
    );
  }
  return norm as SupervisorNoteVerb;
}

function checkSingleLine(value: string, what: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new SupervisorLogError(`${what} must not be empty`);
  if (/[\r\n]/.test(value))
    throw new SupervisorLogError(`${what} must be a single line`);
  if (trimmed.length > max)
    throw new SupervisorLogError(`${what} is longer than ${max} characters`);
  return trimmed;
}

/** Append one First Mate supervisor note record to the spacedock's ledger. */
export async function appendSupervisorNote(
  root: string,
  input: SupervisorNoteInput,
  o: SupervisorNoteOptions = {},
): Promise<AppendResult> {
  const verb = normalizeNoteVerb(input.verb);
  const platform = o.platform ?? (process.platform as Platform);
  try {
    checkTaskName(input.task, platform);
  } catch (e) {
    throw new SupervisorLogError(e instanceof Error ? e.message : String(e));
  }
  const why = checkSingleLine(input.why, "--why", MAX_LINE);
  const data: Record<string, unknown> = {
    task: input.task,
    why,
  };
  if (input.sent !== undefined) {
    data.sent = checkSingleLine(input.sent, "--sent", MAX_LINE);
  }
  if (input.rule !== undefined) {
    data.rule = checkSingleLine(input.rule, "--rule", MAX_RULE);
  }
  const kind = SUPERVISOR_NOTE_KIND_MAP[verb];
  const actor = input.actor ?? "first-mate";
  return appendEvent(root, { kind, actor, data }, o);
}

/** Run `fleetctl supervisor ...`; returns the exit code. Only `note` exists (decision D3). */
export async function runSupervisorCommand(
  args: string[],
  o: SupervisorCommandOptions,
): Promise<number> {
  if (args[0] !== "note") {
    for (const l of SUPERVISOR_USAGE) o.err(l);
    return 1;
  }
  try {
    let why: string | undefined;
    let sent: string | undefined;
    let rule: string | undefined;
    let rootArg = ".";
    let json = false;
    const pos: string[] = [];
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      const eq = a.indexOf("=");
      const flag = eq === -1 ? a : a.slice(0, eq);
      const takeValue = (): string => {
        if (eq !== -1) return a.slice(eq + 1);
        const v = rest[++i];
        if (v === undefined)
          throw new SupervisorLogError(`${flag} needs a value`);
        return v;
      };
      if (a === "--json") {
        json = true;
      } else if (flag === "--why") {
        why = takeValue();
      } else if (flag === "--sent") {
        sent = takeValue();
      } else if (flag === "--rule") {
        rule = takeValue();
      } else if (flag === "--root") {
        const v = takeValue();
        if (v === "" || v.startsWith("--"))
          throw new SupervisorLogError("--root needs a value");
        rootArg = v;
      } else if (a.startsWith("--")) {
        throw new SupervisorLogError(`unknown option ${a}`);
      } else {
        pos.push(a);
      }
    }
    if (pos.length !== 2) {
      for (const l of SUPERVISOR_USAGE) o.err(l);
      return 1;
    }
    if (why === undefined) {
      throw new SupervisorLogError("--why <text> is required");
    }
    const platform = o.platform ?? (process.platform as Platform);
    const opts: SupervisorNoteOptions = {
      platform,
      home: o.home,
      ...(o.mirrorDir === undefined ? {} : { mirrorDir: o.mirrorDir }),
    };
    let root: string;
    try {
      root = findSpacedockRoot(rootArg, opts);
    } catch (e) {
      if (e instanceof PlanError) throw new SupervisorLogError(e.message);
      throw e;
    }
    const r = await appendSupervisorNote(
      root,
      {
        verb: pos[0] as string,
        task: pos[1] as string,
        why,
        ...(sent === undefined ? {} : { sent }),
        ...(rule === undefined ? {} : { rule }),
      },
      opts,
    );
    if (json) {
      o.out(JSON.stringify(r.record, null, 2));
    } else {
      o.out(`noted ${r.record.kind} for ${pos[1]}: ${r.record.id}`);
    }
    if (r.mirrorError) {
      o.err(`fleetctl supervisor: mirror not updated: ${r.mirrorError}`);
    }
    return 0;
  } catch (e) {
    if (e instanceof SupervisorLogError || e instanceof LedgerError) {
      o.err(`fleetctl supervisor: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
