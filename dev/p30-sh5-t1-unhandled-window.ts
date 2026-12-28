// Task P30.SS2.SH5.T1 (ticket W1) proof: the real Herdr window with this checkout's FleetView, hidden (dev/proof-window.ts),
// on a throwaway fleet: a Herdr home, a fleet home, a herdr-core and a project of its own, and a store in this program's
// memory on 127.0.0.1 (test/fake-live-store.ts over a web socket). The owner's window, core, records and store are never
// touched, no agent runs and no model is asked.
//
// The Try it steps, with the two times set to 0.3 and 1.2 minutes in the throwaway fleet's settings: a Task reports done with
// `fleetctl report` and nothing is done with it; it is on the Dashboard under "Finished, not looked at"; its time is up and it
// is on the Decisions page with one line in the team chat; it is accepted and leaves the Dashboard and the Decisions page, and
// one more line in the chat says so. The watcher's own pass (src/unhandled-work.ts) does the work, once a second.
//   bun dev/p30-sh5-t1-unhandled-window.ts <out folder> [--look lcars] [--big] [--show-window]
// --big puts 3000 more Tasks in the plan, 150 of them finished and not looked at, for the time a draw takes.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { desiredState } from "../src/livestore-rebuild.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { acceptItem, readPlan, updatePlan } from "../src/plan-store.ts";
import {
  createUnhandledRuntime,
  unhandledPass,
} from "../src/unhandled-work.ts";
import { getVersion } from "../src/version.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? ".fleet/shots/P30.SS2.SH5.T1-final");
mkdirSync(out, { recursive: true });
const lcars =
  args.includes("--look") && args[args.indexOf("--look") + 1] === "lcars";
const look = lcars ? "fleet-view-lcars" : "fleet-view";
const root = resolve(import.meta.dir, "..");
const cli = join(root, "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const t0 = Date.now();
const log: string[] = [];
let failed = 0;
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

/** Thrown where a run with --big ends: only the draws were asked for. */
const ENOUGH = new Error("enough");
const DOCK = "Harbor";
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-w1-")));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const repo = join(tree, DOCK);
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
  FLEETCTL_NO_RETRO: "1",
};
// This program may itself run in an agent's terminal; nothing it starts is that agent.
for (const k of ["HC_TERMINAL_ID", "FLEET_COMMANDER_TASK", "FLEET_AGENT"]) {
  delete env[k];
  delete process.env[k];
}
const realHome = getFleetHome(); // read for the names in its secrets.json, never written
process.env.FLEET_HOME = home;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;

