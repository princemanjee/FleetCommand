// Held tasks (plan task 54): a decision is a task held for the Fleet Admiral. `hold` makes the
// task, `answer` releases it with the option chosen and the Fleet Admiral's exact words, `defer`
// pushes the question to a date, and completing the work the hold came from is refused while it
// is open (the check is `assertCanComplete` in the plan store). `bearings` lists the open holds
// by spacedock, each with the work it gates.
import { homedir } from "node:os";
import {
  BEARINGS_SCHEMA,
  type HeldShip,
  planWork,
  type SpacedockHeldShips,
  type SpacedockWork,
} from "./bearings.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { LedgerError } from "./ledger.ts";
import { fileDecision } from "./memory-filing.ts";
import type { Platform } from "./paths.ts";
import {
  answeringDecision,
  article,
  findItem,
  findRepoRoot,
  type Hold,
  PlanError,
  type PlanItem,
  type PlanOptions,
  readPlan,
  updatePlan,
} from "./plan-store.ts";
import { listShips } from "./ship.ts";

export interface HoldInput {
  /** The task whose completion the decision gates. */
  origin: string;
  prompt: string;
  /** The recommended option first. */
  options: string[];
  reasons: string;
}

function requirePlanIn(plan: import("./plan-store.ts").Plan | undefined) {
  if (plan === undefined)
    throw new PlanError(
      "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>",
    );
  return plan;
}

function cleanTitle(prompt: string): string {
  const one = prompt.replace(/\s+/g, " ").trim();
  return `Decision: ${one.length > 80 ? `${one.slice(0, 77)}...` : one}`;
}

/** Hold a task for the Fleet Admiral: add the decision task and return it. */
export async function holdTask(
  root: string,
  input: HoldInput,
  o: PlanOptions = {},
): Promise<PlanItem> {
  if (input.prompt.trim() === "") throw new PlanError("a hold needs a prompt");
  if (input.options.length === 0 || input.options.some((x) => x.trim() === ""))
    throw new PlanError("a hold needs at least one option, none empty");
  if (new Set(input.options).size !== input.options.length)
    throw new PlanError("the options must differ");
  return updatePlan(root, o, (current) => {
    const plan = requirePlanIn(current);
    const origin = findItem(plan, input.origin);
    if (origin.level !== "task")
      throw new PlanError(
        `${origin.id} is ${article(origin.level)} ${origin.level}, not a task`,
      );
    if (origin.status === "done")
      throw new PlanError(`${origin.id} is already done; nothing to hold`);
    const parent = origin.parent as string;
    let n = 0;
    for (const i of plan.items) {
      const m = new RegExp(
        `^${origin.id.replace(/\./g, "\\.")}\\.D(\\d+)$`,
      ).exec(i.id);
      if (m) n = Math.max(n, Number(m[1]));
    }
    // The id sits under the origin's own id, so it shows whose decision it is.
    const id = `${origin.id}.D${n + 1}`;
    const ref =
      Math.max(
        0,
        ...plan.items.flatMap((i) => (i.ref === undefined ? [] : [i.ref])),
      ) + 1;
    const item: PlanItem = {
      id,
      level: "task",
      parent,
      title: cleanTitle(input.prompt),
      status: "blocked",
      desc: input.reasons,
      ref,
      after: [],
      priority: "high",
      hold: {
        origin: origin.id,
        prompt: input.prompt,
        options: input.options,
        reasons: input.reasons,
        state: "open",
      },
    };
    return {
      plan: { ...plan, items: [...plan.items, item] },
      result: item,
    };
  });
}

function heldItem(plan: import("./plan-store.ts").Plan, id: string): PlanItem {
  const item = findItem(plan, id);
  if (item.hold === undefined) throw new PlanError(`${id} is not a held task`);
  return item;
}

export interface AnswerInput {
  id: string;
  /** An option's text, or its 1-based number in the list. */
  option: string;
  /** The Fleet Admiral's words, stored exactly as given. */
  words: string;
  now?: Date;
}

