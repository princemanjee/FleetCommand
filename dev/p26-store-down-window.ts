// Task P26.SS5.SH1.T1 proof (ticket 12): the real Herdr window (hidden, off screen) while a throwaway live store is stopped
// and started. Every fleetctl program the window starts is logged by a wrapper on PATH; the ones after the store went
// down that reach other machines are counted (must be 0). Rounds: live -> store stopped (banner "as of") -> store started
// (banner gone within 10 s); then windows opened while the store is down (Decisions, Dashboard, Tasks) draw live/last.json.
//   bun dev/p26-store-down-window.ts <out folder>
// (based on dev/p26-live-window.ts)
// Task P26.SS3.SH1.T1 proof: the real Herdr window with this checkout's FleetView, its live connection to a store.
// A private herdr-core, a Herdr home and a fleet home of its own, so the owner's window and fleet home are never
// touched. The window reads this machine's own `livestore-window` password (`fleetctl secret get`, through a copy of
// that one secret's metadata record; the value stays in the keychain and is never printed).
// Rounds, each a fresh window:
//   1. a throwaway nats-server in Docker (its window user takes this machine's password, hashed here): live, puts
//      arrive, last.json changes, the store restarted and stopped (the sentence on screen), started again;
//   2. a wrong password (a user the store does not know): the sentence on screen;
//   3. no store joined: no live connection, no last.json;
//   4. the real live store on this Mac (read-only window user): `fleetctl livestore status --json` lists the window.
// Frames come from `herdr-app shot`; the window sits off every screen.
//   bun dev/p26-live-window.ts <out folder> [--skip-real]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "p26-shots");
mkdirSync(out, { recursive: true });
const skipReal = args.includes("--skip-real");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { renderUsersConf } = await import("../src/livestore-users.ts");
const { connectNats, ensureBucket, kvPut } = await import(
  "../src/livestore-nats.ts"
);
const { getFleetHome } = await import("../src/fleet-home.ts");

if (process.platform !== "darwin")
  throw new Error("run this on the Mac (Docker and the store are there)");
const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const realHome = getFleetHome({});
const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log(s);
};

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });
}

