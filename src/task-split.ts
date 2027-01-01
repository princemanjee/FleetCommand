// `fleetctl task split <id> --file <json>` (task P33.SS1.SH2.T8): a ticket nobody is working on becomes two or more new
// ones in the same Ship, in one save or not at all. The original keeps its id and all that is tied to it. It is closed as
// "split into ..." unless its branch or its isolated copy holds work, which stays with it: a split throws nothing away.
//
// With an agent at work on it (task P33.SS1.SH2.T3) the ticket marked `stays` becomes the original's own title and details,
// and the agent goes on with it, told in its inbox what is not its own any more. Each other one is authorized with an order
// to start on a copy of that agent's conversation (`CopyOrder`, src/fork.ts), so the Director starts it with every limit
// that holds for any ticket, and it says what it waits for till then. A ticket that stays open says no more than what is
// left of it; what it said before is in its comments. Only the owner splits a ticket: no agent, the First Mate included.
//
// The file: { "was": { title, desc, status, prepared? }, "tickets": [{ title, desc?, steps?, files?, targets?,
//             after_previous?, stays? }], "not_needed"?: { steps?, targets? }, "close_questions"?: true, "start_as_said"?: true }
//   - `was` is the original as the file's maker read it (`prepared` is its `prepared.at`); one changed since is refused.
//   - `steps` are the original's try-it steps by their place in its list, from 1, and new ones as text.
//   - `targets` are ids of the original's open work items. Each step and each open Target goes to one ticket or stands
//     under `not_needed`.
//   - `stays` marks the one ticket that stays with the agent at work, and `start_as_said` that what `--check` says of the
//     others' start was read (both below).
//   - `close_questions` closes the original's open questions as not needed, where the original is closed.
import { BERTH_BRANCH_PREFIX, BerthError, inspectBerth } from "./berth.ts";
import { ancestry } from "./chain.ts";
import { loadCharter } from "./charter.ts";
import { openBranches, taskFiles, withFilesLine } from "./clashes.ts";
import { recordDecision } from "./decision-files.ts";
import { LABEL_SPACEDOCK, LABEL_TASK, spacedockNameOf } from "./dispatch.ts";
import { sameMachine } from "./dispatch-template.ts";
import { thisSector } from "./fleet-home.ts";
import {
  type CopyOrder,
  type ForkDeps,
  forkSource,
  lastPushedCommit,
  orderDetail,
} from "./fork.ts";
import { runGitFree } from "./git-run.ts";
import { CUSTOM_OPTION, NOT_NEEDED } from "./hold.ts";
import { awayOf, defaultCore, type InboxCore, sendInbox } from "./inbox.ts";
import type { Platform } from "./paths.ts";
import { GATE_KEYS } from "./plan-gate.ts";
import { markEdited } from "./plan-order.ts";
import { about, isObject, isText, noOtherKeys } from "./plan-regroup.ts";
import {
  answeringDecision,
  checkTitle,
  goOver,
  type Hold,
  isAuthorized,
  markAt,
  nextId,
  openHoldsFor,
  type Plan,
  PlanError,
  type PlanItem,
  type PlanOptions,
  placeAmong,
  requirePlan,
  requireTaskItem,
  startedSince,
  TRY_CHECKED_KEY,
  updatePlan,
  withdrawingTask,
  withdrawn,
} from "./plan-store.ts";
import { closedNext, EXCEPTION_KEY } from "./planet-closed.ts";
import { judgedSteps } from "./proof.ts";
import { MAX_LINE } from "./report.ts";
import { addRefusal } from "./try-it-steps.ts";

/** The `detail` key of a ticket made by a split: the ticket it was split from. */
export const SPLIT_KEY = "split_from";

export interface SplitTicket {
  title: string;
  desc: string;
  /** The original's steps by their place, from 1, and new ones as text. */
  steps: (number | string)[];
  /** Undefined when the file does not say; [] is "none". */
  files?: string[];
  targets: string[];
  afterPrevious: boolean;
  /** It stays with the agent at work, under the original's id. */
  stays: boolean;
}

export interface SplitFile {
  was: { title: string; desc: string; status: string; prepared?: string };
  tickets: SplitTicket[];
  notNeeded: { steps: number[]; targets: string[] };
  closeQuestions: boolean;
  /** What `--check` says of the new agents' start was read. */
  startAsSaid: boolean;
}

/** The agent at work on the original, and what the agents of the new tickets start from. */
export interface SplitAgent {
  address: string;
  /** The machine it runs on, where the new ones start too: its conversation is there. */
  machine: string;
  order: CopyOrder;
  /** What the new agents start without, one sentence each; empty when they have all of it. */
  says: string[];
}

