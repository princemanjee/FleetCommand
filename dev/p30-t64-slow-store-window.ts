// The proof of tasks P30.SS1.SH1.T64 and P10.SS1.SH1.T227: the real Herdr window, hidden, on a Mac or a Windows PC, whose
// live store answers 15 s late, stops and comes back. It has a Herdr home, a fleet home, a herdr-core and a spacedock of its
// own, a made-up fleet as large as the real one (dev/made-up-fleet.ts), a store in this program's memory on 127.0.0.1
// (test/fake-live-store.ts over a web socket) and a made-up password, so the owner's window, core, records, secrets and
// store are never touched and the pictures show nothing real.
//   1. Only with `--minutes`: the processor is loaded and every answer 15 s late: the window stays live.
//   2. The store is stopped: every page and the chat keep their values with their time. It is started: live in seconds.
//   3. The processor is loaded and the window opened again, with late answers, with no store, and with a password that
//      takes longer than the window waits for it: the chat and Plans show at once, and no page is cut off.
//   4. Five restarts with every processor busy, pictured at 1, 3, 8, 15 and 30 s.
//   5. Only when asked for: the look switched 20 times, once and twice within a second, and at the start of two windows.
//   6. Only when asked for: every page at the real size with the store connected, slow, away and back, in the standard look
//      and in LCARS (`--look standard` or `--look lcars`: one of them), with the slowest draw of each page.
// The processor is loaded by at most 4 programs below the usual priority, each for 60 s; a longer step starts them again.
// Any picture in which a part of the window says it could not be drawn fails the run.
//   bun dev/p30-t64-slow-store-window.ts <out folder> [--steps 1,2,3,4,5,6] [--pages dashboard,overview] [--minutes <n>] [--late 15000] [--load <busy programs>] [--src <another copy's src folder>]
// `--src` runs the same steps on another build's window, for example main's, to see what they find there.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  availableParallelism,
  constants,
  loadavg,
  setPriority,
  tmpdir,
} from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { planChanges } from "../src/livestore-keys.ts";
import { desiredState } from "../src/livestore-rebuild.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { brokenViews } from "./broken-view.ts";
import { startCore } from "./dev-gate.ts";
import { madeUpPlan, writeMadeUpProject } from "./made-up-fleet.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const flag = (n: string): string | undefined => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = resolve(process.argv[2] ?? "t64-shots");
mkdirSync(out, { recursive: true });
const MINUTES = Number(flag("minutes") ?? 0);
const LATE = Number(flag("late") ?? 15_000);
/** Busy programs: others work on the machine too, so never more than four, and none for longer than a minute. */
const LOAD_MOST = 4;
const LOAD_MS = 60_000;
const LOAD = Math.min(LOAD_MOST, Number(flag("load") ?? LOAD_MOST));
// The Tasks of the plan on screen: with its Planets, Stations and Ships 2,400 items.
const ITEMS = Number(flag("tasks") ?? 1930);
const RESTARTS = Number(flag("restarts") ?? 5);
const STEPS = (flag("steps") ?? "1,2,3,4").split(",");
const root = resolve(import.meta.dir, "..");
const srcDir = resolve(flag("src") ?? join(root, "src"));
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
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

