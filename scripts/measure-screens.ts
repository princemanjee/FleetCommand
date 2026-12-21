// Measures what a FleetView page costs to draw (task P10.SS1.SH1.T166, the live-store plan; --live: task P26.SS4.SH1.T1).
// Measuring only: it reads, it changes nothing.
//
//   bun scripts/measure-screens.ts [--pages a,b] [--choice all] [--mod <FleetView folder>] [--live [--store-down]] [--json]
//
// For each page it draws, with the same FleetView code the window runs and the screen check's headless host
// (src/screen-check-render.ts), from live data:
//   cold  the page opened first, with nothing read yet (the store and the 4 s read cache emptied first), as
//         when the window opens on that page;
//   warm  the same page drawn again at once, the store holding the answers just read, as when the owner
//         clicks back to it.
// Every program the page starts is timed and counted: the fleetctl calls (and which go to another machine
// with --fleet), their time and the bytes they print. `screen fleet` itself reaches every machine of the
// fleet; its fan-out is reported separately (fleets reached and the calls that makes).
// Last, the ledgers on this machine: each spacedock's .fleet/ledger/events.jsonl and plan.json sizes.
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getFleetHome } from "../src/fleet-home.ts";
import { closedPort, pointJoinAtDeadPort } from "../src/measure-store-down.ts";
import { bunSocket } from "../src/live-socket.ts";
import { type ExecResult, runProgram } from "../src/screen-check-host.ts";
import {
  loadFleetView,
  PAGES,
  type PageName,
  renderPages,
} from "../src/screen-check-render.ts";

interface Call {
  args: string;
  ms: number;
  bytes: number;
  remote: boolean;
  ok: boolean;
}
interface PageCost {
  page: PageName;
  pass: "cold" | "warm";
  ms: number;
  calls: number;
  remoteCalls: number;
  /** Task P26.SS4.SH1.T2: how many `screen fleet --snapshots` the pass started (0 while the live store is up). */
  snapshotCalls: number;
  callMs: number;
  bytes: number;
  slowest: string;
  problems: string[];
}

const argv = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const pages = (opt("pages")?.split(",") ?? [...PAGES]) as PageName[];
const choice = opt("choice") ?? "all";
const modDir = opt("mod");
const asJson = argv.includes("--json");
// Task P26.SS4.SH1.T1: `--live` draws each page from the live connection (the window's own way: the store's values in
// memory) instead of from today's reads. The connection is opened before the page is drawn, as the window has it open
// before a click, so the page's time is the draw alone; the connection's own time is reported beside it.
const live = argv.includes("--live");
// Task P26.SS5.SH1.T2: `--store-down` (with --live) points the join record at an address that refuses, so the pages draw
// as when the store is stopped: the saved last values marked 'as of', no cross-machine program. The store is not touched.
const storeDown = argv.includes("--store-down");

/** What `fleetctl` says (stdout) for the live draw: this machine's join record, password and plan home. */
async function liveOptions() {
  let joinText: string | null = null;
  try {
    joinText = readFileSync(
      join(getFleetHome(), "live-store", "join.json"),
      "utf8",
    );
  } catch {}
  if (storeDown) joinText = pointJoinAtDeadPort(joinText, await closedPort());
  let joinedAs: string | null = null;
  try {
    joinedAs = joinText
      ? (JSON.parse(joinText.replace(/^\uFEFF/, "")).machine ?? null)
      : null;
  } catch {}
  let ph: { here?: boolean; fleet?: string; home?: string } | null = null;
  try {
    ph = JSON.parse(
      (
        await runProgram("fleetctl", ["plan", "home", "--json"], {
          timeout: 60000,
        })
      ).stdout,
    );
  } catch {}
  let last: string | null = null;
  try {
    last = readFileSync(join(getFleetHome(), "live", "last.json"), "utf8");
  } catch {}
  return {
    join: joinText,
    last,
    home: ph?.here ? joinedAs : (ph?.fleet ?? ph?.home ?? null),
    password: async () => {
      const r = await runProgram(
        "fleetctl",
        ["secret", "get", "livestore-window"],
        { timeout: 30000 },
      );
      return r.code === 0
        ? { ok: true, value: r.stdout.replace(/\r?\n$/, "") }
        : {
            ok: false,
            err: "no live store password: run fleetctl livestore join",
          };
    },
  };
}
const liveOpts = live ? await liveOptions() : null;
let liveInfo: { phase: string | null; keys: number; connectMs: number }[] = [];

