// Task P30.SS2.SH2.T9: dev/p30-heap-holders.ts with a real store's values. One hidden Herdr window (dev/proof-window.ts) over a
// made-up fleet of the owner's size (dev/made-up-fleet.ts: about 2,900 plan items, 27 projects, 10 machines), its live store
// in this program's memory (test/fake-live-store.ts), and a fleet home, a herdr-core and a window home that are throwaway
// folders. With --snap the values come from a file dev/real-snap.ts made, never from the real store itself. Such a file, and the
// frames of --shots, are private: keep both out of the repo.
//
//   bun dev/real.ts <out folder> [--trials idle,work,plan,...] [--seconds 60] [--rounds 2] [--tasks 900] [--far 32]
//       [--every 4000] [--text <n>] [--records] [--remote] [--count] [--ledger-mib <n>] [--mod <another copy's mods/fleet-view>]
// --snap <file>  the store holds that snapshot; --slug <machine:project>  the project opened; --without <buckets>  left out
// --settle <s>   how long the first page stands before the trials
// --sweep        the window's copy forces the engine's own clean-up every 15 s and shows no notices, so "least" is what is held;
//                each clean-up is one file in <out>/sweeps
// --shots        a frame and the count of live values after each trial: compare two runs only where both say the same count
// --records  the 26 other projects get agents, reports, talk and tokens too, not only their plans
//
// Each trial stands the window on one page for --seconds, with or without work going on (a Task of the local plan changes
// state, its plan file is written again and the store gets the change and a log line, every --every ms), and reads the heap
// all the while (dev/script-heap.ts): the least it held (what is live after the collector) and the most (the peak), apart.
// A window nobody sees draws only when asked, so a frame is asked for every second, as an open window draws.
// The trials run --rounds times in the same order: a cause counts only when the memory comes with it and not without it.
// Results go to <out>/heap.txt as they come.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { planChanges, recordChanges } from "../src/livestore-keys.ts";
import { desiredState } from "../src/livestore-rebuild.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
import { macHeapOnce, openMacHeap } from "./mac-heap.ts";
import {
  madeUpPlan,
  madeUpRecords,
  writeMadeUpProject,
} from "./made-up-fleet.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { type HeapReader, mib, openHeap } from "./script-heap.ts";

const flag = (n: string): string | undefined => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
if (process.argv[2] === undefined || process.argv[2].startsWith("--"))
  throw new Error("give an out folder");
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const root = resolve(import.meta.dir, "..");
const SECONDS = Number(flag("seconds") ?? 60);
const ROUNDS = Number(flag("rounds") ?? 2);
const EVERY = Number(flag("every") ?? 4000);
const FAR = Number(flag("far") ?? 32);
const RECORDS = process.argv.includes("--records");
const HERE = "pc64";
const AWAY = Array.from({ length: 9 }, (_, i) => `away${i + 1}`);
/** The project open in the window: the big plan's (see BIG below). */
const SLUG = process.argv.includes("--remote")
  ? `${AWAY[0]}:Bridge`
  : (flag("slug") ?? "local:Cove");
const DOCK = "Cove";
const app = findHerdrApp({ includeDefault: true }) as string;
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
}) as string;
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const said: string[] = [];
const note = (s: string) => {
  said.push(s);
  console.log(s);
  writeFileSync(join(out, "heap.txt"), `${said.join("\n")}\n`);
};

