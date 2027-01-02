// `fleetctl window check --live` (task P32.SS1.SH2.T52): what each page shows on the real fleet, held against what
// fleetctl says in the same seconds. This file is the judging, which a test can run with a stand-in window; the hidden
// window and the calls are in dev/window-check-live.ts. It only reads: `readAllowed` is all the window may run.
import { join } from "node:path";
import { agentWord } from "./agent-words.ts";
import { FIRST_MATE_DOCK } from "./livestore-agents.ts";
import type { Status } from "./plan-store.ts";
import type { Part } from "./window-check.ts";

/**
 * The folder of a run's window (its Herdr home and the fleet home it writes to): a short one in the user's home, not in
 * the system's temporary folder. A window whose home is temporary is a proof window and never signs in to the live store
 * (task P10.SS1.SH1.T231): it drew the home project's Tasks alone, and the check judged a page the owner never sees
 * (task P32.SS1.SH2.T51). The store lets a window's user read only. Short, because the window's socket stands in it and
 * a socket's path holds 103 bytes.
 */
export const windowTree = (home: string, pid: number) =>
  join(home, `.fc-wcl-${pid}`);

/** Why fleetctl gave no value. */
interface NoAnswer {
  noAnswer: string;
}
export type LiveFacts = Record<
  string,
  number | string[] | NoAnswer | undefined
>;

export interface Compare {
  what: string;
  /** The key of the value fleetctl says (factsFor). */
  fact: string;
  /** The part to look in, by the start of its name. Default: the page ("view"). */
  in?: string;
  /** A tile's label: the number is looked for in the word drawn right after it, or right before it. */
  under?: string;
  before?: string;
  /** Group 1 is the number the page shows. */
  find?: RegExp;
  /** The fact is a list of "name<TAB>model": beside each name the page shows that model. A name not listed is passed by. */
  models?: boolean;
  /** The fact is a list of names, each of which the page must show. */
  names?: boolean;
  /**
   * The page is longer than what is read of it (three places of its scroll): a name not found there is not proven,
   * never a difference.
   */
  long?: boolean;
  /** Words that say "nothing here": right exactly when the number is 0. */
  none?: RegExp;
}

export interface LivePage {
  id: string;
  title: string;
  compares: Compare[];
}

export interface Row {
  what: string;
  result: "same" | "differs" | "unproven";
  said: string;
}

export type LiveVerdict = "GREEN" | "RED" | "NOT PROVEN";

const inPart = (parts: Part[], role: string) =>
  parts
    .filter((p) => p.part === role || p.part.startsWith(`${role} `))
    .flatMap((p) => p.words);

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a word holds the name by itself: "pc" is not shown by "pc-link". */
const holds = (words: string[], name: string) => {
  const re = new RegExp(
    `(?<![A-Za-z0-9_.-])${escaped(name)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`,
    "i",
  );
  return words.some((w) => re.test(w));
};

/** One model however it is written: "claude-opus-5-5" and "Opus 5.5". */
const modelKey = (m: string) =>
  m
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/^claude-/, "")
    .replace(/-\d{8}$/, "")
    .replace(/[- ](minimal|low|medium|high|xhigh|max|thinking)$/, "")
    .replace(/[ .]/g, "-");

