// Task P30.SS1.SH1.T64 proof: the real Herdr window, hidden, whose live store stops, comes back or answers 15 s late. It has
// a Herdr home, a fleet home, a herdr-core and a spacedock of its own, and a store in this program's memory on 127.0.0.1
// (test/fake-live-store.ts over a web socket), so the owner's window, core, records and store are never touched.
//   1. Only with `--minutes` (task P10.SS1.SH1.T227): every processor is busy and every answer 15 s late: it stays live.
//   2. The store is stopped: every page and the chat keep their values with their time. It is started: live in seconds.
//   3. The window is opened again, with late answers and then with no store: the chat and Plans show at once.
//   bun dev/p30-t64-slow-store-window.ts <out folder> [--minutes <n>] [--late 15000] [--load <busy programs>] [--src <another copy's src folder>]
// `--src` runs the same steps on another build's window, for example main's, to see what they find there.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { planChanges } from "../src/livestore-keys.ts";
import { desiredState } from "../src/livestore-rebuild.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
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
const LOAD = Number(flag("load") ?? availableParallelism());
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
const go = (to: string) => run(["do", `fleet-view.${to}`]);
const shot = (name: string) => {
  const r = run(["shot", join(out, `${name}.png`)]);
  if (r.status !== 0) check(false, `picture ${name}: ${r.stderr}`);
};
// A window hidden on a Mac draws a frame only when a picture is taken, so a page's first picture is its first draw, from
// before anything it asked for came in. Frames nobody keeps, 250 ms apart, stand for the ones a window in view draws.
const frames = async (ms: number) => {
  for (const to = Date.now() + ms; Date.now() < to; await sleep(250))
    run(["shot", join(out, ".frame.png")]);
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
  while (!f() && Date.now() - from < ms) await sleep(50);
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
  return Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
    hostname: "127.0.0.1",
    port: at,
    fetch(req, srv) {
      if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
      return new Response("a store for a proof", { status: 400 });
    },
    websocket: {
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
        const text = typeof m === "string" ? m : new TextDecoder().decode(m);
        // The answer to a request comes `late` ms after it, as from a store or a window that is slow to get its turn.
        if (!/^(PING|PUB)/.test(text)) return void ws.data.s.write(text);
        answers++;
        void sleep(late).then(() => ws.data.s.write(text));
      },
      close(ws) {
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
const farPlan = {
  items: [
    { id: "P1", title: "The far Planet", level: "epic", parent: null },
    { id: "P1.SS1", title: "A station", level: "feature", parent: "P1" },
    { id: "P1.SS1.SH1", title: "A ship", level: "sprint", parent: "P1.SS1" },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `P1.SS1.SH1.T${i + 1}`,
      title: `Far task ${i + 1}`,
      level: "task",
      parent: "P1.SS1.SH1",
      status: i < 5 ? "done" : "backlog",
    })),
  ],
};
/** One pass of both machines' watchers. */
function pass() {
  const { values, log: lines } = desiredState(HERE, [
    { name: DOCK, path: repo },
  ]);
  values.set(`spacedocks/${AWAY}.${FAR}.listing`, {
    name: FAR,
    path: "/far/away",
  });
  for (const c of planChanges(
    { machine: AWAY, spacedock: FAR },
    null,
    // biome-ignore lint/suspicious/noExplicitAny: a plan as short as the page needs
    farPlan as any,
  ))
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  for (const m of [HERE, AWAY])
    values.set(`fleet/${m}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "x",
      watcher: { lastPassAt: new Date().toISOString() },
    });
  for (const [id, v] of values) put(id, v);
  for (const [key, v] of lines) {
    if (given.has(`log/${key}`)) continue;
    given.set(`log/${key}`, "");
    store.log(key, v);
  }
}

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
let busy: ChildProcess[] = [];
const load = (on: boolean) => {
  for (const p of busy) p.kill();
  busy = on
    ? Array.from({ length: LOAD }, () =>
        spawn(
          process.execPath,
          ["-e", "const e=Date.now()+1800000;while(Date.now()<e);"],
          { stdio: "ignore", windowsHide: true },
        ),
      )
    : [];
};
const openWindow = async (n: number) => {
  const from = Date.now();
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t64-${n}-${process.pid}`,
    show: showWindowFlag(),
  });
  while (run(["status"]).status !== 0) {
    if (Date.now() - from > 120_000) throw new Error("no window");
    await sleep(100);
  }
  return from;
};
async function stop() {
  clearInterval(feeding);
  load(false);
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

const PAGES: [string, string][] = [
  ["dashboard", "go:dashboard"],
  ["decisions", "go:decisions"],
  ["tasks", "tasks-page"],
  ["mailbox", "go:mailbox"],
  ["machines", "go:machines"],
  ["plans", "go:artifacts"],
  ["far-plan", `go:project:${AWAY}:${FAR}@plan`],
  ["plan", `go:project:local:${DOCK}@plan`],
];
const pictures = async (prefix: string) => {
  for (const [name, to] of PAGES) {
    go(to);
    await frames(2500);
    shot(`${prefix}-${name}`);
  }
};

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(repo);
  // The name of the window's password, never its value; this program's store asks for none and keeps nothing of it.
  const names = JSON.parse(
    readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
  ) as { name: string }[];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(names.filter((x) => x.name === "livestore-window")),
  );
  start();
  writeJoin(home, {
    machine: HERE,
    hub: AWAY,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: port,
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
  fc(["commission", "."]);
  for (let i = 1; i <= 4; i++)
    fc(["task", "add", "--adhoc", "--desc", `T64 proof task ${i}`]);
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
  feeding = setInterval(pass, 5000);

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
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );

  await openWindow(1);
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await until(() => phase() === "live", 90_000, "the window is live");
  await pictures("0-live");
  await sleep(3000); // the pages' caches are saved

  if (MINUTES > 0) {
    note(
      `---- 1. ${LOAD} busy programs on ${availableParallelism()} processors, every answer ${LATE} ms late, ${MINUTES} minutes`,
    );
    load(true);
    late = LATE;
    const from = Date.now();
    const before = answers;
    const polls = new Set<number>();
    const seen: string[] = [];
    for (let n = 0; Date.now() - from < MINUTES * 60_000; n++) {
      // Another page each minute: each asks the store at once.
      if (n % 60 === 0)
        go((PAGES[(n / 60) % PAGES.length] as string[])[1] ?? "");
      const l = shared()["mp.live"];
      if (l?.liveAt) polls.add(l.liveAt);
      const s = `${l?.phase}${l?.error ? `: ${l.error}` : ""}`;
      if (seen.at(-1) !== s) {
        seen.push(s);
        note(`the link: ${s}`);
      }
      if (n % 120 === 0)
        note(
          `load average ${loadavg()[0]?.toFixed(1)}; ${s}; polls ended well ${polls.size}`,
        );
      await sleep(1000);
    }
    shot("1-loaded");
    check(
      seen.length === 1 && seen[0] === "live",
      `live for ${MINUTES} minutes: ${seen.join(" -> ")}`,
    );
    check(
      polls.size > 1,
      `${answers - before} late answers, ${polls.size} polls ended well meanwhile`,
    );
    load(false);
    late = 0;
  }

  note("---- 2. the store is stopped");
  stopStore();
  go("go:machines"); // a page change asks the store at once
  await until(() => phase() === "down", 60_000, "the window knows it");
  await pictures("2-stopped");
  start();
  await until(() => phase() === "live", 10_000, "started: live again");
  await pictures("2-back");

  note("---- 3. the window again, answers late");
  const reopen = async (n: number, name: string) => {
    // Closed on the project's Plan tab, whose chat is beside it: that is what the next window opens with.
    go(`go:project:local:${DOCK}@plan`);
    await sleep(6000);
    win?.close();
    await sleep(1500);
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
  };
  late = LATE;
  await reopen(2, "3-late");
  late = 0;
  await until(() => phase() === "live", 90_000, "live");
  note("---- 3. the window again, no store");
  stopStore();
  await reopen(3, "3-none");
  try {
    note(
      `the chat's first lines:\n${readFileSync(join(appHome, "mods/fleet-view/.gen/chat-first.log"), "utf8").trim()}`,
    );
  } catch {}
  const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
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
