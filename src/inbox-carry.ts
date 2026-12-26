// A message for an agent on another machine lands in that machine's inbox (task P30.SS1.SH1.T85). On 25 Dec three
// orders sent on the PC to an agent on the Mac stayed in the PC's inbox: the agent's hook and `inbox list` there never
// showed two of them. The sender's machine keeps its own copy and carries the message over:
//   - `fleetctl --fleet <machine> inbox take <request>` puts it in the inbox there, under the same request id, and
//     answers with what it then reads back from that inbox. Only a message in that answer counts as sent. A second
//     try finds the first message, so nothing is written twice when an answer was lost;
//   - `inbox send` does it at once; the watcher does it for every other sender (a comment on a card, a rejected Task,
//     an unblocked one), and again until that machine takes it;
//   - the receipts and the acknowledgement come back the same way into the sender's ledger and list.
// A message that came from another machine is never carried on. Standard library only.
import { existsSync } from "node:fs";
import { BERTH_PREFIX, berthRootOf } from "./berth.ts";
import { loadCharter } from "./charter.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { sameMachine } from "./dispatch-template.ts";
import { listSpacedocks, thisSector } from "./fleet-home.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import type { MachineView, Terminal } from "./herdr/types.ts";
import {
  awayOf,
  cancelInbox,
  defaultCore,
  formatNumber,
  INBOX_CANCELLED,
  INBOX_CARRIED,
  INBOX_COMPLETED,
  INBOX_DELIVERED,
  type InboxCommandOptions,
  InboxError,
  type InboxOptions,
  type InboxView,
  inboxView,
  type MessageState,
  nowViaCore,
  queued,
  type Receipt,
  sendInbox,
  settleHandled,
  tellAgent,
} from "./inbox.ts";
import { appendEvent, LedgerError } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { type Plan, readPlan } from "./plan-store.ts";

/** Messages in one call: a command line on Windows holds 32,000 characters, and a message is at most 500. */
const BATCH = 10;
/** Seconds the other machine's fleetctl may take. */
const CALL_SECONDS = 60;
/** How often the watcher asks for the receipts of a message not read yet, and tries again to send one. */
const ASK_EVERY_MS = 15_000;
const SEND_RETRY_MAX_MS = 60_000;
/** Once every message is read only the acknowledgement is missing: asked for less and less often, for a day. */
const ASK_MAX_MS = 300_000;
const ASK_FOR_MS = 86_400_000;

/** What one machine asks another's fleetctl, about one Task's inbox there. */
export interface CarryAsk {
  spacedock: string;
  task: string;
  /** The machine that asks. */
  from: string;
  /** Messages to write there, in delivery order. */
  put?: {
    request: string;
    from: string;
    line: string;
    sent: string;
    now: boolean;
  }[];
  /** Requests whose state is wanted. */
  ask?: string[];
  cancel?: string[];
  now?: string;
}

/** One message as it stands in the inbox that was asked. */
export interface CarryState {
  request: string;
  num: number;
  state: MessageState;
  deliveredAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  doubtful: boolean;
  handled: boolean;
}

export interface CarryAnswer {
  v: 1;
  states: CarryState[];
  /** What became of the last message put, or of `now`, in words. */
  said?: string;
}

/** Ask `machine`; `why` when it did not answer, in words that follow its name. */
export type CarryCall = (
  machine: string,
  ask: CarryAsk,
) => Promise<{ answer: CarryAnswer } | { why: string }>;

export interface CarryOptions extends InboxOptions {
  spacedock?: string;
  call?: CarryCall;
}

// ---------------------------------------------------------------------------
// The machine that is asked

function dockRoot(name: string, fleetHome?: string): string {
  const want = name.toLowerCase();
  const docks = listSpacedocks({ fleetHome }).filter((d) => d.exists);
  const charterName = (path: string): string | undefined => {
    try {
      const { charter } = loadCharter(path);
      return spacedockNameOf(charter, path, process.platform as Platform);
    } catch {
      return undefined;
    }
  };
  const hit =
    docks.find((d) => d.name.toLowerCase() === want) ??
    docks.find((d) => charterName(d.path)?.toLowerCase() === want);
  if (hit === undefined)
    throw new InboxError(`it has no project named ${name}`);
  return hit.path;
}