const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const go = (page: string) => run(["do", `fleet-view.go:${page}`]);
/** A hidden window draws when a picture is taken: some frames nobody keeps for `ms`, then the one that is kept. */
const shot = async (name: string, ms: number) => {
  for (const to = Date.now() + ms; Date.now() < to; await sleep(400))
    run(["shot", join(tree, "frame.png")]);
  const r = run([
    "shot",
    join(out, `${name}-${lcars ? "lcars" : "plain"}.png`),
  ]);
  check(r.status === 0, `picture ${name} ${r.status === 0 ? "" : r.stderr}`);
};
/** `fleetctl` in the throwaway project; the window's store must not wait for it. */
const fleet = async (a: string[]) => {
  const p = Bun.spawn([process.execPath, cli, ...a], {
    cwd: repo,
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [o, e, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (code !== 0) throw new Error(`fleetctl ${a.join(" ")}: ${e || o}`);
  return o.trim();
};
async function until(f: () => boolean, ms: number, what: string) {
  const from = Date.now();
  while (!f()) {
    if (Date.now() - from > ms) return check(false, `${what}: not in ${ms} ms`);
    await sleep(100);
  }
  check(true, `${what} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
}

// ---- the store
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
const here = "harbor-one"; // a made-up machine: no real name in a picture
const given = new Map<string, string>();
const put = (id: string, v: unknown) => {
  const text = JSON.stringify(v);
  if (given.get(id) === text) return;
  given.set(id, text);
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
/** This machine's records into the store, as its watcher puts them. */
function feed() {
  const { values } = desiredState(here, [{ name: DOCK, path: repo }]);
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  for (const [id, v] of values) put(id, v);
  put(`fleet/${here}._.machine`, {
    reachable: true,
    version: getVersion(),
    os: "x",
    watcher: { lastPassAt: new Date().toISOString() },
  });
  put(`spend/${here}._.panel`, {
    ok: true,
    json: {
      day: new Date().toISOString().slice(0, 10),
      total: { requests: 0, input: 0, output: 0, cost_usd: 0 },
      ...{ by: {}, ships: [] },
    },
  });
  // Nothing used: without an answer the window counts the prompts in this machine's own files.
  put(`spend/${here}._.usage`, {
    ok: true,
    json: { days: {}, tokens: {}, ext: { gemini: {}, agy: {} } },
  });
  // No failure log here: the tile says so instead of "reading".
  put(`spend/${here}._.waste`, {
    ok: true,
    json: {
      ...{ total: 0, logTotal: null, count: 0, costed: 0, newest: null },
      ...{ entries: [], file: null, note: "no failure log on this machine" },
    },
  });
}

const items = () => readPlan(repo)?.items ?? [];
const raised = () =>
  items().filter((i) => i.hold?.source?.startsWith("unhandled:") === true);
const said = () =>
  readLedger(ledgerPath(repo))
    .records.filter((r) => r.kind === "message.say" && r.actor === "director")
    .map((r) => String(r.data?.text));

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let ticking: ReturnType<typeof setInterval> | undefined;
try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(repo);
  // The name of the window's password, never its value; this program's store asks for none.
  let names: { name: string }[] = [];
  try {
    names = JSON.parse(readFileSync(join(realHome, "secrets.json"), "utf8"));
  } catch {}
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(names.filter((x) => x.name === "livestore-window")),
  );
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({
      unhandled_tell_minutes: 0.3,
      unhandled_raise_minutes: 1.2,
    }),
  );
  for (const a of [
    ["init", "-q", "-b", "main"],
    ["config", "user.name", "proof"],
    ["config", "user.email", "proof@example.invalid"],
    ["commit", "-q", "--allow-empty", "-m", "init"],
  ])
    spawnSync("git", a, { cwd: repo, windowsHide: true });
  await fleet(["commission", "."]);
  const add = async (title: string) =>
    /P\d+\.SS\d+\.SH\d+\.T\d+/.exec(
      await fleet([
        ...["task", "add", "--adhoc", "--title", title],
        ...["--desc", "Made-up work."],
      ]),
    )?.[0] as string;
  const task = await add("Paint the harbor lights");
  const other = await add("Chart the north channel");
  // An ad-hoc Task is named after its first step ("Grill, spec and tickets: ..."); the pictures want the plain name.
  await updatePlan(repo, {}, (p) => ({
    plan: p && {
      ...p,
      items: p.items.map((i) => ({
        ...i,
        title: i.title.replace(/^Grill, spec and tickets: /, ""),
      })),
    },
    result: null,
  }));
  if (args.includes("--big"))
    await updatePlan(repo, {}, (p) => {
      if (p === undefined) throw new Error("no plan");
      const like = p.items.find((i) => i.id === other);
      if (like === undefined) throw new Error("no Task to copy");
      const at = new Date(Date.now() - 3_600_000).toISOString();
      const more = Array.from({ length: 3000 }, (_, i) => ({
        ...like,
        id: `${like.parent}.T${i + 1000}`,
        ref: i + 1000,
        title: `Work number ${i}`,
        ...(i % 20 === 0
          ? {
              status: "review" as const,
              // Another machine's record: this one leaves the mark as it is.
              unhandled: [{ kind: "done" as const, id: `elsewhere-${i}`, at }],
            }
          : { status: "backlog" as const }),
      }));
      return { plan: { ...p, items: [...p.items, ...more] }, result: null };
    });

  core = startCore(hc, home);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  writeJoin(home, {
    machine: here,
    hub: here,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  feed();

  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(root, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  const slug = `local:${DOCK}`;
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      "mp.project": slug,
      "fv.copyHome": home,
      layout: look,
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1200] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-w1-${process.pid}`,
    show: showWindowFlag(),
  });
  note(`window opened ${win.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", look]);

  // 1. The Task's agent reports done, and nothing is done with it.
  spawnSync("git", ["branch", `fleet/cmd/${task}`], {
    cwd: repo,
    windowsHide: true,
  });
  const { appendEvent } = await import("../src/ledger.ts");
  const { REPORT_KIND } = await import("../src/report.ts");
  const { markReady, setItem } = await import("../src/plan-store.ts");
  await setItem(repo, other, { status: "doing" });
  await appendEvent(repo, {
    kind: "ship.dispatch",
    data: {
      ...{ task, class: "claude-code", kind: "build" },
      name: `cmd-${task.toLowerCase()}`,
    },
  });
  await appendEvent(repo, {
    kind: REPORT_KIND,
    actor: `cmd-${task}`,
    data: { state: "done", line: "the lights are painted" },
  });
  await markReady(repo, task);
  const reported = Date.now();
  const age = () => `${((Date.now() - reported) / 1000).toFixed(0)} s after`;
  const rt = createUnhandledRuntime();
  let busy = false;
  ticking = setInterval(() => {
    if (busy) return;
    busy = true;
    void unhandledPass(rt, {
      fleetHome: home,
      wakes: wakeQueuePaths(home),
      log: (l) => note(`watcher: ${l}`),
    }).finally(() => {
      busy = false;
      feed();
    });
  }, 1000);
  const wakes = () =>
    listPending(wakeQueuePaths(home)).filter((w) => w.reason === "unhandled");
  const marked = () => items().some((i) => i.id === task && i.unhandled);

  await until(marked, 10_000, "the Task carries its mark");
  if (args.includes("--big")) {
    go("dashboard");
    await shot("big-dashboard", 25_000);
    note(`draws: ${JSON.stringify(shared()["mp.drawCuts"])}`);
    throw ENOUGH;
  }
  await until(() => wakes().length === 1, 40_000, "the First Mate is told");
  go("dashboard");
  // Its age reads "1m" from a minute on.
  await shot(
    "1-dashboard-finished-not-looked-at",
    reported + 62_000 - Date.now(),
  );
  check(raised().length === 0, `not raised yet, ${age()} its report`);

  // 2. Its time is up.
  await until(() => raised().length === 1, 90_000, "it is raised");
  note(`raised ${age()} its report`);
  await until(() => said().length === 1, 5_000, "one line is in the team chat");
  note(`chat: ${said()[0]}`);
  go("decisions");
  await shot("2-decisions-page-raised", 6000);
  go(`project:${slug}`);
  await shot("3-chat-its-line", 6000);
  check(raised().length === 1 && said().length === 1, "raised once");

  // 3. Accepted.
  await acceptItem(repo, task, "the lights are fine");
  await until(() => !marked(), 10_000, "accepted, the mark is gone");
  await until(
    () => raised().every((i) => i.hold?.state === "answered"),
    10_000,
    "the decision is closed",
  );
  check(wakes().length === 0, "no wake for it waits");
  await until(() => said().length === 2, 5_000, "one line says it is handled");
  note(`chat: ${said()[1]}`);
  go("dashboard");
  await shot("4-dashboard-after-accept", 6000);
  go("decisions");
  await shot("5-decisions-after-accept", 4000);
  go(`project:${slug}`);
  await shot("6-chat-after-accept", 4000);
  note(`draws: ${JSON.stringify(shared()["mp.drawCuts"])}`);
  const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} catch (e) {
  if (e !== ENOUGH) {
    failed++;
    note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
} finally {
  clearInterval(ticking);
  win?.close();
  await sleep(500);
  core?.stop();
  void server.stop(true);
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(
    join(out, `checks-${lcars ? "lcars" : "plain"}.txt`),
    `${log.join("\n").replaceAll(tree, "<tmp>")}\n`,
  );
  rmSync(tree, { recursive: true, force: true, maxRetries: 10 });
}
process.exit(failed ? 1 : 0);
