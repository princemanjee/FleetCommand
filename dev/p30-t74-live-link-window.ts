// Task P30.SS1.SH1.T74 proof: the open window shows a change within seconds. Real Herdr windows, hidden, each on a Herdr
// home, a core and a fleet home of its own, against a throwaway live store that holds as much as the real one (about 17,000
// values, 13 MB). The owner's window, fleet home, core and live store are never touched; of the real fleet home only the
// record that names the window's secret is read.
//   bun dev/p30-t74-live-link-window.ts <out folder> [--windows 2] [--minutes 10] [--quiet 60] [--livestore <file>]
//        [--at <tcp>,<ws>,<monitor>] [--steps 1,2,3,4] [--trace]
// --livestore: the windows run with that livestore.js instead (main's, to measure before and after).
// --at: a throwaway store that runs elsewhere, reached on this computer's 127.0.0.1 (the PC through an ssh tunnel; it must
//       take any user). Never the live store's own ports. Without it the store runs in Docker here, with the window's real rights.
// --trace: for each change of step 1, when the store had been read and when the window drew and built its lists.
// Steps: 1. a third machine changes a Task's status, then five titles: when each window has drawn it, read from its pictures.
//        2. a quiet store: requests and bytes a minute, by the store's own count.
//        3. the store stopped, three changes, started: caught up, and no value gone meanwhile (Docker here only).
//        4. a change every second for --minutes: connections, script heap (Windows) or the program's memory (Mac), draws.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { dockPassChanges, planChanges } from "../src/livestore-keys.ts";
import {
  connectNats,
  ensureBucket,
  ensureLogStream,
  kvPut,
  logAppend,
  type NatsConn,
} from "../src/livestore-nats.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { renderUsersConf } from "../src/livestore-users.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { startCore } from "./dev-gate.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { type HeapReader, mib, openHeap } from "./script-heap.ts";
import { pictureReader } from "./window-check-read.ts";

const argv = process.argv.slice(2);
const opt = (n: string, d: string) => {
  const i = argv.indexOf(`--${n}`);
  return i < 0 ? d : String(argv[i + 1]);
};
const out = resolve(argv[0] ?? "p30-t74-shots");
mkdirSync(out, { recursive: true });
const windows = Number(opt("windows", "2"));
const minutes = Number(opt("minutes", "10"));
const quietSec = Number(opt("quiet", "60"));
const at = opt("at", "");
const livestore = opt("livestore", "");
const steps = new Set(opt("steps", "1,2,3,4").split(","));
const tracing = argv.includes("--trace");
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined || app === undefined)
  throw new Error("hc and herdr-app must be on this machine");
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const t0 = Date.now();
const log: string[] = [];
let failed = 0;
const note = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(log.at(-1));
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
};
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-t74-")));
const THIRD = "third-pc";
const PROJECT = "Harbour";
const SLUG = `${THIRD}:${PROJECT}`;
const names = ["window-a", "window-b"].slice(0, windows);
const docker = `fleet-t74-${process.pid}`;

// ------------------------------------------------------------------ the store

const [tcp, ws, mon] = at
  ? (at.split(",").map(Number) as [number, number, number])
  : [await freePort(), await freePort(), await freePort()];
if ([4222, 8080, 8222].some((p) => [tcp, ws, mon].includes(p)))
  throw new Error("those are the live store's ports");