// What a trial does: the page it stands on, and whether work goes on.
const PAGES: Record<string, string> = {
  dashboard: "go:dashboard",
  plan: `go:project:${SLUG}@plan`,
  epics: `go:project:${SLUG}@epics`,
  tasks: `go:project:${SLUG}@tasks`,
  overview: `go:project:${SLUG}@overview`,
  agents: `go:project:${SLUG}@agents`,
  artifacts: "go:artifacts",
  map: "go:map",
  decisions: "go:decisions",
  projects: "projects-page",
  "tasks-page": "tasks-page",
  machines: "go:machines",
  spend: "go:spend",
  breakdown: "go:artifacts@tree",
  bottom: "page:bottom", // the page as it stands, scrolled to its end
  terminal: "toggle-terminals", // from a page to the terminals, and back
};
const TRIALS = (
  flag("trials") ??
  "idle,work,plan,plan-work,artifacts-work,map-work,tasks-page-work"
).split(",");
// A name ending in -dark asks for no frames: the window then draws only when it wants to by itself. One ending in -still
// stops the machines' heartbeat too (every 3 s otherwise), so the store has no change at all.
// "<trial>:<seconds>" stands that trial so long instead of --seconds.
const trialOf = (full: string) => {
  const name = full.replace(/:\d+$/, "");
  const still = name.endsWith("-still");
  const t0 = name.replace(/-still$/, "");
  const dark = t0.endsWith("-dark");
  const t = t0.replace(/-dark$/, "");
  const work = t === "work" || t.endsWith("-work");
  const page =
    t === "idle" || t === "work" ? "dashboard" : t.replace(/-work$/, "");
  if (!PAGES[page]) throw new Error(`no such page: ${page}`);
  return { page, work, dark, still };
};
let still = false;
for (const t of TRIALS) trialOf(t);

const tree = mkdtempSync(join(tmpdir(), "t8h-"));
const home = join(tree, "home");
const repo = join(tree, DOCK);
const appHome = join(tree, "herdr");
mkdirSync(join(home, "live-store"), { recursive: true });
mkdirSync(repo);
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;

// The big plan, where work goes on: this machine's project, or with --remote one on another machine (the owner's Mac copy
// of FleetCommand), open in the window, while this machine's project is a small one.
const REMOTE = process.argv.includes("--remote");
const BIG = REMOTE
  ? { machine: AWAY[0] as string, spacedock: "Bridge" }
  : { machine: HERE, spacedock: DOCK };
// --plan <file>: the big plan's items are those of that plan file (a real one is private: keep it out of the repo).
const PLAN_FILE = flag("plan");
const plan = madeUpPlan(BIG.spacedock, Number(flag("tasks") ?? 900));
if (PLAN_FILE)
  plan.items = JSON.parse(readFileSync(PLAN_FILE, "utf8")).items as never;
// --text <characters>: the details of each Task of the big plan are that long (1700 with --tasks 1900 is the owner's plan:
// about 3,000 values and 3.3 MB of long texts).
const TEXT = Number(flag("text") ?? 0);
if (TEXT)
  for (const x of plan.items)
    if (x.level === "task") {
      const s = `${x.detail} `;
      x.detail = s.repeat(Math.ceil(TEXT / s.length)).slice(0, TEXT);
    }