// The fleet home of the proof, with this machine's livestore-window metadata record only.
const tree = mkdtempSync(join(tmpdir(), "fc-p26-"));
const home = join(tree, "home");
mkdirSync(join(home, "live-store"), { recursive: true });
const records = JSON.parse(
  readFileSync(join(realHome, "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(records.filter((r) => r.name === "livestore-window")),
);
const realJoin = JSON.parse(
  readFileSync(join(realHome, "live-store", "join.json"), "utf8"),
) as { machine: string; host: string; wsPort: number };
const machine = realJoin.machine;
const joinPath = join(home, "live-store", "join.json");
const lastPath = join(home, "live", "last.json");

// This machine's window password, hashed for the throwaway store. Held in memory only.
const pw = spawnSync(
  process.execPath,
  [cli, "secret", "get", "livestore-window"],
  {
    encoding: "utf8",
  },
);
if (pw.status !== 0)
  throw new Error("no livestore-window secret on this machine");
const windowPw = pw.stdout.replace(/\r?\n$/, "");
const feedPw = `feed-${Math.random().toString(36).slice(2)}`;
const users = mkdtempSync(join(tmpdir(), "p26-users-"));
writeFileSync(
  join(users, "users.conf"),
  renderUsersConf([
    {
      machine,
      feedHash: await Bun.password.hash(feedPw, {
        algorithm: "bcrypt",
        cost: 6,
      }),
      windowHash: await Bun.password.hash(windowPw, {
        algorithm: "bcrypt",
        cost: 6,
      }),
    },
  ]),
);
const tcp = await freePort();
const wsp = await freePort();
const name = `fleet-live-store-p26-proof-${tcp}`;
const conf = resolve(
  import.meta.dir,
  "..",
  "containers",
  "live-store",
  "nats.conf",
);

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let appHome = "";
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (n: string) => {
  const f = join(out, `${n}.png`);
  const r = run(["shot", f]);
  note(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const liveShared = () => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
      "mp.live"
    ];
  } catch {
    return undefined;
  }
};

async function openWindow(tag: string, pageView?: Record<string, string>) {
  appHome = mkdtempSync(join(tmpdir(), `fh-p26-${tag}-`));
  core = startCore(hc, home);
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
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
      ...(pageView ? { "mp.view": pageView } : {}),
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  // Hidden, never on the owner's desktop (dev/proof-window.ts, task P10.SS1.SH1.T171).
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p26-${tag}-${process.pid}`,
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
  await sleep(1500);
  core?.stop();
  kid = undefined;
  core = undefined;
}

async function until(f: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) {
      note(`NOT SEEN within ${ms} ms: ${what}`);
      return false;
    }
    await sleep(250);
  }
  note(`seen after ${Date.now() - t0} ms: ${what}`);
  return true;
}

const lastKeys = () => {
  try {
    const j = JSON.parse(readFileSync(lastPath, "utf8"));
    return Object.values(j.buckets as Record<string, object>).reduce(
      (n, b) => n + Object.keys(b).length,
      0,
    );
  } catch {
    return -1;
  }
};

// ---- a wrapper on PATH logs every fleetctl program the window starts (one line: epoch seconds and its arguments)
const logf = join(tree, "fleetctl-calls.log");
const bindir = mkdtempSync(join(tmpdir(), "p26-bin-"));
const realFleetctl = which("fleetctl");
writeFileSync(logf, "");
writeFileSync(
  join(bindir, "fleetctl"),
  `#!/bin/sh\necho "$(date +%s) $*" >> "${logf}"\nexec "${realFleetctl}" "$@"\n`,
  { mode: 0o755 },
);
process.env.PATH = `${bindir}:${process.env.PATH}`;

// Programs started since `sinceMs` that reach other machines (screen fleet, fleet ls, --fleet <another>).
const calls = (sinceMs: number) =>
  readFileSync(logf, "utf8")
    .split("\n")
    .filter(Boolean)
    .filter((l) => Number(l.split(" ")[0]) >= Math.floor(sinceMs / 1000));
const crossMachine = (l: string) =>
  / screen fleet\b| fleet ls\b|--fleet (?!local\b)\S+/.test(
    ` ${l.slice(l.indexOf(" ") + 1)}`,
  );
const report = (what: string, sinceMs: number) => {
  const c = calls(sinceMs);
  const x = c.filter(crossMachine);
  note(
    `${what}: ${c.length} fleetctl programs started, ${x.length} reach other machines (must be 0)`,
  );
  for (const l of x) note(`  CROSS-MACHINE: ${l}`);
  return x.length;
};
const bannerPhase = () => String(liveShared()?.phase);

let crossTotal = 0;
try {
  // ---- the throwaway store, with values the Decisions page, Dashboard and Tasks draw
  const started = spawnSync(
    "docker",
    [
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
    ],
    { encoding: "utf8" },
  );
  if (started.status !== 0) throw new Error(`docker: ${started.stderr}`);
  let feed: Awaited<ReturnType<typeof connectNats>> | undefined;
  for (let i = 0; i < 50 && !feed; i++)
    feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
      user: `${machine}-feed`,
      pass: feedPw,
    }).catch(async () => {
      await sleep(200);
      return undefined;
    });
  if (!feed) throw new Error("the throwaway store did not start");
  for (const b of ["fleet", "decisions", "tasks", "agents", "spacedocks"])
    await ensureBucket(feed, b);
  await kvPut(
    feed,
    "fleet",
    `${machine}._.machine`,
    JSON.stringify({ reachable: true, name: machine }),
  );
  await kvPut(
    feed,
    "spacedocks",
    `${machine}.Proof.listing`,
    JSON.stringify({
      name: "Proof",
      path: "/proof",
      remote: "github.com/x/proof",
    }),
  );
  await kvPut(
    feed,
    "tasks",
    `${machine}.Proof.plan`,
    JSON.stringify({ title: "Proof plan" }),
  );
  for (let i = 0; i < 6; i++)
    await kvPut(
      feed,
      "decisions",
      `${machine}.Proof.P1.T${i}.D1`,
      JSON.stringify({
        kind: "hold",
        id: `P1.T${i}.D1`,
        prompt: `Proof question ${i}: ship it?`,
        options: [{ text: "Yes" }, { text: "No" }],
        state: "open",
      }),
    );
  writeFileSync(
    joinPath,
    JSON.stringify({
      machine,
      hub: "local",
      host: "127.0.0.1",
      tcpPort: tcp,
      wsPort: wsp,
      joinedAt: new Date().toISOString(),
    }),
  );

  // ---- round A: live, the store stopped, the store started
  await openWindow("a", { kind: "decisions" });
  await until(() => bannerPhase() === "live", 60_000, "A: the window is live");
  await until(
    () => lastKeys() >= 9,
    15_000,
    "A: live/last.json holds the values",
  );
  await sleep(2500);
  shot("A1-decisions-live");
  feed.close();
  spawnSync("docker", ["stop", "-t", "1", name]);
  const tDown = Date.now();
  await until(
    () => bannerPhase() === "down",
    20_000,
    "A: the window saw the store go",
  );
  note(`A: sentence in the status bar: ${liveShared()?.error}`);
  await sleep(6000);
  shot("A2-decisions-store-stopped-as-of-banner");
  crossTotal += report("A: store stopped for 6+ s", tDown);
  spawnSync("docker", ["start", name]);
  const tUp = Date.now();
  const back = await until(
    () => bannerPhase() === "live",
    2_000,
    "A: the window is live again within 2 s of the store starting",
  );
  note(
    `A: store started -> window live in ${Date.now() - tUp} ms (limit 2000): ${back}`,
  );
  await sleep(1500);
  shot("A3-decisions-store-back-banner-gone");
  await closeWindow();

  // ---- round B: windows opened while the store is down draw live/last.json
  spawnSync("docker", ["stop", "-t", "1", name]);
  note(`B: last.json holds ${lastKeys()} values before the restarts`);
  for (const [tag, view] of [
    ["decisions", { kind: "decisions" }],
    ["dashboard", { kind: "dashboard" }],
    ["tasks", { kind: "tasks-page" }],
    ["map", { kind: "map" }],
    ["spacedocks", { kind: "projects-page" }],
  ] as const) {
    const t0 = Date.now();
    await openWindow(`b-${tag}`, view);
    await until(
      () => bannerPhase() === "down",
      60_000,
      `B ${tag}: store down seen`,
    );
    await sleep(6000);
    shot(`B-${tag}-opened-while-store-down`);
    crossTotal += report(`B ${tag}: window opened while the store is down`, t0);
    // Task P10.SS1.SH1.T222: every program (not only the cross-machine ones) the page started once the store was seen down.
    for (const l of calls(t0)) note(`  program: ${l}`);
    await closeWindow();
  }

  // ---- round C: opened while down with no last.json
  rmSync(join(home, "live"), { recursive: true, force: true });
  const tC = Date.now();
  await openWindow("c", { kind: "decisions" });
  await until(() => bannerPhase() === "down", 60_000, "C: store down seen");
  await sleep(5000);
  shot("C-no-last-json-cannot-be-reached");
  crossTotal += report("C: no last.json, store down", tC);
  await closeWindow();
  note(`TOTAL cross-machine programs while the store was down: ${crossTotal}`);
} finally {
  if (kid) await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  try {
    writeFileSync(join(out, "fleetctl-calls.log"), readFileSync(logf, "utf8"));
  } catch {}
  rmSync(users, { recursive: true, force: true });
  rmSync(bindir, { recursive: true, force: true });
  rmSync(tree, { recursive: true, force: true });
}
