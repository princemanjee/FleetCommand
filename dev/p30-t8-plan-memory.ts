// Task P30.SS2.SH2.T8, messages 37-49: the plan page's memory replayed, a copy of dev/p30-heap-holders.ts with these added.
// The owner's sizes (one machine's copy of FleetCommand's plan, 30 Dec): about 3,000 Tasks with 3.3 MB of long texts.
//
//   bun dev/p30-t8-plan-memory.ts <out> --trials work --seconds 5 --rounds 0 --settle 40 --ledger-mib 3 --local-lines 3000 \
//       --tasks 1795 --long 880 --census --seq full|art|plan|plan10
//
// --tasks 1795 --long 880  2,988 plan items, each Task 880 characters of text more (about 5 MB of tasks in the store; the
//            made-up records give 360 agents and 719 decisions, fewer than the owner's 677 and 1,007)
// --seq full    Dashboard 2 min, the plan page 3, an agent's terminal page 3, Artifacts on the big plan 3, Dashboard 2,
//               terminal page 2 (the owner's order of 02:06 and 02:25)
// --seq art     Dashboard 2, Artifacts on the big plan 3, Dashboard 2
// --seq plan    Dashboard 1, the plan page 3, terminal page 2, Dashboard 2
// --seq plan10  Dashboard 1, then 10 times the plan page (pictured 2 s and 10 s after it opens) and the Dashboard
// Each stay writes the heap's least, most and end, the window's live values (and by bucket), and a picture <n>-<step>.png.
// --census   the window's copy of lib.js counts what each globalThis.__* holder keeps, every 30 s, counts first (the JSON
//            measure of the big holders is too slow for one slice); dashboard.js's side reads are counted where it has them.
// --lines [--lines-after <round>] [--lines-wait <ms>]  chat lines in order, a change of project, the store away 40 s.
// Not committed to a task branch: a tool for the builders of P30.SS2.SH2.T9 and their proofs.
//
// The heap tool it copies: what fills the window's script heap. One hidden Herdr window (dev/proof-window.ts) over a
// made-up fleet of the owner's size (dev/made-up-fleet.ts: about 2,900 plan items, 27 projects, 10 machines), its live store
// in this program's memory (test/fake-live-store.ts), and a fleet home, a herdr-core and a window home that are throwaway
// folders. Nothing of the owner's is read, sent to or shown.
//
//   bun dev/p30-t8-plan-memory.ts <out folder> [--trials idle,work,plan,...] [--seconds 60] [--rounds 2] [--tasks 900] [--far 32]
//       [--every 4000] [--records] [--remote] [--count] [--ledger-mib <n>] [--mod <another copy's mods/fleet-view>]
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
  : "local:Harbour";
