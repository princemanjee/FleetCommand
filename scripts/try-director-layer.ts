// Try the Director as a layer (task P28.SS1.SH1.T2) in a throwaway home: `bun scripts/try-director-layer.ts`.
// Two stand-in machines (mac and rog). `fleetctl director pass` runs through the real command with a
// stand-in core and start; `fleetctl inbox list` and `fleetctl status` are the real program, run
// against the throwaway project. Nothing outside a temporary folder is touched.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { machineInbox } from "../src/chain.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import { DIRECTOR_HANDED_KIND } from "../src/director-handoff.ts";
import { LABEL_ROLE } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { FIRST_MATE_ROLE } from "../src/wake-queue.ts";
import { makeStandinFleet, type StandinFleet } from "./director-standin.ts";

// A plan write starts a detached `fleetctl hold commit --delay 10` in the project's folder; left running, it
// keeps the throwaway folder busy and its removal fails (EBUSY on Windows). The try-it commits nothing.
process.env.FLEETCTL_NO_DECISION_COMMIT = "1";

const say = (s = "") => console.log(s);

/** Two machines, one class, no local fallback; the wait is one minute so the try-it is short. */
const CHARTER = `schema_version = 1
name = "standin"

[director]
start = true
classes = ["claude-code"]
login_check_minutes = 15
director_wait_minutes = 1

[director.caps]
claude-code = 4

[[director.machines]]
name = "mac"
max_cloud = 1
max_local = 0

[[director.machines]]
name = "rog"
max_cloud = 1
max_local = 0
`;

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function fleetctl(f: StandinFleet, ...args: string[]): string[] {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: f.repo,
    encoding: "utf8",
    env: {
      ...process.env,
      FLEET_HOME: f.fleetHome,
      FLEETCTL_NO_LIVESTORE_CHECK: "1",
    },
  });
  return `${r.stdout}${r.stderr}`.split(/\r?\n/).filter((l) => l.trim() !== "");
}

async function director(
  f: StandinFleet,
  sub: "plan" | "pass",
  now?: number,
): Promise<void> {
  say(`   $ fleetctl director ${sub}`);
  await runDirectorCommand([sub], {
    out: (l) => say(`     ${l}`),
    err: (l) => say(`     ${l}`),
    fleetHome: f.fleetHome,
    deps: { ...f.deps, ...(now === undefined ? {} : { now }) },
  });
}

const FIRST_MATE = {
  address: "fm1",
  state: "live",
  labels: { [LABEL_ROLE]: FIRST_MATE_ROLE },
} as unknown as Terminal;

/** What the First Mate on mac has to read. */
function inbox(f: StandinFleet): void {
  say(`   $ fleetctl inbox list ${machineInbox("mac")}`);
  for (const l of fleetctl(
    f,
    "inbox",
    "list",
    machineInbox("mac"),
    "--root",
    f.repo,
  ))
    say(`     ${l}`);
}

say(
  "1. Two machines, both signed in, three ready Tasks; a First Mate runs on mac:",
);
const a = await makeStandinFleet({
  tasks: 3,
  charter: CHARTER,
  logins: { mac: { "claude-code": true }, rog: { "claude-code": true } },
});
try {
  a.machines.splice(1); // the stand-in core knows rog only; mac is this machine
  a.terminals.push(FIRST_MATE);
  await director(a, "pass");
  say(
    "   (the third Task only waits for a slot: a full queue is no question, however long)",
  );
  await director(a, "pass", Date.now() + 120 * 60_000);
  say("   $ fleetctl director questions");
  for (const l of fleetctl(a, "director", "questions")) say(`     ${l}`);
  say("   the director.handed records in the ledger (machine, Task, why):");
  for (const r of readLedger(ledgerPath(a.repo)).records)
    if (r.kind === DIRECTOR_HANDED_KIND)
      say(`     ${r.data?.machine}  ${r.data?.task}  ${r.data?.why}`);
  say("   (a normal start puts no line in any inbox: only a question does)");
  inbox(a);
} finally {
  a.cleanup();
}

say();
say(
  "2. The class signed out on both machines; the wait (director_wait_minutes) is 1 minute:",
);
const b = await makeStandinFleet({
  tasks: 3,
  charter: CHARTER,
  logins: { mac: { "claude-code": false }, rog: { "claude-code": false } },
});
try {
  b.machines.splice(1);
  const t0 = Date.now();
  await director(b, "pass", t0);
  say("   (two minutes later; no First Mate runs anywhere yet)");
  await director(b, "plan", t0 + 2 * 60_000);
  await director(b, "pass", t0 + 2 * 60_000);
  say(
    "   (the question is kept, untold: nothing is queued where nobody looks)",
  );
  inbox(b);
  say("   (a minute later a First Mate runs on mac: it is told, once)");
  b.terminals.push(FIRST_MATE);
  await director(b, "pass", t0 + 3 * 60_000);
  await director(b, "pass", t0 + 4 * 60_000);
  inbox(b);
  say("   $ fleetctl status");
  for (const l of fleetctl(b, "status", "--root", b.repo)) say(`     ${l}`);
  say("   $ fleetctl bearings   (the owner's decisions: none)");
  for (const l of fleetctl(b, "bearings", "--root", b.repo)) say(`     ${l}`);
  say('   $ fleetctl director answer DQ-mac-1 "wait for the sign-in"');
  for (const l of fleetctl(
    b,
    "director",
    "answer",
    "DQ-mac-1",
    "wait for the sign-in",
  ))
    say(`     ${l}`);
  say(
    "   (an hour later: answered, it is not asked again, and its line is cleared)",
  );
  await director(b, "pass", t0 + 63 * 60_000);
  inbox(b);
} finally {
  b.cleanup();
}
