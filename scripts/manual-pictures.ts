// Takes every picture of the manuals, the home page and the README again, from a made-up fleet (task P24.SS3.SH1.T6).
//
//   bun scripts/manual-pictures.ts --out <folder> [--only <words,...>] [--wait <seconds>] [--keep] [--debug] [--pages pc|mac]
//
// The real FleetView in a real Herdr window, but nothing real in it: a throwaway home with four made-up projects
// (scripts/manual-fleet.ts), a private herdr-core named my-mac or pc-desk, a second private core as the other made-up
// machine, and a fleetctl that answers with the made-up machine's name (scripts/manual-fleet-cli.ts). The window is
// hidden (dev/proof-window.ts). Run it on a Mac for the mac- pictures and on a Windows PC for the pc- ones: each run
// takes the pictures of the system it is on, under the names and in the sizes the pages use. Look at every one, then
// list them: bun scripts/public-names.ts --list scripts/manual-pictures.ts <picture>...
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type GateCore, startCore } from "../dev/dev-gate.ts";
import { openProofWindow, type ProofWindow } from "../dev/proof-window.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { planPath, validatePlan } from "../src/plan-store.ts";
import {
  type BuiltProject,
  buildProject,
  CLIPS,
  FAILURES,
  FINDINGS,
  FIRST_MATE_SCREEN,
  MAC,
  PC,
  PROJECTS,
  SECRETS,
  SETUP_SCREENS,
  type Side,
  sessionLogs,
} from "./manual-fleet.ts";
import { cropFilter, DARK, SHOTS, type Shot } from "./manual-shots.ts";

const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(`--${n}`);
  return i < 0 ? undefined : args[i + 1];
};
const out = resolve(flag("out") ?? "manual-pictures");
const only = flag("only")?.split(",");
const settle = Number(flag("wait") ?? "5") * 1000;
const here = resolve(import.meta.dir, "..");
const win = process.platform === "win32";
if (!win && process.platform !== "darwin")
  throw new Error(
    "the manuals show a Mac and a Windows PC; run this on one of them",
  );
const side: Side = win ? "pc" : "mac";
/** The pages to take: this system's own; the other's only to try them out. */
const pages = (flag("pages") as Side | undefined) ?? side;
const HERE = win ? PC : MAC;
const THERE = win ? MAC : PC;

const which = (p: string) =>
  spawnSync(win ? "where" : "sh", win ? [p] : ["-c", `command -v ${p}`], {
    encoding: "utf8",
  })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;

// The home the pictures show. FleetView tells a Mac from a home under /Users, so the made-up one stands there too. It
// must not exist: this run makes it and removes it.
const shownHome = win ? "C:\\fleet-demo" : join("/", "Users", "Shared", "demo");
const tree = mkdtempSync(join(win ? tmpdir() : "/tmp", "fc-manual-"));
// The other machine's folders show too, so no account's name may be in its path.
const farHome = win ? "C:\\fleet-demo-mac" : join(tree, "far");
for (const h of [shownHome, farHome])
  if (existsSync(h))
    throw new Error(`${h} is already there; another run may be using it`);
const appHome = join(tree, "herdr");
const bin = join(shownHome, "bin", win ? "fleetctl.exe" : "fleetctl");
// The way to the second made-up machine is "ssh <name>", as on a real fleet. This ssh is the made-up fleetctl under
// another name, first on the made-up machines' PATH: it never leaves this computer.
const ssh = join(dirname(bin), win ? "ssh.exe" : "ssh");

let pw: ProofWindow | undefined;
/** The address of each terminal this run opened on the near machine, by its name. */
const address = new Map<string, string>();
const cores: GateCore[] = [];
const sizes = JSON.parse(
  readFileSync(join(here, "scripts", "manual-sizes.json"), "utf8"),
) as Record<string, [number, number]>;

const run = (
  cmd: string,
  a: string[],
  env: Record<string, string | undefined>,
  cwd?: string,
) =>
  spawnSync(cmd, a, {
    env,
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
const must = (what: string, r: ReturnType<typeof run>) => {
  if (r.status !== 0)
    throw new Error(`${what}: ${r.stderr || r.stdout || r.error?.message}`);
  return r.stdout;
};
/** Windows takes "Path" and "PATH" as one variable: of names that differ only in case, the last one stays. */
const oneCase = <T>(env: Record<string, T>): Record<string, T> => {
  if (!win) return env;
  const last = new Map(
    Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]),
  );
  return Object.fromEntries(last);
};
const put = (file: string, v: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v, null, 1));
};

