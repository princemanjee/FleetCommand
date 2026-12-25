// A machine that was away says it is online again (task P30.SS1.SH1.T37): one notice in every connected window, once per
// return. The returns come with the fleet's member list (src/fleet-presence.ts), which the watchers share as soon as a
// machine is back; what this window told is kept with it, so a restart says nothing again. It is news and not a question:
// nothing is counted under "Needs you" and no agent is woken. The Ship's Log has a line of each (shipslog.js).
//
// The same few-second read of the two files keeps the list of machines current, with the live store or without it.
import { notify, shared, setShared } from "herdr";
import { claimJob, copyChanged, fleetReturns, readFleetRoster } from "./lib.js";
import { returnNews, returnNotice } from "./fleetroster.js";

export const READ_EVERY_MS = 3000;
export const READ_LIMIT_MS = 5000;
export const FIRST_READ_MS = 500;
/** What was told, by machine, kept in the window's shared values: they outlast a restart. */
export const SEEN_KEY = "mp.returnsSeen";

/** Tells the returns not told yet. Returns the notice raised, or null. */
export function tellReturns(now = Date.now()) {
  const had = shared(SEEN_KEY) ?? null;
  const { news, seen } = returnNews(fleetReturns(), had, now);
  if (JSON.stringify(had) !== JSON.stringify(seen)) setShared(SEEN_KEY, seen);
  if (!news.length) return null;
  const n = returnNotice(news);
  setShared("mp.beacon", { ...n, at: now, count: (shared("mp.beacon")?.count ?? 0) + 1 }); // the last one raised, for a proof
  notify({ ...n, level: "success", timeout: 10000, action: { name: "fleet-view.go:machines" } });
  return n;
}

export function startBeacon(cx) {
  const alive = claimJob("beacon");
  // The loop belongs to no view (owner null, as livestart.js), so it does not end with the one that started it.
  const FREE = { owner: null };
  const wait = (ms = READ_EVERY_MS) => new Promise((resolve) => { cx.timer.after(ms, () => resolve(null), FREE); });
  cx.spawn(async () => {
    // A layout switch just after the window opened drops the first views and what they asked is never answered; a question
    // merged into theirs hangs with it. So nothing is asked before the first wait.
    await wait(FIRST_READ_MS);
    let first = true;
    while (alive()) {
      try {
        // A read a layout switch dropped never answers: it is asked again, not waited for.
        const changed = await Promise.race([readFleetRoster(), wait(READ_LIMIT_MS)]);
        if (!alive()) return;
        if (changed !== null) tellReturns();
        // The first read draws too: the status bar's own read may have had the change. A shared value draws every view.
        if (changed || (first && changed !== null)) { first = false; copyChanged(); setShared("mp.fleetRev", (shared("mp.fleetRev") ?? 0) + 1); }
      } catch {}
      await wait();
    }
  }, FREE);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./beacon.js";
import { registerMod } from "./modreg.js";
registerMod("beacon", SELF_MOD);