// --waiting <n>: so many Tasks of the big plan are authorized and not started, as six of the owner's were on 30 Dec 2026:
// while one is, the page looks at the plan again every 10 s (task P31.SS1.SH1.T37).
const WAITING = Number(flag("waiting") ?? 0);
if (WAITING) {
  const tasks = plan.items.filter((x) => x.level === "task");
  for (const x of tasks.slice(-WAITING)) {
    x.status = "todo";
    delete x.started;
    x.authorized = { at: new Date().toISOString(), waits: [], since: null };
  }
}
const localPlan = REMOTE ? madeUpPlan(DOCK, FAR) : plan;
const vals = new Map<string, unknown>();
const store = new FakeStore();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (req, srv) =>
    srv.upgrade(req, { data: { s: store.connect() } })
      ? undefined
      : new Response("a store for a proof", { status: 400 }),
  websocket: {
    idleTimeout: 0,
    open(ws) {
      void (async () => {
        let ready: Uint8Array[] = [];
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          ready.push(b);
          if (ready.length > 1) continue;
          setImmediate(() => {
            ws.send(Buffer.concat(ready));
            ready = [];
          });
        }
      })();
    },
    message: (ws, m) =>
      void ws.data.s.write(
        typeof m === "string" ? m : new TextDecoder().decode(m),
      ),
    close: (ws) => ws.data.s.close(),
  },
});
const put = (id: string, v: unknown) => {
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
const beat = () => {
  for (const m of [HERE, ...AWAY])
    put(`fleet/${m}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "x",
      watcher: { lastPassAt: new Date().toISOString() },
    });
};
let items = localPlan.items.length;
function fill(): void {
  const { values, log } = desiredState(HERE, [{ name: DOCK, path: repo }]);
  for (let i = 1; i <= (SNAP ? 0 : 26); i++) {
    const big = REMOTE && i === 26;
    const name = big ? BIG.spacedock : `Far${i}`;
    const m = big ? BIG.machine : (AWAY[i % AWAY.length] as string);
    const p = big ? plan : madeUpPlan(name, FAR);
    items += p.items.length;
    values.set(`spacedocks/${m}.${name}.listing`, {
      name,
      path: `/far/away/${name}`,
    });
    const w = { machine: m, spacedock: name };
    for (const c of planChanges(w, null, p))
      if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
    // Their agents, reports, talk and tokens as well, as the owner's other projects have.
    if (RECORDS || big) {
      const cur = (b: string, k: string) => values.get(`${b}/${k}`);
      for (const r of madeUpRecords(p))
        for (const c of recordChanges(w, r as never, cur as never))
          if (c.op === "append") log.set(`log.${c.key}`, c.value);
          else if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
    }
  }
  if (SNAP) loadSnap(values, log);
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    const s = store.stream(id.slice(0, cut));
    s.msgs.push({
      seq: ++s.last,
      subject: `$KV.${id.slice(0, cut)}.${id.slice(cut + 1)}`,
      data: JSON.stringify(v),
      del: false,
    });
  }
  for (const [key, v] of log) store.log(key.replace(/^log\./, ""), v);
  for (const [id, v] of values) vals.set(id, v);
  beat();
  note(
    `the store holds ${values.size} values (${mib([...values.values()].reduce((n: number, v) => n + JSON.stringify(v).length, 0))} as text) and ${log.size} log lines; ${items} plan items in 27 projects on ${AWAY.length + 1} machines`,
  );
}

// Work going on in the big plan, as agents and the owner make it: a Task changes state (its plan file is written again
// when it is this machine's), and in turn an agent is sent out on it, reports, or the owner says a line in the chat; the
// store gets every key and log line that makes (src/livestore-keys.ts recordChanges).
const SNAP = flag("snap");
const WITHOUT = (flag("without") ?? "").split(",").filter(Boolean);
function loadSnap(
  values: Map<string, unknown>,
  log: Map<string, unknown>,
): void {
  for (const l of readFileSync(SNAP as string, "utf8").split("\n")) {
    const cut = l.indexOf("\t");
    if (cut < 0) continue;
    const [b, k] = JSON.parse(l.slice(0, cut)) as [string, string];
    if (WITHOUT.includes(b)) continue;
    if (b === "log") log.set(`log.${k}`, JSON.parse(l.slice(cut + 1)));
    else values.set(`${b}/${k}`, JSON.parse(l.slice(cut + 1)));
  }
}
let worked = 0;
function work(): void {
  const tasks = plan.items.filter((x) => x.level === "task");
  const before = structuredClone(plan);
  const t = tasks[(worked * 37) % tasks.length] as Record<string, unknown>;
  const id = String(t.id);
  t.status = t.status === "doing" ? "review" : "doing";
  t.updated = new Date().toISOString();
  if (!REMOTE) writeMadeUpPlanOnly();
  for (const c of planChanges(BIG, before, plan))
    if (c.op === "put") {
      store.put(c.bucket, c.key, c.value);
      vals.set(`${c.bucket}/${c.key}`, c.value);
    }
  const name = `cmd-${id}`;
  const ts = new Date().toISOString();
  const said = "the window reads each page from its copy and says when";
  const r = [
    {
      kind: "ship.dispatch",
      data: {
        task: id,
        ship: String(t.parent),
        spacedock: BIG.spacedock,
        class: "claude-code",
        kind: "commander",
        terminal: `t8-${worked}`,
        name,
        branch: `fleet/cmd/${id}`,
        space: BIG.spacedock,
        tab: id,
      },
    },
    {
      kind: "ship.report",
      actor: name,
      data: { state: "working", line: `${said} ${worked}` },
    },
    {
      kind: "message.say",
      actor: "admiral",
      data: { from: "admiral", to: "first-mate", text: `${said} ${worked}` },
    },
  ][worked % 3] as Record<string, unknown>;
  const cur = (b: string, k: string) => vals.get(`${b}/${k}`);
  for (const c of recordChanges(
    BIG,
    { v: 1, id: `t8-${worked}`, ts, ...r } as never,
    cur as never,
  ))
    if (c.op === "append") store.log(c.key, c.value);
    else if (c.op === "put") {
      store.put(c.bucket, c.key, c.value);
      vals.set(`${c.bucket}/${c.key}`, c.value);
    }
  worked++;
}
// --ledger-mib <n>: this machine's ledger is made that large with older chat lines, as the owner's PC ledger of 2.9 MB is.
// Over 1 MiB the window's own file read refuses it, and the window asks fleetctl for its records instead (lib.js loadEvents).
const LEDGER_MIB = Number(flag("ledger-mib") ?? 0);
function growLedger(n: number): void {
  const file = join(repo, ".fleet", "ledger", "events.jsonl");
  const lines: string[] = [readFileSync(file, "utf8").trimEnd()];
  let size = lines[0]?.length ?? 0;
  const from = Date.now() - 20 * 86_400_000;
  for (let i = 0; size < n * 1024 * 1024; i++) {
    const at = new Date(from + i * 60_000).toISOString();
    const line = JSON.stringify({
      v: 1,
      id: `00000000-0000-4000-9000-${i.toString(16).padStart(12, "0")}`,
      ts: at,
      kind: "message.say",
      actor: i % 2 ? "first-mate" : "admiral",
      data: {
        from: i % 2 ? "first-mate" : "admiral",
        to: i % 2 ? "admiral" : "first-mate",
        text: `${"the window reads each page from its copy and says when that was ".repeat(4)}${i}`,
      },
    });
    lines.push(line);
    size += line.length + 1;
  }
  // Oldest first, as a ledger is.
  const all = lines.flatMap((l) => l.split("\n")).filter(Boolean);
  all.sort((a, b) =>
    String(JSON.parse(a).ts).localeCompare(String(JSON.parse(b).ts)),
  );
  writeFileSync(file, `${all.join("\n")}\n`);
  note(`this machine's ledger: ${mib(size)}, ${all.length} records`);
}
// --local-lines <ms>: every <ms> a line is written to this machine's ledger, a chat line and a report in turn, and its log
// line goes to the store, as a busy fleet writes a line every few seconds.
const LOCAL_LINES = Number(flag("local-lines") ?? 0);
let lined = 0;
function localLine(): void {
  const w = { machine: HERE, spacedock: DOCK };
  const chat = lined % 2 === 0;
  const rec = {
    v: 1,
    id: `00000000-0000-4000-a000-${(lined++).toString(16).padStart(12, "0")}`,
    ts: new Date().toISOString(),
    kind: chat ? "message.say" : "ship.report",
    actor: chat ? "first-mate" : "cmd-P1.SS1.SH1.T1",
    data: chat
      ? { from: "first-mate", to: "admiral", text: `a line ${lined}` }
      : { state: "working", line: `a report ${lined}` },
  };
  appendFileSync(
    join(repo, ".fleet", "ledger", "events.jsonl"),
    `${JSON.stringify(rec)}\n`,
  );
  const cur = (b: string, k: string) => vals.get(`${b}/${k}`);
  for (const c of recordChanges(w, rec as never, cur as never))
    if (c.op === "append") store.log(c.key, c.value);
}
function writeMadeUpPlanOnly(): void {
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    JSON.stringify(plan),
  );
}

// --count: the window's copy of lib.js (never this repo's) counts each call to the app's exec, hc and readTextFile, by
// program and first words, with the characters it gave back, and says the sums in shared "mp.t8Calls" every 5 s.
// herdr-app issue 1953: in 0.1.21 the output of exec() is never let go.
const COUNT = process.argv.includes("--count");
const T8_KEY = `const t8Key = (kind, a) => { let v = kind === "hc" && a[0]?.[0] === "exec" ? a[0].slice(a[0].indexOf("--") + 1) : kind === "hc" ? a[0] : [a[0], ...(a[1] ?? [])];
  return kind + " " + (v ?? []).slice(0, 4).map((x) => String(x).split(/[\\\\/]/).pop().slice(0, 30)).join(" "); };
const T8 = (globalThis.__t8 ??= { by: {}, at: 0 });
// Who asked: the functions below the call, with their files and lines.
const t8Who = () => " <- " + String(new Error().stack ?? "").split("\\n").slice(2, 7).map((l) => l.trim().replace(/^at /, "").split(/[\\\\/]/).pop()).join(" <- ");
function t8(kind, a, p, who = "") {
  return Promise.resolve(p).then((r) => {
    const n = typeof r === "string" ? r.length : (r?.stdout?.length ?? 0) + (r?.stderr?.length ?? 0);
    const e = (T8.by[t8Key(kind, a) + who] ??= { calls: 0, chars: 0 });
    e.calls++; e.chars += n;
    if (Date.now() - T8.at > 5000) { T8.at = Date.now(); try { setShared("mp.t8Calls", T8.by); } catch {} }
    return r;
  });
}
`;
function countCalls(file: string): void {
  let js = readFileSync(file, "utf8");
  for (const [a, b] of [
    [
      "export function exec(...a) { return held(() => execNow(...a)); }",
      `${T8_KEY}export function exec(...a) { return held(() => t8("exec", a, execNow(...a))); }`,
    ],
    [
      "export function readTextFile(...a) { return held(() => readTextNow(...a)); }",
      'export function readTextFile(...a) { const who = /events[.]jsonl$/.test(String(a[0])) ? t8Who() : ""; return held(() => t8("read", a, readTextNow(...a), who)); }',
    ],
    [
      "function hc(...a) { return held(() => hcNow(...a)); }",
      'function hc(...a) { return held(() => t8("hc", a, hcNow(...a))); }',
    ],
  ] as [string, string][]) {
    if (js.split(a).length !== 2) throw new Error(`lib.js has not one: ${a}`);
    js = js.replace(a, () => b);
  }
  writeFileSync(file, js);
}
// --no-events-exec: the window's copy asks fleetctl for this machine's ledger records once, and then keeps what it read
// (lib.js loadEvents), for the trial without that call.
const NO_EVENTS_EXEC = process.argv.includes("--no-events-exec");
function noEventsExec(file: string): void {
  const a =
    "    if (whole !== null) return kept(mapLedgerEvents(jsonl(whole)));\n";
  const js = readFileSync(file, "utf8");
  if (js.split(a).length !== 2) throw new Error(`lib.js has not one: ${a}`);
  writeFileSync(
    file,
    js.replace(
      a,
      () => `${a}    if (LAST_EVENTS.has(slug)) return failed();\n`,
    ),
  );
}
type Calls = Record<string, { calls: number; chars: number }>;
const callsNow = (): Calls => {
  try {
    return (
      JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
        "mp.t8Calls"
      ] ?? {}
    );
  } catch {
    return {};
  }
};
let callsBefore: Calls = {};
/** What the calls gave back since the last time this was asked, the biggest first. */
function sayCalls(seconds: number): void {
  const now = callsNow();
  const rows = Object.entries(now)
    .map(([k, v]) => ({
      k,
      calls: v.calls - (callsBefore[k]?.calls ?? 0),
      chars: v.chars - (callsBefore[k]?.chars ?? 0),
    }))
    .filter((r) => r.calls > 0)
    .sort((a, b) => b.chars - a.chars);
  callsBefore = now;
  const all = rows.reduce((n, r) => n + r.chars, 0);
  note(
    `   calls gave back ${mib(all)} in ${seconds} s (${mib((all * 60) / seconds)} a minute):`,
  );
  for (const r of rows.slice(0, 8))
    note(
      `     ${mib(r.chars).padStart(10)} ${String(r.calls).padStart(5)} calls  ${r.k}`,
    );
}