let log: Call[] = [];
const exec = async (
  command: string,
  args: string[] = [],
  options: { timeout?: number; cwd?: string; stdin?: string } = {},
): Promise<ExecResult> => {
  const t0 = performance.now();
  let r: ExecResult = { code: 1, stdout: "", stderr: "" };
  try {
    r = await runProgram(command, args, options);
    return r;
  } finally {
    const words = args.map(String);
    log.push({
      // The home folder is masked: the report may be committed to a repository that will be public.
      args: [command.split(/[\\/]/).pop(), ...words]
        .join(" ")
        .split(homedir())
        .join("~")
        .slice(0, 160),
      ms: Math.round(performance.now() - t0),
      bytes: r.stdout.length,
      remote: words.includes("--fleet"),
      ok: r.code === 0,
    });
  }
};

/** The fleet-wide read of every spacedock's snapshot (15 MB today): `screen fleet ... --snapshots`. */
const isSnapshotRead = (args: string) =>
  /\bscreen fleet\b/.test(args) && /--snapshots\b/.test(args);

function cost(
  page: PageName,
  pass: "cold" | "warm",
  ms: number,
  problems: string[],
): PageCost {
  const fc = log.filter(
    (c) => /fleetctl|cli\.ts/.test(c.args) || c.args.startsWith("bun "),
  );
  const slow = [...log].sort((a, b) => b.ms - a.ms)[0];
  return {
    page,
    pass,
    ms,
    calls: fc.length,
    remoteCalls: fc.filter((c) => c.remote).length,
    snapshotCalls: log.filter((c) => isSnapshotRead(c.args)).length,
    callMs: log.reduce((s, c) => s + c.ms, 0),
    bytes: log.reduce((s, c) => s + c.bytes, 0),
    slowest: slow ? `${slow.args} (${slow.ms} ms, ${slow.bytes} B)` : "",
    problems,
  };
}

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
type Mod = any;
async function draw(
  page: PageName,
  cold: boolean,
): Promise<{ ms: number; problems: string[] }> {
  if (cold) {
    const { m } = await loadFleetView({ modDir, exec, keepReads: false });
    m.lib.resetStore?.();
    m.lib.resetReads?.();
    log = [];
  }
  // The programs run to open the connection (the password and the plan home) are not the page's: the log starts here.
  const r = await renderPages({
    modDir,
    pages: [page],
    choices: [choice],
    exec,
    keepReads: false,
    ...(liveOpts ? { liveDraw: liveOpts, liveSocket: bunSocket } : {}),
  });
  if (r.liveDraw)
    liveInfo.push({
      phase: r.liveDraw.phase,
      keys: r.liveDraw.keys,
      connectMs: r.liveDraw.connectMs,
    });
  const rec = r.pages[0];
  return { ms: rec?.ms ?? 0, problems: rec?.problems ?? [] };
}

async function fanOut(): Promise<
  {
    ms: number;
    bytes: number;
    fleets: number;
    spacedocks: number;
    snapshots: boolean;
  }[]
> {
  const out = [];
  for (const snapshots of [false, true]) {
    const t0 = performance.now();
    const r = await runProgram(
      "fleetctl",
      ["screen", "fleet", "--json", ...(snapshots ? ["--snapshots"] : [])],
      { timeout: 300000 },
    );
    const ms = Math.round(performance.now() - t0);
    let fleets = 0;
    let spacedocks = 0;
    try {
      const j = JSON.parse(r.stdout);
      fleets = (j.groups ?? []).length;
      spacedocks = (j.groups ?? []).reduce(
        (s: number, g: Mod) => s + (g.spacedocks ?? []).length,
        0,
      );
    } catch {}
    out.push({ ms, bytes: r.stdout.length, fleets, spacedocks, snapshots });
  }
  return out;
}

