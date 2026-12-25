// Task P28.SS1.SH1.T2 proof: the Decisions and Tasks pages of the real window over a throwaway fleet in which the
// Director started one Task (handed to that machine's agent) and holds a question for the Orchestrator about another
// that no machine could take. Made-up data: a stand-in project, stand-in machines (mac, rog) and a stand-in start;
// a fleet home, a private herdr-core and a Herdr home of their own. The owner's window, fleet and repositories are
// never touched, and the window opens off every screen.
//   bun dev/p28-t2-director-window.ts <out folder>
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { makeStandinFleet } from "../scripts/director-standin.ts";
import { machineInbox } from "../src/chain.ts";
import { passLines } from "../src/director.ts";
import { LABEL_ROLE } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { openHolds } from "../src/hold.ts";
import { setItem } from "../src/plan-store.ts";
import { FIRST_MATE_ROLE } from "../src/wake-queue.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

// No detached `fleetctl hold commit` is left in the throwaway project: it would keep the folder busy.
process.env.FLEETCTL_NO_DECISION_COMMIT = "1";

const out = resolve(process.argv[2] ?? "p28-t2-shots");
mkdirSync(out, { recursive: true });
const appHome = mkdtempSync(join(tmpdir(), "fh-p28t2-"));
const top = resolve(import.meta.dir, "..");

const log: string[] = [];
const say = (l: string) => {
  log.push(l.trimEnd());
  console.log(l.trimEnd());
};

/** Two machines and one class with room for one agent: one Task starts, the other waits at the cap. */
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
degraded = "its fan failed (made up for the proof)"
`;

const fleet = await makeStandinFleet({
  tasks: 2,
  charter: CHARTER,
  logins: { mac: { "claude-code": true }, rog: { "claude-code": true } },
});
fleet.machines.splice(1);
// A First Mate runs on mac: the question is told there, as the one line in its inbox.
fleet.terminals.push({
  address: "fm1",
  state: "live",
  labels: { [LABEL_ROLE]: FIRST_MATE_ROLE },
} as unknown as Terminal);
// The Task that names the machine that is down can go nowhere as things are: that is the question.
await setItem(fleet.repo, "T1", { machine: "rog" });

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const hc = Bun.which("hc");
if (hc === null) throw new Error("no hc program on the PATH");
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, fleet.fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const fleetctl = (...a: string[]) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...a], {
    cwd: fleet.repo,
    encoding: "utf8",
    env: core.env,
    timeout: 120_000,
  });
  return `${r.stdout}${r.stderr}`.trim();
};

let pw: ProofWindow | undefined;
let failed = 0;
try {
  say("== 1. The Director's passes over the made-up fleet");
  const t0 = Date.now() - 3 * 60_000;
  fleet.deps.now = t0;
  for (const l of passLines(await fleet.pass(), false)) say(`  ${l}`);
  say("  (three minutes later)");
  fleet.deps.now = t0 + 3 * 60_000;
  const second = await fleet.pass();
  for (const l of passLines(second, false)) say(`  ${l}`);
  if (second.asked.length !== 1) {
    failed++;
    say("FAIL no question was held for the Orchestrator");
  }
  const owners = openHolds(fleet.repo).length;
  say(`the owner's open decisions in the plan: ${owners}`);
  if (owners !== 0) failed++;
  say("== fleetctl director questions");
  say(fleetctl("director", "questions"));
  say(`== 2. fleetctl inbox list ${machineInbox("mac")}`);
  say(fleetctl("inbox", "list", machineInbox("mac"), "--root", fleet.repo));
  say("== 3. fleetctl status");
  say(fleetctl("status", "--root", fleet.repo));

  say("== 4. The real window");
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1700, 1200] }),
  );
  pw = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p28t2-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  // A window off every screen draws a frame only when one is asked for: frames are asked for all along.
  const scratch = join(appHome, "scratch.png");
  const drawFor = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
      run(["shot", scratch]);
  };
  await drawFor(135_000); // a window out of focus asks for the fleet-wide list every 2 minutes
  for (const [cmd, name] of [
    [
      "go:decisions",
      "1-decisions-empty-while-a-task-is-held-for-the-orchestrator",
    ],
    ["tasks-page", "2-tasks-one-started-one-with-no-machine"],
  ] as const) {
    const d = run(["do", `fleet-view.${cmd}`]);
    if (d.status !== 0) say(`do ${cmd}: ${d.stderr || d.stdout}`);
    await drawFor(8000);
    const s = run(["shot", join(out, `${name}.png`)]);
    say(`frame ${name}.png ${s.status === 0 ? "" : s.stderr}`);
    if (s.status !== 0) failed++;
  }
} finally {
  if (pw !== undefined) {
    run(["do", "app.quit"]);
    await sleep(1500);
    pw.close();
  }
  core.stop();
  writeFileSync(join(out, "run-log.txt"), `${log.join("\n")}\n`);
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  fleet.cleanup();
}
say(failed === 0 ? "every step as expected" : `${failed} step(s) wrong`);
process.exit(failed === 0 ? 0 : 1);
