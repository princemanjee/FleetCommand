// Task P10.SS1.SH1.T227 window proof: the T231 page proof with a 30 minute run under CPU load after the first start
// (one busy process per core; `--minutes N` shortens it), then a restart, a store stop and a start. The store is a throwaway nats-server on 127.0.0.1 given a
// copy of the real store's data folder (`docker cp`, a file copy: nothing signs in to the real store). The window is
// the real herdr-app, hidden and off screen (dev/proof-window.ts), with a fleet home of its own, seeing the store as
// prince-desktop does. Two values of the proof's own are added to the throwaway copy only: one before the window
// opens, one after the outage; the window must hold one more value once it is live again, so fresh values arrived by
// themselves (neither shows as a line on a pictured page). The chat panel is pictured too, but it draws the project's
// chat records, not the store.
//   bun dev/t227-slow-machine-window.ts <out folder> [--minutes N]
// The pictures hold real values: never commit them.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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
mkdirSync(out, { recursive: true });

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { renderUsersConf } = await import("../src/livestore-users.ts");
const { connectNats, kvPut } = await import("../src/livestore-nats.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");
// @ts-expect-error plain JS module of the FleetView mod
const { readSaved } = await import("../mods/fleet-view/livestore.js");

if (process.platform !== "darwin")
  throw new Error("run this on the Mac (Docker is there)");
const hc = spawnSync("sh", ["-c", "command -v hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const conf = resolve(
  import.meta.dir,
  "..",
  "containers",
  "live-store",
  "nats.conf",
);
const MACHINE = "prince-desktop";
const PROJECT = "FleetCommand";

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
const data = join(tree, "data");
const users = join(tree, "users");
for (const d of [join(home, "live-store"), data, users])
  mkdirSync(d, { recursive: true });
const realSecrets = JSON.parse(
  readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(realSecrets.filter((r) => r.name === "livestore-window")),
);
const pw = spawnSync(
  process.execPath,
  [cli, "secret", "get", "livestore-window"],
  { encoding: "utf8" },
);
if (pw.status !== 0)
  throw new Error("no livestore-window secret on this machine");
const windowPw = pw.stdout.replace(/\r?\n$/, "");
const feedPw = `feed-${Math.random().toString(36).slice(2)}`;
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
const name = `fleet-live-store-t227-shots-${tcp}`;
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

/** A value of the proof's own (an agent's open question), in the throwaway copy only. */
async function ask(sender: string, text: string) {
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
  await kvPut(
    feed,
    "decisions",
    `${MACHINE}.${PROJECT}.asks-${sender}`,
    JSON.stringify({
      kind: "asks",
      open: [
        {
          id: `t227-${sender}`,
          ts: new Date().toISOString(),
          from: sender,
          text,
        },
      ],
      from: sender,
    }),
  );
  feed.close();
}

// The window's home stays the same across restarts, so a restarted window draws the values it saved.
const appHome = mkdtempSync(join(tmpdir(), "fh-t227-"));
let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const live = ():
  | { phase?: string; keys?: number; error?: string }
  | undefined => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
      "mp.live"
    ];
  } catch {
    return undefined;
  }
};

async function until(phase: string, ms: number, what: string) {
  const s = Date.now();
  while (live()?.phase !== phase) {
    if (Date.now() - s > ms) {
      check(false, `${what} (not within ${ms} ms; ${live()?.phase})`);
      return;
    }
    await sleep(250);
  }
  check(true, `${what} (${Date.now() - s} ms, ${live()?.keys} values)`);
}

const PAGES: [string, string][] = [
  ["chat", `fleet-view.go:project:${PROJECT}`],
  ["projects", "fleet-view.projects-page"],
  ["tasks", "fleet-view.tasks-page"],
  ["dashboard", "fleet-view.dashboard"],
  ["plans", "fleet-view.go:artifacts"],
];

/** The busy processes that load the CPU, one per core; ours alone, ended by their handles. */
let busy: ReturnType<typeof spawn>[] = [];
const unload = () => {
  for (const c of busy) c.kill("SIGKILL");
  busy = [];
};
process.on("exit", unload);