/** Do what another machine asks of an inbox here, and read back every message it named. */
export async function takeCarried(
  ask: CarryAsk,
  o: Pick<InboxCommandOptions, "core" | "fleetHome" | "platform"> = {},
): Promise<CarryAnswer> {
  const root = dockRoot(ask.spacedock, o.fleetHome);
  const platform = o.platform ?? (process.platform as Platform);
  const core = o.core ?? defaultCore;
  const { task } = ask;
  let said: string | undefined;
  let last: { num: number; line: string; now: boolean } | undefined;
  for (const m of ask.put ?? []) {
    const sent = new Date(m.sent);
    const { num } = await sendInbox(root, task, m.line, {
      platform,
      from: m.from,
      ahead: m.now,
      request: m.request,
      origin: ask.from,
      ...(Number.isNaN(sent.getTime()) ? {} : { sent }),
    });
    last = { num, line: m.line, now: m.now };
  }
  const numOf = (request: string) =>
    inboxView(root, task, { platform }).find((m) => m.request === request)?.num;
  for (const request of ask.cancel ?? []) {
    const num = numOf(request);
    if (num === undefined) continue;
    try {
      await cancelInbox(root, task, num, { platform });
    } catch (e) {
      if (!(e instanceof InboxError)) throw e; // read already: its state says so
    }
  }
  if (ask.now !== undefined) {
    const num = numOf(ask.now);
    if (num === undefined) throw new InboxError("it no longer has the message");
    const r = await nowViaCore(root, task, num, core, platform, { platform });
    said = r.interrupted ? "the agent was interrupted" : undefined;
  }
  if (last !== undefined)
    said = await tellAgent(
      root,
      task,
      last.num,
      last.line,
      core,
      platform,
      undefined,
      last.now,
      null,
    );
  const named = new Set([
    ...(ask.put ?? []).map((m) => m.request),
    ...(ask.ask ?? []),
    ...(ask.cancel ?? []),
    ...(ask.now === undefined ? [] : [ask.now]),
  ]);
  return {
    v: 1,
    states: inboxView(root, task, { platform })
      .filter((m) => named.has(m.request))
      .map((m) => ({
        request: m.request,
        num: m.num,
        state: m.state,
        deliveredAt: m.deliveredAt,
        completedAt: m.completedAt,
        cancelledAt: m.cancelledAt,
        doubtful: m.doubtful,
        handled: m.handled,
      })),
    ...(said === undefined ? {} : { said }),
  };
}

/** `fleetctl inbox take <request>`: the request and the answer are JSON, the request in base64url for any shell. */
export async function runTakeCommand(
  args: string[],
  o: InboxCommandOptions,
): Promise<number> {
  try {
    const ask = JSON.parse(
      Buffer.from(args[0] ?? "", "base64url").toString("utf8"),
    ) as CarryAsk;
    if (typeof ask.spacedock !== "string" || typeof ask.task !== "string")
      throw new InboxError("the request names no project and task");
    o.out(JSON.stringify(await takeCarried(ask, o)));
    return 0;
  } catch (e) {
    if (
      !(e instanceof InboxError) &&
      !(e instanceof LedgerError) &&
      !(e instanceof SyntaxError)
    )
      throw e;
    o.out(JSON.stringify({ v: 1, error: e.message }));
    return 1;
  }
}

