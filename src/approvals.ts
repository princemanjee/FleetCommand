// Approvals and questions (plan task 68): `fleetctl ask`, `approve`, `reject` and
// `wait-approval`, joined to the Fleet Admiral's decisions (`src/hold.ts`).
//
// Requests and answers are append-only ledger records (`approval.ask`, `approval.decide`),
// so the event ledger stays the single source of truth across processes and restarts. When a
// request is addressed to the Fleet Admiral (`admiral`) for a task, it also opens a hold in
// the plan store (`<task>.D<n>`), so the task appears in `fleetctl bearings` and cannot be
// completed until answered. Answering with `approve`/`reject` releases the hold, and
// answering the hold directly with `fleetctl hold answer` resolves the approval too.
// Standard library only.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { checkTaskName } from "./berth.ts";
import { SILO_DIR } from "./commission.ts";
import { answerHold } from "./hold.ts";
import {
  appendEvent,
  LedgerError,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { ADMIRAL } from "./mailbox.ts";
import { fileDecision } from "./memory-filing.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import {
  ALLOW_ONCE,
  ALLOW_SESSION,
  DENY,
  expirePermissions,
  holdPermission,
  verdictOf,
} from "./permission.ts";
import {
  type Hold,
  PlanError,
  type PlanOptions,
  readPlan,
} from "./plan-store.ts";
import { ownerSpeaker, PROOF_SENDER } from "./proof-source.ts";
import { MAX_LINE, ReportError, resolveSpacedock } from "./report.ts";

export const ASK_KIND = "approval.ask";
export const DECIDE_KIND = "approval.decide";
export const DEFAULT_POLL_MS = 200;

export type ApprovalStatus = "pending" | "approved" | "rejected";
export type ApprovalDecision = "approved" | "rejected";

export class ApprovalError extends Error {}

export interface ApprovalAnswer {
  decision: ApprovalDecision;
  by: string;
  /** The exact words used when answering, kept verbatim. */
  words: string;
  at: string;
}

export interface Approval {
  id: string;
  ts: string;
  from: string;
  to: string;
  prompt: string;
  task?: string;
  cmd?: string;
  reasons?: string;
  /** The linked plan hold id (`<task>.D<n>`) when addressed to the Fleet Admiral. */
  hold?: string;
  status: ApprovalStatus;
  answer?: ApprovalAnswer;
}

export interface ApprovalOptions extends LedgerOptions {
  platform?: Platform;
  home?: string;
}

export interface AskInput {
  from: string;
  /** Recipient agent name; defaults to `admiral` (the Fleet Admiral). */
  to?: string;
  prompt: string;
  task?: string;
  cmd?: string;
  reasons?: string;
}

export interface DecideInput {
  /** Full approval id, unique id prefix, or linked hold id. */
  id: string;
  decision: ApprovalDecision;
  /** Who answered; defaults to the request's recipient. */
  by?: string;
  /** Exact words used; kept byte-for-byte. */
  words?: string;
  /** An approval for the whole session (`fleetctl approve --session`) rather than this one request. */
  session?: boolean;
  /** The environment a proof window is told by; this program's own by default. */
  env?: Record<string, string | undefined>;
  now?: Date;
}

/** The source a hold made for an approval carries (task P21.SS1.SH1.T2); one hold per approval. */
export const APPROVAL_SOURCE = "approval:";

export interface WaitOptions extends ApprovalOptions {
  /** Maximum time to wait in milliseconds; omit to wait until answered. */
  timeoutMs?: number;
  /** Polling interval in milliseconds. Default 200 ms. */
  pollMs?: number;
  /** Cancel waiting (for example on Ctrl-C). */
  signal?: AbortSignal;
}

export interface WaitResult {
  outcome: "decided" | "timeout" | "aborted";
  approval: Approval;
}

