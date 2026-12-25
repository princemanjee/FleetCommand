// Task P30.SS1.SH1.T36 proof: real hidden Herdr window with a stand-in store, own fleet home, own Herdr home,
// and a throwaway commissioned spacedock. Runs the four Try it steps in both layouts (fleet-view and fleet-view-lcars)
// and saves pictures of chat, dashboard, decisions, mailbox, and tasks under .fleet/shots/P30.SS1.SH1.T36.
//   bun dev/p30-t36-chat-window.ts [.fleet/shots/P30.SS1.SH1.T36]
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
import { getFleetHome } from "../src/fleet-home.ts";
import { selfCore } from "../src/fleet-roster.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { nameToken } from "../src/livestore-keys.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? ".fleet/shots/P30.SS1.SH1.T36");
mkdirSync(out, { recursive: true });
const cliPath = resolve(import.meta.dir, "..", "src", "cli.ts");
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

const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-t36-win-")));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const dock = join(tree, "demo-dock");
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
const fleet = (a: string[], cwd = dock) => {
  const r = spawnSync(process.execPath, [cliPath, ...a], {
    env,
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  if (r.status !== 0)
    throw new Error(`fleetctl ${a.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const go = (page: string) => run(["do", `fleet-view.go:${page}`]);
const shot = (name: string) => {
  const r = run(["shot", join(out, `${name}.png`)]);
  check(
    r.status === 0,
    `shot ${name}.png${r.status === 0 ? "" : `: ${r.stderr}`}`,
  );
};
async function until(f: () => boolean, ms: number, what: string) {
  const from = Date.now();
  while (!f()) {
    if (Date.now() - from > ms) {
      check(false, `${what}: not within ${ms} ms`);
      return;
    }
    await sleep(100);
  }
  check(true, `${what} (${Date.now() - from} ms)`);
}

// ---- Stand-in store (same pattern as dev/t37-roster-window.ts)
const store = new FakeStore();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, srv) {
    if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
    return new Response("t36 proof store", { status: 400 });
  },
  websocket: {
    open(ws) {
      void (async () => {
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          ws.send(b);
        }
      })();
    },
    message(ws, m) {
      void ws.data.s.write(
        typeof m === "string" ? m : new TextDecoder().decode(m),
      );
    },
    close(ws) {
      ws.data.s.close();
    },
  },
});

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let opened = 0;
const openWindow = async () => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t36-${++opened}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
};
const switchLayout = async (name: string) => {
  run(["do", "layout.switch", "--name", name]);
  await sleep(1000);
  win?.close();
  await sleep(1500);
  await openWindow();
  await sleep(4000);
};
const stop = async () => {
  try {
    win?.close();
  } catch {}
  await sleep(500);
  core?.stop();
  void server.stop(true);
};

const readLedger = () =>
  readFileSync(join(dock, ".fleet", "ledger", "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(
      (l) =>
        JSON.parse(l) as {
          id: string;
          kind: string;
          data?: Record<string, unknown>;
        },
    );

const captureAllPages = async (slug: string, tag: string) => {
  // Chat (project view with right panel open)
  run(["do", "fleet-view.chat-full"]);
  go(`project:${slug}`);
  await sleep(2500);
  shot(`chat-${tag}`);
  run(["do", "fleet-view.chat-full"]); // restore split view

  go("dashboard");
  await sleep(2500);
  shot(`dashboard-${tag}`);

  go("decisions");
  await sleep(2500);
  shot(`decisions-${tag}`);

  go("mailbox");
  await until(
    () => {
      const last = shared()["mp.mailboxLast"] as
        | { items?: unknown[] }
        | undefined;
      return Array.isArray(last?.items) && last.items.length > 0;
    },
    25_000,
    `mailbox list loaded (${tag})`,
  );
  await sleep(1500);
  shot(`mailbox-${tag}`);

  go(`project:${slug}@tasks`);
  await sleep(2500);
  shot(`tasks-${tag}`);
};

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(dock, { recursive: true });
  try {
    const names = JSON.parse(
      readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
    ) as { name: string }[];
    writeFileSync(
      join(home, "secrets.json"),
      JSON.stringify(names.filter((x) => x.name === "livestore-window")),
    );
  } catch {
    writeFileSync(join(home, "secrets.json"), "[]");
  }

  // Commission throwaway spacedock and seed plan + questions
  spawnSync("git", ["init", "-q"], { cwd: dock });
  spawnSync("git", ["config", "user.name", "t"], { cwd: dock });
  spawnSync("git", ["config", "user.email", "t@example.invalid"], {
    cwd: dock,
  });
  spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], {
    cwd: dock,
  });
  fleet(["commission", dock]);
  fleet([
    "say",
    "admiral",
    "Install package v1?",
    "--from",
    "first-mate",
    "--root",
    dock,
  ]);
  const thInstall = String(readLedger().at(-1)?.id);
  fleet([
    "say",
    "admiral",
    "received status update",
    "--from",
    "first-mate",
    "--thread",
    thInstall,
    "--root",
    dock,
  ]);
  fleet([
    "say",
    "admiral",
    "Install package v2 instead?",
    "--from",
    "first-mate",
    "--thread",
    thInstall,
    "--root",
    dock,
  ]);
  fleet([
    "say",
    "admiral",
    "Deploy preview now?",
    "--from",
    "first-mate",
    "--root",
    dock,
  ]);
  const thSecond = String(readLedger().at(-1)?.id);
  fleet([
    "say",
    "admiral",
    "Publish release notes?",
    "--from",
    "first-mate",
    "--root",
    dock,
  ]);
  const thThird = String(readLedger().at(-1)?.id);
  note(`seeded thInstall=${thInstall} thSecond=${thSecond} thThird=${thThird}`);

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
  if (self === null) throw new Error("private core says no name");
  const HERE = nameToken(self.name);

  writeJoin(home, {
    machine: HERE,
    hub: HERE,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  store.put("fleet", `${HERE}._.machine`, {
    reachable: true,
    version: getVersion(),
    os: "x",
    watcher: { lastPassAt: new Date().toISOString() },
  });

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

  const slug = `local:demo-dock`;
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      "mp.project": slug,
      "fv.copyHome": home,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );

  // Step 1: Open hidden window and capture chat with two questions in one thread (only newest has buttons)
  await openWindow();
  await until(
    () => (shared()["mp.live"] as { phase?: string })?.phase === "live",
    30_000,
    "window connected to stand-in store",
  );
  go(`project:${slug}`);
  await sleep(3000);
  run(["do", "fleet-view.chat-full"]);
  await sleep(1500);
  shot("1-try-ask-twice-fleet-view");

  // Step 2: Answer via the real chat composer (chat-say -> sayNow -> optimistic this.sent) and capture within 1 s
  run(["do", "fleet-view.chat-say:install all"]);
  await sleep(900);
  shot("2-try-answered-1s-fleet-view");
  await sleep(2500); // allow fleetctl say & chat reload to settle
  shot("2b-try-answered-settled-fleet-view");

  // Step 3: Mark the still-open thInstall done with fleetctl mailbox mark while thSecond stays open
  fleet(["mailbox", "mark", thInstall, "--done"]);
  run(["do", "fleet-view.chat-full"]);
  go("mailbox");
  await sleep(4500);
  go(`project:${slug}`);
  await sleep(2500);
  run(["do", "fleet-view.chat-full"]);
  await sleep(1000);
  shot("3-try-marked-done-fleet-view");

  // Step 4: Reload window and verify buttons stay gone
  run(["do", "fleet-view.chat-full"]);
  win?.close();
  await sleep(1500);
  await openWindow();
  go(`project:${slug}`);
  await sleep(3000);
  run(["do", "fleet-view.chat-full"]);
  await sleep(1500);
  const sh4 = shared();
  note(
    `step4 shared: mailboxN=${JSON.stringify(sh4["mp.mailboxN"])} bySlug=${JSON.stringify(sh4["mp.mailboxBySlug"])} decisions=${JSON.stringify(sh4["mp.decisions"])} mbSaved=${JSON.stringify(sh4["mp.mbSaved"])?.slice(0, 800)}`,
  );
  shot("4-try-after-reload-fleet-view");
  run(["do", "fleet-view.chat-full"]);

  // Capture all 5 pages in fleet-view layout
  await captureAllPages(slug, "fleet-view");

  // Switch to fleet-view-lcars layout and capture all 5 pages
  await switchLayout("fleet-view-lcars");
  await captureAllPages(slug, "lcars");

  const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `window reports ${errors}`);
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
