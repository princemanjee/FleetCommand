// Supervisor view bridge (plan task 80): automatic restart, nudging and stuck detection run
// in `fleetctl watch` (src/supervisor.ts) so they keep working with the Herdr window closed.
// This module runs no timers and sends no nudges or restarts; it only reads what the watcher
// did for display and forwards manual Stop / Start signals to the watcher.
import { shared } from "herdr";
import { fleetctl, setSharedIf, fleetData, demo } from "./lib.js";
import { comparePicks, compareTasks } from "./counts.js";

const isEpic = (x) => x?.kind === "epic";
const POOL = new Set(["", "team", "any"]);
const PRIO = { urgent: 0, high: 1, normal: 2, low: 3 };
const leaseHolder = (x) =>
  x.lease && x.lease.until && new Date(x.lease.until).getTime() > Date.now()
    ? x.lease.by ?? ""
    : "";

// Pure display helper: To Do, dependencies done, mine or unassigned, not claimed by someone else.
export function readyFor(p, name) {
  const done = (d) => {
    const y = p.tasks.find((z) => String(z.id) === String(d));
    return !y || y.status === "done";
  };
  return p.tasks
    .filter(
      (x) =>
        x.status === "todo" &&
        !isEpic(x) &&
        (x.agent === name || POOL.has(x.agent ?? "")) &&
        (Array.isArray(x.after) ? x.after : []).every(done) &&
        ["", name].includes(leaseHolder(x)),
    )
    .sort(
      (a, b) =>
        (PRIO[a.priority] ?? 2) - (PRIO[b.priority] ?? 2) ||
        (a.agent === name ? 0 : 1) - (b.agent === name ? 0 : 1) ||
        comparePicks(a, b) ||
        compareTasks(a, b),
    );
}

// Read what the watcher's supervisor rules last observed and did (display only).
export async function loadSupervisorState() {
  // It comes with the fleet-wide refresh (plan task 157): no program of its own.
  const s = (await fleetData())?.supervisor;
  if (!s || typeof s !== "object") return null;
  setSharedIf("mp.supervisor", s, ["updated"]);
  return s;
}

// The watcher's last recorded status and action for one agent, or null.
export function supervisorStatusOf(slug, name) {
  const state = shared("mp.supervisor");
  return state?.status?.[slug]?.[name] ?? null;
}

// After a manual Start, let the watcher's auto-restart try again. Demo mode tells the real watcher nothing (bug B12).
export function resetRestarts(slug, name) {
  if (demo()) return;
  fleetctl(["watch", "reset-restarts", `${slug}/${name}`], {}, 15000).catch(() => {});
}

// A manual Stop tells the watcher to leave the agent stopped until it is started again by hand.
export function markManualStop(slug, name) {
  if (demo()) return;
  fleetctl(["watch", "manual-stop", `${slug}/${name}`], {}, 15000).catch(() => {});
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./supervisor.js";
import { registerMod } from "./modreg.js";
registerMod("supervisor", SELF_MOD);
