// Task P10.SS1.SH1.T231 proof: the real Herdr window (hidden, off screen) against a throwaway live store that holds as
// many values as the real one (about 17,000 keys, 13 MB: what the PC window could not load on 21 Dec 2026). Never the
// real store, never the real fleet home: a fleet home of its own with this machine's livestore-window metadata record
// only, and a store in Docker on 127.0.0.1 whose window user takes this machine's window password (hashed here).
// Rounds, one window:
//   A. the first poll of the full store finishes, and the store never cuts the window;
//   B. the store stopped for a minute: the next poll fails and every value stays (the "as of" banner); started again:
//      live again within a minute, no window touched;
//   C. the store frozen (`docker pause`): the poll ends by its time limits, and is live again once the store answers.
// Every 250 ms the window's mp.live (phase, keys) and the store's connections are noted; checks.txt has the timeline.
//   bun dev/t231-live-load-window.ts <out folder> [--small]
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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
const out = resolve(args[0] ?? "t231-shots");
mkdirSync(out, { recursive: true });
const small = args.includes("--small");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { renderUsersConf } = await import("../src/livestore-users.ts");
const { connectNats, ensureBucket, kvPut } = await import(
  "../src/livestore-nats.ts"
);
const { getFleetHome } = await import("../src/fleet-home.ts");

if (process.platform !== "darwin")
  throw new Error("run this on the Mac (Docker is there)");
const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const realHome = getFleetHome({});
const log: string[] = [];
const t0 = Date.now();
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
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

