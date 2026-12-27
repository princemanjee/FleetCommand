// Task P30.SS1.SH1.T62 proof: the real Herdr window, never shown, on a throwaway fleet with one throwaway project, worked
// with real clicks, drags and keys (dev/hidden-input.ps1, Windows). The owner's window, plan and pointer are not touched.
//   bun dev/p30-t62-plan-edit-window.ts <out folder> <steps folder>
// It opens the window, then runs each <steps folder>/<n>.steps in turn (n from 1) and writes what came of it to <n>.done,
// (T62_SIZE=900x800 opens it at that size)
// until a line says `end` or ten minutes pass with nothing to do. A line is one step:
// (T62_FROM=<folder of another fleet-view> draws with that one, to compare)
//   do <command>          a command of the app, as `herdr-app do` takes it
//   shot <name>           the window's frame, to <out>/<name>.png
//   wait <ms>             with a frame asked for meanwhile: a window nobody sees draws only when asked
//   fc <args as JSON>     fleetctl on the throwaway fleet; the project's folder is {root}
//   expect <id> <field> <JSON value>   what the plan's own file holds
//   order <parent or -> <ids,...>      the siblings as `plan list` gives them
//   restart [layout]      the window closed and opened again; with a layout, it comes back in it (else fleet-view)
//   after <s>             wait until <s> seconds after the last restart was asked for
// (T62_CHAT=1, with --live: a throwaway FleetCommand with the First Mate's conversation, and a stand-in First Mate in its space)
//   install               the mods as they are now put in (then restart)
//   lag <ms>              (--live) how far the live store is behind the plan's file;   store off | on;   phase <word>
//   machine off | on      (--live) the stand-in machine "mac" is not heard from and takes no command;   on: it is back
//   slow <ms>             each save waits this long first (0: none)
//   look <layout> [theme] fleet-view or fleet-view-lcars, with a theme of Herdr's (hyper-view-dark)
//   size <width> <height>  the window closed and opened again at that size
//   agent <name> <task or -> <role> <state>   (--live) an agent of Harbour: a real process that does nothing and says its state
// (T62_CROWD=1, with --live: the store also holds test/big-fleet.ts from the start: 9 more machines, 12 projects, 300 agents, 40 running)
//   draws <word>          how many of the sidebar's draws began, ended and how long they took since the last look at them
//   until <n>             wait (60 s at most) until the sidebar lists n spacedocks
//   shared <key>          what the window shares under that key (mp.live, mp.projBuilt)
//   away | back         the plan's folder taken away, and put back
//   anything else         goes to the mouse and keyboard: click, drag, hold, drop, wheel, key, type
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bigFleet, machineNames } from "../test/big-fleet.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

if (process.platform !== "win32")
  throw new Error("its mouse and keyboard are the Windows ones");
