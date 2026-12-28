// Ticket G6 (task P30.SS2.SH1.T6) proof: two hidden Herdr windows on one made-up fleet. A Task's title is changed, then
// its status, by fleetctl; each window must show the change within seconds, without a click on its page. Nothing of the
// real fleet, the owner's window or core is read or touched: a fleet home, a project, a private core and two Herdr homes
// of its own, the check's in-memory live store (test/fake-live-store.ts) filled by the watcher's own feed code, and the
// check's stand-ins for this computer's name and the secret store (dev/window-check-preload.ts).
//   bun dev/window-check-two-windows.ts <out folder>
// What a window shows is read from the words it drew (mods/fleet-view/words.js); a picture of each is saved too.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { listSpacedocks } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { createFeed } from "../src/livestore-feed.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { selfCommand } from "../src/self-command.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { findProgram } from "./find-program.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { preloadOption } from "./window-check-preload.ts";
import { feedStoreOver } from "./window-check-store.ts";

const out = resolve(process.argv[2] ?? "two-windows");
mkdirSync(out, { recursive: true });
const hc = findProgram("hc") as string;
const app = findHerdrApp({ includeDefault: true }) as string;
if (!hc || !app) throw new Error("hc and herdr-app must be on this machine");
const win = process.platform === "win32";

// Not under the person's home folder: a page that shows a path must not show their name.
const parent = (win && process.env.PUBLIC) || tmpdir();
const tree = mkdtempSync(join(parent, "fc-two-"));
const home = join(tree, "home");
const fleetHome = join(tree, "fleet");
const bin = join(tree, "bin");
const repo = join(home, "sample-shop");
const HOST = "sample-pc";
for (const d of [home, fleetHome, bin, repo]) mkdirSync(d, { recursive: true });
const self = selfCommand();
const fleetctl = join(bin, win ? "fleetctl.cmd" : "fleetctl");
writeFileSync(
  fleetctl,
  win
    ? `@echo off\r\n${self.map((a) => `"${a}"`).join(" ")} %*\r\n`
    : `#!/bin/sh\nexec ${self.map((a) => `'${a}'`).join(" ")} "$@"\n`,
  { mode: 0o755 },
);

type Env = Record<string, string | undefined>;
const env: Env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) =>
      !/^(path|HC_SOCKET|HC_TERMINAL_SOCKET|HC_TERMINAL_ID|HC_SCOPE|FLEET_COMMANDER_TASK|FLEET_OWNER_INPUTS_COPY_DIR|CLAUDE_CONFIG_DIR)$/i.test(
        k,
      ),
  ),
);
Object.assign(env, {
  PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
  HOME: home,
  USERPROFILE: home,
  FLEET_HOME: fleetHome,
  [win ? "LOCALAPPDATA" : "XDG_STATE_HOME"]: join(tree, "state"),
  HC_SESSION: `two${process.pid.toString(36)}`,
  BUN_OPTIONS: preloadOption(),
  FLEET_WINDOW_CHECK_HOST: HOST,
  FLEET_WINDOW_CHECK_SECRETS: join(tree, "secret-values.json"),
  FLEETCTL_NO_LIMITS: "1",
  FLEETCTL_NO_ICON: "1",
  FLEETCTL_NO_ALERTS: "1",
  FLEETCTL_NO_ROSTER_SYNC: "1",
  FLEETCTL_NO_HOME_PULL: "1",
  FLEETCTL_NO_SIGNING_CHECK: "1",
});

const log: string[] = [];
const note = (s: string) => {
  log.push(s.split(tree).join("<run folder>"));
  console.log(log.at(-1));
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

/** A program run without holding this one up: the store in this program must go on answering. */
function run(
  cmd: string,
  args: string[],
  e: Env = env,
  cwd = repo,
): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const kid = spawn(cmd, args, { cwd, env: e, windowsHide: true });
    let text = "";
    kid.stdout.on("data", (b) => {
      text += b;
    });
    kid.stderr.on("data", (b) => {
      text += b;
    });
    const stop = setTimeout(() => kid.kill(), 120_000);
    const end = (code: number) => {
      clearTimeout(stop);
      done({ code, out: text });
    };
    kid.on("error", () => end(1));
    kid.on("close", (c) => end(c ?? 1));
  });
}
async function must(cmd: string, args: string[], e: Env = env, cwd = repo) {
  const r = await run(cmd, args, e, cwd);
  if (r.code !== 0)
    throw new Error(`${args.slice(0, 3).join(" ")}: ${r.out.slice(0, 400)}`);
  return r.out;
}
const [selfCmd, ...selfPre] = self as [string, ...string[]];
const fc = (args: string[]) => must(selfCmd, [...selfPre, ...args]);