/** One made-up machine: its home with the projects it holds, its fleet home and a private core of its own. */
function machine(home: string, s: Side, name: string, gateway: string) {
  const fleetHome = join(home, "fleet");
  const repoOf = (project: string) => join(home, project);
  mkdirSync(fleetHome, { recursive: true });
  const manual = {
    FC_MANUAL_HOST: name,
    FC_MANUAL_OS: s === "pc" ? "win32" : "darwin",
    FC_MANUAL_HOME: home,
    HOME: home,
    USERPROFILE: home,
    FLEET_HOME: fleetHome,
    // The owner's own library, inputs and gateway are never read.
    FLEETCTL_NO_LIBRARY: "1",
    FLEET_OWNER_INPUTS_COPY_DIR: join(home, "inputs"),
  };
  const env0 = { ...process.env, ...manual };
  const built = PROJECTS.filter((p) => p.side === s).map((p) =>
    buildProject(p, s),
  );
  for (const b of built) {
    const repo = repoOf(b.spec.name);
    for (const [f, text] of Object.entries(b.spec.files))
      put(join(repo, f), text);
    const git = (...a: string[]) =>
      must(
        `git ${a[0]}`,
        run(
          "git",
          [
            "-c",
            "user.email=demo@example.com",
            "-c",
            "user.name=Sam Demo",
            "-c",
            "commit.gpgsign=false",
            ...a,
          ],
          env0,
          repo,
        ),
      );
    git("init", "-q", "-b", "main");
    put(join(repo, ".gitignore"), ".fleet/\n");
    git("add", "-A");
    git("commit", "-q", "-m", `Start ${b.spec.name}`);
    must("commission", run(bin, ["commission", repo], env0, repo));
    const bad = validatePlan(b.plan);
    if (bad.length) throw new Error(`${b.spec.name}: ${bad.join("; ")}`);
    put(planPath(repo), b.plan);
    const ledger = join(repo, ".fleet", "ledger");
    put(
      join(ledger, "events.jsonl"),
      `${b.ledger.map((e) => JSON.stringify(e)).join("\n")}\n`,
    );
    if (b.bugs.length) put(join(ledger, "bugs.json"), { bugs: b.bugs });
    if (b.assimilations.length)
      put(join(ledger, "assimilations.json"), {
        assimilations: b.assimilations,
      });
    for (const a of b.assimilations)
      for (const sp of a.species)
        put(
          join(repo, "docs", "assimilations", a.id, `findings-${sp.name}.md`),
          `# Findings: ${sp.name}\n\n${a.understand}\n\n${(FINDINGS[sp.name] ?? []).map((l, i) => `${i + 1}. ${l}`).join("\n")}\n`,
        );
    for (const r of b.running) {
      const berth = join(repo, ".fleet", "spacedock", `cmd-${r.task}`);
      // A copy of its own, not a worktree: FleetView gives a Task whose worktree is in use to "Commander", not to its
      // agent (mods/fleet-view/lib.js), so the pages would say the agent holds no Task.
      git("clone", "-q", ".", berth);
      git("-C", berth, "checkout", "-q", "-b", `fleet/cmd/${r.task}`);
    }
  }
  const file = join(fleetHome, "settings.json");
  const old = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { schema_version: 1 };
  put(join(home, "FAILURE-LOG.md"), FAILURES());
  put(file, {
    ...old,
    fleet_name: name,
    name,
    starfleet_command: gateway,
    failure_log: join(home, "FAILURE-LOG.md"),
    projects_root: home,
  });
  put(join(fleetHome, "fleet.name"), `${name}\n`);
  put(join(fleetHome, "clipboard.json"), CLIPS());
  put(join(fleetHome, "secrets.json"), SECRETS(built.map((b) => b.spec.name)));
  emptyPalace(join(home, ".mempalace", "palace"));
  for (const l of sessionLogs(repoOf))
    if (built.some((b) => b.spec.name === l.project))
      put(
        join(home, ".claude", "projects", `-demo-${l.project}`, l.file),
        l.text,
      );

  // The core's own environment: programs it starts for the window (fleetctl through `hc exec`) must see the made-up home.
  const saved = { ...process.env };
  Object.assign(process.env, manual);
  const first = [dirname(bin)];
  if (!win && s === "pc") {
    // The window measures a machine with its own shell line. On a Mac the made-up PC's shell would tell this Mac's
    // figures; a uname that names Windows makes the window ask the made-up fleetctl, as it does for a real PC.
    const own = join(home, "bin-pc");
    put(join(own, "uname"), "#!/bin/sh\necho MINGW64_NT-10.0-26100\n");
    chmodSync(join(own, "uname"), 0o755);
    first.unshift(own);
  }
  process.env.PATH = [...first, process.env.PATH].join(win ? ";" : ":");
  const core = startCore(hc, fleetHome);
  const path = process.env.PATH;
  for (const k of Object.keys(process.env))
    if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  cores.push(core);
  const env: Record<string, string | undefined> = oneCase({
    ...core.env,
    ...manual,
    PATH: path,
  });
  // It calls itself by this computer's name: stopped, renamed in its own core.json, started again.
  const root = (win ? env.LOCALAPPDATA : env.XDG_STATE_HOME) as string;
  const cj = join(
    root,
    "herdr-core",
    core.env.HC_SESSION as string,
    "core.json",
  );
  must("stop the core", run(hc, ["server", "stop"], env));
  put(cj, { ...JSON.parse(readFileSync(cj, "utf8")), name });
  must("start the core", run(hc, ["server", "start"], env));
  const named = JSON.parse(
    must("core status", run(hc, ["server", "status", "--json"], env)),
  ).core?.name;
  if (named !== name)
    throw new Error("the private core did not take the made-up name");
  return { env, fleetHome, built, home };
}
type Machine = ReturnType<typeof machine>;
interface WindowSpace {
  id: string;
  name: string;
  tabs?: { id: string; name: string }[];
}

