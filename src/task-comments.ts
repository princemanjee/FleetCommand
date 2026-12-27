// A card's comments (task P21.SS2.SH1.T2): the Task's notes, its agent's reports, and its dispatches, acceptances
// and rejections, oldest first. Everything is read from where it already stands (the plan and the ledger); nothing
// here rewrites a note. A comment by the owner goes to the Task's agent through the steering inbox, and the ledger's
// `inbox.accepted` record names the note it came from, so the comment shows that message's receipts.
import { existsSync } from "node:fs";
import { agentMissing } from "./adapters.ts";
import { BERTH_PREFIX } from "./berth.ts";
import { loadCharter } from "./charter.ts";
import {
  DISPATCH_EVENT,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import { sameMachine } from "./dispatch-template.ts";
import { thisSector } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { asleepOf } from "./idle-sleep.ts";
import {
  commanderAmong,
  commentRequest,
  formatNumber,
  INBOX_ACCEPTED,
  type InboxCore,
  type InboxOptions,
  listInbox,
  type MessageState,
  readReceipts,
  sendInbox,
  stateOf,
  typedText,
} from "./inbox.ts";
import {
  appendEvent,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { LESSON_PROPOSED_KIND } from "./lessons.ts";
import { inputsHere } from "./owner-inputs.ts";
import type { Platform } from "./paths.ts";
import type { PlanItem, TaskNote } from "./plan-store.ts";
import { MAX_LINE, REPORT_KIND } from "./report.ts";

/** Ledger kinds of the owner's or supervisor's word on finished work. */
export const TASK_ACCEPTED = "task.accepted";
export const TASK_REJECTED = "task.rejected";
/** An owner's comment no agent was there to take: the Task, the note's time and why. */
export const COMMENT_NOT_SENT = "comment.not_sent";

/** A note signed as the owner after its terminal, or the owner input it holds, said so: the Task and the note's time. */
export const COMMENT_SIGNED = "comment.signed";

export type CommentKind = "owner" | "agent" | "system";

export interface TaskComment {
  /** When it was written (ISO 8601). */
  ts: string;
  kind: CommentKind;
  by: string;
  text: string;
  /** Where it is kept: a note in the plan, or the record it was read from. */
  source: "note" | "report" | "dispatch" | "accept" | "reject";
  /** A report's state (working, done, ...). */
  state?: string;
  /** The inbox message an owner's comment was sent as; absent when it was sent to nobody. */
  receipt?: {
    num: number;
    state: MessageState;
    acceptedAt: string | null;
    deliveredAt: string | null;
    completedAt: string | null;
    /** Why it cannot be delivered now, for one still accepted (`markStuck`). */
    stuck?: string;
  };
  /** Why an owner's comment was not sent to the agent. */
  notSent?: string;
  /** An old note by `admiral` that nothing shows to be the owner's: the First Mate's notes were kept under that name too. */
  unsure?: true;
}

/** Who a comment that is `unsure` is by, as far as is known. */
export const UNSURE_NAME = "Fleet Admiral or First Mate";

const OWNER_NAMES = new Set(["admiral", "ty", "fleet-admiral", "owner"]);
const SYSTEM_NAMES = new Set(["system", "fleetctl", "watcher"]);

/** The kind of a comment, from the name that wrote it. */
export function commentKind(by: string): CommentKind {
  const name = by.trim().toLowerCase();
  if (OWNER_NAMES.has(name)) return "owner";
  return SYSTEM_NAMES.has(name) ? "system" : "agent";
}

/** Names nobody else may sign with, besides the owner's and the system's: how cards and pages name them, and who leads. */
const LEAD_NAMES = new Set([
  "admiral",
  "fleetadmiral",
  "viceadmiral",
  "fleetcommand",
  "firstmate",
  "orchestrator",
  "supervisor",
]);

/** Whether an agent may never sign as `by`, however it is spaced or written ("Fleet Admiral", " SYSTEM "). */
export function reservedName(by: string): boolean {
  const name = by
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return name === "" || commentKind(name) !== "agent" || LEAD_NAMES.has(name);
}

/** A dispatch record and the note `task delegate` adds for it are this close together. */
const SAME_DISPATCH_MS = 5 * 60_000;
/** A rejection's record and the lesson proposed from it are this close together. */
const SAME_REJECT_MS = 60_000;

const near = (a: string, b: string, ms: number) =>
  Math.abs(Date.parse(a) - Date.parse(b)) <= ms;

function records(root: string, o: InboxOptions): LedgerRecord[] {
  const file = ledgerPath(root, o);
  return existsSync(file) ? readLedger(file).records : [];
}

/** Every comment of `item`, oldest first. */
export function taskComments(
  root: string,
  item: PlanItem,
  o: InboxOptions = {},
): TaskComment[] {
  const all = records(root, o);
  const list = commentsFrom(root, item, all, o, true);
  markUnsure(root, item.id, list, all, o);
  return list;
}

/** An owner input and the note it became are written this close together. */
const SAME_INPUT_MS = 2 * 60_000;

/** Mark each note by `admiral` that no record and no owner input shows to be the owner's own. */
function markUnsure(
  root: string,
  id: string,
  list: TaskComment[],
  all: readonly LedgerRecord[],
  o: InboxOptions,
): void {
  const signed = new Set(
    all
      .filter(
        (r) =>
          r.kind === COMMENT_SIGNED &&
          String(r.data?.task).toLowerCase() === id.toLowerCase(),
      )
      .map((r) => String(r.data?.note)),
  );
  const open = list.filter(
    (c) =>
      c.source === "note" &&
      c.by.trim().toLowerCase() === "admiral" &&
      !signed.has(c.ts),
  );
  if (open.length === 0) return;
  const inputs = inputsHere({ root, platform: o.platform, home: o.home });
  for (const c of open)
    if (
      !inputs.some(
        (x) =>
          String(x.task ?? "").toLowerCase() === id.toLowerCase() &&
          x.text.trim() === c.text.trim() &&
          near(x.at, c.ts, SAME_INPUT_MS),
      )
    )
      c.unsure = true;
}

/** Keep that `note` was signed as the owner by the rule of `task note`; nothing for anyone else's. */
export async function recordSigned(
  root: string,
  task: string,
  note: TaskNote,
  o: InboxOptions = {},
): Promise<void> {
  if (commentKind(note.by) !== "owner") return;
  try {
    const data = { task, note: note.ts };
    await appendEvent(root, { kind: COMMENT_SIGNED, data }, o);
  } catch {
    // The note stands; its card then says less of who wrote it, never more.
  }
}

/** The Task a ledger record is about, in lower case, by the ways the kinds shown on a card name it. */
function taskOf(r: LedgerRecord): string | undefined {
  const d = r.data ?? {};
  const id =
    r.kind === REPORT_KIND
      ? r.actor?.replace(/^cmd-/i, "")
      : r.kind === LESSON_PROPOSED_KIND
        ? /^reject:(.+)$/i.exec(String(d.source ?? ""))?.[1]
        : d.task;
  return typeof id === "string" ? id.toLowerCase() : undefined;
}

/** Whether a new ledger record can add a comment to a card: the kinds `commentsFrom` makes a row of. */
export function showsOnCard(r: LedgerRecord): boolean {
  return (
    r.kind === REPORT_KIND ||
    r.kind === DISPATCH_EVENT ||
    r.kind === TASK_ACCEPTED ||
    r.kind === TASK_REJECTED ||
    r.kind === LESSON_PROPOSED_KIND
  );
}

/**
 * The counts of a plan as it was read from its file, for the rows the live store publishes. Undefined when they cannot
 * be worked out: a row then goes without a number, never with a wrong one.
 */
export function planCommentCounts(
  root: string,
  plan: unknown,
  all?: readonly LedgerRecord[],
): Record<string, number> | undefined {
  try {
    const items = (plan as { items?: unknown }).items;
    return commentCounts(
      root,
      (Array.isArray(items) ? items : []).filter(
        (x) => typeof x?.id === "string",
      ),
      {},
      all,
    );
  } catch {
    return undefined;
  }
}

/** How many comments each Task has, for the board's cards; a Task with none is left out. One read of the ledger. */
export function commentCounts(
  root: string,
  items: readonly PlanItem[],
  o: InboxOptions = {},
  all: readonly LedgerRecord[] = records(root, o),
): Record<string, number> {
  const byTask = new Map<string, LedgerRecord[]>();
  for (const r of all) {
    // The inbox's records add no row, and its receipts would be read again for every Task.
    if (r.kind.startsWith("inbox.")) continue;
    const id = taskOf(r);
    if (id === undefined) continue;
    const list = byTask.get(id);
    if (list === undefined) byTask.set(id, [r]);
    else list.push(r);
  }
  const out: Record<string, number> = {};
  for (const item of items) {
    if (item.level !== "task") continue;
    const own = byTask.get(item.id.toLowerCase()) ?? [];
    const n = commentsFrom(root, item, own, o).length;
    if (n > 0) out[item.id] = n;
  }
  return out;
}

function commentsFrom(
  root: string,
  item: PlanItem,
  all: readonly LedgerRecord[],
  o: InboxOptions,
  /** Read the inbox too, for a comment whose receipt was never written; a count needs none. */
  inbox = false,
): TaskComment[] {
  const same = (v: unknown, want: string) =>
    typeof v === "string" && v.toLowerCase() === want.toLowerCase();
  const notes = item.notes ?? [];

  const sentAs = new Map<string, { num: number; request: string }>();
  for (const r of all)
    if (
      r.kind === INBOX_ACCEPTED &&
      same(r.data?.task, item.id) &&
      typeof r.data?.note === "string"
    )
      sentAs.set(r.data.note, {
        num: Number(r.data.num),
        request: String(r.data.request),
      });
  // A comment's message is known by its request too, when the ledger did not take its first receipt.
  const byRequest = new Map<string, number>();
  if (inbox && notes.some((n) => commentKind(n.by) === "owner")) {
    try {
      for (const m of listInbox(root, item.id, o))
        byRequest.set(m.request, m.num);
    } catch {
      // An inbox that cannot be read says nothing about a comment; the ledger below still does.
    }
    for (const r of all)
      if (r.kind.startsWith("inbox.") && same(r.data?.task, item.id))
        byRequest.set(String(r.data?.request), Number(r.data?.num));
  }
  const sentBy = (n: TaskNote) => {
    const known = sentAs.get(n.ts);
    if (known !== undefined) return known;
    const request = commentRequest(item.id, n.ts, n.text);
    const num = byRequest.get(request);
    return num === undefined ? undefined : { num, request };
  };
  const notSent = new Map<string, string>();
  for (const r of all)
    if (r.kind === COMMENT_NOT_SENT && same(r.data?.task, item.id))
      notSent.set(String(r.data?.note), String(r.data?.why));
  const receipts =
    sentAs.size > 0 || byRequest.size > 0 ? readReceipts(root, o) : new Map();

  const out: TaskComment[] = notes.map((n) => {
    const kind = commentKind(n.by);
    const c: TaskComment = { ...n, kind, source: "note" };
    const m = kind === "owner" ? sentBy(n) : undefined;
    if (m !== undefined) {
      const got = receipts.get(m.request);
      c.receipt = {
        num: m.num,
        state: stateOf(m.request, receipts),
        acceptedAt: got?.accepted ?? null,
        deliveredAt: got?.delivered ?? null,
        completedAt: got?.completed ?? null,
      };
    }
    const why = kind === "owner" ? notSent.get(n.ts) : undefined;
    if (why !== undefined && m === undefined) c.notSent = why;
    return c;
  });

  const system = (
    ts: string,
    source: TaskComment["source"],
    text: string,
  ): void => {
    out.push({ ts, kind: "system", by: "system", text, source });
  };
  const rejected = all.filter(
    (r) => r.kind === TASK_REJECTED && same(r.data?.task, item.id),
  );
  let acceptanceSeen = false;
  for (const r of all) {
    const d = r.data ?? {};
    if (r.kind === REPORT_KIND && same(r.actor, `${BERTH_PREFIX}${item.id}`))
      out.push({
        ts: r.ts,
        kind: "agent",
        by: r.actor as string,
        text: String(d.line ?? ""),
        source: "report",
        state: String(d.state ?? ""),
      });
    else if (r.kind === DISPATCH_EVENT && same(d.task, item.id)) {
      const noted = notes.some(
        (n) =>
          commentKind(n.by) === "system" &&
          n.text.startsWith("Dispatched to ") &&
          near(n.ts, r.ts, SAME_DISPATCH_MS),
      );
      if (!noted)
        system(
          r.ts,
          "dispatch",
          `Dispatched to ${String(d.class ?? "an agent")}${typeof d.model === "string" ? ` (${d.model})` : ""}`,
        );
    } else if (r.kind === TASK_ACCEPTED && same(d.task, item.id)) {
      if (d.at === item.accepted?.at) acceptanceSeen = true;
      system(r.ts, "accept", `Accepted: "${String(d.words ?? "")}"`);
    } else if (r.kind === TASK_REJECTED && same(d.task, item.id))
      system(r.ts, "reject", `Rejected: "${String(d.words ?? "")}"`);
    else if (
      // A rejection from before `task.rejected` left only the lesson it proposed.
      r.kind === LESSON_PROPOSED_KIND &&
      same(d.source, `reject:${item.id}`) &&
      !rejected.some((x) => near(x.ts, r.ts, SAME_REJECT_MS))
    )
      system(r.ts, "reject", `Rejected: "${String(d.words ?? "")}"`);
  }
  // An acceptance from before `task.accepted` stands on the Task itself.
  if (item.accepted !== undefined && !acceptanceSeen)
    system(item.accepted.at, "accept", `Accepted: "${item.accepted.words}"`);
  // A stable sort: records of one moment keep the order they were read in.
  return out.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

/** One comment as a line for the terminal. */
export function commentLine(c: TaskComment): string {
  const state =
    c.notSent !== undefined
      ? `not sent: ${c.notSent}`
      : c.receipt?.stuck !== undefined
        ? `not delivered yet: ${c.receipt.stuck}`
        : (c.receipt?.state ?? c.state);
  return `${c.ts}  ${c.kind}  ${c.unsure ? UNSURE_NAME : c.by}: ${c.text.replace(/\s+/g, " ").trim()}${state ? ` (${state})` : ""}`;
}

/** The one inbox line that carries a comment, with how to answer it on the card. */
export function commentMessage(task: string, text: string): string {
  const head = `Comment on card ${task}: `;
  const answer = ` [answer on the card: fleetctl task note ${task} "<answer>" --by ${BERTH_PREFIX}${task}]`;
  const flat = typedText(text.replace(/\s+/g, " "));
  if (head.length + flat.length + answer.length <= MAX_LINE)
    return head + flat + answer;
  const more = `… (cut; the whole comment: fleetctl task comments ${task})`;
  const room = MAX_LINE - head.length - more.length - answer.length;
  return head + flat.slice(0, Math.max(0, room)).trimEnd() + more + answer;
}

/** The Task's agent as it is now: there to take a message (`asleep`: once the watcher wakes it), or not, and why. */
type AgentNow =
  | { there: true; machine?: string; asleep?: true }
  | { there: false; why: string };

/** How the agent is looked for; tests pass a stand-in core. */
export type CommentOptions = InboxOptions & {
  core?: () => Promise<InboxCore>;
};

async function askCore(): Promise<InboxCore> {
  const session = await connectHc({ timeoutMs: 5000 });
  const client = createHcClient(session);
  await client.hello();
  return { client, close: () => session.close() };
}

/**
 * Look for the Task's agent the way the watcher does before it types a message: herdr-core's live terminals, those of
 * the machines linked to this one (`rog/t7`) included. A dispatch in the ledger does not say that the agent still runs,
 * and one started on another machine is in that machine's ledger only.
 */
async function agentNow(
  root: string,
  item: PlanItem,
  o: CommentOptions,
): Promise<AgentNow> {
  const platform = o.platform ?? (process.platform as Platform);
  let c: InboxCore | undefined;
  try {
    c = await (o.core ?? askCore)();
    const { terminals } = await c.client.call("terminal.list", {
      labels: {
        [LABEL_TASK]: item.id,
        [LABEL_SPACEDOCK]: spacedockNameOf(
          loadCharter(root, { platform }).charter,
          root,
          platform,
        ),
        [LABEL_ROLE]: "commander",
      },
    });
    const agent = commanderAmong(terminals);
    if (agent !== undefined && !agentMissing(agent)) {
      const cut = agent.address.lastIndexOf("/");
      return cut < 0
        ? { there: true }
        : { there: true, machine: agent.address.slice(0, cut) };
    }
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0];
    return {
      there: false,
      why: `could not see whether an agent is running (${why})`,
    };
  } finally {
    c?.close();
  }
  if (asleepOf(records(root, o), item.id, platform) !== null)
    return { there: true, asleep: true };
  const at = item.machine;
  if (at !== undefined && !sameMachine(at, thisSector({ platform })))
    return {
      there: false,
      why: `its agent was started on ${at}, and this machine sees none running there (it has ended, or ${at} is not connected)`,
    };
  return { there: false, why: "no agent is running on this Task" };
}

/**
 * Send the owner's comment to the Task's agent. Returns the line that says what became of it; nothing for a note that
 * is not the owner's. With no agent there to read it, it stays on the card and the ledger keeps why it was not sent.
 */
export async function deliverComment(
  root: string,
  item: PlanItem,
  note: TaskNote,
  o: CommentOptions = {},
): Promise<string | undefined> {
  if (commentKind(note.by) !== "owner") return undefined;
  // Sent again by a card that never heard the first answer: what became of it then still stands.
  const before = taskComments(root, item, o).find(
    (c) => c.source === "note" && c.ts === note.ts && c.text === note.text,
  );
  if (before?.receipt !== undefined)
    return `sent to ${item.id}'s agent as message ${formatNumber(before.receipt.num)}`;
  const notSent = async (why: string): Promise<string> => {
    try {
      await appendEvent(
        root,
        { kind: COMMENT_NOT_SENT, data: { task: item.id, note: note.ts, why } },
        o,
      );
    } catch {
      // The comment stands on the card; the answer below still says that nobody got it.
    }
    return `not sent: ${why}`;
  };
  const now = await agentNow(root, item, o);
  if (!now.there) return notSent(now.why);
  // The note is saved by now, so a failure here is said, not thrown: sending the whole comment again would double it.
  let num: number;
  try {
    const line = commentMessage(item.id, note.text);
    const request = commentRequest(item.id, note.ts, note.text);
    const about = { ...o, from: note.by, note: note.ts, request };
    ({ num } = await sendInbox(root, item.id, line, about));
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0];
    return notSent(`the message could not be written (${why})`);
  }
  return `sent to ${item.id}'s agent${now.machine === undefined ? "" : ` on ${now.machine}`} as message ${formatNumber(num)}${now.asleep ? "; it is asleep and wakes for it" : ""}`;
}

/** Say of each comment still waiting in the inbox that its agent has gone since, when it has. */
export async function markStuck(
  root: string,
  item: PlanItem,
  list: TaskComment[],
  o: CommentOptions = {},
): Promise<TaskComment[]> {
  if (!list.some((c) => c.receipt?.state === "accepted")) return list;
  const now = await agentNow(root, item, o);
  if (!now.there)
    for (const c of list)
      if (c.receipt?.state === "accepted") c.receipt.stuck = now.why;
  return list;
}

/** Record the word on finished work, so the card keeps it after a later one replaces it. */
export async function recordVerdict(
  root: string,
  kind: typeof TASK_ACCEPTED | typeof TASK_REJECTED,
  data: { task: string; words: string; at?: string },
  o: InboxOptions = {},
): Promise<void> {
  await appendEvent(root, { kind, data }, o);
}