/** The option recorded when the Fleet Admiral answers in their own words, choosing none of the listed ones. */
export const CUSTOM_OPTION = "custom";

/** Answer a hold: store the option and the exact words, and release it. */
export async function answerHold(
  root: string,
  input: AnswerInput,
  o: PlanOptions = {},
): Promise<PlanItem> {
  return updatePlan(root, answeringDecision(o), (current) => {
    const plan = requirePlanIn(current);
    const item = heldItem(plan, input.id);
    const hold = item.hold as Hold;
    if (hold.state === "answered")
      throw new PlanError(`${input.id} is already answered`);
    let chosen: string | undefined;
    if (/^\d+$/.test(input.option))
      chosen = hold.options[Number(input.option) - 1];
    if (chosen === undefined)
      chosen = hold.options.find((x) => x === input.option);
    if (chosen === undefined && input.option === CUSTOM_OPTION)
      chosen = CUSTOM_OPTION;
    if (chosen === undefined)
      throw new PlanError(
        `--option must be one of: ${hold.options.map((x, i) => `${i + 1}. ${x}`).join("; ")}`,
      );
    if (input.words.trim() === "")
      throw new PlanError("an answer needs the Fleet Admiral's words");
    const next: PlanItem = {
      ...item,
      status: "done",
      hold: {
        ...hold,
        state: "answered",
        until: undefined,
        answer: {
          option: chosen,
          words: input.words,
          at: (input.now ?? new Date()).toISOString(),
        },
      },
    };
    delete next.hold?.until;
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) => (i.id === item.id ? next : i)),
      },
      result: next,
    };
  });
}

/** Put a hold off to a date (YYYY-MM-DD); it stays open and keeps gating its origin. */
export async function deferHold(
  root: string,
  id: string,
  until: string,
  o: PlanOptions = {},
): Promise<PlanItem> {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(until) ||
    Number.isNaN(Date.parse(`${until}T00:00:00Z`)) ||
    new Date(`${until}T00:00:00Z`).toISOString().slice(0, 10) !== until
  )
    throw new PlanError(
      `--until: expected a real date as YYYY-MM-DD, got "${until}"`,
    );
  return updatePlan(root, o, (current) => {
    const plan = requirePlanIn(current);
    const item = heldItem(plan, id);
    const hold = item.hold as Hold;
    if (hold.state === "answered")
      throw new PlanError(`${id} is already answered`);
    const next: PlanItem = {
      ...item,
      hold: { ...hold, state: "deferred", until },
    };
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) => (i.id === id ? next : i)),
      },
      result: next,
    };
  });
}

export interface BearingHold {
  id: string;
  prompt: string;
  options: string[];
  /** The recommended option: the first one. */
  recommendation: string;
  reasons: string;
  /** `open`, or `deferred` while its date is still ahead. */
  state: "open" | "deferred";
  until?: string;
  /** The work this decision gates. */
  gates: { id: string; title: string; status: string };
}

export interface AnsweredHold {
  id: string;
  prompt: string;
  option: string;
  words: string;
  at: string;
}

export interface SpacedockAnswered {
  spacedock: string;
  path: string;
  holds: AnsweredHold[];
}

/** The answered holds of one repository, newest first. */
export function answeredHolds(
  root: string,
  o: PlanOptions = {},
): AnsweredHold[] {
  const plan = readPlan(root, o);
  if (plan === undefined) return [];
  const out: AnsweredHold[] = [];
  for (const i of plan.items) {
    const a = i.hold?.answer;
    if (i.hold === undefined || a === undefined) continue;
    out.push({
      id: i.id,
      prompt: i.hold.prompt,
      option: a.option,
      words: a.words,
      at: a.at,
    });
  }
  return out.sort((x, y) => y.at.localeCompare(x.at));
}

export interface SpacedockBearings {
  spacedock: string;
  path: string;
  holds: BearingHold[];
}

