// Task P30.SS2.SH2.T3 proof: how long every page takes to draw with several real Herdr windows open at once over a fleet of the
// real size, and whether any draw is cut off. The windows are hidden (dev/proof-window.ts); the fleet is made up
// (dev/made-up-fleet.ts), its live store is in this program's memory (test/fake-live-store.ts), and the fleet home, the
// herdr-core and each window's home are throwaway folders. Nothing of the owner's is read, sent to or shown.
//
//   bun dev/p30-sh2-t3-draws-window.ts <out folder> [--look standard|lcars] [--windows 3] [--tasks 1158] [--blocked 189]
//       [--pages plan,epics,map] [--dwell <ms a page>] [--load <busy programs>] [--mod <another copy's mods/fleet-view>] [--end]
//
// Every draw is written down, not only the longest: the longest says what a busy machine did to one draw, the middle one what the
// page costs. The machine's load is logged beside them. Both plan trees have all their branches open, the most rows they make.
//   --mod   measures another build with this same script (main's, for the times before)
//   --end   each page is also drawn scrolled to its middle and to its end, and pictured there
//   --at 10 with --charts: the seconds pictured (1,3,10, the check's, when not given)
//   --charts <n>  (task P30.SS2.SH2.T5) no pages: <n> times the look is switched away and back, the window is left quiet for
//           10 s and pictured once, as the window check does it. A picture that still says "Reading" fails, and what the
//           Dashboard and its frame did is written to trace-<n>.json.
//   --load  that many busy programs run meanwhile (at most as many as there are processors)
//   --states <n>  (task P31.SS1.SH1.T5) after the pages, a stand-in agent changes its state <n> times with the Agents list open:
//           how long until its row at the left is drawn with the new sign. One that takes over a second fails.
// Exit 1 when a draw was cut off or a page was never drawn.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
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
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { pictureReader } from "./window-check-read.ts";

const flag = (n: string): string | undefined => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
if (process.argv[2] === undefined || process.argv[2].startsWith("--"))
  throw new Error("give an out folder");
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const root = resolve(import.meta.dir, "..");
const look = flag("look") ?? "standard";
const WINDOWS = Number(flag("windows") ?? 3);
const DWELL = Number(flag("dwell") ?? 2500);
const CHARTS = Number(flag("charts") ?? 0);
const LOAD = Math.min(availableParallelism(), Number(flag("load") ?? 0));
const ENDS = process.argv.includes("--end");
const STATES = Number(flag("states") ?? 0);
const AGENT = "stand-in";
const from = resolve(flag("mod") ?? join(root, "mods", "fleet-view"));
const HERE = "pc64";
const AWAY = "mac64";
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

const t0 = Date.now();
const said: string[] = [];
const note = (s: string) => {
  said.push(s);
  console.log(s);
  writeFileSync(join(out, "times.txt"), `${said.join("\n")}\n`);
};
let failed = 0;

const tree = mkdtempSync(join(tmpdir(), "fd3-"));
const home = join(tree, "home");
const repo = join(tree, DOCK);
mkdirSync(join(home, "live-store"), { recursive: true });
mkdirSync(repo);
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;

// ---- the made-up plan: beside its open Ships, many blocked Tasks, as the real one had (189 on 28 Dec)
const plan = madeUpPlan(DOCK, Number(flag("tasks") ?? 1158));
let left = Number(flag("blocked") ?? 189);
for (const x of [...plan.items].reverse()) {
  if (left <= 0) break;
  if (x.level !== "task" || x.status === "doing" || x.status === "review")
    continue;
  x.status = "blocked";
  x.blocked_reason = "Waits for a part that is not here yet";
  delete x.completed;
  left--;
}

