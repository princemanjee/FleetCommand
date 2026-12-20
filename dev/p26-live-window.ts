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

async function openWindow(tag: string) {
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
    JSON.stringify({ "frame.welcomed": "finished" }),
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

try {
  // ---- round 1: a throwaway store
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
  for (let i = 0; i < 120; i++)
    await kvPut(
      feed,
      "tasks",
      `${machine}.Proof.P1.T${i}`,
      JSON.stringify({ id: `P1.T${i}`, title: `Proof task ${i}` }),
    );
  for (let i = 0; i < 30; i++)
    await kvPut(
      feed,
      "decisions",
      `${machine}.Proof.P1.T${i}.D1`,
      JSON.stringify({ id: `P1.T${i}.D1`, held: true }),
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

  await openWindow("throwaway");
  await until(
    () => liveShared()?.phase === "live",
    60_000,
    "the window is live on the throwaway store",
  );
  note(`window holds: ${JSON.stringify(liveShared())}`);
  await sleep(2000);
  shot("1-live-150-values");
  await until(
    () => lastKeys() === 150,
    15_000,
    "live/last.json holds the 150 values",
  );
  const m1 = statSync(lastPath).mtimeMs;
  note(
    `last.json: ${statSync(lastPath).size} bytes, ${lastKeys()} values, mtime ${new Date(m1).toISOString()}`,
  );

  const t0 = Date.now();
  for (let i = 0; i < 5; i++)
    await kvPut(
      feed,
      "decisions",
      `${machine}.Proof.P2.T${i}.D1`,
      JSON.stringify({ id: `P2.T${i}.D1`, held: true }),
    );
  await until(
    () => liveShared()?.keys === 155,
    5000,
    "5 new puts are in the window's memory (status bar redraws at most every 250 ms)",
  );
  note(`puts to memory, as the window shows it: ${Date.now() - t0} ms`);
  shot("2-after-5-puts");
  await until(
    () => lastKeys() === 155 && statSync(lastPath).mtimeMs > m1,
    10_000,
    "live/last.json changed to 155 values",
  );
  note(
    `last.json mtime now ${new Date(statSync(lastPath).mtimeMs).toISOString()}`,
  );

  feed.close();
  spawnSync("docker", ["stop", "-t", "1", name]);
  await until(
    () => liveShared()?.phase === "down",
    15_000,
    "the window saw the store go",
  );
  note(`sentence: ${liveShared()?.error}`);
  await sleep(1500);
  shot("3-store-unreachable");
  spawnSync("docker", ["start", name]);
  await until(
    () => liveShared()?.phase === "live" && liveShared()?.keys === 155,
    45_000,
    "the window is back and read every key again",
  );
  shot("4-back-after-restart");
  await closeWindow();

  // ---- round 2: a wrong password (a user the store does not know with this password)
  writeFileSync(
    joinPath,
    JSON.stringify({
      machine: "nobody",
      hub: "local",
      host: "127.0.0.1",
      tcpPort: tcp,
      wsPort: wsp,
      joinedAt: new Date().toISOString(),
    }),
  );
  await openWindow("wrongpw");
  await until(
    () => liveShared()?.phase === "down",
    60_000,
    "the store refused the sign-in",
  );
  const sentence = String(liveShared()?.error ?? "");
  note(`sentence: ${sentence}`);
  note(`sentence holds the password: ${sentence.includes(windowPw)}`);
  await sleep(1500);
  shot("5-wrong-password");
  await closeWindow();

  // ---- round 3: no store joined
  rmSync(joinPath);
  rmSync(join(home, "live"), { recursive: true, force: true });
  await openWindow("nojoin");
  await sleep(20_000);
  note(
    `no join: mp.live = ${JSON.stringify(liveShared())}; last.json exists: ${existsSync(lastPath)}`,
  );
  shot("6-no-store-joined");
  await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);

  // ---- round 4: the real store on this Mac
  if (!skipReal) {
    writeFileSync(joinPath, JSON.stringify(realJoin));
    await openWindow("real");
    await until(
      () => liveShared()?.phase === "live",
      60_000,
      "the window is live on this Mac's store",
    );
    note(`window holds: ${JSON.stringify(liveShared())}`);
    const st = spawnSync(
      process.execPath,
      [cli, "livestore", "status", "--json"],
      { encoding: "utf8" },
    );
    const s = JSON.parse(st.stdout) as { windows: unknown[] };
    note(
      `fleetctl livestore status --json windows: ${JSON.stringify(s.windows)}`,
    );
    await sleep(1500);
    shot("7-real-store");
    await until(
      () => existsSync(lastPath),
      15_000,
      "live/last.json written from the real store",
    );
    await closeWindow();
  }
} finally {
  if (kid) await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(users, { recursive: true, force: true });
  rmSync(tree, { recursive: true, force: true });
}