const out = resolve(process.argv[2] ?? "p30-t62-shots");
const steps = resolve(process.argv[3] ?? join(out, "steps"));
mkdirSync(out, { recursive: true });
mkdirSync(steps, { recursive: true });
// The pictures show paths: the system's temporary folder has no user's name in its own.
const root = realpathSync(
  mkdtempSync(join(process.env.SystemRoot ?? "C:\\Windows", "Temp", "ft62-")),
);
const appHome = mkdtempSync(join(tmpdir(), "fh-t62-"));
const input = join(root, "input");
const fleetHome = join(root, "fh");
const proj = join(root, "Harbour");
// (--live) A second project, on a machine called "mac" that does not exist: the live store lists it there, and the window's
// own copy of the mod sends what is meant for that machine to this folder. It shows the pages; it does not prove the wire.
const away = join(root, "Lighthouse");
const slowFile = join(root, "slow.txt");
const offFile = join(root, "mac-off.txt");
for (const d of [input, fleetHome, proj, away]) mkdirSync(d);
writeFileSync(slowFile, "0");
writeFileSync(offFile, "");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const hc = spawnSync("where", ["hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, fleetHome);
// The core takes its name from its own file when it starts: the pictures do not show this computer's.
{
  const at = join(
    (core.env.LOCALAPPDATA ?? core.env.XDG_STATE_HOME) as string,
    "herdr-core",
  );
  const file = readdirSync(at, { recursive: true })
    .map((x) => join(at, String(x)))
    .find((x) => basename(x) === "core.json");
  if (file === undefined) throw new Error(`no core.json under ${at}`);
  const server = (what: string) =>
    spawnSync(hc, ["server", what], { env: core.env, windowsHide: true });
  server("stop");
  const was = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...was, name: "harbour-pc" }));
  if (server("start").status !== 0) throw new Error("the core did not start");
}
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const fleetctl = (...a: string[]) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...a], {
    cwd: root,
    encoding: "utf8",
    env: core.env,
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const must = (...a: string[]) => {
  const r = fleetctl(...a);
  if (r.code !== 0) throw new Error(`fleetctl ${a.join(" ")}: ${r.text}`);
  return r.text;
};

/** The throwaway plan: three Planets; the first with two Space Stations, three Ships, Tasks and a work item. */
function plan(): void {
  const items: Record<string, unknown>[] = [];
  let ref = 0;
  const add = (id: string, level: string, title: string, desc: string) => {
    const cut = id.lastIndexOf(".");
    items.push({
      id,
      level,
      parent: cut < 0 ? null : id.slice(0, cut),
      title,
      status: "backlog",
      desc,
      ...(level === "task"
        ? { ref: ++ref, after: [], priority: "normal" }
        : {}),
    });
  };
  add("P1", "epic", "Harbour lights", "Every lamp on the quay.\nOwner asked.");
  add("P1.SS1", "feature", "Moorings", "Where the boats tie up.");
  for (const [n, name] of ["First pier", "Second pier", "Third pier"].entries())
    add(`P1.SS1.SH${n + 1}`, "sprint", name, `The ${name.toLowerCase()}.`);
  add("P1.SS1.SH1.T1", "task", "Draw the pier", "Try it: 1. Look at it.");
  add("P1.SS1.SH1.T1.TG1", "item", "Measure the depth", "With a line.");
  add("P1.SS1.SH1.T2", "task", "Paint the pier", "Try it: 1. Touch it.");
  add("P1.SS2", "feature", "Signals", "Flags and lamps.");
  add("P2", "epic", "Boat house", "Where the boats sleep.");
  add("P3", "epic", "Tea room", "Tea for the crew.");
  const file = join(root, "plan-in.json");
  writeFileSync(
    file,
    JSON.stringify({
      project: "Harbour",
      title: "Harbour",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Work item",
      },
      items,
    }),
  );
  must("plan", "import", file, "--root", proj);
  if (!live) return;
  // The other project's plan is the same under its own name.
  const own = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(
    file,
    JSON.stringify({ ...own, project: "Lighthouse", title: "Lighthouse" }),
  );
  must("plan", "import", file, "--root", away);
}
const planFile = join(proj, ".fleet", "ledger", "plan.json");
const inPlan = (id: string): Record<string, unknown> =>
  JSON.parse(readFileSync(planFile, "utf8")).items.find(
    (x: { id: string }) => x.id === id,
  ) ?? {};

/**
 * A stand-in live store in this program (as dev/t230-stand-in-plan-window.ts), fed from the throwaway plan by the
 * watcher's own functions, `feedLag` ms behind the plan's file: the older copy an edit must stand over.
 */
const live = process.argv.includes("--live");
/** What the chats hold, so that an empty one shows: Harbour's team, and (T62_CHAT) the First Mate's in FleetCommand. */
const fmDock = join(root, "FleetCommand");
const TALK: [string, string, string, string][] = [
  ["Harbour", "ty", "first-mate", "Is the pier drawn yet?"],
  ["Harbour", "first-mate", "admiral", "Nearly: the depth is measured."],
  ["Harbour", "ty", "first-mate", "Paint it blue when it is."],
  ["Harbour", "first-mate", "admiral", "Blue it is, Fleet Admiral."],
];
if (process.env.T62_CHAT)
  for (const n of [1, 2, 3])
    TALK.push(
      ["FleetCommand", "ty", "first-mate", `Question ${n}: what is running?`],
      [
        "FleetCommand",
        "first-mate",
        "admiral",
        `Answer ${n}: three agents are at work.`,
      ],
    );
const PASSWORD_LINE = "password: () => readSecretValue(SECRET_WINDOW)";
const URGENT_LINE =
  'const prefix = isLocalFleet(fleet) ? [] : ["--fleet", String(fleet)];\n  const all = [...prefix, ...(positional ?? []).map(String)];\n  if (write)';
