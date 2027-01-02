// Step 4 of `fleetctl project new` (spec part 4.2, ticket 13): the feature list becomes the
// project's first ask and its Intake, through the same door as `fleetctl ask` (src/ask.ts). The
// grill Mission is given to the premade `new-project` agent (spec part 7.7); no build Mission is
// made. Safe to run twice: when the Intake is already recorded, nothing is added a second time,
// and if the previous run ended before hand-over it hands over once.
import { homedir } from "node:os";
import {
  ASK_EVENT,
  ASK_KEYS,
  detailText,
  handOver,
  type Intake,
  withIntake,
} from "./ask.ts";
import { isGrillTask } from "./brief.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import { type Plan, type PlanItem, updatePlan } from "./plan-store.ts";
import type { ProjectRun, StepOutcome } from "./project-runs.ts";

export const NEW_PROJECT_AGENT = "new-project";

function featuresOf(run: ProjectRun): string[] {
  const raw = run.input.features;
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    !raw.every((f): f is string => typeof f === "string" && f.trim() !== "")
  )
    throw new Error("the run has no features to record as the first ask");
  return raw;
}

function intakeOf(plan: Plan, task: PlanItem, fallbackTitle: string): Intake {
  const ship = plan.items.find((i) => i.id === task.parent);
  const station = plan.items.find((i) => i.id === ship?.parent);
  const planet = plan.items.find((i) => i.id === station?.parent);
  return {
    planet: planet?.id ?? "",
    station: station?.id ?? "",
    ship: ship?.id ?? "",
    task: task.id,
    title: planet?.title ?? fallbackTitle,
  };
}

export async function keepFirstAsk(run: ProjectRun): Promise<StepOutcome> {
  if (run.projectPath === null) throw new Error("the run names no folder");
  const root = run.projectPath;
  const ask = featuresOf(run).join("\n");
  const at = new Date().toISOString();
  const opts = {
    platform: process.platform as Platform,
    home: homedir(),
    project: run.project,
    actor: run.askedBy,
  };

  type WriteResult = { existing: Intake } | { made: Intake };

  const outcome = await updatePlan<WriteResult>(root, opts, (stored) => {
    const existing = stored?.items.find(
      (i) =>
        i.level === "task" &&
        detailText(i, ASK_KEYS.ask) === ask &&
        isGrillTask(stored, i),
    );
    if (existing !== undefined && stored !== undefined)
      return {
        plan: undefined,
        result: { existing: intakeOf(stored, existing, run.project) },
      };
    const { plan, result } = withIntake(
      stored ?? emptyPlan(run.project),
      {
        ask,
        place: { newPlanet: true },
        title: run.project,
        agent: NEW_PROJECT_AGENT,
      },
      at,
    );
    return { plan, result: { made: result } };
  });

  if ("existing" in outcome) {
    const recorded = readLedger(ledgerPath(root, opts)).records.some(
      (e) => e.kind === ASK_EVENT && e.data?.task === outcome.existing.task,
    );
    if (!recorded) {
      await handOver(root, ask, outcome.existing, opts);
      return `handed over first ask ${outcome.existing.task} (${NEW_PROJECT_AGENT})`;
    }
    return `first ask already recorded as ${outcome.existing.task}`;
  }

  await handOver(root, ask, outcome.made, opts);
  return `recorded first ask as ${outcome.made.task} (${NEW_PROJECT_AGENT})`;
}
