// The 1-minute trial of the standstill alarm (task P32.SS1.SH2.T12): a throwaway fleet home with one Task that has the
// owner's go, the alarm set to 1 minute, and a watcher that runs until the line is in the team chat, then half a minute
// more to see that it is not said again. No core, no agent and nothing of the real fleet is touched; the throwaway
// folder is removed at the end. Takes about 2 minutes; `--minutes 0.1` for a quick look.
//   bun dev/try-standstill.ts [--minutes <n>]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeStandinFleet, ownerCharter } from "../scripts/director-standin.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { SAY_KIND } from "../src/mailbox.ts";
import { authorizeItems } from "../src/plan-store.ts";
import { QUIET_ENV, standstillWatcher } from "./standstill-watcher.ts";

const at = process.argv.indexOf("--minutes");
const minutes = at < 0 ? 1 : Number(process.argv[at + 1]);
if (!Number.isFinite(minutes) || minutes <= 0) {
  console.error("usage: bun dev/try-standstill.ts [--minutes <n>]");
  process.exit(2);
}

Object.assign(process.env, QUIET_ENV);
delete process.env.HC_SOCKET;
delete process.env.HC_TERMINAL_SOCKET;
process.env.HC_SESSION = `fc-try-standstill-${process.pid}`;

// The environment may name the real fleet home: from here on it names none until the throwaway one exists.
delete process.env.FLEET_HOME;
const fleet = await makeStandinFleet({
  tasks: 1,
  charter: ownerCharter().replace("start = true", "start = false"),
});
process.env.FLEET_HOME = fleet.fleetHome;

let ok = false;
const stop = new AbortController();
try {
  writeFileSync(
    join(fleet.fleetHome, "settings.json"),
    JSON.stringify({ standstill_minutes: minutes }),
  );
  await authorizeItems(fleet.repo, "T1", true);
  const said = (): string[] =>
    readLedger(ledgerPath(fleet.repo))
      .records.filter((r) => r.kind === SAY_KIND)
      .map((r) => String(r.data?.text))
      .filter((l) => l.startsWith("Ordered work"));

  console.log(`throwaway fleet home: ${fleet.fleetHome}`);
  console.log(`waiting ${minutes} min for the alarm...`);
  const run = standstillWatcher(fleet.fleetHome, { signal: stop.signal });
  const started = Date.now();
  const until = started + minutes * 60_000 + 60_000;
  while (said().length === 0 && Date.now() < until) await Bun.sleep(250);
  if (said().length === 0) console.log("FAILED: no alarm was said");
  else {
    console.log(`after ${Math.round((Date.now() - started) / 1000)} s:`);
    console.log(said()[0]);
    const more = Math.min(30_000, minutes * 90_000);
    console.log(
      `waiting ${Math.round(more / 1000)} s more: it must not be said again...`,
    );
    await Bun.sleep(more);
    ok = said().length === 1;
    console.log(
      ok ? "OK: said once" : `FAILED: said ${said().length} times over`,
    );
  }
  stop.abort();
  await run;
} finally {
  stop.abort();
  fleet.cleanup();
}
process.exit(ok ? 0 : 1);
