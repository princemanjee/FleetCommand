// Only the plan home writes an automatic approval (task P10.SS1.SH1.T108). On 16 Dec, in GambitFighters, the
// watcher on the PC and the watcher on the Mac each found the same blocked task, each held its decision
// (P18.SS4.SH1.T7.D1, T4.D1) and each answered it with the recommended option, seconds apart and with its own
// timestamp. Two machines had written the same new file, `.fleet-decisions/<id>.json`, each its own way, so every
// push from the Mac met an add/add conflict there and was refused.
//
// The passes that act on their own, with nobody asking, run on every machine: `holdBlockedTasks` (the watcher and
// `fleetctl bearings`), the watcher's answer to a decision already open (`autoUnblockPass`) and the decision a Task
// in review gets (`settleReviews`). They now run only on the plan home (`fleetctl plan home`); every other
// machine takes the answer from the home through git, as it takes any answer. With no plan home set, every machine
// is its own home, as before.
//
// A decision a worker holds itself (`fleetctl hold`, a needs-decision report) is still answered at once where it
// is held: one machine makes that file, so there is no second writer.
import { autoApproveOn } from "./decision-files.ts";
import type { FleetHomeOptions } from "./fleet-home.ts";
import { isPlanHome, planHome } from "./plan-home.ts";

/** Whether this machine writes the automatic approvals: the standing order is on, and this is the plan home. */
export function autoApproveHere(o: FleetHomeOptions = {}): boolean {
  return autoApproveOn() && isPlanHome(planHome(o), {}, o);
}