function plat(o: ApprovalOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

function planOpts(o: ApprovalOptions): PlanOptions {
  return {
    platform: plat(o),
    home: o.home,
    lockTimeoutMs: o.lockTimeoutMs,
    staleMs: o.staleMs,
  };
}

/** True when `agent` names the Fleet Admiral. */
export function isAdmiral(agent: string): boolean {
  return agent === ADMIRAL || agent === "fleet-admiral";
}

function checkAgent(name: string, what: string): void {
  try {
    checkTaskName(name);
  } catch {
    // The agent is not a task; the refusal says so (B24r).
    throw new ApprovalError(`${what} "${name}" is not a task or agent name`);
  }
}

function checkPrompt(prompt: string): void {
  if (prompt.trim() === "")
    throw new ApprovalError("the request prompt is empty");
  if (/[\r\n]/.test(prompt))
    throw new ApprovalError("the request prompt must be a single line");
  if (prompt.length > MAX_LINE)
    throw new ApprovalError(
      `the request prompt is longer than ${MAX_LINE} characters`,
    );
}

function requireCommissioned(root: string, o: ApprovalOptions): void {
  const p = { platform: plat(o), home: o.home };
  if (!existsSync(joinPath(p, normalizePath(root, p), SILO_DIR)))
    throw new ApprovalError(
      `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
    );
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function applyHoldAnswer(req: Approval, holds: Map<string, Hold>): Approval {
  if (req.status !== "pending" || req.hold === undefined) return req;
  const h = holds.get(req.hold);
  if (h === undefined || h.state !== "answered" || h.answer === undefined)
    return req;
  const decision: ApprovalDecision =
    verdictOf(h.answer.option) === "deny" ? "rejected" : "approved";
  return {
    ...req,
    status: decision,
    answer: {
      decision,
      by: ADMIRAL,
      words: h.answer.words,
      at: h.answer.at,
    },
  };
}

/**
 * The id of the hold made for each approval, by `approval:<id>` (task P21.SS1.SH1.T2): an approval finds its hold
 * whether its record names it (older ones) or the hold names the approval (newer ones, and those hold sync made).
 */
function holdIdsBySource(
  root: string,
  o: ApprovalOptions,
): Map<string, string> {
  const out = new Map<string, string>();
  try {
    for (const item of readPlan(root, planOpts(o))?.items ?? [])
      if (item.hold?.source?.startsWith(APPROVAL_SOURCE))
        out.set(item.hold.source, item.id);
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
  }
  return out;
}

function readHoldMap(root: string, o: ApprovalOptions): Map<string, Hold> {
  const out = new Map<string, Hold>();
  try {
    const plan = readPlan(root, planOpts(o));
    if (plan === undefined) return out;
    for (const item of plan.items) {
      if (item.hold !== undefined) out.set(item.id, item.hold);
    }
  } catch (e) {
    if (e instanceof PlanError) return out;
    throw e;
  }
  return out;
}

function foldRecords(
  records: readonly LedgerRecord[],
  holds: Map<string, Hold>,
  bySource: Map<string, string> = new Map(),
): Approval[] {
  const byId = new Map<string, Approval>();
  const order: string[] = [];
  for (const r of records) {
    const d = r.data ?? {};
    if (r.kind === ASK_KIND) {
      const from = str(d.from) ?? r.actor;
      const to = str(d.to);
      const prompt = str(d.prompt);
      if (from === undefined || to === undefined || prompt === undefined)
        continue;
      const item: Approval = {
        id: r.id,
        ts: r.ts,
        from,
        to,
        prompt,
        status: "pending",
      };
      const task = str(d.task);
      const cmd = str(d.cmd);
      const reasons = str(d.reasons);
      const hold = str(d.hold) ?? bySource.get(`${APPROVAL_SOURCE}${r.id}`);
      if (task !== undefined) item.task = task;
      if (cmd !== undefined) item.cmd = cmd;
      if (reasons !== undefined) item.reasons = reasons;
      if (hold !== undefined) item.hold = hold;
      byId.set(r.id, item);
      order.push(r.id);
    } else if (r.kind === DECIDE_KIND) {
      const reqId = str(d.request);
      const dec = str(d.decision);
      const by = str(d.by) ?? r.actor;
      if (
        reqId === undefined ||
        by === undefined ||
        (dec !== "approved" && dec !== "rejected")
      )
        continue;
      const req = byId.get(reqId);
      if (req === undefined || req.status !== "pending") continue;
      req.status = dec;
      req.answer = {
        decision: dec,
        by,
        words: str(d.words) ?? "",
        at: r.ts,
      };
    }
  }
  return order.map((id) => applyHoldAnswer(byId.get(id) as Approval, holds));
}

/** List every approval request recorded in the spacedock, oldest first. */
export function listApprovals(
  root: string,
  o: ApprovalOptions = {},
): Approval[] {
  requireCommissioned(root, o);
  const { records } = readLedger(ledgerPath(root, o));
  const holds = readHoldMap(root, o);
  return foldRecords(records, holds, holdIdsBySource(root, o));
}

/** Resolve an approval by exact id, linked hold id, or unique id prefix. */
export function getApproval(
  root: string,
  id: string,
  o: ApprovalOptions = {},
): Approval {
  const needle = id.trim();
  if (needle === "") throw new ApprovalError("an approval id is needed");
  const all = listApprovals(root, o);
  const exact = all.find((a) => a.id === needle || a.hold === needle);
  if (exact !== undefined) return exact;
  const prefixed = all.filter((a) => a.id.startsWith(needle));
  if (prefixed.length === 0)
    throw new ApprovalError(`no approval request ${needle}`);
  if (prefixed.length > 1)
    throw new ApprovalError(
      `approval id ${needle} is ambiguous; give more of it`,
    );
  return prefixed[0] as Approval;
}

/**
 * Open a new approval request. When addressed to the Fleet Admiral (`admiral`) with a task,
 * it also creates a hold (`<task>.D<n>`) in the plan store so the task appears in `bearings`
 * and cannot complete until answered.
 */
export async function askApproval(
  root: string,
  input: AskInput,
  o: ApprovalOptions = {},
): Promise<Approval> {
  requireCommissioned(root, o);
  const to = input.to ?? ADMIRAL;
  checkAgent(input.from, "requester");
  checkAgent(to, "recipient");
  checkPrompt(input.prompt);
  if (input.cmd !== undefined && /[\r\n]/.test(input.cmd))
    throw new ApprovalError("--cmd must be a single line");

  // The record's id is chosen first so the hold can name it (`approval:<id>`, task P21.SS1.SH1.T2).
  const id = randomUUID();
  let holdId: string | undefined;
  if (isAdmiral(to) && input.task !== undefined) {
    const reasons =
      input.reasons ??
      (input.cmd !== undefined
        ? `Requested by ${input.from}: ${input.cmd}`
        : `Requested by ${input.from}`);
    try {
      const held = await holdPermission(
        root,
        {
          origin: input.task,
          prompt: input.prompt,
          reasons,
          source: `${APPROVAL_SOURCE}${id}`,
        },
        planOpts(o),
      );
      holdId = held.id;
    } catch (e) {
      if (e instanceof PlanError) throw new ApprovalError(e.message);
      throw e;
    }
  }

  const data: Record<string, unknown> = {
    from: input.from,
    to,
    prompt: input.prompt,
  };
  if (input.task !== undefined) data.task = input.task;
  if (input.cmd !== undefined) data.cmd = input.cmd;
  if (input.reasons !== undefined) data.reasons = input.reasons;
  if (holdId !== undefined) data.hold = holdId;

  const { record } = await appendEvent(
    root,
    { kind: ASK_KIND, actor: input.from, data, id },
    o,
  );
  const approval: Approval = {
    id: record.id,
    ts: record.ts,
    from: input.from,
    to,
    prompt: input.prompt,
    status: "pending",
  };
  if (input.task !== undefined) approval.task = input.task;
  if (input.cmd !== undefined) approval.cmd = input.cmd;
  if (input.reasons !== undefined) approval.reasons = input.reasons;
  if (holdId !== undefined) approval.hold = holdId;
  return approval;
}

/**
 * Approve or reject an open request, recording who answered and the exact words used.
 * If the request is linked to a Fleet Admiral hold, answering releases that hold too.
 */
export async function decideApproval(
  root: string,
  input: DecideInput,
  o: ApprovalOptions = {},
): Promise<Approval> {
  const req = getApproval(root, input.id, o);
  if (req.status !== "pending")
    throw new ApprovalError(`approval ${req.id} is already ${req.status}`);
  const by = ownerSpeaker(input.by ?? req.to, root, input.env);
  checkAgent(by, "decider");
  const words = input.words ?? "";

  if (req.hold !== undefined) {
    const holds = readHoldMap(root, o);
    const h = holds.get(req.hold);
    if (h !== undefined && h.state !== "answered") {
      // A hold made before permission prompts has the options approve and reject; its answer is one of those.
      const old = h.kind !== "permission";
      const option =
        input.decision === "rejected"
          ? old
            ? "reject"
            : DENY
          : old
            ? "approve"
            : input.session === true
              ? ALLOW_SESSION
              : ALLOW_ONCE;
      try {
        await answerHold(
          root,
          {
            id: req.hold,
            option,
            words: words.trim() !== "" ? words : input.decision,
            by: isAdmiral(by)
              ? "fleet-admiral"
              : by === PROOF_SENDER
                ? "proof"
                : "first-mate",
            now: input.now,
          },
          planOpts(o),
        );
      } catch (e) {
        if (e instanceof PlanError) throw new ApprovalError(e.message);
        throw e;
      }
    }
  }

  const data: Record<string, unknown> = {
    request: req.id,
    decision: input.decision,
    by,
    words,
  };
  if (req.hold !== undefined) data.hold = req.hold;

  const { record } = await appendEvent(
    root,
    { kind: DECIDE_KIND, actor: by, data },
    o,
  );
  return {
    ...req,
    status: input.decision,
    answer: {
      decision: input.decision,
      by,
      words,
      at: record.ts,
    },
  };
}

/**
 * Block until `id` is approved or rejected (either by `fleetctl approve`/`reject` or by
 * answering its linked hold with `fleetctl hold answer`), or until `timeoutMs` elapses or
 * `signal` aborts.
 */
export async function waitForApproval(
  root: string,
  id: string,
  o: WaitOptions = {},
): Promise<WaitResult> {
  const pollMs = o.pollMs ?? DEFAULT_POLL_MS;
  if (!Number.isFinite(pollMs) || pollMs < 1)
    throw new ApprovalError("--poll must be a positive number of milliseconds");
  const deadline =
    o.timeoutMs === undefined ? undefined : Date.now() + o.timeoutMs;

  let current = getApproval(root, id, o);
  while (current.status === "pending") {
    if (o.signal?.aborted) return { outcome: "aborted", approval: current };
    // A prompt nobody answered in time is denied, and this wait reads the denial (task P21.SS1.SH1.T2).
    if (current.hold !== undefined) {
      const denied = await expirePermissions(root, planOpts(o));
      if (denied.includes(current.hold)) {
        current = getApproval(root, current.id, o);
        continue;
      }
    }
    if (deadline !== undefined && Date.now() >= deadline)
      return { outcome: "timeout", approval: current };
    const remaining =
      deadline === undefined ? pollMs : Math.max(1, deadline - Date.now());
    try {
      await sleep(Math.min(pollMs, remaining), undefined, { signal: o.signal });
    } catch {
      if (o.signal?.aborted) return { outcome: "aborted", approval: current };
      throw new ApprovalError("wait interrupted");
    }
    current = getApproval(root, current.id, o);
  }
  return { outcome: "decided", approval: current };
}

export interface ApprovalCarryOver {
  /** Approvals given a hold (source `approval:<id>`). */
  held: string[];
  /** Holds answered at once because the approval already has its `approval.decide`. */
  answered: string[];
}

/**
 * The carry-over pass of `fleetctl hold sync` (task P21.SS1.SH1.T2): each pending `approval.ask` to the Fleet
 * Admiral for a task gets a hold of kind permission with the source `approval:<id>` unless it has one, so running
 * the pass twice makes each hold once; a hold whose approval already has its `approval.decide` is answered at once.
 * An approval already answered with no hold stays in the ledger only. Nothing in the ledger is rewritten.
 */
export async function holdApprovals(
  root: string,
  o: ApprovalOptions = {},
): Promise<ApprovalCarryOver> {
  const out: ApprovalCarryOver = { held: [], answered: [] };
  let records: readonly LedgerRecord[];
  try {
    records = readLedger(ledgerPath(root, o)).records;
  } catch {
    return out;
  }
  const plan = readPlan(root, planOpts(o));
  if (plan === undefined) return out;
  const decided = new Map<string, LedgerRecord>();
  for (const r of records)
    if (r.kind === DECIDE_KIND && str(r.data?.request) !== undefined)
      decided.set(str(r.data?.request) as string, r);
  for (const r of records) {
    if (r.kind !== ASK_KIND) continue;
    const d = r.data ?? {};
    const to = str(d.to);
    const task = str(d.task);
    const prompt = str(d.prompt);
    if (to === undefined || !isAdmiral(to) || task === undefined) continue;
    if (prompt === undefined) continue;
    const source = `${APPROVAL_SOURCE}${r.id}`;
    const named = str(d.hold);
    let hold = plan.items.find(
      (i) =>
        i.hold !== undefined && (i.id === named || i.hold.source === source),
    );
    const answer = decided.get(r.id);
    if (hold === undefined) {
      // Already answered with no hold: it stays in the ledger only.
      if (answer !== undefined) continue;
      const origin = plan.items.find((i) => i.id === task);
      if (
        origin === undefined ||
        origin.level !== "task" ||
        origin.status === "done"
      )
        continue;
      const from = str(d.from) ?? r.actor ?? "an agent";
      const cmd = str(d.cmd);
      try {
        hold = await holdPermission(
          root,
          {
            origin: task,
            prompt,
            reasons:
              str(d.reasons) ??
              (cmd !== undefined
                ? `Requested by ${from}: ${cmd}`
                : `Requested by ${from}`),
            source,
          },
          planOpts(o),
        );
        out.held.push(hold.id);
      } catch (e) {
        if (e instanceof PlanError) continue;
        throw e;
      }
    }
    if (answer !== undefined && hold.hold?.state !== "answered") {
      const approved = str(answer.data?.decision) === "approved";
      const old = hold.hold?.kind !== "permission";
      try {
        await answerHold(
          root,
          {
            id: hold.id,
            option: approved
              ? old
                ? "approve"
                : ALLOW_ONCE
              : old
                ? "reject"
                : DENY,
            words:
              str(answer.data?.words) || (approved ? "approved" : "rejected"),
            by: "first-mate",
          },
          planOpts(o),
        );
        out.answered.push(hold.id);
      } catch (e) {
        if (!(e instanceof PlanError)) throw e;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Command line

export const APPROVAL_USAGE = [
  "Usage: fleetctl ask <prompt> [--to <agent>] [--from <agent>] [--task <id>] [--cmd <command>] [--reasons <text>] [--json] [--root <path>]",
  "       fleetctl approve <id> [--session] [--by <agent>] [--words <text> | --note <text>] [--json] [--root <path>]",
  "       fleetctl reject <id> [--by <agent>] [--words <text> | --note <text>] [--json] [--root <path>]",
  "       fleetctl wait-approval <id> [--timeout <seconds>] [--poll <ms>] [--json] [--root <path>]",
];

export interface ApprovalCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  home?: string;
  platform?: Platform;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
}

interface ParsedFlags {
  values: Map<string, string[]>;
  positional: string[];
  json: boolean;
}

function parseFlags(
  args: string[],
  valueNames: readonly string[],
  boolNames: readonly string[],
): ParsedFlags {
  const values = new Map<string, string[]>();
  const positional: string[] = [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (boolNames.includes(name)) {
      if (eq !== -1) throw new ApprovalError(`--${name} takes no value`);
      if (name === "json") json = true;
      else values.set(name, ["true"]);
    } else if (valueNames.includes(name)) {
      let v: string;
      if (eq !== -1) v = a.slice(eq + 1);
      else {
        const next = args[i + 1];
        if (next === undefined)
          throw new ApprovalError(`--${name} needs a value`);
        v = next;
        i++;
      }
      values.set(name, [...(values.get(name) ?? []), v]);
    } else {
      throw new ApprovalError(`unknown option --${name}`);
    }
  }
  return { values, positional, json };
}

function one(f: ParsedFlags, name: string): string | undefined {
  const v = f.values.get(name);
  if (v === undefined) return undefined;
  if (v.length > 1) throw new ApprovalError(`--${name} given twice`);
  return v[0];
}

function inferBerthTask(
  root: string,
  berth: string | undefined,
  o: ApprovalOptions,
): string | undefined {
  if (berth === undefined) return undefined;
  try {
    const plan = readPlan(root, planOpts(o));
    if (plan === undefined) return undefined;
    const low = berth.toLowerCase();
    const match = plan.items.find(
      (i) =>
        i.level === "task" &&
        i.status !== "done" &&
        `cmd-${i.id.toLowerCase()}` === low,
    );
    return match?.id;
  } catch {
    return undefined;
  }
}

/** Run `ask`, `approve`, `reject` or `wait-approval`; returns the exit code. */
export async function runApprovalCommand(
  cmd: "ask" | "approve" | "reject" | "wait-approval",
  args: string[],
  o: ApprovalCommandOptions,
): Promise<number> {
  const valueFlags: Record<typeof cmd, readonly string[]> = {
    ask: ["to", "from", "task", "cmd", "reasons", "root"],
    approve: ["by", "words", "note", "root"],
    reject: ["by", "words", "note", "root"],
    "wait-approval": ["timeout", "poll", "root"],
  };
  try {
    const f = parseFlags(
      args,
      valueFlags[cmd],
      cmd === "approve" ? ["json", "session"] : ["json"],
    );
    const platform = o.platform ?? (process.platform as Platform);
    const env = o.env ?? process.env;
    const opts: ApprovalOptions = { platform, home: o.home };
    const startDir = one(f, "root") ?? o.cwd ?? ".";
    let root: string;
    let berth: string | undefined;
    try {
      const resolved = resolveSpacedock(startDir, platform, o.home);
      root = resolved.root;
      berth = resolved.berth;
    } catch (e) {
      if (e instanceof ReportError) throw new ApprovalError(e.message);
      throw e;
    }

    if (cmd === "ask") {
      if (f.positional.length !== 1)
        throw new ApprovalError(APPROVAL_USAGE[0] as string);
      const envAgent = (env.FLEET_AGENT ?? "").trim();
      const from =
        one(f, "from") ?? (envAgent !== "" ? envAgent : (berth ?? "agent"));
      const to = one(f, "to") ?? ADMIRAL;
      const task = one(f, "task") ?? inferBerthTask(root, berth, opts);
      const approval = await askApproval(
        root,
        {
          from,
          to,
          prompt: f.positional[0] as string,
          task,
          cmd: one(f, "cmd"),
          reasons: one(f, "reasons"),
        },
        opts,
      );
      if (f.json) o.out(JSON.stringify(approval, null, 2));
      else {
        const meta =
          approval.hold !== undefined
            ? `to ${approval.to}, hold ${approval.hold}`
            : `to ${approval.to}`;
        o.out(`asked ${approval.id} (${meta})`);
      }
      return 0;
    }

    if (cmd === "approve" || cmd === "reject") {
      if (f.positional.length !== 1)
        throw new ApprovalError(
          (cmd === "approve" ? APPROVAL_USAGE[1] : APPROVAL_USAGE[2]) as string,
        );
      const wordsFlag = one(f, "words");
      const noteFlag = one(f, "note");
      if (wordsFlag !== undefined && noteFlag !== undefined)
        throw new ApprovalError("give --words or --note, not both");
      const words = wordsFlag ?? noteFlag ?? "";
      const envAgent = (env.FLEET_AGENT ?? "").trim();
      const by = one(f, "by") ?? (envAgent !== "" ? envAgent : undefined);
      const approval = await decideApproval(
        root,
        {
          id: f.positional[0] as string,
          decision: cmd === "approve" ? "approved" : "rejected",
          by,
          words,
          session: one(f, "session") === "true",
          env,
        },
        opts,
      );
      if (f.json) o.out(JSON.stringify(approval, null, 2));
      else o.out(approval.status);
      // If a Fleet Admiral hold was answered, file the decision in Memory Alpha when a hub exists.
      if (approval.hold !== undefined) {
        try {
          const plan = readPlan(root, planOpts(opts));
          if (plan !== undefined)
            await fileDecision(root, plan, approval.hold, { home: o.home });
        } catch (e) {
          o.err(
            `fleetctl ${cmd}: the decision was not filed in Memory Alpha: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      return 0;
    }

    // wait-approval
    if (f.positional.length !== 1)
      throw new ApprovalError(APPROVAL_USAGE[3] as string);
    const timeoutRaw = one(f, "timeout");
    let timeoutMs: number | undefined;
    if (timeoutRaw !== undefined) {
      const sec = Number(timeoutRaw);
      if (!Number.isFinite(sec) || sec <= 0)
        throw new ApprovalError(
          "--timeout must be a positive number of seconds",
        );
      timeoutMs = sec * 1000;
    }
    const pollRaw = one(f, "poll");
    let pollMs: number | undefined;
    if (pollRaw !== undefined) {
      const ms = Number(pollRaw);
      if (!Number.isFinite(ms) || ms < 1)
        throw new ApprovalError(
          "--poll must be a positive number of milliseconds",
        );
      pollMs = ms;
    }
    const res = await waitForApproval(root, f.positional[0] as string, {
      ...opts,
      timeoutMs,
      pollMs,
      signal: o.signal,
    });
    if (res.outcome === "aborted") return 1;
    if (res.outcome === "timeout") {
      if (f.json)
        o.out(JSON.stringify({ ...res.approval, timedOut: true }, null, 2));
      else
        o.err(
          `fleetctl wait-approval: timed out waiting for ${res.approval.id}; still pending`,
        );
      return 2;
    }
    const ans = res.approval.answer as ApprovalAnswer;
    if (f.json) o.out(JSON.stringify(res.approval, null, 2));
    else {
      const suffix = ans.words !== "" ? `: ${ans.words}` : "";
      o.out(`${ans.decision} by ${ans.by}${suffix}`);
    }
    return ans.decision === "approved" ? 0 : 1;
  } catch (e) {
    if (e instanceof ApprovalError || e instanceof LedgerError) {
      o.err(`fleetctl ${cmd}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