const SLOW_LINE = `  if (write) await sleepMs(Number(await readTextFile(${JSON.stringify(slowFile)}).catch(() => 0)) || 0);`;
// The machine away: herdr-core says so at once, for a command and for a file.
const isOff = `String(await readTextFile(${JSON.stringify(offFile)}).catch(() => "")).trim() === "off"`;
const OFF_LINE = `  if (!isLocalFleet(fleet) && ${isOff}) return { ok: false, out: "", json: null, err: "mac is not connected", error: { kind: "unavailable", message: "mac is not connected" } };`;
const READ_ON_LINE =
  'r = await hc(["file", "read", ...(machine ? ["--on", String(machine)] : []), String(path)]);';
let feedLag = 1000;
let putAgent: ((task: string, name: string) => void) | undefined;
let macHeardAt: number | null = null; // when it was last heard from, once it is off
let beatNow: (() => void) | undefined;
let crowd: (() => void) | undefined;
let storeOff: (() => void) | undefined;
let storeOn: (() => void) | undefined;
async function startStore(): Promise<void> {
  const { FakeStore } = await import("../test/fake-live-store.ts");
  const { Summaries } = await import("../src/livestore-summary.ts");
  const { dockPassChanges, nameToken, planChanges } = await import(
    "../src/livestore-keys.ts"
  );
  const { writeJoin } = await import("../src/livestore-health.ts");
  const { createHcClient } = await import("../src/herdr/client.ts");
  const { connectHc } = await import("../src/herdr/transport.ts");
  const { selfCore } = await import("../src/fleet-roster.ts");
  const { getVersion } = await import("../src/version.ts");
  const store = new FakeStore();
  store.pageBytes = 32 * 1024;
  const sums = new Summaries(() => Date.now());
  const serve = (port: number) =>
    Bun.serve<{ s: ReturnType<typeof store.connect> }>({
      hostname: "127.0.0.1",
      port,
      fetch: (req, srv) =>
        srv.upgrade(req, { data: { s: store.connect() } })
          ? undefined
          : new Response("a store for a proof", { status: 400 }),
      websocket: {
        backpressureLimit: 64 * 1024 * 1024,
        open(ws) {
          void (async () => {
            for (;;) {
              const b = await ws.data.s.read();
              if (b === null) return;
              ws.send(b);
            }
          })();
        },
        message(ws, m) {
          ws.data.s
            .write(typeof m === "string" ? m : new TextDecoder().decode(m))
            .catch(() => {});
        },
        close: (ws) => ws.data.s.close(),
      },
    });
  let server = serve(0);
  const port = server.port as number;
  storeOff = () => void server.stop(true);
  storeOn = () => {
    server = serve(port);
  };
  const session = await connectHc({ env });
  const self = await selfCore(createHcClient(session));
  session.close();
  if (self === null) throw new Error("the private core says no name");
  const machine = nameToken(self.name);
  writeJoin(fleetHome, {
    machine,
    hub: machine,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: port,
    joinedAt: new Date().toISOString(),
  });
  const where = { machine, spacedock: "Harbour" };
  const apply = (changes: ReturnType<typeof planChanges>) => {
    for (const c of changes) {
      if (c.op === "put") store.put(c.bucket, c.key, c.value);
      else if (c.op === "delete") store.del(c.bucket, c.key);
      sums.note(c.bucket, c.key, c.op === "put" ? c.value : null);
    }
  };
  apply(
    dockPassChanges(where, {
      name: "Harbour",
      path: proj,
      portable: "~/Harbour",
      remote: "",
    } as Parameters<typeof dockPassChanges>[1]),
  );
  const there = { machine: "mac", spacedock: "Lighthouse" };
  apply(
    dockPassChanges(there, {
      name: "Lighthouse",
      path: away,
      portable: "~/Lighthouse",
      remote: "",
    } as Parameters<typeof dockPassChanges>[1]),
  );
  const had: Record<string, unknown> = {};
  const feed = (text: string, at = where) => {
    const plan = JSON.parse(text);
    apply(planChanges(at, had[at.spacedock] ?? null, plan));
    had[at.spacedock] = plan;
    for (const c of sums.changes())
      if (c.op === "put") store.put(c.bucket, c.key, c.value);
    sums.sent();
  };
  let seen = readFileSync(planFile, "utf8");
  feed(seen);
  const { recordChanges, liveKey } = await import("../src/livestore-keys.ts");
  const { ledgerPath, readLedger } = await import("../src/ledger.ts");
  for (const [name, at] of [
    ["Harbour", proj],
    ...(process.env.T62_CHAT ? [["FleetCommand", fmDock]] : []),
  ] as [string, string][]) {
    const of = { machine, spacedock: name };
    if (at !== proj)
      apply(
        dockPassChanges(of, {
          name,
          path: at,
          portable: `~/${name}`,
          remote: "",
        } as Parameters<typeof dockPassChanges>[1]),
      );
    for (const r of readLedger(ledgerPath(at)).records)
      for (const c of recordChanges(of, r))
        if (c.op === "append") store.log(liveKey(of, r.id), c.value);
  }
  const awayFile = join(away, ".fleet", "ledger", "plan.json");
  let seenAway = readFileSync(awayFile, "utf8");
  feed(seenAway, there);
  putAgent = (task, name) => {
    const key = `${machine}.Harbour.${task}`;
    const at = new Date().toISOString();
    const row = {
      id: task,
      task,
      name,
      class: "claude-code",
      role: "commander",
      rank: "build",
      at,
      live: { status: "working", at },
    };
    store.put("agents", key, row);
    sums.note("agents", key, row);
    for (const c of sums.changes())
      if (c.op === "put") store.put(c.bucket, c.key, c.value);
    sums.sent();
  };
  const boxes: string[] = [];
  crowd = () => {
    const { projects, terminals } = bigFleet();
    const runs = new Map(terminals.map((t) => [t.address, t.status]));
    const at = new Date().toISOString();
    boxes.push(...machineNames.slice(1));
    beat();
    for (const p of projects) {
      // The two of this machine go to the last one: here the core says who runs, and it has no terminals of theirs.
      const box = p.fleet === "local" ? (boxes.at(-1) as string) : p.fleet;
      const of = { machine: box, spacedock: p.name };
      apply(
        dockPassChanges(of, {
          name: p.name,
          path: p.path,
          portable: `~/${p.name}`,
          remote: "",
        } as Parameters<typeof dockPassChanges>[1]),
      );
      const items = [
        { id: "P1", level: "epic", parent: null, title: `All of ${p.name}` },
        { id: "P1.SS1", level: "feature", parent: "P1", title: "One part" },
        { id: "P1.SS1.SH1", level: "sprint", parent: "P1.SS1", title: "First" },
        ...p.tasks.map((t: { status: string }, i: number) => ({
          ...t,
          id: `P1.SS1.SH1.T${i + 1}`,
          parent: "P1.SS1.SH1",
          ref: i + 1,
          after: [],
          priority: "normal",
        })),
      ];
      apply(
        planChanges(of, null, {
          project: p.name,
          title: p.name,
          items: items.map((x) => ({ status: "doing", desc: "", ...x })),
        }),
      );
      for (const [i, a] of p.agents.entries()) {
        const status = runs.get(a.address);
        const task = `P1.SS1.SH1.T${i + 1}`;
        const key = `${box}.${p.name}.${task}`;
        const row = {
          id: task,
          task,
          name: `cmd-${task.toLowerCase()}`,
          class: "claude-code",
          role: "commander",
          rank: "build",
          at,
          ...(status
            ? {
                live: { status, at },
                terminal: String(a.address).split("/").at(-1),
              }
            : {}),
          ...(a.asleep ? { asleep: true, sleptAt: a.asleepSince } : {}),
        };
        store.put("agents", key, row);
        sums.note("agents", key, row);
      }
    }
    for (const c of sums.changes())
      if (c.op === "put") store.put(c.bucket, c.key, c.value);
    sums.sent();
  };
  const beat = () => {
    for (const m of [machine, "mac", ...boxes])
      store.put("fleet", `${m}._.machine`, {
        reachable: true,
        version: getVersion(),
        os: m === "mac" ? "macos" : "windows",
        watcher: {
          lastPassAt: new Date(
            m === "mac" ? (macHeardAt ?? Date.now()) : Date.now(),
          ).toISOString(),
        },
      });
  };
  beat();
  beatNow = beat;
  setInterval(beat, 5000).unref();
  setInterval(() => {
    const now = readFileSync(awayFile, "utf8");
    if (now !== seenAway) {
      seenAway = now;
      setTimeout(() => feed(now, there), feedLag);
    }
  }, 250).unref();
  setInterval(() => {
    let text = seen;
    try {
      text = readFileSync(planFile, "utf8");
      JSON.parse(text);
    } catch {
      return; // away, or half written: the watcher keeps what it had
    }
    if (text === seen) return;
    seen = text;
    setTimeout(() => feed(text), feedLag);
  }, 250).unref();
}

