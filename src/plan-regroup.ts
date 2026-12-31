// `fleetctl plan regroup --file <json>` (task P33.SS1.SH2.T5): new Planets, Space Stations and Ships, and many items put
// under another parent, written in one save or not at all. A moved item keeps its id, and so does all that is in it: its
// branch, its agent, its messages and other machines' copies of the plan are found by the id, never by its place.
//
// The file: { "new": [{ key, level, title, parent?, desc? }], "moves": [{ id, to, was: { parent, status? }, place? }] }
//   - `key` is a name of the file's own, which `parent`, `to` and `place` may use where an id goes; a new item under
//     another new one comes after it.
//   - `was` is how the item stood when the file was made; one that has changed since stops the save.
//   - `place` is { above: id }, { below: id }, { top: true } or { bottom: true }; with none it stands with the items the
//     owner did not put in order.
//
// After the save: one ledger record of what moved, a moved Task's agent gets its new Ship's label, and the Captains of
// the two Ships are told. None of these undoes the save when it fails; it is said.
import { readBridgeLog } from "./bridge-log.ts";
import { FIRST_MATE_TO_CAPTAIN, sendCaptainMessage } from "./captain.ts";
import { ancestry } from "./chain.ts";
import { loadCharter } from "./charter.ts";
import {
  LABEL_SHIP,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  shipOf,
  spacedockNameOf,
} from "./dispatch.ts";
import { defaultCore, type InboxCore } from "./inbox.ts";
import { appendEvent } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { markEdited, type Place } from "./plan-order.ts";
import {
  checkTitle,
  findItem,
  LEVELS,
  type Level,
  nextId,
  type Plan,
  PlanError,
  type PlanItem,
  type PlanOptions,
  placeAmong,
  requirePlan,
  rolledItems,
  STATUSES,
  type Status,
  settleStatuses,
  stampStatus,
  updatePlan,
} from "./plan-store.ts";
import { closedWords } from "./planet-closed.ts";

export const PLAN_REGROUP_EVENT = "plan.regroup";

export interface RegroupNew {
  key: string;
  level: Level;
  title: string;
  desc?: string;
  parent?: string;
}

export interface RegroupMove {
  id: string;
  /** The new parent: an id or a key; null for a Planet, which has none. */
  to: string | null;
  was: { parent: string | null; status?: Status };
  place?: Place;
}

export interface RegroupFile {
  new: RegroupNew[];
  moves: RegroupMove[];
}

export interface Regrouped {
  made: {
    key: string;
    id: string;
    level: Level;
    title: string;
    parent: string | null;
  }[];
  moved: {
    id: string;
    level: Level;
    title: string;
    from: string | null;
    to: string | null;
  }[];
  /** Items that only took another place among the same items. */
  placed: string[];
}

/** The screen's word for one of a level, and for several. */
const WORDS: Record<Level, [string, string]> = {
  epic: ["Planet", "Planets"],
  feature: ["Space Station", "Space Stations"],
  sprint: ["Ship", "Ships"],
  task: ["ticket", "tickets"],
  item: ["work item", "work items"],
};

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isText = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";

export function noOtherKeys(v: object, keys: string[], what: string): void {
  for (const k of Object.keys(v))
    if (!keys.includes(k))
      throw new PlanError(
        `${what}: "${k}" is not known here; it takes ${keys.join(", ")}`,
      );
}

function readPlace(v: unknown, what: string): Place {
  const [entry, ...more] = isObject(v) ? Object.entries(v) : [];
  if (entry !== undefined && more.length === 0) {
    const [k, x] = entry;
    if ((k === "above" || k === "below") && isText(x)) return v as Place;
    if ((k === "top" || k === "bottom") && x === true) return v as Place;
  }
  throw new PlanError(
    `${what}: place is one of {"above": "<id>"}, {"below": "<id>"}, {"top": true} and {"bottom": true}`,
  );
}

function readList(v: unknown, name: string): Record<string, unknown>[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every(isObject))
    throw new PlanError(`"${name}" is a list of objects`);
  return v;
}

