// Task P30.SS1.SH1.T32 proof: the real Herdr window, hidden, while the machine that holds the live store is off the
// network. It has a Herdr home, a fleet home, a herdr-core and a spacedock of its own, and a store in this program's
// memory on 127.0.0.1 (test/fake-live-store.ts over a web socket), so the owner's window, core, records and store are
// never touched. This program puts this machine's values into that store, as the watcher does.
//   0. The store answers: a decision of the other machine and one of this machine wait, both machines are online.
//   1. The store takes connections and says nothing. A decision opened with `fleetctl hold` shows within 5 s.
//   2. It is answered in the window: shown answered within 1 s, and `fleetctl hold list` agrees.
//   3. An agent's terminal ends: Tasks lists only what `fleetctl agent ls` shows.
//   4. The other machine is not counted online. The same in a window opened while the store is away.
//   5. The store answers again: all is live, with no reload.
//   bun dev/t32-store-away-window.ts <out folder>
// `--records <repo>`: only a window opened while the store is away, on a copy of that project's plan and ledger, to see
// that a project of real size is read whole and no draw is cut off.
// `--back`: only the store's return (24 Dec, 16:21). It comes back with 63 items blocked hours ago and with another
// machine's old word that an ended agent of this machine runs: no notice is raised and Tasks does not list the agent; one
// blocked after that is told. It takes four minutes, for a hidden window looks for news once a minute.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { ledgerPath } from "../src/ledger.ts";
import { writeJoin } from "../src/livestore-health.ts";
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

const out = resolve(process.argv[2] ?? "t32-shots");
mkdirSync(out, { recursive: true });
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const repoRoot = resolve(import.meta.dir, "..");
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

class Done extends Error {}
const recordsAt = process.argv.indexOf("--records");
const records = recordsAt > 0 ? process.argv[recordsAt + 1] : undefined;
const HERE = "pc32";
const AWAY = "mac32";
const DOCK = "T32proof";
const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const back = process.argv.includes("--back");
const OLD = 63;
/** What the store holds of the other machine only once it is back (`--back`): when each item was blocked, by its number. */
const blockedAt: string[] = [];
let oldWord = false;
const tree = mkdtempSync(join(tmpdir(), "fc-t32-"));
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
    [join(repoRoot, "src", "cli.ts"), ...args],
    { cwd: repo, encoding: "utf8", env, windowsHide: true },
  );
  return `${r.stdout}${r.stderr}`.trim();
};
const last = (s: string) => s.split("\n").pop() as string;
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = (name: string) => run(["shot", join(out, `${name}.png`)]);
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const open = () => shared()["mp.decisions"];
const holds = () =>
  (JSON.parse(fc(["hold", "list", "--json"]) || "[]") as { id: string }[]).map(
    (h) => h.id,
  );
async function until(f: () => boolean, ms: number, what: string) {
  const from = Date.now();
  while (!f()) {
    if (Date.now() - from > ms) {
      check(false, `${what}: not within ${ms} ms`);
      throw new Error("stopped at the first step that failed");
    }
    await sleep(50);
  }
  check(true, `${what} (${Date.now() - from} ms)`);
}

