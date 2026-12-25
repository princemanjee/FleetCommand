// Task P30.SS2.SH5.T4 proof, in the real window: a build Task with a read-only template is started from its task panel
// (Start as build) and refused with the template that fits; with that one it starts; a researcher Task starts from the
// panel (Start agent). A throwaway fleet: a temporary repository, a fleet home, a private herdr-core and a Herdr home of
// its own. No model can be reached (below). The window opens hidden.
//   bun dev/p30-w4-tools-window.ts <out folder> [--wait <s>]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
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
const appHome = mkdtempSync(join(tmpdir(), "fh-w4-"));
const tree = mkdtempSync(join(tmpdir(), "fc-w4-"));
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
// `claude` and `agy` on this PATH are the stand-in harness, compiled so that every system finds it as a program. A
// core's terminal on Windows does not keep this PATH, so the real program starts there: every model address and proxy
// is therefore a dead one, and the run fails if a model reply was recorded for the throwaway fleet.
const bin = join(tree, "bin");
mkdirSync(bin);
for (const name of ["claude", "agy"]) {
  const built = spawnSync(
    process.execPath,
    [
      "build",
      "--compile",
      resolve(import.meta.dir, "..", "test", "fixtures", "fake-harness.mjs"),
      "--outfile",
      join(bin, win ? `${name}.exe` : name),
    ],
    { encoding: "utf8" },
  );
  if (built.status !== 0) throw new Error(`stand-in: ${built.stderr}`);
}
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
for (const name of ["ANTHROPIC_BASE_URL", "HTTPS_PROXY", "HTTP_PROXY"])
  process.env[name] = "http://127.0.0.1:9";
process.env.NO_PROXY = "localhost,127.0.0.1";
// Model replies the coding program recorded for the throwaway repository and its berths.
const replies = () => {
  const projects = join(homedir(), ".claude", "projects");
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
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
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
const terminals = () =>
  spawnSync(hc, ["ls"], { env, encoding: "utf8", windowsHide: true }).stdout;
const log: string[] = [];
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
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({
      state: "windowed",
      bounds: win ? [0, 0, 1900, 1300] : [30000, 30000, 1900, 1300],
    }),
  );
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
  for (let i = 0; i < 45; i++) {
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
  press(task, "build");
  await frames("1-refused");
  log.push(`terminals after the refusal:\n${terminals()}`);
  must("plan", "set", task, "--agent", "builder", "--root", repo);
  await sleep(wait);
  press(task, "build");
  await frames("2-starts");
  await sleep(wait * 2);
  shot("3-running");
  log.push(`terminals after the builder start:\n${terminals()}`);
  press(research);
  await frames("4-research");
  await sleep(wait * 2);
  shot("5-research-running");
  log.push(`terminals after the researcher start:\n${terminals()}`);
  log.push(`model replies recorded: ${replies()}`);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  console.log(log.join("\n"));
  if (replies() > 0) throw new Error("a model answered: this run was not free");
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