/** The file's text as what to do; anything it does not say clearly is refused before the plan is read. */
export function parseRegroup(text: string): RegroupFile {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new PlanError(`the file is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(v))
    throw new PlanError('the file is an object with "new" and "moves"');
  noOtherKeys(v, ["new", "moves"], "the file");
  const made = readList(v.new, "new").map((x, i): RegroupNew => {
    const what = `new item ${i + 1}${isText(x.key) ? `, ${x.key}` : ""}`;
    noOtherKeys(x, ["key", "level", "title", "desc", "parent"], what);
    if (!isText(x.key)) throw new PlanError(`${what}: it needs a key`);
    if (x.level !== "epic" && x.level !== "feature" && x.level !== "sprint")
      throw new PlanError(`${what}: level is epic, feature or sprint`);
    if (!isText(x.title)) throw new PlanError(`${what}: it needs a title`);
    if (x.desc !== undefined && typeof x.desc !== "string")
      throw new PlanError(`${what}: desc is text`);
    if (x.level === "epic" ? x.parent != null : !isText(x.parent))
      throw new PlanError(
        `${what}: ${x.level === "epic" ? "a Planet has no parent" : "it needs a parent"}`,
      );
    checkTitle(x.title);
    return {
      key: x.key,
      level: x.level,
      title: x.title,
      ...(x.desc === undefined ? {} : { desc: x.desc }),
      ...(isText(x.parent) ? { parent: x.parent } : {}),
    };
  });
  const list = readList(v.moves, "moves");
  const moves = list.map((x, i): RegroupMove => {
    const what = moveName(i, list.length, isText(x.id) ? x.id : undefined);
    noOtherKeys(x, ["id", "to", "was", "place"], what);
    if (!isText(x.id)) throw new PlanError(`${what}: it needs an id`);
    if (x.to !== null && !isText(x.to))
      throw new PlanError(
        `${what}: "to" is the new parent's id or key (null for a Planet)`,
      );
    const was = isObject(x.was) ? x.was : {};
    noOtherKeys(was, ["parent", "status"], `${what}: was`);
    if (was.parent !== null && !isText(was.parent))
      throw new PlanError(
        `${what}: was.parent says where the item stood when the file was made (null for a Planet)`,
      );
    if (was.status !== undefined && !STATUSES.includes(was.status as Status))
      throw new PlanError(
        `${what}: was.status is one of ${STATUSES.join(", ")}`,
      );
    return {
      id: x.id,
      to: x.to,
      was: was as unknown as RegroupMove["was"],
      ...(x.place === undefined ? {} : { place: readPlace(x.place, what) }),
    };
  });
  if (made.length + moves.length === 0)
    throw new PlanError("the file says nothing to make and nothing to move");
  return { new: made, moves };
}

const moveName = (i: number, of: number, id: string | undefined): string =>
  `move ${i + 1} of ${of}${id === undefined ? "" : `, ${id}`}`;

/** Say which entry of the file a refusal is about. */
export function about<T>(what: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof PlanError)
      throw new PlanError(`${what}: ${e.message}`, e.problems);
    throw e;
  }
}

/** Refuse `parent` for an item of `level`: each level goes into the one above it, and a Planet into nothing. */
function checkParent(plan: Plan, level: Level, parent: string | null): void {
  const want = LEVELS[LEVELS.indexOf(level) - 1];
  const p =
    parent === null ? undefined : plan.items.find((i) => i.id === parent);
  if (parent !== null && p === undefined)
    throw new PlanError(`there is no such item ${parent}`);
  if (p?.level === want) return;
  const rule =
    want === undefined
      ? "a Planet has no parent"
      : `a ${WORDS[level][0]} goes into a ${WORDS[want][0]}`;
  throw new PlanError(
    `${rule}${p === undefined ? "" : `, and ${p.id} is a ${WORDS[p.level][0]}`}`,
  );
}

