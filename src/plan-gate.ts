// The plan gate (task P30.SS1.SH1.T40): no build Task of a new project starts before the project has a spec the owner
// approved and the Task has a real breakdown. DeskCam's first version was dispatched as one build Task five minutes after
// it was asked for, under "Default epic", "Default feature" and "Default sprint", with a spec the agent wrote while
// building and nobody approved.
//
// `dispatchTask` asks `startRefusal`, so every way to start a Task meets it: the First Mate's `fleetctl dispatch`, the
// Director, a loop, a workflow and FleetView's buttons. The Director asks it too, before it plans a start. Doctor, the
// live store and FleetView's project page read `planState`.
//
// What passes without a plan: a scout, a Task on a read-only agent template, a REA or grilling Task (knowledge, not a
// change), a Task the owner already accepted (its landing), a project with accepted build work that is not marked as
// needing its plan, and a Task the owner's own word started.
//
// A Task written from an ask's tickets (src/ask.ts, task P29.SS1.SH1.T1) waits for the owner's go (`fleetctl task
// authorize`) in every project, also one with accepted work.
import { loadTemplates, toAgentTemplate } from "./agent-templates.ts";
import { type BriefKind, isGrillTask } from "./brief.ts";
import {
  AUTO_WORDS,
  fileOnlyDecisions,
  OLD_AUTO_WORDS,
} from "./decision-files.ts";
import { runGitHidden } from "./git-run.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import {
  ADHOC_TITLE,
  DEFAULT_TITLES,
  type Hold,
  isAuthorized,
  LOOPS_TITLE,
  noteItem,
  type Plan,
  PlanError,
  type PlanItem,
  type PlanOptions,
  updatePlan,
  WORKFLOWS_TITLE,
} from "./plan-store.ts";

/** The ledger record of the owner's word that started a Task without its plan. */
export const GATE_OVERRIDE_EVENT = "plan.gate-override";

/** Keys of an item's `detail` the gate reads. They travel with the plan, so every machine holds the same project. */
export const GATE_KEYS = {
  /** On an epic: the project needs its plan though it has accepted work; the value says why. */
  needsPlan: "needs_plan",
  /** On a Task: the owner's words that let it start without the plan. */
  override: "start_override",
  /** On a Task: why it needs no work item (`fleetctl task set <id> --no-items "<why>"`). */
  noItems: "no_work_items",
  /** On a Task: "scout" when its dispatch was for knowledge only. */
  dispatchKind: "dispatch_kind",
  /** On a Task written from an ask's tickets (src/ask.ts): its Intake Task. It waits for the owner's go. */
  fromAsk: "ask_from",
} as const;

export interface ApprovedSpec {
  /** The decision the owner approved it with. */
  decision: string;
  file: string;
  commit: string;
}

export interface PlanState {
  /** Build Tasks do not start until what is lacking is there. */
  held: boolean;
  /** Why the project was marked as needing its plan, when it was. */
  marked?: string;
  spec?: ApprovedSpec;
  /** A Task under an epic, feature and sprint with their own names has a work item, or says why it needs none. */
  breakdown: boolean;
  /** What the project does not have, in plain words; empty when it has both. */
  lacks: string[];
  /** The one line doctor and the project's page show. */
  line: string;
}

const detailText = (i: PlanItem, key: string): string | undefined => {
  const v = i.detail?.[key];
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
};

// ---------------------------------------------------------------------------
// The spec

const YES = /^\s*(yes|approved?|go ahead)\b/i;
const NOT_AS_IT_IS =
  /\b(not|but|except|unless|after|once|with changes|change it)\b/i;
const FILE =
  /(?<![\w./~-])(?:\.?[A-Za-z0-9_~])[\w./~-]*\.(?:md|markdown|txt|html|adoc|pdf)\b/g;
const COMMIT = /\b[0-9a-f]{7,40}\b/g;
const SPEC_WORD = /(^|[^a-z])spec(ification)?s?([^a-z]|$)/i;

