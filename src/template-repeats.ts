// The watcher proposes a specialized template when work repeats (task P29.SS3.SH1.T1, decision D6; spec
// .scratch/orchestration-layers/spec.md, section 7). Accepted Tasks done with `builder` are counted by kind: the
// first two words of the title that say something (agent-suggest's word match). At three of one kind the Captain
// holding the next open Task of that kind gets one wake naming the three. It asks, and starts nothing.
//
//   - One wake for each kind of a project. `<fleet home>/watcher/template-repeats.json` keeps the proposal, and no
//     second one is made while it is there, nor while the project has a template proven or being proven on the kind.
//   - A level that does not run is passed over, up to the First Mate, as a question is (src/question-wakes.ts).
//   - Only the plan home asks, since every machine sees the same plan.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { DEFAULT_TEMPLATE, wordsOf } from "./agent-suggest.ts";
import { loadTemplates } from "./agent-templates.ts";
import { loadCharter } from "./charter.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { isHeld, listSpacedocks } from "./fleet-home.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import { type Holder, holderName, holdersAbove } from "./hold-levels.ts";
import { withLedgerLock } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { isPlanHome, planHome } from "./plan-home.ts";
import { type Plan, type PlanItem, readPlan } from "./plan-store.ts";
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

const PLATFORM = process.platform as Platform;
const PLAT = { platform: PLATFORM };

export const REPEAT_EVERY_MS = 60_000;
export const REPEAT_REASON = "template-repeat";
/** How many accepted Tasks of one kind make a proposal. */
export const REPEATS = 3;

/** The kind of a Task by its title; undefined when the title says too little to tell. */
export function kindOf(title: string): string | undefined {
  const words = [...wordsOf(title)].slice(0, 2);
  return words.length < 2 ? undefined : words.sort().join(" ");
}

export interface Repeat {
  kind: string;
  /** The accepted Tasks, the oldest accept first. */
  from: string[];
  /** The next open Task of the kind, on which a draft can be proven. */
  next?: string;
}

/** The first Task of a kind that no one has started. */
export function nextOfKind(plan: Plan, kind: string): string | undefined {
  return plan.items.find(
    (i) =>
      i.level === "task" &&
      (i.agent === undefined || i.agent === DEFAULT_TEMPLATE) &&
      (i.status === "backlog" || i.status === "todo") &&
      i.accepted === undefined &&
      kindOf(i.title) === kind,
  )?.id;
}

/** Every kind with three or more accepted `builder` Tasks: the last three of each. Pure. */
export function repeatsOf(plan: Plan): Repeat[] {
  const by = new Map<string, PlanItem[]>();
  for (const i of plan.items) {
    if (i.level !== "task" || i.agent !== DEFAULT_TEMPLATE || !i.accepted)
      continue;
    const kind = kindOf(i.title);
    if (kind !== undefined) by.set(kind, [...(by.get(kind) ?? []), i]);
  }
  return [...by].flatMap(([kind, items]) => {
    if (items.length < REPEATS) return [];
    const from = items
      .sort((a, b) =>
        (a.accepted?.at ?? "").localeCompare(b.accepted?.at ?? ""),
      )
      .slice(-REPEATS)
      .map((i) => i.id);
    const next = nextOfKind(plan, kind);
    return [{ kind, from, ...(next === undefined ? {} : { next }) }];
  });
}

/** The kinds the project already has a template for, by the Task each was to be proven on. */
function coveredKinds(root: string, plan: Plan): Set<string> {
  const out = new Set<string>();
  for (const t of loadTemplates({ repoRoot: root })) {
    const trial = t.table?.trial;
    if (typeof trial !== "string") continue;
    const item = plan.items.find((i) => i.id === trial);
    const kind = item === undefined ? undefined : kindOf(item.title);
    if (kind !== undefined) out.add(kind);
  }
  return out;
}

/** What the woken agent reads. */
export function proposalLine(spacedock: string, r: Repeat): string {
  const proving = r.next ?? "<the next Task of this kind>";
  return `${REPEATS} Tasks of one kind ("${r.kind}") in ${spacedock} were done with ${DEFAULT_TEMPLATE}: ${r.from.join(", ")}. Propose a specialized template: fleetctl agent template draft --from ${r.from.join(",")}, save it with the command it prints (fleetctl agent template new ... --scope project --trial ${proving}), and prepare that Task with --agent <slug>. It stays a trial until that Task is accepted.`;
}

// ---------------------------------------------------------------------------
// What was proposed

interface Proposal extends Repeat {
  wake: string;
  to: Holder;
  /** How often the wake moved up because its agent ended before reading it. */
  step: number;
}
/** By project folder, then by kind. */
type Book = Record<string, Record<string, Proposal>>;

export function repeatsFile(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "watcher", "template-repeats.json");
}

function readBook(file: string): Book {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { asked?: unknown };
    return typeof v.asked === "object" && v.asked !== null
      ? (v.asked as Book)
      : {};
  } catch {
    return {}; // none yet, or a broken one: at worst an open proposal is made once more
  }
}