const DOCK = "Harbour";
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
};
const TRIALS = (
  flag("trials") ??
  "idle,work,plan,plan-work,artifacts-work,map-work,tasks-page-work"
).split(",");
// A name ending in -dark asks for no frames: the window then draws only when it wants to by itself. One ending in -still
// stops the machines' heartbeat too (every 3 s otherwise), so the store has no change at all.
const trialOf = (name: string) => {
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
const plan = madeUpPlan(BIG.spacedock, Number(flag("tasks") ?? 900));
// Message 44 (throwaway): --long <n> gives each Task <n> more characters of text, as the owner's plan has (3.3 MB of long texts).
if (flag("long"))
  for (const i of plan.items as { level?: string; desc?: string; id: string }[])
    if (i.level === "task")
      i.desc =
        `${i.desc ?? ""} ${Array.from({ length: Math.ceil(Number(flag("long")) / 40) }, (_, k) => `${i.id} part ${k} of the longer text.`).join(" ")}`.slice(
          0,
          (i.desc?.length ?? 0) + Number(flag("long")),
        );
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
  for (let i = 1; i <= 26; i++) {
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
// Throwaway (message 37, not committed) --census: every 30 s the window's copy of lib.js counts what each globalThis.__*
// holder keeps (entries, items below them, characters as JSON) into the shared store; each trial's end writes it down.
const CENSUS = process.argv.includes("--census");
function census(file: string): void {
  const js = `${readFileSync(file, "utf8")}
const t8Items = (v) => v instanceof Map || v instanceof Set ? v.size : Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0;
// Light: a holder of many entries is measured by 40 of them, spread over it, and the rest reckoned alike (one slice only).
const t8Chars = (v) => { try { const all = v instanceof Map || v instanceof Set ? [...v] : Array.isArray(v) ? v : v && typeof v === "object" ? Object.entries(v) : [v]; const step = Math.max(1, Math.floor(all.length / 40)); let n = 0, seen = 0; for (let i = 0; i < all.length; i += step) { const s = JSON.stringify(all[i]); n += s ? s.length : 0; seen++; } return seen ? Math.round((n * all.length) / seen) : 0; } catch { return -1; } };
function t8Census() {
  try {
    const o = {};
    for (const k of Object.getOwnPropertyNames(globalThis)) {
      if (!k.startsWith("__") || k === "__t8") continue;
      const v = globalThis[k];
      if (!v || typeof v !== "object") continue;
      let below = 0;
      for (const x of v instanceof Map || v instanceof Set ? v.values() : Array.isArray(v) ? v : Object.values(v)) below += t8Items(x);
      o[k] = [t8Items(v), below, -2];
    }
    o["@at"] = [Date.now(), 0, 0];
    const g8 = globalThis.__t8sides;
    if (g8) o["@sides"] = [g8.given, g8.open.size, g8.started, g8.ended];
    try { o["@values"] = [LIVE.values.size(), 0, 0]; } catch {}
    try { for (const [b, m] of LIVE.values.buckets) o["@b:" + b] = [m.size, 0, -2]; } catch {}
    setShared("mp.t8Census", { ...o });
    // Then the characters, within 40 ms in all: what is not reached keeps -2.
    const t0 = Date.now();
    for (const k of Object.keys(o)) { if (Date.now() - t0 > 40) break; const v = k.startsWith("@b:") ? LIVE.values.buckets.get(k.slice(3)) : k.startsWith("@") ? null : globalThis[k]; if (v) o[k][2] = t8Chars(v); }
    setShared("mp.t8Census", o);
  } catch (e) { try { setShared("mp.t8Census", { "@error": [0, 0, String(e).length] }); } catch {} }
}
// No timer runs in the window's mods: the census rides on calls the window makes all the while, once in 30 s.
function t8Tick() {
  const g = (globalThis.__t8c ??= { at: Date.now() });
  if (Date.now() - g.at < 30000) return;
  g.at = Date.now();
  t8Census();
}
`;
  let out = js;
  for (const [a, b] of [
    [
      "export const liveValues = () => LIVE.values;",
      "export const liveValues = () => (t8Tick(), LIVE.values);",
    ],
    [
      "export const currentSlug = () => { const v",
      "export const currentSlug = () => { t8Tick(); const v",
    ],
  ] as [string, string][]) {
    if (out.split(a).length !== 2) throw new Error(`lib.js has not one: ${a}`);
    out = out.replace(a, () => b);
  }
  writeFileSync(file, out);
  // Message 40: the Dashboard's side reads (dashboard.js sideRead, sidesAgain): runs begun, ended, given up, and given up
  // but never ended. Where the code is not there (065e47f8), nothing is changed.
  const dash = join(file, "..", "dashboard.js");
  let d = readFileSync(dash, "utf8");
  const edits: [string, string][] = [
    [
      "const from = (s.from = Date.now()), mine = (SIDE_TURNS.get(name) ?? 0) + 1, newest = () => SIDE_TURNS.get(name) === mine;",
      "const from = (s.from = Date.now()), mine = (SIDE_TURNS.get(name) ?? 0) + 1, newest = () => SIDE_TURNS.get(name) === mine; const t8r = { ended: false }; s.t8r = t8r; G8().started++;",
    ],
    [
      "try { await s.work(cx, newest); } finally {",
      "try { await s.work(cx, newest); } finally { t8r.ended = true; G8().ended++; G8().open.delete(t8r);",
    ],
    [
      "    SIDE_GIVEN.set(name, given + 1);",
      "    SIDE_GIVEN.set(name, given + 1); G8().given++; if (s.t8r && !s.t8r.ended) G8().open.add(s.t8r);",
    ],
  ];
  if (edits.every(([a]) => d.split(a).length === 2)) {
    for (const [a, b] of edits) d = d.replace(a, () => b);
    d +=
      "\nfunction G8() { return (globalThis.__t8sides ??= { given: 0, started: 0, ended: 0, open: new Set() }); }\nG8();\n";
    writeFileSync(dash, d);
    note("side reads counted (dashboard.js has sidesAgain)");
  } else note("side reads not counted: dashboard.js has no sidesAgain");
}
let censusFirst: Record<string, number[]> | undefined;
function sayCensus(): void {
  let c: Record<string, number[]> = {};
  try {
    c =
      JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
        "mp.t8Census"
      ] ?? {};
  } catch {}
  const at = c["@at"]?.[0];
  if (!at) {
    note("   census: none yet");
    return;
  }
  censusFirst ??= c;
  const sd = c["@sides"];
  if (sd)
    note(
      `   side reads: given up ${sd[0]}, given up and never ended ${sd[1]}, begun ${sd[2]}, ended ${sd[3]}`,
    );
  const bk = Object.entries(c)
    .filter(([k]) => k.startsWith("@b:"))
    .map(
      ([k, v]) => `${k.slice(3)} ${v[0]}/${Math.round((v[2] ?? 0) / 1000)}k`,
    );
  if (bk.length)
    note(`   live values by bucket (count/chars): ${bk.join("; ")}`);
  const rows = Object.entries(c)
    .filter(([k]) => !k.startsWith("@"))
    .map(([k, [n = 0, below = 0, chars = 0]]) => ({
      k,
      n,
      below,
      chars,
      grew: chars - (censusFirst?.[k]?.[2] ?? 0),
    }))
    .sort((a, b) => b.chars - a.chars);
  note(
    `   census ${Math.round((Date.now() - at) / 1000)} s old, biggest (entries/below/chars, change since first):`,
  );
  note(
    `   ${rows
      .slice(0, 10)
      .map(
        (r) =>
          `${r.k} ${r.n}/${r.below}/${r.chars} (${r.grew >= 0 ? "+" : ""}${r.grew})`,
      )
      .join("; ")}`,
  );
  const grown = rows
    .filter((r) => r.grew > 0)
    .sort((a, b) => b.grew - a.grew)
    .slice(0, 6);
  note(
    `   grew most: ${grown.map((r) => `${r.k} +${r.grew} chars, ${r.n - (censusFirst?.[r.k]?.[0] ?? 0)} entries`).join("; ") || "none"}`,
  );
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

/** Stands on `page` for `seconds`, working or not; the heap's least and most and where it ended. */
async function trial(name: string, seconds: number) {
  const { page, work: busy, dark, still: quiet } = trialOf(name);
  still = quiet;
  await run(["do", `fleet-view.${PAGES[page]}`]);
  const until = Date.now() + seconds * 1000;
  let least = Number.POSITIVE_INFINITY;
  let most = 0;
  let last = Number.NaN;
  let nextWork = Date.now();
  let nextFrame = Date.now();
  while (Date.now() < until && alive()) {
    if (busy && Date.now() >= nextWork) {
      work();
      nextWork += EVERY;
    }
    if (!dark && Date.now() >= nextFrame) {
      void run(["shot", join(appHome, "f.png")]);
      nextFrame += 1000;
    }
    heap ??= openHeap(win?.pid as number);
    last = heap.bytes();
    if (!Number.isNaN(last)) {
      if (last < least) least = last;
      if (last > most) most = last;
    }
    await sleep(20);
  }
  const told = Number.isFinite(least);
  note(
    `${name.padEnd(18)} least ${told ? mib(least) : "unknown"}, most ${told ? mib(most) : "unknown"}, at the end ${Number.isNaN(last) ? `unknown (${heap?.why()})` : mib(last)}${alive() ? "" : "; THE WINDOW ENDED"}`,
  );
  if (COUNT) sayCalls(seconds);
  if (CENSUS) sayCensus();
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
  if (CENSUS) census(join(mod, "lib.js"));
  if (NO_EVENTS_EXEC) noEventsExec(join(mod, "lib.js"));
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
      "mp.fleet": "all",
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
  note("(the first trial above is the opening)");
  // Throwaway (message 36, not committed): lines written against lines shown, a change of project, the store away 40 s.
  const lines = async () => {
    const stand = async (ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end && alive()) {
        await run(["shot", join(appHome, "f.png")]);
        await sleep(1000);
      }
    };
    const pic = async (n: string) => {
      await run(["shot", join(out, `${n}.png`)]);
      note(`${n}: written up to line ${lined}`);
    };
    await run(["do", `fleet-view.go:project:${SLUG}@overview`]);
    await stand(Number(flag("lines-wait") ?? 60_000));
    await pic("lines-1-in-view");
    await run(["do", `fleet-view.go:project:${AWAY[0]}:Bridge@overview`]);
    await stand(20_000);
    await pic("lines-2-other-project");
    await run(["do", `fleet-view.go:project:${SLUG}@overview`]);
    await stand(8_000);
    await pic("lines-3-back");
    note(`store away at ${new Date().toTimeString().slice(0, 8)}`);
    store.stop();
    await stand(40_000);
    await pic("lines-4-store-away-40s");
    store.down = false;
    await stand(20_000);
    await pic("lines-5-store-back-20s");
    await stand(30_000);
    await pic("lines-6-store-back-50s");
  };
  // Message 42 (throwaway): Decisions with All fleets 5 min, then another page and back 10 times (one an agent's terminal
  // page); the heap's least and most and the live values at each stay.
  if (process.argv.includes("--decisions") || process.argv.includes("--seq")) {
    let shots = 0;
    const stay = async (label: string, cmd: string, ms: number) => {
      await run(["do", `fleet-view.${cmd}`]);
      const end = Date.now() + ms;
      let least = Number.POSITIVE_INFINITY;
      let most = 0;
      let last = Number.NaN;
      let nextFrame = Date.now();
      while (Date.now() < end && alive()) {
        if (Date.now() >= nextFrame) {
          void run(["shot", join(appHome, "f.png")]);
          nextFrame += 1000;
        }
        heap ??= openHeap(win?.pid as number);
        last = heap.bytes();
        if (!Number.isNaN(last)) {
          if (last < least) least = last;
          if (last > most) most = last;
        }
        await sleep(20);
      }
      let vals = "?";
      try {
        const c =
          JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
            "mp.t8Census"
          ] ?? {};
        vals = String(c["@values"]?.[0] ?? "?");
      } catch {}
      note(
        `${label.padEnd(22)} least ${Number.isFinite(least) ? mib(least) : "?"}, most ${mib(most)}, end ${Number.isNaN(last) ? "?" : mib(last)}; live values ${vals}`,
      );
      if (CENSUS) sayCensus();
      await run([
        "shot",
        join(
          out,
          `${String(++shots).padStart(2, "0")}-${label.replace(/[^a-z0-9]+/gi, "-")}.png`,
        ),
      ]);
      if (!alive()) throw new Error(`the window ended in ${label}`);
    };
    if (process.argv.includes("--seq")) {
      const P = `go:project:${SLUG}@plan`,
        TERM = `go-agent:${SLUG}|cmd-P1.SS1.SH1.T1`,
        ART = "plan-open:P20.SS1";
      const steps: [string, string, number][] =
        flag("seq") === "plan"
          ? [
              ["dashboard", "go:dashboard", 60_000],
              ["plan page", P, 180_000],
              ["terminal page", TERM, 120_000],
              ["dashboard again", "go:dashboard", 120_000],
            ]
          : flag("seq") === "art"
            ? [
                ["dashboard", "go:dashboard", 120_000],
                ["artifacts big plan", ART, 180_000],
                ["dashboard again", "go:dashboard", 120_000],
              ]
            : [
                ["dashboard", "go:dashboard", 120_000],
                ["plan page", P, 180_000],
                ["terminal page", TERM, 180_000],
                ["artifacts big plan", ART, 180_000],
                ["dashboard again", "go:dashboard", 120_000],
                ["terminal again", TERM, 120_000],
              ];
      if (flag("seq") === "plan10") {
        await stay("dashboard", "go:dashboard", 60_000);
        for (let i = 1; i <= 10; i++) {
          await run(["do", `fleet-view.${P}`]);
          for (const s of [2, 10]) {
            await sleep(s === 2 ? 2000 : 8000);
            await run(["shot", join(out, `plan${i}-${s}s.png`)]);
          }
          await stay(`${i} plan page`, P, 50_000);
          await stay(`${i} dashboard`, "go:dashboard", 60_000);
        }
      } else for (const [l, c, ms] of steps) await stay(l, c, ms);
    } else {
      const others: [string, string][] = [
        ["dashboard", "go:dashboard"],
        ["plan", `go:project:${SLUG}@plan`],
        ["terminal page", `go-agent:${SLUG}|cmd-P1.SS1.SH1.T1`],
        ["overview", `go:project:${SLUG}@overview`],
        ["map", "go:map"],
      ];
      await stay("decisions 5 min", "go:decisions", 300_000);
      for (let i = 0; i < 10; i++) {
        const [name, cmd] = others[i % others.length] as [string, string];
        await stay(`${i + 1} away: ${name}`, cmd, 60_000);
        await stay(`${i + 1} back: decisions`, "go:decisions", 60_000);
      }
    }
  }
  const LINES_AFTER = process.argv.includes("--lines")
    ? Number(flag("lines-after") ?? 0)
    : -1;
  if (LINES_AFTER === 0) await lines();
  for (let r = 1; r <= ROUNDS; r++) {
    note(`round ${r}`);
    for (const t of TRIALS) await trial(t, SECONDS);
    if (r === LINES_AFTER) await lines();
  }
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
}
process.exit(failed ? 1 : 0);
