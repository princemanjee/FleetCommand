// Step 6, taking the project off the lists, of `fleetctl project deregister` (spec part 4.6). Wired in by src/project-deregister.ts.
import type { StepDefinition } from "./project-runs.ts";

export const takeOffTheLists: StepDefinition["run"] = () => {
  throw new Error("not built yet");
};
