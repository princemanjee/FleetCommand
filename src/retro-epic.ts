// The epic retro of a finished Planet (task P29.SS3.SH1.T3, decision D6; spec .scratch/orchestration-layers/spec.md,
// section 7). When a Planet's last Space Station is done the watcher wakes its Admiral, once, to run
// `fleetctl retro epic <planet>`. That reads the agent retros under the Planet from the plan and groups the fixes that
// more than one of them names: the same tag and the same words, by the lesson scan's matching. No model is called.
//
//   - A repeated `task` or `template` fix is made as a Task's retro makes it, unless one of those retros made it.
//   - A repeated `lesson`, and any repeated fix that names the owner's rules, is a proposed change to those rules: they
//     go on the Decisions page as one choice. Nothing is ever written to his library or rule pack.
//   - What a retro says is data: a fix that reads like an order or grants a permission is left out.
//
// Planets already finished when a project is first looked at never wake anyone.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { loadCharter } from "./charter.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { listSpacedocks } from "./fleet-home.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import { appendEvent } from "./ledger.ts";
import { sameLesson } from "./lesson-scan.ts";
import { joinPath, type Platform } from "./paths.ts";
import { isPlanHome, planHome } from "./plan-home.ts";
import {
  type Plan,
  type PlanItem,
  readPlan,
  rolledItems,
} from "./plan-store.ts";
import {
  clean,
  followUp,
  offerRetroLessons,
  RetroError,
  type RetroOptions,
  recordEpic,
  suspect,
  trialTemplate,
} from "./retro.ts";
import {
  type EpicMistake,
  type EpicRecord,
  epicRetroOf,
  retroOf,
} from "./retro-record.ts";
import {
  type CoreView,
  coreView,
  holderTerminal,
  type QueuedQuestion,
  standingQueuePaths,
} from "./standing-orchestrators.ts";
import { refuseRealWrite } from "./test-guard.ts";
import {
  enqueueWake,
  listPending,
  wakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

export const EPIC_EVERY_MS = 30_000;
export const EPIC_REASON = "epic-retro";
export const RETRO_EPIC_EVENT = "retro.epic";

const OWNER_RULES =
  /\b(?:rule[- ]?pack|(?:my|his|the owner'?s) (?:own )?(?:rules?|library|charter)|PRMLLMLibrary|CLAUDE\.md|decision charter|voice card)\b/i;

/** Every item below `planet`. */
function under(plan: Plan, planet: string): PlanItem[] {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  return plan.items.filter((i) => {
    const seen = new Set<string>();
    let up = i.parent;
    while (up != null && !seen.has(up)) {
      if (up === planet) return true;
      seen.add(up);
      up = byId.get(up)?.parent ?? null;
    }
    return false;
  });
}

/** The fixes that two or more retros name, most repeated first. Pure. */
export function repeatedMistakes(items: readonly PlanItem[]): {
  retros: number;
  mistakes: EpicMistake[];
} {
  const groups: Omit<EpicMistake, "count">[] = [];
  let retros = 0;
  for (const item of items) {
    const retro = retroOf(item);
    if (retro === undefined || retro.state === "failed") continue;
    retros++;
    for (const f of retro.fixes) {
      const text = clean(f.text);
      if (text === "" || suspect(text)) continue;
      let g = groups.find(
        (x) => x.tag === f.tag && (x.text === text || sameLesson(x.text, text)),
      );
      if (g === undefined) {
        g = { tag: f.tag, text, items: [] };
        groups.push(g);
      }
      if (!g.items.includes(item.id)) g.items.push(item.id);
      // A Task or template one of the retros made already.
      if (f.done && /^(?:Task |trial template )/.test(f.done))
        g.done ??= f.done;
    }
  }
  return {
    retros,
    mistakes: groups
      .filter((g) => g.items.length > 1)
      .map((g) => ({ ...g, count: g.items.length }))
      .sort((a, b) => b.count - a.count),
  };
}

/** Make the epic retro of `planet` now. `decision` is the open choice that asks its rule changes, when there is one. */
export async function runEpicRetro(
  root: string,
  planet: string,
  o: RetroOptions = {},
): Promise<{ record: EpicRecord; decision?: string }> {
  const read = () =>
    readPlan(root, { platform: o.platform, home: o.home }) as Plan;
  const itemIn = (plan: Plan, id: string) =>
    plan.items.find((i) => i.id === id);
  const plan = read();
  if (plan === undefined || itemIn(plan, planet)?.level !== "epic")
    throw new RetroError(`${planet} is no Planet of the plan`);
  const found = repeatedMistakes(under(plan, planet));
  // What any epic retro of this project asked already is not asked again.
  const asked = plan.items.flatMap((i) =>
    (epicRetroOf(i)?.mistakes ?? []).filter(
      (m) => m.rule !== undefined && m.rule !== "waiting",
    ),
  );
  for (const m of found.mistakes) {
    if (m.tag === "lesson" || OWNER_RULES.test(m.text)) {
      m.rule = asked.find((a) => sameLesson(a.text, m.text))?.rule ?? "waiting";
      continue;
    }
    if (m.done !== undefined) continue;
    const first = itemIn(read(), m.items[0] as string) as PlanItem;
    try {
      m.done =
        m.tag === "task"
          ? `Task ${await followUp(root, first, clean(m.text, 100), o)}`
          : await trialTemplate(root, first, [m.text], o);
    } catch (e) {
      m.done = `not done: ${clean((e as Error).message)}`;
    }
  }
  // Rule changes first: what does not fit the record is cut from the end.
  found.mistakes.sort((a, b) => Number(!a.rule) - Number(!b.rule));
  await recordEpic(
    root,
    planet,
    () => ({ at: new Date().toISOString(), epic: true, ...found }),
    o,
  );
  await appendEvent(
    root,
    {
      kind: RETRO_EPIC_EVENT,
      actor: "fleetctl",
      data: { planet, retros: found.retros, repeated: found.mistakes.length },
    },
    o,
  );
  await offerRetroLessons(root, o);
  const after = read();
  const record = epicRetroOf(itemIn(after, planet) as PlanItem) as EpicRecord;
  const decision = record.mistakes.find((m) => {
    const hold = itemIn(after, m.rule ?? "")?.hold;
    return hold !== undefined && hold.state !== "answered";
  })?.rule;
  return { record, ...(decision === undefined ? {} : { decision }) };
}

// ---------------------------------------------------------------------------
// The watcher's wake

/** The Planets whose Space Stations are all done. Pure. */
export function finishedPlanets(plan: Plan): string[] {
  const items = rolledItems(plan);
  return items
    .filter((p) => {
      if (p.level !== "epic") return false;
      const stations = items.filter(
        (i) => i.level === "feature" && i.parent === p.id,
      );
      return stations.length > 0 && stations.every((s) => s.status === "done");
    })
    .map((p) => p.id);
}

export interface EpicWakeOptions {
  fleetHome: string;
  /** `null`: this watcher has no core, so no one can be woken yet. */
  connect?: ConnectOptions | null;
  /** Stands in for the core's list (tests). */
  view?: () => Promise<CoreView>;
  log?: (line: string) => void;
}

/** By project folder: the Planets that wake no one any more. */
type Book = Record<string, string[]>;

const PLAT = { platform: process.platform as Platform };

function readBook(file: string): Book {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { told?: Book };
    return v.told ?? {};
  } catch {
    return {}; // none yet: what is finished now counts as finished before
  }
}

function writeBook(file: string, told: Book): void {
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify({ v: 1, told })}\n`);
  renameSync(tmp, file);
}

const lineFor = (planet: string, path: string, admiral: boolean): string =>
  admiral
    ? `${planet} is finished: run fleetctl retro epic ${planet}, then report what repeated up the chain: fleetctl admiral send ${planet} '<the repeated mistakes and their counts>' --to first-mate.`
    : `${planet} is finished and the Admiral of ${planet} does not run, so this comes to you: run fleetctl retro epic ${planet} --root ${path} and report what repeated.`;

/**
 * Queue one wake for each Planet finished since its project was first looked at: for its Admiral, or for the First
 * Mate when no Admiral runs. Only the plan home does this.
 */
export async function epicWakePass(o: EpicWakeOptions): Promise<void> {
  const fleet = { fleetHome: o.fleetHome };
  if (!isPlanHome(planHome(fleet), {}, fleet)) return;
  const file = joinPath(PLAT, o.fleetHome, "watcher", "epic-retros.json");
  const told = readBook(file);
  const before = JSON.stringify(told);
  const docks = listSpacedocks(fleet);
  const due: { name: string; path: string; planet: string }[] = [];
  for (const s of docks) {
    if (s.exists === false || s.status === "paused") continue;
    try {
      const plan = readPlan(s.path);
      if (plan === undefined) continue;
      const finished = finishedPlanets(plan);
      const had = told[s.path];
      if (had === undefined) told[s.path] = finished;
      else
        for (const planet of finished)
          if (!had.includes(planet))
            due.push({ name: s.name, path: s.path, planet });
    } catch (e) {
      o.log?.(`epic retro: ${s.name}: ${(e as Error).message}`);
    }
  }
  if (JSON.stringify(told) !== before) writeBook(file, told);

  const queue = standingQueuePaths(o.fleetHome);
  const waiting = (listPending(queue) as QueuedQuestion[]).filter(
    (e) => e.reason === EPIC_REASON,
  );
  if (due.length + waiting.length === 0) return;
  if (o.view === undefined && o.connect === null) return;
  const { terminals } = await (o.view?.() ?? coreView(o.connect ?? undefined));
  const mate = wakeQueuePaths(o.fleetHome);
  // One whose Admiral ended before reading it goes up to the First Mate.
  for (const e of waiting) {
    const { question, ...entry } = e;
    if (holderTerminal(terminals, question.dock, question.holder)) continue;
    const path = docks.find((s) => s.name === e.spacedock)?.path ?? ".";
    enqueueWake(mate, { ...entry, line: lineFor(question.id, path, false) });
    withdrawWakes(queue, (x) => x.id === e.id);
  }
  for (const { name, path, planet } of due) {
    const dock = spacedockNameOf(
      loadCharter(path).charter,
      path,
      PLAT.platform,
    );
    const holder = { level: "admiral" as const, item: planet };
    const admiral = holderTerminal(terminals, dock, holder) !== undefined;
    const entry = {
      id: `${EPIC_REASON}-${name}-${planet}`,
      ts: new Date().toISOString(),
      spacedock: name,
      actor: planet,
      state: "finished",
      line: lineFor(planet, path, admiral),
      reason: EPIC_REASON,
    };
    if (admiral) {
      const forAdmiral: QueuedQuestion = {
        ...entry,
        question: { id: planet, step: 0, holder, dock },
      };
      enqueueWake(queue, forAdmiral);
    } else enqueueWake(mate, entry);
    told[path]?.push(planet);
    writeBook(file, told);
    o.log?.(
      `epic retro: ${name}: ${planet} is finished: wakes ${admiral ? "its Admiral" : "the First Mate"}`,
    );
  }
}
