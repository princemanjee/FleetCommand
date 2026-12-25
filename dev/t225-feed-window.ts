// Task P10.SS1.SH1.T225 proof: the real FleetView window, hidden, on a Herdr home, a fleet home, a herdr-core and a
// spacedock of its own, and a throwaway live store in Docker on 127.0.0.1. The owner's window, core, watcher and live
// store are never touched. Of the real fleet home only the record that names the window's secret is read.
//   bun dev/t225-feed-window.ts <out folder>
//   1. The feeds run in their own thread, as in the watcher (src/feeds.ts); the window opens on the project's tasks.
//   2. A task's title is changed in the plan. The window reads the store every 5 minutes and at once on a click (the
//      owner's D35), so the page is left and opened again a second later: the new title is there.
//   3. Pictures: the tasks before and after, and the dashboard.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startFeeds } from "../src/feeds.ts";
import { getFleetHome } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { connectNats } from "../src/livestore-nats.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t225-shots");
mkdirSync(out, { recursive: true });
const repo = resolve(import.meta.dir, "..");
const src = join(repo, "src");
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined || app === undefined)
  throw new Error("hc and herdr-app must be on this machine");
const realHome = getFleetHome();
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const t0 = Date.now();
const log: string[] = [];
let failed = 0;
const note = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(log.at(-1));
};
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-t225w-")));
const home = join(tree, "fleet");
const appHome = join(tree, "herdr");
const dock = join(tree, "demo-dock");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
};
const call = (program: string, args: string[], cwd = tree) => {
  const r = spawnSync(program, args, {
    env,
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const must = (program: string, args: string[], cwd?: string) => {
  const r = call(program, args, cwd);
  if (r.code !== 0) throw new Error(`${args.join(" ")}: ${r.text}`);
  return r.text;
};
const fleetctl = (...args: string[]) =>
  must(process.execPath, [join(src, "cli.ts"), ...args], dock);
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const go = (page: string) => call(app, ["do", `fleet-view.go:${page}`]);
const shot = (name: string) => {
  const r = call(app, ["shot", join(out, `${name}.png`)]);
  check(
    r.code === 0,
    `picture ${name}.png${r.code === 0 ? "" : `: ${r.text}`}`,
  );
};

const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const planFile = join(dock, ".fleet", "ledger", "plan.json");
const planWith = (title: string) => {
  const items = [
    ["P1", "epic", "Live values", undefined],
    ["P1.SS1", "feature", "The feed", "P1"],
    ["P1.SS1.SH1", "sprint", "Within a second", "P1.SS1"],
    ["P1.SS1.SH1.T1", "task", title, "P1.SS1.SH1"],
    ["P1.SS1.SH1.T2", "task", "A task that does not change", "P1.SS1.SH1"],
  ].map(([id, level, t, parent]) => ({
    id,
    level,
    title: t,
    status: "backlog",
    ...(parent ? { parent } : {}),
  }));
  writeFileSync(`${planFile}.x`, JSON.stringify({ version: 1, items }));
  renameSync(`${planFile}.x`, planFile);
};
const store = `fleet-t225-window-${process.pid}`;
const live = () =>
  (shared()["mp.live"] ?? {}) as { phase?: string; liveAt?: number };

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let feeds: ReturnType<typeof startFeeds> | undefined;
try {
  const git = (...a: string[]) => must("git", ["-C", repo, ...a]);
  const dirty = git("status", "--porcelain");
  note(
    `commit ${git("rev-parse", "HEAD")}${dirty === "" ? "" : " (NOT CLEAN)"}`,
  );
  mkdirSync(home, { recursive: true });
  mkdirSync(dock, { recursive: true });
  must("git", ["init", "-q"], dock);
  must("git", ["config", "user.name", "t"], dock);
  must("git", ["config", "user.email", "t@example.invalid"], dock);
  must("git", ["commit", "-q", "--allow-empty", "-m", "init"], dock);
  fleetctl("commission", dock);
  const [tcp, ws] = [await freePort(), await freePort()];
  writeFileSync(
    join(tree, "nats.conf"),
    'port: 4222\nmax_payload: 64MB\njetstream { store_dir: "/data" }\nwebsocket { port: 8080, no_tls: true }\n',
  );
  must("docker", [
    "run",
    "-d",
    "--name",
    store,
    "-p",
    `127.0.0.1:${tcp}:4222`,
    "-p",
    `127.0.0.1:${ws}:8080`,
    "-v",
    `${tree}/nats.conf:/n.conf:ro`,
    "nats:2.15.4-alpine",
    "-c",
    "/n.conf",
  ]);
  for (let i = 0; ; i++) {
    try {
      (
        await connectNats(`nats://127.0.0.1:${tcp}`, { user: "x", pass: "x" })
      ).close();
      break;
    } catch (e) {
      if (i > 50) throw e;
      await sleep(200);
    }
  }
  const records = JSON.parse(
    readFileSync(join(realHome, "secrets.json"), "utf8"),
  ) as { name: string }[];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(records.filter((r) => r.name === "livestore-window")),
  );
  writeJoin(home, {
    machine: "t225-proof",
    hub: "t225-proof",
    host: "127.0.0.1",
    tcpPort: tcp,
    wsPort: ws,
    joinedAt: new Date().toISOString(),
  });
  planWith("Title before the write");
  feeds = startFeeds({
    fleetHome: home,
    connect: null,
    password: "x",
    log: (l) => note(`feeds: ${l}`),
  });
  check(feeds.threaded(), "the feeds run in their own thread");

  core = startCore(hc, home);
  env = { ...env, ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: src,
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  const slug = "local:demo-dock";
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": slug,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t225-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; call(app, ["status"]).code !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  call(app, ["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(4000);

  const tasks = `project:${slug}@tasks`;
  go(tasks);
  for (let i = 0; i < 240 && live().phase !== "live"; i++) await sleep(250);
  check(live().phase === "live", "the window has read the store");
  await sleep(6000);
  shot("1-tasks-before");
  go("dashboard");
  await sleep(4000);
  shot("2-dashboard");
  planWith("Title written a second before the click");
  await sleep(1000);
  const clicked = Date.now();
  go(tasks);
  for (let i = 0; i < 80 && !((live().liveAt ?? 0) > clicked); i++)
    await sleep(250);
  check(
    (live().liveAt ?? 0) > clicked,
    `the window read the store ${(live().liveAt ?? 0) - clicked} ms after the click`,
  );
  await sleep(4000);
  shot("3-tasks-after");
  const errors = call(app, ["status"]).text.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  win?.close();
  await feeds?.stop();
  spawnSync("docker", ["rm", "-f", store]);
  await sleep(1000);
  core?.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
note(failed === 0 ? "all passed" : `${failed} failed`);
writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
process.exit(failed === 0 ? 0 : 1);
