// Task P10.SS1.SH1.T227 window proof: the window stays live for 10 minutes (`--minutes N`) with the processor loaded
// (one busy process for every two cores) while the store's answers come 15 s late every other page change
// (`docker pause`). Everything is made up: a throwaway nats-server on 127.0.0.1 filled with generated values (about
// 17,000 keys), a fleet home of its own with no secrets.json, and a password of the proof's own, handed to the
// throwaway window's installed copy of the mod. Nothing of the real fleet home, keychain or live store is read.
// The window is the real herdr-app, hidden and off screen (dev/proof-window.ts).
//   bun dev/t227-slow-machine-window.ts <out folder> [--minutes N] [--measure]
// `--measure`: one busy process per core and no freezes; reports the time between one read from the store and the next.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { cpus, loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t227-shots");
const measure = process.argv.includes("--measure");
mkdirSync(out, { recursive: true });
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";
process.env.FLEETCTL_NO_SECRET_SYNC = "1";

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { renderUsersConf } = await import("../src/livestore-users.ts");
const { connectNats, ensureBucket, kvPut } = await import(
  "../src/livestore-nats.ts"
);

if (process.platform !== "darwin")
  throw new Error("run this on the Mac (Docker is there)");
const hc = spawnSync("sh", ["-c", "command -v hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const conf = resolve(
  import.meta.dir,
  "..",
  "containers",
  "live-store",
  "nats.conf",
);
const MACHINE = "t227-proof-machine";
const PROJECT = "Proof0";

const log: string[] = [];
const fails: string[] = [];
const t0 = Date.now();
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};
const check = (ok: boolean, what: string) => {
  note(`${ok ? "PASS" : "FAIL"}: ${what}`);
  if (!ok) fails.push(what);
};
const docker = (a: string[]) => {
  const r = spawnSync("docker", a, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`docker ${a[0]}: ${r.stderr}`);
  return r.stdout;
};
const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const tree = mkdtempSync(join(tmpdir(), "fc-t227-"));
const home = join(tree, "home");
const users = join(tree, "users");
for (const d of [join(home, "live-store"), users])
  mkdirSync(d, { recursive: true });
const appHome = mkdtempSync(join(tmpdir(), "fh-t227-"));
const windowPw = `made-up-window-${crypto.randomUUID()}`;
const feedPw = `made-up-feed-${crypto.randomUUID()}`;
const hash = (p: string) =>
  Bun.password.hash(p, { algorithm: "bcrypt", cost: 6 });
writeFileSync(
  join(users, "users.conf"),
  renderUsersConf([
    {
      machine: MACHINE,
      feedHash: await hash(feedPw),
      windowHash: await hash(windowPw),
    },
  ]),
);
const tcp = await freePort();
const wsp = await freePort();
const name = `fleet-live-store-t227-proof-${tcp}`;
writeFileSync(
  join(home, "live-store", "join.json"),
  JSON.stringify({
    machine: MACHINE,
    hub: "local",
    host: "127.0.0.1",
    tcpPort: tcp,
    wsPort: wsp,
    joinedAt: new Date().toISOString(),
  }),
);