// ---- the store
const store = new FakeStore();
let answers = true;
const sockets = new Set<{ close: () => void }>();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, srv) {
    // Away: the connection is taken and nothing comes back, as from a machine that dropped off the network.
    if (!answers) await sleep(120_000);
    if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
    return new Response("a store for a proof", { status: 400 });
  },
  websocket: {
    open(ws) {
      sockets.add(ws);
      void (async () => {
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          if (answers) ws.send(b);
        }
      })();
    },
    message(ws, m) {
      if (answers)
        void ws.data.s.write(
          typeof m === "string" ? m : new TextDecoder().decode(m),
        );
    },
    close(ws) {
      sockets.delete(ws);
      ws.data.s.close();
    },
  },
});
const given = new Map<string, string>();
const put = (id: string, v: unknown) => {
  const text = JSON.stringify(v);
  if (given.get(id) === text) return;
  given.set(id, text);
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
const beat = () => ({
  reachable: true,
  version: getVersion(),
  os: "x",
  watcher: { lastPassAt: new Date().toISOString() },
});
/** One pass of a watcher: this machine's records with the agents `live`, and the other machine's few values. */
function pass(live: string[]) {
  const at = new Date().toISOString();
  const docks = [{ name: DOCK, path: repo }];
  const { values } = desiredState(HERE, docks);
  for (const task of live) {
    const id = `agents/${HERE}.${DOCK}.${task}`;
    values.set(id, {
      ...(values.get(id) as object),
      task,
      at,
      live: { status: "working", at },
    });
  }
  values.set(`spacedocks/${AWAY}.Elsewhere.listing`, {
    name: "Elsewhere",
    path: "/elsewhere",
  });
  values.set(`decisions/${AWAY}.Elsewhere.P1.SS1.SH1.T1.D1`, {
    kind: "hold",
    id: "P1.SS1.SH1.T1.D1",
    state: "open",
    prompt: "A question of the other machine",
    options: ["Yes", "No"],
    at,
  });
  values.set(`agents/${AWAY}.Elsewhere.P1.SS1.SH1.T1`, {
    task: "P1.SS1.SH1.T1",
    at,
    live: { status: "working", at },
  });
  blockedAt.forEach((ts, i) => {
    const task = `P1.SS1.SH1.T${i + 100}`;
    values.set(`tasks/${AWAY}.Elsewhere.${task}`, {
      id: task,
      title: `Blocked item ${i + 1}`,
      status: "blocked",
      level: "task",
      created: ts,
      history: [{ ts, status: "blocked" }],
    });
  });
  if (oldWord) {
    values.set(`spacedocks/${AWAY}.${DOCK}.listing`, {
      name: DOCK,
      path: "/t32proof",
    });
    values.set(`agents/${AWAY}.${DOCK}.${T2}_${HERE}`, {
      task: `${T2}@${HERE}`,
      terminal: `${HERE}/t2`,
      at,
      live: { status: "working", at },
    });
  }
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  for (const [id, v] of values) put(id, v);
  put(`fleet/${HERE}._.machine`, beat());
  put(`fleet/${AWAY}._.machine`, beat());
}

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
const openWindow = async (n: number) => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t32-${n}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
};
const agent = (name: string, task: string) =>
  spawnSync(
    hc,
    [
      "run",
      "--bg",
      "--no-parent",
      "--name",
      name,
      "--label",
      "fleet.class=claude-code",
      "--label",
      `fleet.task=${task}`,
      "--label",
      `fleet.spacedock=${DOCK}`,
      "--cwd",
      repo,
      "--",
      process.execPath,
      "-e",
      "setTimeout(() => {}, 600000)",
    ],
    { env, encoding: "utf8", windowsHide: true },
  );
const agentsListed = () =>
  (JSON.parse(fc(["agent", "ls", "--json"]) || "[]") as { name: string }[]).map(
    (a) => a.name,
  );
