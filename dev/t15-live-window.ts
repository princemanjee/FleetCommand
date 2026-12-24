// Window proof for task P30.SS1.SH1.T15: its change to the live store's feed (src/livestore-feed.ts now writes through
// FeedStore) seen in FleetView. Run on the Mac, from a checkout of the branch:
//   bun dev/t15-live-window.ts <new folder outside the temporary folders> <pictures folder> [--minutes 3]
// 1. This checkout's feed puts the Mac's own values into the real live store for some minutes, beside the watcher's. It
//    starts from a copy of the watcher's kept positions in a folder of its own, so the watcher's files are never written.
// 2. A window of its own (its own Herdr home and private core, never the owner's) shows this checkout's FleetView on the
//    real fleet home; the pages are pictured, with `fleetctl agent ls` and `livestore status` written beside them.
// The window is hidden, or shown with --show-window (only after the owner said yes). The delta sync is not joined and stays off.
// The pictures hold real values: never commit them.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { getFleetHome, listSpacedocks } from "../src/fleet-home.ts";
import { terminalAgentPass } from "../src/livestore-agents.ts";
import { createFeed } from "../src/livestore-feed.ts";
import { readSpendValues } from "../src/livestore-spend.ts";
import { statsSampler } from "../src/stats.ts";
import { getVersion } from "../src/version.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const realHome = getFleetHome({});
const note = (s: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);

async function feedFor(home: string) {
  mkdirSync(join(home, "live-store"), { recursive: true });
  for (const f of ["join.json", "positions.json", "plan-hashes.json"])
    copyFileSync(join(realHome, "live-store", f), join(home, "live-store", f));
  // What the feed reads from its fleet home into a listing. Without them the real listings lose their remotes and refused
  // routes, and the watcher does not put them back until a listing changes.
  mkdirSync(join(home, "director"));
  for (const f of ["strays.json", join("director", "refused-routes.json")])
    if (existsSync(join(realHome, f)))
      copyFileSync(join(realHome, f), join(home, f));
  const docks = () =>
    listSpacedocks({ fleetHome: realHome }).filter((s) => s.exists);
  const startedAt = new Date().toISOString();
  const stats = statsSampler(realHome);
  const feed = createFeed({
    fleetHome: home,
    secrets: { fleetHome: realHome },
    log: (l) => note(`feed: ${l}`),
    spacedocks: docks,
    agentPass: () =>
      terminalAgentPass(
        undefined,
        docks().map((s) => s.name),
      ),
    spendPass: () =>
      readSpendValues(async (args) => {
        const p = Bun.spawn(["bun", cli, ...args], {
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
        ]);
        return { code: await p.exited, stdout, stderr };
      }, new Date()),
    machinePass: () => ({
      version: getVersion(),
      os: process.platform,
      reachable: true,
      watcher: { pid: process.pid, startedAt },
      stats: stats(),
    }),
  });
  if (feed === null) throw new Error("this machine has not joined the store");
  let stop = false;
  process.on("SIGTERM", () => {
    stop = true;
  });
  let said = 0;
  while (!stop) {
    await feed.pass();
    if (Date.now() - said > 30_000) {
      said = Date.now();
      note(`feed: ${JSON.stringify(feed.status())}`);
    }
    await sleep(500);
  }
  note(`feed: stopped: ${JSON.stringify(feed.status())}`);
  feed.close();
  process.exit(0);
}