/** The open holds of one repository. A deferred hold whose date has come counts as open. */
export function openHolds(
  root: string,
  o: PlanOptions = {},
  today: string = new Date().toISOString().slice(0, 10),
): BearingHold[] {
  const plan = readPlan(root, o);
  if (plan === undefined) return [];
  const out: BearingHold[] = [];
  for (const i of plan.items) {
    const h = i.hold;
    if (h === undefined || h.state === "answered") continue;
    const origin = plan.items.find((x) => x.id === h.origin);
    const waiting = h.state === "deferred" && (h.until ?? "") > today;
    out.push({
      id: i.id,
      prompt: h.prompt,
      options: h.options,
      recommendation: h.options[0] as string,
      reasons: h.reasons,
      state: waiting ? "deferred" : "open",
      ...(waiting ? { until: h.until } : {}),
      gates: {
        id: h.origin,
        title: origin?.title ?? "",
        status: origin?.status ?? "",
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Command line

export interface HoldCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
}

export const HOLD_USAGE = [
  "Usage: fleetctl hold <task> --prompt <question> --option <text> [--option <text> ...] --reasons <why the first is recommended>",
  "       fleetctl hold answer <id> --option <text|number> --words <the Fleet Admiral's exact words>",
  "       fleetctl answer <id> [--option <text|number>] [--words <words>]  (an option, your own words, or both)",
  "       fleetctl hold defer <id> --until <YYYY-MM-DD>",
  "       fleetctl hold list [--json]",
  "       every command also takes --root <path> (default: the current folder's repository)",
];

/**
 * `fleetctl answer <id> [--option <text|number>] [--words <words>]`: an option alone records the
 * option's text as the words; words alone are a custom decision; both are kept as given.
 */
export async function runAnswerCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  try {
    const f = parseFlags(args, ["option", "words", "root"], []);
    if (f.positional.length !== 1)
      throw new PlanError("answer needs one argument: the decision id");
    const id = f.positional[0] as string;
    const option = one(f, "option");
    const words = one(f, "words");
    const noWords = words === undefined || words.trim() === "";
    if (option === undefined && noWords)
      throw new PlanError("answer needs --option, --words or both");
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const useOption = option ?? CUSTOM_OPTION;
    let useWords = words ?? "";
    if (noWords) {
      const plan = readPlan(root, po);
      const hold = plan === undefined ? undefined : findItem(plan, id).hold;
      if (hold === undefined) throw new PlanError(`${id} is not a held task`);
      const n = /^\d+$/.test(useOption) ? Number(useOption) : 0;
      useWords = (n > 0 ? hold.options[n - 1] : undefined) ?? useOption;
    }
    const item = await answerHold(
      root,
      { id, option: useOption, words: useWords },
      po,
    );
    o.out(`answered ${item.id}: ${item.hold?.answer?.option}`);
    try {
      const plan = readPlan(root, po);
      if (plan !== undefined)
        await fileDecision(root, plan, item.id, { home: o.home });
    } catch (e) {
      o.err(
        `fleetctl answer: the decision was not filed in Memory Alpha: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return 0;
  } catch (e) {
    return fail(o, "fleetctl answer", e);
  }
}

export const BEARINGS_USAGE =
  "Usage: fleetctl bearings [--json | --schema] [--root <path>]";

interface Flags {
  values: Map<string, string[]>;
  positional: string[];
  json: boolean;
  schema: boolean;
}

function parseFlags(args: string[], names: string[], bools: string[]): Flags {
  const values = new Map<string, string[]>();
  const positional: string[] = [];
  let json = false;
  let schema = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (bools.includes(name)) {
      if (eq !== -1) throw new PlanError(`--${name} takes no value`);
      if (name === "json") json = true;
      if (name === "schema") schema = true;
    } else if (names.includes(name)) {
      let v: string;
      if (eq !== -1) v = a.slice(eq + 1);
      else {
        const next = args[i + 1];
        if (next === undefined) throw new PlanError(`--${name} needs a value`);
        v = next;
        i++;
      }
      values.set(name, [...(values.get(name) ?? []), v]);
    } else throw new PlanError(`unknown option --${name}`);
  }
  return { values, positional, json, schema };
}

function one(f: Flags, name: string): string | undefined {
  const v = f.values.get(name);
  if (v === undefined) return undefined;
  if (v.length > 1) throw new PlanError(`--${name} given twice`);
  return v[0];
}

function pathOpts(o: HoldCommandOptions): PlanOptions {
  return {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home ?? homedir(),
  };
}

function fail(o: HoldCommandOptions, name: string, e: unknown): number {
  if (e instanceof LedgerError) {
    o.err(`${name}: ${e.message}`);
    return 1;
  }
  if (e instanceof PlanError) {
    o.err(`${name}: ${e.message}`);
    for (const p of e.problems) o.err(`${name}: ${p}`);
    return 1;
  }
  throw e;
}

export async function runHoldCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  const sub = args[0];
  const verb =
    sub === "answer" || sub === "defer" || sub === "list" ? sub : "hold";
  const name = verb === "hold" ? "fleetctl hold" : `fleetctl hold ${verb}`;
  if (sub === undefined) {
    for (const l of HOLD_USAGE) o.err(l);
    return 1;
  }
  try {
    const rest = verb === "hold" ? args : args.slice(1);
    const f = parseFlags(
      rest,
      {
        hold: ["prompt", "option", "reasons", "root"],
        answer: ["option", "words", "root"],
        defer: ["until", "root"],
        list: ["root"],
      }[verb] as string[],
      verb === "list" ? ["json"] : [],
    );
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const want = verb === "list" ? 0 : 1;
    if (f.positional.length !== want)
      throw new PlanError(
        want === 0 ? "list takes no arguments" : `${verb} needs one argument`,
      );
    const target = f.positional[0] as string;
    if (verb === "hold") {
      const prompt = one(f, "prompt");
      const reasons = one(f, "reasons");
      const options = f.values.get("option") ?? [];
      if (prompt === undefined) throw new PlanError("hold needs --prompt");
      if (options.length === 0) throw new PlanError("hold needs --option");
      if (reasons === undefined) throw new PlanError("hold needs --reasons");
      const item = await holdTask(
        root,
        { origin: target, prompt, options, reasons },
        po,
      );
      o.out(`held ${item.id}: ${target} waits for the Fleet Admiral`);
    } else if (verb === "answer") {
      const option = one(f, "option");
      const words = one(f, "words");
      if (option === undefined) throw new PlanError("answer needs --option");
      if (words === undefined) throw new PlanError("answer needs --words");
      const item = await answerHold(root, { id: target, option, words }, po);
      o.out(`answered ${item.id}: ${item.hold?.answer?.option}`);
      // Plan task 89: the answered decision goes to Memory Alpha as an Engineering Spec; a
      // hub that cannot be reached is a warning, the answer itself stands.
      try {
        const plan = readPlan(root, po);
        if (plan !== undefined)
          await fileDecision(root, plan, item.id, { home: o.home });
      } catch (e) {
        o.err(
          `${name}: the decision was not filed in Memory Alpha: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    } else if (verb === "defer") {
      const until = one(f, "until");
      if (until === undefined) throw new PlanError("defer needs --until");
      const item = await deferHold(root, target, until, po);
      o.out(`deferred ${item.id} until ${until}`);
    } else {
      const holds = openHolds(root, po);
      if (f.json) o.out(JSON.stringify(holds, null, 2));
      else if (holds.length === 0) o.out("no open holds");
      else
        for (const h of holds)
          o.out(
            `${h.id}  ${h.state}${h.until ? ` until ${h.until}` : ""}  gates ${h.gates.id}  ${h.prompt}`,
          );
    }
    return 0;
  } catch (e) {
    return fail(o, name, e);
  }
}

/** `fleetctl bearings`: the Fleet Admiral's decisions, by spacedock. */
export async function runBearingsCommand(
  args: string[],
  o: HoldCommandOptions & { fleetHome?: string },
): Promise<number> {
  try {
    const f = parseFlags(args, ["root"], ["json", "schema"]);
    if (f.schema) {
      o.out(JSON.stringify(BEARINGS_SCHEMA, null, 2));
      return 0;
    }
    if (f.positional.length > 0)
      throw new PlanError("bearings takes no arguments");
    const po = pathOpts(o);
    const root = one(f, "root");
    const docks: { name: string; path: string }[] = [];
    if (root !== undefined) {
      const top = findRepoRoot(root, po);
      docks.push({
        name: top.split(/[\\/]/).filter(Boolean).pop() ?? top,
        path: top,
      });
    } else
      for (const s of listSpacedocks({ ...po, fleetHome: o.fleetHome }))
        if (s.exists) docks.push({ name: s.name, path: s.path });
    const decisions: SpacedockBearings[] = [];
    const work: SpacedockWork[] = [];
    const heldShips: SpacedockHeldShips[] = [];
    const answered: SpacedockAnswered[] = [];
    for (const d of docks) {
      let holds: BearingHold[];
      try {
        holds = openHolds(d.path, po);
        const plan = readPlan(d.path, po);
        if (plan !== undefined) {
          const w = planWork(plan);
          if (w.inFlight.length + w.queued.length + w.recent.length > 0)
            work.push({ spacedock: d.name, path: d.path, ...w });
        }
      } catch (e) {
        if (e instanceof PlanError) continue; // a repository with an unreadable plan has no bearings
        throw e;
      }
      if (holds.length > 0)
        decisions.push({ spacedock: d.name, path: d.path, holds });
      try {
        const done = answeredHolds(d.path, po).slice(0, 20);
        if (done.length > 0)
          answered.push({ spacedock: d.name, path: d.path, holds: done });
      } catch {
        // an unreadable plan has no answered decisions to show
      }
      try {
        const { ships } = listShips(d.path, po);
        const held: HeldShip[] = [];
        for (const s of ships) {
          if (s.hold === undefined) continue;
          held.push({
            ship: s.sprint,
            reason: s.hold.reason,
            limit: s.hold.limit,
            ...(s.hold.limit_usd === undefined
              ? {}
              : { limit_usd: s.hold.limit_usd }),
            ...(s.hold.rank === undefined ? {} : { rank: s.hold.rank }),
            ...(s.hold.key === undefined ? {} : { key: s.hold.key }),
            held_at: s.hold.held_at,
            resets_at: s.hold.resets_at,
            held_agents: s.hold.held_agents,
          });
        }
        if (held.length > 0)
          heldShips.push({ spacedock: d.name, path: d.path, ships: held });
      } catch {
        // unreadable bridge logs do not hide the rest of the bearings report
      }
    }
    if (f.json)
      o.out(JSON.stringify({ decisions, work, answered, heldShips }, null, 2));
    else {
      if (decisions.length === 0 && heldShips.length === 0)
        o.out("no decisions waiting");
      for (const d of decisions) {
        o.out(`${d.spacedock}:`);
        for (const h of d.holds)
          o.out(
            `  ${h.id}  ${h.state}${h.until ? ` until ${h.until}` : ""}  gates ${h.gates.id} (${h.gates.title})  ${h.prompt}`,
          );
      }
      for (const d of heldShips) {
        o.out(`${d.spacedock} (held ships):`);
        for (const s of d.ships) {
          const amt = s.limit_usd === undefined ? "" : ` $${s.limit_usd}`;
          o.out(
            `  Ship ${s.ship}  held for ${s.reason} (${s.limit} limit${amt} reached; resets ${s.resets_at})`,
          );
        }
      }
      for (const w of work)
        o.out(
          `${w.spacedock}: ${w.inFlight.length} in flight, ${w.queued.length} queued, ${w.recent.length} recent`,
        );
    }
    return 0;
  } catch (e) {
    return fail(o, "fleetctl bearings", e);
  }
}
