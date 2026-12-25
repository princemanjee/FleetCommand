// Task P30.SS1.SH1.T26 window proof: another machine's agent's chat, drawn from the local copy, then with the link to that
// machine cut, then with the live store stopped. The real herdr-app, hidden and off screen (dev/proof-window.ts), with a
// Herdr home and a fleet home of its own. The store is a throwaway nats-server on 127.0.0.1 given a copy of the real store's
// data folder (`docker cp`: nothing signs in to the real store). The other machine is a second private core on this Mac,
// reached as herdr-core reaches any machine, through a command; cutting the link makes that command fail and stops that core.
// The stand-in has the other machine's name in that private core's own list, also when it is this Mac's name (`--as`).
//   bun dev/t26-chat-window.ts <out folder> --agent <machine>:<project>|<name as the window lists it, cmd-p30.ss1.sh1.t26> [--as <this machine's name in the store>]
//     [--task <id>] [--prefix <start of the picture names>]
// `--task` opens that Task of the project at its Chat tab, over the agent's chat.
// `--as prince-desktop` with an agent of the Mac shows what the PC sees. The pictures hold real values: never commit them.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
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

if (process.platform !== "darwin")
  throw new Error("run this on the Mac (Docker is there)");
const flag = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = resolve(process.argv[2] ?? "t26-chat");
mkdirSync(out, { recursive: true });
const AGENT = flag("agent");
if (!AGENT)
  throw new Error(
    "--agent <machine>:<project>|<name as the window lists it, cmd-p30.ss1.sh1.t26> is needed",
  );
const OTHER = AGENT.slice(0, AGENT.indexOf(":"));
const TASK = flag("task");
const PRE = flag("prefix") ?? "";

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { renderUsersConf } = await import("../src/livestore-users.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");
const hc = spawnSync("sh", ["-c", "command -v hc"], {
  encoding: "utf8",
}).stdout.trim();
const app = findHerdrApp({ includeDefault: true }) as string;
const root = resolve(import.meta.dir, "..");
const real = getFleetHome({});
const join0 = JSON.parse(
  readFileSync(join(real, "live-store", "join.json"), "utf8"),
);
const ME = flag("as") ?? join0.machine;

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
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

const tree = mkdtempSync(join(tmpdir(), "fc-t26-"));
const home = join(tree, "home");
const data = join(tree, "data");
const users = join(tree, "users");
for (const d of [join(home, "live-store"), data, users])
  mkdirSync(d, { recursive: true });
