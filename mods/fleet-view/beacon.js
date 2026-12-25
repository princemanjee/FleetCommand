// A machine that was away says it is online again (task P30.SS1.SH1.T37): one notice in every connected window, once per
// return. The returns come with the fleet's member list (src/fleet-presence.ts), which the watchers share as soon as a
// machine is back; what this window told is kept with it, so a restart says nothing again. It is news and not a question:
// nothing is counted under "Needs you" and no agent is woken. The Ship's Log has a line of each (shipslog.js).
//
// The same few-second read of the two files keeps the list of machines current, with the live store or without it.
import { notify, shared, setShared } from "herdr";
import { claimJob, copyChanged, demo, fleetReturns, readFleetRoster, repeat } from "./lib.js";
import { returnNews, returnNotice } from "./fleetroster.js";

export const READ_EVERY_MS = 3000;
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
  let busy = false;
  const read = async (cx) => {
    if (busy || demo()) return;
    busy = true;
    try {
      const changed = await readFleetRoster();
      if (alive()) { tellReturns(); if (changed) { copyChanged(); cx.notify(); } }
    } catch {} finally { busy = false; }
  };
  cx.spawn(read);
  repeat(cx, READ_EVERY_MS, (cx) => { cx.spawn(read); }, alive);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./beacon.js";
import { registerMod } from "./modreg.js";
registerMod("beacon", SELF_MOD);