/** Refuse a move whose item is not as the file says it was. */
function checkUnchanged(plan: Plan, m: RegroupMove): void {
  const item = plan.items.find((i) => i.id === m.id);
  const again = "read the plan again";
  if (item === undefined)
    throw new PlanError(`it is no longer in the plan; ${again}`);
  if (item.parent !== m.was.parent)
    throw new PlanError(
      `it was moved since the file was made: it is in ${item.parent ?? "no other item"} now, and the file says ${m.was.parent ?? "in none"}; ${again}`,
    );
  // Above a Task the status only follows what is in it, and the stored one may lag what the pages show.
  if (
    m.was.status !== undefined &&
    item.level === "task" &&
    item.status !== m.was.status
  )
    throw new PlanError(
      `it changed since the file was made: it is ${item.status} now, and the file says ${m.was.status}; ${again}`,
    );
}

/** `plan` with everything `file` says done at `at`, or a PlanError that names the entry which cannot be. */
export function regroup(
  plan: Plan,
  file: RegroupFile,
  at: string,
): Regrouped & { plan: Plan } {
  let next = plan;
  const ids = new Map<string, string>();
  const idOf = (x: string): string => ids.get(x) ?? x;
  const swap = (id: string, change: (i: PlanItem) => PlanItem) => {
    next = {
      ...next,
      items: next.items.map((i) => (i.id === id ? change(i) : i)),
    };
  };

  const made: Regrouped["made"] = [];
  file.new.forEach((x, i) => {
    about(`new item ${i + 1}, ${x.key}`, () => {
      if (ids.has(x.key))
        throw new PlanError(`the key ${x.key} is given to two new items`);
      if (plan.items.some((y) => y.id === x.key))
        throw new PlanError(
          `the key ${x.key} is the id of an item in the plan; use another`,
        );
      const parent = x.parent === undefined ? null : idOf(x.parent);
      checkParent(next, x.level, parent);
      const id = nextId(next, x.level, parent);
      ids.set(x.key, id);
      const item: PlanItem = {
        id,
        level: x.level,
        parent,
        title: x.title,
        status: "backlog",
        desc: x.desc ?? "",
        created: at,
      };
      next = { ...next, items: [...next.items, item] };
      made.push({ key: x.key, id, level: x.level, title: x.title, parent });
    });
  });

  const moved: Regrouped["moved"] = [];
  const placed: string[] = [];
  const named = new Set<string>();
  const of = file.moves.length;
  file.moves.forEach((m, i) => {
    about(moveName(i, of, m.id), () => {
      if (named.has(m.id)) throw new PlanError("the file moves it twice");
      named.add(m.id);
      checkUnchanged(plan, m);
      const { level, title, parent: from } = findItem(next, m.id);
      if (level === "item")
        throw new PlanError("a work item goes with its ticket, never alone");
      const to = m.to === null ? null : idOf(m.to);
      if (
        to !== null &&
        next.items.some((x) => x.id === to) &&
        ancestry(next, to).some((x) => x.id === m.id)
      )
        throw new PlanError("an item cannot go into itself");
      checkParent(next, level, to);
      if (to !== from) {
        // A Task's decisions stand beside it, so they go with it. An order counts only among the same siblings.
        const goes = new Set([m.id]);
        for (const x of next.items)
          if (x.hold?.origin === m.id && x.parent === from) goes.add(x.id);
        for (const id of goes)
          swap(id, ({ order, ...x }) => {
            const there: PlanItem = { ...x, parent: to };
            return order === undefined
              ? there
              : markEdited(there, ["order"], at);
          });
        moved.push({ id: m.id, level, title, from, to });
      }
      if (m.place !== undefined) {
        const place: Place =
          "above" in m.place
            ? { above: idOf(m.place.above) }
            : "below" in m.place
              ? { below: idOf(m.place.below) }
              : m.place;
        const there = placeAmong(next, m.id, place, at);
        if (there !== undefined) {
          next = there;
          if (to === from) placed.push(m.id);
        }
      }
    });
  });

  // Looked at when all is in its place: what counts is the Planet each item ends in.
  const planetIn = (p: Plan, id: string) => ancestry(p, id)[0]?.id;
  file.moves.forEach((m, i) => {
    const planet = planetIn(next, m.id);
    if (planet === undefined || planet === planetIn(plan, m.id)) return;
    const closed = closedWords(plan, planet);
    if (closed !== undefined)
      throw new PlanError(`${moveName(i, of, m.id)}: ${closed}`);
  });

  return { plan: settled(plan, next, moved, at), made, moved, placed };
}