async function stop() {
  clearInterval(feeding);
  try {
    win?.close();
  } catch {}
  await sleep(1000);
  core?.stop();
  void server.stop(true);
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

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
  note(last(fc(["commission", "."])));
  fc(["task", "add", "--adhoc", "--desc", "T32 proof task one"]);
  fc(["task", "add", "--adhoc", "--desc", "T32 proof task two"]);
  const hold = (n: number) =>
    last(
      fc(
        `hold|${T1}|--prompt|T32 proof question ${n}|--option|Keep it|--reason|Kept.|--option|Drop it|--reason|Dropped.|--recommend|1|--no-suggest|--no-auto`.split(
          "|",
        ),
      ),
    );
  note(hold(1));
  core = startCore(hc, home);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  for (const [name, task] of [
    ["one", T1],
    ["two", T2],
  ] as const) {
    appendFileSync(
      ledgerPath(repo),
      `${JSON.stringify({ v: 1, id: `t32-${name}`, ts: new Date().toISOString(), kind: "ship.dispatch", actor: "proof", data: { task, name, model: "proof" } })}\n`,
    );
    const r = agent(name, task);
    if (r.status !== 0) throw new Error(`agent ${name}: ${r.stderr}`);
  }
  note(`agent ls: ${agentsListed().join(", ")}`);
  let live = [T1, T2];
  pass(live);
  feeding = setInterval(() => {
    if (answers) pass(live);
  }, 2000);

  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repoRoot, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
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

  if (records !== undefined) {
    for (const f of ["plan.json", "events.jsonl"])
      copyFileSync(
        join(records, ".fleet", "ledger", f),
        join(repo, ".fleet", "ledger", f),
      );
    answers = false;
    await openWindow(1);
    run(["do", "fleet-view.tasks-page"]);
    await until(
      () => (shared()["mp.liveOwn"]?.reads ?? 0) > 0,
      60_000,
      "the project's records are read whole",
    );
    await sleep(4000);
    shot("real-size-tasks");
    run(["do", "fleet-view.go:decisions"]);
    await sleep(4000);
    // The copied plan lacks this proof's own decision; `hold list` puts it back from its file, so the page follows.
    const want = holds().length;
    note(`hold list has ${want} open`);
    await until(
      () => open()?.n === want && !open()?.old,
      5000,
      "the page counts as many",
    );
    check(holds().length === want && want >= 1, "hold list still agrees");
    await sleep(500);
    shot("real-size-decisions");
    const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
    check(errors === '"errors": []', `the window reports ${errors}`);
    throw new Done();
  }

  if (back) {
    await openWindow(1);
    run(["do", "fleet-view.tasks-page"]);
    await until(
      () => shared()["mp.live"]?.phase === "live",
      60_000,
      "the store answers",
    );
    await sleep(70_000); // the first look for news has been
    note("---- the store is away, and an agent ends");
    answers = false;
    for (const s of [...sockets]) s.close();
    spawnSync(hc, ["kill", "two"], { env, windowsHide: true });
    live = [T1];
    run(["do", "fleet-view.go:machines"]);
    await until(
      () => shared()["mp.live"]?.phase === "down",
      60_000,
      "the window knows the store does not answer",
    );
    await sleep(5000);
    note("---- the store is back, with old items");
    for (let i = 0; i < OLD; i++)
      blockedAt.push(
        new Date(Date.now() - 8 * 3600_000 - i * 60_000).toISOString(),
      );
    oldWord = true;
    pass(live);
    answers = true;
    await until(
      () => shared()["mp.live"]?.phase === "live",
      60_000,
      "live again",
    );
    run(["do", "fleet-view.tasks-page"]);
    await sleep(10_000);
    shot("10-tasks-back");
    note(`agent ls: ${agentsListed().join(", ")}`);
    await sleep(65_000);
    const told = shared()["mp.notice"];
    check(told === undefined, `no notice: ${JSON.stringify(told ?? null)}`);
    run(["do", "fleet-view.go:mailbox"]);
    await sleep(3000);
    shot("11-mailbox-back");
    note("---- one is blocked now");
    blockedAt.push(new Date().toISOString());
    pass(live);
    run(["do", "fleet-view.go:machines"]); // a page change asks the store at once; else it is asked every 5 minutes
    await until(
      () => shared()["mp.notice"]?.n === 1,
      130_000,
      "it is told, alone",
    );
    throw new Done();
  }

  note("---- 0. the store answers");
  await openWindow(1);
  run(["do", "fleet-view.go:decisions"]);
  await until(
    () => shared()["mp.live"]?.phase === "live" && open()?.n === 2,
    60_000,
    "live, two decisions wait",
  );
  await sleep(2000);
  shot("0-decisions-live");

  note("---- the store is away");
  answers = false;
  for (const s of [...sockets]) s.close();
  run(["do", "fleet-view.go:machines"]); // a page change asks the store at once
  await until(
    () => shared()["mp.live"]?.phase === "down",
    60_000,
    "the window knows the store does not answer",
  );
  run(["do", "fleet-view.go:decisions"]);
  await until(
    () => open()?.n === 1 && !open()?.old,
    30_000,
    "one decision waits: the other machine's is not counted",
  );
  shot("1-decisions-away");
  // Each redraw these reads ask for goes with a new mp.liveOwn: the same one for 12 s is four reads that drew nothing.
  await sleep(4000);
  const still = JSON.stringify(shared()["mp.liveOwn"]);
  await sleep(12_000);
  check(
    still !== undefined && JSON.stringify(shared()["mp.liveOwn"]) === still,
    "with nothing changed, 12 s of reads ask for no redraw",
  );

  note("---- 1. a decision opened with fleetctl hold");
  note(hold(2));
  await until(() => open()?.n === 2, 5000, "it shows and is counted");
  await sleep(500);
  shot("2-decision-shown");
  const id = holds().find((h) => h.endsWith("D2")) as string;

  note("---- 2. answered in the window");
  run(["do", `fleet-view.decide:${id}`]);
  await sleep(2500);
  shot("3-dialog");
  run(["do", "fleet-view.form-submit"]);
  await until(() => open()?.n === 1, 1000, "it shows answered");
  await until(
    () => !holds().includes(id),
    15_000,
    "fleetctl hold list has it no more",
  );
  await sleep(4000);
  check(open()?.n === 1, "it stays answered after the next reads");
  shot("4-answered");

  note("---- 3. an agent's terminal ends");
  spawnSync(hc, ["kill", "two"], { env, windowsHide: true });
  await until(
    () => !agentsListed().includes("two"),
    15_000,
    "fleetctl agent ls lists one agent",
  );
  live = [T1];
  await sleep(6000);
  run(["do", "fleet-view.tasks-page"]);
  await sleep(4000);
  shot("5-tasks");
  note(`agent ls: ${agentsListed().join(", ")}`);

  note("---- 4. the machines");
  run(["do", "fleet-view.go:machines"]);
  await sleep(11_000); // the status bar reads its list every 10 s
  shot("6-machines");
  for (const [page, to] of [
    ["6-vm", `vm:${AWAY}`],
    ["6-dashboard", "dashboard"],
    ["6-mailbox", "mailbox"],
  ] as const) {
    run(["do", `fleet-view.go:${to}`]);
    await sleep(3000);
    shot(page);
  }

  note("---- the same in a window opened while the store is away");
  win?.close();
  await sleep(1500);
  await openWindow(2);
  run(["do", "fleet-view.go:decisions"]);
  await until(
    () => (shared()["mp.liveOwn"]?.reads ?? 0) > 0 && open()?.n === 1,
    30_000,
    "this machine's one decision is counted",
  );
  await sleep(1500);
  shot("7-new-window");

  note("---- 5. the store is back");
  const revBefore = shared()["mp.live"]?.rev;
  answers = true;
  await until(
    () =>
      shared()["mp.live"]?.phase === "live" &&
      shared()["mp.liveOwn"]?.on === false,
    60_000,
    "live again, with no reload",
  );
  await until(
    () => open()?.n === 2 && !open()?.old,
    10_000,
    "both machines' decisions are counted, and the answered one is not open again",
  );
  note(`values changed: ${revBefore} -> ${shared()["mp.live"]?.rev}`);
  run(["do", "fleet-view.go:machines"]);
  await sleep(11_000);
  shot("8-machines-back");
  run(["do", "fleet-view.go:decisions"]);
  await sleep(1500);
  shot("9-decisions-back");
} catch (e) {
  if (!(e instanceof Done)) {
    failed++;
    shot("error");
    note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
} finally {
  const s = shared();
  note(`mp.live ${JSON.stringify(s["mp.live"])}`);
  note(`mp.liveOwn ${JSON.stringify(s["mp.liveOwn"])}`);
  note(`mp.decisions ${JSON.stringify(s["mp.decisions"])}`);
  note(`trace:\n${(s["mp.copyTrace"] ?? []).join("\n")}`);
  await stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  try {
    if (existsSync(tree)) rmSync(tree, { recursive: true, force: true });
  } catch {
    note(`left in place: ${tree}`);
  }
}
process.exit(failed ? 1 : 0);
