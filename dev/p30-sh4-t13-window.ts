// Task P30.SS2.SH4.T13 proof: typing into another machine's terminal in the real Herdr window with this checkout's
// FleetView, hidden (dev/proof-window.ts), on a throwaway fleet home, Herdr home and two private cores; the second core is
// the "other machine". Nothing of the owner's is read, typed into or closed; all names are made up. Two stand-in agents
// whose names differ by one digit each write the lines they get to a file, so the proof reads who got a line and how often.
// The window reaches their bridges through this file's own relay (run with --relay), in the place of the ssh forward: it
// connects after some milliseconds, never, or cuts what is open, as the file `mode` says.
//
// The task's "try it" steps:
//   1. The agent is opened and typed into at once; the bridge answers after 5 s: the line shows, then arrives once.
//   2. A line typed while connected arrives once.
//   3. The connection is cut and a line typed: the view says it was not sent; Send again sends it, once.
//   4. The two agents each open their own terminal, with their short name at the top.
//   and a line the core refuses while an agent asks a question; with --never, a bridge that never answers.
//   bun dev/p30-sh4-t13-window.ts <out folder> [fleet-view | fleet-view-lcars] [--never]
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

if (process.argv[2] === "--relay") {
  const [modeFile, portFile, to] = process.argv.slice(3) as string[];
  const mode = () => readFileSync(modeFile as string, "utf8").trim();
  const open = new Set<Socket>();
  const server = createServer((c) => {
    c.on("error", () => {});
    open.add(c);
    c.on("close", () => open.delete(c));
    const m = mode();
    if (m === "cut") return void c.destroy();
    if (m === "never") return;
    c.pause();
    setTimeout(() => {
      const s = connect({ host: "127.0.0.1", port: Number(to) });
      s.on("error", () => c.destroy());
      s.on("close", () => c.destroy());
      c.on("close", () => s.destroy());
      c.pipe(s);
      s.pipe(c);
    }, Number(m));
  });
  server.listen(0, "127.0.0.1", () =>
    writeFileSync(
      portFile as string,
      String((server.address() as { port: number }).port),
    ),
  );
  setInterval(() => {
    if (!existsSync(modeFile as string)) process.exit(0);
    if (mode() === "cut") for (const c of open) c.destroy();
  }, 50);
  await new Promise(() => {});
}

// A stand-in agent that asks a question and says so, as an agent that waits for a permission does; it keeps what it gets.
if (process.argv[2] === "--asker") {
  const [file, end] = process.argv.slice(3) as [string, string];
  process.stdout.write(
    "The stand-in agent asks: may I paint the pier?\n❯ 1. Yes\n  2. No\n\x1b]7501;state=blocked\x07",
  );
  process.stdin.on("data", (d) => appendFileSync(file, d));
  setInterval(() => {
    if (existsSync(end)) process.exit(0);
  }, 200);
  await new Promise(() => {});
}

const out = resolve(process.argv[2] ?? "p30-sh4-t13-shots");
const look = process.argv[3] ?? "fleet-view-lcars";
const never = process.argv.includes("--never");
mkdirSync(out, { recursive: true });
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-p30t13-")));
const user = join(tree, "user");
const home = join(tree, "home");
const homeTwo = join(tree, "home-two");
const appHome = join(tree, "herdr");
const got = join(tree, "got");
const bin = join(tree, "bin");
for (const d of [user, home, homeTwo, appHome, got, bin])
  mkdirSync(d, { recursive: true });
process.env.HOME = user;
process.env.USERPROFILE = user;
const top = resolve(import.meta.dir, "..");
const cli = join(top, "src", "cli.ts");
// Both cores find this checkout's fleetctl, never the installed one.
writeFileSync(
  join(bin, "fleetctl"),
  `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@"\n`,
);
chmodSync(join(bin, "fleetctl"), 0o755);
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
process.env.PATH = `${bin}:${process.env.PATH}`;
const AWAY = "proof-two";
writeFileSync(
  join(home, "settings.json"),
  JSON.stringify({
    schema_version: 1,
    fleet_name: "proof-one",
    name: "proof-one",
  }),
);
writeFileSync(join(home, "fleet.name"), "proof-one\n");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { forwardRecordFile } = await import("../src/term-cli.ts");
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
let failed = 0;
const note = (l: string) => {
  const s = l.replaceAll(tree, "<proof>");
  log.push(s);
  console.log(s);
};
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