function install(): void {
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  if (process.env.T62_FROM)
    cpSync(process.env.T62_FROM, join(appHome, "mods", "fleet-view"), {
      recursive: true,
      force: true,
    });
  const lib = join(appHome, "mods", "fleet-view", "lib.js");
  let words = readFileSync(lib, "utf8");
  for (const [from, to] of [
    [
      URGENT_LINE,
      `${OFF_LINE}\n${SLOW_LINE}\n  const prefix = [];\n  const all = (positional ?? []).map(String);\n  if (write)`,
    ],
    [
      READ_ON_LINE,
      `if (machine && ${isOff}) return { ok: false, offline: true, err: "mac is not connected" };\n    r = await hc(["file", "read", String(path)]);`,
    ],
  ] as const) {
    if (words.split(from).length !== 2)
      throw new Error(`lib.js has no longer one line: ${from}`);
    words = words.replace(from, () => to);
  }
  writeFileSync(lib, words);
  timeDraws();
  if (!live) return;
  // The stand-in asks for no password: this window's own copy of the mod is given a made-up one, so the owner's is never read.
  const f = join(appHome, "mods", "fleet-view", "livestart.js");
  const text = readFileSync(f, "utf8");
  if (!text.includes(PASSWORD_LINE))
    throw new Error("livestart.js asks for its password in another way now");
  writeFileSync(
    f,
    text.replace(
      PASSWORD_LINE,
      'password: async () => ({ ok: true, value: "made-up" })',
    ),
  );
}

