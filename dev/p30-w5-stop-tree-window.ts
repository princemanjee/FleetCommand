// Task P30.SS2.SH5.T5 (ticket W5) proof: the real Herdr window with this checkout's FleetView, hidden
// (dev/proof-window.ts), on a throwaway fleet: a Herdr home, a fleet home, a herdr-core and a project of its own, and
// a store in this program's memory on 127.0.0.1 (test/fake-live-store.ts over a web socket), so the owner's window,
// core, records and store are never touched. This program puts this machine's values into that store, as the watcher
// does, from what `fleetctl agent ls` says.
//
// Two agents each run six programs under a shell, the way an agent runs `bun run check` (a shell, under it a program
// with its child, its grandchild and one started apart from it, and a second small tree in the background). Stop is
// pressed for the first one. Within 10 seconds none of its six programs may be running and `fleetctl agent ls` must
// not show it; all six of the other agent's must still run.
//   bun dev/p30-w5-stop-tree-window.ts <out folder> [--old] [--show-window]
// --old ends the first agent's terminal the way it was done before (the core's kill alone), to show what was left.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentRow } from "../src/adapters.ts";
import { processStarted } from "../src/check-procs.ts";
import { getFleetHome } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { ledgerPath } from "../src/ledger.ts";
import { agentPassOf } from "../src/livestore-agents.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { desiredState } from "../src/livestore-rebuild.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { processEnd } from "../src/proc.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "w5-shots");
mkdirSync(out, { recursive: true });
const old = args.includes("--old");
// `--look lcars`: the same steps in the LCARS frame (the plain look without it).
const layoutName =
  args[args.indexOf("--look") + 1] === "lcars" && args.includes("--look")
    ? "fleet-view-lcars"
    : "fleet-view";

const winOs = process.platform === "win32";
const which = (p: string) =>
  spawnSync(winOs ? "where" : "sh", winOs ? [p] : ["-c", `command -v ${p}`], {
    encoding: "utf8",
  })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
const fixture = join(repoRoot, "test", "fixtures", "process-tree.mjs");

const HERE = "pcw5";
const DOCK = "W5Demo";
const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const tree = mkdtempSync(join(tmpdir(), "fc-w5-"));
const home = join(tree, "home");
const repo = join(tree, DOCK);
const appHome = join(tree, "herdr");
const one = join(tree, "builder-one.pids");
const two = join(tree, "builder-two.pids");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
// This program may itself run in an agent's terminal; the window it opens is the owner's, and is no agent.
for (const k of ["HC_TERMINAL_ID", "FLEET_COMMANDER_TASK", "FLEET_AGENT"])
  delete env[k];
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;

const fc = (a: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...a], {
    cwd: repo,
    encoding: "utf8",
    env,
    windowsHide: true,
    timeout: 120_000,
  });
  return `${r.stdout}${r.stderr}`.trim();
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const hcRun = (a: string[]) =>
  spawnSync(hc, a, { env, encoding: "utf8", windowsHide: true });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
  // What the window says it shows, and any error, beside each picture.
  writeFileSync(join(out, `${name}.status.txt`), run(["status"]).stdout ?? "");
};
const go = (cmd: string) => run(["do", `fleet-view.${cmd}`]);
/** How many programs each agent's shell starts (4 + 2). */
const N = 6;
/** Git's shell on Windows (never the one of the Linux subsystem), `sh` elsewhere. */
function shellProgram(): string {
  if (!winOs) return "sh";
  // git.exe is `<Git>\cmd\git.exe` or `<Git>\mingw64\bin\git.exe`; the shell is `<Git>\bin\bash.exe`.
  let dir = which("git");
  for (let up = 0; dir !== "" && up < 4; up++) {
    dir = resolve(dir, "..");
    const bash = join(dir, "bin", "bash.exe");
    if (existsSync(join(dir, "cmd", "git.exe")) && existsSync(bash))
      return bash;
  }
  throw new Error("Git's bash.exe was not found near git");
}
const fwd = (p: string) => p.replaceAll("\\", "/");
/** The agent's program: a shell that starts the fixture twice in the background and waits. */
const underShell = (file: string): string[] => {
  const start = (depth: number) =>
    `"${fwd(process.execPath)}" "${fwd(fixture)}" ${depth} "${fwd(file)}"`;
  return [shellProgram(), "-c", `${start(2)} & (${start(1)} &) ; sleep 600`];
};
const pidsOf = (file: string): number[] => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
};
// Read with no program started where the system allows it, so asking often does not slow the machine.
const running = (file: string) =>
  pidsOf(file).filter((pid) => processStarted(pid) !== undefined);