const tree = mkdtempSync(join(tmpdir(), "fc-t231-"));
const home = join(tree, "home");
mkdirSync(join(home, "live-store"), { recursive: true });
const records = JSON.parse(
  readFileSync(join(realHome, "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(records.filter((r) => r.name === "livestore-window")),
);
const machine = "t231-proof-machine";
const pw = spawnSync(
  process.execPath,
  [cli, "secret", "get", "livestore-window"],
  { encoding: "utf8" },
);
if (pw.status !== 0)
  throw new Error("no livestore-window secret on this machine");
const windowPw = pw.stdout.replace(/\r?\n$/, "");
const feedPw = `feed-${Math.random().toString(36).slice(2)}`;
const users = mkdtempSync(join(tmpdir(), "t231-users-"));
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
const mon = await freePort();
const name = `fleet-live-store-t231-proof-${tcp}`;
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
const liveShared = ():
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
const phase = () => String(liveShared()?.phase);

async function connz(state: "open" | "closed") {
  try {
    const r = await fetch(
      `http://127.0.0.1:${mon}/connz?auth=true&limit=1024&state=${state}`,
    );
    const j = (await r.json()) as {
      connections?: {
        authorized_user?: string;
        reason?: string;
        start: string;
      }[];
    };
    return (j.connections ?? []).filter(
      (c) => c.authorized_user === `${machine}-window`,
    );
  } catch {
    return [];
  }
}

// A timeline: every change of the window's phase, and the store's window connections.
let watching = true;
const timeline = (async () => {
  let last = "";
  while (watching) {
    const s = liveShared();
    const now = `${s?.phase} keys=${s?.keys ?? "-"}${s?.error ? ` · ${s.error}` : ""}`;
    if (now !== last) {
      note(`window: ${now}`);
      last = now;
    }
    await sleep(250);
  }
})();

async function until(
  f: () => boolean | Promise<boolean>,
  ms: number,
  what: string,
) {
  const s = Date.now();
  while (!(await f())) {
    if (Date.now() - s > ms) {
      note(`NOT SEEN within ${ms} ms: ${what}`);
      return false;
    }
    await sleep(250);
  }
  note(`seen after ${Date.now() - s} ms: ${what}`);
  return true;
}

const fails: string[] = [];
const check = (ok: boolean, what: string) => {
  note(`${ok ? "PASS" : "FAIL"}: ${what}`);
  if (!ok) fails.push(what);
};

async function fill() {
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
  const puts: [string, string, string][] = [];
  puts.push([
    "fleet",
    `${machine}._.machine`,
    JSON.stringify({ reachable: true, name: machine }),
  ]);
  puts.push([
    "fleet",
    `${machine}._.joined`,
    JSON.stringify({ machine, at: new Date().toISOString() }),
  ]);
  const k = small ? 0.05 : 1;
  const sds = 30;
  for (let s = 0; s < sds; s++)
    puts.push([
      "spacedocks",
      `${machine}.Proof${s}.listing`,
      JSON.stringify({ name: `Proof${s}`, path: `/proof/${s}`, remote: "" }),
    ]);
  for (let i = 0; i < 1640 * k; i++)
    puts.push([
      "agents",
      `${machine}.Proof${i % sds}.a${i}`,
      JSON.stringify({ id: `a${i}`, state: "done", note: pad(760) }),
    ]);
  for (let i = 0; i < 3033 * k; i++)
    puts.push([
      "decisions",
      `${machine}.Proof${i % sds}.P1.T${i}.D1`,
      JSON.stringify({
        kind: "hold",
        id: `P1.T${i}.D1`,
        state: "answered",
        answer: "Yes",
        prompt: pad(900),
      }),
    ]);
  for (let s = 0; s < sds; s++)
    puts.push([
      "tasks",
      `${machine}.Proof${s}.plan`,
      JSON.stringify({ title: `Proof${s} plan` }),
    ]);
  for (let i = 0; i < 12263 * k; i++)
    puts.push([
      "tasks",
      `${machine}.Proof${i % sds}.P1.SS1.SH1.T${i}`,
      JSON.stringify({
        id: `P1.SS1.SH1.T${i}`,
        level: "task",
        title: `Task ${i}`,
        status: i % 3 ? "done" : "backlog",
        body: pad(700),
      }),
    ]);
  for (let i = 0; i < 125; i++)
    puts.push([
      "spend",
      `${machine}._.d${i}`,
      JSON.stringify({ day: i, usd: 1 }),
    ]);
  for (let i = 0; i < puts.length; i += 400)
    await Promise.all(
      puts.slice(i, i + 400).map(([b, key, v]) => kvPut(feed, b, key, v)),
    );
  feed.close();
  const bytes = puts.reduce((n, p) => n + p[2].length, 0);
  note(`store filled: ${puts.length} keys, ${(bytes / 1e6).toFixed(1)} MB`);
  return puts.length;
}

async function openWindow(tag: string, pageView?: Record<string, string>) {
  appHome = mkdtempSync(join(tmpdir(), `fh-t231-${tag}-`));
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
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t231-${tag}-${process.pid}`,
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

try {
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
      "-p",
      `127.0.0.1:${mon}:8222`,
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
  const total = await fill();
  writeFileSync(
    join(home, "live-store", "join.json"),
    JSON.stringify({
      machine,
      hub: "local",
      host: "127.0.0.1",
      tcpPort: tcp,
      wsPort: wsp,
      joinedAt: new Date().toISOString(),
    }),
  );

  // ---- A: the first poll of a full store
  await openWindow("a", { kind: "tasks-page" });
  const tA = Date.now();
  const liveA = await until(
    () => phase() === "live",
    120_000,
    "A: the first poll finished",
  );
  check(
    liveA,
    `A: the first poll of the full store finished (${Date.now() - tA} ms)`,
  );
  const closedA = await connz("closed");
  const cut = closedA.filter((c) => c.reason !== "Client Closed");
  note(
    `A: window connections closed: ${closedA.length} (${[...new Set(closedA.map((c) => c.reason))].join(", ") || "none"})`,
  );
  check(
    cut.length === 0,
    "A: the store never cut the window (no Write Error, no slow consumer)",
  );
  note(`A: window holds ${liveShared()?.keys} keys of ${total}`);
  check((liveShared()?.keys ?? 0) >= total, "A: the window holds every key");
  await sleep(2000);
  shot("A-tasks-live");

  // ---- B: the store stopped for a minute: the next poll fails, the values stay, the store started: live again
  spawnSync("docker", ["stop", "-t", "1", name]);
  note("B: store stopped");
  const sawB = await until(
    () => phase() === "down",
    150_000,
    "B: a poll failed (the window says so)",
  );
  check(sawB, "B: the next poll sees the store gone");
  check(
    (liveShared()?.keys ?? 0) >= total,
    `B: every value kept (${liveShared()?.keys})`,
  );
  await sleep(3000);
  shot("B1-store-stopped-as-of-banner");
  await sleep(45_000);
  spawnSync("docker", ["start", name]);
  const tB = Date.now();
  const backB = await until(
    () => phase() === "live",
    60_000,
    "B: live again after the store started",
  );
  check(
    backB,
    `B: live again within a minute of the store starting (${Date.now() - tB} ms)`,
  );
  await sleep(2000);
  shot("B2-store-back-banner-gone");

  // ---- C: the store frozen (the socket stays open and nothing answers): the poll ends by its time limits
  spawnSync("docker", ["pause", name]);
  note("C: store frozen (docker pause)");
  const sawC = await until(
    () => phase() === "down",
    160_000,
    "C: a poll against the frozen store failed",
  );
  check(sawC, "C: a frozen store never leaves the window waiting");
  spawnSync("docker", ["unpause", name]);
  const tC = Date.now();
  const backC = await until(
    () => phase() === "live",
    60_000,
    "C: live again after the store came back",
  );
  check(backC, `C: live again within a minute (${Date.now() - tC} ms)`);
  await closeWindow();
} finally {
  watching = false;
  await timeline;
  if (kid) await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);
  note(fails.length ? `FAILED: ${fails.join(" | ")}` : "ALL PASSED");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(users, { recursive: true, force: true });
  rmSync(tree, { recursive: true, force: true });
}