async function ledgers(): Promise<
  { spacedock: string; ledgerBytes: number; planBytes: number }[]
> {
  const r = await runProgram("fleetctl", ["spacedock", "ls", "--json"], {
    timeout: 60000,
  });
  let list: { name: string; path: string }[] = [];
  try {
    list = JSON.parse(r.stdout);
  } catch {}
  const size = (p: string) => (existsSync(p) ? statSync(p).size : 0);
  const planBytes = (dir: string) =>
    size(join(dir, ".fleet", "ledger", "plan.json"));
  return list
    .map((s) => ({
      spacedock: s.name,
      ledgerBytes: size(join(s.path, ".fleet", "ledger", "events.jsonl")),
      planBytes: planBytes(s.path),
    }))
    .sort((a, b) => b.ledgerBytes - a.ledgerBytes);
}

const results: PageCost[] = [];
for (const page of pages) {
  for (const pass of ["cold", "warm"] as const) {
    log = [];
    const d = await draw(page, pass === "cold");
    const c = cost(page, pass, d.ms, d.problems);
    // With --live the store is up: a snapshot read started by a page is a failure, not a number.
    if (live && c.snapshotCalls > 0)
      c.problems.push(
        `${c.snapshotCalls} \`screen fleet --snapshots\` started while the live store is up`,
      );
    results.push(c);
    // --calls: every program the pass started, on stderr (what a page still asks other machines for).
    if (argv.includes("--calls"))
      for (const c of log)
        console.error(
          `${page} ${pass}: ${c.remote ? "REMOTE " : ""}${c.args} (${c.ms} ms)`,
        );
  }
}
// With --live the fan-out is not what the pages read, so it is not run again: today's numbers stay in the "before" run.
const fan = live ? [] : await fanOut();
const led = await ledgers();
const report = {
  machine: (await runProgram("hostname", [])).stdout.trim(),
  platform: process.platform,
  at: new Date().toISOString(),
  choice,
  mode: live ? "live" : "today",
  ...(live ? { connections: liveInfo } : {}),
  pages: results,
  screenFleet: fan,
  ledgers: led,
};
if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(
    `${report.machine} (${report.platform}) ${report.at}, fleet choice ${choice}, drawn from ${live ? "the live connection" : "today's reads"}`,
  );
  for (const c of liveInfo)
    console.log(
      `live connection: ${c.phase}, ${c.keys} values held, ready in ${c.connectMs} ms (open before the click)`,
    );
  console.log(
    "page           pass   draw ms  fleetctl  --fleet  call ms  bytes      slowest",
  );
  console.log(
    `--snapshots reads started: ${results.reduce((s, p) => s + p.snapshotCalls, 0)} (0 while the live store is up)`,
  );
  for (const p of results)
    console.log(
      `${p.page.padEnd(14)} ${p.pass.padEnd(6)} ${String(p.ms).padStart(7)}  ${String(p.calls).padStart(8)}  ${String(p.remoteCalls).padStart(7)}  ${String(p.callMs).padStart(7)}  ${String(p.bytes).padStart(9)}  ${p.slowest}${p.problems.length ? `  PROBLEM: ${p.problems[0]}` : ""}`,
    );
  for (const f of fan)
    console.log(
      `screen fleet${f.snapshots ? " --snapshots" : ""}: ${f.ms} ms, ${f.bytes} B, ${f.fleets} fleets, ${f.spacedocks} spacedocks`,
    );
  for (const l of led)
    console.log(
      `ledger ${l.spacedock}: ${l.ledgerBytes} B (plan ${l.planBytes} B)`,
    );
}
