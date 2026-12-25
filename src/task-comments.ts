// A card's comments (task P21.SS2.SH1.T2): the Task's notes, its agent's reports, and its dispatches, acceptances
// and rejections, oldest first. Everything is read from where it already stands (the plan and the ledger); nothing
// here rewrites a note. A comment by the owner goes to the Task's agent through the steering inbox, and the ledger's
// `inbox.accepted` record names the note it came from, so the comment shows that message's receipts.
import { existsSync } from "node:fs";
import { BERTH_PREFIX } from "./berth.ts";
import { DISPATCH_EVENT } from "./dispatch.ts";
import {
  formatNumber,
  INBOX_ACCEPTED,
  type InboxOptions,
  inboxView,
  type MessageState,
  sendInbox,
} from "./inbox.ts";
import {
  appendEvent,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { LESSON_PROPOSED_KIND } from "./lessons.ts";
import type { Platform } from "./paths.ts";
import type { PlanItem, TaskNote } from "./plan-store.ts";
import { ownerSpeaker } from "./proof-source.ts";
import { MAX_LINE, REPORT_KIND } from "./report.ts";
import { taskHistory } from "./teardown.ts";

/** Ledger kinds of the owner's or supervisor's word on finished work. */
export const TASK_ACCEPTED = "task.accepted";
export const TASK_REJECTED = "task.rejected";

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
  };
}

const OWNER_NAMES = new Set(["admiral", "ty", "fleet-admiral", "owner"]);
const SYSTEM_NAMES = new Set(["system", "fleetctl", "watcher"]);

/** The kind of a comment, from the name that wrote it. */
export function commentKind(by: string): CommentKind {
  const name = by.trim().toLowerCase();
  if (OWNER_NAMES.has(name)) return "owner";
  return SYSTEM_NAMES.has(name) ? "system" : "agent";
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
  const same = (v: unknown, want: string) =>
    typeof v === "string" && v.toLowerCase() === want.toLowerCase();
  const all = records(root, o);
  const notes = item.notes ?? [];

  const requestOf = new Map<string, unknown>();
  for (const r of all)
    if (
      r.kind === INBOX_ACCEPTED &&
      same(r.data?.task, item.id) &&
      typeof r.data?.note === "string"
    )
      requestOf.set(r.data.note, r.data.request);
  const messages = requestOf.size > 0 ? inboxView(root, item.id, o) : [];

  const out: TaskComment[] = notes.map((n) => {
    const kind = commentKind(n.by);
    const c: TaskComment = { ...n, kind, source: "note" };
    const request = kind === "owner" ? requestOf.get(n.ts) : undefined;
    const m =
      request === undefined
        ? undefined
        : messages.find((x) => x.request === request);
    if (m !== undefined)
      c.receipt = {
        num: m.num,
        state: m.state,
        acceptedAt: m.acceptedAt,
        deliveredAt: m.deliveredAt,
        completedAt: m.completedAt,
      };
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
  const state = c.receipt?.state ?? c.state;
  return `${c.ts}  ${c.kind}  ${c.by}: ${c.text.replace(/\s+/g, " ").trim()}${state ? ` (${state})` : ""}`;
}

/** The one inbox line that carries a comment, with how to answer it on the card. */
export function commentMessage(task: string, text: string): string {
  const head = `Comment on card ${task}: `;
  const answer = ` [answer on the card: fleetctl task note ${task} "<answer>" --by ${BERTH_PREFIX}${task}]`;
  const flat = text.replace(/\s+/g, " ").trim();
  if (head.length + flat.length + answer.length <= MAX_LINE)
    return head + flat + answer;
  const more = `… (cut; the whole comment: fleetctl task comments ${task})`;
  const room = MAX_LINE - head.length - more.length - answer.length;
  return head + flat.slice(0, Math.max(0, room)).trimEnd() + more + answer;
}

/**
 * Send the owner's comment to the Task's agent. Returns the message number, or undefined when nobody is there to
 * read it: the note is not the owner's, or the Task has no dispatch on this machine that still stands.
 */
export async function deliverComment(
  root: string,
  task: string,
  note: TaskNote,
  o: InboxOptions & { env?: Record<string, string | undefined> } = {},
): Promise<string | undefined> {
  if (commentKind(note.by) !== "owner") return undefined;
  const platform = o.platform ?? (process.platform as Platform);
  const h = taskHistory(records(root, o), task, platform);
  if (h.dispatch === null || h.tornDown) return undefined;
  const { env, ...io } = o;
  const { num } = await sendInbox(root, task, commentMessage(task, note.text), {
    ...io,
    from: ownerSpeaker(note.by, root, env),
    note: note.ts,
  });
  return formatNumber(num);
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