interface Win {
  name: string;
  appHome: string;
  env: Env;
  proof?: ProofWindow;
  tag: number;
}
const windows: Win[] = [];
const app_ = (w: Win, args: string[]) => run(app, args, w.env);

/** Every word the window has drawn, after it was asked for them now. */
async function words(w: Win): Promise<string> {
  const tag = `t${++w.tag}`;
  await app_(w, ["do", `fleet-view.words:${tag}`]);
  const file = join(
    w.appHome,
    "mods",
    "fleet-view",
    ".gen",
    "window-words.json",
  );
  for (let i = 0; i < 40; i++) {
    try {
      const got = JSON.parse(readFileSync(file, "utf8")) as {
        tag?: string;
        parts?: { words?: string[] }[];
      };
      if (got.tag === tag)
        return (got.parts ?? []).flatMap((p) => p.words ?? []).join(" ");
    } catch {
      // not written yet, or half written
    }
    await sleep(50);
  }
  return "";
}

/** Seconds until both windows show what `has` looks for, counted from `from`; each window's own time. */
async function seen(
  what: string,
  has: (text: string) => boolean,
  from: number,
) {
  const at = new Map<string, number>();
  while (at.size < windows.length && Date.now() - from < 30_000) {
    for (const w of windows)
      if (!at.has(w.name) && has(await words(w)))
        at.set(w.name, (Date.now() - from) / 1000);
    await sleep(100);
  }
  for (const w of windows) {
    const s = at.get(w.name);
    check(
      s !== undefined && s <= 10,
      `${w.name} shows ${what} ${s === undefined ? "not within 30 s" : `after ${s.toFixed(1)} s`}`,
    );
  }
}
const picture = async (name: string) => {
  for (const w of windows)
    await app_(w, ["shot", join(out, `${name}-${w.name}.png`)]);
};

const store = new FakeStore();
const sockets = new WeakMap<object, ReturnType<FakeStore["connect"]>>();
const server = Bun.serve<object>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, srv) {
    return srv.upgrade(req, { data: {} })
      ? undefined
      : new Response("a made-up live store", { status: 404 });
  },
  websocket: {
    open(ws) {
      const s = store.connect();
      sockets.set(ws, s);
      void (async () => {
        for (;;) {
          const b = await s.read();
          if (b === null) return;
          ws.send(b);
        }
      })();
    },
    message(ws, m) {
      void sockets
        .get(ws)
        ?.write(typeof m === "string" ? m : new TextDecoder().decode(m));
    },
    close(ws) {
      sockets.get(ws)?.close();
    },
  },
});

