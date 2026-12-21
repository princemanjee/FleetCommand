// Task P10.SS1.SH1.T223 proof: the real Herdr window with this checkout's FleetView answers a decision drawn from the live
// store when the store holds the decision but not its spacedock's listing, as both windows did on 21 Dec (stuck part way
// through the first load: decisions in, no listing, so no folder, and every Record decision said
// "not inside a git repository: .").
// A private herdr-core, a Herdr home and a fleet home of their own, a throwaway spacedock with one test decision and a
// throwaway nats-server in Docker (the window signs in with this machine's livestore-window password, hashed here), so
// the owner's window, fleet home, store and projects are never touched. The window sits off every screen.
// Rounds, each a fresh window, the dialog opened with `decide:<id>` and Record decision pressed with `form-submit`:
//   1. main's copies of the changed files: the answer fails, the decision stays open;
//   2. this checkout: the answer is recorded, the decision leaves the page.
//   bun dev/t223-live-root-window.ts <out folder>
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

const out = resolve(process.argv[2] ?? "t223-shots");
mkdirSync(out, { recursive: true });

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
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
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

// The fleet home of the proof: this machine's livestore-window metadata record only, and the throwaway spacedock.
const tree = mkdtempSync(join(tmpdir(), "fc-t223-"));
const home = join(tree, "home");
mkdirSync(join(home, "live-store"), { recursive: true });
const records = JSON.parse(
  readFileSync(join(realHome, "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(records.filter((r) => r.name === "livestore-window")),
);
const machine = (
  JSON.parse(
    readFileSync(join(realHome, "live-store", "join.json"), "utf8"),
  ) as {
    machine: string;
  }
).machine;
const SD = "T223proof";
const repo = join(tree, SD);
const ID = "P1.SS1.SH1.T1.D1";
const TASK = "P1.SS1.SH1.T1";
const fc = (args: string[], cwd = repo) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: home },
  });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
};
const stillOpen = () => {
  const r = fc(["hold", "list", "--json", "--root", repo]);
  try {
    return (JSON.parse(r.out) as { id: string }[]).some((h) => h.id === ID);
  } catch {
    return null;
  }
};

mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
spawnSync(
  "git",
  [
    "-c",
    "user.name=proof",
    "-c",
    "user.email=proof@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ],
  {
    cwd: repo,
  },
);
note(`commission: ${fc(["commission", "."]).out.split("\n").pop()}`);
note(
  `task: ${fc(["task", "add", "--adhoc", "--desc", "T223 proof task"]).out}`,
);
note(
  `hold: ${
    fc([
      "hold",
      TASK,
      "--prompt",
      "T223 proof: record this test decision",
      "--option",
      "Record it",
      "--reason",
      "Proves the answer saves.",
      "--option",
      "Leave it",
      "--reason",
      "Nothing changes.",
      "--recommend",
      "1",
      "--no-suggest",
      "--no-auto",
    ]).out
  }`,
);

// This machine's window password, hashed for the throwaway store. Held in memory only.
const pw = spawnSync(
  process.execPath,
  [cli, "secret", "get", "livestore-window"],
  { encoding: "utf8" },
);
if (pw.status !== 0)
  throw new Error("no livestore-window secret on this machine");
const windowPw = pw.stdout.replace(/\r?\n$/, "");
const feedPw = `feed-${Math.random().toString(36).slice(2)}`;
const users = mkdtempSync(join(tmpdir(), "t223-users-"));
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
const name = `fleet-live-store-t223-proof-${tcp}`;
const conf = join(repoRoot, "containers", "live-store", "nats.conf");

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
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};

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

// `old`: main's copies of the files this task changed, the code the owner's windows ran on 21 Dec.
async function openWindow(tag: string, old: boolean) {
  appHome = mkdtempSync(join(tmpdir(), `fh-t223-${tag}-`));
  core = startCore(hc, home);
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repoRoot, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  if (old)
    for (const f of [
      "decisions.js",
      "lib.js",
      "assimilationsview.js",
      "notifier.js",
    ]) {
      const r = spawnSync("git", ["show", `main:mods/fleet-view/${f}`], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 64 << 20,
      });
      if (r.status !== 0) throw new Error(`git show main:${f}: ${r.stderr}`);
      writeFileSync(join(appHome, "mods", "fleet-view", f), r.stdout);
    }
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
    name: `fc-proof-t223-${tag}-${process.pid}`,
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

async function round(tag: string, old: boolean) {
  note(`---- ${tag} (${old ? "main's code" : "this checkout"})`);
  await openWindow(tag, old);
  await until(
    () => sharedOf("mp.live")?.phase === "live",
    60_000,
    "the window is live on the throwaway store",
  );
  note(`window holds: ${JSON.stringify(sharedOf("mp.live"))}`);
  run(["do", `fleet-view.decide:${ID}`]);
  await until(
    () => sharedOf("mp.decisions")?.n === 1,
    20_000,
    "the Decisions page counts the test decision waiting",
  );
  await sleep(3000);
  shot(`${tag}-1-dialog`);
  run(["do", "fleet-view.form-submit"]);
  await sleep(8000);
  shot(`${tag}-2-after-record`);
  note(
    `page count after Record decision: ${JSON.stringify(sharedOf("mp.decisions"))}`,
  );
  note(`${ID} still open in the spacedock: ${stillOpen()}`);
  await closeWindow();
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
  // The decision and its task, as the watcher's feed puts them; no `<machine>.T223proof.listing` (the spacedock's folder).
  await kvPut(
    feed,
    "decisions",
    `${machine}.${SD}.${ID}`,
    JSON.stringify({
      kind: "hold",
      id: ID,
      title: `Decision: T223 proof task`,
      status: "blocked",
      parent: "P1.SS1.SH1",
      origin: TASK,
      prompt: "T223 proof: record this test decision",
      options: [
        {
          text: "Record it",
          recommended: true,
          reason: "Proves the answer saves.",
        },
        { text: "Leave it", reason: "Nothing changes." },
      ],
      reasons: "Proves the answer saves.",
    }),
  );
  await kvPut(
    feed,
    "tasks",
    `${machine}.${SD}.${TASK}`,
    JSON.stringify({
      id: TASK,
      title: "T223 proof task",
      status: "blocked",
      level: "task",
    }),
  );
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
  note(`${ID} open before: ${stillOpen()}`);
  await round("before", true);
  await round("after", false);
  feed.close();
} finally {
  if (kid) await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(users, { recursive: true, force: true });
  rmSync(tree, { recursive: true, force: true });
}