/** This window's own copy of the sidebar writes down when each of its draws began and how long it took, 20 to a file. */
function timeDraws(): void {
  const f = join(appHome, "mods", "fleet-view", "sidebar.js");
  const text = readFileSync(f, "utf8");
  const from = "  render(cx) {\n    const t = theme();";
  if (text.split(from).length !== 2)
    throw new Error("the sidebar draws in another way now");
  const to = JSON.stringify(join(appHome, "draws"));
  writeFileSync(
    f,
    `import * as LIBNS from "./lib.js";\n${text.replace(
      from,
      () => `  render(cx) {
    const D = (globalThis.__t62 ??= { began: 0, ms: [], n: 0, parts: {} });
    D.began++;
    const at = Date.now();
    const el = this.renderNow(cx);
    D.ms.push(Date.now() - at);
    if (D.ms.length >= 20) { const L = liveProjectsNow(), C = crewNow(L); const { liveValues, liveUsable, projectsBuildWanted, liveProjectsBuilt } = LIBNS; const V = liveValues(); D.lists = { all: V.size(), listings: V.keys("spacedocks").filter((k) => k.endsWith(".listing")).length, machines: V.keys("fleet").length, usable: liveUsable(), wanted: projectsBuildWanted(), built: liveProjectsBuilt(), names: L.map((p) => p.name).join(), own: this.projects.length, live: L.length, agents: L.reduce((n, p) => n + p.agents.length, 0), running: C.running.length, old: C.away.map((m) => (m.old ? "old " : "away ") + m.machine + " " + m.rows.length), ended: C.ended.length, asleep: C.asleep.length }; const said = JSON.stringify(D), n = ++D.n; D.began = 0; D.ms = []; D.parts = {}; Promise.resolve().then(() => writeDraws(${to} + "-" + at + "-" + n + ".json", said)).catch(() => {}); }
    return el;
  }
  renderNow(cx) {
    const t = theme();`,
    )}
import { writeTextFile as writeDraws } from "herdr";
for (const k of ["syncMode", "takeFocus", "activityBar", "build", "row", "addOf"]) {
  const was = Sidebar.prototype[k];
  if (was) Sidebar.prototype[k] = function (...a) {
    const at = Date.now();
    try { return was.apply(this, a); } finally { const P = globalThis.__t62?.parts; if (P) P[k] = (P[k] ?? 0) + Date.now() - at; }
  };
}
`,
  );
}
const drawsRead = new Set<string>();
function draws(): string {
  let began = 0;
  let lists: unknown = null;
  const ms: number[] = [];
  const parts: Record<string, number> = {};
  for (const x of readdirSync(appHome).sort()) {
    if (!/^draws-.*\.json$/.test(x) || drawsRead.has(x)) continue;
    drawsRead.add(x);
    const d = JSON.parse(readFileSync(join(appHome, x), "utf8"));
    began += d.began;
    lists = d.lists;
    ms.push(...d.ms);
    for (const [k, v] of Object.entries(d.parts))
      parts[k] = (parts[k] ?? 0) + (v as number);
  }
  ms.sort((a, b) => a - b);
  const at = (q: number) => ms[Math.min(ms.length - 1, (ms.length * q) | 0)];
  return `${JSON.stringify(lists)}\n    sidebar draws: ${began} began, ${ms.length} ended, ${began - ms.length} cut off; middle ${at(0.5)} ms, 95% ${at(0.95)} ms, worst ${at(1)} ms; of a draw's ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(1)} ms on average: ${Object.entries(
    parts,
  )
    .map(([k, v]) => `${k} ${(v / ms.length).toFixed(1)}`)
    .join(", ")}`;
}

let win: ProofWindow | undefined;
let inputs = 0;
let openedAt = 0;
let helper: Promise<void> = Promise.resolve();
const said = (argv: string[]) =>
  Bun.spawn(argv, {
    env: env as Record<string, string>,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  }).exited;
async function open(layout = "fleet-view"): Promise<void> {
  const name = `fc-proof-t62-${process.pid}-${Date.now().toString(36)}`;
  openedAt = Date.now();
  win = openProofWindow({ app, env, appHome, name });
  // None of this stops this program: the stand-in store in it answers the window from its first second.
  for (let i = 0; (await said([app, "status"])) !== 0; i++) {
    if (i > 100) throw new Error("no window");
    await sleep(100);
  }
  await said([app, "do", "layout.switch", "--name", layout]);
  const folder = join(input, name);
  mkdirSync(folder);
  inputs = 0;
  inputTo = folder;
  helper = said([
    "pwsh",
    ...[
      "-NoProfile",
      "-File",
      join(top, "dev", "hidden-desktop.ps1"),
      "start",
      name,
      "pwsh",
      "-NoProfile",
      "-File",
      join(top, "dev", "hidden-input.ps1"),
      String(win.pid),
      folder,
    ],
  ]).then((code) => {
    if (code !== 0) throw new Error(`the input helper ended with ${code}`);
  });
  helper.catch(() => {});
}
let inputTo = "";
async function hand(line: string): Promise<string> {
  if (inputTo === "") return "no window to work in";
  await helper;
  const n = ++inputs;
  const tmp = join(inputTo, `${n}.tmp`);
  writeFileSync(tmp, `${line}\n`);
  renameSync(tmp, join(inputTo, `${n}.in`));
  for (let i = 0; i < 300; i++) {
    const f = join(inputTo, `${n}.out`);
    const said = existsSync(f) ? readFileSync(f, "utf8").trim() : "";
    if (said) return said; // a file still being written reads as empty
    await sleep(60);
  }
  return "no answer from the input helper";
}
async function close(): Promise<void> {
  if (inputTo) await hand("quit");
  inputTo = "";
  win?.close();
  win = undefined;
  await sleep(500);
}
const frame = () => run(["shot", join(root, "scratch.png")]);
/** The stand-in store lives in this program: a frame is asked for without stopping it, or the window waits for its values. */
async function wait(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150))
    await Bun.spawn([app, "shot", join(root, "scratch.png")], {
      env: env as Record<string, string>,
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    }).exited;
}