function writeBook(file: string, book: Book): void {
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify({ v: 1, asked: book })}\n`);
  renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// The pass

export interface RepeatWake extends Repeat {
  spacedock: string;
  to: Holder;
}

export interface RepeatPass {
  wakes: RepeatWake[];
  problems: string[];
}

export interface RepeatOptions {
  fleetHome: string;
  spacedocks: readonly {
    name: string;
    path: string;
    exists?: boolean;
    status?: string;
  }[];
  /** The live terminals, asked for only when a wake has to find its agent. */
  view: () => Promise<CoreView>;
  now?: () => number;
}

/** One pass over the projects: queues a wake for each kind of work that repeats and was not proposed yet. */
export async function repeatPass(o: RepeatOptions): Promise<RepeatPass> {
  const out: RepeatPass = { wakes: [], problems: [] };
  const fleet = { fleetHome: o.fleetHome };
  if (!isPlanHome(planHome(fleet), {}, fleet)) return out;
  const file = repeatsFile(o.fleetHome);
  let seen: Promise<CoreView> | undefined;
  const terminals = async () => {
    seen ??= o.view();
    return (await seen).terminals;
  };
  await withLedgerLock(file, {}, async () => {
    const book = readBook(file);
    const was = JSON.stringify(book);
    for (const s of o.spacedocks) {
      if (s.exists === false || isHeld(s.status)) continue;
      const asked = book[s.path] ?? {};
      try {
        await passOver(s, asked, o, terminals, out);
      } catch (e) {
        out.problems.push(
          `${s.name}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      if (Object.keys(asked).length > 0) book[s.path] = asked;
    }
    if (JSON.stringify(book) !== was) writeBook(file, book);
  });
  return out;
}

async function passOver(
  s: { name: string; path: string },
  asked: Record<string, Proposal>,
  o: RepeatOptions,
  terminals: () => Promise<readonly Terminal[]>,
  out: RepeatPass,
): Promise<void> {
  const plan = readPlan(s.path);
  if (plan === undefined) return;
  const orchestrators = standingQueuePaths(o.fleetHome);
  const waiting = new Set(listPending(orchestrators).map((e) => e.id));
  const fresh = repeatsOf(plan).filter((r) => asked[r.kind] === undefined);
  const covered =
    fresh.length === 0 ? new Set<string>() : coveredKinds(s.path, plan);
  const todo: Repeat[] = [
    ...fresh.filter((r) => !covered.has(r.kind)),
    // A wake whose agent ended before reading it goes to the next level that runs.
    ...Object.values(asked).filter((p) => waiting.has(p.wake)),
  ];
  if (todo.length === 0) return;
  const dock = spacedockNameOf(loadCharter(s.path).charter, s.path, PLATFORM);
  const live = await terminals();
  const at = (o.now ?? Date.now)();
  for (const r of todo) {
    const had = asked[r.kind];
    if (had !== undefined && holderTerminal(live, dock, had.to) !== undefined)
      continue;
    const origin = r.next ?? (r.from.at(-1) as string);
    const to: Holder = holdersAbove(plan, origin, "commander").find(
      (h) =>
        h.level === "orchestrator" ||
        holderTerminal(live, dock, h) !== undefined,
    ) ?? { level: "orchestrator" };
    const step = had === undefined ? 0 : had.step + 1;
    const id = `template-repeat-${s.name}-${r.from.join("-")}-${step}`;
    const { kind, from, next } = r;
    const repeat = { kind, from, ...(next === undefined ? {} : { next }) };
    // `question` is how the delivery finds the agent of a level (src/standing-orchestrators.ts).
    const entry: QueuedQuestion = {
      id,
      ts: new Date(at).toISOString(),
      spacedock: s.name,
      actor: origin,
      state: "template proposal",
      line: proposalLine(s.name, repeat),
      reason: REPEAT_REASON,
      question: { id: origin, step, holder: to, dock },
    };
    const queued = enqueueWake(
      to.level === "orchestrator" ? wakeQueuePaths(o.fleetHome) : orchestrators,
      entry,
    );
    if (had !== undefined)
      withdrawWakes(orchestrators, (e) => e.id === had.wake);
    asked[kind] = { ...repeat, wake: id, to, step };
    if (queued) out.wakes.push({ ...repeat, spacedock: s.name, to });
  }
}

/** What a pass did, in lines: `fleetctl watch pass --once` and the watcher's log. */
export function repeatText(r: RepeatPass): string[] {
  return [
    ...r.wakes.map(
      (w) =>
        `${w.spacedock}: propose a template for "${w.kind}" (${w.from.join(", ")}): wakes ${holderName(w.to)}`,
    ),
    ...r.problems.map((p) => `not read: ${p}`),
  ];
}

export interface RepeatTickOptions {
  fleetHome: string;
  /** `null`: this watcher has no core, so only the First Mate can be woken. */
  connect?: ConnectOptions | null;
  view?: () => Promise<CoreView>;
  log?: (line: string) => void;
}

/** The watcher's pass; what it queued goes to the log. */
export async function repeatTick(o: RepeatTickOptions): Promise<void> {
  const r = await repeatPass({
    fleetHome: o.fleetHome,
    spacedocks: listSpacedocks({ fleetHome: o.fleetHome }),
    view:
      o.view ??
      (o.connect === null
        ? async () => ({ terminals: [], machines: [] })
        : () => coreView(o.connect ?? undefined)),
  });
  for (const l of repeatText(r)) o.log?.(`templates: ${l}`);
}