function terminal(
  m: Machine,
  name: string,
  cwd: string,
  screen: string[],
  state: string,
  labels: Record<string, string>,
  program = "claude",
): string {
  const file = join(m.home, ".screens", `${name}.txt`);
  put(file, screen.join("\n"));
  const made = must(
    `terminal ${name}`,
    run(
      hc,
      [
        "run",
        "--bg",
        "--json",
        "--no-parent",
        "--name",
        name.replace(/[^a-z0-9_.-]/g, "-").slice(0, 32),
        "--cwd",
        cwd,
        "--",
        join(dirname(bin), "agents", win ? `${program}.exe` : program),
        file,
        state,
      ],
      m.env,
    ),
  );
  const addr = JSON.parse(made).address as string;
  must(
    "label",
    run(
      hc,
      ["label", addr, ...Object.entries(labels).map(([k, v]) => `${k}=${v}`)],
      m.env,
    ),
  );
  return addr;
}

/** A command of a shot with "{name}" replaced by that terminal's address. A setup screen's terminal opens when asked. */
function filled(m: Machine, command: string) {
  return command.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const screen = SETUP_SCREENS[name];
    if (screen && !address.has(name))
      address.set(
        name,
        terminal(
          m,
          name,
          m.home,
          screen,
          "idle",
          {
            "herdr.space": "setup",
            "herdr.tab": name,
          },
          "shell",
        ),
      );
    const a = address.get(name);
    if (!a) throw new Error(`no terminal is named ${name}`);
    return a;
  });
}

function agents(m: Machine, built: BuiltProject[]) {
  terminal(m, "first-mate", m.home, FIRST_MATE_SCREEN, "idle", {
    "fleet.role": "first-mate",
    "herdr.space": "fleet-hq",
    "herdr.tab": "first-mate",
  });
  for (const b of built)
    for (const r of b.running) {
      const cwd = join(
        m.home,
        r.project,
        ".fleet",
        "spacedock",
        `cmd-${r.task}`,
      );
      const base = {
        "fleet.task": r.task,
        "fleet.spacedock": r.project,
        "fleet.kind": "build",
        "herdr.space": r.project,
      };
      const at = terminal(
        m,
        r.name,
        cwd,
        r.agent.screen,
        r.agent.state,
        {
          ...base,
          "fleet.role": "commander",
          "fleet.class": r.agent.class,
          "fleet.model": r.agent.model,
          "herdr.tab": `${r.project}:${r.task}`,
        },
        r.agent.class === "codex" ? "codex" : "claude",
      );
      if (!address.has(r.name)) address.set(r.name, at);
      if (r.agent.fighter)
        terminal(
          m,
          r.agent.fighter.name,
          cwd,
          ["> Run the receipt tests", "", "  4 pass", "  0 fail"],
          "working",
          {
            ...base,
            "fleet.role": "fighter",
            "fleet.rank": "lieutenant",
            "fleet.target": `${r.task}.TG1`,
            "fleet.model": r.agent.fighter.model,
            "fleet.class": r.agent.class,
            "herdr.tab": `${r.project}:${r.task}`,
          },
        );
    }
}