/** What the original's branch and isolated copy hold that is not merged. */
export interface SplitWork {
  commits: number;
  uncommitted: number;
}

export interface Split extends SplitWork {
  id: string;
  /** Whether the original was closed; else it stays open with its work. */
  closed: boolean;
  made: { id: string; title: string }[];
  /** The open tickets that waited for the original and wait for the new ones now. */
  followers: string[];
  /** The open tickets that are to land with the original. */
  carried: string[];
  /** Its open questions: closed with it, or still its own. */
  questions: string[];
  /** Why it was blocked, when it was. */
  blocked?: string;
  /** The owner's word to start it was taken back. */
  takenBack: boolean;
  /** The agent at work that keeps the original, now with this title; the new tickets then each get an agent. */
  agent?: { address: string; keeps: string };
  /** New tickets that take the owner's word given on what they are in. */
  willStart: string[];
  /** New tickets that do not say which files they change. */
  noFiles: string[];
}

// ---------------------------------------------------------------------------
// The file

const isStep = (v: unknown): v is number => Number.isInteger(v);

function listOf<T>(
  v: unknown,
  what: string,
  each: (x: unknown) => x is T,
  words: string,
): T[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every(each))
    throw new PlanError(`${what} is a list of ${words}`);
  return v;
}

function readTicket(x: Record<string, unknown>): SplitTicket {
  const { title, desc = "", after_previous: after = false, stays = false } = x;
  noOtherKeys(
    x,
    ["title", "desc", "steps", "files", "targets", "after_previous", "stays"],
    "it",
  );
  if (!isText(title)) throw new PlanError("it needs a title");
  if (/[\r\n]/.test(title))
    throw new PlanError("the title must be a single line");
  checkTitle(title);
  if (typeof desc !== "string") throw new PlanError('"desc" is text');
  if (taskFiles(desc) !== undefined)
    throw new PlanError('its details have a Files line; put it in "files"');
  if (judgedSteps(desc).length > 0)
    throw new PlanError('its details have try-it steps; put them in "steps"');
  if (typeof after !== "boolean")
    throw new PlanError('"after_previous" is true or false');
  if (typeof stays !== "boolean")
    throw new PlanError('"stays" is true or false');
  if (stays && after)
    throw new PlanError(
      "it stays with the agent at work, so it cannot wait for the ticket before it",
    );
  const steps = listOf(
    x.steps,
    '"steps"',
    (s): s is number | string => isStep(s) || isText(s),
    "the original's step numbers and new steps as text",
  );
  // The rule of `task add`; the original's own steps were held to it, or are older than it.
  const typed = steps.filter((s) => typeof s === "string");
  const bad = addRefusal({ desc: "", prepared: { try: typed } });
  if (bad !== undefined) throw new PlanError(`of its new steps, ${bad}`);
  const files =
    x.files === undefined
      ? undefined
      : listOf(x.files, '"files"', isText, "files and folders");
  if (files !== undefined && files.length > 0) {
    const line = files.join(", ");
    // Read back as the Director reads it.
    if (taskFiles(`Files: ${line}`)?.join("\n") !== files.join("\n"))
      throw new PlanError(`its files cannot be read as a list: ${line}`);
  }
  return {
    title: title.trim(),
    desc: desc.trim(),
    steps,
    ...(files === undefined ? {} : { files }),
    targets: listOf(x.targets, '"targets"', isText, "work item ids"),
    afterPrevious: after,
    stays,
  };
}