/** Generated values, about as many as the real store holds. */
async function fill() {
  let feed: Awaited<ReturnType<typeof connectNats>> | undefined;
  for (let i = 0; i < 100 && !feed; i++)
    feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
      user: `${MACHINE}-feed`,
      pass: feedPw,
    }).catch(async () => {
      await sleep(200);
      return undefined;
    });
  if (!feed) throw new Error("the throwaway store did not start");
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
    await ensureBucket(feed, b);
  const pad = (n: number) => "x".repeat(n);
  const puts: [string, string, unknown][] = [
    ["fleet", `${MACHINE}._.machine`, { reachable: true, name: MACHINE }],
    ["fleet", `${MACHINE}._.joined`, { machine: MACHINE }],
  ];
  const sds = 30;
  for (let s = 0; s < sds; s++) {
    puts.push([
      "spacedocks",
      `${MACHINE}.Proof${s}.listing`,
      { name: `Proof${s}`, path: `/proof/${s}`, remote: "" },
    ]);
    puts.push([
      "tasks",
      `${MACHINE}.Proof${s}.plan`,
      { title: `Made-up plan ${s}` },
    ]);
  }
  for (let i = 0; i < 1640; i++)
    puts.push([
      "agents",
      `${MACHINE}.Proof${i % sds}.a${i}`,
      { id: `a${i}`, state: "done", note: pad(760) },
    ]);
  for (let i = 0; i < 3000; i++)
    puts.push([
      "decisions",
      `${MACHINE}.Proof${i % sds}.P1.T${i}.D1`,
      {
        kind: "hold",
        id: `P1.T${i}.D1`,
        state: "answered",
        answer: "Yes",
        prompt: pad(900),
      },
    ]);
  for (let i = 0; i < 12000; i++)
    puts.push([
      "tasks",
      `${MACHINE}.Proof${i % sds}.P1.SS1.SH1.T${i}`,
      {
        id: `P1.SS1.SH1.T${i}`,
        level: "task",
        title: `Made-up task ${i}`,
        status: i % 3 ? "done" : "backlog",
        body: pad(700),
      },
    ]);
  for (let i = 0; i < puts.length; i += 400)
    await Promise.all(
      puts
        .slice(i, i + 400)
        .map(([b, key, v]) => kvPut(feed, b, key, JSON.stringify(v))),
    );
  feed.close();
  note(`store filled with ${puts.length} generated values`);
}

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shared = (key: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[key];
  } catch {
    return undefined;
  }
};
const live = ():
  | { phase?: string; keys?: number; fill?: { okAt?: number } }
  | undefined => shared("mp.live");

const PAGES: [string, string][] = [
  ["chat", `fleet-view.go:project:${PROJECT}`],
  ["projects", "fleet-view.projects-page"],
  ["tasks", "fleet-view.tasks-page"],
  ["dashboard", "fleet-view.dashboard"],
  ["plans", "fleet-view.go:artifacts"],
];

/** The busy processes that load the CPU; ours alone, ended by their handles. */
let busy: ReturnType<typeof spawn>[] = [];
const unload = () => {
  for (const c of busy) c.kill("SIGKILL");
  busy = [];
};

/** Ends everything this run started and deletes its folders, also when the run is stopped from outside. */
function clear() {
  unload();
  try {
    kid?.close();
  } catch {}
  core?.stop();
  kid = undefined;
  core = undefined;
  spawnSync("docker", ["rm", "-f", name]);
  rmSync(tree, { recursive: true, force: true });
  rmSync(appHome, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    clear();
    process.exit(1);
  });