/** A MemPalace with nothing in it: without one, Spend says "no MemPalace on this machine" once for each machine. */
function emptyPalace(dir: string) {
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, "chroma.sqlite3"));
  db.run("CREATE TABLE collections (id TEXT, name TEXT)");
  db.run("CREATE TABLE segments (id TEXT, collection TEXT, scope TEXT)");
  db.run("CREATE TABLE embeddings (id INTEGER, segment_id TEXT)");
  db.run(
    "CREATE TABLE embedding_metadata (id INTEGER, key TEXT, string_value TEXT, int_value INTEGER)",
  );
  db.run("INSERT INTO collections VALUES ('c', 'mempalace_drawers')");
  db.run("INSERT INTO segments VALUES ('s', 'c', 'METADATA')");
  db.close();
}

/** A frame at the size its page uses: cut to its part when it has one, then scaled to the exact pixels. */
function finish(shot: Shot, frame: string) {
  const size = sizes[shot.file];
  if (!size)
    throw new Error(`${shot.file} has no size in scripts/manual-sizes.json`);
  const to = join(out, shot.file);
  mkdirSync(dirname(to), { recursive: true });
  if (win) {
    // The PC has no picture tools: the Mac cuts and scales (scripts/manual-pictures.ts --finish).
    copyFileSync(frame, to.replace(/\.\w+$/, ".png"));
    return;
  }
  cut(shot, frame, to, size);
}

function cut(shot: Shot, frame: string, to: string, [w, h]: [number, number]) {
  const crop = cropFilter(shot);
  const png = to.replace(/\.\w+$/, ".png");
  must(
    `size ${shot.file}`,
    run(
      "ffmpeg",
      [
        "-loglevel",
        "error",
        "-y",
        "-i",
        frame,
        "-vf",
        `${crop}scale=${w}:${h}:flags=lanczos`,
        "-frames:v",
        "1",
        png === frame ? `${png}.tmp.png` : png,
      ],
      process.env,
    ),
  );
  if (png === frame) copyFileSync(`${png}.tmp.png`, png);
  rmSync(`${png}.tmp.png`, { force: true });
  if (to.endsWith(".webp")) {
    must(
      "webp",
      run("cwebp", ["-quiet", "-q", "88", png, "-o", to], process.env),
    );
    rmSync(png);
  }
}

if (args.includes("--finish")) {
  // On the Mac: cut and scale the frames a PC run left in the out folder.
  for (const shot of SHOTS.filter((s) => s.side === "pc")) {
    const frame = join(out, shot.file);
    const size = sizes[shot.file];
    if (existsSync(frame) && size) cut(shot, frame, frame, size);
  }
  process.exit(0);
}

const gateway = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://127.0.0.1");
  res.setHeader("content-type", "application/json");
  if (u.pathname === "/api/usage/history") res.end('{"history":[]}');
  else if (u.pathname === "/api/keys") res.end('{"keys":[]}');
  else {
    res.statusCode = 404;
    res.end("{}");
  }
});

