// Task P30.SS1.SH1.T37 proof: the real Herdr window, hidden, on a throwaway fleet of ten machines. It has a Herdr home, a
// fleet home, a herdr-core and a store in this program's memory of its own (as dev/t32-store-away-window.ts), and a second
// private herdr-core that plays the ROG: the first core is really connected to it, and it never wrote to the store. The
// watcher is the real one (src/watcher.ts runWatcher), with only its look at the machines on.
//   1. Ten in the member list, one never in the store: ten rows, all online.
//   2. The ROG is stopped: still ten, that one Not connected, one fewer online.
//   3. It is back: connected again, and one notice.
//   4. The window and the watcher start again: no second notice, and nothing woke the First Mate.
//   5. The store is away: still ten rows.
// The pictures are of Machines, Dashboard and Topology in both layouts, and the Ship's Log.
// A return is told after two minutes away. To finish sooner the watcher is stopped while the ROG is away, its kept "since"
// is moved back 40 minutes, and it is started again; the look, the return and the notice are the real ones.
//   bun dev/t37-roster-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { readPresence, writePresence } from "../src/fleet-presence.ts";
import { readRoster, selfCore } from "../src/fleet-roster.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { nameToken } from "../src/livestore-keys.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t37-shots");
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

const tree = mkdtempSync(join(tmpdir(), "fc-t37-"));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const cut = join(tree, "cut");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const go = (page: string) => run(["do", `fleet-view.go:${page}`]);
const shot = (name: string) => run(["shot", join(out, `${name}.png`)]);
async function until(f: () => boolean, ms: number, what: string) {
  const from = Date.now();
  while (!f()) {
    if (Date.now() - from > ms) {
      check(false, `${what}: not within ${ms} ms`);
      throw new Error("stopped at the first step that failed");
    }
    await sleep(100);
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
    if (!answers) await sleep(120_000); // off the network: the connection is taken and nothing comes back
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

// ---- the machines
const BOXES = ["arch", "debian", "fedora", "kali", "rocky", "ubuntu", "x64"];
const boxes = BOXES.map((b) => `fc-${b}`);
let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let rog: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
let watching: { stop: () => Promise<void> } | undefined;
const rogServer = (verb: "start" | "stop") =>
  spawnSync(hc, ["server", verb], {
    env: rog?.env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
const startWatcher = () => {
  const end = new AbortController();
  const ran = runWatcher({
    fleetHome: home,
    connect: { env },
    presenceMs: 2000,
    signal: end.signal,
    pollMs: 200,
    log: (l) => {
      if (l.startsWith("members:")) note(`watcher: ${l}`);
    },
    liveFeed: null,
    verifyMs: null,
    landMs: null,
    monitorMs: null,
    clonesMs: null,
    rosterMs: null,
    berthPushMs: null,
    providerMs: null,
    routeMs: null,
    memoryMs: null,
    kernelMs: null,
    macSecurityMs: null,
    brandMs: null,
    servicesMs: null,
    budgetCheckMs: null,
    supervisorMs: null,
    nudgePollMs: null,
    chatPollMs: null,
    unblockMs: null,
    homePullMs: null,
    answerMs: null,
    sweepMs: null,
    tokensMs: null,
    loopsMs: null,
    inboxMs: null,
    sleepAfterMs: null,
    fleetMainMs: null,
    staleScanMs: 3_600_000,
  });
  watching = {
    stop: async () => {
      end.abort();
      await ran;
    },
  };
};
const seen = () =>
  Object.values(readPresence(home)?.members ?? {}).find(
    (m) => m.name === "rog",
  );
let opened = 0;
const openWindow = async () => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t37-${++opened}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
};
/** Pictures of the three pages. */
const quick = process.argv.includes("--quick");
const pages = async (step: string, layout: string) => {
  if (quick) return;
  const all = ["machines", "dashboard", "topology"];
  if (layout === "fleet-view" && step !== "3") all.push("decisions");
  for (const page of all) {
    go(page);
    await sleep(3500);
    shot(`${step}-${page}-${layout}`);
  }
};
/** Another layout, in a window opened anew: after a switch in a running window its live store stands still (seen on 24 Dec). */
const layout = async (name: string) => {
  run(["do", "layout.switch", "--name", name]);
  await sleep(1000);
  win?.close();
  await sleep(1500);
  await openWindow();
  await sleep(5000);
};
async function stop() {
  clearInterval(feeding);
  try {
    win?.close();
  } catch {}
  await watching?.stop().catch(() => {});
  await sleep(500);
  core?.stop();
  rog?.stop();
  void server.stop(true);
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  // The name of the window's password, never its value; this program's store asks for none.
  const names = JSON.parse(
    readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
  ) as { name: string }[];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(names.filter((x) => x.name === "livestore-window")),
  );
  core = startCore(hc, home);
  await sleep(5); // the session's name has the time in it
  rog = startCore(hc, join(tree, "rog-home"));
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  const session = await connectHc({ env });
  const self = await selfCore(createHcClient(session));
  session.close();
  if (self === null) throw new Error("the private core says no name");
  const HERE = nameToken(self.name);

  // How the first core reaches the ROG: a shell on this machine with the second core's folder, which fails while `cut` is there.
  const via = join(tree, "to-rog.sh");
  writeFileSync(
    via,
    `#!/bin/sh\n[ -f '${cut}' ] && exit 255\nunset HC_SOCKET HC_TERMINAL_SOCKET\nexport XDG_STATE_HOME='${rog.env.XDG_STATE_HOME}' HC_SESSION='${rog.env.HC_SESSION}'\nexec sh -c "$1"\n`,
  );
  chmodSync(via, 0o755);
  const added = spawnSync(
    hc,
    [
      "machine",
      "add",
      "--via",
      via,
      "--name",
      "rog",
      "--session",
      rog.env.HC_SESSION as string,
    ],
    { env, encoding: "utf8", timeout: 60_000, windowsHide: true },
  );
  if (added.status !== 0)
    throw new Error(`machine add: ${added.stderr}${added.stdout}`);
  const ls = JSON.parse(
    spawnSync(hc, ["machine", "ls", "--json"], { env, encoding: "utf8" })
      .stdout,
  );
  const link = (Array.isArray(ls) ? ls : ls.machines).find(
    (m: { name: string }) => m.name === "rog",
  ) as { id: string; state: string };
  note(`the core is connected to: rog (${link.state})`);

  const member = (id: string, name: string, target: string, by = self.id) => ({
    id,
    name,
    removed: false,
    changed_ms: 1,
    changed_by: self.name,
    reach: { [by]: { target, at_ms: 1 } },
  });
  writeFileSync(
    join(home, "fleet-members.json"),
    JSON.stringify({
      schema_version: 1,
      members: [
        member(self.id, self.name, "me@here.invalid", "MAC"),
        member("MAC", "mac", "me@mac.invalid"),
        member(link.id, "rog", "me@rog.invalid", "MAC"),
        ...boxes.map((b, i) =>
          member(
            b.toUpperCase(),
            b,
            `ssh://fleet@127.0.0.1:${2221 + i}`,
            "MAC",
          ),
        ),
      ],
    }),
  );
  writeJoin(home, {
    machine: HERE,
    hub: "mac",
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  const pass = () => {
    for (const m of [HERE, "mac", ...boxes])
      store.put("fleet", `${m}._.machine`, {
        reachable: true,
        version: getVersion(),
        os: "x",
        watcher: { lastPassAt: new Date().toISOString() },
      });
  };
  pass();
  feeding = setInterval(() => {
    if (answers) pass();
  }, 5000);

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
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished", layout: "fleet-view" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );

  note("---- 1. ten machines, the ROG never in the store");
  startWatcher();
  await until(() => seen()?.connected === true, 20_000, "the ROG is connected");
  await openWindow();
  go("machines");
  await until(
    () => shared()["mp.live"]?.phase === "live",
    60_000,
    "the window has the store's values",
  );
  if (process.argv.includes("--ab")) {
    await sleep(3000);
    run(["do", "layout.switch", "--name", "fleet-view-lcars"]);
    await sleep(3000);
    go("dashboard");
    await sleep(12_000);
    shot("ab");
    note((shared()["mp.copyTrace"] ?? []).join("\n"));
    throw new Error("ab ends");
  }
  await sleep(11_000); // the status bar reads its list every 10 s
  await pages("1", "fleet-view");

  note("---- 2. the ROG is stopped");
  writeFileSync(cut, "");
  rogServer("stop");
  await until(
    () => seen()?.connected === false,
    60_000,
    "the watcher sees it is not connected",
  );
  await watching?.stop();
  const p = readPresence(home);
  if (p === null) throw new Error("no fleet-presence.json");
  for (const m of Object.values(p.members))
    if (m.name === "rog") {
      m.away_ms = (m.away_ms ?? Date.now()) - 40 * 60_000;
      m.heard_ms = (m.heard_ms ?? Date.now()) - 40 * 60_000;
    }
  writePresence(p, home);
  startWatcher();
  await sleep(12_000);
  await pages("2", "fleet-view");
  await layout("fleet-view-lcars");
  await pages("2", "lcars");
  check(shared()["mp.beacon"] === undefined, "no notice so far");

  note("---- 3. it is back");
  await layout("fleet-view");
  go("machines");
  rmSync(cut);
  rogServer("start");
  await until(
    () => shared()["mp.beacon"]?.count === 1,
    40_000,
    "the notice shows",
  );
  await sleep(800);
  shot("3-notice");
  note(`the notice: ${JSON.stringify(shared()["mp.beacon"])}`);
  await sleep(11_000);
  await pages("3", "fleet-view");
  go("shipslog");
  await sleep(3500);
  shot("3-shipslog");
  await layout("fleet-view-lcars");
  await pages("3", "lcars");

  note("---- 4. the window and the watcher start again");
  win?.close();
  await watching?.stop();
  await sleep(1500);
  const read = shared()["mp.fleetRev"] ?? 0;
  const looked = readPresence(home)?.at_ms ?? 0;
  startWatcher();
  await openWindow();
  await until(
    () =>
      shared()["mp.fleetRev"] > read &&
      shared()["mp.live"]?.phase === "live" &&
      (readPresence(home)?.at_ms ?? 0) > looked,
    45_000,
    "the new window read the list and is live, and the new watcher looked",
  );
  go("machines");
  await sleep(6000);
  check(shared()["mp.beacon"]?.count === 1, "no second notice");
  check(readRoster(home).returns?.length === 1, "one return is recorded");
  check(
    listPending(wakeQueuePaths(home)).length === 0,
    "nothing waits for the First Mate",
  );
  shot("4-restarted");

  note("---- 5. the store is away");
  answers = false;
  for (const s of [...sockets]) s.close();
  // A page change asks the store at once; else it is asked every 5 minutes.
  for (const page of ["dashboard", "topology", "machines"]) {
    go(page);
    await sleep(6000);
    if (shared()["mp.live"]?.phase === "down") break;
  }
  await until(
    () => shared()["mp.live"]?.phase === "down",
    60_000,
    "the window knows the store does not answer",
  );
  await sleep(24_000); // one failed poll is no news: 20 s
  await pages("5", "lcars");
  await layout("fleet-view"); // and in a window opened while the store is away
  await sleep(20_000);
  await pages("5", "fleet-view");
  const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} catch (e) {
  failed++;
  shot("error");
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
