// Try the Director (task P10.SS1.SH1.T165) in a throwaway home: `bun scripts/try-director.ts`.
// Stand-in machines (mac, rog, pc) and classes, 20 ready Tasks, the owner's caps and order from the
// charter. Nothing outside a temporary folder is touched: no core, no agent, no real fleet home.
import {
  dispatchArgv,
  type LoginCheckError,
  type LoginResult,
  OLDER_BUILD_REASON,
} from "../src/director.ts";
import { readLedger, ledgerPath } from "../src/ledger.ts";
import { SUPERVISOR_STARTED_KIND } from "../src/supervisor-log.ts";
import { fillLines, makeStandinFleet } from "./director-standin.ts";

const say = (s = "") => console.log(s);

say(
  "1. All machines up, every class signed in, 20 ready Tasks, the Mac at 8 GB free:",
);
const a = await makeStandinFleet();
try {
  const r = await a.pass();
  for (const s of r.started)
    say(
      `   started ${s.task.id} (${s.task.priority}) on ${s.machine} as ${s.class}`,
    );
  say("   fill:");
  for (const l of fillLines(a)) say(`     ${l}`);
  for (const k of r.skips) say(`   waits ${k.task.id}: ${k.why}`);
  const notes = readLedger(ledgerPath(a.repo)).records.filter(
    (x) => x.kind === SUPERVISOR_STARTED_KIND,
  );
  say(`   supervisor notes written: ${notes.length}; the first says:`);
  say(`     ${String(notes[0]?.data?.why)}`);

  say();
  say(
    "2. The agent on one ROG Task finishes; the next pass starts the next Task:",
  );
  const onRog = a.starts.find((s) => s.start.machine === "rog");
  if (onRog === undefined) throw new Error("nothing ran on rog");
  await a.finish(onRog.start.task.id);
  say(`   ${onRog.start.task.id} finished on rog`);
  const r2 = await a.pass();
  for (const s of r2.started)
    say(`   started ${s.task.id} on ${s.machine} as ${s.class}: ${s.why}`);
  if (r2.started.length === 0) say("   (nothing started)");
} finally {
  a.cleanup();
}

say();
say(
  "3. ROG marked degraded, Claude signed out on the Mac, Antigravity signed out on the PC and ROG:",
);
const b = await makeStandinFleet({
  degraded: "marked by hand for the try-it",
  logins: {
    mac: { "claude-code": false, antigravity: true },
    rog: { "claude-code": true, antigravity: false },
    pc: { "claude-code": true, antigravity: false },
  },
});
try {
  const r = await b.pass();
  say("   fill:");
  for (const l of fillLines(b)) say(`     ${l}`);
  const mac = r.started.find((s) => s.machine === "mac");
  if (mac !== undefined) say(`   a Mac start's reason: ${mac.why}`);
  for (const k of r.skips.slice(0, 2)) say(`   waits ${k.task.id}: ${k.why}`);
} finally {
  b.cleanup();
}

say();
say(
  "4. The stand-in ROG is a Windows machine with the project at C:\\Code\\GitHub\\standin (task P10.SS1.SH1.T169):",
);
const c = await makeStandinFleet({
  remoteRoots: {
    rog: "C:\\Code\\GitHub\\standin",
    pc: "C:\\Code\\GitHub\\standin",
  },
});
try {
  const r = await c.pass();
  const rog = c.starts.find((s) => s.core === "rog");
  if (rog === undefined) throw new Error("nothing started on rog");
  say(
    `   ${r.started.filter((s) => s.machine === "rog").length} Tasks started on rog; the first runs:`,
  );
  say(
    `     ${(() => {
      const a = dispatchArgv(rog, c.fleetHome);
      return `fleetctl ${a.slice(a.indexOf("--fleet")).join(" ")}`;
    })()}`,
  );
  for (const f of r.failed)
    say(`   start failed ${f.start.task.id} on ${f.start.machine}: ${f.error}`);
} finally {
  c.cleanup();
}

say();
say(
  "5. The ROG has not registered the project; the PC's fleetctl is an older build without login-check:",
);
const d = await makeStandinFleet({ remoteRoots: {} });
const ok = { signedIn: true, detail: "stand-in", at: "" };
const older: LoginCheckError = { error: OLDER_BUILD_REASON, olderBuild: true };
const fine: Record<string, LoginResult> = {
  "claude-code": ok,
  antigravity: ok,
};
d.deps.checkOn = async (core) => (core === "pc" ? older : fine);
try {
  const r = await d.pass();
  for (const m of r.machines)
    if (m.unavailable !== undefined)
      say(`   ${m.def.name} gets nothing new: ${m.unavailable}`);
  const f = r.failed.find((x) => x.start.machine === "rog");
  if (f !== undefined)
    say(`   start failed ${f.start.task.id} on rog: ${f.error}`);
} finally {
  d.cleanup();
}