/** The real call: that machine's own fleetctl, through herdr-core. */
export function fleetCall(
  o: { connect?: ConnectOptions; fleetHome?: string } = {},
): CarryCall {
  return async (machine, ask) => {
    const { runInFleet } = await import("./fleets.ts");
    const out: Uint8Array[] = [];
    const err: string[] = [];
    let code: number;
    try {
      code = await runInFleet(
        machine,
        [
          "inbox",
          "take",
          Buffer.from(JSON.stringify(ask), "utf8").toString("base64url"),
        ],
        {
          out: (l) => err.push(l),
          err: (l) => err.push(l),
          writeOut: (b) => out.push(b),
          writeErr: (b) => err.push(Buffer.from(b).toString("utf8")),
          commandTimeout: CALL_SECONDS,
          ...(o.connect === undefined ? {} : { connectOptions: o.connect }),
          ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
        },
      );
    } catch (e) {
      return { why: e instanceof Error ? e.message : String(e) };
    }
    const lines = Buffer.concat(out).toString("utf8").trim().split(/\r?\n/);
    try {
      const j = JSON.parse(lines.at(-1) ?? "");
      if (j?.v === 1 && Array.isArray(j.states)) return { answer: j };
      if (j?.v === 1 && typeof j.error === "string") return { why: j.error };
    } catch {
      // no answer of this version; the words below say what came instead
    }
    if (code === 124) return { why: "it did not answer in time" };
    const text = err.join("\n").trim();
    if (/usage: fleetctl inbox/i.test(text))
      return {
        why: "its fleetctl is older and cannot take messages; update it there",
      };
    return {
      why:
        text.split(/\r?\n/)[0] || `its fleetctl ended with exit code ${code}`,
    };
  };
}

// ---------------------------------------------------------------------------
// The machine that sends

/** Another machine an agent is on; `down` says why it cannot be asked now. */
export interface AgentPlace {
  machine: string;
  down?: string;
}

/**
 * The other machine the agent of `task` is on, or undefined when it is here or not known: where its terminal runs;
 * with none in sight (its machine is away, or it sleeps there), the machine the plan says works on the Task, unless
 * the Task's isolated copy is here or the Task is done.
 */
export function placeOfAgent(
  root: string,
  task: string,
  agent: Pick<Terminal, "address"> | undefined,
  machines: readonly Pick<MachineView, "name" | "host" | "state" | "why">[],
  o: InboxOptions & { plan?: () => Plan | undefined } = {},
): AgentPlace | undefined {
  if (agent !== undefined) {
    const machine = awayOf(agent.address);
    return machine === undefined ? undefined : { machine };
  }
  const platform = o.platform ?? (process.platform as Platform);
  const berths = berthRootOf(root, platform, o.home);
  if (existsSync(joinPath({ platform }, berths, `${BERTH_PREFIX}${task}`)))
    return undefined;
  let plan: Plan | undefined;
  try {
    plan = o.plan === undefined ? readPlan(root, o) : o.plan();
  } catch {
    return undefined;
  }
  const item = plan?.items.find((i) => i.id === task);
  const at = item?.machine;
  if (at === undefined || item?.status === "done") return undefined;
  if (sameMachine(at, thisSector())) return undefined;
  const m = machines.find(
    (x) => sameMachine(at, x.name) || sameMachine(at, x.host),
  );
  if (m === undefined) return { machine: at };
  if (m.state === "connected") return { machine: m.name };
  return {
    machine: m.name,
    down: `it is not connected (${m.state}${m.why ? `: ${m.why}` : ""})`,
  };
}

const callOf = (o: CarryOptions): CarryCall => o.call ?? fleetCall();

function askOf(root: string, task: string, o: CarryOptions): CarryAsk {
  const platform = o.platform ?? (process.platform as Platform);
  const { charter } = loadCharter(root, { platform });
  return {
    spacedock: o.spacedock ?? spacedockNameOf(charter, root, platform),
    task,
    from: thisSector(),
  };
}

function note(
  root: string,
  task: string,
  m: { num: number; request: string },
  data: Record<string, unknown>,
  o: InboxOptions,
  kind: string = INBOX_CARRIED,
): Promise<unknown> {
  return appendEvent(
    root,
    {
      kind,
      actor: "watcher",
      data: { task, num: m.num, request: m.request, ...data },
    },
    o,
  );
}

/** The messages of `task` that this machine still has to carry, in delivery order. */
const toCarry = (root: string, task: string, o: InboxOptions) =>
  queued(root, task, o).filter((m) => m.origin === "");