// The made-up project of the two agents: its plan has their Tasks' titles.
const repo = join(user, "Harbour");
mkdirSync(repo);
const inRepo = (program: string, args: string[]) => {
  const r = spawnSync(program, args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: home },
  });
  if (r.status !== 0) note(`${args.join(" ")}: ${r.stderr}`);
};
inRepo("git", ["init", "-q"]);
inRepo("git", [
  "-c",
  "user.name=proof",
  "-c",
  "user.email=proof@example.invalid",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "init",
]);
inRepo(process.execPath, [cli, "commission", "."]);
inRepo(process.execPath, [cli, "plan", "init"]);
const add = (level: string, title: string, parent?: string) =>
  inRepo(process.execPath, [
    cli,
    "plan",
    "add",
    "--level",
    level,
    "--title",
    title,
    ...(parent ? ["--parent", parent] : []),
  ]);
add("epic", "Harbour lights");
for (const t of ["Piers", "Buoys", "Boats", "Ropes", "Signals"])
  add("feature", t, "P1");
for (const ss of ["P1.SS1", "P1.SS5"]) {
  add("sprint", "First pier", ss);
  add("task", "Draw the pier", `${ss}.SH1`);
  add(
    "task",
    ss === "P1.SS1" ? "Paint the pier" : "Test the signals",
    `${ss}.SH1`,
  );
}

const core = startCore(hc, home);
const away = startCore(hc, homeTwo);
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const doIt = (...a: string[]) => {
  const r = run(["do", ...a]);
  if (r.status !== 0) note(`do ${a.join(" ")}: ${r.stderr}${r.stdout}`);
};
/** A hidden window draws only when asked: a picture nobody keeps, then the one that counts. */
const shot = async (n: string) => {
  run(["shot", join(tree, "frame.png")]);
  await sleep(300);
  const r = run(["shot", join(out, `${n}-${look}.png`)]);
  note(`picture ${n}-${look}.png ${r.status === 0 ? "" : r.stderr}`);
};
const frames = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
    run(["shot", join(tree, "frame.png")]);
};

const AGENTS = [
  "cmd-p1.ss1.sh1.t2",
  "cmd-p1.ss5.sh1.t2",
  "cmd-p1.ss5.sh1.t1", // asks a question
] as const;
const SHORT = ["P1.1.1 T2", "P1.5.1 T2"];
const holders = (words: string) =>
  AGENTS.flatMap((n) => {
    const f = join(got, n);
    const lines = existsSync(f) ? readFileSync(f, "utf8").split("\n") : [];
    return lines.filter((l) => l.includes(words)).map(() => n);
  });
async function arrives(words: string, who: string) {
  for (const end = Date.now() + 25_000; Date.now() < end; await frames(300))
    if (holders(words).length > 0) break;
  await frames(4000); // time for a second one
  check(
    holders(words).join() === who,
    `"${words}" reached ${holders(words).join(", ") || "nobody"} (wanted: ${who}, once)`,
  );
}

let pressed = 0;
async function press(part: string, name: string) {
  const file = join(appHome, "mods/fleet-view/.gen/window-press.json");
  let said = "no answer";
  for (const end = Date.now() + 20_000; Date.now() < end; ) {
    const tag = `t13-${++pressed}`;
    doIt(`fleet-view.words:press:${JSON.stringify({ part, name, tag })}`);
    for (let i = 0; i < 6; i++) {
      await frames(250);
      try {
        const a = JSON.parse(readFileSync(file, "utf8"));
        if (a.tag !== tag) continue;
        if (a.error === undefined) return check(true, `${name} was pressed`);
        said = a.error;
        break;
      } catch {}
    }
  }
  await shot(`failed-${name.replace(/\W+/g, "-")}`);
  check(false, `${name} was pressed (${said})`);
}
const type = (keys: string) => doIt(`fleet-view.peek-type:${keys}`);