let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  return `${ok ? "OK  " : "FAIL"} ${line}`;
};
async function step(line: string): Promise<string> {
  const [op, ...more] = line.split(" ");
  const rest = more.join(" ");
  switch (op) {
    case "do": {
      const r = run(["do", ...rest.split(" ")]);
      return r.status === 0 ? "" : `${r.stdout}${r.stderr}`.trim();
    }
    case "shot": {
      frame();
      const r = run(["shot", join(out, `${rest}.png`)]);
      return r.status === 0 ? "" : r.stderr;
    }
    case "wait":
      await wait(Number(rest));
      return "";
    case "fc":
      return fleetctl(
        ...(JSON.parse(rest) as string[]).map((a) => a.replace("{root}", proj)),
      ).text;
    case "expect": {
      const [id, field, ...v] = more;
      const want = JSON.parse(v.join(" "));
      const now = () => inPlan(id as string)[field as string] ?? null;
      const right = () => JSON.stringify(now()) === JSON.stringify(want);
      // A busy computer takes some seconds for one save.
      for (const end = Date.now() + 15_000; !right() && Date.now() < end; )
        await wait(300);
      const have = now();
      return check(right(), `${id} ${field} = ${JSON.stringify(have)}`);
    }
    case "order": {
      const [parent, want] = more;
      const rows = JSON.parse(must("plan", "list", "--json", "--root", proj));
      const have = rows
        .filter((x: { parent: string | null }) => (x.parent ?? "-") === parent)
        .map((x: { id: string }) => x.id)
        .join(",");
      return check(have === want, `under ${parent}: ${have}`);
    }
    case "install":
      install();
      return "";
    case "restart":
      await close();
      await open(rest || undefined);
      return "";
    case "after":
      await wait(openedAt + Number(rest) * 1000 - Date.now());
      return `${((Date.now() - openedAt) / 1000).toFixed(1)} s`;
    case "lag":
      feedLag = Number(rest);
      return "";
    case "store":
      if (rest === "off") storeOff?.();
      else storeOn?.();
      return "";
    case "phase": {
      const f = join(appHome, "shared.json");
      const at = JSON.parse(readFileSync(f, "utf8"))["mp.live"]?.phase ?? null;
      return check(at === rest, `the live store is ${at}`);
    }
    case "until": {
      // What the sidebar listed at its last 20 draws (timeDraws).
      const listed = () => {
        const last = readdirSync(appHome)
          .filter((x) => x.startsWith("draws-"))
          .sort()
          .at(-1);
        try {
          return JSON.parse(readFileSync(join(appHome, last as string), "utf8"))
            .lists;
        } catch {
          return null;
        }
      };
      const from = Date.now();
      while ((listed()?.live ?? 0) < Number(rest) && Date.now() - from < 60000)
        await wait(1000);
      const l = listed();
      return check(
        (l?.live ?? 0) >= Number(rest),
        `after ${Math.round((Date.now() - from) / 1000)} s the sidebar lists ${JSON.stringify(l)}`,
      );
    }
    case "shared": {
      const all = JSON.parse(
        readFileSync(join(appHome, "shared.json"), "utf8"),
      );
      return `${rest}: ${JSON.stringify(all[rest] ?? null)}`;
    }
    case "machine":
      macHeardAt = rest === "off" ? Date.now() - 20 * 60_000 : null;
      writeFileSync(offFile, rest);
      beatNow?.();
      return "";
    case "slow":
      writeFileSync(slowFile, rest);
      return "";
    case "look": {
      const [layout, theme] = more as [string, string | undefined];
      const f = join(appHome, "layouts", `${layout}.json`);
      if (theme)
        writeFileSync(
          f,
          JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), theme }),
        );
      // Switched away first: the layout already on screen is not read again.
      const other = layout === "fleet-view" ? "fleet-view-lcars" : "fleet-view";
      run(["do", "layout.switch", "--name", other]);
      await wait(700);
      const r = run(["do", "layout.switch", "--name", layout]);
      return r.status === 0 ? "" : `${r.stdout}${r.stderr}`.trim();
    }
    case "size":
      await close();
      writeFileSync(
        join(appHome, "window.json"),
        JSON.stringify({
          state: "windowed",
          bounds: [0, 0, ...more.map(Number)],
        }),
      );
      await open();
      return "";
    case "agent": {
      const [name, task, role, state] = more as [
        string,
        string,
        string,
        string,
      ];
      const labels = {
        "fleet.class": "claude-code",
        "fleet.role": role,
        "fleet.model": "claude-opus-5-6",
        ...(task === "-"
          ? {}
          : { "fleet.task": task, "fleet.spacedock": "Harbour" }),
      };
      const r = spawnSync(
        hc,
        [
          ...["run", "--bg", "--json", "--no-parent", "--name", name],
          ...Object.entries(labels).flatMap(([k, v]) => [
            "--label",
            `${k}=${v}`,
          ]),
          ...["--", "pwsh", "-NoProfile", "-Command"],
          `[Console]::Write([char]27 + ']7501;state=${state}' + [char]7); Start-Sleep 900`,
        ],
        { env: core.env, encoding: "utf8", timeout: 30_000, windowsHide: true },
      );
      if (task !== "-") putAgent?.(task, name);
      return check(r.status === 0, `${name} ${r.stderr}`.trim());
    }
    case "draws":
      return `${rest}: ${draws()}`;
    case "away":
      renameSync(planFile, `${planFile}.away`);
      mkdirSync(planFile); // a folder of its name: neither read nor written
      return "";
    case "back":
      rmSync(planFile, { recursive: true });
      renameSync(`${planFile}.away`, planFile);
      return "";
    default: {
      const said = await hand(line);
      await wait(300); // a field takes text only once it was drawn with the focus
      return /^\d+x\d+$/.test(said) ? "" : check(false, said);
    }
  }
}