// ---- the store, held in this program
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
  for (const m of [HERE, AWAY])
    put(`fleet/${m}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "x",
      watcher: { lastPassAt: new Date().toISOString() },
    });
};
function fill(): void {
  const { values, log } = desiredState(HERE, [{ name: DOCK, path: repo }]);
  for (let i = 1; i <= 26; i++) {
    const name = `Far${i}`;
    values.set(`spacedocks/${AWAY}.${name}.listing`, {
      name,
      path: `/far/away/${name}`,
    });
    for (const c of planChanges(
      { machine: AWAY, spacedock: name },
      null,
      madeUpPlan(name, 42),
    ))
      if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  }
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  // In one go: `put` looks through its whole bucket for the value before it.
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
  for (const [key, v] of log) store.log(key, v);
  beat();
  note(`the store holds ${values.size} values and ${log.size} log lines`);
}

// ---- the build to measure, changed in a copy only: it keeps the time of every draw, opens every branch and scrolls when told
function measured(dir: string): void {
  const change = (file: string, pairs: [string, string][]) => {
    let js = readFileSync(join(dir, file), "utf8");
    for (const [a, b] of pairs) {
      if (js.split(a).length !== 2)
        throw new Error(`${file} has not exactly one: ${a}`);
      js = js.replace(a, () => b);
    }
    writeFileSync(join(dir, file), js);
  };
  change("views.js", [
    [
      "  drawTook(ms);",
      "  drawTook(ms);\n  ((globalThis.__t3 ??= {})[name] ??= []).push(ms);",
    ],
    [
      "slowestMs: { ...DRAWS.slow }",
      "slowestMs: { ...DRAWS.slow }, every: globalThis.__t3 ?? {}, trace: (globalThis.__t5 ?? []).slice(-200)",
    ],
    ["  if (text === DRAWS.said) return;\n", ""],
    [
      "cx.timer.every(5000, () => { sayDraws();",
      "cx.timer.every(1000, () => { sayDraws();",
    ],
  ]);
  // Which piece of a draw takes the time (task P30.SS2.SH2.T5): listed with the views, as "<view>: <piece>". A
  // stopped draw says nothing, so the pieces are those of the draws that ended.
  const from = "const t5 = Date.now();";
  const took = (piece: string) =>
    `((globalThis.__t3 ??= {})[${piece}] ??= []).push(Date.now() - t5);`;
  change("sidebar.js", [
    [
      "const group = this.build(t, v, sec);",
      `${from} const group = this.build(t, v, sec); ${took('"sidebar: build " + sec')}`,
    ],
    [
      "const body = v_flex().pb(T.sp.md).children(rows.map((n) => this.row(t, n)))",
      `const t6 = Date.now(); const made = rows.map((n) => this.row(t, n)); ${took('"sidebar: rows " + sec').replace("t5)", "t6)")}
    const body = v_flex().pb(T.sp.md).children(made)`,
    ],
  ]);
  change("workspace.js", [
    ["    let body;\n", `    let body;\n    ${from}\n`],
    [
      "else body = this.projectView(t, v, cx);\n",
      `else body = this.projectView(t, v, cx);\n    ${took('"view: body " + v.kind + (v.tab ? "/" + v.tab : "")')}\n`,
    ],
  ]);

  // When the stand-in agent's row was first drawn with another sign (--states).
  if (STATES) {
    change("sidebar.js", [
      [
        "K(this).kbList = flat;",
        `K(this).kbList = flat;
    const dot5 = flat.find((x) => x.addr && x.label === "${AGENT}")?.right?.dot, dots5 = (globalThis.__dots ??= []);
    if (dot5 && dots5.at(-1)?.[1] !== dot5) dots5.push([Date.now(), dot5]);`,
      ],
    ]);
    change("views.js", [
      [
        "every: globalThis.__t3 ?? {},",
        "every: globalThis.__t3 ?? {}, dots: globalThis.__dots ?? [],",
      ],
    ]);
  }

  // The Overview's sections and the Projects page's cards, each by itself.
  change("views.js", [
    [
      "  drawTook(ms);",
      "  drawTook(ms);\n  globalThis.__tm = (k, f) => { const a = Date.now(), r = f(); ((globalThis.__t3 ??= {})[k] ??= []).push(Date.now() - a); return r; };",
    ],
  ]);
  const piece = (file: string, code: string, name: string) =>
    change(file, [
      [code, `(globalThis.__tm ?? ((_, f) => f()))("${name}", () => ${code})`],
    ]);
  for (const [code, name] of [
    ['moneyStrip(t, "mp-ov-money", this.rcx)', "overview: money"],
    ["this.kpis(t, p)", "overview: kpis"],
    ["this.todayCard(t, p)", "overview: today"],
    ["agentsSummary(this, t, p)", "overview: agents"],
    ["activitySection(this, t, p)", "overview: activity"],
  ] as const)
    piece("workspace.js", code, name);
  change("projectsview.js", [
    [
      "const cards = cardsNow();",
      'const cards = (globalThis.__tm ?? ((_, f) => f()))("projects: work out", () => cardsNow());',
    ],
  ]);
  piece("projectsview.js", "cardsNear(ws, t, cards.rows)", "projects: cards");

  // What the Dashboard and its frame did, and when (--charts).
  const t5 = (what: string) =>
    `(globalThis.__t5 ??= []).push([Date.now() % 1000000, ${what}]);`;
  if (CHARTS) {
    change("dashboard.js", [
      [
        "  const unread = () => { if",
        `  const unread = () => { ${t5('"unread", S.at, dashUnread(S.projects), SER.days ? SER.of : "no series", SER_RUN.on, host?.places.get("page")?.front ?? "no frame"')} if`,
      ],
      [
        "  host.look(cx);\n  if (host.places",
        `  host.look(cx);\n  ${t5('"draw", host.places.get("page")?.front ?? "no frame"')}\n  if (host.places`,
      ],
    ]);
    change("drawpace.js", [
      [
        "  p.asked = now;\n",
        `  p.asked = now;\n  if (p.frame) ${t5('"frame asked", Boolean(p.copies[i])')}\n`,
      ],
      [
        "  p.asked = 0;\n  if (c.open) {",
        `  p.asked = 0;\n  if (p.frame) ${t5('"frame drawn", c.open ? "cut" : c.ms')}\n  if (c.open) {`,
      ],
      [
        "      const now = host.places.get(name);\n",
        `      const now = host.places.get(name);\n      ${t5('"look", now?.front ?? "no frame"')}\n`,
      ],
    ]);
  }
  change("artifacts.js", [
    [
      'open[x.id] ?? (x.level === "epic")',
      'open[x.id] ?? (x.level !== "task" && x.level !== "item")',
    ],
  ]);
  change("planview.js", [
    [
      "for (const e of childrenOf(s.model, null)) s.open.add(e.id);",
      'for (const e of s.model.items) if (e.level !== "task" && e.level !== "item") s.open.add(e.id);',
    ],
  ]);
  // The runtime scrolls to a child of the scroll area: one of no size stands at the place asked for.
  change("workspace.js", [
    [
      "      .child(bottomSentinel);",
      `      .child(bottomSentinel);
    const go3 = shared("mp.t3Scroll");
    area.child((go3?.y >= 1e5 ? div() : div().absolute().left(0).top(go3?.y ?? 0)).w(1).h(1));
    if (go3 && go3.at !== this.at3) { this.at3 = go3.at; this.rcx.timer.after(60, (cx) => { try { this.pageScroll.scroll_to_item(3); } catch {} cx.notify(); }); }`,
    ],
  ]);
  // The chat has no command that scrolls it: to its line of that number, as its own keys do. An older build has it elsewhere.
  if (readFileSync(join(dir, "chat.js"), "utf8").includes("lineEls("))
    change("chat.js", [
      [
        "  lineEls(t, cx, list, read) {",
        `  lineEls(t, cx, list, read) {
    const go3 = shared("mp.t3Chat");
    if (go3 && go3.at !== this.at3) { this.at3 = go3.at; if (go3.y > 900) toEnd(this); else this.scroll.scroll_to_item(go3.y); cx.timer.after(60, (cx) => cx.notify()); }`,
      ],
    ]);
  change("palette.js", [
    [
      '  if (c === "tour-end")',
      `  if (String(c).startsWith("t3-scroll:")) { setShared("mp.t3Scroll", { y: Number(String(c).slice(10)), at: Date.now() }); return; }
  if (String(c).startsWith("t3-chat:")) { setShared("mp.t3Chat", { y: Number(String(c).slice(8)), at: Date.now() }); return; }
  if (c === "t3-panel-x") { setShared("mp.taskPanel", null); return; }
  if (c === "tour-end")`,
    ],
  ]);
}

interface Win {
  n: number;
  home: string;
  env: Record<string, string | undefined>;
  win?: ProofWindow;
}
const wins: Win[] = [];
const run = (w: Win, a: string[]) =>
  Bun.spawn([app, ...a], {
    env: w.env as Record<string, string>,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    timeout: 30_000,
  }).exited;
const go = (cmd: string) =>
  Promise.all(wins.map((w) => run(w, ["do", `fleet-view.${cmd}`])));
/** Frames asked of every window for `ms`: a window nobody sees draws only when asked. */
const frames = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150))
    await Promise.all(wins.map((w) => run(w, ["shot", join(w.home, "f.png")])));
};
const shared = (w: Win): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(w.home, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const shot = async (name: string) => {
  const w = wins[0] as Win;
  const file = join(out, `${look}-${name}.png`);
  if ((await run(w, ["shot", file])) !== 0) {
    failed++;
    return note(`FAIL no picture ${name}`);
  }
  const broken = brokenViews(readFileSync(file));
  if (broken.length) {
    failed++;
    note(`FAIL ${name}: a part says it could not be drawn`);
  }
};

const PAGES = (
  [
    ["plan", `go:project:local:${DOCK}@plan`],
    ["epics", `go:project:local:${DOCK}@epics`],
    ["tasks", `go:project:local:${DOCK}@tasks`],
    ["task", `task:local:${DOCK}|P22.SS1.SH1.T1`],
    ["chat-up", "t3-panel-x ; t3-chat:5"],
    ["chat-end", "t3-chat:9999"],
    ["overview", `go:project:local:${DOCK}@overview`],
    ["agents", `go:project:local:${DOCK}@agents`],
    ["tasks-page", "tasks-page"],
    ["artifacts", "go:artifacts"],
    ["artifacts-tree", "plan-tree"],
    ["artifacts-map", `plan-map:${DOCK}`],
    ["map", "go:map"],
    ["dashboard", "go:dashboard"],
    ["decisions", "go:decisions"],
    ["projects", "projects-page"],
  ] as [string, string][]
).filter(([n]) => !flag("pages") || flag("pages")?.split(",").includes(n));

let core: ReturnType<typeof startCore> | undefined;
let beating: ReturnType<typeof setInterval> | undefined;
const busy: ChildProcess[] = [];
const loads: number[] = [];
const watch = setInterval(() => loads.push(loadavg()[0] ?? 0), 2000);
async function stop() {
  clearInterval(watch);
  clearInterval(beating);
  for (const p of busy) p.kill();
  for (const w of wins)
    try {
      w.win?.close();
    } catch {}
  await sleep(500);
  core?.stop();
  void server.stop(true);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

try {
  writeJoin(home, {
    machine: HERE,
    hub: AWAY,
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
  writeMadeUpProject(repo, plan);
  core = startCore(hc, home);
  env = { ...env, ...core.env, HERDR_APP_PATH: app, FLEET_HOME: home };
  fill();
  beating = setInterval(beat, 3000);

  // One window's home is installed; the others are copies of it.
  const first = join(tree, "herdr-1");
  const words: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => words.push(l),
    err: (l) => words.push(l),
    herdrHome: first,
    env: { ...env, HERDR_APP_HOME: first },
    srcDir: join(root, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${words.join("\n")}`);
  const mod = join(first, "mods", "fleet-view");
  if (flag("mod")) cpSync(from, mod, { recursive: true, force: true });
  measured(mod);
  // The windows' fleetctl is this copy's, but for the store's password, which is made up.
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
    join(first, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": `local:${DOCK}`,
      layout: look === "standard" ? "fleet-view" : "fleet-view-lcars",
    }),
  );
  writeFileSync(
    join(first, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1300] }),
  );
  for (let n = 1; n <= WINDOWS; n++) {
    const appHome = join(tree, `herdr-${n}`);
    if (n > 1) cpSync(first, appHome, { recursive: true });
    wins.push({ n, home: appHome, env: { ...env, HERDR_APP_HOME: appHome } });
  }
  note(
    `${WINDOWS} windows, ${look} look, ${plan.items.length} plan items; ${availableParallelism()} processors, load average ${loadavg()[0]?.toFixed(1)}, ${LOAD} busy programs added; build ${flag("mod") ? "of --mod" : "of this copy"}`,
  );
  for (const w of wins)
    w.win = openProofWindow({
      app,
      env: w.env,
      appHome: w.home,
      name: `fc-proof-d3-${w.n}-${process.pid}`,
    });
  await Promise.all(
    wins.map(async (w) => {
      for (let i = 0; (await run(w, ["status"])) !== 0; i++) {
        if (i > 200) throw new Error(`window ${w.n} does not answer`);
        await sleep(150);
      }
      await run(w, [
        "do",
        "layout.switch",
        "--name",
        look === "standard" ? "fleet-view" : "fleet-view-lcars",
      ]);
    }),
  );
  const opened = Date.now();
  const live = (w: Win) =>
    (shared(w)["mp.live"] as { phase?: string } | undefined)?.phase === "live";
  for (const end = Date.now() + 40_000; !wins.every(live); await frames(300))
    if (Date.now() > end) throw new Error("a window is not live after 40 s");
  note(`live after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  // A window draws short in its first 15 s (drawpace.js LIGHT_OPEN_MS): the times are those of the whole pages after them.
  await go(CHARTS ? "go:dashboard" : (PAGES[0]?.[1] ?? "go:dashboard"));
  await frames(Math.max(0, opened + 16_000 - Date.now()));
  for (let i = 0; i < LOAD; i++)
    busy.push(
      spawn(process.execPath, ["-e", "for(;;);"], {
        stdio: "ignore",
        windowsHide: true,
      }),
    );
  const reader = CHARTS ? pictureReader(tree) : undefined;
  if (reader && "none" in reader) throw new Error(reader.none);
  const layout = (name: string) =>
    run(wins[0] as Win, ["do", "layout.switch", "--name", name]);
  const mine = look === "standard" ? "fleet-view" : "fleet-view-lcars";
  const other = look === "standard" ? "fleet-view-lcars" : "fleet-view";
  for (let n = 1; n <= CHARTS && reader && !("none" in reader); n++) {
    const w = wins[0] as Win;
    // As the window check does it (window-check.ts visit): another page is open while the look is switched, ten quiet
    // seconds, then one picture thrown away and one at 1, 3 and 10 s after the Dashboard is opened.
    await go("projects-page");
    await frames(600);
    await layout(other);
    await sleep(3000);
    await layout(mine);
    await sleep(10_000);
    await go("go:dashboard");
    const opened = Date.now();
    const from = opened % 1000000;
    await run(w, ["shot", join(w.home, "first.png")]);
    const late: string[] = [];
    for (const second of (flag("at") ?? "1,3,10").split(",").map(Number)) {
      await sleep(Math.max(0, opened + second * 1000 - Date.now()));
      const file = join(out, `charts-${n}-${second}s.png`);
      await run(w, ["shot", file]);
      const read = (await reader.read([file])).get(file);
      const text = (read?.lines ?? []).map((l) => l.text).join(" | ");
      const at = read ? text.search(/Reading (the|what)/) : 0;
      if (at >= 0)
        late.push(
          `${second}s: ${read ? text.slice(at, at + 40) : "the picture was not read"}`,
        );
    }
    const still = late.some((x) => x.startsWith("10s"));
    if (still) failed++;
    note(
      `${still ? "FAIL" : "PASS"} charts ${n}: ${late.join(" / ") || "the page is whole at 1 s"} (load ${loadavg()[0]?.toFixed(1)})`,
    );
    await sleep(1500);
    writeFileSync(
      join(out, `trace-${n}.json`),
      JSON.stringify({
        pictured: from,
        ...(shared(w)["mp.drawCuts"] as object),
      }),
    );
  }
  for (const [name, cmd] of CHARTS ? [] : PAGES) {
    for (const c of cmd.split(" ; ")) await go(c);
    await frames(DWELL);
    await shot(name);
    if (!ENDS || /^(task|chat)/.test(name)) continue;
    for (const [where, y] of [
      ["middle", 2000],
      ["end", 100_000],
    ] as [string, number][]) {
      await go(`t3-scroll:${y}`);
      await frames(900);
      await shot(`${name}-${where}`);
    }
    await go("t3-scroll:0");
    await frames(400);
  }
  if (STATES) {
    // A real process in the private core that says its state as a harness does (OSC 7501), each time its file has another word.
    const file = join(tree, "state");
    writeFileSync(file, "working");
    const made = spawnSync(
      hc,
      [
        "run",
        "--bg",
        "--json",
        "--no-parent",
        "--name",
        "stand-in",
        "--label",
        "fleet.class=claude-code",
        "--label",
        "fleet.role=commander",
        "--label",
        "fleet.task=P22.SS1.SH1.T1",
        "--label",
        `fleet.spacedock=${DOCK}`,
        "--",
        process.execPath,
        "-e",
        `const fs = require("node:fs"); let was = ""; setInterval(() => { const s = fs.readFileSync(${JSON.stringify(file)}, "utf8"); if (s && s !== was) { was = s; process.stdout.write("\\x1b]7501;state=" + s + "\\x07"); } }, 20);`,
      ],
      { env, encoding: "utf8", windowsHide: true, timeout: 30_000 },
    );
    if (made.status !== 0)
      throw new Error(`the stand-in agent: ${made.stdout}${made.stderr}`);
    await go("click-agents");
    await frames(5000);
    await shot("states-before");
    const changed: number[] = [];
    for (let i = 0; i < STATES; i++) {
      changed.push(Date.now());
      writeFileSync(file, i % 2 ? "working" : "blocked");
      await frames(2500);
    }
    await shot("states-after");
    await frames(1500);
    for (const w of wins) {
      const dots =
        (shared(w)["mp.drawCuts"] as { dots?: [number, string][] })?.dots ?? [];
      const took = changed.map((at, i) => {
        const next = changed[i + 1] ?? Number.POSITIVE_INFINITY;
        const seen = dots.find(([t]) => t >= at && t < next);
        return seen ? seen[0] - at : null;
      });
      const late = took.some((ms) => ms === null || ms > 1000);
      if (late) failed++;
      note(
        `${late ? "FAIL" : "PASS"} window ${w.n}: an agent's row followed its state after ${took.map((ms) => (ms === null ? "never" : `${ms} ms`)).join(", ")}`,
      );
    }
  }
  await frames(1500); // the counts are said once a second

  // ---- what they drew
  const all: Record<string, number[]> = {};
  for (const w of wins) {
    const d = shared(w)["mp.drawCuts"] as
      | {
          cut: Record<string, number>;
          left: string[];
          every: Record<string, number[]>;
        }
      | undefined;
    if (!d?.every) {
      failed++;
      note(`FAIL window ${w.n}: it said no times`);
      continue;
    }
    const cut = Object.keys(d.cut).length > 0;
    if (cut) failed++;
    note(
      `${cut ? "FAIL" : "PASS"} window ${w.n}: cut off ${cut ? JSON.stringify(d.cut) : "none"}`,
    );
    for (const [k, ms] of Object.entries(d.every))
      all[k] = [...(all[k] ?? []), ...ms];
  }
  loads.sort((a, b) => a - b);
  note(
    `load average while they ran: ${loads[0]?.toFixed(1)} to ${loads.at(-1)?.toFixed(1)}`,
  );
  note("longest  95%  middle  draws  over 20 ms  view");
  for (const [name, ms] of Object.entries(all).sort(
    (a, b) => Math.max(...b[1]) - Math.max(...a[1]),
  )) {
    ms.sort((a, b) => a - b);
    const at = (q: number) =>
      String(ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]);
    note(
      `${String(ms.at(-1)).padStart(7)} ${at(0.95).padStart(4)} ${at(0.5).padStart(7)} ${String(ms.length).padStart(6)} ${String(ms.filter((x) => x > 20).length).padStart(11)}  ${name}`,
    );
  }
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
  note(`${((Date.now() - t0) / 1000).toFixed(0)} s in all`);
}
process.exit(failed ? 1 : 0);