// --sweep: the engine has no gc(); it collects once the heap grew by half. So rings of small objects are made, 12 ms at a time,
// until one made first is gone.
function forceSweeps(mod: string): void {
  const dir = join(out, "sweeps").replaceAll("\\", "/");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(mod, "sweep.js"),
    `import { writeTextFile } from "./lib.js";
let n = 0;
export function startSweeps(cx) {
  const first = () => { const o = {}; o.o = o; return new WeakRef(o); };
  const round = (cx) => {
    const canary = first(), from = Date.now();
    let made = 0;
    const step = (cx) => {
      for (const to = Date.now() + 12; Date.now() < to; ) for (let i = 0; i < 200; i++) { const a = {}; a.a = a; made++; }
      const gone = canary.deref() === undefined;
      if (!gone && made < 1500000) { cx.timer.after(4, step); return; }
      writeTextFile(${JSON.stringify(dir)} + "/" + String(++n).padStart(3, "0") + ".txt", (gone ? "collected" : "NOT collected") + " after " + made + " rings, " + (Date.now() - from) + " ms").catch(() => {});
      cx.timer.after(7000, round);
    };
    step(cx);
  };
  cx.timer.after(7000, round);
}
`,
  );
  for (const [f, a, b] of [
    ["views.js", "startNotifier(cx);", "startNotifier(cx); startSweeps(cx);"],
    ["notifier.js", "  notify({", "  if (false) notify({"],
  ] as [string, string, string][]) {
    const js = readFileSync(join(mod, f), "utf8");
    if (js.split(a).length !== 2) throw new Error(`${f} has not one: ${a}`);
    const head =
      f === "views.js" ? 'import { startSweeps } from "./sweep.js";\n' : "";
    writeFileSync(join(mod, f), head + js.replace(a, () => b));
  }
}