/** Say once of each message still here which machine it waits for, and why. */
async function noteWaiting(
  root: string,
  task: string,
  at: { machine: string; why: string },
  o: InboxOptions,
): Promise<void> {
  const waiting = new Set(toCarry(root, task, o).map((m) => m.num));
  for (const m of inboxView(root, task, o))
    if (waiting.has(m.num) && m.place?.machine !== at.machine)
      await note(root, task, m, at, o);
}

/** Bring what the other machine says of its copies into this machine's ledger and inbox. */
async function settle(
  root: string,
  task: string,
  machine: string,
  asked: readonly string[],
  states: readonly CarryState[],
  o: CarryOptions,
): Promise<void> {
  const recall: string[] = [];
  for (const m of inboxView(root, task, o)) {
    const there = m.place?.there;
    if (there === undefined || m.place?.machine !== machine) continue;
    if (!asked.includes(m.request)) continue;
    const s = states.find((x) => x.request === m.request);
    const back = () => note(root, task, m, { machine: null }, o);
    if (s === undefined) {
      if (m.state === "accepted") await back(); // gone there unread: it is carried again
      continue;
    }
    const given = m.deliveredAt !== null && !m.doubtful;
    if (s.state === "accepted" && (given || m.state === "cancelled")) {
      recall.push(m.request); // given or cancelled here meanwhile: the copy there must not be read too
      continue;
    }
    if (s.state === "cancelled" && given) {
      await back();
      continue;
    }
    const got = (kind: string, at: string) =>
      note(root, task, m, { at, by: "carry", machine }, o, kind);
    if (s.deliveredAt !== null && !s.doubtful && !given)
      await got(INBOX_DELIVERED, s.deliveredAt);
    if (s.completedAt !== null && m.completedAt === null)
      await got(INBOX_COMPLETED, s.completedAt);
    if (s.cancelledAt !== null && m.cancelledAt === null)
      await got(INBOX_CANCELLED, s.cancelledAt);
    if (s.handled && m.place?.handled !== true) {
      await settleHandled(root, task, m.num, o);
      await note(root, task, m, { machine, there, handled: true }, o);
    }
  }
  if (recall.length > 0)
    await callOf(o)(machine, { ...askOf(root, task, o), cancel: recall });
}

/** Carry every waiting message of `task` to `machine`, in order; `why` when that machine did not take them all. */
export async function carryTask(
  root: string,
  task: string,
  machine: string,
  o: CarryOptions = {},
): Promise<{ carried: number[]; said?: string; why?: string }> {
  const carried: number[] = [];
  let said: string | undefined;
  for (;;) {
    const put = toCarry(root, task, o).slice(0, BATCH);
    if (put.length === 0)
      return { carried, ...(said === undefined ? {} : { said }) };
    const r = await callOf(o)(machine, {
      ...askOf(root, task, o),
      put: put.map(({ request, from, line, sent, now }) => ({
        request,
        from,
        line,
        sent,
        now,
      })),
    });
    const states = "answer" in r ? r.answer.states : [];
    for (const m of put) {
      const s = states.find((x) => x.request === m.request);
      if (s === undefined) continue;
      await note(root, task, m, { machine, there: s.num }, o);
      carried.push(m.num);
    }
    const asked = put.map((m) => m.request);
    await settle(root, task, machine, asked, states, o);
    const why =
      "why" in r
        ? r.why
        : states.length < put.length
          ? "its inbox does not show the message"
          : undefined;
    if (why !== undefined) {
      await noteWaiting(root, task, { machine, why }, o);
      return { carried, why };
    }
    if ("answer" in r) said = r.answer.said;
  }
}

