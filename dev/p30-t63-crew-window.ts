// Task P30.SS1.SH1.T63 proof: the real Herdr window, hidden, on a throwaway fleet of two machines: a Herdr home, a fleet
// home, a private herdr-core, a second one that plays another machine and is really connected, and a store in this program's
// memory. Both machines have made-up names (lighthouse, anchorage): the pictures are public.
// The agents are real processes that do nothing (`sleep`), started in the two cores with the labels a dispatch gives.
//   1. Agents work on both machines, one is idle on a blocked Task, one asks a question, one sleeps, one ended: every place says `fleetctl agent ls`'s
//      number of working and of running agents, and the running ones are the agent processes there are.
//   2. One starts and one ends: how long until the window says so, against 10 s.
//   3. anchorage is cut off: no place counts its agents, and each that ran there is named, the ones in no project yet too.
// Each step has pictures of the pages. What the window says is read from its status bar's and pages' own shared values, and
// the pictures are looked at by a person.
//   bun dev/p30-t63-crew-window.ts <out folder> <fleet-view | fleet-view-lcars>
// Both looks at the same time: run it twice, each with its own folder.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { nameToken } from "../src/livestore-keys.ts";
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

const out = resolve(process.argv[2] ?? "t63-shots");
const look = process.argv[3] ?? "fleet-view";
const opened = process.argv.includes("--open");
/** `--repo <folder>`: the window of another checkout, for pictures of how it was before (its checks then fail). */
const repoAt = process.argv.indexOf("--repo");
const from0 = repoAt > 0 ? process.argv[repoAt + 1] : undefined;
mkdirSync(out, { recursive: true });
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const tree = mkdtempSync(join(tmpdir(), "fc-t63-"));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
let user = join(tree, "user");
const cut = join(tree, "cut");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const hcRun = (a: string[], e = env) =>
  spawnSync(hc, a, { env: e, encoding: "utf8", timeout: 60_000 });
// biome-ignore lint/suspicious/noExplicitAny: the window's shared values
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const go = (page: string) => run(["do", `fleet-view.go:${page}`]);
const shot = (name: string) => run(["shot", join(out, `${name}-${look}.png`)]);

