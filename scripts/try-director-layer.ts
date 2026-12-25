// Try the Director as a layer (task P28.SS1.SH1.T2) in a throwaway home: `bun scripts/try-director-layer.ts`.
// Two stand-in machines (mac and rog). `fleetctl director pass` runs through the real command with a
// stand-in core and start; `fleetctl inbox list` and `fleetctl status` are the real program, run
// against the throwaway project. Nothing outside a temporary folder is touched.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { machineInbox } from "../src/chain.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import { makeStandinFleet, type StandinFleet } from "./director-standin.ts";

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

say("1. Two machines, both signed in, two ready Tasks:");
const a = await makeStandinFleet({
  tasks: 2,
  charter: CHARTER,
  logins: { mac: { "claude-code": true }, rog: { "claude-code": true } },
});
try {
  a.machines.splice(1); // the stand-in core knows rog only; mac is this machine
  await director(a, "pass");
  for (const m of ["mac", "rog"]) {
    say(`   $ fleetctl inbox list ${machineInbox(m)}`);
    for (const l of fleetctl(
      a,
      "inbox",
      "list",
      machineInbox(m),
      "--root",
      a.repo,
    ))
      say(`     ${l}`);
  }
} finally {
  a.cleanup();
}

say();
say(
  "2. The class signed out on both machines; the wait (director_wait_minutes) is 1 minute:",
);
const b = await makeStandinFleet({
  tasks: 1,
  charter: CHARTER,
  logins: { mac: { "claude-code": false }, rog: { "claude-code": false } },
});
try {
  b.machines.splice(1);
  const t0 = Date.now();
  await director(b, "pass", t0);
  say("   (two minutes later)");
  await director(b, "plan", t0 + 2 * 60_000);
  await director(b, "pass", t0 + 2 * 60_000);
  say("   (a minute later again: the one question stands, none is added)");
  await director(b, "pass", t0 + 3 * 60_000);
  say("   $ fleetctl status");
  for (const l of fleetctl(b, "status", "--root", b.repo)) say(`     ${l}`);
} finally {
  b.cleanup();
}
