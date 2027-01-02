// Every ask goes through grill, spec and tickets (D32, task P29.SS1.SH1.T1). `fleetctl ask "<the ask>"` keeps the ask
// exactly as given, on its Task and in the ledger, and hands it to the Orchestrator. It starts no agent.
//   - With `--new-planet` the ask is a new goal and gets a Planet. Otherwise it gets a Space Station of its own under the
//     project's standing Ad hoc Planet, or under the one `--under` names. `fleetctl bug add` uses the Bugs Planet.
//   - Each starts with a Ship "Intake" that holds one grill, spec and tickets Task (`isGrillTask` in src/brief.ts, so its
//     brief has the grill's stages) and no Scans.
//   - `fleetctl plan tickets <intake task> --file <json>` makes the tickets the Tasks of build Ships. They stay in
//     backlog, and src/plan-gate.ts refuses their start, until the owner's go: `fleetctl task authorize`.
import { randomUUID } from "node:crypto";
import { suggestableTemplates, suggestTemplate } from "./agent-suggest.ts";
import { slug } from "./assimilation.ts";
import { isGrillTask } from "./brief.ts";
import { withFilesLine } from "./clashes.ts";
import { getFleetHome, listSpacedocks, repoName } from "./fleet-home.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import { GATE_KEYS } from "./plan-gate.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import {
  ADHOC_TITLE,
  type Level,
  nextId,
  type Plan,
  PlanError,
  type PlanItem,
  PRIORITIES,
  type Priority,
  TITLE_MAX,
  TRY_CHECKED_KEY,
  updatePlan,
} from "./plan-store.ts";
import { proposeTickets } from "./project-new-plan.ts";
import { ReportError, resolveSpacedock } from "./report.ts";
import { addRefusal } from "./try-it-steps.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

export const INTAKE_TITLE = "Intake";
export const ASK_EVENT = "ask.recorded";
export const TICKETS_EVENT = "ask.tickets";
/** At most this many Space Stations in a Planet made for an ask. */
export const MAX_STATIONS = 5;

/** Keys of an Intake Task's `detail`. They travel with the plan. */
export const ASK_KEYS = {
  /** The ask, exactly as given. */
  ask: "ask",
  /** The folder of its grill record, spec and tickets. */
  folder: "ask_folder",
  /** When its tickets became Tasks. */
  tickets: "ask_tickets",
  /** Why there is nothing to build. */
  nothing: "ask_nothing_to_build",
} as const;

/** A PlanError, so every command that changes a plan says it as it says its own. */
export class AskError extends PlanError {}

export type AskPlace =
  | { newPlanet: true }
  /** The id or the title of a Planet in the plan. */
  | { under: string }
  /** A standing Planet, found by its title and made on first use. */
  | { standing: string };

export interface IntakeInput {
  /** The ask, exactly as given. */
  ask: string;
  place: AskPlace;
  /** The name of what is asked; default: the ask's first line with words in it. */
  title?: string;
  priority?: Priority;
  /** The agent the ask was meant for (FleetView's start of an agent with no Task). */
  assignee?: string;
  /** The template the Intake Task's agent is built from. */
  agent: string;
}

export interface Intake {
  planet: string;
  station: string;
  ship: string;
  task: string;
  title: string;
}