/** The file's text as what to do; anything it does not say clearly is refused before the plan is read. */
export function parseSplit(text: string): SplitFile {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new PlanError(`the file is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(v))
    throw new PlanError('the file is an object with "was" and "tickets"');
  noOtherKeys(
    v,
    ["was", "tickets", "not_needed", "close_questions", "start_as_said"],
    "the file",
  );
  const { was, tickets, not_needed: rest = {}, close_questions: close } = v;
  if (
    !isObject(was) ||
    typeof was.title !== "string" ||
    typeof was.desc !== "string" ||
    typeof was.status !== "string" ||
    (was.prepared !== undefined && typeof was.prepared !== "string")
  )
    throw new PlanError(
      '"was" says how the ticket stood when the file was made: its title, desc and status, and prepared (the time) when it is prepared',
    );
  noOtherKeys(was, ["title", "desc", "status", "prepared"], "was");
  if (!Array.isArray(tickets) || !tickets.every(isObject) || tickets.length < 2)
    throw new PlanError('"tickets" is a list of at least two new tickets');
  if (!isObject(rest))
    throw new PlanError('"not_needed" is an object with steps and targets');
  noOtherKeys(rest, ["steps", "targets"], "not_needed");
  if (close !== undefined && typeof close !== "boolean")
    throw new PlanError('"close_questions" is true or false');
  const said = v.start_as_said;
  if (said !== undefined && typeof said !== "boolean")
    throw new PlanError('"start_as_said" is true or false');
  if (tickets.filter((x) => x.stays === true).length > 1)
    throw new PlanError("one ticket stays with the agent, not more");
  return {
    was: was as unknown as SplitFile["was"],
    tickets: tickets.map((x, i) =>
      about(`ticket ${i + 1}`, () => readTicket(x)),
    ),
    notNeeded: {
      steps: listOf(
        rest.steps,
        "not_needed.steps",
        isStep,
        "the original's step numbers",
      ),
      targets: listOf(
        rest.targets,
        "not_needed.targets",
        isText,
        "work item ids",
      ),
    },
    closeQuestions: close === true,
    startAsSaid: said === true,
  };
}

// ---------------------------------------------------------------------------
// The split

/** Refuse what is never split, whoever works on it. */
function checkSplittable(i: PlanItem): void {
  const why =
    i.hold !== undefined
      ? "is a decision; it is answered, never split"
      : i.kind === "rea"
        ? "is a REA task; it is never split"
        : i.withdrawn !== undefined
          ? "is withdrawn; there is nothing to split"
          : i.status === "done"
            ? "is done; its work is finished"
            : i.status === "review"
              ? "is in review; its work is finished"
              : undefined;
  if (why !== undefined) throw new PlanError(`${i.id} ${why}`);
}

function checkUnchanged(i: PlanItem, was: SplitFile["was"]): void {
  const now = [
    ...(i.status === was.status
      ? []
      : [`it is ${i.status} now, and the file says ${was.status}`]),
    ...(i.title === was.title ? [] : ["its title is another"]),
    ...(i.desc === was.desc ? [] : ["its details are others"]),
    ...(i.prepared?.at === was.prepared ? [] : ["it was prepared anew"]),
  ];
  if (now.length > 0)
    throw new PlanError(
      `${i.id} changed since the file was made: ${now.join("; ")}; read the plan again`,
    );
}

/** A step without what follows the last one in a description: the Files line and the line of an earlier split. */
const stepText = (text: string): string =>
  (text.split(/\n(?=[ \t]*Files:)|\n\s*\n(?=Split from )/i)[0] ?? "").trim();

/** Refuse unless each of `all` stands in one place: a ticket of the file, or under not_needed. */
function checkPlaces<T>(
  file: SplitFile,
  key: "steps" | "targets",
  all: { id: T; name: string }[],
  unknown: (id: T) => string,
): void {
  const places = new Map<T, string[]>();
  const put = (id: T, where: string) =>
    places.set(id, [...(places.get(id) ?? []), where]);
  file.tickets.forEach((t, i) => {
    for (const x of t[key] as unknown[])
      if (key === "targets" || typeof x === "number")
        put(x as T, `ticket ${i + 1}`);
  });
  for (const x of file.notNeeded[key] as unknown[]) put(x as T, "not_needed");
  for (const [id, where] of places) {
    const one = all.find((x) => x.id === id);
    if (one === undefined)
      throw new PlanError(`${where.join(" and ")}: ${unknown(id)}`);
    if (where.length > 1)
      throw new PlanError(
        `${one.name} goes to one ticket only, and the file has it in ${where.join(" and ")}`,
      );
  }
  const lost = all.filter((x) => !places.has(x.id));
  if (lost.length > 0)
    throw new PlanError(
      `${lost.map((x) => x.name).join("; ")}: no new ticket has ${lost.length === 1 ? "it; put it" : "them; put each"} in one, or in not_needed`,
    );
}

/** The description of a ticket of the file: what was typed, its files, its steps and, last, `from`. */
function descOf(t: SplitTicket, steps: readonly string[], from = "") {
  let head = t.desc;
  if (t.files !== undefined)
    head = withFilesLine(
      head,
      t.files.length === 0 ? "none" : t.files.join(", "),
    );
  const list =
    steps.length === 0
      ? ""
      : `Try it:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;
  if (steps.length > 0 && judgedSteps(list).length !== steps.length)
    throw new PlanError(
      `its steps are read as ${judgedSteps(list).length} and not as ${steps.length}: one has a number or "try it:" in it that begins a step; type that one anew`,
    );
  return [[head, list].filter((x) => x !== "").join("\n"), from]
    .filter((x) => x !== "")
    .join("\n\n");
}

const listed = (ids: readonly string[]): string =>
  ids.length < 2
    ? (ids[0] ?? "")
    : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;

const dayOf = (at: string): string => {
  const d = new Date(at);
  const month = d.toLocaleString("en-US", { month: "short" });
  return `${d.getDate()} ${month} ${d.getFullYear()}`;
};

/**
 * `plan` with ticket `id` split as `file` says at `at`, or a PlanError that says why it cannot be. `agent`: the one at
 * work on it.
 */
export function split(
  plan: Plan,
  id: string,
  file: SplitFile,
  work: SplitWork,
  at: string,
  agent?: SplitAgent,
): Split & { plan: Plan } {
  const old = requireTaskItem(plan, id);
  checkSplittable(old);
  checkUnchanged(old, file.was);
  const keep = file.tickets.findIndex((t) => t.stays);
  if (agent !== undefined && keep < 0)
    throw new PlanError(
      `an agent is working on ${id} (${agent.address}), and it goes on with one of the tickets: say which with "stays": true`,
    );
  if (agent === undefined && keep >= 0)
    throw new PlanError(
      `no agent is working on ${id} any more, so ticket ${keep + 1} cannot stay with one: take "stays" out, and look again at what becomes of ${id}`,
    );
  if (agent !== undefined && agent.says.length > 0 && !file.startAsSaid)
    throw new PlanError(
      `${agent.says.join(" ")} To split it all the same, say "start_as_said": true`,
    );
  const steps = judgedSteps(old).map((s) => stepText(s.text));
  checkPlaces(
    file,
    "steps",
    steps.map((s, i) => ({ id: i + 1, name: `step ${i + 1} "${s}"` })),
    (n) => `${id} has no step ${n}; it has ${steps.length}`,
  );
  const targets = plan.items.filter(
    (i) => i.level === "item" && i.parent === id && i.status !== "done",
  );
  checkPlaces(
    file,
    "targets",
    targets.map((t) => ({ id: t.id, name: `Target ${t.id} "${t.title}"` })),
    (t) => `${t} is no open Target of ${id}`,
  );
  const closed = agent === undefined && work.commits + work.uncommitted === 0;
  const questions = openHoldsFor(plan, id).map((q) => q.id);
  if (closed && questions.length > 0 && !file.closeQuestions)
    throw new PlanError(
      `${id} has an open question (${questions.join(", ")}), and the split closes ${id}: answer it first, or say "close_questions": true to close it as not needed`,
    );

  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const go = goOver(byId, old);
  const stands = go !== undefined && go.off !== true;
  const heldBack = stands && old.authorized?.off === true;
  const planet = ancestry(plan, id)[0];
  const intoClosed = planet !== undefined && closedNext(planet) !== undefined;
  const refs = Math.max(0, ...plan.items.map((i) => i.ref ?? 0));

  let next = plan;
  const made: PlanItem[] = [];
  const textOf = (k: number, from?: string): string => {
    const t = file.tickets[k] as SplitTicket;
    const its = t.steps.map((s) =>
      typeof s === "number" ? (steps[s - 1] as string) : s.trim(),
    );
    return about(`ticket ${k + 1}`, () => descOf(t, its, from));
  };
  // The id of each ticket of the file, in its order.
  const all: string[] = [];
  file.tickets.forEach((t, k) => {
    if (k === keep) {
      all.push(id);
      return;
    }
    const detail: Record<string, string> = {
      [SPLIT_KEY]: id,
      ...(agent === undefined ? {} : orderDetail(agent.order)),
    };
    if (intoClosed) detail[EXCEPTION_KEY] = "split";
    const moved = t.steps.some((s) => typeof s === "number");
    if (!moved || old.detail?.[TRY_CHECKED_KEY] !== undefined)
      detail[TRY_CHECKED_KEY] = "checked";
    // Part of the same ask, and with no work item for the same reason.
    const kept = [
      GATE_KEYS.fromAsk,
      ...(t.targets.length === 0 ? [GATE_KEYS.noItems] : []),
    ];
    for (const key of kept) {
      const v = old.detail?.[key];
      if (typeof v === "string") detail[key] = v;
    }
    const before = all.at(-1);
    const machine = agent?.machine ?? old.machine;
    const item: PlanItem = {
      id: nextId(next, "task", old.parent),
      level: "task",
      parent: old.parent,
      title: t.title,
      status: "backlog",
      desc: textOf(k, `Split from ${id}.`),
      created: at,
      ref: refs + k + 1,
      after: [
        ...(old.after ?? []),
        ...(t.afterPrevious && before !== undefined ? [before] : []),
      ],
      ...(old.priority === undefined ? {} : { priority: old.priority }),
      ...(machine === undefined ? {} : { machine }),
      ...(old.agent === undefined ? {} : { agent: old.agent }),
      ...(old.skills === undefined ? {} : { skills: old.skills }),
      notes: [
        {
          ts: at,
          by: "system",
          text: `Split from ${id}; its comments are there.`,
        },
      ],
      detail,
      detail_sources: Object.fromEntries(
        Object.keys(detail).map((key) => [key, "recorded"]),
      ),
      // The owner's split of a ticket at work starts its parts. Else, where its Ship's word was taken back for the
      // original, it is for its parts too. Each has a time of its own: marks that share one read as a press on what they
      // are in (`goFromMarks`).
      ...(agent !== undefined || heldBack
        ? {
            authorized: {
              at: new Date(Date.parse(at) + k + 1).toISOString(),
              ...(agent === undefined ? { off: true as const } : {}),
            },
          }
        : {}),
    };
    next = { ...next, items: [...next.items, item] };
    next =
      placeAmong(next, item.id, { below: made.at(-1)?.id ?? id }, at) ?? next;
    made.push(item);
    all.push(item.id);
  });

  const ids = made.map((i) => i.id);
  const home = new Map(
    file.tickets.flatMap((t, k) => t.targets.map((x) => [x, all[k] as string])),
  );
  const takenBack =
    agent === undefined && isAuthorized(old) && (closed || !startedSince(old));
  const top = `Split on ${dayOf(at)} into ${listed(ids)}.`;
  /** What the original says from now on: all it said, when it is closed; else no more than what is left of it. */
  const left = (): Pick<PlanItem, "title" | "desc" | "prepared"> => {
    const { title, desc, prepared } = old;
    if (closed) return { title, desc: `${top}\n${desc}`, prepared };
    if (agent === undefined)
      return {
        title,
        desc: `${top}\nAll that is left of it here is the work that its branch or its isolated copy holds already: land that, or withdraw this ticket. Build nothing more here; the new tickets do. What it said before is in its comments.`,
      };
    const t = file.tickets[keep] as SplitTicket;
    return {
      title: t.title,
      desc: `Split on ${dayOf(at)}: ${listed(ids)} ${ids.length === 1 ? "is a ticket of its" : "are tickets of their"} own now, and no part of this one.\n${textOf(keep)}`,
      ...(prepared === undefined || t.steps.length === 0
        ? {}
        : {
            prepared: {
              ...prepared,
              try: judgedSteps(textOf(keep)).map((s) => stepText(s.text)),
            },
          }),
    };
  };
  const followers: string[] = [];
  const carried: string[] = [];
  const items = next.items.map((i): PlanItem => {
    if (i.id === id) {
      const { prepared: _, ...rest } = i;
      const { prepared, ...now } = left();
      const before = closed
        ? ""
        : ` Before that it said:\n${i.title}\n${i.desc}`;
      const said: PlanItem = {
        ...rest,
        ...now,
        ...(prepared === undefined ? {} : { prepared }),
        notes: [
          ...(i.notes ?? []),
          { ts: at, by: "system", text: `Split into ${listed(ids)}.${before}` },
        ],
      };
      const edited = now.title === i.title ? ["desc"] : ["title", "desc"];
      const out = markEdited(said, edited, at);
      if (closed) return withdrawn(out, `split into ${ids.join(", ")}`, at);
      return takenBack ? { ...out, authorized: markAt(old, at, true) } : out;
    }
    const to = home.get(i.id);
    if (to !== undefined) {
      // Its order counted among the original's Targets only.
      const { order: _, ...target } = i;
      return { ...target, parent: to };
    }
    if (closed && questions.includes(i.id)) {
      const { until: _, ...hold } = i.hold as Hold;
      return {
        ...i,
        status: "done",
        hold: {
          ...hold,
          state: "answered",
          answer: {
            option: CUSTOM_OPTION,
            words: `${NOT_NEEDED} ${id} is split into ${listed(ids)}`,
            at,
            chosen: [],
            by: "first-mate",
          },
        },
      };
    }
    if (i.level !== "task" || i.status === "done") return i;
    if (i.lands_with === id) carried.push(i.id);
    if (!i.after?.includes(id)) return i;
    followers.push(i.id);
    return {
      ...i,
      after: i.after.flatMap((a) =>
        a !== id ? [a] : closed ? ids : [id, ...ids],
      ),
    };
  });
  return {
    plan: { ...next, items },
    id,
    closed,
    ...work,
    made: made.map((i) => ({ id: i.id, title: i.title })),
    followers,
    carried,
    questions,
    ...(old.status === "blocked"
      ? { blocked: old.blocked_reason ?? "no reason was given" }
      : {}),
    takenBack,
    ...(agent === undefined
      ? {}
      : {
          agent: {
            address: agent.address,
            keeps: (file.tickets[keep] as SplitTicket).title,
          },
        }),
    willStart: agent === undefined && stands && !heldBack ? ids : [],
    noFiles: all.filter((_, k) => file.tickets[k]?.files === undefined),
  };
}

// ---------------------------------------------------------------------------
// What stands outside the plan: its agent, its branch, its isolated copy

export interface SplitOptions extends PlanOptions {
  /** How herdr-core is asked for the ticket's agent; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
  /** Where the conversation of the ticket's agent is looked for; tests pass stand-ins. */
  fork?: Pick<ForkDeps, "home" | "ledger" | "classes" | "probe" | "preflight">;
  /** Asks another machine, where the agent runs, what `--check` says there; tests pass a stand-in. */
  checkOn?: (machine: string, project: string, id: string) => Promise<string>;
}

const reason = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/**
 * The terminal of the agent on `item`, or undefined when it has none. Where nobody can say, a ticket that was started is
 * refused; one that never was has none.
 */
async function agentOn(
  root: string,
  item: PlanItem,
  o: SplitOptions,
): Promise<string | undefined> {
  const platform = o.platform ?? (process.platform as Platform);
  const begun = item.started !== undefined || item.status === "doing";
  const unsure = (why: string) =>
    new PlanError(
      `cannot tell whether an agent is working on ${item.id}, which was started: ${why}`,
    );
  const ask = (c: InboxCore, spacedock: string) =>
    c.client.call("terminal.list", {
      labels: { [LABEL_TASK]: item.id, [LABEL_SPACEDOCK]: spacedock },
    });
  let core: InboxCore | undefined;
  let list: Awaited<ReturnType<typeof ask>>;
  try {
    const { charter } = loadCharter(root, { platform, home: o.home });
    core = await (o.core ?? defaultCore)();
    list = await ask(core, spacedockNameOf(charter, root, platform));
  } catch (e) {
    if (begun) throw unsure(reason(e));
    return undefined;
  } finally {
    core?.close();
  }
  const agent = list.terminals.find((t) => t.state !== "finished");
  if (agent !== undefined) return agent.address;
  // The machine it runs on is on the ticket since its start.
  const at = item.machine;
  const away = (list.machines ?? []).find(
    (m) =>
      m.state !== "connected" &&
      at !== undefined &&
      (sameMachine(at, m.name) || sameMachine(at, m.host ?? m.name)),
  );
  if (begun && away !== undefined)
    throw unsure(`its machine ${away.name} is not connected (${away.state})`);
  return undefined;
}

/** What the ticket's branch, here or on origin, and its isolated copy hold that the default branch does not. */
async function workOf(
  root: string,
  id: string,
  o: SplitOptions,
): Promise<SplitWork> {
  const git = async (...args: string[]) => {
    const r = await runGitFree(root, args);
    if (r.code !== 0)
      throw new PlanError(
        `cannot tell what the branch of ${id} holds: ${r.err || r.code}`,
      );
    return r.out.trim();
  };
  const branch = `${BERTH_BRANCH_PREFIX}${id}`;
  const refs = await git(
    "for-each-ref",
    "--format=%(refname)",
    `refs/heads/${branch}`,
    `refs/remotes/origin/${branch}`,
  );
  let commits = 0;
  if (refs !== "") {
    const { main, branches } = await openBranches(root);
    const tip = branches.get(id);
    if (tip !== undefined)
      commits = Number(
        await git("rev-list", "--count", tip, "--not", main.tip),
      );
  }
  try {
    const berth = inspectBerth(root, id, {
      platform: o.platform,
      home: o.home,
    });
    // Commits on no branch at all are in the copy alone.
    const loose = berth?.unmerged.find((u) => u.branch === null);
    return {
      commits: commits + (loose?.commits.length ?? 0),
      uncommitted: berth?.uncommitted.length ?? 0,
    };
  } catch (e) {
    if (e instanceof BerthError)
      throw new PlanError(
        `cannot tell what the isolated copy of ${id} holds: ${e.message}`,
      );
    throw e;
  }
}

/** `fleetctl task split <id> --check --json` on the machine the agent runs on. */
async function checkOnMachine(
  machine: string,
  project: string,
  id: string,
): Promise<string> {
  const { fleetctlOnMachine, spacedockRootOn } = await import("./director.ts");
  const there = await spacedockRootOn(machine, project);
  if ("error" in there) throw new PlanError(there.error);
  const args = ["task", "split", id, "--check", "--json", "--root", there.root];
  const r = await fleetctlOnMachine(machine, args);
  if (r.code !== 0)
    throw new PlanError(
      `${machine} said: ${r.out.trim().split(/\r?\n/).at(-1) || (r.code ?? "nothing in time")}`,
    );
  return r.out.slice(r.out.indexOf("{"), r.out.lastIndexOf("}") + 1);
}

/** What the agents of the parts of `item` would start from, whose agent is at `address`. */
async function agentStart(
  root: string,
  item: PlanItem,
  address: string,
  o: SplitOptions,
): Promise<SplitAgent> {
  const { id } = item;
  const platform = o.platform ?? (process.platform as Platform);
  const away = awayOf(address);
  if (away !== undefined) {
    // Its conversation, its isolated copy and the record of its start are on its own machine.
    const { charter } = loadCharter(root, { platform, home: o.home });
    const name = spacedockNameOf(charter, root, platform);
    let agent: SplitAgent | null;
    try {
      const text = await (o.checkOn ?? checkOnMachine)(away, name, id);
      ({ agent } = JSON.parse(text) as { agent: SplitAgent | null });
    } catch (e) {
      throw new PlanError(
        `cannot tell what the new agents of ${id} would start from on ${away}, where its agent runs: ${reason(e)}`,
      );
    }
    if (agent === null)
      throw new PlanError(
        `${away} does not know the agent that works on ${id} (${address}); try again`,
      );
    return { ...agent, address };
  }
  const says: string[] = [];
  const order: CopyOrder = { from: id };
  try {
    const { cls, model } = forkSource(
      { task: id, repo: root },
      {
        platform,
        ...(o.home === undefined ? {} : { home: o.home }),
        ...o.fork,
      },
    );
    order.class = cls.name;
    if (model !== undefined) order.model = model;
  } catch (e) {
    order.fresh = reason(e);
    says.push(
      `The conversation of its agent cannot be copied: ${order.fresh}. Each new agent starts a new conversation, with its own ticket as the brief.`,
    );
  }
  const git = async (at: string, ...args: string[]): Promise<string> => {
    const r = await runGitFree(at, args);
    if (r.code !== 0)
      throw new PlanError(
        `cannot tell what the agent of ${id} has pushed: ${r.err || r.code}`,
      );
    return r.out.trim();
  };
  const pushed = lastPushedCommit(root, id);
  if (pushed !== null) order.commit = pushed;
  const { berth, uncommitted } = inspectBerth(root, id, {
    platform,
    home: o.home,
  }) ?? { berth: undefined, uncommitted: [] };
  const { main } = await openBranches(root);
  const head =
    berth === undefined || berth.state === "missing"
      ? undefined
      : await git(berth.path, "rev-parse", "HEAD");
  const ahead =
    head === undefined
      ? 0
      : Number(
          await git(
            root,
            "rev-list",
            "--count",
            head,
            "--not",
            pushed ?? main.tip,
          ),
        );
  if (ahead + uncommitted.length > 0)
    says.push(
      `Its agent has work that is not pushed yet, and the new agents start without it: from ${pushed === null ? `${main.name}, as it has pushed nothing` : "its last pushed commit"}.`,
    );
  return {
    address,
    machine: item.machine ?? thisSector(),
    order,
    says,
  };
}

/** What a split of ticket `id` meets now: the agent at work on it and what the others would start from. Only reads. */
export async function checkSplit(
  root: string,
  id: string,
  o: SplitOptions = {},
): Promise<{ id: string; agent: SplitAgent | null }> {
  const item = requireTaskItem(requirePlan(root, o), id);
  checkSplittable(item);
  const address = await agentOn(root, item, o);
  return {
    id,
    agent:
      address === undefined ? null : await agentStart(root, item, address, o),
  };
}

/** The line in the inbox of the agent that keeps `id`, short enough for one message. */
export function keepsLine(
  s: Pick<Split, "id" | "made">,
  keeps: string,
): string {
  const cut = (t: string, n: number) =>
    t.length <= n ? t : `${t.slice(0, n - 3)}...`;
  const say = (n: number) => {
    const others = s.made.map((m) =>
      n === 0 ? m.id : `${m.id} "${cut(m.title, n)}"`,
    );
    return `The owner split your ticket. You keep ${s.id}, which is now only: "${cut(keeps, Math.max(n, 40))}" (read it anew: fleetctl plan show ${s.id}). Not yours any more, each with an agent of its own: ${others.join(", ")}. Do no more work on those; what you have done stays on your branch. Go on with what you keep.`;
  };
  for (const n of [200, 100, 60, 30, 0])
    if (say(n).length <= MAX_LINE) return say(n);
  return `The owner split your ticket. You keep only what ${s.id} says now: read it anew with fleetctl plan show ${s.id}. The ${s.made.length} tickets it names first are not yours any more. What you have done stays on your branch.`;
}

/** Split ticket `id` of the plan of `root` as `text` (the file) says. `warnings`: what did not follow the save. */
export async function splitTask(
  root: string,
  id: string,
  text: string,
  o: SplitOptions = {},
): Promise<Split & { warnings: string[] }> {
  const file = parseSplit(text);
  const item = requireTaskItem(requirePlan(root, o), id);
  checkSplittable(item);
  const address = await agentOn(root, item, o);
  const agent =
    address === undefined
      ? undefined
      : await agentStart(root, item, address, o);
  const work = await workOf(root, id, o);
  const at = (o.planNow?.() ?? new Date()).toISOString();
  const done = await updatePlan(
    root,
    withdrawingTask(answeringDecision(o)),
    (current) => {
      if (current === undefined)
        throw new PlanError("no plan in this repository yet");
      const { plan, ...result } = split(current, id, file, work, at, agent);
      return { plan, result };
    },
  );
  const warnings: string[] = [];
  if (done.agent !== undefined)
    try {
      await sendInbox(root, id, keepsLine(done, done.agent.keeps), {
        ...(o.platform === undefined ? {} : { platform: o.platform }),
        ...(o.home === undefined ? {} : { home: o.home }),
      });
    } catch (e) {
      warnings.push(
        `the agent on ${id} was not told what it keeps: ${reason(e)}; tell it with fleetctl inbox send ${id} "<line>"`,
      );
    }
  if (done.closed)
    for (const q of done.questions)
      try {
        await recordDecision(root, q, o);
      } catch (e) {
        warnings.push(
          `${q} is closed, but its decision file was not written: ${reason(e)}`,
        );
      }
  return { ...done, warnings };
}

const count = (n: number, one: string): string =>
  `${n} ${one}${n === 1 ? "" : "s"}`;

/** What a split did, in the words the command prints. */
export function splitLines(s: Split): string[] {
  const { id } = s;
  const made = s.made.map((m) => m.id);
  const held = [
    ...(s.commits > 0 ? [`its branch has ${count(s.commits, "commit")}`] : []),
    ...(s.uncommitted > 0
      ? [
          `its isolated copy has ${count(s.uncommitted, "change")} not committed`,
        ]
      : []),
  ];
  return [
    ...s.made.map((m) => `made ${m.id} (${m.title})`),
    s.agent !== undefined
      ? `${id} stays with its agent (${s.agent.address}), now as "${s.agent.keeps}"; it is told so in its inbox`
      : s.closed
        ? `closed ${id}: split into ${made.join(", ")}`
        : `${id} is not closed: ${held.join(", and ")}. They stay with ${id}: land it, or withdraw it yourself`,
    ...(s.blocked === undefined ? [] : [`${id} was blocked: ${s.blocked}`]),
    ...(s.followers.length === 0
      ? []
      : [
          `now waiting for ${listed(s.closed ? made : [id, ...made])}: ${s.followers.join(", ")}`,
        ]),
    ...(s.questions.length === 0
      ? []
      : [
          s.closed
            ? `closed its questions as not needed: ${s.questions.join(", ")}`
            : `${count(s.questions.length, "open question")} ${s.questions.length === 1 ? "stays" : "stay"} with ${id}: ${s.questions.join(", ")}`,
        ]),
    ...s.carried.map((c) =>
      s.closed
        ? `${c} was to land with ${id}, which is closed: say what carries it now with fleetctl task lands-with ${c} <id>, or --clear`
        : `${c} still lands with ${id}`,
    ),
    ...(s.takenBack
      ? [
          `the owner's word to start ${id} is taken back; it is not carried over to the new ones`,
        ]
      : []),
    ...(s.willStart.length === 0
      ? []
      : [
          `${listed(s.willStart)} will start: what they are in is authorized; fleetctl task authorize <id> --off takes one back`,
        ]),
    ...s.noFiles.map(
      (x) =>
        `${x} does not say which files it will change, which the Director needs: fleetctl plan set ${x} --files "<file or folder>, ..."`,
    ),
  ];
}
