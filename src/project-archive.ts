// Step 5, archiving the chats, of `fleetctl project deregister` (spec part 4.6). Wired in by src/project-deregister.ts.
import type { StepDefinition } from "./project-runs.ts";

export const archiveChats: StepDefinition["run"] = () => {
  throw new Error("not built yet");
};