/** A text an item's `detail` holds. */
export function detailText(
  i: PlanItem | undefined,
  key: string,
): string | undefined {
  const v = i?.detail?.[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

function withDetail(i: PlanItem, more: Record<string, string>): PlanItem {
  const sources = Object.fromEntries(
    Object.keys(more).map((k) => [k, "recorded"]),
  );
  return {
    ...i,
    detail: { ...(i.detail ?? {}), ...more },
    detail_sources: { ...(i.detail_sources ?? {}), ...sources },
  };
}

const short = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;

/** What an ask is called: its first line with words in it. */
export function askTitle(ask: string): string {
  const line = ask.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return short(line.replace(/\s+/g, " ").trim(), 120);
}

/** Adds items to the end of a plan, each with the next id. */
function adder(plan: Plan, at: string) {
  const items = [...plan.items];
  let ref = Math.max(0, ...items.map((i) => i.ref ?? 0));
  const add = (
    level: Level,
    parent: string | null,
    title: string,
    more: Partial<PlanItem> = {},
  ): PlanItem => {
    const item: PlanItem = {
      id: nextId({ ...plan, items }, level, parent),
      level,
      parent,
      title,
      status: "todo",
      desc: "",
      created: at,
      ...(level === "task"
        ? { ref: ++ref, after: [], priority: "normal" as const }
        : {}),
      ...more,
    };
    items.push(item);
    return item;
  };
  return { items, add };
}

function planetNamed(plan: Plan, name: string): PlanItem {
  const want = name.trim().toLowerCase();
  const planets = plan.items.filter((i) => i.level === "epic");
  const byId = planets.find((i) => i.id.toLowerCase() === want);
  if (byId !== undefined) return byId;
  const hits = planets.filter((i) => i.title.trim().toLowerCase() === want);
  if (hits.length === 1) return hits[0] as PlanItem;
  throw new AskError(
    hits.length === 0
      ? `no Planet "${name}" in this plan (list them with fleetctl plan list --level epic)`
      : `${hits.map((i) => i.id).join(" and ")} are both named "${name}"; give the id`,
  );
}

function intakeDesc(ask: string, folder: string, alone: boolean): string {
  const stations = alone
    ? "one Space Station: this ask's own"
    : `at most ${MAX_STATIONS} Space Stations; the first is the one this Task is in`;
  return [
    "The ask, exactly as given:",
    ask,
    "",
    "There are no Scans: grill the ask against this project's code and docs.",
    `Everything goes under ${folder}/. Where the stages below name docs/assimilations/<assimilation>/spec.md, write ${folder}/spec.md`,
    `1. ${folder}/grill.md: every question with its answer. Answer yourself what the ask, the code and the docs answer. Report each question that is left with fleetctl report needs-decision, never as a held round (fleetctl hold): it goes up one level at a time. With nothing open, write "no open questions" with your reasons and go straight on.`,
    `2. ${folder}/spec.md: the spec.`,
    `3. ${folder}/tickets.json: the tickets. Add them with fleetctl plan tickets <this Task's id> --file ${folder}/tickets.json (${stations}). With nothing to build: fleetctl plan tickets <this Task's id> --nothing "<why>".`,
    'Each "try" step of a ticket names a command that reads or tests, in backticks, or says "by eye in the window".',
    "Build nothing here. The tickets wait for the owner's go.",
    "",
    `Files: ${folder}/`,
  ].join("\n");
}

/** The plan with the ask's Planet or Space Station, its Intake Ship and its one Task. */
export function withIntake(
  plan: Plan,
  input: IntakeInput,
  at: string,
): { plan: Plan; result: Intake } {
  if (input.ask.trim() === "") throw new AskError("the ask needs words");
  const title = askTitle(input.title ?? input.ask);
  if (title === "") throw new AskError("the title needs words");
  const { items, add } = adder(plan, at);
  const { place } = input;
  let planet: PlanItem;
  if ("newPlanet" in place) planet = add("epic", null, title);
  else if ("under" in place) planet = planetNamed(plan, place.under);
  else
    planet =
      items.find((i) => i.level === "epic" && i.title === place.standing) ??
      add("epic", null, place.standing);
  const alone = !("newPlanet" in place);
  const station = add("feature", planet.id, alone ? title : INTAKE_TITLE);
  const ship = add("sprint", station.id, INTAKE_TITLE, {
    desc: "The ask's grill, spec and tickets. Nothing is built before it.",
  });
  const taken = new Set(items.map((i) => detailText(i, ASK_KEYS.folder)));
  const base = `.scratch/${slug(title) || "ask"}`;
  let folder = base;
  for (let n = 2; taken.has(folder); n++) folder = `${base}-${n}`;
  const task = add(
    "task",
    ship.id,
    short(`Grill, spec and tickets: ${title}`, TITLE_MAX),
    {
      desc: intakeDesc(input.ask, folder, alone),
      priority: input.priority ?? "normal",
      agent: input.agent,
      ...(input.assignee === undefined ? {} : { assignee: input.assignee }),
      // A grill needs judgement, so it runs on opus whatever the template's own model is.
      prepared: {
        at,
        model: "opus",
        try: [
          `\`test -s ${folder}/grill.md\`: every question has an answer, or it says "no open questions" with the reasons`,
          `\`test -s ${folder}/spec.md\`: it covers the whole ask`,
          `\`ls ${folder}\`, then fleetctl plan list: the tickets are Tasks of build Ships, in backlog`,
        ],
      },
    },
  );
  items[items.length - 1] = withDetail(task, {
    [ASK_KEYS.ask]: input.ask,
    [ASK_KEYS.folder]: folder,
    [TRY_CHECKED_KEY]: "checked",
  });
  return {
    plan: { ...plan, items },
    result: {
      planet: planet.id,
      station: station.id,
      ship: ship.id,
      task: task.id,
      title,
    },
  };
}

/** The template an Intake Task is built from: the one that grills when there is one, else `builder`, named outright. */
export function intakeAgent(root: string, home?: string): string {
  return (
    suggestTemplate(
      suggestableTemplates({
        repoRoot: root,
        ...(home === undefined ? {} : { home }),
      }),
      { title: "Grill, spec and tickets" },
    ).slug ?? "builder"
  );
}

export interface RecordOptions extends LedgerOptions {
  now?: () => Date;
  /** Who asked, as the ledger names them. */
  actor?: string;
  /** The project's name, as its fleet knows it. */
  project: string;
  fleetHome?: string;
  err?: (line: string) => void;
}

/** What the Orchestrator is told: a wake, which the First Mate takes while no Orchestrator runs. */
function tellOrchestrator(
  line: string,
  o: Pick<RecordOptions, "project" | "fleetHome" | "now" | "err">,
): void {
  try {
    enqueueWake(wakeQueuePaths(o.fleetHome ?? getFleetHome()), {
      id: `ask-${randomUUID()}`,
      ts: (o.now?.() ?? new Date()).toISOString(),
      spacedock: o.project,
      state: "ask",
      line,
      reason: "terminal-verb",
    });
  } catch (e) {
    // The ask is in the plan and the ledger; only the wake is missing, and that is said.
    o.err?.(
      `fleetctl ask: the Orchestrator was not told: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** Writes an ask that has its Intake to the ledger, word for word, and hands it to the Orchestrator. */
export async function handOver(
  root: string,
  ask: string,
  made: Intake,
  o: RecordOptions,
): Promise<void> {
  await appendEvent(
    root,
    { kind: ASK_EVENT, actor: o.actor ?? "owner", data: { ask, ...made } },
    o,
  );
  tellOrchestrator(
    `a new ask, "${short(made.title, 80)}": its Intake is ${made.task}, under Planet ${made.planet}. Read it with fleetctl task show ${made.task}`,
    o,
  );
}

/** Makes the Intake of an ask in the project's plan, records the ask and hands it over. */
export async function recordAsk(
  root: string,
  input: Omit<IntakeInput, "agent">,
  o: RecordOptions,
): Promise<Intake> {
  const agent = intakeAgent(root, o.home);
  const at = (o.now?.() ?? new Date()).toISOString();
  const made = await updatePlan(root, o, (stored) =>
    withIntake(stored ?? emptyPlan(o.project), { ...input, agent }, at),
  );
  await handOver(root, input.ask, made, o);
  return made;
}

// ---------------------------------------------------------------------------
// The tickets

export interface Ticket {
  title: string;
  desc: string;
  files: string;
  try: string[];
  /** Numbers of earlier tickets, counted from 1 through the whole file, that come first. */
  after: number[];
  priority: Priority;
  items: string[];
}
export interface TicketStation {
  title: string;
  ships: { title: string; tickets: Ticket[] }[];
}

export const TICKETS_FORM =
  '{"stations":[{"title":"...","ships":[{"title":"...","tickets":[{"title":"...","desc":"...","files":"src/a.ts, test/a.test.ts","try":["<step>"],"after":[1],"priority":"normal","items":["<work item>"]}]}]}]}';

/** The tickets of a file; every problem is named with its place. */
export function parseTickets(raw: string): TicketStation[] {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch (e) {
    throw new AskError(
      `the tickets are not valid JSON: ${(e as Error).message}`,
    );
  }
  const problems: string[] = [];
  const rec = (x: unknown): Record<string, unknown> =>
    typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {};
  const words = (x: unknown, at: string): string => {
    if (typeof x === "string" && x.trim() !== "") return x.trim();
    problems.push(`${at} needs words`);
    return "";
  };
  const title = (x: unknown, at: string): string => {
    const t = words(x, at);
    if (t.length > TITLE_MAX || /[\r\n]/.test(t))
      problems.push(`${at} is one line of at most ${TITLE_MAX} characters`);
    return t;
  };
  const list = (x: unknown, at: string): unknown[] => {
    if (Array.isArray(x) && x.length > 0) return x;
    problems.push(`${at} needs a list with at least one entry`);
    return [];
  };
  let n = 0;
  const ticket = (t: unknown, at: string): Ticket => {
    const r = rec(t);
    n++;
    const after = r.after ?? [];
    const earlier =
      Array.isArray(after) &&
      after.every((k) => Number.isInteger(k) && k >= 1 && k < n);
    if (!earlier)
      problems.push(
        `${at}.after takes the numbers of earlier tickets (this is ticket ${n})`,
      );
    const priority = r.priority ?? "normal";
    if (!(PRIORITIES as readonly unknown[]).includes(priority))
      problems.push(`${at}.priority is one of ${PRIORITIES.join(", ")}`);
    const items = r.items === undefined ? [] : list(r.items, `${at}.items`);
    return {
      title: title(r.title, `${at}.title`),
      desc: words(r.desc, `${at}.desc`),
      files: words(r.files, `${at}.files`),
      try: list(r.try, `${at}.try`).map((x, i) => words(x, `${at}.try[${i}]`)),
      after: earlier ? (after as number[]) : [],
      priority: priority as Priority,
      items: items.map((x, i) => title(x, `${at}.items[${i}]`)),
    };
  };
  const stations = list(rec(v).stations, "stations").map((s, a) => ({
    title: title(rec(s).title, `stations[${a}].title`),
    ships: list(rec(s).ships, `stations[${a}].ships`).map((h, b) => {
      const at = `stations[${a}].ships[${b}]`;
      return {
        title: title(rec(h).title, `${at}.title`),
        tickets: list(rec(h).tickets, `${at}.tickets`).map((t, c) =>
          ticket(t, `${at}.tickets[${c}]`),
        ),
      };
    }),
  }));
  if (problems.length > 0)
    throw new AskError(
      `the tickets need work: ${problems.join("; ")}. The form: ${TICKETS_FORM}`,
    );
  return stations;
}

/** The Intake Task `id` names, still waiting for its tickets. */
function openIntake(plan: Plan, id: string): PlanItem {
  const task = plan.items.find((i) => i.id.toLowerCase() === id.toLowerCase());
  if (task === undefined) throw new AskError(`no item ${id} in this plan`);
  if (detailText(task, ASK_KEYS.ask) === undefined || !isGrillTask(plan, task))
    throw new AskError(
      `${task.id} is not an Intake Task; tickets come from the grill of an ask (fleetctl ask)`,
    );
  if (detailText(task, ASK_KEYS.tickets) !== undefined)
    throw new AskError(`${task.id} has its tickets already`);
  if (detailText(task, ASK_KEYS.nothing) !== undefined)
    throw new AskError(`${task.id} was closed with nothing to build`);
  return task;
}

/** The plan with the tickets as Tasks of build Ships, all waiting for the owner's go. */
export function withTickets(
  plan: Plan,
  id: string,
  stations: TicketStation[],
  at: string,
): { plan: Plan; result: { tasks: string[]; stations: string[] } } {
  const intake = openIntake(plan, id);
  const ship = plan.items.find((i) => i.id === intake.parent);
  const own = plan.items.find((i) => i.id === ship?.parent);
  if (own === undefined)
    throw new AskError(`${intake.id} is in no Space Station`);
  // A new goal's Intake stands in a Space Station of its own; a small ask's Space Station is the ask itself.
  const newGoal = own.title === INTAKE_TITLE;
  if (!newGoal && stations.length > 1)
    throw new AskError(
      `${stations.length} Space Stations, and this ask is one Space Station (${own.id}): put its Ships in one, or ask for it as a new goal (fleetctl ask --new-planet)`,
    );
  if (stations.length > MAX_STATIONS)
    throw new AskError(
      `${stations.length} Space Stations, and a Planet has at most ${MAX_STATIONS}: join some, or leave the rest for an ask of its own`,
    );
  const { items, add } = adder(plan, at);
  const put = (i: PlanItem) => {
    items[items.findIndex((x) => x.id === i.id)] = i;
  };
  const tasks: string[] = [];
  const made: string[] = [];
  // Each ticket's steps are held to the rule of `task add`; with one refused, nothing is written.
  const refused: string[] = [];
  stations.forEach((s, n) => {
    // The Intake's own Space Station is the first of the build, so the Planet never holds more than its most.
    if (n === 0 && newGoal) put({ ...own, title: s.title });
    const station = n === 0 ? own.id : add("feature", own.parent, s.title).id;
    made.push(station);
    for (const h of s.ships) {
      const build = add("sprint", station, h.title, { status: "backlog" });
      for (const t of h.tickets) {
        const steps = t.try.map((x, i) => `${i + 1}. ${x}`).join("\n");
        const task = add("task", build.id, t.title, {
          status: "backlog",
          desc: withFilesLine(`${t.desc}\n\nTry it:\n${steps}`, t.files),
          // The Intake first: its spec lands before anything is built from it.
          after: [intake.id, ...t.after.map((k) => tasks[k - 1] as string)],
          priority: t.priority,
        });
        put(
          withDetail(task, {
            [GATE_KEYS.fromAsk]: intake.id,
            [TRY_CHECKED_KEY]: "checked",
          }),
        );
        tasks.push(task.id);
        const why = addRefusal(task.desc, task.id);
        if (why !== undefined)
          refused.push(`ticket ${tasks.length} "${t.title}": ${why}`);
        for (const x of t.items) add("item", task.id, x);
      }
    }
  });
  if (refused.length > 0)
    throw new AskError(`the tickets need work:\n${refused.join("\n")}`);
  put(withDetail(intake, { [ASK_KEYS.tickets]: at }));
  return { plan: { ...plan, items }, result: { tasks, stations: made } };
}

/** `fleetctl plan tickets`: the lines it prints. */
export async function addAskTickets(
  root: string,
  id: string,
  from: { tickets: string } | { nothing: string },
  o: RecordOptions,
): Promise<string[]> {
  const at = (o.now?.() ?? new Date()).toISOString();
  const need = (p: Plan | undefined): Plan => {
    if (p === undefined) throw new AskError("no plan in this repository yet");
    return p;
  };
  const record = (data: Record<string, unknown>) =>
    appendEvent(
      root,
      {
        kind: TICKETS_EVENT,
        actor: o.actor ?? "agent",
        data: { intake: id, ...data },
      },
      o,
    );
  if ("nothing" in from) {
    const why = from.nothing.trim();
    if (why === "") throw new AskError("--nothing needs the reason");
    await updatePlan(root, o, (stored) => {
      const plan = need(stored);
      const task = openIntake(plan, id);
      const items = plan.items.map((i) =>
        i.id === task.id ? withDetail(i, { [ASK_KEYS.nothing]: why }) : i,
      );
      return { plan: { ...plan, items }, result: null };
    });
    await record({ nothing: why });
    return [`${id}: nothing to build: ${why}`];
  }
  // A new project's tickets become a proposal, not work (src/project-new-plan.ts).
  const proposed = await proposeTickets(root, id, from.tickets, o);
  if (proposed !== undefined) return proposed;
  const stations = parseTickets(from.tickets);
  const r = await updatePlan(root, o, (stored) =>
    withTickets(need(stored), id, stations, at),
  );
  await record(r);
  const go = r.stations.map((s) => `fleetctl task authorize ${s}`).join(", ");
  const n = `${r.tasks.length} build Task${r.tasks.length === 1 ? "" : "s"}`;
  tellOrchestrator(
    `the ask of ${id} has its tickets: ${n} in ${r.stations.join(", ")}, held until the owner's go (${go})`,
    o,
  );
  return [
    `added ${n} from ${id}: ${r.tasks.join(", ")}`,
    `held until the owner's go: ${go}`,
  ];
}

// ---------------------------------------------------------------------------
// The command

export const ASK_USAGE = [
  'Usage: fleetctl ask ("<the ask>" | --text "<the ask>") [--project <name> | --root <path>] [--new-planet | --under <planet>] [--title <text>] [--assignee <agent>] [--json]',
  "         (every ask gets an Intake first: grill, spec and tickets. --new-planet: a new goal, with a Planet of its own; otherwise a Space Station under the Ad hoc Planet, or under the Planet named by its id or title. With no --project, the current folder's project. No agent is started)",
];

/** The options only an agent's approval request has (src/approvals.ts). */
const APPROVAL_OPTIONS = ["to", "from", "task", "cmd", "reasons"];
const ASK_VALUES = ["project", "under", "title", "assignee", "root", "text"];
const ASK_FLAGS = ["new-planet", "json"];

/**
 * Whether `fleetctl ask` is an agent's approval request (src/approvals.ts) and not an ask for work. The request had the
 * name first and agents still use it: with one of its own options, or bare from an agent.
 */
export function isApprovalAsk(
  args: string[],
  o: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): boolean {
  // `--text` is the ask's own, and what follows it may look like any option.
  if (args.includes("--text")) return false;
  const end = args.indexOf("--");
  const names = (end === -1 ? args : args.slice(0, end))
    .filter((a) => a.startsWith("--"))
    .map((a) => a.slice(2).split("=")[0] as string);
  if (names.some((n) => APPROVAL_OPTIONS.includes(n))) return true;
  // An option of the ask, `--help` or a mistyped one: the ask's to take or refuse.
  if (names.some((n) => n !== "json" && n !== "root")) return false;
  const env = o.env ?? process.env;
  if ((env.FLEET_COMMANDER_TASK ?? "").trim() !== "") return true;
  const agent = (env.FLEET_AGENT ?? "").trim();
  if (agent !== "" && agent !== "first-mate" && agent !== "orchestrator")
    return true;
  try {
    return (
      resolveSpacedock(o.cwd ?? ".", process.platform as Platform, o.home)
        .berth !== undefined
    );
  } catch {
    return false;
  }
}

export interface AskCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  home?: string;
  platform?: Platform;
  env?: Record<string, string | undefined>;
  fleetHome?: string;
  /** Merges the plan with the plan home's first; tests pass a stand-in. */
  homePull?: (root: string) => Promise<HomePullResult>;
}

interface AskArgs {
  ask: string;
  values: Map<string, string>;
  flags: Set<string>;
}

function parseAsk(args: string[]): AskArgs {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    // After `--` every word is the ask's, whatever it starts with.
    if (a === "--") {
      words.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith("--")) {
      words.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (ASK_FLAGS.includes(name) && eq === -1) flags.add(name);
    else if (ASK_VALUES.includes(name)) {
      const v = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (v === undefined || v.trim() === "")
        throw new AskError(`--${name} needs a value`);
      if (values.has(name)) throw new AskError(`--${name} given twice`);
      values.set(name, v);
    } else throw new AskError(`unknown option ${a}`);
  }
  const given = values.get("text");
  if (given !== undefined) words.push(given);
  if (words.length !== 1)
    throw new AskError(
      words.length === 0
        ? 'say what you ask for: fleetctl ask "<the ask>"'
        : "put the whole ask in one pair of quotes, so it is kept exactly as given",
    );
  if (flags.has("new-planet") && values.has("under"))
    throw new AskError("give --new-planet or --under, not both");
  if (values.has("project") && values.has("root"))
    throw new AskError("give --project or --root, not both");
  return { ask: words[0] as string, values, flags };
}

function projectOf(
  a: AskArgs,
  o: AskCommandOptions,
  platform: Platform,
): { root: string; name: string } {
  const docks = listSpacedocks(
    o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome },
  ).filter((d) => d.exists);
  const named = a.values.get("project");
  if (named !== undefined) {
    const hit = docks.find((d) => d.name.toLowerCase() === named.toLowerCase());
    if (hit === undefined)
      throw new AskError(
        `no project ${named} on this machine (list them with fleetctl spacedock ls)`,
      );
    return { root: hit.path, name: hit.name };
  }
  try {
    const { root } = resolveSpacedock(
      a.values.get("root") ?? o.cwd ?? ".",
      platform,
      o.home,
    );
    const dock = docks.find((d) => d.path === root);
    return { root, name: dock?.name ?? repoName(root, platform) };
  } catch (e) {
    if (e instanceof ReportError)
      throw new AskError(
        `${e.message}; name the project with --project <name>`,
      );
    throw e;
  }
}

/** `fleetctl ask` as an ask for work; returns the exit code. */
export async function runAskCommand(
  args: string[],
  o: AskCommandOptions,
): Promise<number> {
  if (args.length === 0 || args[0] === "--help") {
    for (const l of ASK_USAGE) (args.length === 0 ? o.err : o.out)(l);
    return args.length === 0 ? 1 : 0;
  }
  try {
    const a = parseAsk(args);
    const platform = o.platform ?? (process.platform as Platform);
    const { root, name } = projectOf(a, o, platform);
    // Not the plan home: the home's plan first, so the new ids are free there too.
    const pulled = await (o.homePull ?? pullFromHome)(root);
    if (pulled.state === "timed-out" || pulled.state === "failed")
      o.err(`fleetctl ask: ${pulled.line}`);
    const newPlanet = a.flags.has("new-planet");
    const under = a.values.get("under");
    const title = a.values.get("title");
    const assignee = a.values.get("assignee");
    const made = await recordAsk(
      root,
      {
        ask: a.ask,
        place: newPlanet
          ? { newPlanet: true }
          : under === undefined
            ? { standing: ADHOC_TITLE }
            : { under },
        ...(title === undefined ? {} : { title }),
        ...(assignee === undefined ? {} : { assignee }),
      },
      {
        platform,
        ...(o.home === undefined ? {} : { home: o.home }),
        ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
        project: name,
        actor: ((o.env ?? process.env).FLEET_AGENT ?? "").trim() || "owner",
        err: o.err,
      },
    );
    if (a.flags.has("json")) {
      o.out(JSON.stringify({ project: name, ask: a.ask, ...made }));
      return 0;
    }
    o.out(
      newPlanet
        ? `${name}: Planet ${made.planet} "${made.title}", with Ship ${INTAKE_TITLE} (${made.ship})`
        : `${name}: Space Station ${made.station} "${made.title}" under Planet ${made.planet}, with Ship ${INTAKE_TITLE} (${made.ship})`,
    );
    o.out(`added ${made.task}`);
    return 0;
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    o.err(`fleetctl ask: ${e.message}`);
    for (const l of e.problems) o.err(`  ${l}`);
    return 1;
  }
}
