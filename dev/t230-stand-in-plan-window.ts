// Task P10.SS1.SH1.T230 proof: the Plans page drawn from a stand-in live store, in the real Herdr window, hidden and off
// screen (dev/proof-window.ts). The window is joined to a store in this program's memory (as dev/t37-roster-window.ts):
// the store is a websocket FakeStore on 127.0.0.1, the window has a Herdr home, a fleet home and a private herdr-core of
// its own. The owner's window, fleet home and repositories are never touched.
//
// The values are the real ones: each project's plan is `fleetctl plan export` read in its own repository, and the key
// changes come from src/livestore-keys.ts (planChanges, dockPassChanges), the functions the watcher uses. Nothing is
// invented: a plan's items are put as the watcher puts them.
//   bun dev/t230-stand-in-plan-window.ts <out folder> --plans <file@name@path,...> [--pictures] [--tab epics|projects-page]
// e.g. --plans "plan-FleetCommand.json@FleetCommand@W:/Code/Github/FleetCommand,plan-DeskCam.json@DeskCam@W:/Code/Github/DeskCam"
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { selfCore } from "../src/fleet-roster.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import {
  dockPassChanges,
  type KeyChange,
  nameToken,
  planChanges,
} from "../src/livestore-keys.ts";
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

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "t230-stand-in-shots");
mkdirSync(out, { recursive: true });
const plans = (flag("plans") ?? "")
  .split(",")
  .filter(Boolean)
  .map((s) => {
    const [file = "", name = "", path = ""] = s.split("@");
    return { file, name, path };
  });
if (plans.length === 0)
  throw new Error("--plans <file@name@path,...> is required");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const tree = mkdtempSync(join(tmpdir(), "fc-t230-"));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = (name: string) => run(["shot", join(out, `${name}.png`)]);
const go = (page: string) => run(["do", `fleet-view.${page}`]);
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};

// What the store saw of the window's connection, in store-trace.log beside the pictures.
const traceFile = join(out, "store-trace.log");
writeFileSync(traceFile, "");
const trace = (s: string) =>
  appendFileSync(traceFile, `${new Date().toISOString()} ${s}\n`);

// ---- the store: a websocket FakeStore on 127.0.0.1
const store = new FakeStore();
const natsWs = process.env.T230_NATS_WS
  ? Number(process.env.T230_NATS_WS)
  : undefined;
// Replies of at most 32 KB: a plan's page sent in one burst overruns the socket and Bun drops frames (see below).
// T230_PAGE_BYTES: the reply cap (default 32 KB, the stand-in's cap so far); 262144 is what the window asks for.
store.pageBytes = Number(process.env.T230_PAGE_BYTES ?? 32 * 1024);
const sockets = new Set<{ close: () => void }>();
const dropAt = Number(process.env.T230_DROP_AT ?? 0);
let frames = 0;
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req, srv) {
    if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
    return new Response("a store for a proof", { status: 400 });
  },
  websocket: {
    // Bun drops a frame (send returns -1) once more than backpressureLimit is queued and not yet read: a page of the
    // plan's values is larger than Bun's default 1 MB, so the store's reply must fit under this limit.
    backpressureLimit: 256 * 1024 * 1024,
    open(ws) {
      sockets.add(ws);
      trace(`open ${sockets.size}`);
      void (async () => {
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          // T230_DROP_AT=n: the first connection is cut after its n-th frame (a fault to test the client's retry).
          if (dropAt && ++frames === dropAt) {
            trace("drop: the connection is cut by the stand-in");
            ws.close(1011, "cut");
            return;
          }
          const sent = ws.send(b);
          if (sent <= 0) trace(`send refused (${sent}) ${b.byteLength} bytes`);
        }
      })();
    },
    message(ws, m) {
      const text = typeof m === "string" ? m : new TextDecoder().decode(m);
      trace(`in ${text.slice(0, 120).replace(/\r?\n/g, "|")}`);
      ws.data.s.write(text).catch((e) => trace(`write error ${e}`));
    },
    close(ws, code, reason) {
      trace(`close code=${code} reason=${reason}`);
      sockets.delete(ws);
      ws.data.s.close();
    },
  },
});