const store = new FakeStore();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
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
      void ws.data.s.write(
        typeof m === "string" ? m : new TextDecoder().decode(m),
      );
    },
    close(ws) {
      ws.data.s.close();
    },
  },
});

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let rog: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
async function stop() {
  clearInterval(feeding);
  try {
    win?.close();
  } catch {}
  await sleep(500);
  core?.stop();
  rog?.stop();
  void server.stop(true);
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

/**
 * An agent: a real process in a core, with a dispatch's labels, that says "working" the way a harness does (OSC 7501).
 * `mark` names the process for `ps`.
 */
const mark = `t63mark${process.pid}`;
function agent(
  c: { env: Record<string, string | undefined> },
  name: string,
  task: string | null,
  role = "commander",
  state = "working",
): string {
  const labels = {
    "fleet.class": "claude-code",
    "fleet.role": role,
    "fleet.model": "claude-opus-5-6",
    ...(task ? { "fleet.task": task, "fleet.spacedock": "FleetCommand" } : {}),
  };
  const r = hcRun(
    [
      "run",
      "--bg",
      "--json",
      "--no-parent",
      "--name",
      name,
      ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
      "--",
      "/bin/sh",
      "-c",
      `printf '\\033]7501;state=${state}\\007'; sleep 900; : ${mark}`,
    ],
    c.env,
  );
  if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}${r.stdout}`);
  return name;
}
const ls = () => {
  const r = spawnSync(
    process.execPath,
    [resolve(import.meta.dir, "..", "src", "cli.ts"), "agent", "ls", "--json"],
    { env, encoding: "utf8", timeout: 30_000 },
  );
  const j = JSON.parse(r.stdout);
  return (Array.isArray(j) ? j : j.agents) as {
    name: string;
    address: string;
    state: string;
  }[];
};
const working = () => ls().filter((a) => a.state === "working");
/** The agent processes that run on this machine for both cores: what is really there. */
const processes = () =>
  spawnSync("ps", ["-axo", "command"], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((l) => l.includes(mark) && l.startsWith("/bin/sh")).length;

const agentRow = (id: string, over: Record<string, unknown>) => ({
  id,
  task: id,
  name: `cmd-${id.toLowerCase()}`,
  class: "claude-code",
  role: "commander",
  rank: "build",
  at: new Date().toISOString(),
  ...over,
});
const PAGES = [
  "dashboard",
  "map",
  "topology",
  "machines",
  "project:FleetCommand@agents",
  "tasks-page",
  "projects-page",
  "shipslog",
];
/** "go:" takes no name with a hyphen in it; those two pages have a command of their own. */
const show = (page: string) =>
  page.endsWith("-page") ? run(["do", `fleet-view.${page}`]) : go(page);
/** What each page says once it is loaded, with how many work (`w`) and run (`r`) in all, and of the project without the First Mate. */
const LOADED: Record<string, (w: number, r: number) => RegExp[]> = {
  dashboard: (_w, r) => [/Agents working/, new RegExp(`of ${r} running`)],
  // "asleep": the ships are placed. The reader takes 0 for ø or o, and g for q.
  map: (w) => [
    w > 1 ? /asleep/ : /not read since/,
    // The header's line, on one line, with the blocked Task that waits on the owner; the ship of that Task says it too.
    new RegExp(
      `${w} working[^\\w\\n]+[1iIl] waiting for orders[^\\w\\n]+[1iIl] Task blocked, waits on you`,
      "i",
    ),
    /^\W*Task blocked,/m, // the reader splits the small text over the picture
    ...(w > 1 ? [/asks a .uestion/] : []),
  ],
  topology: (w) => [new RegExp(`${w} age`), /Fleet topology/],
  machines: (w) => [new RegExp(`${w} agents? working`)],
  "project-agents": (w, r) => [
    new RegExp(`${r - 1} running\\W+(${w - 1} working)?`),
  ],
  "tasks-page": () => [/Running a.ents/, /default model/, /started, its/],
  // Step 3 has one working agent, the First Mate, who is on no Task.
  "projects-page": (w) => [
    /A.. Tasks|0 of 8 d0?o?ne/,
    w > 1 ? /1 with a Com/ : /projects: 1 waiting/,
  ],
  shipslog: () => [/newest first/, /The stones are ordered/],
  // The page beside it is cmd-p1.ss1.sh1.t1's: while it works it names its Task, later it says Ended.
  explorer: (w) => [
    new RegExp(`A.EN.S\\W+${w} wo`, "i"),
    /[iI]n Progress|Ended/,
  ],
};
const reader = join(tree, "read-picture");
/** The words of a picture, read beside the stand-in store: a wait here must not stop the store from answering. */
const words = async (png: string, ms = 20_000) => {
  const p = Bun.spawn([reader, png], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: ms,
  });
  return (await new Response(p.stdout).text())
    .replace(/ø/gi, "0")
    .replace(/aq/g, "ag");
};
/**
 * A picture of each page, taken again until the page has loaded and says these numbers: a busy computer cuts a page's first
 * read off, and the page then tries again a minute later.
 */
const pictures = async (
  step: string,
  w: number,
  r: number,
  pages: string[] = [...PAGES, "explorer"],
) => {
  const nameOf = (page: string) => page.replace(/^project:.*@/, "project-");
  let left = pages;
  const from = Date.now();
  for (let round = 0; left.length > 0 && Date.now() - from < 45_000; round++) {
    const again: string[] = [];
    for (const page of left) {
      // The Agents explorer, beside an agent's page.
      if (page === "explorer") run(["do", "fleet-view.click-agents"]);
      else show(page);
      await sleep(round ? 2500 : 1300);
      const name = nameOf(page);
      // A hidden window acts on a page change when it is drawn: once to let its panels slide, then the picture.
      shot(`${step}-${name}`);
      await sleep(700);
      shot(`${step}-${name}`);
      const text = await words(join(out, `${step}-${name}-${look}.png`));
      const want = [
        ...(LOADED[name]?.(w, r) ?? []),
        new RegExp(`${r} agents`), // the status bar
        new RegExp(`${w} worki`),
        // The status bar again: the idle one; the one at a question is not among them.
        /[1iIl] waiting for orde/, // cut off on the Dashboard's tile, where the reader misses the bar's orange text
        ...(look.endsWith("lcars") ? [new RegExp(`CREW 0${w} WORKING`)] : []),
      ];
      const bad = [
        ...want.filter((x) => !x.test(text)).map(String),
        ...(/Loading|Hailing|not answering|could not be re|Reading fleetctl|Reading the|Updated to/.test(
          text,
        )
          ? ["still loading, or a notice"]
          : []),
        // A text squeezed to a letter or two per line.
        ...(/(?:^[A-Za-z]{1,2}\n){4}/m.test(text) ? ["a squeezed text"] : []),
        // The chat panel slides open: while it is narrow its first line breaks after two words.
        ...(/^Write to$/m.test(text) ? ["the chat panel still opens"] : []),
        ...(text
          .toLowerCase()
          .includes(hostname().replace(/\..*/, "").toLowerCase())
          ? ["this computer's real name"]
          : []),
      ];
      if (!bad.length) continue;
      again.push(page);
      // No text at all: what the app itself says, as its window may be gone or not answering.
      if (!text.trim()) {
        const a = run(["status"]);
        note(
          `   the app: status ${a.status} ${a.signal ?? ""} ${(a.stderr || a.stdout).trim().slice(0, 200)}; its process ${win?.pid} ${spawnSync("ps", ["-o", "state=,etime=", "-p", String(win?.pid ?? 0)], { encoding: "utf8" }).stdout.trim() || "is gone"}`,
        );
      }
      note(`   ${step} ${name}, round ${round + 1}: not yet ${bad.join(" ")}`);
    }
    left = again;
  }
  check(
    left.length === 0,
    `step ${step}: ${pages.length} pictures loaded, each says ${w} working of ${r}${left.length ? `; not: ${left.join(", ")}` : ""}`,
  );
};
const HERE = nameToken("lighthouse");
const THERE = "anchorage";
/** A private core that calls itself `name`: it takes its name from its own file when it starts. */
function namedCore(folder: string, name: string) {
  const c = startCore(hc, folder);
  hcRun(["server", "stop"], { ...process.env, ...c.env });
  const root = join(c.env.XDG_STATE_HOME as string, "herdr-core");
  const file = readdirSync(root)
    .map((d) => join(root, d, "core.json"))
    .find((f) => existsSync(f));
  if (file === undefined) throw new Error(`no core.json under ${root}`);
  const was = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...was, name }));
  const r = hcRun(["server", "start"], { ...process.env, ...c.env });
  if (r.status !== 0) throw new Error(`core ${name}: ${r.stderr}`);
  return c;
}

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  core = namedCore(home, "lighthouse");
  await sleep(5); // the session's name has the time in it
  rog = namedCore(join(tree, "second-home"), THERE);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  (await connectHc({ env })).close(); // it answers

  const via = join(tree, "to-second.sh");
  writeFileSync(
    via,
    `#!/bin/sh\n[ -f '${cut}' ] && exit 255\nunset HC_SOCKET HC_TERMINAL_SOCKET\nexport XDG_STATE_HOME='${rog.env.XDG_STATE_HOME}' HC_SESSION='${rog.env.HC_SESSION}'\nexec sh -c "$1"\n`,
  );
  chmodSync(via, 0o755);
  const added = hcRun([
    "machine",
    "add",
    "--via",
    via,
    "--name",
    THERE,
    "--session",
    rog.env.HC_SESSION as string,
  ]);
  if (added.status !== 0)
    throw new Error(`machine add: ${added.stderr}${added.stdout}`);

  writeJoin(home, {
    machine: HERE,
    hub: "mac",
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  const pass = () => {
    for (const m of [HERE, THERE])
      store.put("fleet", `${m}._.machine`, {
        reachable: true,
        version: getVersion(),
        os: "x",
        watcher: { lastPassAt: new Date().toISOString() },
      });
  };
  pass();
  feeding = setInterval(pass, 5000);

  const built = spawnSync(
    "swiftc",
    ["-O", join(import.meta.dir, "read-picture.swift"), "-o", reader],
    { encoding: "utf8" },
  );
  if (built.status !== 0)
    throw new Error(
      `the picture reader: ${built.stderr ?? "no swiftc (this proof runs on a Mac)"}`,
    );
  // The first time ever, the system prepares its text model for this program, which can take minutes on a busy Mac.
  const sample = resolve(
    import.meta.dir,
    "../.fleet/shots/P20.SS2.SH1.T2/1-spend-with-gateway.png",
  );
  if (!(await words(sample, 240_000)))
    throw new Error("the picture reader reads nothing");
  const c = core;
  const r = rog;
  agent(c, "first-mate", null, "first-mate");
  const a1 = agent(c, "cmd-p1.ss1.sh1.t1", "P1.SS1.SH1.T1");
  agent(c, "cmd-p1.ss1.sh1.t2", "P1.SS1.SH1.T2", "commander", "idle");
  agent(r, "cmd-p2.ss1.sh1.t1", "P2.SS1.SH1.T1");
  agent(r, "cmd-p2.ss1.sh1.t2", "P2.SS1.SH1.T2");
  // At a question, and in no project's list: the store has no word of it.
  agent(r, "cmd-p2.ss1.sh1.t3", "P2.SS1.SH1.T3", "commander", "blocked");
  // One that really ran and ended, and that the store still says works.
  hcRun(["kill", agent(c, "cmd-p1.ss1.sh1.t7", "P1.SS1.SH1.T7")]);
  const live = { live: { status: "working", at: new Date().toISOString() } };
  // What the two watchers put, with the summaries the window reads for a project that is not open.
  const sums = new Summaries(() => Date.now());
  const put = (bucket: string, key: string, value: unknown) => {
    sums.note(bucket, key, value);
    store.put(bucket, key, value);
  };
  // One small plan, the same on both machines, and a few lines of the log.
  const item = (
    id: string,
    level: string,
    title: string,
    status = "doing",
  ) => ({
    id,
    level,
    title,
    status,
    parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
    after: [],
    priority: "normal",
  });
  const plan = [
    item("P1", "epic", "Harbor works"),
    item("P1.SS1", "feature", "Lights and signals"),
    item("P1.SS1.SH1", "sprint", "Ship 1: the lighthouse"),
    item("P1.SS1.SH1.T1", "task", "Paint the lighthouse"),
    item("P1.SS1.SH1.T2", "task", "Replace the lamp", "blocked"),
    item("P1.SS1.SH1.T7", "task", "Oil the hinges"),
    item("P2", "epic", "Harbor wall"),
    item("P2.SS1", "feature", "Stones and mortar"),
    item("P2.SS1.SH1", "sprint", "Ship 1: the north wall"),
    item("P2.SS1.SH1.T1", "task", "Measure the wall"),
    item("P2.SS1.SH1.T2", "task", "Order the stones"),
    item("P2.SS1.SH1.T3", "task", "Mix the mortar"),
    item("P2.SS1.SH1.T4", "task", "Lay the first row"),
    item("P2.SS1.SH1.T8", "task", "Clear the weeds"),
  ];
  for (const m of [HERE, THERE]) {
    put("spacedocks", `${m}.FleetCommand.listing`, {
      name: "FleetCommand",
      path: join(tree, "repo"),
    });
    put("spacedocks", `${m}.FleetCommand.activity`, { days: {} });
    put("spacedocks", `${m}.FleetCommand.dock`, { landing: [], routes: {} });
    for (const t of plan) put("tasks", `${m}.FleetCommand.${t.id}`, t);
  }
  for (const [i, [m, task, text]] of [
    [HERE, "P1.SS1.SH1.T1", "The first coat is on; the second follows."],
    [THERE, "P2.SS1.SH1.T1", "The north wall is 40 paces long."],
    [THERE, "P2.SS1.SH1.T2", "The stones are ordered."],
  ].entries())
    store.log(`${m}.FleetCommand.line-${i}`, {
      id: `line-${i}`,
      ts: new Date(Date.now() - (9 - i) * 60_000).toISOString(),
      kind: "ship.report",
      from: `cmd-${task}`,
      state: "working",
      task,
      text,
    });
  for (const id of ["P1.SS1.SH1.T1", "P1.SS1.SH1.T2"])
    put("agents", `${HERE}.FleetCommand.${id}`, agentRow(id, live));
  for (const id of ["P2.SS1.SH1.T1", "P2.SS1.SH1.T2"])
    put("agents", `${THERE}.FleetCommand.${id}`, agentRow(id, live));
  // One that has slept for four days.
  const old = new Date(Date.now() - 4 * 86_400_000).toISOString();
  put(
    "agents",
    `${THERE}.FleetCommand.P2.SS1.SH1.T8`,
    agentRow("P2.SS1.SH1.T8", { asleep: true, sleptAt: old, at: old }),
  );
  put(
    "agents",
    `${HERE}.FleetCommand.P1.SS1.SH1.T7`,
    agentRow("P1.SS1.SH1.T7", live),
  );
  for (const x of sums.changes())
    if (x.op === "put") store.put(x.bucket, x.key, x.value);

  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(from0 ?? join(import.meta.dir, ".."), "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  // The window asks fleetctl for the store's password. Here it gets a made-up word, and neither this computer's secret store
  // nor the owner's home (sessions, limits, spend) is read: the mod's fleetctl is a small script, `security` finds nothing.
  const bin = join(tree, "bin");
  // Under /Users: the mod reads from the home folder which system it runs on.
  user = resolve(import.meta.dir, "..", ".scratch", `t63-home-${process.pid}`);
  mkdirSync(bin);
  mkdirSync(user, { recursive: true });
  const cli = [
    process.execPath,
    resolve(from0 ?? join(import.meta.dir, ".."), "src", "cli.ts"),
  ];
  writeFileSync(
    join(bin, "fleetctl"),
    `#!/bin/sh\ncase "$*" in *"secret get"*) echo made-up; exit 0;; esac\n${cli.map((x) => `'${x}'`).join(" ")} "$@"\n`,
  );
  writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 44\n");
  // A machine reached through a command counts as a test container on Projects; this one plays a machine of its own.
  writeFileSync(
    join(bin, "hc"),
    `#!/bin/sh\ncase "$1 $2" in "machine ls") "${hc}" "$@" | sed 's/"via":true/"via":false/g';; *) exec "${hc}" "$@";; esac\n`,
  );
  for (const f of ["fleetctl", "security", "hc"])
    chmodSync(join(bin, f), 0o755);
  for (const mod of readdirSync(join(appHome, "mods"))) {
    const f = join(appHome, "mods", mod, "fleetctl.json");
    if (existsSync(f))
      writeFileSync(
        f,
        JSON.stringify({ command: join(bin, "fleetctl"), args: [] }),
      );
  }
  env = { ...env, HOME: user, PATH: `${bin}:${process.env.PATH ?? ""}` };
  // No "Updated to" notice over the pictures (Herdr shows it when its version differs from the last run), and no sound.
  const version =
    /\d+\.\d+\.\d+/.exec(run(["--version"]).stdout ?? "")?.[0] ?? "";
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  writeFileSync(
    join(appHome, "settings.json"),
    JSON.stringify({ sounds: { enabled: false } }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: look,
      "mp.explorer": "agents",
      // The explorer open on every page.
      "mp.modeLayout": Object.fromEntries(
        [
          "dash",
          "map",
          "topology",
          "vms",
          "projects",
          "agents",
          "tasks-page",
          "projects-page",
          "shipslog",
        ].map((m) => [m, { left: "open" }]),
      ),
      // `--open`: the Asleep groups opened, for the pictures of since when; closed is how they start.
      "mp.lcarsAsleep": opened,
      ...(opened ? { "mp.treeOpen": ["agp:*asleep"] } : {}),
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t63-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(250);
  }
  const from = Date.now();
  while (shared()["mp.live"]?.phase !== "live") {
    if (Date.now() - from > 40_000) throw new Error("the window has no store");
    await sleep(200);
  }
  /** The number of agents at work the window's own crew has (shared "mp.crew"), and how long until it is `n`. */
  const says = async (n: number, what: string, ms = 10_000) => {
    const at = Date.now();
    while (shared()["mp.crew"]?.working !== n) {
      if (Date.now() - at > ms) {
        check(false, `${what}: ${JSON.stringify(shared()["mp.crew"])}`);
        return;
      }
      await sleep(100);
    }
    check(true, `${what} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
  };
  const crewNames = () =>
    [...(shared()["mp.crew"]?.names ?? [])].sort().join(", ");
  const listed = () =>
    working()
      .map((a) => a.name)
      .sort()
      .join(", ");

  const crew = () => shared()["mp.crew"] ?? {};
  /** `agent ls`'s running agents, the window's, and the processes there are: one number, and not that of the working ones. */
  const runs = (n: number) => {
    const all = ls().filter((a) => a.state !== "exited").length;
    check(
      all === n && crew().running === n && processes() === n,
      `${n} run: agent ls ${all}, the window ${crew().running}, processes ${processes()}`,
    );
  };

  note(
    "---- 1. two machines: 4 work, 1 waits for orders on a blocked Task, 1 asks a question, one sleeps, one ended",
  );
  check(working().length === 4, `agent ls says ${working().length} working`);
  await says(4, "the window says 4 working");
  check(crewNames() === listed(), `the same names: ${crewNames()}`);
  runs(6);
  // The window first reads this fleet's own records; the pictures are of what it says then.
  const read = Date.now();
  while (crew().asleep !== 1 && Date.now() - read < 30_000) await sleep(200);
  check(
    crew().asleep === 1,
    `one sleeps; the one that ended, which the store still says works, is not counted with it (${JSON.stringify(crew())})`,
  );
  await pictures("1", 4, 6);

  note("---- 2. one starts, one ends");
  hcRun(["kill", a1]);
  await says(3, "the ended one is gone");
  agent(r, "cmd-p2.ss1.sh1.t4", "P2.SS1.SH1.T4");
  await says(4, "the started one is there");
  check(crewNames() === listed(), `the same names: ${crewNames()}`);
  runs(6);
  await pictures("2", 4, 6, [
    "dashboard",
    "map",
    "project:FleetCommand@agents",
    "tasks-page",
    "explorer",
  ]);

  note("---- 3. anchorage is cut off");
  writeFileSync(cut, "");
  hcRun(["server", "stop"], { ...process.env, ...r.env });
  await says(1, "none of anchorage's agents is counted", 30_000);
  check(crewNames() === listed(), `the same names as agent ls: ${crewNames()}`);
  check(
    crew().running === 2 && crew().unheard === 4,
    `2 run here; the 4 that ran on anchorage are named and not counted (${JSON.stringify(crew())})`,
  );
  await pictures("3", 1, 2);
  note(
    `draws the runtime cut off: ${JSON.stringify(shared()["mp.drawCuts"] ?? null)}`,
  );
  // On a busy computer the app can give this one no answer at all.
  let answer = "";
  for (let i = 0; i < 5 && !answer; i++) {
    if (i) await sleep(1000);
    answer = run(["status"]).stdout.trim();
  }
  // The app itself says it cannot reach the machine that was cut off; nothing else may be wrong.
  const errors = ((JSON.parse(answer).errors ?? []) as string[]).filter(
    (e) => !e.startsWith(`layout ${THERE}: cannot reach`),
  );
  check(
    errors.length === 0,
    `the window reports no error but the cut (${errors.join("; ")})`,
  );
} catch (e) {
  failed++;
  shot("error");
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true });
  rmSync(user, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
