// Task P30.SS2.SH5.T4 proof, in the real window: a build Task with a read-only template is started from its task panel
// (Start as build) and refused with the template that fits; with that one it starts; a researcher Task starts from the
// panel (Start agent). A throwaway fleet: a temporary repository, a fleet home, a private herdr-core and a Herdr home of
// its own, a made-up home folder and machine name, so no frame shows this person's spend, paths or computer. No model
// can be reached (below). The window opens hidden.
//   bun dev/p30-w4-tools-window.ts <out folder> [--wait <s>]
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "w4-shots");
mkdirSync(out, { recursive: true });
const wi = args.indexOf("--wait");
const wait = Number(wi >= 0 ? args[wi + 1] : "12") * 1000;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const win = process.platform === "win32";
const which = (p: string) =>
  spawnSync(win ? "where" : "sh", win ? [p] : ["-c", `command -v ${p}`], {
    encoding: "utf8",
  })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
// A short tree with a made-up name: the paths the window shows say nothing of this computer or its owner.
const tree = mkdtempSync(join(win ? "C:\\" : "/tmp", "lantern-"));
const appHome = join(tree, "herdr");
mkdirSync(appHome);
const repo = join(tree, "Lantern");
const home = join(repo, ".fleet", "home");
mkdirSync(home, { recursive: true });
const git = (...a: string[]) =>
  spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
    cwd: repo,
    encoding: "utf8",
  });
git("init", "-q", "-b", "main");
writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
git("add", ".");
git("commit", "-q", "-m", "init");
const fleetctl = (...a: string[]) =>
  spawnSync(
    process.execPath,
    [resolve(import.meta.dir, "..", "src", "cli.ts"), ...a],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
    },
  );