let coreUp = false;
let timer: ReturnType<typeof setInterval> | undefined;
try {
  for (const a of [
    ["init", "-q"],
    [
      "-c",
      "user.email=s@x",
      "-c",
      "user.name=s",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "start",
    ],
  ])
    await must("git", a);
  writeFileSync(
    join(fleetHome, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: HOST,
      name: HOST,
      // Never the default router address, which on a fleet's computer is the real router.
      starfleet_command: "http://127.0.0.1:1",
    }),
  );
  writeFileSync(join(fleetHome, "fleet.name"), `${HOST}\n`);
  await fc(["commission", repo]);
  await fc(["plan", "init"]);
  await fc(["plan", "add", "--level", "epic", "--title", "Sample planet"]);
  for (const [level, under, title] of [
    ["feature", "P1", "Sample station"],
    ["sprint", "P1.SS1", "Sample ship"],
    ["task", "P1.SS1.SH1", "Paint the old sign"],
    ["task", "P1.SS1.SH1", "Order the new lamp"],
  ] as const)
    await fc([
      "plan",
      "add",
      "--level",
      level,
      "--parent",
      under,
      "--title",
      title,
    ]);

  // A private core, named after the sample machine and never after this computer.
  await must(hc, ["server", "start"]);
  coreUp = true;
  await must(hc, ["server", "stop"]);
  const coreFile = join(
    tree,
    "state",
    "herdr-core",
    env.HC_SESSION as string,
    "core.json",
  );
  writeFileSync(
    coreFile,
    JSON.stringify({
      ...JSON.parse(readFileSync(coreFile, "utf8")),
      name: HOST,
    }),
  );
  await must(hc, ["server", "start"]);

  writeJoin(fleetHome, {
    machine: HOST,
    hub: HOST,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  await fc(["secret", "set", "livestore-window", "made-up", "--kind", "token"]);
  const feed = createFeed({
    fleetHome,
    to: {
      machine: HOST,
      dir: join(fleetHome, "live-store"),
      open: async () => feedStoreOver(store),
    },
    spacedocks: () => listSpacedocks({ fleetHome }),
    machinePass: () => ({
      version: getVersion(),
      os: process.platform,
      reachable: true,
      watcher: { pid: process.pid, startedAt: new Date().toISOString() },
    }),
  });
  if (feed === null) throw new Error("the feed did not start");
  let passing = false;
  const pass = async () => {
    if (passing) return;
    passing = true;
    try {
      await feed.pass();
    } finally {
      passing = false;
    }
  };
  await pass();
  timer = setInterval(() => void pass(), 1000);

  for (const name of ["window-a", "window-b"]) {
    const appHome = join(tree, name);
    const e: Env = { ...env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
    const said: string[] = [];
    const code = runInstallCommand(["ui"], {
      out: (l) => said.push(l),
      err: (l) => said.push(l),
      herdrHome: appHome,
      env: e,
      srcDir: resolve(import.meta.dir, "..", "src"),
      execPath: process.execPath,
      ask: () => false,
    });
    if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
    writeFileSync(
      join(appHome, "mods", "fleet-view", "fleetctl.json"),
      JSON.stringify({ command: fleetctl, args: [] }),
    );
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.windowCheck": true,
        "mp.project": "local:sample-shop",
        layout: "fleet-view-lcars",
      }),
    );
    const version = ((await run(app, ["--version"], e)).out.match(
      /\d+\.\d+\.\d+/,
    ) ?? [""])[0];
    writeFileSync(
      join(appHome, "update-notes.json"),
      JSON.stringify({ last_run: version, presented: [version] }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1100] }),
    );
    const w: Win = { name, appHome, env: e, tag: 0 };
    windows.push(w);
    w.proof = openProofWindow({
      app,
      env: e,
      appHome,
      name: `fc-two-${name}-${process.pid}`,
    });
    for (let i = 0; (await app_(w, ["status"])).code !== 0; i++) {
      if (i > 360) throw new Error(`${name} did not start`);
      await sleep(500);
    }
  }
  note(`two windows are open (${windows[0]?.proof?.how}), on one fleet`);
  await sleep(8000);
  for (const w of windows)
    await app_(w, ["do", "fleet-view.go:project:sample-shop@tasks"]);
  await seen(
    "the Task before the change",
    (t) => t.includes("Paint the old sign"),
    Date.now(),
  );
  // Past the quick polls a window makes after its start, so what is measured is the link to the store.
  await sleep(20_000);
  await picture("0-before");
  for (const w of windows) note(`${w.name} words before: ${await words(w)}`);

  let from = Date.now();
  await fc([
    "plan",
    "set",
    "P1.SS1.SH1.T1",
    "--title",
    "Repaint the shop sign",
  ]);
  await seen("the new title", (t) => t.includes("Repaint the shop sign"), from);
  await picture("1-title");

  from = Date.now();
  await fc(["plan", "set", "P1.SS1.SH1.T1", "--status", "doing"]);
  await seen(
    "the new status (In Progress 1)",
    (t) => /In Progress\s*·?\s*1\b/.test(t),
    from,
  );
  await picture("2-status");
  for (const w of windows) note(`${w.name} words after: ${await words(w)}`);
} catch (e) {
  check(false, `the proof ran to its end (${String((e as Error).message)})`);
} finally {
  clearInterval(timer);
  for (const w of windows) w.proof?.close();
  await sleep(1500);
  if (coreUp && existsSync(join(tree, "state")))
    await run(hc, ["server", "stop"]);
  void server.stop(true);
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  // Windows holds a stopped core's files for some seconds.
  for (let i = 0; existsSync(tree) && i < 30; i++) {
    try {
      rmSync(tree, { recursive: true, force: true });
    } catch {
      await sleep(1000);
    }
  }
  if (existsSync(tree)) console.log(`left behind: ${tree}`);
}
process.exit(failed ? 1 : 0);