try {
  const git = (...a: string[]) =>
    spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
      cwd: proj,
      windowsHide: true,
    });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  must("commission", proj);
  if (live)
    for (const a of [
      ["init", "-q", "-b", "main"],
      ["commit", "-q", "--allow-empty", "-m", "start"],
    ])
      spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
        cwd: away,
        windowsHide: true,
      });
  if (live) {
    must("commission", away);
    // That project is the other machine's alone: this computer's own list does not have it.
    const { readSpacedockRegistry, writeSpacedockRegistry } = await import(
      "../src/fleet-home.ts"
    );
    writeSpacedockRegistry(
      fleetHome,
      readSpacedockRegistry(fleetHome).filter((x) => x.name !== "Lighthouse"),
    );
  }
  plan();
  if (process.env.T62_CHAT) {
    mkdirSync(fmDock);
    spawnSync("git", ["init", "-q", "-b", "main"], {
      cwd: fmDock,
      windowsHide: true,
    });
    must("commission", fmDock);
    const firstMate = join(root, "First Mate");
    mkdirSync(firstMate);
    const r = spawnSync(
      hc,
      [
        ...["run", "--bg", "--json", "--no-parent", "--name", "first-mate"],
        ...["--label", "fleet.role=first-mate"],
        ...["--label", "herdr.space=fleet-hq"],
        ...["--label", "herdr.tab=first-mate"],
        ...["--label", "fleet.class=claude-code"],
        ...["--", "pwsh", "-NoProfile", "-Command"],
        "[Console]::Write([char]27 + ']7501;state=idle' + [char]7); Start-Sleep 900",
      ],
      {
        cwd: firstMate,
        env: core.env,
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true,
      },
    );
    if (r.status !== 0) throw new Error(`the First Mate: ${r.stderr}`);
  }
  // The throwaway ledgers' lines, the owner's too: `fleetctl say` lets no agent's shell speak as the owner.
  process.env.FLEET_HOME = fleetHome;
  const { say } = await import("../src/mailbox.ts");
  if (live)
    for (const [dock, from, to, text] of TALK)
      await say(join(root, dock), from, to, text);
  if (live) await startStore();
  if (process.env.T62_CROWD) crowd?.();
  install();
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({
      state: "windowed",
      bounds: [
        0,
        0,
        ...(process.env.T62_SIZE ?? "1900x1200").split("x").map(Number),
      ],
    }),
  );
  await open();
  console.log(`ready ${root} ${appHome}`);
  let idle = Date.now();
  for (let n = 1, on = true; on && Date.now() - idle < 600_000; ) {
    const f = join(steps, `${n}.steps`);
    if (!existsSync(f)) {
      await sleep(150);
      continue;
    }
    const said: string[] = [];
    for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
      if (!line.trim() || line.startsWith("#")) {
        if (line.trim()) said.push(line);
        continue;
      }
      if (line.trim() === "end") {
        on = false;
        break;
      }
      const r = await step(line).catch((e) => check(false, String(e)));
      said.push(`${line}${r ? `\n    ${r}` : ""}`);
    }
    if (!on) said.push(failed ? `${failed} wrong` : "every check as expected");
    console.log(said.join("\n"));
    writeFileSync(join(steps, `${n}.done`), `${said.join("\n")}\n`);
    n++;
    idle = Date.now();
  }
} catch (e) {
  console.log(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await close().catch(() => {});
  core.stop();
  for (const d of [appHome, root])
    rmSync(d, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