const HERE = "pc64";
const AWAY = "mac64";
const DOCK = "T64proof";
const FAR = "Faraway";
const tree = mkdtempSync(join(tmpdir(), "fc-t64-"));
const home = join(tree, "home");
const repo = join(tree, DOCK);
const appHome = join(tree, "herdr");
const slowPassword = join(tree, "password.ms");
const passwordLog = join(tree, "password.log");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;
const fc = (args: string[]) => {
  const r = spawnSync(
    process.execPath,
    [join(root, "src", "cli.ts"), ...args],
    { cwd: repo, encoding: "utf8", env, windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`${args[0]}: ${r.stdout}${r.stderr}`);
  return `${r.stdout}`.trim();
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
let pictured = 0;
const go = (to: string) => run(["do", `fleet-view.${to}`]);
const shot = (name: string) => {
  const r = run(["shot", join(out, `${name}.png`)]);
  if (r.status !== 0) return check(false, `picture ${name}: ${r.stderr}`);
  // The host's "could not be re-rendered" in any part fails the run by itself.
  const broken = brokenViews(readFileSync(join(out, `${name}.png`)));
  pictured++;
  if (broken.length)
    check(
      false,
      `picture ${name}: a part says it could not be drawn, at ${broken.map((b) => `${b.x},${b.y} (${b.w} wide)`).join("; ")}`,
    );
};
// macOS puts a hidden app to sleep some 30 s after its last frame (priority 46 falls to 4, and under a load it then gets
// no processor time at all), which it does not do to a window in view: a wait takes a frame every second.
let framed = 0;
// The store answers from this program, so a picture is waited for without holding the program up. How long the slowest one
// took and the window's lowest priority say whether the window itself was kept from running.
/** The window's processor time so far (seconds) and its memory (MB); null where the system does not say. */
const usage = (): { cpu: number; mb: number } | null => {
  if (!win?.pid) return null;
  const r =
    process.platform === "win32"
      ? spawnSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `$p = Get-Process -Id ${win.pid}; [string][int]$p.TotalProcessorTime.TotalSeconds + ' ' + [string][int]($p.WorkingSet64 / 1KB)`,
          ],
          { encoding: "utf8", windowsHide: true },
        )
      : spawnSync("ps", ["-o", "time=,rss=", "-p", String(win.pid)], {
          encoding: "utf8",
        });
  const [time = "", kb = ""] = r.stdout?.trim().split(/\s+/) ?? [];
  const cpu = time.split(":").reduce((sum, x) => sum * 60 + Number(x), 0);
  const mb = Math.round(Number(kb) / 1024);
  return time && kb && Number.isFinite(cpu) && mb > 0 ? { cpu, mb } : null;
};
let slowestFrame = 0;
let lowest = 99;
const frame = async () => {
  const from = Date.now();
  const p = Bun.spawn([app, "shot", join(out, ".frame.png")], {
    env,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    timeout: 60_000,
  });
  await p.exited;
  framed = Date.now();
  slowestFrame = Math.max(slowestFrame, framed - from);
  if (process.platform !== "win32" && win?.pid) {
    const ps = spawnSync("ps", ["-o", "pri=", "-p", String(win.pid)]);
    lowest = Math.min(lowest, Number(ps.stdout.toString().trim() || 99));
  }
};
const awake = async (ms: number) => {
  if (Date.now() - framed > 1000) await frame();
  await sleep(ms);
};
// A window hidden on a Mac draws a frame only when a picture is taken, so a page's first picture is its first draw, from
// before anything it asked for came in. Frames nobody keeps, 250 ms apart, stand for the ones a window in view draws.
const frames = async (ms: number) => {
  for (const to = Date.now() + ms; Date.now() < to; await sleep(250))
    await frame();
};
// biome-ignore lint/suspicious/noExplicitAny: the window's shared values
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const phase = () => shared()["mp.live"]?.phase ?? null;
async function until(f: () => boolean, ms: number, what: string) {
  const from = Date.now();
  while (!f() && Date.now() - from < ms) await awake(50);
  const ok = f();
  check(
    ok,
    ok
      ? `${what} (${Date.now() - from} ms)`
      : `${what}: not within ${ms} ms; mp.live ${JSON.stringify(shared()["mp.live"] ?? null)}`,
  );
  return ok;
}