let core: ReturnType<typeof startCore> | undefined;
let beating: ReturnType<typeof setInterval> | undefined;
let lining: ReturnType<typeof setInterval> | undefined;
let win: ProofWindow | undefined;
let heap: HeapReader | undefined;
let failed = 0;
const wenv = () => ({ ...env, HERDR_APP_HOME: appHome });
const run = (a: string[]) =>
  Bun.spawn([app, ...a], {
    env: wenv() as Record<string, string>,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    timeout: 30_000,
  }).exited;
async function stop() {
  clearInterval(beating);
  clearInterval(lining);
  heap?.close();
  try {
    win?.close();
  } catch {}
  await sleep(500);
  core?.stop();
  void server.stop(true);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));
const alive = () => {
  try {
    process.kill(win?.pid as number, 0);
    return true;
  } catch {
    return false;
  }
};

// --shots: after each trial, what the window holds and shows then: its live values, and a frame of the page in the out folder.
const SHOTS = process.argv.includes("--shots");
let shots = 0;
function sayPage(name: string): void {
  const file = `${String(++shots).padStart(2, "0")}-${name}.png`;
  try {
    cpSync(join(appHome, "f.png"), join(out, file));
    const live = JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
      "mp.live"
    ];
    note(
      `   ${live?.phase}, ${live?.keys} values${live?.error ? ` (${live.error})` : ""}; ${file}`,
    );
  } catch (e) {
    note(`   no frame: ${String((e as Error).message)}`);
  }
}