interface Listed {
  name: string | null;
  address: string;
  state: string;
  task?: string;
}
/** `fleetctl agent ls`, without holding up this program's store while it runs. */
const listed = async (): Promise<Listed[]> => {
  const p = Bun.spawn([process.execPath, cli, "agent", "ls", "--json"], {
    cwd: repo,
    env,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const text = await new Response(p.stdout).text();
  await p.exited;
  try {
    return JSON.parse(text || "[]") as Listed[];
  } catch {
    return [];
  }
};
const liveNames = async () =>
  (await listed())
    .filter((a) => a.state !== "exited")
    .map((a) => String(a.name));
const lines: string[] = [];
const say = (line: string) => {
  lines.push(line);
  console.log(line);
};

// ---- the store
const store = new FakeStore();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, srv) {
    if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
    return new Response("a store for a proof", { status: 400 });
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
const given = new Map<string, string>();
const put = (id: string, v: unknown) => {
  const text = JSON.stringify(v);
  if (given.get(id) === text) return;
  given.set(id, text);
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
/** One pass of a watcher: this machine's records, with the agents `fleetctl agent ls` shows as live. */
let passing = false;
async function pass() {
  if (passing) return;
  passing = true;
  try {
    await passOnce();
  } finally {
    passing = false;
  }
}
async function passOnce() {
  const rows = await listed();
  const at = new Date().toISOString();
  const { values } = desiredState(HERE, [{ name: DOCK, path: repo }]);
  // The watcher's own reading of the terminals (src/livestore-agents.ts): a program that has said nothing is idle.
  for (const d of agentPassOf(rows as unknown as AgentRow[], [DOCK]))
    for (const a of d.agents) {
      const id = `agents/${HERE}.${d.spacedock}.${a.task}`;
      values.set(id, {
        ...(values.get(id) as object),
        task: a.task,
        ...(a.terminal === undefined ? {} : { terminal: a.terminal }),
        at,
        live: { status: a.status, at },
      });
    }
  const sums = new Summaries(() => Date.now());
  for (const [id, v] of values) {
    const cut = id.indexOf("/");
    sums.note(id.slice(0, cut), id.slice(cut + 1), v);
  }
  for (const c of sums.changes())
    if (c.op === "put") values.set(`${c.bucket}/${c.key}`, c.value);
  for (const [id, v] of values) put(id, v);
  put(`fleet/${HERE}._.machine`, {
    reachable: true,
    version: getVersion(),
    os: "x",
    watcher: { lastPassAt: at },
  });
}

let pw: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
let ok = false;
try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(repo);
  // The name of the window's password, never its value; this program's store asks for none and keeps nothing of it.
  const names = JSON.parse(
    readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
  ) as { name: string }[];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(names.filter((x) => x.name === "livestore-window")),
  );
  writeJoin(home, {
    machine: HERE,
    hub: HERE,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  spawnSync("git", ["init", "-q"], { cwd: repo, windowsHide: true });
  spawnSync(
    "git",
    "-c user.name=proof -c user.email=proof@example.invalid commit -q --allow-empty -m init".split(
      " ",
    ),
    { cwd: repo, windowsHide: true },
  );
  console.log(fc(["commission", "."]).split("\n").pop());
  fc(["task", "add", "--adhoc", "--desc", "Build the first part"]);
  fc(["task", "add", "--adhoc", "--desc", "Build the second part"]);
  core = startCore(hc, home);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  for (const [name, task, file] of [
    ["builder-one", T1, one],
    ["builder-two", T2, two],
  ] as const) {
    appendFileSync(
      ledgerPath(repo),
      `${JSON.stringify({ v: 1, id: `w5-${name}`, ts: new Date().toISOString(), kind: "ship.dispatch", actor: "proof", data: { task, name, model: "proof" } })}\n`,
    );
    const r = hcRun([
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      name,
      "--label",
      "fleet.class=claude-code",
      "--label",
      "fleet.role=commander",
      "--label",
      `fleet.task=${task}`,
      "--label",
      `fleet.spacedock=${DOCK}`,
      "--cwd",
      repo,
      "--",
      ...underShell(file),
    ]);
    if (r.status !== 0) throw new Error(`agent ${name}: ${r.stderr}`);
  }
  // A terminal whose program has said nothing reads "Starting" for its first minute; the pictures are taken after it.
  const launched = Date.now();
  for (let i = 0; running(one).length < N || running(two).length < N; i++) {
    if (i > 100) throw new Error("the two agents' programs did not start");
    await sleep(200);
  }
  say(
    `before: fleetctl agent ls shows ${(await liveNames()).join(", ")}; builder-one runs ${running(one).length} programs, builder-two runs ${running(two).length}`,
  );
  await pass();
  feeding = setInterval(() => void pass(), 2000);

  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repoRoot, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": `local:${DOCK}`,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({
      state: "windowed",
      bounds:
        winOs || showWindowFlag()
          ? [0, 0, 1900, 1300]
          : [30000, 30000, 1900, 1300],
    }),
  );
  pw = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-w5-${process.pid}`,
    show: showWindowFlag(),
  });
  console.log(`window opened ${pw.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) {
      const s = run(["status"]);
      throw new Error(`no window: ${s.stderr || s.stdout || s.error}`);
    }
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", layoutName]);
  await sleep(Math.max(15_000, 66_000 - (Date.now() - launched)));
  go("click-agents");
  await sleep(8000);
  shot("1-agents-page-both-running");
  go(`go-agent:local:${DOCK}|builder-one`);
  await sleep(6000);
  shot("2-builder-one-open-before-stop");

  const pressed = Date.now();
  if (old) {
    const addr = (await listed()).find(
      (a) => a.name === "builder-one",
    )?.address;
    hcRun(["kill", addr as string]);
  } else go(`agent-stop:local:${DOCK}/builder-one`);
  let gone: number | undefined;
  // When the window itself had the stop confirmed: it then leaves the agent's page for the list.
  let confirmed: number | undefined;
  const onList = () => {
    try {
      const v = JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
        "mp.view"
      ];
      return v?.tab === "agents";
    } catch {
      return false;
    }
  };
  await sleep(1200);
  // The stop is still running here: the page must say so.
  shot("3a-one-second-after-stop-it-reads-stopping");
  while (Date.now() - pressed < 10_000) {
    if (gone === undefined && running(one).length === 0)
      gone = Date.now() - pressed;
    if (!old && confirmed === undefined && onList())
      confirmed = Date.now() - pressed;
    if (gone !== undefined && (old || confirmed !== undefined)) break;
    await sleep(100);
  }
  // Nothing is pressed here: where the window is now, it went by itself once the stop was confirmed.
  await sleep(1500);
  shot("3-after-stop-the-window-left-the-agents-page");
  if (!old)
    say(
      confirmed === undefined
        ? "the window had NOT confirmed the stop 10 s after the press"
        : `the window had the stop confirmed and left the agent's page ${(confirmed / 1000).toFixed(1)} s after the press`,
    );
  await sleep(Math.max(0, 10_000 - (Date.now() - pressed)));
  go("click-agents");
  await sleep(3000);
  shot("4-agents-page-ten-seconds-after-stop");
  // Past the 10 seconds it is a failure; how long it did take is still written down.
  let late: number | undefined;
  while (!old && gone === undefined && Date.now() - pressed < 90_000) {
    if (running(one).length === 0) {
      late = Date.now() - pressed;
      break;
    }
    await sleep(250);
  }
  if (late !== undefined) {
    say(
      `too late: builder-one's programs were gone ${(late / 1000).toFixed(1)} s after the press`,
    );
    shot("5-late");
  }

  const leftOne = running(one).length;
  const leftTwo = running(two).length;
  const still = await liveNames();
  say(
    old
      ? `old way (the core's kill alone): ${leftOne} of builder-one's ${N} programs still run after 10 s`
      : gone === undefined
        ? `after Stop: ${leftOne} of builder-one's ${N} programs STILL RUN after 10 s`
        : `after Stop: none of builder-one's ${N} programs runs, ${(gone / 1000).toFixed(1)} s after the press`,
  );
  say(`the other agent: ${leftTwo} of builder-two's ${N} programs still run`);
  say(`fleetctl agent ls now shows as running: ${still.join(", ") || "none"}`);
  const errors = run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  say(`the window reports ${errors}`);
  // Why this machine's row says what it says, for whoever reads the pictures.
  try {
    const fleets = JSON.parse(fc(["fleet", "ls", "--json"])) as {
      fleets?: { name: string; degraded?: string }[];
    };
    for (const f of fleets.fleets ?? [])
      say(`fleet ls: ${f.name}${f.degraded ? ` degraded: ${f.degraded}` : ""}`);
  } catch {
    say("fleet ls: not read");
  }
  ok =
    leftTwo === N &&
    still.includes("builder-two") &&
    (old ||
      (leftOne === 0 &&
        confirmed !== undefined &&
        !still.includes("builder-one")));
  say(
    old ? "comparison only: the old way, nothing judged" : ok ? "PASS" : "FAIL",
  );
} finally {
  clearInterval(feeding);
  writeFileSync(join(out, "result.txt"), `${lines.join("\n")}\n`);
  // The other agent is closed the new way too, and whatever is left of either tree is ended by number.
  if (core !== undefined)
    for (const a of await listed()) fc(["agent", "close", a.address]);
  for (const pid of [...running(one), ...running(two)])
    processEnd(pid, { alone: true });
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core?.stop();
  void server.stop(true);
  // fleetctl's own delayed helper (`hold commit --delay 10`) may still stand in the folder for some seconds.
  for (let i = 0; i < 30; i++) {
    try {
      rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
      break;
    } catch {
      await sleep(1000);
    }
  }
}
process.exit(ok ? 0 : 1);
