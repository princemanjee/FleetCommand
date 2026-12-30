// `fleetctl inbox send|list|ack` (plan task 42): the steering inbox, durable
// supervisor-to-Commander messages, one file per message, numbered in order, at
// `.fleet/ledger/inbox/<task>/` next to the ledger. The body is a single line; a message is
// a small header (`from`, `sent`) and the body. Acknowledge moves the file to the task's
// `handled/` folder; a second acknowledge of the same message succeeds and does nothing.
// Messages are files, so they survive restarts. Standard library only.
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { agentMissing, agentState } from "./adapters.ts";
import { BERTH_PREFIX, berthRootOf, checkTaskName } from "./berth.ts";
import { loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import {
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { readPaint } from "./herdr/paint.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { connectHc } from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import type { CarryCall } from "./inbox-carry.ts";
import { lookAfterError } from "./inbox-error.ts";
import { inboxHookInstalled, runInboxHookCommand } from "./inbox-hook.ts";
import {
  appendEvent,
  LedgerError,
  type LedgerOptions,
  ledgerPath,
  readLedger,
  withLedgerLock,
} from "./ledger.ts";
import {
  isFirstMateSender,
  ownerAnsweredStop,
  readLastNudge,
  readStopFingerprint,
  refuseRepeatNudge,
  sameNudgeText,
  sameStopFingerprint,
  writeLastNudge,
} from "./nudge-limits.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { findRepoRoot, findSpacedockRoot, PlanError } from "./plan-store.ts";
import { lookAtPrompt, type ScreenReaders } from "./prompt-idle.ts";
import { ownerSpeaker } from "./proof-source.ts";
import {
  MAX_LINE,
  REPORT_KIND,
  ReportError,
  resolveSpacedock,
} from "./report.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const INBOX_DIR = "inbox";
/** The subfolder a message moves to when acknowledged. */
export const HANDLED_DIR = "handled";
export const MESSAGE_SUFFIX = ".msg";
/** Ledger kinds of a message's receipts (plan task P18.SS1.SH1.T1). */
export const INBOX_ACCEPTED = "inbox.accepted";
export const INBOX_DELIVERED = "inbox.delivered";
export const INBOX_COMPLETED = "inbox.completed";
export const INBOX_CANCELLED = "inbox.cancelled";
export const INBOX_MOVED = "inbox.moved";
/** The First Mate was told that the message stays unread (task P30.SS1.SH1.T83, src/inbox-unread.ts). */
export const INBOX_UNREAD = "inbox.unread";
/**
 * Where a message for an agent on another machine stands (task P30.SS1.SH1.T85, src/inbox-carry.ts): `machine` with
 * `there`, its number in that machine's inbox, once it was read back there; `machine` with `why` while it waits here;
 * `machine: null` when it was taken back and is this machine's again.
 */
export const INBOX_CARRIED = "inbox.carried";
export const CLAIM_SUFFIX = ".claim";
/** How long after delivery an idle Commander counts as having finished the message when no working was seen. */
export const COMPLETE_SETTLE_MS = 30_000;

/** The ledger-lock anchor inside a task's inbox; the lock file is `<anchor>.lock`. */
const LOCK_ANCHOR = "0000.msg";

const MESSAGE_RE = /^(\d+)\.msg$/;

export class InboxError extends Error {}

export interface InboxOptions
  extends Pick<LedgerOptions, "lockTimeoutMs" | "staleMs"> {
  platform?: Platform;
  home?: string;
}

function plat(o: InboxOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** `<repo>/.fleet/ledger/inbox/<task>` for a repository root. */
export function inboxPath(
  root: string,
  task: string,
  o: InboxOptions = {},
): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(
    p,
    normalizePath(root, p),
    SILO_DIR,
    "ledger",
    INBOX_DIR,
    task,
  );
}

/** The task must name a Commander task; the rules are the berth's. */
export function checkInboxTask(task: string): void {
  try {
    checkTaskName(task);
  } catch (e) {
    throw new InboxError(e instanceof Error ? e.message : String(e));
  }
}

/** Terminal codes (a whole Escape sequence) and every other control character: typed into a terminal they are keys. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to take out
const TERMINAL_CODES = /\x1b\[[0-?]*[ -/]*[@-~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to take out
const CONTROLS = /[\x00-\x1f\x7f-\x9f]+/g;

/** `line` as it may be typed into an agent's terminal. */
export function typedText(line: string): string {
  return line
    .replace(TERMINAL_CODES, "")
    .replace(CONTROLS, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** The request id of the message that carries a card's comment: the same for every try, so it is written once. */
export function commentRequest(task: string, ts: string, text: string): string {
  const key = [task.toLowerCase(), ts, text].join("\0");
  return `comment-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
}

/** The body is one line, like a report's status line. */
export function checkInboxLine(line: string): void {
  if (line.trim() === "") throw new InboxError("the message line is empty");
  if (/[\r\n]/.test(line))
    throw new InboxError("the message line must be a single line");
  if (line.length > MAX_LINE)
    throw new InboxError(
      `the message line is longer than ${MAX_LINE} characters`,
    );
}

/** The repository must hold the `.fleet/` silo the inbox lives in. */
function requireSilo(root: string, o: InboxOptions): void {
  const p = { platform: plat(o), home: o.home };
  if (!existsSync(joinPath(p, normalizePath(root, p), SILO_DIR)))
    throw new InboxError(
      `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
    );
}

/**
 * The repository whose inbox `start` uses, and the task whose isolated copy `start` is in.
 * In a copy it is the main repo the copy belongs to, as for `fleetctl report`, even when the
 * copy holds a ledger folder of its own: a command that writes the plan inside a copy leaves
 * one, and no message is ever sent there. git's refusals become inbox refusals.
 */
function inboxHome(
  start: string,
  o: InboxOptions,
): { repo: string; ownTask: string | undefined } {
  try {
    const p = { platform: plat(o), home: o.home };
    const { root, berth } = resolveSpacedock(
      findRepoRoot(start, o),
      p.platform,
      p.home,
    );
    const repo = existsSync(joinPath(p, root, SILO_DIR, "ledger"))
      ? root
      : findSpacedockRoot(start, o);
    const ownTask = berth?.startsWith(BERTH_PREFIX)
      ? berth.slice(BERTH_PREFIX.length)
      : undefined;
    return { repo, ownTask: ownTask === "" ? undefined : ownTask };
  } catch (e) {
    if (e instanceof PlanError || e instanceof ReportError)
      throw new InboxError(e.message);
    throw e;
  }
}

/** The text of one message file: the header, a blank line, the body. */
function messageText(
  line: string,
  now: Date = new Date(),
  from = "supervisor",
  request?: string,
  ahead = false,
  origin?: string,
): string {
  return `from: ${from}\nsent: ${now.toISOString()}\n${request === undefined ? "" : `request: ${request}\n`}${ahead ? "now: yes\n" : ""}${origin === undefined ? "" : `origin: ${origin}\n`}\n${line}\n`;
}

/** The sender and send time in a message file's header; "supervisor" and "" when absent. */
export function parseMessageHeader(text: string): {
  from: string;
  sent: string;
  request: string;
  order: number | null;
  /** Sent with `--now`. */
  now: boolean;
  /** The machine that sent it here, for one carried from another machine; else empty. */
  origin: string;
} {
  const i = text.indexOf("\n\n");
  const head = i === -1 ? text : text.slice(0, i);
  const get = (k: string) =>
    new RegExp(`^${k}: *(.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
  return {
    from: get("from") || "supervisor",
    sent: get("sent"),
    request: get("request"),
    order: /^-?\d+$/.test(get("order")) ? Number(get("order")) : null,
    now: get("now") === "yes",
    origin: get("origin"),
  };
}

/** The text of a message file with its delivery order set (the `order:` header added or replaced). */
function withOrder(text: string, order: number): string {
  const i = text.indexOf("\n\n");
  const head = i === -1 ? text : text.slice(0, i);
  const rest = i === -1 ? "" : text.slice(i);
  const lines = head.split("\n").filter((l) => !/^order:/.test(l));
  lines.push(`order: ${order}`);
  return `${lines.join("\n")}${rest}`;
}

/** Read the body back out of a message file; a bad shape is an error, not a guess. */
function parseMessageBody(text: string, file: string): string {
  const i = text.indexOf("\n\n");
  if (i === -1)
    throw new InboxError(`malformed message (missing body): ${file}`);
  let body = text.slice(i + 2);
  if (body.endsWith("\n")) body = body.slice(0, -1);
  if (body.trim() === "" || /[\r\n]/.test(body))
    throw new InboxError(`malformed message (bad body): ${file}`);
  return body;
}

/** Every message number present as a file in one folder, pending or handled. */
function numbersIn(dir: string): number[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => MESSAGE_RE.exec(e.name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .filter((n) => Number.isInteger(n) && n >= 1);
}

/** The next free number: the highest in use, pending or handled, plus one. */
function nextNumber(dir: string, o: InboxOptions): number {
  const p = { platform: plat(o), home: o.home };
  const used = [...numbersIn(dir), ...numbersIn(joinPath(p, dir, HANDLED_DIR))];
  return (used.length === 0 ? 0 : Math.max(...used)) + 1;
}

export function formatNumber(n: number): string {
  return String(n).padStart(4, "0");
}

function writeAtomic(file: string, text: string): void {
  refuseRealWrite(file, "a real project's inbox");
  mkdirSync(joinPath({ platform: process.platform as Platform }, file, ".."), {
    recursive: true,
  });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
}

export interface InboxMessage {
  /** The message number; the file name is its zero-padded form. */
  num: number;
  /** The request id the message carries; empty on a message sent before receipts. */
  request: string;
  /** The body of the message. */
  line: string;
  /** The message file, native path. */
  file: string;
}

/**
 * Send one message to the inbox of `task` in the repository at `root`. The number is
 * chosen under the inbox's ledger lock and the file is written by an atomic rename, so
 * concurrent sends get distinct numbers. With `ahead` (`--now`) it goes ahead of the waiting messages sent without it and
 * behind those sent with it, so several in a row keep their order (task P30.SS1.SH1.T83); the place is taken in the
 * same step, before anything can deliver it. A sender whose reply can get lost names its own `request` (task
 * P28.SS1.SH1.T3): sent again under it, also after it was handled, the message stays the one it was, where it was, and
 * the answer is its number with `again`. A message carried from another machine comes the same way, under the request it
 * has there, with the machine (`origin`) and the time (`sent`) it was first sent (task P30.SS1.SH1.T85). A message that
 * carries a card's comment (`note`) stands once its file does: a receipt that cannot be written does not make it fail,
 * since the watcher types the file all the same (task P21.SS2.SH1.T2).
 */
export async function sendInbox(
  root: string,
  task: string,
  line: string,
  o: InboxOptions & {
    from?: string;
    note?: string;
    request?: string;
    ahead?: boolean;
    origin?: string;
    sent?: Date;
  } = {},
): Promise<{ num: number; file: string; request: string; again: boolean }> {
  checkInboxTask(task);
  checkInboxLine(line);
  const body = typedText(line);
  checkInboxLine(body);
  requireSilo(root, o);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const request = o.request ?? randomUUID();
  const r = await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    const had =
      o.request === undefined
        ? undefined
        : inboxHistory(root, task, o).find((m) => m.request === request);
    if (had !== undefined)
      return { num: had.num, file: had.file, again: true, place: undefined };
    const num = nextNumber(dir, o);
    const file = joinPath(p, dir, `${formatNumber(num)}${MESSAGE_SUFFIX}`);
    writeAtomic(
      file,
      messageText(body, o.sent, o.from, request, o.ahead, o.origin),
    );
    if (o.ahead !== true) return { num, file, again: false, place: undefined };
    const all = queued(root, task, o);
    const m = all.find((x) => x.num === num) as Queued;
    const place = all.filter((x) => x.now && x.num !== num).length + 1;
    placeAt(all, m, place);
    return { num, file, again: false, place };
  });
  // Sent before: only a receipt a stopped program never got to write is still owed.
  if (r.again && readReceipts(root, o).get(request)?.accepted !== undefined)
    return { num: r.num, file: r.file, request, again: true };
  // The message is saved first; the receipt follows. The watcher delivers it when the Commander is idle.
  const receipt = appendEvent(
    root,
    {
      kind: INBOX_ACCEPTED,
      actor: o.from ?? "supervisor",
      // The words too (task P30.SS1.SH1.T26): the live store's log then holds them for every machine's chat.
      // `note`: the time of the Task note this message carries (task P21.SS2.SH1.T2), so the card shows its receipts.
      data: {
        task,
        num: r.num,
        request,
        text: body,
        ...(o.note === undefined ? {} : { note: o.note }),
      },
    },
    o,
  );
  if (o.note === undefined) await receipt;
  else await receipt.catch(() => {});
  if (r.place !== undefined)
    await appendEvent(
      root,
      {
        kind: INBOX_MOVED,
        actor: o.from ?? "supervisor",
        data: { task, num: r.num, request, place: r.place },
      },
      o,
    );
  return { num: r.num, file: r.file, request, again: r.again };
}

const byOrder = (
  a: { order: number; num: number },
  b: { order: number; num: number },
) => a.order - b.order || a.num - b.num;

/** Every pending message of `task`, in delivery order (number order until a move); an empty or missing inbox is none. */
function listQueue(root: string, task: string, o: InboxOptions = {}): Queued[] {
  checkInboxTask(task);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  if (!existsSync(dir)) return [];
  const out: Queued[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    const m = MESSAGE_RE.exec(e.name);
    if (m === null) continue;
    const file = joinPath(p, dir, e.name);
    const text = readFileSync(file, "utf8");
    const head = parseMessageHeader(text);
    out.push({
      num: Number(m[1]),
      request: head.request,
      order: head.order ?? Number(m[1]),
      line: parseMessageBody(text, file),
      file,
      from: head.from,
      now: head.now,
      sent: head.sent,
      origin: head.origin,
    });
  }
  return out.sort(byOrder);
}

/** Every pending message of `task`, in delivery order. */
export function listInbox(
  root: string,
  task: string,
  o: InboxOptions = {},
): InboxMessage[] {
  return listQueue(root, task, o).map(
    ({ order: _o, from: _f, now: _n, sent: _s, origin: _g, ...m }) => m,
  );
}

export interface InboxHistoryEntry extends InboxMessage {
  from: string;
  sent: string;
  handled: boolean;
  /** The machine that sent it here, when it was carried from another one; else empty. */
  origin: string;
}

/** Every message of `task`, pending and handled, with its sender and send time; for the log. */
export function inboxHistory(
  root: string,
  task: string,
  o: InboxOptions = {},
): InboxHistoryEntry[] {
  return historyQueue(root, task, o).map(({ order: _o, ...m }) => m);
}

function historyQueue(
  root: string,
  task: string,
  o: InboxOptions = {},
): (InboxHistoryEntry & { order: number })[] {
  checkInboxTask(task);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const out: (InboxHistoryEntry & { order: number })[] = [];
  const read = (folder: string, handled: boolean) => {
    if (!existsSync(folder)) return;
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const m = MESSAGE_RE.exec(e.name);
      if (m === null) continue;
      const file = joinPath(p, folder, e.name);
      const text = readFileSync(file, "utf8");
      const head = parseMessageHeader(text);
      out.push({
        num: Number(m[1]),
        request: head.request,
        order: head.order ?? Number(m[1]),
        line: parseMessageBody(text, file),
        from: head.from,
        sent: head.sent,
        origin: head.origin,
        handled,
        file,
      });
    }
  };
  read(dir, false);
  read(joinPath(p, dir, HANDLED_DIR), true);
  return out.sort(byOrder);
}

// ---------------------------------------------------------------------------
// Receipts: accepted, delivered, completed

export type MessageState =
  | "accepted"
  | "delivered"
  | "completed"
  | "cancelled"
  | "untracked";

export interface Receipt {
  request: string;
  accepted?: string;
  delivered?: string;
  completed?: string;
  cancelled?: string;
  /** Delivered, but only by a claim found with no record: it may never have been typed. */
  doubtful?: boolean;
  /** The First Mate was told that it stays unread. */
  unreadTold?: boolean;
  /** Its agent is on another machine: where it is (`there`: its number there), or what it waits for here (`why`). */
  place?: MessagePlace;
}

export interface MessagePlace {
  task: string;
  machine: string;
  there?: number;
  why?: string;
  /** Its agent acknowledged it there. */
  handled?: boolean;
}

/** The receipts in the repository's ledger, by request id. */
export function readReceipts(
  root: string,
  o: InboxOptions = {},
): Map<string, Receipt> {
  const out = new Map<string, Receipt>();
  const file = ledgerPath(root, o);
  if (!existsSync(file)) return out;
  const surely = new Set<string>();
  for (const r of readLedger(file).records) {
    if (r.kind === INBOX_UNREAD && typeof r.data?.request === "string") {
      const got = out.get(r.data.request) ?? { request: r.data.request };
      got.unreadTold = true;
      out.set(got.request, got);
      continue;
    }
    if (r.kind === INBOX_CARRIED && typeof r.data?.request === "string") {
      const got = out.get(r.data.request) ?? { request: r.data.request };
      const d = r.data;
      if (typeof d.machine !== "string") delete got.place;
      else
        got.place = {
          task: String(d.task),
          machine: d.machine,
          ...(typeof d.there === "number" ? { there: d.there } : {}),
          ...(typeof d.why === "string" ? { why: d.why } : {}),
          ...(d.handled === true ? { handled: true } : {}),
        };
      out.set(got.request, got);
      continue;
    }
    const slot =
      r.kind === INBOX_ACCEPTED
        ? "accepted"
        : r.kind === INBOX_DELIVERED
          ? "delivered"
          : r.kind === INBOX_COMPLETED
            ? "completed"
            : r.kind === INBOX_CANCELLED
              ? "cancelled"
              : undefined;
    const request = r.data?.request;
    if (slot === undefined || typeof request !== "string") continue;
    const got = out.get(request) ?? { request };
    // The first record of a kind stands; one brought from another machine tells when it happened there.
    got[slot] ??= typeof r.data?.at === "string" ? r.data.at : r.ts;
    if (slot === "delivered") {
      if (r.data?.recovered !== true) surely.add(request);
      got.doubtful = !surely.has(request);
    }
    out.set(request, got);
  }
  return out;
}

/** A message's state from its receipts; one with no request id was sent before receipts. */
export function stateOf(
  request: string,
  receipts: Map<string, Receipt>,
): MessageState {
  if (request === "") return "untracked";
  const r = receipts.get(request);
  if (r?.cancelled !== undefined) return "cancelled";
  if (r?.completed !== undefined) return "completed";
  if (r?.delivered !== undefined) return "delivered";
  return "accepted";
}

export interface InboxView extends InboxHistoryEntry {
  state: MessageState;
  acceptedAt: string | null;
  deliveredAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  /** Delivered by a claim found with no record: it may never have reached the agent. */
  doubtful: boolean;
  unreadTold: boolean;
  /** Where it is when its agent is on another machine; null for this machine's own. */
  place: MessagePlace | null;
}

/** Every message of `task` with its state and receipt times; the JSON of `inbox list --json`. */
export function inboxView(
  root: string,
  task: string,
  o: InboxOptions = {},
): InboxView[] {
  const receipts = readReceipts(root, o);
  return inboxHistory(root, task, o).map((m) => {
    const r = receipts.get(m.request);
    return {
      ...m,
      state: stateOf(m.request, receipts),
      acceptedAt: r?.accepted ?? null,
      deliveredAt: r?.delivered ?? null,
      completedAt: r?.completed ?? null,
      cancelledAt: r?.cancelled ?? null,
      doubtful: r?.doubtful === true,
      unreadTold: r?.unreadTold === true,
      place: r?.place ?? null,
    };
  });
}

const requestsSeen = new Map<string, { mark: string; requests: string[] }>();
/** A folder that changed less than this ago may change again within the same tick of its clock. */
const SETTLED_MS = 2_000;

/**
 * Whether `task` has a message accepted or delivered and not yet completed. The request ids of an inbox are kept while
 * neither of its folders changes (task P30.SS1.SH1.T44): the watcher asks this of every inbox every 5 s, and the Mac has
 * 6,000 messages, nearly all long handled. What state each is in comes from `receipts` every time.
 */
export function hasOpenMessage(
  root: string,
  task: string,
  receipts: Map<string, Receipt>,
  o: InboxOptions = {},
): boolean {
  const dir = inboxPath(root, task, o);
  const p = { platform: plat(o), home: o.home };
  const now = Date.now();
  let settled = true;
  const mark = [dir, joinPath(p, dir, HANDLED_DIR)]
    .map((d) => {
      const st = statSync(d, { throwIfNoEntry: false });
      if (st === undefined) return "-";
      if (now - st.mtimeMs < SETTLED_MS) settled = false;
      return `${st.ino}:${st.mtimeMs}`;
    })
    .join();
  let had = requestsSeen.get(dir);
  if (had?.mark !== mark) {
    had = { mark, requests: inboxHistory(root, task, o).map((m) => m.request) };
    if (settled) requestsSeen.set(dir, had);
    else requestsSeen.delete(dir);
  }
  return had.requests.some((q) => {
    const state = stateOf(q, receipts);
    return state === "accepted" || state === "delivered";
  });
}

function claimPath(
  root: string,
  task: string,
  num: number,
  o: InboxOptions,
): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(
    p,
    inboxPath(root, task, o),
    `${formatNumber(num)}${CLAIM_SUFFIX}`,
  );
}

/**
 * Claim a message for typing: an exclusive create of `<NNNN>.claim`, which only one caller can win,
 * so a watcher restart (or a second watcher) between the claim and the `inbox.delivered` record never
 * types it again. Returns false when it was claimed before.
 */
export function claimMessage(
  root: string,
  task: string,
  num: number,
  request: string,
  o: InboxOptions = {},
): boolean {
  const file = claimPath(root, task, num, o);
  try {
    const fd = openSync(file, "wx");
    try {
      writeFileSync(fd, `${request}\n${new Date().toISOString()}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** True when a claim file exists for the message (it was claimed, typed or not). */
function isClaimed(
  root: string,
  task: string,
  num: number,
  o: InboxOptions,
): boolean {
  return existsSync(claimPath(root, task, num, o));
}

async function recordReceipt(
  root: string,
  kind: string,
  task: string,
  m: { num: number; request: string },
  extra: Record<string, unknown>,
  o: InboxOptions,
): Promise<void> {
  await appendEvent(
    root,
    {
      kind,
      // What the agent took itself, through its hook or its report, is its own act.
      actor:
        extra.by === "hook" ||
        (extra.by === "report" && kind === INBOX_DELIVERED)
          ? `${BERTH_PREFIX}${task}`
          : "watcher",
      data: { task, num: m.num, request: m.request, ...extra },
    },
    o,
  );
}

/**
 * A claim with no `inbox.delivered` record: the watcher stopped between claiming and recording (the
 * message may or may not have been typed). It is never typed again; the receipt is written now and says so.
 */
async function settleOrphanClaims(
  root: string,
  task: string,
  pending: InboxMessage[],
  receipts: Map<string, Receipt>,
  o: InboxOptions,
): Promise<void> {
  for (const m of pending) {
    if (m.request === "" || !isClaimed(root, task, m.num, o)) continue;
    if (receipts.get(m.request)?.delivered !== undefined) continue;
    await recordReceipt(root, INBOX_DELIVERED, task, m, { recovered: true }, o);
    receipts.set(m.request, {
      ...(receipts.get(m.request) ?? { request: m.request }),
      delivered: new Date().toISOString(),
    });
  }
}

/** Notes on a claim, kept with it since the ledger may be what cannot be written (task P30.SS1.SH1.T84). */
type ClaimNote = "shown at the end of a turn" | "supervisor told";

function claimHas(file: string, note: ClaimNote): boolean {
  return readFileSync(file, "utf8").split("\n").includes(note);
}

/** Add a note to a claim; false when it cannot be written. */
function noteClaim(file: string, note: ClaimNote): boolean {
  try {
    appendFileSync(file, `${note}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Run `tell` for a message in doubt unless it was told before; it is told again when `tell` throws. */
export function tellDoubtOnce(
  root: string,
  task: string,
  num: number,
  tell: () => void,
  o: InboxOptions = {},
): void {
  const file = claimPath(root, task, num, o);
  if (claimHas(file, "supervisor told")) return;
  tell();
  noteClaim(file, "supervisor told");
}

/** Whether a message waits that nobody claimed yet. Reads only the folder: it is asked after every tool call. */
export function hasUnclaimed(
  root: string,
  task: string,
  o: InboxOptions = {},
): boolean {
  const dir = inboxPath(root, task, o);
  if (!existsSync(dir)) return false;
  const names = new Set(readdirSync(dir));
  return [...names].some((f) => {
    const m = MESSAGE_RE.exec(f);
    return m !== null && !names.has(`${m[1]}${CLAIM_SUFFIX}`);
  });
}

/** The most text handed over at once: Claude Code cuts a hook's words at 10,000 characters. */
const GIVE_MAX = 9_000;

/**
 * Hand the agent its unread messages (task P30.SS1.SH1.T83): every one, whole, in delivery order, each claimed and
 * ledgered `inbox.delivered` (`by`) so nothing gives it again. What does not fit in one text stays unread for the
 * next call. With `doubtful` also those claimed before with no proof that they were typed: seen twice is better than
 * never. It runs under the inbox's lock, so tool calls that end together cannot split the messages between them.
 *
 * `print` puts the text out, and only then is anything ledgered (task P30.SS1.SH1.T84): stopped before that, a message
 * is in doubt, and one whose text could not be put out is unread as before. With `once` (the end of a turn) a message
 * in doubt is given one time only, so a ledger that cannot be written does not hold the turn open for ever; those
 * given so already come back as `stuck`.
 */
export async function giveUnread(
  root: string,
  task: string,
  by: "hook" | "report",
  o: InboxOptions & {
    doubtful?: boolean;
    once?: boolean;
    print?: (text: string) => void;
  } = {},
): Promise<{ nums: number[]; text: string; stuck: InboxMessage[] }> {
  checkInboxTask(task);
  const stuck: InboxMessage[] = [];
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  if (!existsSync(dir)) return { nums: [], text: "", stuck };
  const given: {
    m: InboxMessage;
    text: string;
    claim: string;
    had?: string;
  }[] = [];
  let left = 0;
  let text = "";
  await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, async () => {
    const receipts = readReceipts(root, o);
    let size = 0;
    for (const m of listQueue(root, task, o)) {
      if (m.request === "") continue; // sent before receipts: whether it was read is not known
      const claim = claimPath(root, task, m.num, o);
      const claimed = existsSync(claim);
      const r = receipts.get(m.request);
      // One in another machine's inbox may have been read there, so it counts as claimed (task P30.SS1.SH1.T85).
      const before = claimed || r?.place?.there !== undefined;
      if (before && (o.doubtful !== true || (r?.delivered && !r.doubtful)))
        continue;
      if (
        claimed &&
        o.once === true &&
        claimHas(claim, "shown at the end of a turn")
      ) {
        stuck.push(m);
        continue;
      }
      const words = `${messageForAgent(task, m.num, m.line, m.from)}${before ? " (it may have reached you before)" : ""}`;
      if (left > 0 || (given.length > 0 && size + words.length > GIVE_MAX)) {
        left++;
        continue;
      }
      const had = claimed ? readFileSync(claim, "utf8") : undefined;
      if (!claimed) {
        if (!claimMessage(root, task, m.num, m.request, o)) continue;
      } else if (
        o.once === true &&
        !noteClaim(claim, "shown at the end of a turn")
      ) {
        // Nothing here can be written: given now, it would be given at the end of every turn.
        stuck.push(m);
        continue;
      }
      given.push({ m, text: words, claim, had });
      size += words.length + 1;
    }
    if (given.length === 0) return;
    text = givenText(
      given.map((g) => g.text),
      left,
    );
    try {
      o.print?.(text);
    } catch (e) {
      for (const g of given)
        if (g.had === undefined) unlinkSync(g.claim);
        else writeFileSync(g.claim, g.had);
      throw e;
    }
    let recorded = true;
    for (const { m, claim, had } of given) {
      try {
        // After one failure the others are not tried: each could wait for the ledger's lock.
        if (recorded)
          await recordReceipt(root, INBOX_DELIVERED, task, m, { by }, o);
      } catch {
        recorded = false; // the agent has it, but with no record it is in doubt
      }
      if (!recorded && o.once === true && had === undefined)
        noteClaim(claim, "shown at the end of a turn");
    }
  });
  return { nums: given.map((g) => g.m.num), text, stuck };
}

function givenText(given: string[], left: number): string {
  const head =
    given.length === 1
      ? "A message came for you while you worked. Take it into your work now:"
      : `${given.length} messages came for you while you worked. Take them into your work now, in this order:`;
  const more =
    left === 0
      ? []
      : [`${left} more follow${left === 1 ? "s" : ""} at your next step.`];
  return [head, ...given, ...more].join("\n");
}

/** What the watcher remembers between passes about messages delivered and not yet completed. */
export interface InboxTracker {
  /** Requests whose Commander was seen not idle after the delivery. */
  working: Set<string>;
  /**
   * Terminals last seen at their prompt with only a background shell running (task
   * P10.SS1.SH1.T162), by address. A message is typed to such a terminal only when the
   * previous pass saw it this way too, so one screen caught between two steps of a turn is not enough.
   */
  shellOnly?: Set<string>;
}

export function newInboxTracker(): InboxTracker {
  return { working: new Set(), shellOnly: new Set() };
}

export interface InboxPassOptions extends InboxOptions {
  now?: () => number;
  settleMs?: number;
  /**
   * Reads the Commander's screen (task P10.SS1.SH1.T162). Given, a Commander herdr-core reports
   * `working` whose screen shows it at an empty prompt with only a background shell running
   * (`screenWaitsOnlyOnShell`) counts as at its prompt: messages are delivered and completed as if
   * it were idle. Not given, only herdr-core's `idle` counts, as before. Given, an agent with
   * text somebody typed at its prompt is not typed into, idle or not (task P30.SS1.SH1.T39).
   */
  readScreen?: ScreenReaders["readScreen"];
  /** Reads the same screen with its styling, to tell a suggested line from typed text (`readPaint`). */
  readPaint?: ScreenReaders["readPaint"];
  /** Trust one screen read instead of two passes in a row (`inbox send --now`). */
  shellOnlyAtOnce?: boolean;
}

/**
 * Whether the Commander at `address` is at its prompt behind a background shell: its screen says
 * so now and (unless `atOnce`) said so on the previous pass. An unreadable screen is no.
 */
async function waitsOnlyOnShell(
  address: string,
  readers: ScreenReaders,
  tracker: InboxTracker,
  atOnce: boolean,
): Promise<{ seen: boolean; confirmed: boolean; typed: boolean }> {
  tracker.shellOnly ??= new Set();
  const { waits: seen, typed } = await lookAtPrompt(address, readers);
  const before = tracker.shellOnly.has(address);
  if (!seen) {
    tracker.shellOnly.delete(address);
    return { seen, confirmed: false, typed };
  }
  tracker.shellOnly.add(address);
  return { seen, confirmed: atOnce || before, typed };
}

/**
 * One pass for one task's inbox, given the Commander's terminal (undefined when none runs): the oldest
 * accepted message is typed only while the Commander is idle (claim first, then type, then record
 * `inbox.delivered`); delivered messages are completed when the Commander goes idle after having worked,
 * or has been idle for `settleMs` since the delivery, or has reported since. Returns what happened;
 * `held` says a message waits because somebody's typed text stands at the prompt. An agent that stopped on an error and
 * stands at its empty prompt (src/inbox-error.ts) counts as idle; without `readScreen` it does not. An agent on another machine is
 * never typed into: its messages are carried to that machine's inbox (src/inbox-carry.ts), whose watcher gives them.
 */
export async function inboxPass(
  root: string,
  task: string,
  terminal: Parameters<typeof agentState>[0] | undefined,
  send: (address: string, text: string, guard: boolean) => Promise<void>,
  tracker: InboxTracker,
  o: InboxPassOptions = {},
): Promise<{ delivered: number[]; completed: number[]; held?: boolean }> {
  const delivered: number[] = [];
  const completed: number[] = [];
  const all = inboxHistory(root, task, o);
  if (all.length === 0) return { delivered, completed };
  const pending = all.filter((m) => !m.handled);
  const receipts = readReceipts(root, o);
  await settleOrphanClaims(root, task, pending, receipts, o);
  const now = (o.now ?? Date.now)();
  const state = terminal === undefined ? undefined : agentState(terminal);
  // At its prompt: herdr-core says idle, or it says working only because a background shell runs
  // and the screen shows the turn is over (task P10.SS1.SH1.T162).
  const readers: ScreenReaders | undefined =
    o.readScreen === undefined
      ? undefined
      : { readScreen: o.readScreen, readPaint: o.readPaint };
  const behind =
    terminal !== undefined && state === "working" && readers !== undefined
      ? await waitsOnlyOnShell(
          terminal.address,
          readers,
          tracker,
          o.shellOnlyAtOnce === true,
        )
      : { seen: false, confirmed: false, typed: false };
  const shellOnly = behind.confirmed;
  // Stopped on an error and back at its prompt (task P30.SS2.SH4.T4): the core never calls it idle.
  const error =
    terminal !== undefined && state === "error" && readers !== undefined
      ? await lookAfterError(terminal, readers)
      : { free: false, typed: false };
  const idle = state === "idle" || shellOnly || error.free;
  // Working means a turn was seen in progress; a prompt behind a shell, confirmed or not, is not one.
  const live = terminal !== undefined && state !== "exited" && !behind.seen;
  const reports = existsSync(ledgerPath(root, o))
    ? readLedger(ledgerPath(root, o)).records.filter(
        (r) => r.kind === REPORT_KIND && r.actor === `cmd-${task}`,
      )
    : [];
  // Completed: delivered, then the Commander went idle after working, or reported.
  for (const m of all) {
    if (m.request === "") continue;
    const r = receipts.get(m.request);
    if (r?.delivered === undefined || r.completed !== undefined) continue;
    if (r.place?.there !== undefined) continue; // that machine says when it is completed
    if (live && !idle) tracker.working.add(m.request);
    const reported = reports.some((x) => x.ts > (r.delivered as string));
    const settled =
      idle &&
      // A turn that ended on an error may do so again: the next message then waits its time.
      ((tracker.working.has(m.request) && !error.free) ||
        now - Date.parse(r.delivered) >= (o.settleMs ?? COMPLETE_SETTLE_MS));
    if (!reported && !settled) continue;
    await recordReceipt(
      root,
      INBOX_COMPLETED,
      task,
      m,
      { by: reported ? "report" : "idle" },
      o,
    );
    tracker.working.delete(m.request);
    completed.push(m.num);
  }
  // Delivered: only the oldest accepted message, only while idle, never one already claimed.
  if (terminal === undefined || !idle || awayOf(terminal.address) !== undefined)
    return {
      delivered,
      completed,
      ...(behind.typed || error.typed ? { held: true } : {}),
    };
  const next = pending.find(
    (m) =>
      m.request !== "" &&
      receipts.get(m.request)?.delivered === undefined &&
      receipts.get(m.request)?.place?.there === undefined &&
      !isClaimed(root, task, m.num, o),
  );
  if (next === undefined) return { delivered, completed };
  // Look once more just before typing: the shell ending starts a new turn, and the core submits
  // somebody's typed text together with the message.
  if (readers !== undefined && error.free) {
    const again = await lookAfterError(terminal, readers);
    if (!again.free)
      return { delivered, completed, ...(again.typed ? { held: true } : {}) };
  } else if (readers !== undefined) {
    const again = await lookAtPrompt(terminal.address, readers);
    if (again.typed || (shellOnly && !again.waits)) {
      tracker.shellOnly?.delete(terminal.address);
      return { delivered, completed, ...(again.typed ? { held: true } : {}) };
    }
  }
  // Wait for earlier deliveries to be completed before typing the next one.
  const open = all.some(
    (m) =>
      m.request !== "" &&
      receipts.get(m.request)?.delivered !== undefined &&
      receipts.get(m.request)?.completed === undefined &&
      receipts.get(m.request)?.place?.there === undefined &&
      !completed.includes(m.num),
  );
  if (open) return { delivered, completed };
  if (!claimMessage(root, task, next.num, next.request, o))
    return { delivered, completed };
  try {
    await send(
      terminal.address,
      messageForAgent(task, next.num, next.line, next.from),
      terminal.status?.state === "idle",
    );
  } catch (e) {
    // The core typed nothing because the agent had just started to work: the message is unread as before. Any other
    // failure leaves it open whether it was typed, so the claim stays.
    const kind = (e as { kind?: unknown }).kind;
    if (kind !== "status_mismatch" && kind !== "held_back") throw e;
    unlinkSync(claimPath(root, task, next.num, o));
    return { delivered, completed };
  }
  await recordReceipt(
    root,
    INBOX_DELIVERED,
    task,
    next,
    shellOnly ? { behindShell: true } : error.free ? { afterError: true } : {},
    o,
  );
  tracker.working.delete(next.request);
  delivered.push(next.num);
  return { delivered, completed };
}

/** The machine a terminal's address names (`rog/t7`), or undefined for one of this machine's own. */
export function awayOf(address: string): string | undefined {
  const cut = address.lastIndexOf("/");
  return cut < 0 ? undefined : address.slice(0, cut);
}

/** Move a message's file to `handled/` when it is still pending: its agent acknowledged it on another machine. */
export async function settleHandled(
  root: string,
  task: string,
  num: number,
  o: InboxOptions = {},
): Promise<void> {
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const name = `${formatNumber(num)}${MESSAGE_SUFFIX}`;
  await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    if (!existsSync(joinPath(p, dir, name))) return;
    mkdirSync(joinPath(p, dir, HANDLED_DIR), { recursive: true });
    renameSync(joinPath(p, dir, name), joinPath(p, dir, HANDLED_DIR, name));
  });
}

/** Every task that has an inbox folder here. */
export function inboxTasks(root: string, o: InboxOptions = {}): string[] {
  const p = { platform: plat(o), home: o.home };
  const dir = joinPath(
    p,
    normalizePath(root, p),
    SILO_DIR,
    "ledger",
    INBOX_DIR,
  );
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

export interface AckResult {
  num: number;
  /** True when the file moved to handled/ on this call; false when it was already there. */
  moved: boolean;
  /** The message file, in the folder it is in now. */
  file: string;
}

/**
 * Acknowledge one message: move it from the inbox to the task's `handled/` folder under the
 * inbox's ledger lock, and ledger `inbox.completed` unless the watcher already did (an agent
 * can read and acknowledge a message before it is typed to it, and then no delivery follows to
 * complete it). A message that is already handled is a no-op; a number that is in neither
 * folder is an error.
 */
export async function ackInbox(
  root: string,
  task: string,
  num: number,
  o: InboxOptions = {},
): Promise<AckResult> {
  checkInboxTask(task);
  if (!Number.isInteger(num) || num < 1)
    throw new InboxError(`invalid message number "${num}"`);
  requireSilo(root, o);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const acked = await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    const name = `${formatNumber(num)}${MESSAGE_SUFFIX}`;
    const pending = joinPath(p, dir, name);
    const handledDir = joinPath(p, dir, HANDLED_DIR);
    const handled = joinPath(p, handledDir, name);
    if (existsSync(pending)) {
      mkdirSync(handledDir, { recursive: true });
      renameSync(pending, handled);
      return { num, moved: true, file: handled };
    }
    if (existsSync(handled)) return { num, moved: false, file: handled };
    throw new InboxError(
      `no message ${formatNumber(num)} in the inbox for ${task}`,
    );
  });
  if (acked.moved) {
    const { request } = parseMessageHeader(readFileSync(acked.file, "utf8"));
    if (
      request !== "" &&
      readReceipts(root, o).get(request)?.completed === undefined
    )
      await appendEvent(
        root,
        {
          kind: INBOX_COMPLETED,
          actor: `${BERTH_PREFIX}${task}`,
          data: { task, num, request, by: "ack" },
        },
        o,
      );
  }
  return acked;
}

// ---------------------------------------------------------------------------
// Queue control: cancel, move, now (plan task P18.SS1.SH1.T2)

/** Messages that can still be controlled: pending, tracked, never claimed or delivered. */
type Queued = InboxMessage & {
  order: number;
  from: string;
  now: boolean;
  sent: string;
  origin: string;
};

/** Put `m` at the 1-based `place` of the waiting messages `all`: their delivery keys are handed out again in the new order. */
function placeAt(all: Queued[], m: Queued, place: number): Queued[] {
  const keys = all.map((x) => x.order); // sorted ascending
  const rest = all.filter((x) => x.num !== m.num);
  const seq = [...rest.slice(0, place - 1), m, ...rest.slice(place - 1)];
  seq.forEach((x, i) => {
    const key = keys[i] as number;
    if (x.order !== key)
      writeAtomic(x.file, withOrder(readFileSync(x.file, "utf8"), key));
  });
  return seq;
}

export function queued(root: string, task: string, o: InboxOptions): Queued[] {
  const receipts = readReceipts(root, o);
  return listQueue(root, task, o).filter(
    (m) =>
      m.request !== "" &&
      receipts.get(m.request)?.delivered === undefined &&
      receipts.get(m.request)?.place?.there === undefined &&
      !isClaimed(root, task, m.num, o),
  );
}

function queuedOne(
  root: string,
  task: string,
  num: number,
  o: InboxOptions,
  verb: string,
): { m: Queued; all: Queued[] } {
  const all = queued(root, task, o);
  const m = all.find((x) => x.num === num);
  if (m === undefined) {
    const h = inboxView(root, task, o).find((x) => x.num === num);
    if (h === undefined)
      throw new InboxError(
        `no message ${formatNumber(num)} in the inbox for ${task}`,
      );
    throw new InboxError(
      `cannot ${verb} message ${formatNumber(num)}: it is already ${h.state === "accepted" ? "being delivered" : h.state}`,
    );
  }
  return { m, all };
}

/**
 * Cancel an accepted message that has not been delivered: it claims the message first (the same
 * exclusive create the watcher uses, so a delivery and a cancel never both win), moves the file to
 * `handled/` and ledgers `inbox.cancelled`. A delivered, completed or already cancelled message is refused.
 */
export async function cancelInbox(
  root: string,
  task: string,
  num: number,
  o: InboxOptions & { from?: string } = {},
): Promise<{ num: number; request: string }> {
  checkInboxTask(task);
  requireSilo(root, o);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const m = await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    const { m } = queuedOne(root, task, num, o, "cancel");
    if (!claimMessage(root, task, m.num, m.request, o))
      throw new InboxError(
        `cannot cancel message ${formatNumber(num)}: it is being delivered`,
      );
    const handledDir = joinPath(p, dir, HANDLED_DIR);
    mkdirSync(handledDir, { recursive: true });
    renameSync(
      m.file,
      joinPath(p, handledDir, `${formatNumber(m.num)}${MESSAGE_SUFFIX}`),
    );
    return m;
  });
  await appendEvent(
    root,
    {
      kind: INBOX_CANCELLED,
      actor: o.from ?? "supervisor",
      data: { task, num: m.num, request: m.request },
    },
    o,
  );
  return { num: m.num, request: m.request };
}

/**
 * Change a message's place among the undelivered ones: `to` is a 1-based place, "first" or "last".
 * The queue's delivery keys are handed out again in the new order (the message number never changes),
 * written as an `order:` header, and `inbox.moved` is ledgered. Returns the queue's numbers in the new order.
 */
export async function moveInbox(
  root: string,
  task: string,
  num: number,
  to: number | "first" | "last",
  o: InboxOptions & { from?: string } = {},
): Promise<{ num: number; place: number; order: number[]; request: string }> {
  checkInboxTask(task);
  requireSilo(root, o);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const r = await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    const { m, all } = queuedOne(root, task, num, o, "move");
    const place =
      to === "first"
        ? 1
        : to === "last"
          ? all.length
          : Math.min(to, all.length);
    if (typeof to === "number" && (!Number.isInteger(to) || to < 1))
      throw new InboxError(`invalid place "${to}"`);
    const seq = placeAt(all, m, place);
    return { place, order: seq.map((x) => x.num), request: m.request };
  });
  await appendEvent(
    root,
    {
      kind: INBOX_MOVED,
      actor: o.from ?? "supervisor",
      data: { task, num, request: r.request, place: r.place },
    },
    o,
  );
  return { num, ...r };
}

/** What `now` needs of the Commander's terminal. */
export interface NowTerminal {
  address: string;
  /** True when the terminal reports idle; an idle one is not interrupted. */
  idle: boolean;
  interrupt(): Promise<{ outcome: string }>;
  send(text: string): Promise<void>;
}

/**
 * Interrupt the Commander and deliver one accepted message at once. The message goes to the front of the
 * queue first (so if the interrupt fails the watcher still delivers it next); a busy Commander is
 * interrupted and, only once it has stopped, the message is claimed, typed and ledgered as delivered
 * (`now: true`). A Commander that does not stop leaves the message accepted at the front.
 */
export async function nowInbox(
  root: string,
  task: string,
  num: number,
  terminal: NowTerminal,
  o: InboxOptions & { from?: string } = {},
): Promise<{ num: number; interrupted: boolean }> {
  await moveInbox(root, task, num, "first", o);
  let interrupted = false;
  if (!terminal.idle) {
    const r = await terminal.interrupt();
    interrupted = true;
    if (r.outcome === "still_working")
      throw new InboxError(
        `the agent did not stop; message ${formatNumber(num)} is first in the queue and is delivered when the agent is idle`,
      );
  }
  const { m } = queuedOne(root, task, num, o, "send");
  if (!claimMessage(root, task, m.num, m.request, o))
    throw new InboxError(
      `message ${formatNumber(num)} was delivered by the watcher meanwhile`,
    );
  const head = parseMessageHeader(readFileSync(m.file, "utf8"));
  try {
    await terminal.send(messageForAgent(task, m.num, m.line, head.from));
  } catch (e) {
    if ((e as { kind?: unknown }).kind !== "held_back") throw e;
    unlinkSync(claimPath(root, task, m.num, o));
    throw new InboxError(
      `${(e as Error).message}; message ${formatNumber(num)} stays accepted`,
    );
  }
  await recordReceipt(
    root,
    INBOX_DELIVERED,
    task,
    m,
    { now: true, interrupted },
    o,
  );
  return { num, interrupted };
}

// ---------------------------------------------------------------------------
// Command line

export const INBOX_USAGE = [
  "Usage: fleetctl inbox send <task> <line> [--from <sender>] [--request <id>] [--now] [--root <path>]",
  "       fleetctl inbox list [<task>] [--json] [--all] [--root <path>]",
  "       fleetctl inbox ack [<task>] <number> [--root <path>]",
  "       fleetctl inbox cancel [<task>] <number> [--root <path>]",
  "       fleetctl inbox move <task> <number> <place|first|last> [--root <path>]",
  "       fleetctl inbox now <task> <number> [--root <path>]",
];

/** One command's usage line, standing alone. */
function usageLine(index: number): string {
  return (INBOX_USAGE[index] as string).replace(/^(Usage:)?\s*/, "Usage: ");
}

/** A connection to herdr-core, enough to find a terminal and type into it. */
export interface InboxCore {
  client: Pick<HcClient, "call">;
  /** A terminal's painted screen (`readPaint`); without it text at a prompt cannot be told from a suggestion. */
  paint?: (address: string) => Promise<string>;
  close(): void;
}

export interface InboxCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  home?: string;
  platform?: Platform;
  /** The environment a proof window is told by (tests); this program's own by default. */
  env?: Record<string, string | undefined>;
  /** How `send` reaches herdr-core to tell the agent; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
  /** How another machine's inbox is reached (src/inbox-carry.ts); tests pass a stand-in. */
  carry?: CarryCall;
  /** The fleet home `inbox take` finds the project in; default this machine's. */
  fleetHome?: string;
  /** Mirror folder for ledger appends (tests pass null to skip mirroring). */
  mirrorDir?: string | null;
  /** Machine name recorded on held decisions created by repeat-nudge refusals (tests). */
  machine?: string;
}

export async function defaultCore(): Promise<InboxCore> {
  const session = await connectHc();
  const client = createHcClient(session);
  await client.hello();
  return { client, paint: readPaint, close: () => session.close() };
}

/** The Commander among a Task's terminals: one with its agent inside before one that lost it. */
export function commanderAmong(
  terminals: readonly Terminal[],
): Terminal | undefined {
  const live = terminals.filter((t) => t.state !== "finished");
  return live.find((t) => !agentMissing(t)) ?? live[0];
}

/** Why a message waits at a prompt somebody typed at (task P30.SS1.SH1.T39). */
const TYPED_WORDS =
  "text is typed at its prompt, so the message waits until that is sent or cleared";

/** Why a message waits for an agent that stopped on an error (task P30.SS2.SH4.T4). */
const ERROR_WORDS =
  "the agent stopped on an error and is not at a free prompt (a sign-in, a usage limit, a question, or it tries again), so the message waits until it is";

const readersOf = (c: InboxCore): ScreenReaders => ({
  readScreen: async (address) =>
    (await createTerminalOps(c.client as HcClient).read(address)).text,
  readPaint: c.paint,
});

/** What to say of a Commander whose terminal holds only a shell (task P30.SS1.SH1.T25). */
function missingWords(task: string, address: string): string {
  return `the agent for ${task} stopped responding (${address} holds only a shell)`;
}

/** Whose words the typed text of a message are, for the send's check (src/herdr/held.ts). */
export const typedFor = (text: string): "program" | "person" =>
  /^Message \d+ from the (?:admiral|owner)\b/i.test(text)
    ? "person"
    : "program";

/** The text typed into an agent for message `num`: the message itself and how to clear it. */
export function messageForAgent(
  task: string,
  num: number,
  line: string,
  from = "supervisor",
): string {
  return `Message ${formatNumber(num)} from ${from === "supervisor" ? "the supervisor" : `the ${from}`}: ${typedText(line)} (when it is handled, run: fleetctl inbox ack ${task} ${num})`;
}

/**
 * Tell the running agent (the Commander, never a Fighter in its berth) of `task` in the
 * repository at `repo` about message `num`: the same step the watcher takes (see `inboxPass`). The
 * text is typed only while the agent is idle, once (the message is claimed first); a working or
 * blocked agent leaves the message accepted and the watcher delivers it when the agent goes idle.
 * An agent on another machine gets it through that machine's own inbox (task P30.SS1.SH1.T85), unless `carry` is null:
 * a message that came from another machine goes no further. Returns what to say after "sent NNNN".
 */
export async function tellAgent(
  repo: string,
  task: string,
  num: number,
  _line: string,
  core: () => Promise<InboxCore>,
  platform: Platform,
  _from = "supervisor",
  now = false,
  carry?: CarryCall | null,
): Promise<string> {
  const later = "so it reads the message when it next checks its inbox";
  const nextStep = inboxHookInstalled(
    joinPath(
      { platform },
      berthRootOf(repo, platform),
      `${BERTH_PREFIX}${task}`,
    ),
  );
  let spacedock: string;
  try {
    spacedock = spacedockNameOf(
      loadCharter(repo, { platform }).charter,
      repo,
      platform,
    );
  } catch (e) {
    return `could not tell the agent (${e instanceof Error ? e.message : String(e)}), ${later}`;
  }
  let c: InboxCore | undefined;
  try {
    c = await core();
    const { terminals, machines } = await c.client.call("terminal.list", {
      labels: {
        [LABEL_TASK]: task,
        [LABEL_SPACEDOCK]: spacedock,
        [LABEL_ROLE]: "commander",
      },
    });
    const agent = commanderAmong(terminals);
    if (carry !== null) {
      const { carriedWords, placeOfAgent } = await import("./inbox-carry.ts");
      const o = { platform };
      const at = placeOfAgent(repo, task, agent, machines ?? [], o);
      if (at !== undefined)
        return await carriedWords(repo, task, num, at, {
          ...o,
          spacedock,
          ...(carry === undefined ? {} : { call: carry }),
        });
    }
    if (agent === undefined)
      return `no running agent for task ${task} here, ${later}`;
    if (agentMissing(agent))
      return `${missingWords(task, agent.address)}, so the message waits until it is resumed: the watcher does that while the task is open, or run fleetctl resume ${task} (accepted)`;
    const ops = createTerminalOps(c.client as HcClient);
    const r = await inboxPass(
      repo,
      task,
      agent,
      async (address, text, guard) => {
        await ops.send(address, text, {
          ...(guard ? { if: "idle" as const } : {}),
          guard: typedFor(text),
        });
      },
      newInboxTracker(),
      {
        platform,
        // With --now, one screen showing the agent at its prompt behind a background shell is
        // enough; without it the watcher waits for two passes in a row (task P10.SS1.SH1.T162).
        ...readersOf(c),
        shellOnlyAtOnce: now,
      },
    );
    if (r.delivered.includes(num)) return `told the agent in ${agent.address}`;
    if (nextStep && agentState(agent) === "working")
      return "the agent is mid-turn and gets it at its next step (accepted)";
    if (r.held) return `${TYPED_WORDS} (accepted)`;
    if (agentState(agent) === "error") return `${ERROR_WORDS} (accepted)`;
    return now
      ? `the agent is mid-turn, so the watcher delivers it at its next prompt, a background shell or not (accepted)`
      : `the agent is busy, so the watcher delivers it when the agent is idle or at its prompt behind a background shell (accepted)`;
  } catch (e) {
    return `could not tell the agent (${e instanceof Error ? e.message : String(e)}), ${later}`;
  } finally {
    c?.close();
  }
}

/** Find the task's Commander terminal and run `nowInbox` on it. */
export async function nowViaCore(
  repo: string,
  task: string,
  num: number,
  core: () => Promise<InboxCore>,
  platform: Platform,
  opts: InboxOptions,
): Promise<{ num: number; interrupted: boolean }> {
  let c: InboxCore | undefined;
  try {
    let agent: Awaited<ReturnType<InboxCore["client"]["call"]>> extends never
      ? never
      : { address: string; state: string; status?: { state?: string } | null };
    try {
      const spacedock = spacedockNameOf(
        loadCharter(repo, { platform }).charter,
        repo,
        platform,
      );
      c = await core();
      const { terminals } = await c.client.call("terminal.list", {
        labels: {
          [LABEL_TASK]: task,
          [LABEL_SPACEDOCK]: spacedock,
          [LABEL_ROLE]: "commander",
        },
      });
      const found = commanderAmong(terminals);
      if (found === undefined)
        throw new InboxError(
          `no running agent for task ${task} here; the message stays accepted`,
        );
      if (agentMissing(found))
        throw new InboxError(
          `${missingWords(task, found.address)}; the message stays accepted until it is resumed (fleetctl resume ${task})`,
        );
      agent = found as typeof agent;
    } catch (e) {
      if (e instanceof InboxError) throw e;
      throw new InboxError(
        `could not reach the agent (${e instanceof Error ? e.message : String(e)}); the message stays accepted`,
      );
    }
    const ops = createTerminalOps(c.client as HcClient);
    // An agent at its prompt behind a background shell is not interrupted: the stop key there could
    // reach the shell, and there is no turn to stop (task P10.SS1.SH1.T162).
    const state = agentState(agent as never);
    const look = await lookAtPrompt(agent.address, readersOf(c));
    if (look.typed) throw new InboxError(`${TYPED_WORDS}; it stays accepted`);
    const behindShell = state === "working" && look.waits;
    // One that stopped on an error has no turn to stop either, and may sit at a sign-in.
    const stopped = state === "error";
    if (stopped && !(await lookAfterError(agent as never, readersOf(c))).free)
      throw new InboxError(`${ERROR_WORDS}; it stays accepted`);
    return await nowInbox(
      repo,
      task,
      num,
      {
        address: agent.address,
        idle: state === "idle" || behindShell || stopped,
        interrupt: () => ops.interrupt(agent.address, 10),
        send: async (text) => {
          await ops.send(agent.address, text, { guard: typedFor(text) });
        },
      },
      opts,
    );
  } finally {
    c?.close();
  }
}

/** Whether the agent was given the message: handed over or typed for sure, or acknowledged by it. */
function wasRead(m: InboxView): boolean {
  return (
    m.state !== "cancelled" &&
    (m.handled || (m.deliveredAt !== null && !m.doubtful))
  );
}

function ago(at: string): string {
  const min = Math.floor((Date.now() - Date.parse(at)) / 60_000);
  if (Number.isNaN(min)) return "at an unknown time";
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  return min < 48 * 60
    ? `${Math.floor(min / 60)} h ${min % 60} min ago`
    : `${Math.floor(min / 1440)} days ago`;
}

/** Whether the agent has read the message, in plain words, with the age. */
function readWords(m: InboxView): string {
  if (m.state === "cancelled") return `cancelled ${ago(m.cancelledAt ?? "")}`;
  if (wasRead(m)) {
    const at = m.deliveredAt ?? m.completedAt;
    const read = at === null ? "read" : `read ${ago(at)}`;
    return m.handled ? `${read}, handled` : read;
  }
  if (m.place?.why !== undefined)
    return `NOT SENT yet, waits here for ${m.place.machine}, written ${ago(m.sent)}`;
  const sent = `sent ${ago(m.sent)}`;
  if (m.state === "untracked") return `not known if read, ${sent}`;
  return m.doubtful
    ? `may not have reached the agent, ${sent}`
    : `not read yet, ${sent}`;
}

function parseInboxArgs(rest: string[]): {
  positional: string[];
  root: string;
  json: boolean;
  all: boolean;
  now: boolean;
  from?: string;
  request?: string;
} {
  const positional: string[] = [];
  let root = ".";
  let json = false;
  let all = false;
  let now = false;
  let from: string | undefined;
  let request: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--root") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new InboxError("--root needs a value");
      root = v;
    } else if (a.startsWith("--root=")) root = a.slice(7);
    else if (a === "--json") json = true;
    else if (a === "--all") all = true;
    else if (a === "--now") now = true;
    else if (a === "--from") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new InboxError("--from needs a value");
      from = v;
    } else if (a.startsWith("--from=")) from = a.slice(7);
    else if (a === "--request") {
      const v = rest[++i];
      if (v === undefined || !/^\w[\w@.:-]*$/.test(v))
        throw new InboxError("--request needs an id of one word");
      request = v;
    } else if (a.startsWith("--")) throw new InboxError(`unknown option ${a}`);
    else positional.push(a);
  }
  return {
    positional,
    root,
    json,
    all,
    now,
    ...(from === undefined ? {} : { from }),
    ...(request === undefined ? {} : { request }),
  };
}

function checkInboxFrom(from: string): string {
  const trimmed = from.trim();
  if (trimmed === "") throw new InboxError("--from must not be empty");
  if (/[\r\n]/.test(from)) throw new InboxError("--from must be a single line");
  return trimmed;
}

function parseMessageNumber(s: string): number {
  if (!/^\d+$/.test(s) || Number(s) < 1)
    throw new InboxError(`invalid message number "${s}"`);
  return Number(s);
}

/** Run one `inbox` command; returns the exit code. */
export async function runInboxCommand(
  args: string[],
  o: InboxCommandOptions,
): Promise<number> {
  const verb = args[0];
  // Run by the agent's own program after each step (task P30.SS1.SH1.T83).
  if (verb === "hook") return runInboxHookCommand(args.slice(1), o);
  // Run by another machine's fleetctl, which carries its messages for an agent here (task P30.SS1.SH1.T85).
  if (verb === "take") {
    const { runTakeCommand } = await import("./inbox-carry.ts");
    return runTakeCommand(args.slice(1), o);
  }
  const usageIndex = ["send", "list", "ack", "cancel", "move", "now"].indexOf(
    verb ?? "",
  );
  if (usageIndex === -1) {
    for (const l of INBOX_USAGE) o.err(l);
    return 1;
  }
  try {
    const {
      positional,
      root,
      json,
      all,
      now: sendNow,
      from: rawFrom,
      request,
    } = parseInboxArgs(args.slice(1));
    if (request !== undefined && verb !== "send")
      throw new InboxError("--request is only valid for inbox send");
    if (rawFrom !== undefined && verb !== "send")
      throw new InboxError("--from is only valid for inbox send");
    if (sendNow && verb !== "send")
      throw new InboxError("--now is only valid for inbox send");
    const want = verb === "list" ? 1 : verb === "move" ? 3 : 2;
    // `list`, `ack <number>` and `cancel <number>` with no task mean the copy's own task.
    const noTask =
      (verb === "list" && positional.length === 0) ||
      ((verb === "ack" || verb === "cancel") &&
        positional.length === 1 &&
        /^\d+$/.test(positional[0] as string));
    if (!noTask && positional.length !== want)
      throw new InboxError(usageLine(usageIndex));
    const platform = o.platform ?? (process.platform as Platform);
    const opts: InboxOptions = { platform, home: o.home };
    const { repo, ownTask } = inboxHome(root, opts);
    if (noTask) {
      if (ownTask === undefined)
        throw new InboxError(
          `name the task: ${root} is not a task's isolated copy. ${usageLine(usageIndex)}`,
        );
      positional.unshift(ownTask);
    }
    const task = positional[0] as string;
    if (verb === "send") {
      const line = positional[1] as string;
      const from =
        rawFrom === undefined
          ? "supervisor"
          : ownerSpeaker(checkInboxFrom(rawFrom), repo, o.env);
      checkInboxTask(task);
      checkInboxLine(line);
      requireSilo(repo, opts);
      const core = o.core ?? defaultCore;
      const firstMate = isFirstMateSender(from);
      const fingerprint = firstMate
        ? await readStopFingerprint(repo, task, core, opts)
        : null;
      if (firstMate && fingerprint !== null) {
        const prev = readLastNudge(repo, task, opts);
        if (
          prev !== null &&
          // Only an identical line is a repeat: a message with new content is always delivered.
          sameNudgeText(prev.line, line) &&
          sameStopFingerprint(fingerprint, prev.fingerprint) &&
          !ownerAnsweredStop(repo, task, fingerprint, prev.at, opts)
        ) {
          const refused = await refuseRepeatNudge(
            repo,
            { task, line, prev, fingerprint },
            {
              ...opts,
              ...(o.mirrorDir === undefined ? {} : { mirrorDir: o.mirrorDir }),
              ...(o.machine === undefined ? {} : { machine: o.machine }),
            },
          );
          if (refused.decisionId !== undefined) {
            o.err(
              `fleetctl inbox send: refused repeat nudge for ${task}: Commander stopped the same way as last nudge; held decision ${refused.decisionId} for the owner (recorded supervisor.left_for_owner ${refused.eventId})`,
            );
          } else {
            o.err(
              `fleetctl inbox send: refused repeat nudge for ${task}: Commander stopped the same way as last nudge (recorded supervisor.left_for_owner ${refused.eventId}; could not hold decision: ${refused.holdError})`,
            );
          }
          if (refused.mirrorError) {
            o.err(
              `fleetctl inbox send: mirror not updated: ${refused.mirrorError}`,
            );
          }
          return 1;
        }
      }
      const r = await sendInbox(repo, task, line, {
        ...opts,
        from,
        ...(request === undefined ? {} : { request }),
        ahead: sendNow,
      });
      // Sent before under this request: nothing is moved or typed a second time. One that still waits here for another
      // machine is tried again instead, and never called sent before that machine has it.
      const waits =
        r.again &&
        inboxView(repo, task, opts).find((m) => m.num === r.num)?.place?.why !==
          undefined;
      if (r.again && !waits) {
        o.out(`sent ${formatNumber(r.num)}; it was already there`);
        return 0;
      }
      if (firstMate && fingerprint !== null && !r.again) {
        await writeLastNudge(
          repo,
          task,
          {
            task,
            at: new Date().toISOString(),
            num: r.num,
            line,
            from,
            fingerprint,
          },
          opts,
        );
      }
      const told = await tellAgent(
        repo,
        task,
        r.num,
        line,
        core,
        platform,
        from,
        sendNow,
        o.carry,
      );
      // A message its agent's machine has not taken is not called sent.
      o.out(
        told.startsWith("NOT SENT")
          ? `${told} (message ${formatNumber(r.num)})`
          : `sent ${formatNumber(r.num)}; ${told}`,
      );
      return 0;
    }
    if (verb === "list") {
      const msgs = inboxView(repo, task, opts).filter((m) => all || !m.handled);
      if (json) {
        o.out(
          JSON.stringify(
            msgs.map((m) => ({
              num: m.num,
              request: m.request,
              from: m.from,
              sent: m.sent,
              line: m.line,
              handled: m.handled,
              state: m.state,
              acceptedAt: m.acceptedAt,
              deliveredAt: m.deliveredAt,
              completedAt: m.completedAt,
              read: wasRead(m),
              ...(m.place === null
                ? {}
                : {
                    machine: m.place.machine,
                    there: m.place.there ?? null,
                    notSent: m.place.why ?? null,
                  }),
            })),
            null,
            2,
          ),
        );
        return 0;
      }
      if (msgs.length === 0) o.out("no messages");
      else
        for (const m of msgs)
          o.out(
            `${formatNumber(m.num)}  ${readWords(m)}${m.place?.there === undefined ? "" : ` (on ${m.place.machine}, as ${formatNumber(m.place.there)})`}  ${m.line}`,
          );
      return 0;
    }
    const num = parseMessageNumber(positional[1] as string);
    const place = inboxView(repo, task, opts).find((m) => m.num === num)?.place;
    if (verb !== "ack" && place?.there !== undefined) {
      if (verb === "move")
        throw new InboxError(
          `message ${formatNumber(num)} is in the inbox on ${place.machine}, so its place cannot be changed from here`,
        );
      const { controlCarried } = await import("./inbox-carry.ts");
      o.out(
        await controlCarried(repo, task, num, verb as "cancel" | "now", {
          ...opts,
          ...(o.carry === undefined ? {} : { call: o.carry }),
        }),
      );
      return 0;
    }
    if (verb === "cancel") {
      await cancelInbox(repo, task, num, opts);
      o.out(`cancelled ${formatNumber(num)}`);
      return 0;
    }
    if (verb === "move") {
      const w = positional[2] as string;
      if (w !== "first" && w !== "last" && !/^[1-9]\d*$/.test(w))
        throw new InboxError(
          `invalid place "${w}" (use a number, first or last)`,
        );
      const r = await moveInbox(
        repo,
        task,
        num,
        w === "first" || w === "last" ? w : Number(w),
        opts,
      );
      o.out(
        `moved ${formatNumber(num)} to place ${r.place}; order: ${r.order.map(formatNumber).join(" ")}`,
      );
      return 0;
    }
    if (verb === "now") {
      const r = await nowViaCore(
        repo,
        task,
        num,
        o.core ?? defaultCore,
        platform,
        opts,
      );
      o.out(
        `delivered ${formatNumber(num)} now${r.interrupted ? " (the agent was interrupted)" : ""}`,
      );
      return 0;
    }
    const r = await ackInbox(repo, task, num, opts);
    o.out(
      r.moved
        ? `handled ${formatNumber(num)}`
        : `already handled ${formatNumber(num)}`,
    );
    return 0;
  } catch (e) {
    if (e instanceof InboxError || e instanceof LedgerError) {
      o.err(`fleetctl inbox ${verb}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