/** What the window's start and its store link said, newest last (lib.js "mp.copyTrace"). */
function sayTrace(): void {
  try {
    const all = JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
    for (const l of all["mp.copyTrace"] ?? []) note(`   trace ${l}`);
    note(`   ${JSON.stringify(all["mp.live"])}`);
  } catch {}
}

// --full <n>: a visit of the plan page counts from when the window holds that many live values.
const FULL = Number(flag("full") ?? 0);
// A reader that holds the window still can itself stall a plan's read (task P31.SS1.SH1.T37). --heap-every <ms>: so long
// between two looks (on a Mac 3000 if not given). --heap-off: no look while a trial stands, one after it.
const HEAP_EVERY = Number(flag("heap-every") ?? 0);
const HEAP_OFF = process.argv.includes("--heap-off");
// --blocks: after each trial off the plan page, macOS's own list of the window's memory blocks by size, in <out>/blocks-NN.txt.
const BLOCKS = process.argv.includes("--blocks");
let blocks = 0;
let graphs = 0;
async function sayBlocks(name: string): Promise<void> {
  const p = Bun.spawn(["heap", "-s", String(win?.pid)], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const [text, err] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  writeFileSync(
    join(out, `blocks-${String(++blocks).padStart(2, "0")}-${name}.txt`),
    text || err,
  );
}

/** How many live values the window says it holds. */
function valuesHeld(): number {
  try {
    const all = JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
    return all["mp.live"]?.keys ?? 0;
  } catch {
    return 0;
  }
}

/** Stands on `page` for `seconds`, working or not; the heap's least and most and where it ended. */
async function trial(name: string, seconds: number) {
  const { page, work: busy, dark, still: quiet } = trialOf(name);
  still = quiet;
  await run(["do", `fleet-view.${PAGES[page]}`]);
  let until = Date.now() + seconds * 1000;
  let least = Number.POSITIVE_INFINITY;
  let most = 0;
  let last = Number.NaN;
  let nextWork = Date.now();
  let nextFrame = Date.now();
  let nextHeap = 0;
  // The plan page's seconds count from when its plan is in: until then they measure a window without it.
  const asked = Date.now();
  let coming = page === "plan";
  while (Date.now() < until && alive()) {
    if (coming) {
      const want = FULL || plan.items.length;
      coming = valuesHeld() < want && Date.now() - asked < 90_000;
      if (
        coming &&
        Date.now() - asked > 14_000 &&
        process.argv.includes("--nostall")
      )
        throw new Error("STALLED");
      if (!coming) note(`   the plan came in ${Date.now() - asked} ms`);
      until = Date.now() + seconds * 1000;
    }
    if (busy && Date.now() >= nextWork) {
      work();
      nextWork += EVERY;
    }
    if (!dark && Date.now() >= nextFrame) {
      void run(["shot", join(appHome, "f.png")]);
      nextFrame += platform === "darwin" ? 3000 : 1000;
    }
    if (!HEAP_OFF) {
      heap ??=
        platform === "darwin"
          ? openMacHeap(win?.pid as number, HEAP_EVERY || undefined)
          : openHeap(win?.pid as number);
      if (Date.now() >= nextHeap) {
        last = heap?.bytes() ?? Number.NaN;
        nextHeap = Date.now() + (platform === "darwin" ? 0 : HEAP_EVERY);
      }
      if (!Number.isNaN(last)) {
        if (last < least) least = last;
        if (last > most) most = last;
      }
    }
    await sleep(20);
  }
  // --heap-off: one look, after the trial; nothing read the window's memory while it stood.
  if (HEAP_OFF && alive()) {
    if (platform === "darwin")
      last = (await macHeapOnce(win?.pid as number)).bytes;
    else {
      const h = openHeap(win?.pid as number);
      last = h.bytes();
      h.close();
    }
    if (!Number.isNaN(last)) least = most = last;
  }
  const told = Number.isFinite(least);
  note(
    `${name.padEnd(18)} least ${told ? mib(least) : "unknown"}, most ${told ? mib(most) : "unknown"}, at the end ${Number.isNaN(last) ? `unknown (${heap?.why()})` : mib(last)}${alive() ? "" : "; THE WINDOW ENDED"}`,
  );
  if (platform === "win32") {
    // The whole window: its private bytes and working set, as Windows counts them (task P31.SS1.SH1.T37).
    const r = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `$p = Get-Process -Id ${win?.pid}; "$($p.PrivateMemorySize64) $($p.WorkingSet64)"`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const [priv, ws] = String(r.stdout).trim().split(" ").map(Number);
    note(
      `   whole window: private ${mib(priv ?? Number.NaN)}, working set ${mib(ws ?? Number.NaN)}`,
    );
  }
  if (SHOTS) sayPage(name);
  if (BLOCKS && page !== "plan") await sayBlocks(name);
  if (process.argv.includes("--graph") && page !== "plan") {
    const g = join(out, `g${++graphs}.memgraph`);
    await Bun.spawn(["leaks", `--outputGraph=${g}`, String(win?.pid)], {
      stdout: "ignore",
      stderr: "ignore",
    }).exited;
    note(`   graph ${g}`);
  }
  if (COUNT) sayCalls(seconds);
  if (!alive()) throw new Error(`the window ended in ${name}`);
}

try {
  writeJoin(home, {
    machine: HERE,
    hub: AWAY[0] as string,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  spawnSync("git", ["init", "-q"], { cwd: repo, windowsHide: true });
  spawnSync(
    "git",
    "-c user.name=proof -c user.email=proof@example.invalid commit -q --allow-empty -m init".split(
      " ",
    ),
    { cwd: repo, windowsHide: true },
  );
  const made = spawnSync(
    process.execPath,
    [join(root, "src", "cli.ts"), "commission", "."],
    { cwd: repo, encoding: "utf8", env, windowsHide: true },
  );
  if (made.status !== 0)
    throw new Error(`commission: ${made.stdout}${made.stderr}`);
  writeMadeUpProject(repo, localPlan);
  if (LEDGER_MIB) growLedger(LEDGER_MIB);
  core = startCore(hc, home);
  env = { ...env, ...core.env, HERDR_APP_PATH: app, FLEET_HOME: home };
  fill();
  beating = setInterval(() => still || beat(), 3000);
  if (LOCAL_LINES)
    lining = setInterval(() => still || localLine(), LOCAL_LINES);
  const words: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => words.push(l),
    err: (l) => words.push(l),
    herdrHome: appHome,
    env: wenv(),
    srcDir: join(root, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${words.join("\n")}`);
  const mod = join(appHome, "mods", "fleet-view");
  const other = flag("mod");
  if (other) cpSync(resolve(other), mod, { recursive: true, force: true });
  if (COUNT) countCalls(join(mod, "lib.js"));
  if (NO_EVENTS_EXEC) noEventsExec(join(mod, "lib.js"));
  if (process.argv.includes("--sweep")) forceSweeps(mod);
  // --expand: every level of a breakdown stands open, as after "Expand all".
  if (process.argv.includes("--expand")) {
    const f = join(mod, "artifacts.js");
    let js = readFileSync(f, "utf8");
    // Before task P31.SS1.SH1.T37 the epics began open and the page held every row; since, a level's rows are read when it
    // is opened, so the window's copy also asks for them all.
    const swaps: [string, string][] = js.includes("edit.closed ? () => false")
      ? [
          ["edit.closed ? () => false", "edit.closed ? () => true"],
          ['all: A.tab === "map", pick }', "all: true, pick }"],
        ]
      : [['open[x.id] ?? (x.level === "epic")', "open[x.id] ?? true"]];
    for (const [a, b] of swaps) {
      if (js.split(a).length !== 2)
        throw new Error(`artifacts.js has not one: ${a}`);
      js = js.replace(a, () => b);
    }
    writeFileSync(f, js);
  }
  // --all-rows: every row is drawn, as after each "N more rows" was pressed.
  if (process.argv.includes("--all-rows")) {
    const f = join(mod, "artifacts.js");
    const a = "A.most?.[ns] ?? ROWS";
    const js = readFileSync(f, "utf8");
    if (js.split(a).length !== 2)
      throw new Error(`artifacts.js has not one: ${a}`);
    writeFileSync(
      f,
      js.replace(a, () => "A.most?.[ns] ?? 100000"),
    );
  }
  const standIn = join(tree, "fleetctl.ts");
  writeFileSync(
    standIn,
    `import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
if (a.includes("secret") && a.includes("get")) console.log("made-up");
else process.exit(spawnSync(process.execPath, [${JSON.stringify(join(root, "src", "cli.ts"))}, ...a], { stdio: "inherit", windowsHide: true }).status ?? 1);
`,
  );
  writeFileSync(
    join(mod, "fleetctl.json"),
    JSON.stringify({ command: process.execPath, args: [standIn] }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": SLUG,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1300] }),
  );
  win = openProofWindow({
    app,
    env: wenv(),
    appHome,
    name: `fc-t8-heap-${process.pid}`,
  });
  for (let i = 0; (await run(["status"])) !== 0; i++) {
    if (i > 200) throw new Error("the window does not answer");
    await sleep(150);
  }
  note(
    `window ${win.pid}; trials of ${SECONDS} s, ${ROUNDS} rounds: ${TRIALS.join(", ")}`,
  );
  await trial("idle", Number(flag("settle") ?? 60)).catch((e) => {
    throw e;
  });
  // One terminal of its own, for the pages that are left for it.
  if (TRIALS.some((t) => trialOf(t).page === "terminal"))
    await run(["do", "terminal.open"]);
  note("(the first trial above is the opening)");
  for (let r = 1; r <= ROUNDS; r++) {
    note(`round ${r}`);
    for (const t of TRIALS)
      await trial(
        t.replace(/:\d+$/, ""),
        Number(/:(\d+)$/.exec(t)?.[1] ?? SECONDS),
      );
    if (SHOTS) sayTrace();
  }
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
}
process.exit(failed ? 1 : 0);