const feedPw = `feed-${Math.random().toString(36).slice(2)}`;
async function startStore() {
  const got = spawnSync(
    process.execPath,
    [
      resolve(import.meta.dir, "..", "src", "cli.ts"),
      "secret",
      "get",
      "livestore-window",
    ],
    { encoding: "utf8" },
  );
  if (got.status !== 0)
    throw new Error("no livestore-window secret on this machine");
  const hash = (s: string) =>
    Bun.password.hash(s, { algorithm: "bcrypt", cost: 6 });
  const users = join(tree, "users");
  mkdirSync(users);
  const windowHash = await hash(got.stdout.replace(/\r?\n$/, ""));
  const feedHash = await hash(feedPw);
  writeFileSync(
    join(users, "users.conf"),
    renderUsersConf(
      [...names, THIRD].map((machine) => ({ machine, feedHash, windowHash })),
    ),
  );
  const conf = resolve(
    import.meta.dir,
    "..",
    "containers",
    "live-store",
    "nats.conf",
  );
  const r = spawnSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      docker,
      ...[
        [tcp, 4222],
        [ws, 8080],
        [mon, 8222],
      ].flatMap(([a, b]) => ["-p", `127.0.0.1:${a}:${b}`]),
      "-v",
      `${conf}:/etc/nats/nats.conf:ro`,
      "-v",
      `${users}:/etc/nats/users:ro`,
      "nats:2.15.4-alpine",
      "--config",
      "/etc/nats/nats.conf",
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`docker: ${r.stderr}`);
}
let feed: NatsConn | undefined;
async function connectFeed(tries = 100) {
  for (let i = 0; ; i++) {
    try {
      feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
        user: `${THIRD}-feed`,
        pass: feedPw,
      });
      return;
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(100);
    }
  }
}
const put = (b: string, k: string, v: unknown) =>
  kvPut(feed as NatsConn, b, k, JSON.stringify(v));

// The project on show: 5 epics of 4 features of 4 sprints of 25 tasks (2,000), as FleetCommand's own plan is big.
const items: Record<string, unknown>[] = [];
{
  let ref = 0;
  const add = (id: string, level: string, title: string, status: string) => {
    const cut = id.lastIndexOf(".");
    items.push({
      id,
      level,
      title,
      status,
      parent: cut < 0 ? null : id.slice(0, cut),
      desc: `What ${id} is for. ${"It keeps the harbour lights on. ".repeat(18)}`,
      ...(level === "task"
        ? { ref: ++ref, after: [], priority: "normal" }
        : {}),
    });
  };
  for (let e = 1; e <= 5; e++) {
    add(`P${e}`, "epic", `Quay ${e}`, "doing");
    for (let f = 1; f <= 4; f++) {
      add(`P${e}.SS${f}`, "feature", `Lamps ${e}.${f}`, "doing");
      for (let s = 1; s <= 4; s++) {
        add(`P${e}.SS${f}.SH${s}`, "sprint", `Round ${e}.${f}.${s}`, "doing");
        for (let t = 1; t <= 25; t++)
          add(
            `P${e}.SS${f}.SH${s}.T${t}`,
            "task",
            `Lamp ${t} of round ${e}.${f}.${s}`,
            e === 1 && f === 1 && s === 1 && t <= 8 ? "backlog" : "done",
          );
      }
    }
  }
}
const where = { machine: THIRD, spacedock: PROJECT };
const summaries = new Summaries();
let lines = 0;
/** One change as the watcher sends it: the task, the project's summary, and a line of the log. */
async function change(id: string, patch: Record<string, unknown>) {
  const it = items.find((x) => x.id === id) as Record<string, unknown>;
  const before = { items: [{ ...it }] };
  Object.assign(it, patch);
  const at = Date.now();
  for (const c of planChanges(where, before, { items: [it] }))
    if (c.op === "put" && !c.key.endsWith(".plan")) {
      await put(c.bucket, c.key, c.value);
      summaries.note(c.bucket, c.key, c.value);
    }
  for (const c of summaries.changes())
    if (c.op === "put") await put(c.bucket, c.key, c.value);
  const n = ++lines;
  await logAppend(
    feed as NatsConn,
    `${THIRD}.${PROJECT}.m${n}`,
    JSON.stringify({
      id: `m${n}`,
      ts: new Date().toISOString(),
      kind: "report",
      from: "lamp-keeper",
      state: "working",
      task: id,
      text: `Change ${n} of ${id}`,
    }),
  );
  return at;
}
async function fill() {
  for (const b of [
    "fleet",
    "agents",
    "decisions",
    "tasks",
    "spacedocks",
    "spend",
    "bugs",
    "assimilations",
  ])
    await ensureBucket(feed as NatsConn, b);
  await ensureLogStream(feed as NatsConn);
  const puts: [string, string, unknown][] = [];
  const pad = (n: number) => "x".repeat(n);
  for (const c of dockPassChanges(where, {
    name: PROJECT,
    path: "/srv/harbour",
    portable: "~/harbour",
    remote: "",
    planAt: Date.now(),
  }))
    if (c.op === "put") puts.push([c.bucket, c.key, c.value]);
  for (const c of planChanges(where, null, { title: PROJECT, items }))
    if (c.op === "put") {
      puts.push([c.bucket, c.key, c.value]);
      summaries.note(c.bucket, c.key, c.value);
    }
  for (let i = 0; i < 1640; i++)
    puts.push([
      "agents",
      `${THIRD}.Dock${i % 30}.a${i}`,
      { id: `a${i}`, state: "done", gone: true, note: pad(760) },
    ]);
  for (let i = 0; i < 3033; i++)
    puts.push([
      "decisions",
      `${THIRD}.Dock${i % 30}.P1.T${i}.D1`,
      {
        kind: "hold",
        id: `P1.T${i}.D1`,
        state: "answered",
        answer: "Yes",
        prompt: pad(900),
      },
    ]);
  for (let i = 0; i < 10200; i++)
    puts.push([
      "tasks",
      `${THIRD}.Dock${i % 30}.P1.SS1.SH1.T${i}`,
      {
        id: `P1.SS1.SH1.T${i}`,
        level: "task",
        title: `Task ${i}`,
        status: "done",
        body: pad(700),
      },
    ]);
  for (let i = 0; i < puts.length; i += 400)
    await Promise.all(puts.slice(i, i + 400).map((p) => put(...p)));
  for (const c of summaries.changes())
    if (c.op === "put") {
      await put(c.bucket, c.key, c.value);
      note(
        `the project's summary: ${JSON.stringify(c.value).length} characters`,
      );
    }
  for (let i = 0; i < 300; i++)
    await logAppend(
      feed as NatsConn,
      `${THIRD}.${PROJECT}.f${i}`,
      JSON.stringify({
        id: `f${i}`,
        ts: new Date(Date.now() - (300 - i) * 1000).toISOString(),
        kind: "report",
        from: "lamp-keeper",
        state: "working",
        text: `Earlier line ${i}`,
      }),
    );
  note(
    `the store holds ${puts.length} values, ${(puts.reduce((n, p) => n + JSON.stringify(p[2]).length, 0) / 1e6).toFixed(1)} MB`,
  );
}
const presence = () =>
  put("fleet", `${THIRD}._.machine`, {
    reachable: true,
    version: getVersion(),
    os: "linux",
    watcher: { lastPassAt: new Date().toISOString() },
  });