try {
  mkdirSync(dirname(bin), { recursive: true });
  must(
    "compile the made-up fleetctl",
    run(
      process.execPath,
      [join(here, "scripts", "manual-build.ts"), bin],
      process.env,
      here,
    ),
  );
  copyFileSync(bin, ssh);
  // The agents' terminals run the same file under the agent programs' names, so the window names them so.
  mkdirSync(join(dirname(bin), "agents"));
  for (const p of ["claude", "codex", "shell"])
    linkSync(bin, join(dirname(bin), "agents", win ? `${p}.exe` : p));
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const near = machine(shownHome, side, HERE, url);
  await sleep(5); // the session's name has the time in it
  const far = machine(farHome, side === "mac" ? "pc" : "mac", THERE, url);
  agents(near, near.built);
  agents(far, far.built);
  const viaEnv = join(dirname(bin), "ssh.json");
  put(viaEnv, {
    ...Object.fromEntries(
      [
        "HC_SESSION",
        "XDG_STATE_HOME",
        "LOCALAPPDATA",
        "HOME",
        "USERPROFILE",
        "FLEET_HOME",
        "FC_MANUAL_HOST",
        "FC_MANUAL_OS",
        "FC_MANUAL_HOME",
        "PATH",
        "FLEETCTL_NO_LIBRARY",
      ]
        .map((k) => [k, (far.env as Record<string, string | undefined>)[k]])
        .filter(([, v]) => v !== undefined),
    ),
  });
  const added = run(
    hc,
    [
      "machine",
      "add",
      "--json",
      "--via",
      `ssh ${THERE}`,
      "--name",
      THERE,
      "--session",
      far.env.HC_SESSION as string,
    ],
    near.env,
  );
  // Both machines must answer with the made-up fleetctl: a real one would put real spend and projects in the pictures.
  for (const on of [[], ["--on", THERE]]) {
    const said = run(hc, ["exec", ...on, "--", bin, "manual-check"], near.env);
    const want = on.length ? THERE : HERE;
    if (
      said.stdout.trim() !==
      `made-up ${want} ${on.length ? farHome : shownHome} ${want === PC ? "10.0.26100" : "26.1"} 32 GB`
    )
      throw new Error(
        `${want} does not answer with the made-up fleetctl: ${said.stdout}${said.stderr}`,
      );
    if (!win && on.length) {
      const os = run(hc, ["exec", ...on, "--", "sh", "-c", "uname"], near.env);
      if (!os.stdout.startsWith("MINGW"))
        throw new Error(`${want} would show this computer's own figures`);
    }
    // Pages that ask the core show its error in the picture when fleetctl cannot reach it.
    must(
      `fleetctl reaches the core of ${want}`,
      run(hc, ["exec", ...on, "--", bin, "agent", "ls"], near.env),
    );
  }
  console.log(
    `second machine: ${added.status === 0 ? "connected" : `${added.stderr}${added.stdout}`}`,
  );

  const env: Record<string, string | undefined> = {
    ...near.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
  };
  const said: string[] = [];
  const saved = { ...process.env };
  Object.assign(process.env, env);
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(here, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  Object.assign(process.env, saved);
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  // The mod asks the made-up fleetctl, and Settings shows its path.
  const modFile = join(appHome, "mods", "fleet-view", "fleetctl.json");
  put(modFile, { command: bin, args: [] });
  // FleetView rests while its window is not in front, and a hidden one never is: its first reads, refused while it
  // starts, would not be asked again. This run's own copy reads as the window in front does. Nothing it draws changes.
  const lib = join(appHome, "mods", "fleet-view", "lib.js");
  const source = readFileSync(lib, "utf8");
  const awake = source
    .replace(
      /export function windowHidden\(\) \{.*\}/,
      "export function windowHidden() { return false; }",
    )
    .replace(
      /export const FLEET_EVERY = \d+;/,
      "export const FLEET_EVERY = 5000;",
    )
    // With no live store joined the status bar would say "agents: reading..." for good.
    .replace(
      /export const liveBaseReady = .*/,
      "export const liveBaseReady = () => true;",
    );
  if (!/windowHidden\(\) \{ return false/.test(awake) || awake === source)
    throw new Error("FleetView's windowHidden() has changed; see this line");
  put(lib, awake);
  // The first count of tokens can come before the second machine answers, and the next only after five minutes.
  const dash = join(appHome, "mods", "fleet-view", "dashboard.js");
  const counted = readFileSync(dash, "utf8");
  const soon = counted.replace(
    /const USAGE_EVERY = .*/,
    "const USAGE_EVERY = 20000;",
  );
  if (soon === counted)
    throw new Error("FleetView's USAGE_EVERY has changed; see this line");
  put(dash, soon);
  const version = (run(app, ["--version"], env).stdout.match(
    /\d+\.\d+\.\d+/,
  ) ?? [""])[0];
  put(join(appHome, "update-notes.json"), {
    last_run: version,
    presented: [version],
  });
  put(join(appHome, "settings.json"), { sounds: { enabled: false } });

  const go = (cmd: string) => run(app, ["do", `fleet-view.${cmd}`], env);
  // A hidden window on a Mac stands still between frames: its pages load only while frames are asked for.
  const live = async (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      run(app, ["shot", join(tree, "tick.png")], env);
      await sleep(60);
    }
  };
  /** Names the window's spaces and tabs, as fleetctl does when it starts an agent. */
  const nameSpaces = () => {
    const r = run(app, ["ls"], env);
    if (args.includes("--debug")) put(join(out, "ls.json"), r.stdout);
    let spaces: WindowSpace[] = [];
    try {
      const j = JSON.parse(r.stdout);
      spaces = (Array.isArray(j) ? j : j.spaces) ?? [];
    } catch {
      return;
    }
    for (const s of spaces) {
      // Another machine's space is "<machine>/<space>".
      const id = s.id.split("/").at(-1) as string;
      const space = id === "fleet-hq" ? "First Mate" : id;
      if (s.name !== space)
        run(app, ["do", "space.rename", "--id", s.id, "--name", space], env);
      for (const t of s.tabs ?? []) {
        // A tab is "<project>:<task>", or the name of what runs in it.
        const name = t.id.split(/[:/]/).at(-1) as string;
        if (t.name !== name)
          run(app, ["do", "tab.rename", "--id", t.id, "--name", name], env);
      }
    }
  };
  const wanted = SHOTS.filter(
    (s) => s.side === pages && (!only || only.some((o) => s.file.includes(o))),
  );
  // One window for each look (layout, theme and size): a layout switched in a running window can stand still.
  const looks = new Map<string, Shot[]>();
  for (const s of wanted) {
    const k = JSON.stringify([
      s.layout,
      s.theme,
      s.window,
      s.zoom,
      s.fresh ? s.file : "",
    ]);
    looks.set(k, [...(looks.get(k) ?? []), s]);
  }
  let n = 0;
  for (const shots of looks.values()) {
    const look = shots[0] as Shot;
    put(join(appHome, "shared.json"), {
      "frame.welcomed": "finished",
      layout: look.layout,
    });
    put(join(appHome, "settings.json"), {
      sounds: { enabled: false },
      zoom: look.zoom,
      appearance: look.theme === DARK && look.side === "pc" ? "dark" : "light",
    });
    put(join(appHome, "window.json"), {
      state: "windowed",
      bounds: [win ? 0 : 30000, win ? 0 : 30000, ...look.window],
    });
    pw = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-manual-${++n}-${process.pid}`,
    });
    for (let i = 0; run(app, ["status"], env).status !== 0; i++) {
      if (i > 120) throw new Error("no window");
      await sleep(500);
    }
    run(app, ["do", "app.theme", "--name", look.theme], env);
    await live(8000);
    nameSpaces();
    await live(win ? 50_000 : 32_000);
    for (const s of shots) {
      for (const c of s.go.map((g) => filled(near, g))) {
        if (c.startsWith("app:"))
          run(app, ["do", ...c.slice(4).split(" ")], env);
        else if (c.startsWith("wait:")) await live(Number(c.slice(5)) * 1000);
        else go(c);
        await sleep(300);
      }
      if (s.go.some((g) => g.includes("{"))) nameSpaces();
      await live(settle + (s.wait ?? 0) * 1000);
      const frame = join(tree, "frame.png");
      const r = run(app, ["shot", frame], env);
      if (r.status !== 0) {
        console.log(`FAILED ${s.file}: ${r.stderr}`);
        process.exitCode = 1;
        continue;
      }
      finish(s, frame);
      for (const c of s.after ?? []) go(c);
      // A setup terminal left open makes the next window ask which terminal to show.
      for (const name of Object.keys(SETUP_SCREENS)) {
        const a = address.get(name);
        if (!a) continue;
        must(`end ${name}`, run(hc, ["kill", a], near.env));
        run(hc, ["rm", a], near.env);
        address.delete(name);
      }
      console.log(s.file);
    }
    if (args.includes("--debug"))
      copyFileSync(join(appHome, "shared.json"), join(out, "shared.json"));
    pw.close();
    pw = undefined;
    await sleep(1500);
  }
} finally {
  pw?.close();
  gateway.close();
  if (!args.includes("--keep")) {
    for (const c of cores) c.stop();
    rmSync(tree, { recursive: true, force: true });
    rmSync(shownHome, { recursive: true, force: true });
    rmSync(farHome, { recursive: true, force: true });
  } else console.log(`kept: ${tree} and ${shownHome}`);
}
