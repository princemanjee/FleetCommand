// What the Tasks page reads from the live store (task P39.SS2.SH2.T7): nothing of the project by itself. The open tasks and the
// running agents are in its summary, which every page has. The project's tasks are read only when its finished ones are to be
// shown, or when its machine keeps no summary to draw from.
import { token } from "./livestore-read.js";
import { ofProject } from "./reads-shared.js";

const WHOLE = (globalThis.__fvTasksWhole ??= new Set());
/** Whether project `name`'s tasks are to be read whole. Says whether that changed. */
export function wantTasks(name, on) {
  const k = token(name);
  if (WHOLE.has(k) === on) return false;
  if (on) WHOLE.add(k); else WHOLE.delete(k);
  return true;
}
export const reads = (c) => (c.project && WHOLE.has(token(c.project)) ? ofProject(c, "tasks") : []);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-tasks-page.js";
import { registerMod } from "./modreg.js";
registerMod("reads-tasks-page", SELF_MOD);
