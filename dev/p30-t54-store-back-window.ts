// Task P30.SS1.SH1.T54 proof: the real FleetView window, hidden, on a Herdr home, a fleet home, a herdr-core and a
// spacedock of its own. The owner's window, core, watcher and live store are never touched, and no Docker is asked.
//   bun dev/p30-t54-store-back-window.ts <out folder>
//   1. The real guard (src/livestore-guard.ts) looks at a stand-in container that ends and starts: it queues one notice.
//   2. A notice is a wake: the watcher types it into the First Mate's terminal, and the Mailbox does not show wakes. So
//      the First Mate's part is played here: the queued words, unchanged, go to the owner with `fleetctl say`.
//   3. Pictures: dashboard, decisions, tasks, and the mailbox with the notice open.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { GUARD_EVERY_MS, guardLiveStore } from "../src/livestore-guard.ts";
import { storeDir } from "../src/livestore-users.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t54-shots");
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

const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-t54w-")));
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

/** The real guard over a container that runs, ends and is started again; the queue's one notice. */
async function notice(): Promise<string> {
  mkdirSync(storeDir(home), { recursive: true });
  writeFileSync(join(storeDir(home), "docker-compose.yml"), "");
  const iso = (t: number) => new Date(t).toISOString();
  let now = Date.now() - 5 * 60_000;
  const box = {
    Status: "running",
    Running: true,
    StartedAt: iso(now - 3_600_000),
    FinishedAt: "0001-01-01T00:00:00Z",
  };
  const look = async () => {
    now += GUARD_EVERY_MS;
    await guardLiveStore({
      fleetHome: home,
      wakes: wakeQueuePaths(home),
      container: "fc-t54-stand-in",
      now: () => now,
      docker: async (args) => {
        if (args[0] === "start")
          Object.assign(box, {
            Status: "running",
            Running: true,
            StartedAt: iso(now),
          });
        return { code: 0, stdout: JSON.stringify(box), stderr: "" };
      },
    });
  };
  await look();
  Object.assign(box, {
    Status: "exited",
    Running: false,
    FinishedAt: iso(now + 2000),
  });
  for (let i = 0; i < 4; i++) await look();
  const queued = listPending(wakeQueuePaths(home));
  check(
    queued.length === 1 && queued[0]?.state === "live store back",
    `the guard queued one notice: ${queued.map((w) => w.line).join(" | ")}`,
  );
  return String(queued[0]?.line);
}

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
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
  const line = await notice();
  fleetctl("say", "admiral", line, "--from", "first-mate", "--root", dock);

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
    name: `fc-proof-t54-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; call(app, ["status"]).code !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  call(app, ["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(4000);

  // First: until a new home's project list is read (about half a minute), every other page is empty too.
  go("mailbox");
  const listed = () =>
    JSON.stringify(shared()["mp.mailboxLast"] ?? "").includes(
      "the live store on the Mac is back",
    );
  for (let i = 0; i < 360 && !listed(); i++) await sleep(250);
  check(listed(), "the window's mailbox list holds the notice");
  await sleep(4000); // the list is saved a moment before the page itself has it; opened too soon, nothing opens
  // It asks nothing, so it is under "All open", not "Needs you"; opening it goes to that tab.
  call(app, ["do", "fleet-view.mailbox-open:the live store on the Mac"]);
  await sleep(6000);
  shot("1-mailbox-notice");
  for (const [page, name] of [
    ["dashboard", "2-dashboard"],
    ["decisions", "3-decisions"],
    [`project:${slug}@tasks`, "4-tasks"],
  ] as const) {
    go(page);
    await sleep(5000);
    shot(name);
  }
  const errors = call(app, ["status"]).text.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? e.message : String(e)}`);
} finally {
  win?.close();
  await sleep(1000);
  core?.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
note(failed === 0 ? "all passed" : `${failed} failed`);
writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
process.exit(failed === 0 ? 0 : 1);