/** `next` with the status of everything above a moved item, where it was and where it is, given by what is in it now. */
function settled(
  before: Plan,
  next: Plan,
  moved: Regrouped["moved"],
  at: string,
): Plan {
  if (moved.length === 0) return next;
  const byId = new Map(next.items.map((i) => [i.id, i]));
  // The moved items that have open work in them.
  const names = new Set(moved.map((m) => m.id));
  const busy = new Set<string>();
  for (const i of next.items)
    if (i.level === "task" && i.status !== "done")
      for (
        let x: PlanItem | undefined = i;
        x !== undefined;
        x = x.parent === null ? undefined : byId.get(x.parent)
      )
        if (names.has(x.id)) busy.add(x.id);
  const above = new Set<string>();
  const open = new Set<string>();
  const upOf = (plan: Plan, id: string | null) =>
    id === null ? [] : ancestry(plan, id).map((i) => i.id);
  for (const m of moved) {
    const was = upOf(before, m.from);
    const now = upOf(next, m.to);
    for (const id of [...was, ...now]) above.add(id);
    // A finished Ship opens only for work newer than its end; a Task that was there before it comes in open all the same.
    if (busy.has(m.id))
      for (const id of now)
        if (!was.includes(id) && byId.get(id)?.status === "done") open.add(id);
  }
  const items = next.items.map((i) =>
    open.has(i.id) ? stampStatus(i, "backlog", at) : i,
  );
  const after = { ...next, items };
  // Only what the moves changed: a launched Ship says doing before any of its Tasks does, and a move is no reason to
  // take that back.
  const statuses = (p: Plan) =>
    new Map(rolledItems(p).map((i) => [i.id, i.status]));
  const was = statuses(before);
  const now = statuses(after);
  for (const id of above)
    if (was.get(id) === now.get(id) && !open.has(id)) above.delete(id);
  return settleStatuses(after, at, above).plan;
}

