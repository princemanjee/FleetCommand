// The fleet's work goes behind the owner's own programs (task P30.SS1.SH1.T71; the supervisor's
// order of 25 Dec 2026, when the PC stood at 100 percent from morning and the owner's own programs
// had to share every core with the agents' test runs).
//
// Every agent, landing, check, test run and build that fleetctl starts runs below normal priority:
// on Windows the BELOW_NORMAL_PRIORITY_CLASS, on the Mac and Linux nice 10. It is set once, where
// fleetctl starts the work, and not in each command: a process started by one that runs below
// normal runs below normal too (Windows hands the class on from a below-normal parent; nice is
// inherited). The terminal core, the watcher and the First Mate stay normal, so the fleet still
// answers at once while the machine is busy.
//
// A priority is only ever lowered here. A process that already runs lower is left as it is, and
// one that cannot be reached (it ended, or it belongs to another account) is passed by: starting
// work never fails for this.
//
// Standard library only.
import { getPriority, constants as osConstants, setPriority } from "node:os";
import { descendantsOf, sampleParents } from "./process-tree.ts";

/**
 * What work runs at: 10. On Windows Node and Bun map it to BELOW_NORMAL_PRIORITY_CLASS; elsewhere
 * it is the nice value.
 */
export const WORK_PRIORITY = osConstants.priority.PRIORITY_BELOW_NORMAL;

/** `FLEET_WORK_PRIORITY=normal` leaves everything as it is started. */
export const WORK_PRIORITY_ENV = "FLEET_WORK_PRIORITY";

export interface PriorityDeps {
  env?: Record<string, string | undefined>;
  get?: (pid: number) => number;
  set?: (pid: number, priority: number) => void;
  parents?: () => Map<number, number> | undefined;
}

/** Whether work is left at the priority it starts with (the setting above). */
export function workPriorityOff(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[WORK_PRIORITY_ENV]?.trim().toLowerCase() === "normal";
}

/**
 * Put one process below normal. True when it runs there afterwards (also when it already ran
 * that low or lower); false when it could not be reached or the setting turns this off.
 */
export function lowerPriority(
  pid: number | undefined | null,
  deps: PriorityDeps = {},
): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0)
    return false;
  if (workPriorityOff(deps.env)) return false;
  const get = deps.get ?? getPriority;
  const set = deps.set ?? setPriority;
  try {
    // A higher number is a lower priority: never raise what already runs lower.
    if (get(pid) >= WORK_PRIORITY) return true;
    set(pid, WORK_PRIORITY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Put a started program and everything it has started so far below normal; what it starts from
 * now on inherits it. Returns the process numbers that run below normal afterwards. Used where
 * the program was started by something else (an agent's terminal is started by the terminal
 * core, which stays normal), so it may already have children when it is reached.
 */
export function lowerTreePriority(
  root: number | undefined | null,
  deps: PriorityDeps = {},
): number[] {
  if (typeof root !== "number" || !Number.isInteger(root) || root <= 0)
    return [];
  if (workPriorityOff(deps.env)) return [];
  const done: number[] = [];
  // The root first: whatever it starts while the others are looked up is already low.
  if (lowerPriority(root, deps)) done.push(root);
  const parents = (deps.parents ?? sampleParents)();
  if (parents === undefined) return done;
  for (const pid of descendantsOf(parents, root))
    if (pid !== root && lowerPriority(pid, deps)) done.push(pid);
  return done;
}