/** Carry message `num` now and say what became of it, for `inbox send`. */
export async function carriedWords(
  root: string,
  task: string,
  num: number,
  at: AgentPlace,
  o: CarryOptions = {},
): Promise<string> {
  const { machine } = at;
  let why = at.down;
  let said: string | undefined;
  try {
    if (why === undefined)
      ({ why, said } = await carryTask(root, task, machine, o));
    else await noteWaiting(root, task, { machine, why }, o);
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  const there = inboxView(root, task, o).find((m) => m.num === num)?.place
    ?.there;
  if (there === undefined)
    return `NOT SENT yet to ${machine}: ${why ?? "it is not confirmed there"}. It waits here and goes by itself once ${machine} takes it`;
  const told = /^told the agent in (.+)$/.exec(said ?? "");
  if (told !== null) return `told the agent in ${machine}/${told[1]}`;
  return `it is in the inbox on ${machine} as ${formatNumber(there)}${said === undefined ? "" : `: ${said}`}`;
}

/** Messages carried to another machine whose end is not known here yet. */
function unsettled(
  r: Pick<Receipt, "place" | "completed" | "cancelled">,
  now: number,
): boolean {
  if (r.place?.there === undefined || r.place.handled === true) return false;
  const end = r.completed ?? r.cancelled;
  return end === undefined || now - Date.parse(end) < ASK_FOR_MS;
}

/** The Tasks with a message carried away whose end is not known here yet. */
export function carriedTasks(receipts: Map<string, Receipt>): Set<string> {
  const out = new Set<string>();
  const now = Date.now();
  for (const r of receipts.values())
    if (unsettled(r, now)) out.add((r.place as { task: string }).task);
  return out;
}

function byMachine(list: readonly InboxView[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of list) {
    const at = m.place?.machine as string;
    out.set(at, [...(out.get(at) ?? []), m.request]);
  }
  return out;
}

const openHere = (root: string, task: string, o: InboxOptions) =>
  inboxView(root, task, o).filter((m) =>
    unsettled(
      {
        ...(m.place === null ? {} : { place: m.place }),
        ...(m.completedAt === null ? {} : { completed: m.completedAt }),
        ...(m.cancelledAt === null ? {} : { cancelled: m.cancelledAt }),
      },
      Date.now(),
    ),
  );

/** Ask each machine that holds messages of `task` what became of them. */
export async function askBack(
  root: string,
  task: string,
  o: CarryOptions = {},
): Promise<void> {
  for (const [machine, ask] of byMachine(openHere(root, task, o))) {
    const r = await callOf(o)(machine, { ...askOf(root, task, o), ask });
    if ("answer" in r)
      await settle(root, task, machine, ask, r.answer.states, o);
  }
}

/** The agent is not on `machine` any more: take back what it had not read there, so it is given where the agent is. */
async function takeBack(
  root: string,
  task: string,
  machine: string,
  cancel: string[],
  o: CarryOptions,
): Promise<void> {
  const r = await callOf(o)(machine, { ...askOf(root, task, o), cancel });
  if (!("answer" in r)) return;
  const { states } = r.answer;
  const gone = new Set(
    states.filter((s) => s.state === "cancelled").map((s) => s.request),
  );
  for (const m of inboxView(root, task, o))
    if (gone.has(m.request) && m.place?.machine === machine)
      await note(root, task, m, { machine: null }, o);
  const kept = cancel.filter((q) => !gone.has(q));
  await settle(root, task, machine, kept, states, o);
}

/** `inbox cancel` and `inbox now` of a message that is in another machine's inbox. */
export async function controlCarried(
  root: string,
  task: string,
  num: number,
  verb: "cancel" | "now",
  o: CarryOptions = {},
): Promise<string> {
  const m = inboxView(root, task, o).find((x) => x.num === num);
  if (m?.place?.there === undefined)
    throw new InboxError(`message ${formatNumber(num)} is not carried`);
  const { machine } = m.place;
  const r = await callOf(o)(machine, {
    ...askOf(root, task, o),
    ...(verb === "cancel" ? { cancel: [m.request] } : { now: m.request }),
  });
  if ("why" in r)
    throw new InboxError(
      `cannot ${verb === "cancel" ? "cancel" : "deliver"} message ${formatNumber(num)} on ${machine}: ${r.why}`,
    );
  await settle(root, task, machine, [m.request], r.answer.states, o);
  if (verb === "now")
    return `delivered ${formatNumber(num)} now on ${machine}${r.answer.said === undefined ? "" : ` (${r.answer.said})`}`;
  const state = r.answer.states[0]?.state;
  if (state !== "cancelled")
    throw new InboxError(
      `cannot cancel message ${formatNumber(num)}: it is already ${state ?? "gone"} on ${machine}`,
    );
  return `cancelled ${formatNumber(num)} (on ${machine})`;
}

// ---------------------------------------------------------------------------
// The watcher's part

/** What the watcher remembers between passes. A call runs beside its loop: a machine that is away holds up nothing. */
export interface CarryRuntime {
  busy: Map<string, Promise<void>>;
  send: Map<string, { at: number; wait: number }>;
  ask: Map<string, { at: number; wait: number }>;
}

export function newCarryRuntime(): CarryRuntime {
  return { busy: new Map(), send: new Map(), ask: new Map() };
}

/** Send what waits for another machine, and fetch the receipts of what is there, for one Task. Returns at once. */
export function carryStep(
  w: { root: string; task: string; spacedock: string },
  agent: Pick<Terminal, "address"> | undefined,
  machines: readonly Pick<MachineView, "name" | "host" | "state" | "why">[],
  rt: CarryRuntime,
  o: CarryOptions & {
    plan?: () => Plan | undefined;
    log?: (line: string) => void;
    now?: number;
  } = {},
): void {
  const { root, task } = w;
  const key = `${root}|${task}`;
  if (rt.busy.has(key)) return;
  const now = o.now ?? Date.now();
  const co: CarryOptions = { ...o, spacedock: w.spacedock };
  const waiting = toCarry(root, task, o).length > 0;
  const open = openHere(root, task, o);
  const unread = open.filter((m) => m.state === "accepted");
  if (!waiting && open.length === 0) return;
  const at = placeOfAgent(root, task, agent, machines, o);
  const stray =
    agent === undefined
      ? []
      : unread.filter((m) => m.place?.machine !== at?.machine);
  const send = rt.send.get(key);
  const ask = rt.ask.get(key);
  const askDue = open.length > 0 && now >= (ask?.at ?? 0);
  const sendDue =
    waiting &&
    at !== undefined &&
    at.down === undefined &&
    now >= (send?.at ?? 0);
  const down = waiting && at?.down !== undefined ? at : undefined;
  if (down !== undefined) rt.send.delete(key); // it goes at once when that machine is back
  if (!askDue && !sendDue && down === undefined) return;

  const run = async (): Promise<void> => {
    if (down?.down !== undefined)
      await noteWaiting(
        root,
        task,
        { machine: down.machine, why: down.down },
        o,
      );
    if (askDue) {
      const last = ask?.wait ?? ASK_EVERY_MS / 2;
      const wait =
        unread.length > 0 ? ASK_EVERY_MS : Math.min(last * 2, ASK_MAX_MS);
      rt.ask.set(key, { at: now + wait, wait });
      for (const [machine, requests] of byMachine(stray))
        await takeBack(root, task, machine, requests, co);
      await askBack(root, task, co);
    }
    if (sendDue) {
      const { machine } = at as AgentPlace;
      const r = await carryTask(root, task, machine, co);
      if (r.why === undefined) rt.send.delete(key);
      else {
        const wait = Math.min(
          (send?.wait ?? ASK_EVERY_MS / 2) * 2,
          SEND_RETRY_MAX_MS,
        );
        rt.send.set(key, { at: now + wait, wait });
        o.log?.(
          `${w.spacedock}/${task}: ${machine} did not take its messages: ${r.why}`,
        );
      }
      if (r.carried.length > 0) {
        rt.ask.delete(key);
        o.log?.(
          `${w.spacedock}/${task}: message ${r.carried.join(", ")} is in the inbox on ${machine}`,
        );
      }
    }
  };
  rt.busy.set(
    key,
    run()
      .catch((e) =>
        o.log?.(
          `${w.spacedock}/${task}: messages to another machine: ${e instanceof Error ? e.message : String(e)}; will retry`,
        ),
      )
      .finally(() => {
        rt.busy.delete(key);
      }),
  );
}
