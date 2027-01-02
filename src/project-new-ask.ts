// Step 4 of `fleetctl project new` (spec part 4.2): the feature list becomes the project's first ask.
// Not built yet. Called by src/project-new.ts; the features are in the run's `input.features`, each
// as typed.
import type { ProjectRun, StepOutcome } from "./project-runs.ts";

export function keepFirstAsk(_run: ProjectRun): StepOutcome {
  throw new Error("the first ask step is not built yet");
}