const modeFiles: string[] = [];
let win: ProofWindow | undefined;
try {
  const mode = join(tree, "mode");
  writeFileSync(mode, "5000");
  modeFiles.push(mode);
  const at: string[] = [];
  for (const [i, name] of AGENTS.entries()) {
    const task = name.slice("cmd-".length).toUpperCase();
    const r = spawnSync(
      hc,
      [
        "run",
        "--cwd",
        user,
        "--bg",
        "--json",
        "--no-parent",
        "--name",
        name,
        ...Object.entries({
          "fleet.class": "claude-code",
          "fleet.role": "commander",
          "fleet.task": task,
          "fleet.spacedock": "Harbour",
        }).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
        "--",
        process.execPath,
        ...(i === 2
          ? [import.meta.path, "--asker"]
          : [join(import.meta.dir, "p30-t96-fake-first-mate.ts")]),
        join(got, name),
        join(tree, "end"),
      ],
      { env: away.env, encoding: "utf8", timeout: 60_000 },
    );
    if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}`);
    const address = String(JSON.parse(r.stdout).address);
    at.push(`${AWAY}/${address}`);
    // The real bridge, on the other machine; the window finds it by its label.
    const b = spawnSync(
      process.execPath,
      [cli, "term", "serve", address, "--detach", "--json"],
      { env: away.env, encoding: "utf8", timeout: 60_000 },
    );
    if (b.status !== 0) throw new Error(`bridge: ${b.stderr}`);
    const made = JSON.parse(b.stdout.trim().split("\n").pop() as string);
    const portFile = join(tree, `port-${i}`);
    const relay = spawn(
      process.execPath,
      [import.meta.path, "--relay", mode, portFile, String(made.port)],
      { stdio: "ignore" },
    );
    for (let n = 0; n < 100 && !existsSync(portFile); n++) await sleep(50);
    const port = Number(readFileSync(portFile, "utf8"));
    const record = forwardRecordFile(home, AWAY, made.port);
    mkdirSync(dirname(record), { recursive: true });
    const forward = {
      kind: "forward",
      terminal: "",
      hostname: "127.0.0.1",
      port,
      url: `ws://127.0.0.1:${port}/`,
      token: made.token,
      lookOnly: false,
      pid: relay.pid,
      started: new Date().toISOString(),
      state: "live",
      sector: AWAY,
      remotePort: made.port,
    };
    writeFileSync(record, JSON.stringify(forward));
  }
  const keep = ["HOME", "XDG_STATE_HOME", "HC_SESSION", "PATH"]
    .map((k) => `${k}='${away.env[k]}'`)
    .join(" ");
  const m = spawnSync(
    hc,
    [
      "machine",
      "add",
      "--via",
      `env ${keep} sh -c`,
      "--name",
      AWAY,
      "--session",
      away.env.HC_SESSION as string,
      "--json",
    ],
    { env: core.env, encoding: "utf8", timeout: 60_000 },
  );
  if (m.status !== 0) throw new Error(`second machine: ${m.stderr}`);

  const said: string[] = [];
  if (
    runInstallCommand(["ui"], {
      out: (l) => said.push(l),
      err: (l) => said.push(l),
      herdrHome: appHome,
      env,
      srcDir: join(top, "src"),
      execPath: process.execPath,
      ask: () => false,
    }) !== 0
  )
    throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      layout: look,
      "mp.windowCheck": true, // its controls can be pressed by name (mods/fleet-view/press.js)
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1700, 1000] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30t13-${process.pid}`,
    log: join(tree, "window.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  doIt("layout.switch", "--name", look);
  await frames(5000);

  /** Opens an agent: by its row in the crew list, or, in the look without that list, as a click there does. */
  const openAgent = async (i: number) => {
    if (look === "fleet-view-lcars")
      await press("lcars-side", `lcars-agent-${at[i]}`);
    else doIt(`fleet-view.peek:${at[i]}`);
  };
  const [first, fifth] = AGENTS;

  note("---- 1. typed at once; the bridge answers after 5 s");
  await openAgent(0);
  type("light pier one{enter}");
  await frames(800);
  await shot("1-typed-before-it-is-connected");
  check(holders("light pier one").length === 0, "nothing has arrived yet");
  await arrives("light pier one", first);

  note("---- 2. typed while connected");
  type("light pier two{enter}");
  await arrives("light pier two", first);
  await shot("2-both-arrived");

  note("---- 3. the connection is cut");
  writeFileSync(mode, "cut");
  await frames(600);
  type("light pier three{enter}");
  await frames(800);
  await shot("3-cut-not-sent-yet");
  await frames(30_000);
  await shot("4-cut-not-sent");
  check(holders("light pier three").length === 0, "the line has not arrived");
  writeFileSync(mode, "0");
  await press("termpeek", "fv-tp-typed-again");
  await arrives("light pier three", first);
  await shot("5-sent-again");
  doIt("overlay.close");
  await frames(600);

  note("---- 4. the agent whose name differs by one digit");
  await openAgent(1);
  await frames(5000);
  await shot(`6-${SHORT[1]?.replace(" ", "-")}`);
  type("light pier five{enter}");
  await arrives("light pier five", fifth);
  doIt("overlay.close");
  await frames(600);

  note("---- a line while the agent asks a question");
  await openAgent(2);
  await frames(5000);
  type("light pier seven{enter}");
  await frames(6000);
  await shot("8-refused-while-it-asks");
  check(holders("light pier seven").length === 0, "the line was not typed");
  doIt("overlay.close");
  await frames(600);

  if (never) {
    note("---- a bridge that never answers");
    writeFileSync(mode, "never");
    await openAgent(1);
    type("light pier six{enter}");
    await frames(31_500);
    await shot("7-never-connected");
    check(holders("light pier six").length === 0, "the line has not arrived");
  }
} catch (e) {
  check(false, `the proof ran to its end (${String((e as Error).message)})`);
} finally {
  win?.close();
  for (const f of modeFiles) rmSync(f, { force: true }); // the relays end
  writeFileSync(join(tree, "end"), "");
  core.stop();
  away.stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