export function compareOne(c: Compare, parts: Part[], facts: LiveFacts): Row {
  const row = (result: Row["result"], said: string): Row => ({
    what: c.what,
    result,
    said,
  });
  const words = inPart(parts, c.in ?? "view");
  const want = facts[c.fact];
  if (want === undefined) return row("unproven", "fleetctl gave no answer");
  if (typeof want === "object" && !Array.isArray(want))
    return row("unproven", `fleetctl gave no answer: ${want.noAnswer}`);
  if (c.models) {
    if (!Array.isArray(want)) return row("unproven", "fleetctl gave no answer");
    const wrong: string[] = [];
    let seen = 0;
    for (const pair of want) {
      const [name = "", model = ""] = pair.split("\t");
      const i = words.indexOf(name);
      if (i < 0) continue;
      seen++;
      if (
        !words.slice(i + 1, i + 6).some((w) => modelKey(w) === modelKey(model))
      )
        wrong.push(`${name} (fleetctl says ${model})`);
    }
    if (wrong.length)
      return row(
        "differs",
        `another or no model on the page: ${wrong.join(", ")}`,
      );
    return seen || want.length === 0
      ? row("same", `${seen} of ${want.length} listed, each with its model`)
      : row("unproven", "the page lists none of these agents");
  }
  if (c.names) {
    if (!Array.isArray(want)) return row("unproven", "fleetctl gave no answer");
    if (want.length === 0)
      return row(
        "unproven",
        "fleetctl lists none, so there is no name to find",
      );
    const gone = want.filter((n) => !holds(words, n));
    const said = `the page shows ${want.length - gone.length} of ${want.length}, fleetctl says ${want.length}`;
    if (gone.length === 0) return row("same", said);
    return row(
      c.long ? "unproven" : "differs",
      `${said}; not ${c.long ? "in what was read of this long page" : "on the page"}: ${gone.join(", ")}`,
    );
  }
  if (typeof want !== "number")
    return row("unproven", "fleetctl gave no answer");
  if (c.none) {
    if (words.length === 0) return row("unproven", "the page shows no words");
    const empty = words.some((w) => c.none?.test(w));
    return row(
      empty === (want === 0) ? "same" : "differs",
      `the page ${empty ? "says there are none" : "does not say there are none"}, fleetctl says ${want}`,
    );
  }
  const label = c.under ?? c.before;
  const at = label === undefined ? -1 : words.indexOf(label);
  const among =
    label === undefined
      ? words
      : at < 0
        ? []
        : [words[c.under === undefined ? at - 1 : at + 1] ?? ""];
  const shown = among.map((w) => c.find?.exec(w.trim())?.[1]).find(Boolean);
  if (shown === undefined)
    return row(
      "unproven",
      `the page shows no such value (fleetctl says ${want})`,
    );
  const said = `the page shows ${shown}, fleetctl says ${want}`;
  return row(
    Number(shown.replace(/,/g, "")) === want ? "same" : "differs",
    said,
  );
}

export const verdictOfRows = (rows: Row[]): LiveVerdict =>
  rows.some((r) => r.result === "differs")
    ? "RED"
    : rows.length === 0 || rows.some((r) => r.result === "unproven")
      ? "NOT PROVEN"
      : "GREEN";

/** Ends 0 only when every page compared something, nothing differs and nothing is unproven. */
export async function runLive(o: {
  pages: LivePage[];
  /** Open the page (the first time it is asked for) and give the words it shows now. */
  read: (page: LivePage) => Promise<Part[]>;
  /** Ask fleetctl now. */
  facts: (page: LivePage) => Promise<LiveFacts>;
  out: (line: string) => void;
}): Promise<number> {
  const count = { GREEN: 0, RED: 0, "NOT PROVEN": 0 };
  for (const page of o.pages) {
    const reading = async () => {
      const [parts, facts] = await Promise.all([o.read(page), o.facts(page)]);
      return page.compares.map((c) => compareOne(c, parts, facts));
    };
    let rows: Row[] = [];
    let failed: string | undefined;
    try {
      rows = await reading();
      // A value that changes while it is read is read a second time before it counts.
      if (rows.some((r) => r.result !== "same")) rows = await reading();
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    }
    const verdict = failed === undefined ? verdictOfRows(rows) : "NOT PROVEN";
    count[verdict]++;
    o.out(`${verdict}  ${page.id} (${page.title})`);
    if (failed !== undefined) o.out(`    not read: ${failed}`);
    else if (rows.length === 0) o.out("    nothing was compared");
    for (const r of rows) o.out(`    ${r.result}: ${r.what}: ${r.said}`);
  }
  o.out(
    `${o.pages.length} pages: ${count.GREEN} green, ${count.RED} red, ${count["NOT PROVEN"]} not proven`,
  );
  return o.pages.length > 0 && count.GREEN === o.pages.length ? 0 : 1;
}

// ---- the facts: each key is read from fleetctl, never from what the window reads its pages from where another
// command says the same.

type Ask = (argv: string[]) => Promise<unknown>;