interface Conn {
  cid: number;
  kind?: string;
  type?: string;
  start: string;
  stop?: string;
  reason?: string;
  in_msgs: number;
  out_msgs: number;
  in_bytes: number;
  out_bytes: number;
}
/** The windows' connections (web sockets), open or closed, by the store's own count. */
async function conns(state: "open" | "closed"): Promise<Conn[]> {
  const r = await fetch(
    `http://127.0.0.1:${mon}/connz?limit=4096&state=${state}`,
  ).catch(() => null);
  const j = (await r?.json().catch(() => null)) as {
    connections?: Conn[];
  } | null;
  return (j?.connections ?? []).filter((c) => c.type === "websocket");
}
const traffic = async () => {
  const all = [...(await conns("open")), ...(await conns("closed"))];
  const sum = (f: (c: Conn) => number) => all.reduce((n, c) => n + f(c), 0);
  return {
    connections: all.length,
    in: sum((c) => c.in_msgs),
    out: sum((c) => c.out_msgs),
    inBytes: sum((c) => c.in_bytes),
    outBytes: sum((c) => c.out_bytes),
  };
};

// ------------------------------------------------------------------ the windows

interface Win {
  name: string;
  appHome: string;
  env: Record<string, string | undefined>;
  core: ReturnType<typeof startCore>;
  win?: ProofWindow;
  pid?: number;
}
const open: Win[] = [];
const call = (w: Win, args: string[]) => {
  const r = spawnSync(app, args, {
    env: w.env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const shotLater = (w: Win, name: string) => {
  const file = join(out, `${name}-${w.name}.png`);
  return Bun.spawn([app, "shot", file], {
    env: w.env,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  }).exited.then(() => ({ file, at: Date.now() }));
};
const shared = (w: Win): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(w.appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const live = (w: Win) =>
  (shared(w)["mp.live"] ?? {}) as {
    phase?: string;
    quiet?: boolean;
    keys?: number;
    asOf?: number;
    rev?: number;
    error?: string;
  };
async function openWindow(name: string) {
  const home = join(tree, `${name}-fleet`);
  const appHome = join(tree, `${name}-herdr`);
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(appHome);
  const records = JSON.parse(
    readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
  ) as { name: string }[];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(records.filter((r) => r.name === "livestore-window")),
  );
  writeFileSync(join(home, "spacedocks.json"), "[]");
  writeFileSync(
    join(home, "live-store", "join.json"),
    JSON.stringify({
      machine: name,
      hub: THIRD,
      host: "127.0.0.1",
      tcpPort: tcp,
      wsPort: ws,
      joinedAt: new Date().toISOString(),
    }),
  );
  const core = startCore(hc as string, home);
  const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const w: Win = { name, appHome, env, core };
  open.push(w);
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  if (livestore)
    copyFileSync(
      resolve(livestore),
      join(appHome, "mods", "fleet-view", "livestore.js"),
    );
  // For 3 minutes after its start a window polls every 2 s (livestart.js): cut to 5 s here, so that what is measured is the link.
  const starter = join(appHome, "mods", "fleet-view", "livestart.js");
  const was = readFileSync(starter, "utf8");
  const cut = was.replace(
    "const CATCH_UP_FOR_MS = 180000;",
    "const CATCH_UP_FOR_MS = 5000;",
  );
  if (cut === was) throw new Error("the catch-up polls were not found");
  writeFileSync(starter, cut);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": SLUG,
      layout: "fleet-view",
      "fv.copyHome": home.replaceAll("\\", "/"),
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  w.win = openProofWindow({
    app: app as string,
    env,
    appHome,
    name: `fc-t74-${name}-${process.pid}`,
    log: join(out, `${name}.log`),
  });
  w.pid = w.win.pid;
  for (let i = 0; call(w, ["status"]).code !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  call(w, ["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(3000);
  call(w, ["do", `fleet-view.go:project:${SLUG}@tasks`]);
}
const rss = (w: Win) =>
  Number(
    spawnSync("ps", ["-o", "rss=", "-p", String(w.pid)], {
      encoding: "utf8",
    }).stdout,
  ) * 1024;

let heaps: (HeapReader | undefined)[] = [];
try {
  if (!at) await startStore();
  await connectFeed();
  await fill();
  await presence();
  const reader = pictureReader(tree);
  for (const n of names) await openWindow(n);
  for (const w of open) {
    for (let i = 0; i < 480 && live(w).phase !== "live"; i++) await sleep(250);
    check(
      live(w).phase === "live",
      `${w.name} has read the store: ${live(w).keys} values`,
    );
  }
  await sleep(9_000); // the catch-up polls end
  await Promise.all(open.map((w) => shotLater(w, "0-before")));
  if (platform === "win32") heaps = open.map((w) => openHeap(w.pid as number));

  // ---- 1. a change from a third machine
  /** What each window did in the 4.5 s after a change: the reads the store counted, redraws, and builds of its lists. */
  const trace = async (at: number) => {
    const was = new Map<string, string>();
    const said: string[] = [];
    while (Date.now() - at < 4500) {
      const now = Date.now() - at;
      const see = (what: string, v: unknown) => {
        const s = JSON.stringify(v);
        if (was.has(what) && was.get(what) !== s) said.push(`${now} ${what}`);
        was.set(what, s);
      };
      for (const c of await conns("open")) see(`read by ${c.cid}`, c.in_msgs);
      for (const w of open) {
        const s = shared(w);
        const l = (s["mp.live"] ?? {}) as { rev?: number; at?: number };
        see(`${w.name} values`, l.rev);
        see(`${w.name} redraw`, l.at);
        see(
          `${w.name} built`,
          (s["mp.projBuilt"] as { at?: number } | undefined)?.at,
        );
      }
      await sleep(30);
    }
    note(`trace (ms after the write): ${said.join("; ")}`);
  };
  const shown = async (what: string, word: string | null, at: number) => {
    const shots: { w: Win; file: string; from: number; at: number }[] = [];
    const traced = tracing ? trace(at) : null;
    for (let i = 0; Date.now() - at < 4500; i++) {
      const from = Date.now();
      const got = await Promise.all(
        open.map((w) => shotLater(w, `${what}-${i}`)),
      );
      got.forEach((g, n) => {
        shots.push({ w: open[n] as Win, file: g.file, from, at: g.at });
      });
      await sleep(Math.max(0, 400 - (Date.now() - from)));
    }
    await traced;
    if (word === null || "none" in reader) return shots;
    const read = await reader.read(shots.map((s) => s.file));
    for (const w of open) {
      const mine = shots.filter((s) => s.w === w);
      const first = mine.find((s) =>
        [
          ...(read.get(s.file)?.texts ?? []),
          ...(read.get(s.file)?.lines ?? []).map((l) => l.text),
        ].some((x) => x.includes(word)),
      );
      check(
        first !== undefined && first.at - at <= 3000,
        `${w.name} shows "${word}" ${first ? `${first.at - at} ms after the write (the picture asked for at ${first.from - at} ms, ${first.file.split(/[\\/]/).pop()})` : "in no picture within 4.5 s"}`,
      );
      for (const s of mine)
        if (s !== first && s !== mine.at(-1)) rmSync(s.file, { force: true });
    }
    return shots;
  };
  if ("none" in reader) note(`no text reader: ${reader.none}`);
  await presence();
  for (let i = 1; steps.has("1") && i <= 5; i++) {
    const word = `Relit${i}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const t = await change(`P1.SS1.SH1.T${i + 1}`, { title: `${word} lamp` });
    await shown(`1-title${i}`, word, t);
  }
  if (steps.has("1"))
    await shown(
      "1-status",
      null,
      await change("P1.SS1.SH1.T1", { status: "doing" }),
    );

  // ---- 2. a quiet store
  if (steps.has("2")) {
    await sleep(5000);
    const q0 = await traffic();
    await sleep(quietSec * 1000);
    const q1 = await traffic();
    const per = (n: number) => Math.round((n * 60) / quietSec / open.length);
    note(
      `quiet store, each window a minute: ${per(q1.in - q0.in)} requests (${per(q1.inBytes - q0.inBytes)} bytes), ${per(q1.out - q0.out)} answers (${per(q1.outBytes - q0.outBytes)} bytes), ${q1.connections - q0.connections} new connections (pings are not counted by the store)`,
    );
  }

  // ---- 3. the store away
  if (!at && steps.has("3")) {
    const had = open.map((w) => live(w).keys ?? 0);
    feed?.close();
    spawnSync("docker", ["stop", "-t", "1", docker]);
    note("the store is stopped");
    let least = Math.min(...had);
    for (let i = 0; i < 80; i++) {
      least = Math.min(least, ...open.map((w) => live(w).keys ?? 0));
      if (i === 60) await Promise.all(open.map((w) => shotLater(w, "3-away")));
      else await sleep(250);
    }
    check(
      least >= Math.min(...had),
      `no value went while the store was away (${least} of ${had.join(" and ")})`,
    );
    for (const w of open)
      note(
        `${w.name} away: ${JSON.stringify({ ...live(w), asOf: new Date(live(w).asOf ?? 0).toISOString().slice(11, 19) }).slice(0, 400)}`,
      );
    spawnSync("docker", ["start", docker]);
    const started = Date.now();
    await connectFeed();
    const words = [2, 3, 4].map((n) => `Back${n}Q`);
    for (const [i, word] of words.entries())
      await change(`P1.SS1.SH1.T${i + 2}`, { title: `${word} lamp` });
    note(`store back and written ${Date.now() - started} ms after its start`);
    let done = "";
    for (let i = 0; Date.now() - started < 15_000 && !done; i++) {
      const got = await Promise.all(
        open.map((w) => shotLater(w, `3-back-${i}`)),
      );
      if ("none" in reader) break;
      const took = Date.now() - started;
      const read = await reader.read(got.map((g) => g.file));
      const all = got.every((g) => {
        const text = [
          ...(read.get(g.file)?.texts ?? []),
          ...(read.get(g.file)?.lines ?? []).map((l) => l.text),
        ].join("\n");
        return words.every((x) => text.includes(x));
      });
      if (all) done = `${took} ms`;
      else for (const g of got) rmSync(g.file, { force: true });
    }
    check(
      done !== "" && Number.parseInt(done, 10) <= 10_000,
      `both windows show all three changes ${done || "never"} after the store's start`,
    );
    await sleep(3000);
    for (const w of open)
      check(
        live(w).phase === "live" && !live(w).quiet,
        `${w.name} is live again`,
      );
  }

  // ---- 4. a change every second
  const from = Date.now();
  const c0 = await traffic();
  const closed0 = (await conns("closed")).length;
  const drawsOf = (w: Win) =>
    (shared(w)["mp.drawCuts"] ?? {}) as {
      cut?: Record<string, number>;
      slowestMs?: Record<string, number>;
    };
  const least: number[][] = open.map(() => []);
  let changes = 0;
  let marks = 0;
  const took: number[] = [];
  while (steps.has("4") && Date.now() - from < minutes * 60_000) {
    const start = Date.now();
    await change(`P1.SS1.SH1.T${6 + (changes % 3)}`, {
      status: changes % 2 ? "doing" : "backlog",
      title: `Lamp turn ${changes}`,
    });
    changes++;
    if (changes % 10 === 0) await presence();
    // A hidden window draws when a picture is asked for; one on a screen draws at every change.
    if (changes % 5 === 0) {
      const a = Date.now();
      await Promise.all(open.map((w) => shotLater(w, "4-now")));
      took.push(Date.now() - a);
    }
    open.forEach((w, i) => {
      const n = heaps[i]?.bytes() ?? rss(w);
      if (n > 1024 * 1024) least[i]?.push(n);
    });
    if (Date.now() - from >= marks * 60_000) {
      marks++;
      open.forEach((w, i) => {
        const last = (least[i] ?? []).slice(-60);
        note(
          `minute ${marks - 1}, ${w.name}: ${heaps[i] ? "script heap" : "program memory"} ${mib(Math.min(...last))} to ${mib(Math.max(...last))}; ${live(w).keys} values, as of ${Math.round((Date.now() - (live(w).asOf ?? 0)) / 1000)} s ago`,
        );
      });
    }
    await sleep(Math.max(0, 1000 - (Date.now() - start)));
  }
  const c1 = await traffic();
  const mins = (Date.now() - from) / 60_000;
  note(
    `${changes} changes in ${mins.toFixed(1)} minutes; each window a minute: ${Math.round((c1.in - c0.in) / mins / open.length)} requests, ${Math.round((c1.outBytes - c0.outBytes) / mins / open.length / 1024)} KB read`,
  );
  const ended = (await conns("closed")).slice(closed0 - 4096);
  note(
    `connections closed meanwhile: ${(await conns("closed")).length - closed0} (${[...new Set(ended.map((c) => c.reason))].join(", ") || "none"}); open now: ${(await conns("open")).length}`,
  );
  check(
    !ended.some((c) => /write|slow|stale|pending/i.test(c.reason ?? "")),
    "the store cut no window",
  );
  open.forEach((w, i) => {
    const all = least[i] ?? [];
    const fifth = Math.max(1, Math.floor(all.length / 5));
    const low = (xs: number[]) => mib(Math.min(...xs));
    note(
      `${w.name} memory, the least in each fifth of the run: ${[0, 1, 2, 3, 4].map((n) => low(all.slice(n * fifth, (n + 1) * fifth))).join(", ")}`,
    );
    const d = drawsOf(w);
    note(
      `${w.name} longest draws (ms): ${
        Object.entries(d.slowestMs ?? {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([k, v]) => `${k} ${v}`)
          .join(", ") || "none"
      }; cut off: ${JSON.stringify(d.cut ?? {})}`,
    );
    const errors = call(w, ["status"]).text.match(
      /"errors": \[[\s\S]*?\]/,
    )?.[0];
    check(errors === '"errors": []', `${w.name} reports ${errors}`);
  });
  const half = took.slice(Math.floor(took.length / 2));
  const mid = (xs: number[]) =>
    [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  note(
    `a picture of every window took ${mid(took.slice(0, took.length - half.length))} ms in the first half and ${mid(half)} ms in the second (the middle one)`,
  );
  const word = `Last${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  await shown(
    "4-after",
    word,
    await change("P1.SS1.SH1.T2", { title: `${word} lamp` }),
  );
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  for (const h of heaps) h?.close();
  for (const w of open) {
    w.win?.close();
    await sleep(500);
    w.core.stop();
  }
  feed?.close();
  if (!at) spawnSync("docker", ["rm", "-f", docker]);
  rmSync(join(out, "4-now-window-a.png"), { force: true });
  rmSync(join(out, "4-now-window-b.png"), { force: true });
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
note(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
