// `fleetctl task split <id> --file <json>` (task P33.SS1.SH2.T8): a ticket nobody is working on becomes two or more new
// ones in the same Ship, in one save or not at all. The original keeps its id and all that is tied to it. It is closed as
// "split into ..." unless its branch or its isolated copy holds work, which stays with it: a split throws nothing away.
//
// The file: { "was": { title, desc, status, prepared? }, "tickets": [{ title, desc?, steps?, files?, targets?,
//             after_previous? }], "not_needed"?: { steps?, targets? }, "close_questions"?: true }
//   - `was` is the original as the file's maker read it (`prepared` is its `prepared.at`); one changed since is refused.
//   - `steps` are the original's try-it steps by their place in its list, from 1, and new ones as text.
//   - `targets` are ids of the original's open work items. Each step and each open Target goes to one ticket or stands
//     under `not_needed`.
//   - `close_questions` closes the original's open questions as not needed, where the original is closed.
import { BERTH_BRANCH_PREFIX, BerthError, inspectBerth } from "./berth.ts";
import { ancestry } from "./chain.ts";
import { loadCharter } from "./charter.ts";
import { openBranches, taskFiles, withFilesLine } from "./clashes.ts";
import { recordDecision } from "./decision-files.ts";
import { LABEL_SPACEDOCK, LABEL_TASK, spacedockNameOf } from "./dispatch.ts";
import { sameMachine } from "./dispatch-template.ts";
import { runGitFree } from "./git-run.ts";
import { CUSTOM_OPTION, NOT_NEEDED } from "./hold.ts";
import { defaultCore, type InboxCore } from "./inbox.ts";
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
}

export interface SplitFile {
  was: { title: string; desc: string; status: string; prepared?: string };
  tickets: SplitTicket[];
  notNeeded: { steps: number[]; targets: string[] };
  closeQuestions: boolean;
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
  const { title, desc = "", after_previous: after = false } = x;
  noOtherKeys(
    x,
    ["title", "desc", "steps", "files", "targets", "after_previous"],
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
    ["was", "tickets", "not_needed", "close_questions"],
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

/** The description of a new ticket: what was typed, its files, its steps and where it came from. */
function descOf(t: SplitTicket, steps: readonly string[], from: string) {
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
  return [
    [head, list].filter((x) => x !== "").join("\n"),
    `Split from ${from}.`,
  ]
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

/** `plan` with ticket `id` split as `file` says at `at`, or a PlanError that says why it cannot be. */
export function split(
  plan: Plan,
  id: string,
  file: SplitFile,
  work: SplitWork,
  at: string,
): Split & { plan: Plan } {
  const old = requireTaskItem(plan, id);
  checkSplittable(old);
  checkUnchanged(old, file.was);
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
  const closed = work.commits + work.uncommitted === 0;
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
  file.tickets.forEach((t, k) => {
    const detail: Record<string, string> = { [SPLIT_KEY]: id };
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
    const before = made.at(-1);
    const item: PlanItem = {
      id: nextId(next, "task", old.parent),
      level: "task",
      parent: old.parent,
      title: t.title,
      status: "backlog",
      desc: about(`ticket ${k + 1}`, () =>
        descOf(
          t,
          t.steps.map((s) =>
            typeof s === "number" ? (steps[s - 1] as string) : s.trim(),
          ),
          id,
        ),
      ),
      created: at,
      ref: refs + k + 1,
      after: [
        ...(old.after ?? []),
        ...(t.afterPrevious && before !== undefined ? [before.id] : []),
      ],
      ...(old.priority === undefined ? {} : { priority: old.priority }),
      ...(old.machine === undefined ? {} : { machine: old.machine }),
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
      // Its Ship's word was taken back for the original, so for its parts too. Each has a time of its own: marks that
      // share one read as a press on what they are in (`goFromMarks`).
      ...(heldBack
        ? {
            authorized: {
              at: new Date(Date.parse(at) + k + 1).toISOString(),
              off: true as const,
            },
          }
        : {}),
    };
    next = { ...next, items: [...next.items, item] };
    next = placeAmong(next, item.id, { below: before?.id ?? id }, at) ?? next;
    made.push(item);
  });

  const ids = made.map((i) => i.id);
  const home = new Map(
    file.tickets.flatMap((t, k) => t.targets.map((x) => [x, ids[k] as string])),
  );
  const takenBack = isAuthorized(old) && (closed || !startedSince(old));
  const followers: string[] = [];
  const carried: string[] = [];
  const items = next.items.map((i): PlanItem => {
    if (i.id === id) {
      const said: PlanItem = {
        ...i,
        desc: `Split on ${dayOf(at)} into ${listed(ids)}.\n${i.desc}`,
        notes: [
          ...(i.notes ?? []),
          { ts: at, by: "system", text: `Split into ${listed(ids)}.` },
        ],
      };
      const out = markEdited(said, ["desc"], at);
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
    willStart: stands && !heldBack ? ids : [],
    noFiles: ids.filter((_, k) => file.tickets[k]?.files === undefined),
  };
}

// ---------------------------------------------------------------------------
// What stands outside the plan: its agent, its branch, its isolated copy

export interface SplitOptions extends PlanOptions {
  /** How herdr-core is asked for the ticket's agent; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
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
  const agent = await agentOn(root, item, o);
  if (agent !== undefined)
    throw new PlanError(
      `${id} is not split: an agent is working on it (${agent}); split it when the agent is done or stopped`,
    );
  const work = await workOf(root, id, o);
  const at = (o.planNow?.() ?? new Date()).toISOString();
  const done = await updatePlan(
    root,
    withdrawingTask(answeringDecision(o)),
    (current) => {
      if (current === undefined)
        throw new PlanError("no plan in this repository yet");
      const { plan, ...result } = split(current, id, file, work, at);
      return { plan, result };
    },
  );
  const warnings: string[] = [];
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
    s.closed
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