/** A picture of each page. Showing the page again drives its timers: an off-screen window idles otherwise. */
async function pages(round: string, settle = 6000) {
  for (const [page, cmd] of PAGES) {
    for (let waited = 0; waited < settle; waited += 2000) {
      run(["do", cmd]);
      await sleep(2000);
    }
    const f = join(out, `${round}-${page}.png`);
    const r = run(["shot", f]);
    note(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
  }
  note(`${round}: window ${live()?.phase}, ${live()?.keys} values`);
}

/** The window left open under load; every page in turn, its phase read each second. */
async function soak(minutes: number) {
  const n = measure ? cpus().length : Math.ceil(cpus().length / 2);
  busy = Array.from({ length: n }, () => spawn("yes", [], { stdio: "ignore" }));
  const start = Date.now();
  const seen = new Map<string, number>();
  const answered = new Set<number>();
  let samples = 0;
  let fewest = Number.POSITIVE_INFINITY;
  let step = 0;
  let pictured = -5;
  let late = 0;
  while (Date.now() - start < minutes * 60_000) {
    // Every other page is opened with the store frozen for 15 s: the poll that the page change asks for gets its
    // answers that late.
    const freeze = !measure && step % 2 === 1;
    const [page, cmd] = PAGES[step++ % PAGES.length] as [string, string];
    if (freeze) docker(["pause", name]);
    run(["do", cmd]);
    for (let i = 0; i < 20; i++) {
      if (freeze && i === 15) {
        docker(["unpause", name]);
        late++;
      }
      const s = live();
      samples++;
      seen.set(String(s?.phase), (seen.get(String(s?.phase)) ?? 0) + 1);
      fewest = Math.min(fewest, s?.keys ?? 0);
      if (s?.fill?.okAt) answered.add(s.fill.okAt);
      await sleep(1000);
    }
    const at = Math.floor((Date.now() - start) / 60_000);
    if (at >= pictured + 5) {
      pictured = at;
      note(`load ${loadavg()[0]?.toFixed(0)} at minute ${at}`);
      await pages(`soak-${at}m`, 8000);
    } else note(`minute ${at} ${page}: ${live()?.phase}, ${live()?.keys}`);
  }
  unload();
  if (measure)
    note(
      `gaps between reads (ms): ${JSON.stringify(shared("t227.gaps") ?? null)}`,
    );
  const counts = [...seen].map(([p, c]) => `${p} ${c}`).join(", ");
  note(`soak: ${samples} samples; ${counts}; fewest values ${fewest}`);
  note(`soak: ${late} freezes of 15 s; ${answered.size} good polls seen`);
  check(answered.size > 1, `${minutes} min under load: polls kept succeeding`);
  check(!seen.has("down"), `${minutes} min under load: never "down"`);
  check(fewest > 100, `${minutes} min under load: values held throughout`);
}

/** Changes a file of the throwaway window's installed copy of the mod (never the repo's). */
function patch(file: string, mark: string, to: string, extra = "") {
  const path = join(appHome, "mods", "fleet-view", file);
  if (!realpathSync(path).startsWith(realpathSync(appHome)))
    throw new Error(`${path} is not the throwaway copy`);
  const src = readFileSync(path, "utf8");
  if (!src.includes(mark)) throw new Error(`${file} has changed: ${mark}`);
  writeFileSync(path, `${src.replace(mark, to)}${extra}`);
}

/** `--measure`: the installed livestore.js records the time between one read from the store and the next. */
function timeTheReads() {
  patch(
    "livestore.js",
    "rx++;\n          heard = now();",
    "rx++;\n          gap(now() - heard); heard = now();",
    `
import { setShared as tell } from "herdr";
const GAPS = { n: 0, max: 0, over1: 0, over2: 0, over5: 0, over10: 0, over15: 0, top: [], told: 0 };
function gap(ms) {
  GAPS.n++;
  GAPS.max = Math.max(GAPS.max, ms);
  for (const s of [1, 2, 5, 10, 15]) if (ms > s * 1000) GAPS["over" + s]++;
  GAPS.top = [...GAPS.top, ms].sort((a, b) => b - a).slice(0, 10);
  if (Date.now() - GAPS.told > 500) { GAPS.told = Date.now(); tell("t227.gaps", { ...GAPS }); }
}
`,
  );
}

async function openWindow() {
  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  patch(
    "livestart.js",
    "password: () => readSecretValue(SECRET_WINDOW),",
    `password: () => Promise.resolve({ ok: true, value: "${windowPw}" }),`,
  );
  if (measure) timeTheReads();
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t227-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
}

try {
  docker([
    "run",
    "-d",
    "--name",
    name,
    "-p",
    `127.0.0.1:${tcp}:4222`,
    "-p",
    `127.0.0.1:${wsp}:8080`,
    "-v",
    `${conf}:/etc/nats/nats.conf:ro`,
    "-v",
    `${users}:/etc/nats/users:ro`,
    "nats:2.15.4-alpine",
    "--config",
    "/etc/nats/nats.conf",
  ]);
  await fill();
  await openWindow();
  const s = Date.now();
  while (live()?.phase !== "live" && Date.now() - s < 120_000) await sleep(250);
  check(
    live()?.phase === "live",
    `first start: the window read the store (${Date.now() - s} ms)`,
  );
  await pages("1-live", 8000);
  const at = process.argv.indexOf("--minutes");
  await soak(at < 0 ? 10 : Number(process.argv[at + 1]));
} finally {
  clear();
  note(fails.length ? `FAILED: ${fails.join(" | ")}` : "ALL PASSED");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
}
