// Task P30.SS1.SH1.T13, run once on a machine (supervisor's decision, message 0007): the feed fix's own step, taken alone.
// The watchers before this branch never took the live status off an agent whose terminal ended before a watcher start,
// so the store still said "working" for agents gone since 21 Dec. This reads this machine's agent terminals and the
// agents the store shows live under this machine (storedLiveAgents, as the fixed feed does after a start), and takes the
// status off those with no terminal (endedAgentChanges). Nothing else of the feed runs: no ledger, plan or position file.
//
// Usage: bun dev/t13-clear-ended-agents.ts [--apply]   (without --apply it only says what it would do)

import { getFleetHome, listSpacedocks } from "../src/fleet-home.ts";
import { terminalAgentPass } from "../src/livestore-agents.ts";
import { endedAgentChanges, storedLiveAgents } from "../src/livestore-feed.ts";
import {
  feedUser,
  readJoin,
  SECRET_FEED,
  tcpUrl,
} from "../src/livestore-health.ts";
import { liveKey, nameToken } from "../src/livestore-keys.ts";
import { connectNats, kvPut } from "../src/livestore-nats.ts";
import { readSecret } from "../src/secret-store.ts";

const apply = process.argv.includes("--apply");
const home = getFleetHome();
const joined = readJoin(home);
if (!joined)
  throw new Error(`${home}: this machine has not joined the live store`);
const machine = nameToken(joined.machine);

const docks = listSpacedocks({ fleetHome: home }).map((s) => s.name);
const passes = await terminalAgentPass(undefined, docks);
if (passes === null)
  throw new Error(
    "the terminal core could not be read: nothing is known, so nothing is changed",
  );
// The terminals this machine runs now, under the keys the store holds (a terminal on another machine this core reaches
// is that machine's: left out, so no new key is made here).
const now = new Set<string>();
for (const a of passes)
  for (const t of a.agents)
    if (!t.task.includes("@"))
      now.add(
        `agents/${liveKey({ machine, spacedock: nameToken(a.spacedock) }, t.task)}`,
      );

const c = await connectNats(tcpUrl(joined), {
  user: feedUser(joined.machine),
  pass: await readSecret(SECRET_FEED, {}),
});
try {
  const stored = await storedLiveAgents(c, machine);
  const changes = endedAgentChanges(stored, now);
  console.log(
    `machine ${machine}: ${now.size} terminal(s) running: ${[...now].join(", ") || "none"}`,
  );
  console.log(
    `store shows ${stored.size} live: ${[...stored.keys()].join(", ") || "none"}`,
  );
  console.log(
    `${apply ? "taking" : "would take"} the status off ${changes.length}: ${changes.map((ch) => ch.key).join(", ") || "none"}`,
  );
  if (apply)
    for (const ch of changes)
      if (ch.op === "put")
        await kvPut(c, ch.bucket, ch.key, JSON.stringify(ch.value));
  if (apply) {
    const after = await storedLiveAgents(c, machine);
    console.log(
      `store shows ${after.size} live now: ${[...after.keys()].join(", ") || "none"}`,
    );
  }
} finally {
  c.close();
}