interface AgentRow {
  name: string;
  state?: string;
  status?: string;
  spacedock?: string;
  model?: string;
  task_status?: Status;
  agent_missing?: boolean;
}
interface Dock {
  name: string;
  path: string;
  /** The machine it stands on; none: this one. */
  fleet?: string;
}
interface PlanRow {
  id?: string;
  level?: string;
  status?: string;
  title?: string;
  accepted?: { words?: string };
}

/** How many spacedocks are asked at the same time. */
const AT_ONCE = 4;

/** What the window is opened on: a spacedock, this machine's name, and an agent that works there. */
export interface Subject {
  shop?: Dock;
  here?: string;
  agent?: string;
}

const list = <T>(v: unknown, key?: string): T[] | undefined => {
  const l =
    key === undefined ? v : (v as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(l) ? (l as T[]) : undefined;
};

export async function subjectOf(ask: Ask): Promise<Subject> {
  // What does not answer is left out here; the pages' own comparisons say why.
  const quiet = (argv: string[]) => ask(argv).catch(() => undefined);
  const docks = list<Dock>(await quiet(["spacedock", "ls"])) ?? [];
  const agents = list<AgentRow>(await quiet(["agent", "ls"])) ?? [];
  // The name the window itself opens this machine's page under (`go:vm:<name>`).
  const here = (
    (await quiet(["screen", "fleet"])) as
      | { here?: { name?: string } }
      | undefined
  )?.here?.name;
  const working = (d: Dock) =>
    agents.filter((a) => a.status === "working" && a.spacedock === d.name);
  const shop = [...docks].sort(
    (a, b) => working(b).length - working(a).length,
  )[0];
  return {
    shop,
    here,
    agent: shop === undefined ? undefined : working(shop)[0]?.name,
  };
}

/** The values of these keys, read now. A key fleetctl gives no answer for is left out. */
export async function factsFor(
  keys: string[],
  ask: Ask,
  subject: Subject,
): Promise<LiveFacts> {
  const asked = new Map<string, Promise<unknown>>();
  const q = (...argv: string[]) => {
    const k = JSON.stringify(argv);
    let p = asked.get(k);
    if (!p) {
      p = ask(argv);
      asked.set(k, p);
    }
    return p;
  };
  const docks = async () => list<Dock>(await q("spacedock", "ls"));
  const agents = async () => list<AgentRow>(await q("agent", "ls"));
  /**
   * The asleep ones of every machine (each lists its own only), by the window's one rule: one whose Task is done is over,
   * not asleep (crew.js). Undefined when a connected machine gives no answer.
   */
  const slept = async () => {
    const away = (await sectors())?.filter((m) => m.state === "connected");
    const each = await Promise.all([
      agents(),
      ...(away ?? []).map(async (m) =>
        list<AgentRow>(await q("agent", "ls", "--fleet", m.name)),
      ),
    ]);
    if (!away || each.some((l) => l === undefined)) return;
    const one = new Map<string, AgentRow>();
    for (const a of (each as AgentRow[][]).flat())
      if (a.state === "asleep" && a.task_status !== "done")
        one.set(`${a.spacedock}\0${a.name}`, a);
    return [...one.values()];
  };
  const doing = (a: AgentRow) =>
    agentWord(a.agent_missing ? "lost" : a.state, a.task_status);
  const saying = (word: string) => (a: AgentRow) =>
    a.state !== "asleep" && doing(a) === word;
  /** Every machine's copy of every spacedock, or undefined when one of them gives no answer. */
  const copies = async (): Promise<Dock[] | undefined> => {
    const [here, away] = await Promise.all([docks(), sectors()]);
    if (!here || !away) return;
    const theirs = await Promise.all(
      away
        .filter((m) => m.state === "connected")
        .map(async (m) =>
          list<Dock>(await q("spacedock", "ls", "--fleet", m.name))?.map(
            (d) => ({ ...d, fleet: m.name }),
          ),
        ),
    );
    if (theirs.some((l) => l === undefined)) return;
    return [...here, ...(theirs as Dock[][]).flat()];
  };
  /** One spacedock's list. One that has no plan yet has no rows of it; any other failure is thrown, by name. */
  const ofOne = async <T>(argv: string[], d: Dock): Promise<T[]> => {
    try {
      const on = d.fleet ? ["--fleet", d.fleet] : [];
      const l = list<T>(await q(...argv, "--root", d.path, ...on));
      if (!l) throw new Error("its answer is no list");
      return l.map((r) => ({ ...r, of: d.name }));
    } catch (e) {
      const why = (e as Error).message;
      if (argv[0] === "plan" && why.includes("no plan in this repository yet"))
        return [];
      throw new Error(`${d.name}: ${why}`);
    }
  };
  /** One list of every spacedock's, or none at all when one of them does not answer. */
  const ofEvery = async <T>(
    argv: string[],
    from: () => Promise<Dock[] | undefined> = docks,
  ): Promise<T[] | undefined> => {
    const all = await from();
    if (!all) return;
    // A few at a time: another machine runs only so many commands at once.
    const each: PromiseSettledResult<T[]>[] = [];
    for (let i = 0; i < all.length; i += AT_ONCE)
      each.push(
        ...(await Promise.allSettled(
          all.slice(i, i + AT_ONCE).map((d) => ofOne<T>(argv, d)),
        )),
      );
    const read = new Set(
      all.filter((_, i) => each[i]?.status === "fulfilled").map((d) => d.name),
    );
    // A plan too big to be sent back from another machine is left out where another copy of the project was read: a
    // Task only that copy has then shows as a difference.
    const failed = each.flatMap((r, i) => {
      if (r.status !== "rejected") return [];
      const why = (r.reason as Error).message;
      const d = all[i] as Dock;
      return d.fleet && read.has(d.name) && why.includes("size limit")
        ? []
        : [why];
    });
    if (failed.length > 0) throw new Error(failed.join("; "));
    return each.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  };
  const shopPlan = async () =>
    subject.shop ? ofOne<PlanRow>(["plan", "list"], subject.shop) : undefined;
  /**
   * Every Task once, as the Dashboard counts them over every machine: one of a project's name, id and title, and done
   * wherever a copy is done. Else this machine's copy says its state.
   */
  const planAll = async () => {
    const rows = await ofEvery<PlanRow & { of: string }>(
      ["plan", "list"],
      copies,
    );
    if (!rows) return;
    const one = new Map<string, PlanRow>();
    for (const r of rows) {
      const k = `${r.of}\0${r.id}\0${r.title}`;
      if (!one.has(k) || r.status === "done") one.set(k, r);
    }
    return [...one.values()];
  };
  const sectors = async (key = "machines") =>
    list<{ name: string; state?: string }>(await q("sector", "ls"), key);
  const services = async () => {
    const v = await q("services", "list");
    const rows = list<{ name: string; host?: string; state?: string }>(
      v,
      "services",
    );
    return rows && { rows, here: (v as { this_host?: string }).this_host };
  };
  const secrets = async () => list<{ name: string }>(await q("secret", "list"));
  const fleet = async () =>
    (await q("screen", "fleet")) as
      | {
          groups?: { spacedocks?: { name?: string }[] }[];
        }
      | undefined;

  // A decision's row ("…T1.D2") is kept at the Task level and is no Task.
  const isTask = (r: PlanRow) =>
    r.level === "task" && !/\.D\d+$/.test(r.id ?? "");

  const count = <T>(l: T[] | undefined, want?: (x: T) => boolean) =>
    l && (want ? l.filter(want) : l).length;
  const namesOf = (l: { name: string }[] | undefined) => l?.map((x) => x.name);
  const tasks = (l: PlanRow[] | undefined, status?: string) =>
    count(
      l,
      (r) =>
        isTask(r) &&
        (status === undefined ? r.status !== "done" : r.status === status),
    );
  const level = (l: PlanRow[] | undefined, name: string) =>
    count(l, (r) => r.level === name);
  const working = (a: AgentRow) => a.status === "working";
  const live = (a: AgentRow) => a.state !== "asleep";
  // One with no spacedock (the First Mate, the Orchestrator) is kept with the First Mate's (livestore-agents.ts).
  const inShop = (a: AgentRow) =>
    (a.spacedock ?? FIRST_MATE_DOCK) === subject.shop?.name;

  const source: Record<string, () => Promise<number | string[] | undefined>> = {
    working: async () => count(await agents(), working),
    running: async () => count(await agents(), live),
    asleep: async () => count(await slept()),
    waiting: async () => count(await agents(), saying("waiting")),
    finished: async () => count(await agents(), saying("finished")),
    workingNames: async () => namesOf((await agents())?.filter(working)),
    shopWorking: async () =>
      count(await agents(), (a) => inShop(a) && working(a)),
    shopRunning: async () => count(await agents(), (a) => inShop(a) && live(a)),
    shopAsleep: async () => count(await slept(), inShop),
    shopWaiting: async () =>
      count(await agents(), (a) => inShop(a) && saying("waiting")(a)),
    shopFinished: async () =>
      count(await agents(), (a) => inShop(a) && saying("finished")(a)),
    // The finished ones stand in a folded group, so only the others are looked for.
    shopModels: async () =>
      (await agents())
        ?.filter(
          (a) =>
            inShop(a) && live(a) && doing(a) !== "finished" && Boolean(a.model),
        )
        .map((a) => `${a.name}\t${a.model}`),
    open: async () => tasks(await planAll()),
    blocked: async () => tasks(await planAll(), "blocked"),
    review: async () => tasks(await planAll(), "review"),
    backlog: async () => tasks(await planAll(), "backlog"),
    shopOpen: async () => tasks(await shopPlan()),
    shopBacklog: async () => tasks(await shopPlan(), "backlog"),
    shopTodo: async () => tasks(await shopPlan(), "todo"),
    shopDoing: async () => tasks(await shopPlan(), "doing"),
    shopReview: async () => tasks(await shopPlan(), "review"),
    shopBlocked: async () => tasks(await shopPlan(), "blocked"),
    // One closed as a second ticket for the same work is not work done (counts.js).
    shopDone: async () =>
      tasks(
        (await shopPlan())?.filter(
          (r) =>
            !/^Closed as a word-for-word duplicate\b/i.test(
              r.accepted?.words ?? "",
            ),
        ),
        "done",
      ),
    planets: async () => level(await shopPlan(), "epic"),
    stations: async () => level(await shopPlan(), "feature"),
    ships: async () => level(await shopPlan(), "sprint"),
    tasks: async () => count(await shopPlan(), isTask),
    targets: async () => level(await shopPlan(), "item"),
    docks: async () => count(await docks()),
    copies: async () => count(await copies()),
    dockNames: async () => namesOf(await docks()),
    planTitles: async () => (await docks())?.map((d) => `${d.name} plan`),
    shopName: async () => (subject.shop ? [subject.shop.name] : undefined),
    projects: async () => {
      const groups = (await fleet())?.groups;
      return (
        groups &&
        new Set(groups.flatMap((g) => g.spacedocks ?? []).map((d) => d.name))
          .size
      );
    },
    // This machine is not in its own list.
    machines: async () => {
      const m = await sectors();
      return m && m.length + 1;
    },
    online: async () => {
      const m = await sectors();
      return m && m.filter((x) => x.state === "connected").length + 1;
    },
    machineNames: async () => namesOf(await sectors("members")),
    services: async () => count((await services())?.rows),
    servicesUp: async () =>
      count((await services())?.rows, (s) => s.state === "up"),
    servicesHere: async () => {
      const s = await services();
      return s?.rows.filter((r) => r.host === s.here).map((r) => r.name);
    },
    secrets: async () => count(await secrets()),
    secretNames: async () => namesOf(await secrets()),
    templates: async () =>
      subject.shop
        ? count(
            list(
              await q("agent", "template", "list", "--root", subject.shop.path),
              "templates",
            ),
          )
        : undefined,
    bugs: async () => count(list(await q("bug", "list"), "bugs")),
    assimilations: async () => count(list(await q("assimilation", "list"))),
    prs: async () =>
      subject.shop
        ? count(list(await q("pr", "list", "--root", subject.shop.path)))
        : undefined,
    decisions: async () => count(await ofEvery<unknown>(["hold", "list"])),
    spentToday: async () => {
      const days = list<{ day: string; costUsd: number }>(
        await q("usage"),
        "days",
      );
      const d = new Date();
      const two = (n: number) => String(n).padStart(2, "0");
      const today = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
      return (
        days &&
        Math.round((days.find((x) => x.day === today)?.costUsd ?? 0) * 100) /
          100
      );
    },
    claudeWeek: async () =>
      ((await q("limits")) as { claude?: { seven_day?: { used?: number } } })
        ?.claude?.seven_day?.used,
  };

  const facts: LiveFacts = {};
  await Promise.all(
    keys.map(async (k) => {
      try {
        facts[k] = await source[k]?.();
      } catch (e) {
        facts[k] = { noAnswer: (e as Error).message };
      }
    }),
  );
  return facts;
}

// ---- what is compared on each page of the check's page list

const num = (
  what: string,
  fact: string,
  find: RegExp,
  more: Partial<Compare> = {},
): Compare => ({ what, fact, find, ...more });
const names = (
  what: string,
  fact: string,
  more: Partial<Compare> = {},
): Compare => ({ what, fact, names: true, ...more });
const ONLY = /^([\d,]+)$/;
const tile = (what: string, fact: string, label = what) =>
  num(what, fact, ONLY, { under: label });

const PLAN_LINE = [
  num("Planets", "planets", /^([\d,]+) Planets ·/),
  num("Space Stations", "stations", /· ([\d,]+) Space Stations ·/),
  num("Ships", "ships", /· ([\d,]+) Ships ·/),
  num("Missions", "tasks", /· ([\d,]+) (?:Missions|Tasks)(?: ·|$)/),
];
const BOARD_LINE = (
  [
    ["Backlog", "shopBacklog"],
    ["To Do", "shopTodo"],
    ["In Progress", "shopDoing"],
    ["Review", "shopReview"],
    ["Blocked", "shopBlocked"],
    ["Done", "shopDone"],
  ] as const
).map(([label, fact]) =>
  num(`${label} in the board's line`, fact, new RegExp(`${label} (\\d+)`)),
);
// The side list holds every machine's copies.
const SIDE = [tile("SPACEDOCKS", "copies")].map((c) => ({
  ...c,
  in: "sidebar",
}));
/** The four numbers of the one line every place says: "3 working · 2 waiting for orders · 10 finished · 8 asleep". */
const line = (
  where: string,
  facts: [string, string, string, string],
  part?: string,
): Compare[] =>
  (
    [
      ["working", /(?:^|· )(\d+) working ·/],
      ["waiting", /· (\d+) waiting for orders\b/],
      ["finished", /· (\d+) finished\b/],
      ["asleep", /· (\d+) asleep\b/],
    ] as const
  ).map(([word, find], i) =>
    num(
      `${word} agents ${where}`,
      facts[i] as string,
      find,
      part ? { in: part } : {},
    ),
  );
const ALL: [string, string, string, string] = [
  "working",
  "waiting",
  "finished",
  "asleep",
];
const STATUS = [
  ...line("in the status bar", ALL, "status"),
  // A degraded machine is said after it: "9/10 online · 1 degraded".
  num(
    "machines online in the status bar",
    "online",
    /^(\d+)\/\d+ online(?: · \d+ degraded)?$/,
    { in: "status" },
  ),
];
/** The side list of the LCARS look counts the working agents in its head. */
const CREW_LIST = num(
  "working agents in the crew list",
  "working",
  /^CREW (\d+) WORKING$/,
  { in: "lcars-side" },
);
const OVERVIEW = [
  num("working agents of the spacedock", "shopWorking", /^(\d+) working$/),
  tile("Open tasks", "shopOpen"),
  tile("In progress", "shopDoing"),
  tile("Blocked", "shopBlocked"),
  tile("Completed", "shopDone"),
  num("tasks in review", "shopReview", /^(\d+) in review$/),
];
const DECISIONS_HEADER = num(
  "decisions waiting, in the header",
  "decisions",
  /(?:^|· )(\d+) (?:waiting on you|decisions? waiting)$/,
  { in: "header" },
);

const PAGES: Record<string, Compare[]> = {
  dashboard: [
    tile("Agents working", "working"),
    ...line("under the tile", ALL),
    tile("Blocked", "blocked"),
    tile("Open tasks", "open"),
    num("tasks in review", "review", /· (\d+) in review\b/),
    num("tasks in the backlog", "backlog", /· (\d+) backlog$/),
    num("machines online", "online", /^(\d+)\/\d+$/, {
      under: "Machines online",
    }),
    num("machines", "machines", /^\d+\/(\d+)$/, { under: "Machines online" }),
    CREW_LIST,
    ...STATUS,
  ],
  tasks: [names("names of the working agents", "workingNames", { long: true })],
  projects: [
    num("projects in the header", "projects", /^(\d+) projects?\b/, {
      in: "header",
    }),
    names("spacedock names", "dockNames", { long: true }),
  ],
  "project-overview": [...OVERVIEW, ...SIDE],
  "project-plan": [...PLAN_LINE, ...BOARD_LINE],
  "project-board": [
    num("Planets", "planets", /^\d+\/(\d+) Planets ready$/),
    num("Targets", "targets", /^\d+\/(\d+)$/, { before: "Targets done" }),
    num("Ships", "ships", /^\d+\/(\d+)$/, { before: "Ships ready" }),
  ],
  "project-tasks": [
    tile("Blocked", "shopBlocked"),
    tile("Backlog", "shopBacklog"),
  ],
  // Opened after other pages: the status bar's machines must still stand (a page change showed them "not heard from").
  "project-agents": [
    ...line("in the heading", [
      "shopWorking",
      "shopWaiting",
      "shopFinished",
      "shopAsleep",
    ]),
    { what: "models of the agents", fact: "shopModels", models: true },
    // The side list's number beside "Agents", of the project the window is opened on (it opens it there).
    num("working agents in the side list", "shopWorking", /^(\d+)$/, {
      under: "Agents",
      in: "sidebar",
    }),
    CREW_LIST,
    ...STATUS,
  ],
  "project-epics": PLAN_LINE,
  agent: [names("spacedock of the agent", "shopName")],
  "project-prs": [
    {
      what: "open pull requests",
      fact: "prs",
      none: /^No open pull requests/,
    },
  ],
  "project-machines": [
    tile("Machines", "machines"),
    names("machine names", "machineNames"),
  ],
  "project-settings": [names("spacedock name", "shopName")],
  artifacts: [names("plans by spacedock", "planTitles")],
  "plan-tree": [names("plans by spacedock", "planTitles")],
  "plan-map": [names("plans by spacedock", "planTitles")],
  templates: [num("templates", "templates", /^(\d+) templates for /)],
  limits: [
    num("Claude's weekly limit used, percent", "claudeWeek", /^(\d+)% used\b/),
  ],
  map: [
    num("working, in the header", "working", /^(\d+) working ·/, {
      in: "header",
    }),
    num("blocked Tasks, in the header", "blocked", /· (\d+) Tasks? blocked/, {
      in: "header",
    }),
    num(
      "waiting on you, in the header",
      "decisions",
      /· (\d+) waiting on you$/,
      {
        in: "header",
      },
    ),
  ],
  topology: [
    num("working agents", "working", /^(\d+) agents? working$/),
    // The page opens on this machine's fleet, so its spacedocks are what it must name.
    names("spacedock names", "dockNames"),
  ],
  mailbox: [DECISIONS_HEADER],
  shipslog: [DECISIONS_HEADER, names("spacedock names", "dockNames")],
  decisions: [DECISIONS_HEADER, tile("Decisions", "decisions")],
  bugs: [
    num("bugs reported, in the header", "bugs", /\b(\d+) reported$/, {
      in: "header",
    }),
  ],
  assimilations: [
    num("Assimilations", "assimilations", /^(\d+) Assimilations? on /),
  ],
  machines: [
    num("machines in the header", "machines", /^(\d+) machines?$/, {
      in: "header",
    }),
    num("machines online", "online", /· (\d+) online ·/),
    num("agents working", "working", /· (\d+) agents? working(?: ·|$)/),
    names("machine names", "machineNames"),
  ],
  machine: [names("spacedock names", "dockNames")],
  "machine-services": [names("services hosted here", "servicesHere")],
  "machine-access": [names("spacedock names", "dockNames")],
  services: [
    num("services", "services", /^(\d+) services? ·/),
    num("services up", "servicesUp", /· (\d+) up$/),
  ],
  spend: [
    num("spent today, dollars", "spentToday", /^\$([\d,.]+)$/, {
      under: "Spent today",
    }),
  ],
  tokens: [
    num("secrets in the header", "secrets", /^(\d+) secrets?$/, {
      in: "header",
    }),
    names("secret names", "secretNames"),
  ],
  settings: [names("machine names", "machineNames")],
};

export const comparesFor = (id: string): Compare[] => PAGES[id] ?? [];

// ---- what the hidden window may run

/** Commands that only read, by their first words; the third word, where there is one, is an option or a name to read. */
const READS = [
  "agent asleep",
  "agent kit list",
  "agent kit show",
  "agent list",
  "agent ls",
  "agent template list",
  "agent template show",
  "assimilation list",
  "assimilation show",
  "berth diff",
  "berth ls",
  "bug list",
  "bug show",
  "director plan",
  "director show",
  "fighter reservations",
  "fleet home",
  "fleet ls",
  "fs read",
  "fs stat",
  "fs tree",
  "git diff",
  "git files",
  "git log",
  "git show",
  "git status",
  "hold list",
  "inbox list",
  "land show",
  "land status",
  "mailbox marks",
  "mr show",
  "plan export",
  "plan health",
  "plan home",
  "plan list",
  "plan ls",
  "pr list",
  "project proposal show",
  "screen assimilations",
  "screen events",
  "secret requests",
  "screen editor list",
  "screen fleet",
  "screen new-assimilation",
  "screen sleep",
  "screen snapshot",
  "secret list",
  "sector here",
  "sector ls",
  "services choices",
  "services list",
  "services progress",
  "ship ls",
  "spacedock list",
  "spacedock ls",
  "spacedock show",
  "task list",
  "watch supervisor",
  "workflow view",
  "worktree diff",
];
/**
 * A command named by one word (and `spend panel`) writes with some further word or option: `sandbox off`,
 * `shipslog send`, `status --write`. So only these options of each go through: `bare` ones alone, `valued` ones with
 * the word after them. Anything else is refused.
 */
const OPTIONS_ONLY: Record<string, { bare?: string[]; valued?: string[] }> = {
  bearings: { bare: ["--schema"], valued: ["--root"] },
  board: { valued: ["--root"] },
  limits: {},
  sandbox: {},
  shipslog: { bare: ["--all"], valued: ["--root"] },
  "spend panel": { valued: ["--date", "--repo", "--url", "--sector"] },
  spend: {
    bare: ["--reconcile"],
    valued: [
      "--by",
      "--since",
      "--until",
      "--period",
      "--ship",
      "--key",
      "--task",
      "--repo",
      "--url",
      "--sector",
    ],
  },
  stats: { valued: ["--path"] },
  status: { bare: ["--full"], valued: ["--root", "--task", "--since"] },
  topology: { bare: ["--local"] },
  usage: {
    bare: ["--no-fleet-home"],
    valued: ["--since", "--repo", "--under", "--task"],
  },
  waste: { valued: ["--file"] },
};

function optionsRead(a: string[]): boolean {
  const two = a.slice(0, 2).join(" ");
  const name = Object.hasOwn(OPTIONS_ONLY, two) ? two : (a[0] ?? "");
  const may = Object.hasOwn(OPTIONS_ONLY, name)
    ? OPTIONS_ONLY[name]
    : undefined;
  if (!may) return false;
  for (let i = name.split(" ").length; i < a.length; i++) {
    const word = a[i] as string;
    if (word === "--json" || may.bare?.includes(word)) continue;
    const value = a[i + 1];
    if (!may.valued?.includes(word) || !value || value.startsWith("--"))
      return false;
    i++;
  }
  return true;
}

export function readAllowed(argv: string[], scratch?: string): boolean {
  // `--fleet <name>` only says on which machine, wherever it stands.
  const a = argv.filter((w, i) => w !== "--fleet" && argv[i - 1] !== "--fleet");
  const said = a.join(" ");
  // The Activity page's read: a request file in, an answer file out, both in the run's own folder.
  if (a[0] === "screen" && a[1] === "activity" && a.length === 4)
    return (
      scratch !== undefined &&
      a.slice(2).every((p) => p.startsWith(`${scratch}/`) && !p.includes(".."))
    );
  // The one secret the window needs: the password it reads the live store with.
  if (said === "secret get livestore-window") return true;
  const starts = (r: string) => said === r || said.startsWith(`${r} `);
  return READS.some(starts) || optionsRead(a);
}