/** The owner's own yes: not the First Mate's, a proof window's or an automatic approval's. */
function ownersYes(answer: Hold["answer"]): boolean {
  if (answer === undefined) return false;
  if (answer.by !== undefined && answer.by !== "fleet-admiral") return false;
  if (answer.words === AUTO_WORDS || answer.words === OLD_AUTO_WORDS)
    return false;
  const said =
    (answer.chosen ?? []).length > 0
      ? (answer.chosen as string[])
      : [answer.own ?? answer.words];
  return said.every((s) => YES.test(s) && !NOT_AS_IT_IS.test(s));
}

/** The spec the owner approved: an answered decision that names a spec file and a commit that holds it. */
export function approvedSpec(
  root: string,
  plan: Plan | undefined,
): ApprovedSpec | undefined {
  const decisions = [
    ...(plan?.items ?? []).flatMap((i) =>
      i.hold === undefined ? [] : [{ id: i.id, hold: i.hold }],
    ),
    // A decision on file whose Task this machine's plan lacks.
    ...fileOnlyDecisions(root, plan).map((r) => ({ id: r.id, hold: r })),
  ];
  for (const { id, hold } of decisions) {
    if (hold.state !== "answered" || hold.kind === "permission") continue;
    const text = `${hold.prompt}\n${hold.reasons}`;
    if (!SPEC_WORD.test(hold.prompt) || !ownersYes(hold.answer)) continue;
    for (const commit of new Set(text.match(COMMIT) ?? []))
      for (const file of new Set(text.match(FILE) ?? []))
        if (
          runGitHidden(root, ["cat-file", "-e", `${commit}:${file}`]).code === 0
        )
          return { decision: id, file, commit };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The breakdown

/** A name fleetctl gave, which nobody chose. Read when asked: this module may load before the plan store does. */
const isGivenName = (title: string): boolean =>
  [...Object.values(DEFAULT_TITLES), ADHOC_TITLE].some(
    (t) => t.toLowerCase() === title.trim().toLowerCase(),
  );

interface Breakdown {
  /** The epic, feature and sprint above the Task whose names fleetctl gave them, top first. */
  unnamed: PlanItem[];
  noItems: boolean;
}

function breakdownOf(plan: Plan, task: PlanItem): Breakdown {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const above: PlanItem[] = [];
  for (
    let p = byId.get(task.parent ?? "");
    p !== undefined && above.length < 8;
    p = byId.get(p.parent ?? "")
  )
    above.unshift(p);
  // One run of a loop or a workflow is made by fleetctl, as a single step.
  const oneRun = above.some(
    (i) => i.title === LOOPS_TITLE || i.title === WORKFLOWS_TITLE,
  );
  // A small ask is a Space Station of its own under the standing Ad hoc Planet, whose name is no gap in its breakdown.
  const smallAsk = detailText(task, GATE_KEYS.fromAsk) !== undefined;
  return {
    unnamed: above.filter(
      (i) =>
        isGivenName(i.title) &&
        !(smallAsk && i.level === "epic" && i.title === ADHOC_TITLE),
    ),
    noItems:
      !oneRun &&
      detailText(task, GATE_KEYS.noItems) === undefined &&
      !plan.items.some((i) => i.level === "item" && i.parent === task.id),
  };
}

// ---------------------------------------------------------------------------
// The project

const isTask = (i: PlanItem): boolean =>
  i.level === "task" && i.hold === undefined;

/** Accepted work that built something under the project's own rules: no research, and nothing let through by override. */
function isAcceptedBuild(plan: Plan, i: PlanItem): boolean {
  return (
    isTask(i) &&
    // A Task finished before acceptances were recorded has only its status.
    (i.accepted !== undefined || i.status === "done") &&
    i.kind !== "rea" &&
    i.detail?.[GATE_KEYS.dispatchKind] !== "scout" &&
    detailText(i, GATE_KEYS.override) === undefined &&
    !isGrillTask(plan, i)
  );
}

function markOf(plan: Plan | undefined): string | undefined {
  for (const i of plan?.items ?? []) {
    if (i.level !== "epic") continue;
    const why = detailText(i, GATE_KEYS.needsPlan);
    if (why !== undefined) return why;
  }
  return undefined;
}

/** Whether the project's build Tasks need the plan: it is marked, or nothing it built was accepted yet. */
function isHeld(plan: Plan | undefined): boolean {
  return (
    markOf(plan) !== undefined ||
    !(plan?.items ?? []).some((i) => isAcceptedBuild(plan as Plan, i))
  );
}

/** What the project has of an approved spec and a real breakdown, and whether its build Tasks wait for them. */
export function planState(root: string, plan: Plan | undefined): PlanState {
  const marked = markOf(plan);
  const held = isHeld(plan);
  const spec = approvedSpec(root, plan);
  const breakdown = (plan?.items ?? []).some((i) => {
    if (!isTask(i)) return false;
    const b = breakdownOf(plan as Plan, i);
    return b.unnamed.length === 0 && !b.noItems;
  });
  const lacks = [
    ...(spec === undefined ? ["no spec the owner approved"] : []),
    ...(breakdown
      ? []
      : [
          "no real breakdown (a named epic, feature and sprint, and work items)",
        ]),
  ];
  const line =
    lacks.length === 0
      ? `approved spec ${spec?.file} at ${spec?.commit} (${spec?.decision}), and a breakdown with work items`
      : `${lacks.join("; ")}: ${
          held
            ? "build Tasks do not start until it is there; research, spec and planning Tasks do"
            : "it goes on, because it has accepted build work"
        }`;
  return {
    held,
    ...(marked === undefined ? {} : { marked }),
    ...(spec === undefined ? {} : { spec }),
    breakdown,
    lacks,
    line,
  };
}

/** What the project's page shows when something is lacking; `{}` when nothing is or there is no plan to say it of. */
export function planGateOf(
  root: string,
  plan: Plan | undefined,
): { planGate?: { held: boolean; line: string } } {
  if (plan === undefined) return {};
  const s = planState(root, plan);
  return s.lacks.length === 0
    ? {}
    : { planGate: { held: s.held, line: s.line } };
}

// ---------------------------------------------------------------------------
// The refusal

export interface StartHow {
  kind: BriefKind;
  /** The agent template it is started from can change nothing; default: read from the Task's own template. */
  readOnly?: boolean;
  home?: string;
}

function templateIsReadOnly(
  root: string,
  slug: string | undefined,
  home: string | undefined,
): boolean {
  if (slug === undefined) return false;
  try {
    const t = loadTemplates({
      repoRoot: root,
      ...(home === undefined ? {} : { home }),
    }).find((x) => x.slug === slug);
    return t !== undefined && toAgentTemplate(t).tools.read_only;
  } catch {
    return false;
  }
}

/** Whether this start is for knowledge only: a scout, or an agent template that can change nothing. */
export function isScoutStart(
  root: string,
  item: PlanItem,
  how: StartHow,
): boolean {
  return (
    how.kind === "scout" ||
    (how.readOnly ?? templateIsReadOnly(root, item.agent, how.home))
  );
}

const listed = (words: string[]): string =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Why a build Task may not start, in one line with the command that settles each part, or undefined when it may. */
export function startRefusal(
  root: string,
  plan: Plan,
  item: PlanItem,
  how: StartHow,
): string | undefined {
  if (
    item.accepted !== undefined ||
    item.kind === "rea" ||
    isGrillTask(plan, item) ||
    detailText(item, GATE_KEYS.override) !== undefined ||
    isScoutStart(root, item, how)
  )
    return undefined;
  const intake = detailText(item, GATE_KEYS.fromAsk);
  if (intake !== undefined && !isAuthorized(item))
    return `${item.id} is not started: it is a ticket of the ask in ${intake}, and waits for the owner's go (fleetctl task authorize ${item.id}, or its Ship, Space Station or Planet)`;
  if (!isHeld(plan)) return undefined;
  const parts: string[] = [];
  if (approvedSpec(root, plan) === undefined)
    parts.push(
      `the project has no spec the owner approved (ask him: fleetctl hold ${item.id} --prompt "Approve the spec <file> at commit <commit>?" --option "Approve the spec" --reason "<why>" --option "Change it first" --reason "<why>" --recommend 1)`,
    );
  const b = breakdownOf(plan, item);
  if (b.unnamed.length > 0)
    parts.push(
      `${listed(b.unnamed.map((i) => i.id))} ${b.unnamed.length === 1 ? "has no name of its" : "have no names of their"} own (${b.unnamed
        .map((i) => `fleetctl plan set ${i.id} --title "<name>"`)
        .join("; ")})`,
    );
  if (b.noItems)
    parts.push(
      `${item.id} has no work item (fleetctl plan add --level item --parent ${item.id} --title "<step>", or say why it needs none: fleetctl task set ${item.id} --no-items "<why>")`,
    );
  if (parts.length === 0) return undefined;
  const why =
    markOf(plan) === undefined
      ? "a new project builds only from an approved plan"
      : "this project is marked as needing its plan";
  return `${item.id} is not started, ${why}: ${parts.join("; ")}. Research, spec and planning start with --kind scout`;
}

// ---------------------------------------------------------------------------
// Records

function withDetailKey(
  i: PlanItem,
  key: string,
  value: string | null,
): PlanItem {
  const detail = { ...(i.detail ?? {}) };
  const detail_sources = { ...(i.detail_sources ?? {}) };
  delete detail[key];
  delete detail_sources[key];
  if (value !== null) {
    detail[key] = value;
    detail_sources[key] = "recorded";
  }
  return { ...i, detail, detail_sources };
}

/** Mark the project as one that needs its plan, with why, though it has accepted work; null takes the mark off. */
export async function setNeedsPlan(
  root: string,
  why: string | null,
  o: PlanOptions = {},
): Promise<void> {
  if (why !== null && why.trim() === "")
    throw new PlanError("--why needs the reason, in plain words");
  await updatePlan(root, o, (plan) => {
    const first = plan?.items.find((i) => i.level === "epic");
    if (plan === undefined || first === undefined)
      throw new PlanError(
        "there is no plan here to mark; a project with no plan already waits for one",
      );
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) =>
          why !== null && i.id === first.id
            ? withDetailKey(i, GATE_KEYS.needsPlan, why.trim())
            : i.detail?.[GATE_KEYS.needsPlan] === undefined
              ? i
              : withDetailKey(i, GATE_KEYS.needsPlan, null),
        ),
      },
      result: undefined,
    };
  });
}

/** Record the owner's word that this one Task starts without the plan: on the Task, as its note and in the ledger. */
export async function recordStartOverride(
  root: string,
  task: string,
  words: string,
  refusal: string,
  o: PlanOptions & LedgerOptions = {},
): Promise<void> {
  const said = words.trim();
  if (said === "")
    throw new PlanError("--owner-override needs the owner's words");
  await updatePlan(root, o, (plan) => ({
    plan: {
      ...(plan as Plan),
      items: (plan as Plan).items.map((i) =>
        i.id === task ? withDetailKey(i, GATE_KEYS.override, said) : i,
      ),
    },
    result: undefined,
  }));
  await noteItem(
    root,
    task,
    `Started without an approved plan on the owner's word: "${said}"`,
    "system",
    o,
  );
  await appendEvent(
    root,
    {
      kind: GATE_OVERRIDE_EVENT,
      actor: "owner",
      data: { task, words: said, refusal },
    },
    o,
  );
}