const must = (...a: string[]) => {
  const r = fleetctl(...a);
  if (r.status !== 0)
    throw new Error(`fleetctl ${a.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};
// Every class's program is the stand-in harness, named by its full path. A PATH entry is not enough: a core's terminal
// on Windows does not keep it, and the real program started there. There is no class setting for a program, so the
// window's fleetctl (and this script's probe of it) is run with a preload that sets every class. The dead model and
// proxy addresses are a second guard, and the run fails if a model reply was recorded for the throwaway fleet.
const standIn = join(tree, win ? "stand-in.exe" : "stand-in");
const built = spawnSync(
  process.execPath,
  [
    "build",
    "--compile",
    resolve(import.meta.dir, "..", "test", "fixtures", "fake-harness.mjs"),
    "--outfile",
    standIn,
  ],
  { encoding: "utf8" },
);
if (built.status !== 0) throw new Error(`stand-in: ${built.stderr}`);
// The same under each name on PATH, for what fleetctl itself runs by name (PATH holds outside the core's terminals).
const bin = join(tree, "bin");
mkdirSync(bin);
for (const name of ["claude", "codex", "agy", "opencode", "gemini"])
  copyFileSync(standIn, join(bin, win ? `${name}.exe` : name));
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
const adapters = JSON.stringify(
  resolve(import.meta.dir, "..", "src", "adapters.ts"),
);
const preload = join(tree, "stand-in-classes.ts");
writeFileSync(
  preload,
  `const a = await import(${adapters});
for (const c of [...a.SHIP_CLASSES, ...a.ACP_SHIP_CLASSES])
  Object.assign(c, { program: ${JSON.stringify(standIn)}, acp: undefined });
// The computer's own name is read from the system, not from a setting: a made-up one here too.
const { mock } = await import("bun:test");
const os = { ...(await import("node:os")), hostname: () => "sample-pc" };
for (const id of ["node:os", "os"]) mock.module(id, () => ({ ...os, default: os }));
`,
);
const probe = join(tree, "stand-in-probe.ts");
writeFileSync(
  probe,
  `const a = await import(${adapters});
for (const c of [...a.SHIP_CLASSES, ...a.ACP_SHIP_CLASSES])
  console.log(JSON.stringify([c.name, a.buildArgv(c)[0], c.acp === undefined]));
`,
);
// Run as the installed mod runs fleetctl: stops unless what every class would start is the stand-in.
const onlyStandIns = (mod: { command: string; args: string[] }) => {
  const r = spawnSync(mod.command, [...mod.args.slice(0, -1), probe], {
    encoding: "utf8",
  });
  const classes = r.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as [string, string, boolean]);
  const real = classes.filter(([, p, plain]) => p !== standIn || !plain);
  if (r.status !== 0 || classes.length === 0 || real.length > 0)
    throw new Error(
      `a real program could start: ${real.map((c) => c[0]).join(", ") || r.stderr}`,
    );
  return classes.length;
};
for (const name of ["ANTHROPIC_BASE_URL", "HTTPS_PROXY", "HTTP_PROXY"])
  process.env[name] = "http://127.0.0.1:9";
process.env.NO_PROXY = "localhost,127.0.0.1";
// The spend, log and usage readers read a home folder made here, never this person's own.
const realHome = homedir();
const fakeHome = join(tree, "home");
mkdirSync(fakeHome);
Object.assign(process.env, {
  HOME: fakeHome,
  USERPROFILE: fakeHome,
  APPDATA: join(fakeHome, "AppData", "Roaming"),
  LOCALAPPDATA: join(fakeHome, "AppData", "Local"),
});
for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME"])
  delete process.env[name];
const seen = spawnSync(
  process.execPath,
  ["-e", "console.log(require('node:os').homedir())"],
  { encoding: "utf8" },
).stdout.trim();
if (seen !== fakeHome) throw new Error(`the home folder is still ${seen}`);
// Model replies the coding program recorded for the throwaway repository and its berths.
const replies = () => {
  const projects = join(realHome, ".claude", "projects");
  if (!existsSync(projects)) return 0;
  let n = 0;
  for (const d of readdirSync(projects).filter((d) =>
    d.includes(basename(tree)),
  ))
    for (const f of readdirSync(join(projects, d), { recursive: true }))
      if (String(f).endsWith(".jsonl"))
        for (const line of readFileSync(join(projects, d, String(f)), "utf8")
          .split("\n")
          .filter((l) => l.includes('"type":"assistant"')))
          if (JSON.parse(line).message?.usage?.output_tokens > 0) n++;
  return n;
};

must("commission", repo);
// A made-up machine and fleet name, an empty failure log of its own, and no StarFleet Command to ask.
const machine = "sample-pc";
const failures = join(fakeHome, "FAILURE-LOG.md");
writeFileSync(failures, "# Failure log\n");
const settingsFile = join(home, "settings.json");
writeFileSync(
  settingsFile,
  JSON.stringify({
    ...(existsSync(settingsFile)
      ? JSON.parse(readFileSync(settingsFile, "utf8"))
      : { schema_version: 1 }),
    fleet_name: machine,
    name: machine,
    failure_log: failures,
    starfleet_command: "http://127.0.0.1:9",
  }),
);
writeFileSync(join(home, "fleet.name"), `${machine}\n`);
const TRY = "Try it: 1. Open it.";
const addTask = (title: string, desc = TRY) =>
  /added (\S+)/.exec(
    must("task", "add", title, "--desc", desc, "--root", repo),
  )?.[1] as string;
// Accepted work first, so the plan gate lets the next build Task go on.
const first = addTask("Built before");
const { acceptItem } = await import("../src/plan-store.ts");
await acceptItem(repo, first, "it works");
const task = addTask("Build the camera");
const research = addTask("Research which camera to use");
must("plan", "set", research, "--agent", "researcher", "--root", repo);
must("agent", "join", "dana", "--class", "claude-code");
for (const id of [task, research])
  must("task", "set", id, "--assignee", "dana", "--root", repo);
must("plan", "set", task, "--agent", "researcher", "--root", repo);

const core = startCore(hc, home);
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  console.log(`frame: ${name}.png ${r.status === 0 ? "" : r.stderr}`);
};
// The private core calls itself by this computer's name: stopped, renamed in its own core.json and started again.
const stateRoot = (win ? env.LOCALAPPDATA : env.XDG_STATE_HOME) as string;
const coreJson = join(
  stateRoot,
  "herdr-core",
  env.HC_SESSION as string,
  "core.json",
);
const server = (...a: string[]) =>
  spawnSync(hc, ["server", ...a], { env, encoding: "utf8", windowsHide: true });
server("stop");
writeFileSync(
  coreJson,
  JSON.stringify({
    ...JSON.parse(readFileSync(coreJson, "utf8")),
    name: machine,
  }),
);
server("start");
const named = JSON.parse(server("status", "--json").stdout).core?.name;
if (named !== machine) throw new Error(`the core is named ${named}`);
const terminals = () =>
  spawnSync(hc, ["ls"], { env, encoding: "utf8", windowsHide: true }).stdout;
const log: string[] = [];
// The window gives no page text, so what its pages read is checked: none may hold this person's or computer's name.
const realNames = [userInfo().username, hostname()].map((n) => n.toLowerCase());
const noRealNames = () => {
  for (const read of [
    ["spend", "panel", "--json"],
    ["waste", "--json"],
    ["sector", "ls", "--json"],
    ["agent", "ls", "--json"],
    ["screen", "fleet", "--json"],
  ]) {
    const r = spawnSync(
      process.execPath,
      [
        "--preload",
        preload,
        resolve(import.meta.dir, "..", "src", "cli.ts"),
        ...read,
      ],
      { cwd: repo, encoding: "utf8", env: { ...env, FLEET_HOME: home } },
    );
    const said = `${r.stdout}${r.stderr}`.toLowerCase();
    const name = realNames.find((n) => said.includes(n));
    if (name !== undefined)
      throw new Error(`fleetctl ${read.join(" ")} holds a real name`);
    log.push(`${read.join(" ")}: exit ${r.status}, no real name`);
  }
};
let pw: ProofWindow | undefined;
try {
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  // Every installed mod starts fleetctl with the preload; checked before a window opens.
  const mods = join(appHome, "mods");
  for (const name of readdirSync(mods)) {
    const file = join(mods, name, "fleetctl.json");
    if (!existsSync(file)) continue;
    const was = JSON.parse(readFileSync(file, "utf8"));
    const mod = { ...was, args: ["--preload", preload, ...was.args] };
    writeFileSync(file, JSON.stringify(mod));
    log.push(`${name}: ${onlyStandIns(mod)} classes start the stand-in`);
  }
  if (log.length === 0) throw new Error("no mod names a fleetctl to check");
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  // No "Updated to" notice over the frames, and no sound.
  const version = run(["--version"]).stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? "";
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  writeFileSync(
    join(appHome, "settings.json"),
    JSON.stringify({ sounds: { enabled: false } }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({
      state: "windowed",
      bounds: win ? [0, 0, 1900, 1300] : [30000, 30000, 1900, 1300],
    }),
  );
  noRealNames();
  // Hidden, never on the owner's desktop (dev/proof-window.ts, task P10.SS1.SH1.T171).
  pw = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-w4-${process.pid}`,
    show: showWindowFlag(),
  });
  console.log(`window opened ${pw.how}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  // A window just opened reads its projects for a while; frames are asked for all along so a hidden one draws.
  for (let i = 0; i < 10; i++) {
    await sleep(2000);
    shot("0-loading");
  }
  const press = (id: string, kind = "") =>
    run(["do", `fleet-view.task-start:Lantern|${id}${kind && `|${kind}`}`]);
  // A notice stays 5 seconds: frames every 2 seconds catch it.
  const frames = async (name: string) => {
    for (let i = 0; i < 8; i++) {
      await sleep(2000);
      shot(`${name}-${i}`);
    }
  };
  // A busy computer loads the window late and a press before that does nothing: each step is pressed again until what
  // it does is seen outside the window, and the run fails when it never is.
  const until = async (seen: () => boolean) => {
    for (const end = Date.now() + wait * 2; Date.now() < end; ) {
      if (seen()) return true;
      await sleep(1000);
    }
    return seen();
  };
  const step = async (
    what: string,
    go: () => Promise<void>,
    seen: () => boolean,
  ) => {
    for (let i = 1; i <= 6; i++) {
      await go();
      if (await until(seen)) {
        log.push(`${what}: seen at try ${i}`);
        return;
      }
    }
    throw new Error(`${what}: never seen`);
  };
  const started = (id: string) =>
    terminals().includes(`"cmd-${id.toLowerCase()}"`);
  // Use gives the template a refusal offers, so the plan naming builder shows that the refusal came first.
  await step(
    "refused, then Use builder",
    async () => {
      press(task, "build");
      await frames("1-refused");
      if (started(task)) throw new Error("a read-only template started");
      press(task, "use");
    },
    () => /^agent: builder$/m.test(must("task", "show", task, "--root", repo)),
  );
  log.push(`terminals after the refusal:\n${terminals()}`);
  await step(
    "the builder start",
    async () => {
      press(task, "build");
      await frames("2-starts");
    },
    () => started(task),
  );
  await sleep(wait);
  shot("3-running");
  log.push(`terminals after the builder start:\n${terminals()}`);
  await step(
    "the researcher start",
    async () => {
      press(research);
      await frames("4-research");
    },
    () => started(research),
  );
  await sleep(wait);
  shot("5-research-running");
  log.push(`terminals after the researcher start:\n${terminals()}`);
  noRealNames();
  log.push(`model replies recorded: ${replies()}`);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  console.log(log.join("\n"));
  if (replies() > 0) throw new Error("a model answered: this run was not free");
} catch (e) {
  // Printed here: a failing clean-up below would hide it.
  console.error(e);
  throw e;
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  try {
    rmSync(tree, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500,
    });
  } catch {
    console.log(`left behind: ${tree}`);
  }
}