async function main(own: string, out: string, minutes: number) {
  if (process.platform !== "darwin") throw new Error("run this on the Mac");
  // The window is told what to do over a socket in its home, and macOS takes no socket path over 103 bytes.
  const appHome = own;
  const feedHome = `${own}-feed`;
  if (Buffer.byteLength(join(appHome, "herdr-app.sock")) > 103)
    throw new Error(`${own} is too long for the window's socket`);
  for (const d of [appHome, feedHome])
    if (existsSync(d)) throw new Error(`${d} is there already`);
  mkdirSync(appHome, { recursive: true });
  mkdirSync(out, { recursive: true });
  const hc = Bun.which("hc") as string;
  const fleetctl = Bun.which("fleetctl") as string;
  const app = findHerdrApp({ includeDefault: true }) as string;
  const kid = spawn(process.execPath, [import.meta.path, "--feed", feedHome], {
    stdio: "inherit",
  });
  const ended = new Promise<number | null>((r) => kid.on("exit", (c) => r(c)));
  let core: ReturnType<typeof startCore> | undefined;
  let win: ProofWindow | undefined;
  try {
    await sleep(minutes * 60_000);
    if (kid.exitCode !== null) throw new Error("the feed ended early");
    core = startCore(hc, realHome);
    const env: Record<string, string | undefined> = {
      ...core.env,
      HERDR_APP_HOME: appHome,
      HERDR_APP_PATH: app,
    };
    const run = (a: string[]) =>
      spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
    const lines: string[] = [];
    const code = runInstallCommand(["ui"], {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
      herdrHome: appHome,
      env,
      srcDir: resolve(import.meta.dir, "..", "src"),
      execPath: process.execPath,
      ask: () => false,
    });
    if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({ "frame.welcomed": "finished", layout: "fleet-view" }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [40, 40, 1900, 1100] }),
    );
    const ver = /(\d+\.\d+\.\d+)/.exec(run(["--version"]).stdout ?? "")?.[1];
    if (ver)
      writeFileSync(
        join(appHome, "update-notes.json"),
        JSON.stringify({ last_run: ver, presented: [ver] }),
      );
    win = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-proof-t15-${process.pid}`,
      show: showWindowFlag(),
      log: join(out, "window-output.log"),
    });
    for (let i = 0; run(["status"]).status !== 0; i++) {
      if (i > 240) throw new Error("no window");
      await sleep(250);
    }
    const shared = () => {
      try {
        return JSON.parse(
          readFileSync(join(appHome, "shared.json"), "utf8"),
        ) as Record<string, unknown>;
      } catch {
        return {}; // half written
      }
    };
    const phase = () => (shared()["mp.live"] as { phase?: string })?.phase;
    for (let i = 0; phase() !== "live"; i++) {
      if (i > 120) throw new Error(`the window is not live: ${phase()}`);
      await sleep(500);
    }
    for (const [page, cmd] of [
      ["dashboard", "fleet-view.dashboard"],
      ["agents", "fleet-view.explorer-agents"],
      ["tasks", "fleet-view.tasks-page"],
      ["machines", "fleet-view.go:machines"],
    ] as const) {
      run(["do", cmd]);
      await sleep(6000);
      const r = run(["shot", join(out, `${page}.png`)]);
      note(`picture ${page}.png ${r.status === 0 ? "taken" : r.stderr}`);
    }
    note(`window: mp.live ${JSON.stringify(shared()["mp.live"])}`);
    note(
      `window: ${run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0] ?? "no error list"}`,
    );
    for (const args of [
      ["agent", "ls"],
      ["livestore", "status"],
    ])
      console.log(
        `--- fleetctl ${args.join(" ")}\n${spawnSync(fleetctl, args, { encoding: "utf8", timeout: 60_000 }).stdout}`,
      );
  } finally {
    win?.close();
    core?.stop();
    kid.kill("SIGTERM");
    await Promise.race([ended, sleep(15_000)]);
  }
  // What the store holds now against what the records say it should. The records do not have what only a watcher knows (a
  // listing's remote, folder and berths), so main's own run names those keys too: compare the two.
  const dry = spawnSync("bun", [cli, "livestore", "rebuild", "--dry-run"], {
    encoding: "utf8",
    timeout: 120_000,
  });
  console.log(`--- livestore rebuild --dry-run\n${dry.stdout}${dry.stderr}`);
  process.exit(0);
}

const [a = "", b = ""] = process.argv.slice(2);
const at = process.argv.indexOf("--minutes");
if (a === "--feed") await feedFor(resolve(b));
else if (a !== "" && b !== "")
  await main(resolve(a), resolve(b), at < 0 ? 3 : Number(process.argv[at + 1]));
else throw new Error("name a new folder and a pictures folder");