// ---- the store
const store = new FakeStore();
let late = 0;
let answers = 0;
let server: ReturnType<typeof serve> | undefined;
let port = 0;
function serve(at: number) {
  return Bun.serve<{
    s: ReturnType<FakeStore["connect"]>;
    at: number;
    owed: number;
    asked: string;
  }>({
    hostname: "127.0.0.1",
    port: at,
    fetch(req, srv) {
      if (
        srv.upgrade(req, {
          data: { s: store.connect(), at: Date.now(), owed: 0, asked: "" },
        })
      )
        return undefined;
      return new Response("a store for a proof", { status: 400 });
    },
    websocket: {
      idleTimeout: 0, // a slow window may be silent for long
      open(ws) {
        void (async () => {
          // All that is ready goes in one frame, as the real store's server sends what it has waiting.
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
      message(ws, m) {
        const text = typeof m === "string" ? m : new TextDecoder().decode(m);
        // The answer to a request comes `late` ms after it, as from a store or a window that is slow to get its turn.
        if (!/^(PING|PUB)/.test(text)) return void ws.data.s.write(text);
        answers++;
        ws.data.owed++;
        ws.data.asked = text.split("\r\n")[0]?.slice(0, 90) ?? "";
        void sleep(late).then(() => {
          ws.data.owed--;
          ws.data.s.write(text);
        });
      },
      close(ws, code, reason) {
        if ((code !== 1000 && code !== 1005) || ws.data.owed > 0)
          note(
            `  a connection closed by the window: ${code} ${reason}, ${((Date.now() - ws.data.at) / 1000).toFixed(1)} s old, ${ws.data.owed} answers owed, the last to ${ws.data.asked}`,
          );
        ws.data.s.close();
      },
    },
  });
}
const start = () => {
  server = serve(port);
  port = server.port as number;
};
const stopStore = () => {
  void server?.stop(true);
  server = undefined;
};
const given = new Map<string, string>();
const put = (id: string, v: unknown) => {
  const text = JSON.stringify(v);
  if (given.get(id) === text) return;
  given.set(id, text);
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
// The other machine's projects: some 26, with a hundred values each.
const farPlans = [
  FAR,
  ...Array.from({ length: 25 }, (_, i) => `Far${i + 2}`),
].map((name) => madeUpPlan(name, 42));
/** What both machines' watchers put: everything once, then only that they are there. */
function pass() {
  const { values, log: lines } = desiredState(HERE, [
    { name: DOCK, path: repo },
  ]);
  for (const plan of farPlans) {
    const w = { machine: AWAY, spacedock: plan.project };
    values.set(`spacedocks/${AWAY}.${plan.project}.listing`, {
      name: plan.project,
      path: `/far/away/${plan.project}`,
    });
    for (const c of planChanges(w, null, plan))
      if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  }
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  for (const [id, v] of values) put(id, v);
  for (const [key, v] of lines) store.log(key, v);
  beat();
  note(`the store holds ${given.size} values and ${lines.size} log lines`);
}
function beat() {
  for (const m of [HERE, AWAY])
    put(`fleet/${m}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "x",
      watcher: { lastPassAt: new Date().toISOString() },
    });
}

// Every change of what the window says of its link, for the whole run.
let linkSaid = "";
const listening = setInterval(() => {
  const l = shared()["mp.live"];
  if (!l) return;
  const s = [l.phase, l.error ?? l.fill?.error, l.error && l.cause]
    .filter(Boolean)
    .join(": ");
  if (s === linkSaid) return;
  linkSaid = s;
  note(`  the link: ${s}`);
}, 250);

const joinNow = () => ({
  machine: HERE,
  hub: AWAY,
  host: "127.0.0.1",
  tcpPort: 1,
  wsPort: port,
  joinedAt: new Date().toISOString(),
});

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
let busy: ChildProcess[] = [];
// macOS runs an app that is not in view at its lowest priority (4; one in view has 46, an ordinary program 31), so beside
// ordinary busy programs a hidden window gets no turn at all, which no window in view ever meets. There the busy programs run
// at that same lowest priority: the window has as good a claim as each of them, and a window in view has a better one.
let loading: ReturnType<typeof setInterval> | undefined;
const load = (n: number, again = false) => {
  clearInterval(loading);
  for (const p of busy) p.kill();
  busy = [];
  if (n === 0) return;
  const spin = [
    process.execPath,
    "-e",
    `const e=Date.now()+${LOAD_MS};while(Date.now()<e);`,
  ];
  const [program = "", ...rest] =
    process.platform === "darwin" ? ["taskpolicy", "-b", ...spin] : spin;
  busy = Array.from({ length: Math.min(n, LOAD_MOST) }, () => {
    const p = spawn(program, rest, { stdio: "ignore", windowsHide: true });
    if (p.pid && process.platform !== "darwin")
      try {
        setPriority(p.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {}
    return p;
  });
  if (again) loading = setInterval(() => load(n, true), LOAD_MS + 500);
};
const alive = (pid: number | undefined) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const openings: number[] = [];
/** Opens the window; resolves with when it first answered, which is what a page's time is counted from: the launch is not its own. */
const openWindow = async (n: number) => {
  // The one before may still be on its way out, with the same home.
  for (let i = 0; i < 100 && alive(win?.pid); i++) await sleep(100);
  if (alive(win?.pid))
    note(`  the window before it (${win?.pid}) still runs after 10 s`);
  const from = Date.now();
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t64-${n}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let r = run(["status"]); r.status !== 0; r = run(["status"])) {
    if (Date.now() - from > 120_000)
      // What there is to know of a window that does not open (review point f).
      throw new Error(
        `no window ${n} in 120 s: its program (${win.pid ?? "no id"}) ${alive(win.pid) ? "runs" : "is gone"}; status says: ${`${r.stderr}${r.stdout}`.trim().slice(0, 400) || r.error?.message || "nothing"}`,
      );
    await sleep(100);
  }
  openings.push(Date.now() - from);
  return Date.now();
};
async function stop() {
  clearInterval(feeding);
  clearInterval(listening);
  load(0);
  try {
    win?.close();
  } catch {}
  await sleep(1000);
  core?.stop();
  stopStore();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

const ONLY = flag("pages")?.split(",");
const PAGES = (
  [
    ["dashboard", "go:dashboard"],
    ["decisions", "go:decisions"],
    ["tasks", "tasks-page"],
    ["mailbox", "go:mailbox"],
    ["machines", "go:machines"],
    ["plans", "go:artifacts"],
    ["far-plan", `go:project:${AWAY}:${FAR}@plan`],
    ["plan", `go:project:local:${DOCK}@plan`],
    // Its chat panel is open beside it.
    ["overview", `go:project:local:${DOCK}`],
  ] as [string, string][]
).filter(([name]) => !ONLY || ONLY.includes(name));
/** Waits until the window has read all it asks for: some seconds in which it began to read nothing whole. */
const settled = async () => {
  for (let had = -1, still = 0, n = 0; still < 6 && n < 60; n++) {
    const whole = store.asked.filter((x) => x.from === 1).length;
    still = whole === had ? still + 1 : 0;
    had = whole;
    await awake(1000);
  }
};
const pictures = async (prefix: string) => {
  for (const [name, to] of PAGES) {
    go(to);
    await frames(2500);
    shot(`${prefix}-${name}`);
  }
  await drawn(prefix);
};
/**
 * That no view was left as it was before a draw the runtime cut off ("This view could not be re-rendered"). The runtime
 * counts by the clock, so on a machine others use too a cut now and then is nothing the window can help: it draws again.
 * A page that was still cut off when the next one was opened was never seen, whatever was drawn after it.
 */
const drawn = async (what: string) => {
  let d = shared()["mp.drawCuts"];
  const from = Date.now();
  // The window says its counts every 5 s. A part still cut off then fails: a repair is not waited for.
  do {
    await frames(5500);
    d = shared()["mp.drawCuts"];
  } while (d === undefined && Date.now() - from < 25_000);
  const n = Object.values((d?.cut ?? {}) as Record<string, number>).reduce(
    (sum, x) => sum + x,
    0,
  );
  const left = (d?.left ?? []) as string[];
  const never = Object.keys((d?.never ?? {}) as Record<string, number>);
  const slowest = Object.entries((d?.slowestMs ?? {}) as Record<string, number>)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map((c) => c.join(" "))
    .join(", ");
  check(
    d !== undefined && left.length === 0 && never.length === 0,
    `${what}: ${n} draws cut off, ${left.length ? `left so: ${left.join(", ")}` : never.length ? `never drawn while open: ${never.join(", ")}` : "every one drawn again"}; the longest took, in ms: ${slowest}`,
  );
};

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(repo);
  start();
  writeJoin(home, joinNow());
  spawnSync("git", ["init", "-q"], { cwd: repo, windowsHide: true });
  spawnSync(
    "git",
    "-c user.name=proof -c user.email=proof@example.invalid commit -q --allow-empty -m init".split(
      " ",
    ),
    { cwd: repo, windowsHide: true },
  );
  fc(["commission", "."]);
  writeMadeUpProject(repo, madeUpPlan(DOCK, ITEMS));
  for (let i = 1; i <= 6; i++)
    fc(["say", "admiral", `T64 chat line ${i}`, "--from", "first-mate"]);
  core = startCore(hc, home);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  pass();
  feeding = setInterval(beat, 5000);

  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir,
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  // The window's fleetctl is this copy's, but for the store's password: a made-up one, after as long as `password.ms` says.
  const standIn = join(tree, "fleetctl.ts");
  writeFileSync(slowPassword, "0");
  writeFileSync(
    standIn,
    `import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const a = process.argv.slice(2);
const say = (s) => appendFileSync(${JSON.stringify(passwordLog)}, \`\${new Date().toISOString().slice(11, 23)} \${s}\\n\`);
if (a.includes("secret") && a.includes("get")) {
  const ms = Number(readFileSync(${JSON.stringify(slowPassword)}, "utf8"));
  say("asked, takes " + ms);
  await Bun.sleep(ms);
  console.log("made-up");
  say("given");
} else
  process.exit(spawnSync(process.execPath, [${JSON.stringify(join(root, "src", "cli.ts"))}, ...a], { stdio: "inherit", windowsHide: true }).status ?? 1);
`,
  );
  writeFileSync(
    join(appHome, "mods", "fleet-view", "fleetctl.json"),
    JSON.stringify({ command: process.execPath, args: [standIn] }),
  );
  note(`the window's files are those of ${srcDir}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": `local:${DOCK}`,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 2000, 1300] }),
  );

  await openWindow(1);
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await until(() => phase() === "live", 90_000, "the window is live");
  await pictures("0-live");
  await sleep(3000); // the pages' caches are saved

  if (STEPS.includes("1") && MINUTES > 0) {
    note(
      `---- 1. ${LOAD} busy programs on ${availableParallelism()} processors, every answer ${LATE} ms late, ${MINUTES} minutes`,
    );
    load(LOAD, true);
    late = LATE;
    const from = Date.now();
    const before = answers;
    const polls = new Set<number>();
    const seen: string[] = [];
    let fewest = Number.POSITIVE_INFINITY;
    const used: { at: number; cpu: number; mb: number }[] = [];
    const look = () => {
      const l = shared()["mp.live"];
      if (!l) return;
      if (l.liveAt) polls.add(l.liveAt);
      fewest = Math.min(fewest, l.keys ?? 0);
      const s = `${l.phase}${l.error ? `: ${l.error}` : ""}`;
      if (seen.at(-1) === s) return;
      seen.push(s);
    };
    // A page every 20 s, drawn as a window in view is: each asks the store at once.
    for (let n = 0; Date.now() - from < MINUTES * 60_000; n++) {
      const [name, to] = PAGES[n % PAGES.length] as [string, string];
      go(to);
      for (const end = Date.now() + 20_000; Date.now() < end; look())
        await frames(1000);
      const round = Math.floor(n / PAGES.length);
      const u = usage();
      if (u) used.push({ at: Date.now(), ...u });
      shot(`1-loaded-${round}-${name}`);
      if (n % PAGES.length === 0)
        note(
          `minute ${((Date.now() - from) / 60_000).toFixed(1)}: load average ${loadavg()[0]?.toFixed(0)}; ${seen.at(-1)}; polls ended well ${polls.size}; the slowest picture ${slowestFrame} ms, the window's lowest priority ${lowest}`,
        );
    }
    check(
      seen.length === 1 && seen[0] === "live",
      `live for ${MINUTES} minutes: ${seen.join(" -> ")}`,
    );
    check(
      polls.size > 1,
      `${answers - before} late answers, ${polls.size} polls ended well meanwhile`,
    );
    check(fewest > 1000, `the values were held: never fewer than ${fewest}`);
    // Its share of a core is said, not checked: each picture taken here is a draw the window would not make by itself.
    const a = used[0];
    const z = used.at(-1);
    if (!a || !z || used.length < 6)
      note("its processor time and memory: too few readings to say");
    else {
      const third = Math.floor(used.length / 3);
      const most = (part: typeof used) => Math.max(...part.map((x) => x.mb));
      const early = most(used.slice(0, third));
      const late3 = most(used.slice(-third));
      note(
        `it used ${(((z.cpu - a.cpu) * 1000) / (z.at - a.at)).toFixed(2)} of a core, with a picture every second`,
      );
      check(
        late3 < early * 1.3,
        `its memory stays flat: at most ${early} MB in the first third, ${late3} MB in the last`,
      );
    }
    await drawn("1. loaded");
    load(0);
    late = 0;
    await until(() => phase() === "live", 90_000, "live");
  }

  if (STEPS.includes("2")) {
    note("---- 2. the store is stopped");
    await settled();
    stopStore();
    go("go:machines"); // a page change asks the store at once
    await until(() => phase() === "down", 60_000, "the window knows it");
    await pictures("2-stopped");
    start();
    await until(() => phase() === "live", 10_000, "started: live again");
    await pictures("2-back");
  }

  if (STEPS.includes("2")) {
    note("---- 2b. an idle window, and the store stopped, silent, or moved");
    const says = () => shared()["mp.live"]?.note as string | null | undefined;
    await until(() => phase() === "live" && !says(), 60_000, "live and idle");
    await sleep(20_000); // nothing is asked
    stopStore();
    await until(() => Boolean(says()), 30_000, "idle: the stop is noticed");
    note(`  it says: ${says()}`);
    await frames(1500);
    shot("2b-idle-stopped");
    start();
    await until(
      () => phase() === "live" && !says(),
      30_000,
      "idle: live again by itself",
    );
    // A store that takes the connection and says nothing more.
    late = 600_000;
    go("go:tasks-page");
    await until(() => Boolean(says()), 20_000, "silent: told");
    note(`  it says: ${says()}`);
    await frames(1500);
    shot("2b-silent");
    late = 0;
    // The store comes back at another address; only join.json says so.
    stopStore();
    port = 0;
    start();
    writeJoin(home, joinNow());
    await until(
      () => phase() === "live" && !says(),
      60_000,
      "moved: found at its new address",
    );
  }

  if (STEPS.includes("4")) {
    note(
      `---- 4. ${RESTARTS} restarts with ${LOAD} busy programs on ${availableParallelism()} processors`,
    );
    for (let i = 1; i <= RESTARTS; i++) {
      // Every other one with no store at all; else its answers are late.
      const away = i % 2 === 0;
      go(`go:project:local:${DOCK}@plan`);
      await frames(6000); // a hidden window draws the plan, and so keeps its rows, only for a picture
      win?.close();
      await sleep(1500);
      late = LATE;
      if (away) stopStore();
      load(LOAD);
      const at = await openWindow(10 + i);
      for (const s of [1, 3, 8, 15, 30]) {
        await frames(s * 1000 - (Date.now() - at));
        const l = shared()["mp.live"];
        const name = `4-restart-${i}-${s}s`;
        shot(name);
        note(
          `${name} (${away ? "no store" : "late store"}) at ${Date.now() - at} ms: ${l?.phase}; ${l?.note ?? "no note"}`,
        );
        // The page's words, or before the copy is in the saved plan's own.
        if (l?.phase !== "live" && s >= 3)
          check(
            /as of|are as of/.test(l?.note ?? ""),
            `${name}: the age is said`,
          );
      }
      await drawn(`4-restart-${i}`);
      const seen = (
        (shared()["mp.planSeen"] ?? []) as {
          what: string;
          at: number;
          ms?: number;
        }[]
      ).filter((x) => x.at >= at - 10_000);
      // Since the window's own script began, which the window says itself.
      const ms = (x: { at: number; ms?: number }) => x.ms ?? x.at - at;
      const first = seen.find((x) => x.what !== "none");
      check(
        first !== undefined &&
          ms(first) < 1000 &&
          !seen.some((x) => x.what === "none" && x.at > first.at),
        `4-restart-${i}: the plan is there within 1 s and stays: ${seen.map((x) => `${x.what} at ${ms(x)} ms`).join(", ")}`,
      );
      if (away) start();
      late = 0;
      await until(() => phase() === "live", 90_000, `restart ${i}: live`);
    }
    load(0);
  }

  if (STEPS.includes("3")) {
    note(
      `---- 3. ${LOAD} busy programs (load average ${loadavg()[0]?.toFixed(0)} before them), the window again, answers late`,
    );
    const reopen = async (n: number, name: string) => {
      // Closed on the project's Plan tab, whose chat is beside it: that is what the next window opens with.
      go(`go:project:local:${DOCK}@plan`);
      await sleep(6000);
      win?.close();
      await sleep(1500);
      load(LOAD);
      const at = await openWindow(n);
      for (const ms of [0, 1500, 3000]) {
        await frames(ms - (Date.now() - at));
        note(`picture ${Date.now() - at} ms after the start; ${phase()}`);
        shot(`${name}-plan-${ms}`);
      }
      go("go:artifacts");
      await frames(2500);
      shot(`${name}-plans`);
      note(`trace:\n${(shared()["mp.copyTrace"] ?? []).join("\n")}`);
      await drawn(name);
    };
    late = LATE;
    await reopen(2, "3-late");
    late = 0;
    await until(() => phase() === "live", 90_000, "live");
    note("---- 3. the window again, no store");
    stopStore();
    await reopen(3, "3-none");
    note(
      "---- 3. the window again, its password slower than the 30 s it waits",
    );
    start();
    writeFileSync(slowPassword, "40000");
    const said = new Set<string>();
    const hear = setInterval(() => {
      const l = shared()["mp.live"];
      if (l?.error) said.add(l.error);
    }, 200);
    await reopen(4, "3-slow-password");
    writeFileSync(slowPassword, "0");
    await until(
      () => phase() === "live",
      90_000,
      "live once the password came",
    );
    clearInterval(hear);
    note(`the password:\n${readFileSync(passwordLog, "utf8").trim()}`);
    check(
      ![...said].some((x) => /no live store password/.test(x)),
      `it never said there is no password: ${[...said].join(" | ") || "no error at all"}`,
    );
    load(0);
  }
  if (STEPS.includes("5")) {
    note("---- 5. the look switched, once and twice within a second");
    late = 0;
    const LOOKS = ["fleet-view-lcars", "fleet-view"];
    const WHERE = [
      "go:tasks-page",
      `go:project:local:${DOCK}@plan`,
      "go:decisions",
      "go:artifacts",
      `go:project:local:${DOCK}@overview`,
    ];
    let look = 0;
    let read = 0;
    let tried = 0;
    let slowest = 0;
    const flip = () =>
      run(["do", "layout.switch", "--name", LOOKS[look++ % 2] as string]);
    // The page that was made by the last switch says whether it still waits (workspace.js, "mp.pageWait").
    const reads = async (name: string, from: number, young = false) => {
      tried++;
      const w = () =>
        shared()["mp.pageWait"] as
          | { wait: string | null; at: number }
          | undefined;
      while (
        Date.now() - from < 15_000 &&
        !(w() && (w()?.at ?? 0) >= from && !w()?.wait)
      )
        await frames(300);
      const l = w();
      const ok = l !== undefined && l.at >= from && !l.wait;
      if (ok) {
        read++;
        slowest = Math.max(slowest, l.at - from);
      }
      note(
        `${ok ? "reads" : "STUCK"} ${name}: ${JSON.stringify(l)} ${l ? l.at - from : "-"} ms after the switch`,
      );
      shot(name);
      // The side panel and the bar read again after a switch: every fifth is pictured again 3 s after it.
      if (tried % 5 === 1) {
        await frames(Math.max(300, 3000 - (Date.now() - from)));
        shot(`${name}-3s`);
        const l = shared()["mp.live"];
        if (!young)
          check(
            l?.phase === "live" && !l.note,
            `${name}: 3 s after the switch the bar says the link is ${l?.phase}${l?.note ? ` (${l.note})` : ""}`,
          );
      }
      // A window that has not been live yet says so: it must be live as soon as one with no switch, 10 s at most.
      if (young)
        await until(
          () => phase() === "live",
          10_000,
          `: live after a switch in its first seconds`,
        );
    };
    for (let i = 0; i < 20; i++) {
      go(WHERE[i % WHERE.length] as string);
      await sleep(800);
      // The clock is read before the last switch: what it draws may be there before the command returns.
      let from = Date.now();
      flip();
      if (i % 2) {
        await sleep(700);
        from = Date.now();
        flip();
      }
      await reads(`5-look-${i + 1}-${i % 2 ? "double" : "single"}`, from);
    }
    for (const n of [8, 9]) {
      win?.close();
      await sleep(1500);
      await openWindow(n);
      await sleep(500);
      flip();
      await sleep(700);
      const from = Date.now();
      flip();
      await reads(`5-look-at-start-${n - 7}`, from, true);
    }
    // Before the fix the link too stayed on "reading the live store" after a switch, in every window.
    const after = Date.now();
    await until(
      () => (shared()["mp.live"]?.liveAt ?? 0) > after - 1000,
      10_000,
      "the store has answered after the switches",
    );
    check(
      read === tried,
      `the page reads after ${read} of ${tried} switches of the look, the slowest ${slowest} ms after it`,
    );
  }
  if (STEPS.includes("6")) {
    const only = flag("look");
    PAGES.push(
      ["epics", `go:project:local:${DOCK}@epics`],
      ["board", `go:project:local:${DOCK}@tasks`],
      ["activity", `go:project:local:${DOCK}@activity`],
      ["agents", `go:project:local:${DOCK}@agents`],
      ["spend", "go:spend"],
      ["map", "go:map"],
      ["projects", "projects-page"],
    );
    for (const [look, layout] of [
      ["standard", "fleet-view"],
      ["lcars", "fleet-view-lcars"],
    ] as [string, string][]) {
      if (only && only !== look) continue;
      note(`---- 6. every page in the ${look} look, 2000 by 1300`);
      run(["do", "layout.switch", "--name", layout]);
      await until(() => phase() === "live", 30_000, `${look}: connected`);
      await pictures(`6-${look}-connected`);
      late = LATE;
      await pictures(`6-${look}-slow`);
      check(
        phase() === "live",
        `${look}: live while every answer is ${LATE} ms late`,
      );
      late = 0;
      await until(() => phase() === "live", 30_000, `${look}: quick again`);
      stopStore();
      go("go:machines");
      await until(() => phase() === "down", 60_000, `${look}: away, and known`);
      await pictures(`6-${look}-away`);
      start();
      await until(() => phase() === "live", 10_000, `${look}: back`);
      await pictures(`6-${look}-back`);
      const d = shared()["mp.drawCuts"];
      note(
        `the slowest draw of each view and page (ms):\n${Object.entries(
          (d?.slowestMs ?? {}) as Record<string, number>,
        )
          .sort((a, b) => b[1] - a[1])
          .map(([name, ms]) => `  ${ms}\t${name}`)
          .join("\n")}\n  cut off: ${JSON.stringify(d?.cut ?? {})}`,
      );
    }
  }
  note(
    `the window opened ${openings.length} times, in ${openings.map((x) => (x / 1000).toFixed(1)).join(", ")} s`,
  );
  try {
    note(
      `the chat's first lines:\n${readFileSync(join(appHome, "mods/fleet-view/.gen/chat-first.log"), "utf8").trim()}`,
    );
  } catch {}
  const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
  note(`${pictured} pictures looked at for a part that could not be drawn`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  shot("error");
} finally {
  await stop();
  rmSync(join(out, ".frame.png"), { force: true });
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
}
process.exit(failed ? 1 : 0);
