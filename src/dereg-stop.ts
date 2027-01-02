// Step 2, stopping the agents, of `fleetctl project deregister` (spec part 4.6). Wired in by src/project-deregister.ts.
import type { StepDefinition } from "./project-runs.ts";

export const stopAgents: StepDefinition["run"] = () => {
  throw new Error("not built yet");
};