/** Task T227: the window left open under load; every page in turn, its phase read each second. */
async function soak(minutes: number) {
  busy = Array.from({ length: cpus().length }, () =>
    spawn("sh", ["-c", "exec yes >/dev/null"], { stdio: "ignore" }),
  );
  const start = Date.now();
  const seen = new Map<string, number>();
  let samples = 0;
  let fewest = Number.POSITIVE_INFINITY;
  let step = 0;
  let pictured = -5;
  while (Date.now() - start < minutes * 60_000) {
    const [page, cmd] = PAGES[step++ % PAGES.length] as [string, string];
    run(["do", cmd]);
    for (let i = 0; i < 20; i++) {
      const s = live();
      samples++;
      seen.set(String(s?.phase), (seen.get(String(s?.phase)) ?? 0) + 1);
      fewest = Math.min(fewest, s?.keys ?? 0);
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
  const counts = [...seen].map(([p, n]) => `${p} ${n}`).join(", ");
  note(`soak: ${samples} samples; ${counts}; fewest values ${fewest}`);
  check(!seen.has("down"), `${minutes} min under load: never "not answering"`);
  check(fewest > 1000, `${minutes} min under load: values held throughout`);
}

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

async function openWindow(first: boolean) {
  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  if (first) {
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
      JSON.stringify({
        state: "windowed",
        bounds: [30000, 30000, 1900, 1100],
      }),
    );
  }
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t227-shots-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
}

async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(1500);
  core?.stop();
  kid = undefined;
  core = undefined;
  // The next window must report its own state, not the one this window left behind.
  const file = join(appHome, "shared.json");
  const shared = JSON.parse(readFileSync(file, "utf8"));
  delete shared["mp.live"];
  note(`the window's last save: ${JSON.stringify(shared["mp.liveSave"])}`);
  writeFileSync(file, JSON.stringify(shared));
  const copy = await saved();
  check(copy.includes("complete=true"), `a whole saved copy: ${copy}`);
}

/** What live/last.json holds now, and any temporary files a save left in the fleet home. */
async function saved(): Promise<string> {
  const left = readdirSync(home).filter((f) => f.startsWith("live-last."));
  try {
    const text = await readSaved(async (f: string) =>
      readFileSync(join(home, "live", f), "utf8"),
    );
    const j = JSON.parse(text);
    return `${(text.length / 1e6).toFixed(1)} MB, complete=${j.complete}, ${Object.keys(j.buckets).length} buckets; unfinished ${left.length}`;
  } catch (e) {
    return `none (${(e as Error).message.split("\n")[0]}); unfinished ${left.length}`;
  }
}

try {
  docker(["cp", "fleet-live-store:/data/.", data]);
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
    `${data}:/data`,
    "-v",
    `${conf}:/etc/nats/nats.conf:ro`,
    "-v",
    `${users}:/etc/nats/users:ro`,
    "nats:2.15.4-alpine",
    "--config",
    "/etc/nats/nats.conf",
  ]);
  await ask("first-mate", "T227 proof: question put before the window opened");

  await openWindow(true);
  await until("live", 120_000, "first start: the window read the store");
  await pages("1-live", 8000);
  await soak(Number(process.argv[process.argv.indexOf("--minutes") + 1]) || 30);

  await closeWindow();
  await openWindow(false);
  await until("live", 120_000, "after a restart: live again");
  await pages("2-restarted");

  docker(["stop", "-t", "1", name]);
  note("store stopped");
  await until("down", 180_000, "outage: the window says the store is down");
  check((live()?.keys ?? 0) > 1000, `outage: values held (${live()?.keys})`);
  await pages("3-store-down");

  await closeWindow();
  await openWindow(false);
  await until("down", 60_000, "restart during the outage: store still down");
  await pages("4-restarted-store-down");
  check(
    (live()?.keys ?? 0) > 1000,
    `restart during the outage: the saved values are drawn (${live()?.keys})`,
  );
  note(`window status: ${run(["status"]).stdout.slice(-2000)}`);

  docker(["start", name]);
  const back = Date.now();
  const held = live()?.keys ?? 0;
  await ask(
    "second-mate",
    "T227 proof: question put after the store came back",
  );
  await until("live", 60_000, "recovery: live again, window not touched");
  check(Date.now() - back < 60_000, "recovery within a minute");
  check(
    (live()?.keys ?? 0) > held,
    `recovery: the value put during the outage arrived (${held} to ${live()?.keys})`,
  );
  await sleep(5000);
  await pages("5-recovered");
} finally {
  unload();
  if (kid) await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);
  note(fails.length ? `FAILED: ${fails.join(" | ")}` : "ALL PASSED");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true });
  rmSync(appHome, { recursive: true, force: true });
}