/** "3 tickets and 1 Ship". */
export function countWords(items: readonly { level: Level }[]): string {
  const parts = [...LEVELS].reverse().flatMap((l) => {
    const n = items.filter((i) => i.level === l).length;
    return n === 0 ? [] : [`${n} ${WORDS[l][n === 1 ? 0 : 1]}`];
  });
  return parts.length < 2
    ? (parts[0] ?? "nothing")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

// ---------------------------------------------------------------------------
// The save and what follows it

export interface RegroupOptions extends PlanOptions {
  /** How herdr-core is reached for the agents' labels; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
}

const reason = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** Do what `text` (the file) says to the plan of `root`. `warnings`: what did not follow the save. */
export async function regroupPlan(
  root: string,
  text: string,
  o: RegroupOptions = {},
): Promise<Regrouped & { warnings: string[] }> {
  const file = parseRegroup(text);
  const at = (o.planNow?.() ?? new Date()).toISOString();
  const { ships, ...done } = await updatePlan(root, o, (current) => {
    if (current === undefined)
      throw new PlanError("no plan in this repository yet");
    const { plan, ...r } = regroup(current, file, at);
    // The Tasks that changed Ship. One inside a moved Ship is still in it.
    const ships = r.moved.flatMap((m) => {
      const from = shipOf(current, findItem(current, m.id));
      const to = shipOf(plan, findItem(plan, m.id));
      return m.level === "task" && from !== null && to !== null
        ? [{ task: m.id, from, to }]
        : [];
    });
    const changed = r.made.length + r.moved.length + r.placed.length > 0;
    return { plan: changed ? plan : undefined, result: { ...r, ships } };
  });
  const warnings: string[] = [];
  if (done.made.length + done.moved.length + done.placed.length > 0)
    try {
      await appendEvent(root, { kind: PLAN_REGROUP_EVENT, data: done }, o);
    } catch (e) {
      warnings.push(`saved, but not recorded in the ledger: ${reason(e)}`);
    }
  if (ships.length === 0) return { ...done, warnings };
  warnings.push(
    ...(await labelAgents(root, new Map(ships.map((s) => [s.task, s.to])), o)),
    ...(await tellCaptains(root, ships, o)),
  );
  return { ...done, warnings };
}

/** Put the label of its Ship on every live agent of these Tasks (`ships`: Task to Ship); returns what went wrong. */
async function labelAgents(
  root: string,
  ships: ReadonlyMap<string, string>,
  o: RegroupOptions,
): Promise<string[]> {
  const platform = o.platform ?? (process.platform as Platform);
  const shipFor = new Map([...ships].map(([t, s]) => [t.toLowerCase(), s]));
  const warnings: string[] = [];
  let core: InboxCore | undefined;
  try {
    const { charter } = loadCharter(root, { platform, home: o.home });
    const spacedock = spacedockNameOf(charter, root, platform);
    core = await (o.core ?? defaultCore)();
    const { terminals } = await core.client.call("terminal.list", {
      labels: { [LABEL_SPACEDOCK]: spacedock },
    });
    for (const t of terminals) {
      const task = t.labels?.[LABEL_TASK];
      const ship = task && shipFor.get(task.toLowerCase());
      if (!ship || t.state === "finished" || t.labels?.[LABEL_SHIP] === ship)
        continue;
      try {
        await core.client.call("terminal.label", {
          terminal: t.address,
          labels: { [LABEL_SHIP]: ship },
        });
      } catch (e) {
        warnings.push(
          `the agent of ${task} (${t.address}) still says its old Ship, until its next report: ${reason(e)}`,
        );
      }
    }
  } catch (e) {
    warnings.push(
      `the agents of the moved tickets, if any run, say their old Ship until their next report: ${reason(e)}`,
    );
  } finally {
    core?.close();
  }
  return warnings;
}

/**
 * The agent of `task` reports: where its Task was moved out of the Ship its id names, its label follows. That is how an
 * agent on a machine that could not be reached at the save gets it. Never fails the report.
 */
export async function followShip(
  root: string,
  task: string,
  core?: () => Promise<InboxCore>,
): Promise<void> {
  try {
    const plan = requirePlan(root);
    const ship = shipOf(plan, findItem(plan, task));
    if (ship === null || task.startsWith(`${ship}.`)) return;
    await labelAgents(root, new Map([[task, ship]]), { core });
  } catch {
    // no plan here, or a Task it does not have
  }
}

/** How many Tasks a Captain's message names; a message is one line of at most 500 characters. */
const NAMED = 6;

/** Tell the Captain of each Ship that Tasks left or came into; returns what went wrong. */
async function tellCaptains(
  root: string,
  tasks: readonly { task: string; from: string; to: string }[],
  o: RegroupOptions,
): Promise<string[]> {
  const warnings: string[] = [];
  for (const ship of new Set(tasks.flatMap((t) => [t.from, t.to]))) {
    const line = (list: typeof tasks, side: "from" | "to", word: string) =>
      `${list
        .slice(0, NAMED)
        .map((t) => `${t.task} (${word} ${t[side]})`)
        .join(
          ", ",
        )}${list.length > NAMED ? ` and ${list.length - NAMED} more` : ""}`;
    const left = tasks.filter((t) => t.from === ship);
    const came = tasks.filter((t) => t.to === ship);
    const lines = [
      ...(left.length === 0
        ? []
        : [
            `Moved out of your Ship ${ship}: ${line(left, "to", "now in")}. Their agents no longer answer to you.`,
          ]),
      ...(came.length === 0
        ? []
        : [
            `Moved into your Ship ${ship}, with their old ids: ${line(came, "from", "from")}. Their agents answer to you from now on.`,
          ]),
    ];
    try {
      if (readBridgeLog(root, ship, o)?.commanding_officer.rank !== "captain")
        continue;
      for (const l of lines)
        await sendCaptainMessage(
          { sprint: ship, repo: root, to: FIRST_MATE_TO_CAPTAIN, line: l },
          { platform: o.platform, home: o.home },
        );
    } catch (e) {
      warnings.push(`the Captain of ${ship} was not told: ${reason(e)}`);
    }
  }
  return warnings;
}