cpSync(join(real, "live"), join(home, "live"), { recursive: true });
const secrets = JSON.parse(
  readFileSync(join(real, "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(secrets.filter((r) => r.name === "livestore-window")),
);
const pw = spawnSync(
  process.execPath,
  [join(root, "src", "cli.ts"), "secret", "get", "livestore-window"],
  { encoding: "utf8" },
);
if (pw.status !== 0)
  throw new Error("no livestore-window secret on this machine");
const hash = (p: string) =>
  Bun.password.hash(p, { algorithm: "bcrypt", cost: 6 });
writeFileSync(
  join(users, "users.conf"),
  renderUsersConf([
    {
      machine: ME,
      feedHash: await hash(Math.random().toString(36)),
      windowHash: await hash(pw.stdout.replace(/\r?\n$/, "")),
    },
  ]),
);
const tcp = await freePort();
const wsPort = await freePort();
const box = `fleet-live-store-t26-${tcp}`;
writeFileSync(
  join(home, "live-store", "join.json"),
  JSON.stringify({
    ...join0,
    machine: ME,
    host: "127.0.0.1",
    tcpPort: tcp,
    wsPort,
  }),
);

const appHome = mkdtempSync(join(tmpdir(), "fh-t26-"));
let kid: ProofWindow | undefined;
let boxUp = false;
const core = startCore(hc, home);
const far = startCore(hc, join(tree, "far-home"));
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const machineState = () => {
  const r = spawnSync(hc, ["machine", "ls", "--json"], {
    env,
    encoding: "utf8",
  });
  const m = (JSON.parse(r.stdout || "{}").machines ?? []) as {
    name: string;
    state: string;
  }[];
  return m.find((x) => x.name === OTHER)?.state ?? "not listed";
};
async function until(what: string, ms: number, ok: () => boolean) {
  const s = Date.now();
  while (!ok()) {
    if (Date.now() - s > ms) return note(`NOT within ${ms} ms: ${what}`);
    await sleep(250);
  }
  note(`${what} after ${Date.now() - s} ms`);
}
const phase = () => (shared()["mp.live"] as { phase?: string })?.phase;
const shot = (name: string) => {
  const f = join(out, `${PRE}${name}.png`);
  const r = run(["shot", f]);
  note(
    `${f} ${r.status === 0 ? "" : r.stderr} (store ${phase()}, link ${machineState()})`,
  );
};

// The way to the other machine: the line herdr-core gives runs in the second core's environment, while the link stands.
const cut = join(tree, "cut");
const via = join(tree, "via.sh");
writeFileSync(
  via,
  `#!/bin/sh\n[ -e '${cut}' ] && { echo 'no route to host' >&2; exit 255; }\nunset HC_SOCKET HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE\nexport HC_SESSION='${far.env.HC_SESSION}' XDG_STATE_HOME='${far.env.XDG_STATE_HOME}' FLEET_HOME='${far.env.FLEET_HOME}'\nexec sh -c "$1"\n`,
);
chmodSync(via, 0o755);

try {
  docker(["cp", "fleet-live-store:/data/.", data]);
  docker([
    "run",
    "-d",
    "--name",
    box,
    "-p",
    `127.0.0.1:${tcp}:4222`,
    "-p",
    `127.0.0.1:${wsPort}:8080`,
    "-v",
    `${data}:/data`,
    "-v",
    `${join(root, "containers", "live-store", "nats.conf")}:/etc/nats/nats.conf:ro`,
    "-v",
    `${users}:/etc/nats/users:ro`,
    "nats:2.15.4-alpine",
    "--config",
    "/etc/nats/nats.conf",
  ]);
  boxUp = true;
  const add = spawnSync(
    hc,
    [
      "machine",
      "add",
      "--via",
      via,
      "--name",
      "stand-in",
      "--session",
      String(far.env.HC_SESSION),
      "--json",
    ],
    { env, encoding: "utf8", timeout: 60_000 },
  );
  note(
    `machine add: ${add.status} ${(add.stderr || add.stdout).trim().slice(0, 300)}`,
  );

  // herdr-core refuses this Mac's own name for another machine, so the stopped private core's list gets the name.
  const list = join(
    String(core.env.XDG_STATE_HOME),
    "herdr-core",
    String(core.env.HC_SESSION),
    "machines.json",
  );
  const server = (verb: string) => {
    const r = spawnSync(hc, ["server", verb], { env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`private core ${verb}: ${r.stderr}`);
  };
  server("stop");
  const known = JSON.parse(readFileSync(list, "utf8")) as { name: string }[];
  writeFileSync(
    list,
    JSON.stringify(known.map((m) => ({ ...m, name: OTHER }))),
  );
  server("start");
  await until(
    "the private core reaches the stand-in",
    20_000,
    () => machineState() === "connected",
  );

  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(root, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      "mp.project": AGENT.slice(0, AGENT.indexOf("|")),
      "fv.copyHome": home,
      layout: "fleet-view",
      ...(TASK
        ? {
            "mp.taskPanel": {
              slug: AGENT.slice(0, AGENT.indexOf("|")),
              id: TASK,
              at: Date.now(),
              tab: "chat",
            },
          }
        : {}),
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  const open = async (what: string) => {
    kid = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-proof-t26-${process.pid}`,
      show: showWindowFlag(),
    });
    await until(what, 60_000, () => run(["status"]).status === 0);
    run(["do", `fleet-view.go-agent:${AGENT}`]);
  };
  // This machine's cache may be older than the agent, so a first window reads the store and keeps its own; the pictures are
  // of the next window. What a window says with only the old cache is in the first picture.
  await open("a first window answers");
  await sleep(1000);
  shot("0-older-cache-1s");
  await until("it read the store", 60_000, () => phase() === "live");
  await sleep(4000);
  kid?.close();
  await until("it closed", 20_000, () => run(["status"]).status !== 0);
  const kept = shared();
  delete kept["mp.live"];
  writeFileSync(join(appHome, "shared.json"), JSON.stringify(kept));
  await open("the window answers");
  await sleep(1000);
  shot("1-opened-1s");
  await until("the window read the store", 60_000, () => phase() === "live");
  run(["do", `fleet-view.go-agent:${AGENT}`]);
  await sleep(3000);
  shot("2-link-up");

  writeFileSync(cut, "");
  far.stop();
  await until(
    "herdr-core sees the link cut",
    60_000,
    () => machineState() !== "connected",
  );
  await sleep(12_000);
  shot("3-link-cut");

  docker(["stop", "-t", "1", box]);
  run(["do", "fleet-view.dashboard"]); // a click polls at once: the store is found gone
  await until(
    "the window finds the store gone",
    60_000,
    () => phase() === "down",
  );
  run(["do", `fleet-view.go-agent:${AGENT}`]);
  await sleep(3000);
  shot("4-link-cut-store-gone");
  spawnSync(hc, ["machine", "rm", OTHER], { env });
  await sleep(8000);
  shot("5-store-gone");
  note(`errors: ${run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0]}`);
} finally {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 40 && run(["status"]).status === 0; i++) await sleep(500);
  core.stop();
  far.stop();
  if (boxUp) spawnSync("docker", ["rm", "-f", box]);
  writeFileSync(join(out, `${PRE}window.log`), `${log.join("\n")}\n`);
  await sleep(1000);
  for (const d of [tree, appHome])
    if (existsSync(d)) rmSync(d, { recursive: true, force: true });
}
