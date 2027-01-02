// Step 2 of `fleetctl project new` (spec part 4.2): the private GitHub repository. Not built yet.
// Called by src/project-new.ts only when --no-github was not given.
import type { ProjectRun, StepOutcome } from "./project-runs.ts";

export function createGithubRepository(_run: ProjectRun): StepOutcome {
  throw new Error("the GitHub repository step is not built yet");
}