let core: ReturnType<typeof startCore> | undefined;
let win: ProofWindow | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
const stop = async () => {
  clearInterval(feeding);
  try {
    win?.close();
  } catch {}
  await sleep(500);
  core?.stop();
  void server.stop(true);
};
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

const apply = (changes: KeyChange[]) => {
  for (const c of changes) {
    if (c.op === "put") store.put(c.bucket, c.key, c.value);
    else if (c.op === "delete") store.del(c.bucket, c.key);
  }
  return changes.length;
};

try {
  mkdirSync(home, { recursive: true });
  core = startCore(hc, home);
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
  console.log(`this machine in the store: ${HERE}`);

  // The window's store password is named, never valued: this program's store asks for none (as dev/t37-roster-window.ts).
  const names = JSON.parse(
    readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
  ) as { name: string }[];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(names.filter((x) => x.name === "livestore-window")),
  );
  writeJoin(home, {
    machine: HERE,
    hub: "mac",
    host: "127.0.0.1",
    tcpPort: 1,
    // T230_NATS_WS=<port>: the window reads a real NATS (a throwaway on the Mac, through a tunnel to this port), filled
    // beforehand by dev/t230-nats-fill.ts; the fake store above then takes no part.
    wsPort: natsWs ?? (server.port as number),
    joinedAt: new Date().toISOString(),
  });
  // This machine's presence, kept fresh as the watcher keeps it (every 5 s, as dev/t37-roster-window.ts does).
  const pass = () =>
    store.put("fleet", `${HERE}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "windows",
      watcher: { lastPassAt: new Date().toISOString() },
    });
  pass();
  feeding = setInterval(pass, 5000);

  // Each project: its listing, then its plan, as the watcher puts them.
  for (const p of plans) {
    const plan = JSON.parse(readFileSync(resolve(out, "..", p.file), "utf8"));
    const w = { machine: HERE, spacedock: p.name };
    const dock = apply(
      dockPassChanges(w, {
        name: p.name,
        path: p.path,
        portable: `~/${p.name}`,
        remote: "",
        // As the watcher: a listing without it says the project has no plan file.
        planAt: statSync(resolve(out, "..", p.file)).mtimeMs,
      }),
    );
    const changes = planChanges(w, null, plan);
    const items = apply(changes);
    // The summary the watcher puts after the plan.
    const summaries = new Summaries();
    for (const c of changes)
      if (c.op === "put") summaries.note(c.bucket, c.key, c.value);
    apply(summaries.changes());
    console.log(
      `  ${p.name}: ${dock} listing, ${items} plan keys (${plan.items?.length ?? 0} items)`,
    );
  }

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

  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t230-${process.pid}`,
    show: showWindowFlag(),
  });
  console.log(`window ${win.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  const from = Date.now();
  while (shared()["mp.live"]?.phase !== "live") {
    if (Date.now() - from > 60_000) break;
    await sleep(200);
  }
  console.log(
    `store phase: ${JSON.stringify(shared()["mp.live"]?.phase ?? null)}`,
  );

  for (const p of plans) {
    // Task P10.SS1.SH1.T230 (timing): the window's Plan tab writes what it drew (shared "mp.planDraw"); the seconds from
    // the open to the first Planets drawn and to the whole plan are kept beside the pictures (plan-timing.json).
    const t0 = Date.now();
    let first: number | null = null;
    let full: number | null = null;
    let part: [number, number] | null = null;
    const early = JSON.parse(readFileSync(resolve(out, "..", p.file), "utf8"));
    const planetsAll = early.items.filter(
      (x: { level?: string }) => x.level === "epic",
    ).length;
    // Each distinct error the window's live connection reports, with when (why a read breaks off, if it does).
    const errors: { sec: number; error: string }[] = [];
    const states: { sec: number; state: string }[] = [];
    // The Planet opened at 3 s (set below) and its tasks as drawn over time.
    let openedId: string | null = null;
    let openedClickSec: number | null = null;
    const openHist: {
      sec: number;
      done: number;
      total: number;
      whole: boolean;
    }[] = [];
    const poll = () => {
      const live = shared()["mp.live"];
      if (live?.error) {
        const text = String(live.error).slice(0, 300);
        if (errors.at(-1)?.error !== text)
          errors.push({ sec: (Date.now() - t0) / 1000, error: text });
      }
      // Every change of the live connection's state (phase, polling, the next poll), to see a stall from outside.
      const st = live
        ? `${live.phase}|${live.polling}|${live.nextPollAt ? "next" : "-"}|${live.polls}|keys=${live.keys}`
        : "none";
      if (states.at(-1)?.state !== st)
        states.push({
          sec: Math.round((Date.now() - t0) / 100) / 10,
          state: st,
        });
      // The opened Planet's tasks as drawn (done of total), each time they change.
      const po = shared()["mp.planOpen"];
      if (openedId && po?.plan === p.name && po.open?.[openedId]) {
        const { done, total, whole } = po.open[openedId];
        const last = openHist.at(-1);
        if (
          !last ||
          last.done !== done ||
          last.total !== total ||
          last.whole !== whole
        )
          openHist.push({
            sec: Math.round((Date.now() - t0) / 100) / 10,
            done,
            total,
            whole,
          });
      }
      const d = shared()["mp.planDraw"];
      if (!d || d.plan !== p.name) return;
      if (first === null && d.planets > 0) first = (Date.now() - t0) / 1000;
      if (d.reading || !(d.planets > 0)) return;
      const sec = (Date.now() - t0) / 1000;
      if (d.planets >= planetsAll) full ??= sec;
      else part = [part?.[0] ?? sec, sec];
    };
    const until = async (ms: number) => {
      while (Date.now() - t0 < ms) {
        poll();
        await sleep(100);
      }
    };
    // Task P30.SS1.SH1.T60: --pictures takes a picture every 0.2 s until the plan is whole (a hidden window draws only when a picture is asked for), and keeps every change of what the
    // Plan tab says it drew (plan-draws.json), so a partial count shown as a total is seen even for a moment.
    const shots: Promise<void>[] = [];
    const draws: unknown[] = [];
    let burst: ReturnType<typeof setInterval> | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;
    if (args.includes("--pictures")) {
      const dir = join(out, `${p.name}-every-200ms`);
      mkdirSync(dir, { recursive: true });
      burst = setInterval(() => {
        const ms = Date.now() - t0;
        const file = join(dir, `${String(ms).padStart(5, "0")}.png`);
        shots.push(
          new Promise((done) => {
            const c = spawn(app, ["shot", file], {
              env: env as NodeJS.ProcessEnv,
              windowsHide: true,
              stdio: "ignore",
            });
            c.on("exit", () => done());
            c.on("error", () => done());
          }),
        );
      }, 200);
      let last = "";
      watch = setInterval(() => {
        const d = shared()["mp.planDraw"];
        const text = JSON.stringify(d ?? null);
        if (text === last) return;
        last = text;
        draws.push({ sec: (Date.now() - t0) / 1000, ...d });
      }, 20);
    }
    // --tab: another page that counts a plan ("epics", or "projects-page"), pictures only.
    const tab = flag("tab") ?? "plan";
    go(tab === "projects-page" ? tab : `go:project:${p.name}@${tab}`);
    if (tab !== "plan") {
      await until(12_000);
      shot(`${p.name}-${tab}-end`);
      clearInterval(burst);
      clearInterval(watch);
      await Promise.all(shots);
      continue;
    }
    await until(3500);
    shot(`${p.name}-1-plan-3s`);
    // A Planet (an epic) opened at 3 s: its selection draws at once, from the Planets already read.
    // The Planet with the most tasks under it (the read order fills the first Planets soonest, so the first is no test).
    const epics = (Array.isArray(early.items) ? early.items : []).filter(
      (x: { level?: string }) => x?.level === "epic",
    );
    const all: { id: unknown; level?: string; parent?: unknown }[] =
      Array.isArray(early.items) ? early.items : [];
    const byId = new Map(all.map((x) => [String(x.id), x]));
    // The Planet above an item, found by its parents (a task sits under a Space Station or a Ship, then a Planet).
    const planetOf = (x: { parent?: unknown }) => {
      let cur = x.parent == null ? undefined : byId.get(String(x.parent));
      for (let n = 0; cur && n < 10; n++) {
        if (cur.level === "epic") return String(cur.id);
        cur = cur.parent == null ? undefined : byId.get(String(cur.parent));
      }
      return null;
    };
    const tasksUnder = (id: string) =>
      all.filter((x) => x.level === "task" && planetOf(x) === id).length;
    const planet = epics.reduce(
      (best: { id: string } | undefined, e: { id: string }) =>
        !best || tasksUnder(String(e.id)) > tasksUnder(String(best.id))
          ? e
          : best,
      undefined,
    );
    if (planet) {
      openedId = String(planet.id);
      openedClickSec = Math.round((Date.now() - t0) / 100) / 10;
      run(["do", `fleet-view.plan-select:${planet.id}`]);
      await until(Math.round(openedClickSec * 1000) + 1500); // polls the Planet's counts while it draws
      shot(`${p.name}-1b-planet-opened-3s`);
    }
    // The store pages a large plan in 32 KB replies: a 2,000-item plan is read over tens of seconds. With --pictures the
    // run ends once the plan is whole (a minute at most).
    if (!args.includes("--pictures")) {
      await until(30_000);
      shot(`${p.name}-2-plan-30s`);
    }
    const most = args.includes("--pictures") ? 45_000 : 240_000;
    while (full === null && Date.now() - t0 < most) {
      poll();
      await sleep(100);
    }
    await sleep(1000);
    shot(`${p.name}-3-plan-end`);
    clearInterval(burst);
    clearInterval(watch);
    await Promise.all(shots);
    writeFileSync(
      join(out, `${p.name}-plan-draws.json`),
      JSON.stringify(draws, null, 1),
    );
    // The opened Planet is whole when the window says so: it drew the count in place of "reading".
    const finalOpen = openHist.at(-1);
    // The opened Planet is whole when the window says so; a window older than that word: at the last count it drew.
    const openedWhole = openHist.some((h) => h.whole !== undefined)
      ? openHist.find((h) => h.whole)
      : openHist.find(
          (h) => h.done === finalOpen?.done && h.total === finalOpen?.total,
        );
    writeFileSync(
      join(out, `${p.name}-plan-timing.json`),
      JSON.stringify(
        {
          // Task P30.SS1.SH1.T60: a part of the plan drawn as all of it, first and last seen; must be null.
          partAsTotalSec: part,
          firstPlanetsSec: first,
          fullPlanSec: full,
          openedPlanet: {
            id: openedId,
            clickSec: openedClickSec,
            wholeSec: openedWhole?.sec ?? null,
            final: finalOpen ?? null,
            history: openHist,
          },
          errors,
          states,
        },
        null,
        2,
      ),
    );
    // A click on a task's row (the palette's plan-select, the same selection): its detail opens beside the plan.
    const planItems = JSON.parse(
      readFileSync(resolve(out, "..", p.file), "utf8"),
    );
    const task = (Array.isArray(planItems.items) ? planItems.items : []).find(
      (x: { level?: string }) => x?.level === "task",
    );
    if (task && !args.includes("--pictures")) {
      run(["do", `fleet-view.plan-select:${task.id}`]);
      await sleep(3000);
      shot(`${p.name}-4-task-click`);
    }
  }
} finally {
  await stop();
}
