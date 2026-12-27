// Which items of the plan an agent may change (task P28.SS2.SH1.T3, decision D31). On 25 Dec 2026 a review found that
// a Commander could set another Task to doing or blocked, rename it and remove it. A `fleetctl plan` or `task` command
// that changes something now works only on what its caller holds in the chain of command (src/chain.ts), and below it:
//   - a Fighter its Target, a Commander its Task, a Captain its Ship, a Commodore its Space Station, an Admiral its
//     Planet;
//   - the First Mate, every other terminal without one of those roles, and the owner: everything.
// Commands that change the whole plan (import, fold, settle...) are the First Mate's and the owner's. Adding an item
// is open to all, and so is what machines run on their own (sync, swap, merge-driver).
//
// Who calls is told, in this order, by:
//   - the labels of its terminal, when herdr-core knows it as a live one;
//   - FLEET_COMMANDER_TASK, when the core cannot be asked, or says that Task's Commander is live. A window or core an
//     agent once started still carries the variable, and is the owner's;
//   - the folder: `cmd-<task>`, an agent's isolated copy, when HC_TERMINAL_ID or FLEET_COMMANDER_TASK is set and the
//     core does not know it. An agent always has one of them: with neither, the caller is the owner, in any folder
//     (the supervisor's answer to P28.SS2.SH1.T3.D1). src/agent-guard.ts keeps its own, stricter folder rule.
// Like src/agent-guard.ts this stops mistakes; it is not a lock.
import { existsSync } from "node:fs";
import { type CallerIo, callerDefaults } from "./agent-guard.ts";
import { BERTH_PREFIX } from "./berth.ts";
import { ancestry, type ChainRank, chainOf, RANKS } from "./chain.ts";
import { loadCharter } from "./charter.ts";
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import {
  LABEL_ROLE,
  LABEL_SHIP,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import { getFleetHome, readSpacedockRegistry, repoName } from "./fleet-home.ts";
import { createHcClient, HcRpcError } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { type Plan, PlanError } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

type Labels = Readonly<Record<string, string>>;
type Env = Record<string, string | undefined>;

/** The Space Station a Commodore's terminal names. */
export const LABEL_STATION = "fleet.station";

/**
 * The label of a terminal that names the one item its role holds; undefined for a role that holds none. A Fighter's
 * and an Admiral's are written out, as loading src/fighter.ts or src/admiral.ts here would load this file in a
 * circle; test/plan-rights.test.ts compares them.
 */
export function heldBy(role: string | undefined): string | undefined {
  switch (role) {
    case "fighter":
      return "fleet.target";
    case "commander":
      return LABEL_TASK;
    case "captain":
      return LABEL_SHIP;
    case "commodore":
      return LABEL_STATION;
    case "admiral":
      return "fleet.planet";
    default:
      return undefined;
  }
}

export interface RightsIo extends CallerIo {
  /**
   * The labels of the terminal this runs in, undefined when it runs in none; it throws when herdr-core cannot be
   * asked. Default: `callerRole` when that is given, else herdr-core. Tests pass a stand-in.
   */
  callerLabels?: () => Promise<Labels | undefined>;
}

/** An agent that calls, and what it holds. */
export interface Holder {
  rank: ChainRank;
  /** The item it holds, or undefined when nothing names it: it may then change nothing. */
  item: string | undefined;
  /** The name of the project it works in, when its terminal says it. */
  spacedock?: string;
  /** The main checkout its isolated copy belongs to, when it was told by its folder. */
  repo?: string;
}

/** The part of herdr-core's client this asks. */
export interface CoreTerminals {
  get(id: string): Promise<{ state: string; labels?: Labels }>;
  list(labels: Labels): Promise<{ state: string; labels?: Labels }[]>;
}

/** The labels of the live terminal `env` names, or of its live Commander; undefined when the core knows neither. */
export async function labelsFromCore(
  env: Env,
  core: CoreTerminals,
): Promise<Labels | undefined> {
  const id = (env.HC_TERMINAL_ID ?? "").trim();
  if (id !== "")
    try {
      const t = await core.get(id);
      if (t.state === "live") return t.labels ?? {};
    } catch (e) {
      // The core answered that it has no such terminal: the variable is left from an older one.
      if (!(e instanceof HcRpcError)) throw e;
    }
  const task = (env[COMMANDER_ENV] ?? "").trim();
  if (task === "") return undefined;
  const live = await core.list({
    [LABEL_ROLE]: "commander",
    [LABEL_TASK]: task,
  });
  return live.find((t) => t.state === "live")?.labels;
}

/** Whether `env` carries neither variable an agent's terminal has: the owner's own terminal. */
const ownersEnv = (env: Env): boolean =>
  [env.HC_TERMINAL_ID, env[COMMANDER_ENV]].every(
    (v) => (v ?? "").trim() === "",
  );

async function askCore(env: Env): Promise<Labels | undefined> {
  if (ownersEnv(env)) return undefined;
  const session = await connectHc();
  try {
    const client = createHcClient(session);
    await client.hello();
    return await labelsFromCore(env, {
      get: (terminal) => client.call("terminal.get", { terminal }),
      list: async (labels) =>
        (await client.call("terminal.list", { labels })).terminals,
    });
  } finally {
    session.close();
  }
}

/** The isolated copy the caller's folder is in: its Task and the main checkout. */
function copyOf(o: RightsIo): { task: string; repo: string } | undefined {
  try {
    const { root, berth } = resolveSpacedock(
      o.cwd ?? callerDefaults.cwd,
      o.platform ?? (process.platform as Platform),
      o.home,
    );
    if (berth?.startsWith(BERTH_PREFIX) && berth.length > BERTH_PREFIX.length)
      return { task: berth.slice(BERTH_PREFIX.length), repo: root };
  } catch {
    // Not in a repository.
  }
  return undefined;
}

/** The agent that runs this command, or undefined for the owner and the First Mate. */
export async function planHolder(
  o: RightsIo = {},
): Promise<Holder | undefined> {
  const env = o.env ?? process.env;
  const copy = copyOf(o);
  const envTask = (env[COMMANDER_ENV] ?? "").trim() || undefined;
  let labels: Labels | undefined;
  try {
    if (o.callerLabels !== undefined) labels = await o.callerLabels();
    else if (o.callerRole !== undefined) {
      const role = await o.callerRole();
      labels = role === undefined ? {} : { [LABEL_ROLE]: role };
    } else labels = await askCore(env);
  } catch {
    // The core cannot be asked: the variable set at dispatch, then the folder.
    if (envTask !== undefined)
      return { rank: "commander", item: envTask, repo: copy?.repo };
  }
  if (labels !== undefined) {
    const rank = labels[LABEL_ROLE] as ChainRank | undefined;
    const label = heldBy(rank);
    if (rank === undefined || label === undefined) return undefined;
    const spacedock = labels[LABEL_SPACEDOCK];
    const own = labels[label];
    if (own !== undefined || rank !== "commander")
      return { rank, item: own, spacedock };
    return { rank, item: envTask ?? copy?.task, spacedock, repo: copy?.repo };
  }
  return copy === undefined || ownersEnv(env)
    ? undefined
    : { rank: "commander", item: copy.task, repo: copy.repo };
}

/** The agent that runs this command on the project in `root`, and whether it works there; undefined as `planHolder`. */
export async function holderIn(
  root: string,
  o: RightsIo = {},
): Promise<(Holder & { own: boolean }) | undefined> {
  const h = await planHolder(o);
  if (h === undefined) return undefined;
  const rel = relation(h, root, o);
  return rel === "none" ? undefined : { ...h, own: rel === "own" };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether the item `held` is `id` or above it. */
export function holds(plan: Plan, held: string, id: string): boolean {
  return ancestry(plan, id).some((i) => same(i.id, held));
}

/** Whether the project in `root` is the one the agent works in. */
function worksIn(h: Holder, root: string, o: RightsIo): boolean {
  const platform = o.platform ?? (process.platform as Platform);
  const p = { platform, home: o.home };
  if (h.spacedock !== undefined) {
    let name = repoName(root, platform);
    try {
      name = spacedockNameOf(loadCharter(root, p).charter, root, platform);
    } catch {
      // No charter, or one that cannot be read: the folder's name.
    }
    return same(name, h.spacedock);
  }
  if (h.repo !== undefined)
    return same(normalizePath(root, p), normalizePath(h.repo, p));
  return (
    h.item !== undefined &&
    existsSync(
      joinPath(p, root, ".fleet", "spacedock", `${BERTH_PREFIX}${h.item}`),
    )
  );
}

/**
 * What the project in `root` is to the agent: its `own`, an `other` one of its fleet, or `none`, one of a made-up
 * fleet with a fleet home of its own, as proof scripts and tests make. With no `root` the whole fleet is meant.
 */
function relation(
  h: Holder,
  root: string | undefined,
  o: RightsIo,
): "own" | "other" | "none" {
  if (root !== undefined && worksIn(h, root, o)) return "own";
  const docks = readSpacedockRegistry(getFleetHome({ home: o.home }));
  if (docks.some((d) => worksIn(h, String(d.path), o))) return "other";
  // Nothing says which project it works in: the item it names decides.
  return h.spacedock === undefined && h.repo === undefined ? "own" : "none";
}

function whoCalls(h: Holder): string {
  const title = RANKS[h.rank].title;
  return h.item === undefined
    ? `an agent runs this (a ${title} whose own item cannot be told)`
    : `the ${title} of ${h.item} runs this, and changes only ${h.item}${h.rank === "fighter" ? "" : " and what is under it"}`;
}

/** Who may change `id`, nearest first: "the Commander of T2, the Captain of S1, the First Mate or the owner". */
export function whoMayChange(plan: Plan, id: string): string {
  const holders = chainOf(plan, id)
    .filter((l) => l.item !== null)
    .reverse()
    .map((l) => `the ${l.title} of ${l.item}`);
  return `${[...holders, "the First Mate"].join(", ")} or the owner`;
}

const INSTEAD =
  "Say what should change in a report (fleetctl report), or add a follow-up with fleetctl task add";

/** Refuse when an agent changes an item it does not hold. An id the plan does not have is the command's to refuse. */
export async function refuseOthersItem(
  plan: Plan | undefined,
  root: string,
  id: string,
  o: RightsIo = {},
): Promise<void> {
  if (plan === undefined || !plan.items.some((i) => i.id === id)) return;
  const h = await planHolder(o);
  if (h === undefined) return;
  const rel = relation(h, root, o);
  if (rel === "none") return;
  if (rel === "own" && h.item !== undefined && holds(plan, h.item, id)) return;
  throw new PlanError(
    `refused: ${whoCalls(h)}${rel === "other" ? `, in its own project and not in ${root}` : ""}. ${id} is changed by ${whoMayChange(plan, id)}. ${INSTEAD}`,
  );
}

/** Refuse when an agent runs a command that changes the whole plan, or with no `root` the whole fleet's. */
export async function refuseWholePlan(
  what: string,
  root: string | undefined,
  o: RightsIo = {},
): Promise<void> {
  const h = await planHolder(o);
  if (h === undefined || relation(h, root, o) === "none") return;
  throw new PlanError(
    `refused: ${whoCalls(h)}. Only the First Mate or the owner ${what}. ${INSTEAD}`,
  );
}
