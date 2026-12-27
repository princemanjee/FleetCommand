// Task P30.SS2.SH5.T6 proof: "publish the docs update?" is answered once on the Decisions page of a real,
// hidden Herdr window, two more Tasks that change the manuals then land on main, and no new
// copy of the question appears. (The landings are `git merge` plus `fleetctl bearings`.) The project and fleet home are throwaway ones in the temporary folder, the
// project has no remote, its `pages:publish` only echoes, and `docker` is a stand-in, so nothing is published.
//   bun dev/p30-t6-docs-question-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commission } from "../src/commission.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { type PlanItem, readPlan } from "../src/plan-store.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-t6-shots");
mkdirSync(out, { recursive: true });
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log(s);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const tree = mkdtempSync(join(tmpdir(), "fc-t6-"));
const home = join(tree, "home");
const SD = "T6proof";
const repo = join(tree, SD);
mkdirSync(home);
mkdirSync(repo);

// A `docker` that answers, for the publish's "does Docker answer here?" question only.
const bin = join(tree, "bin");
mkdirSync(bin);
writeFileSync(join(tree, "docker.ts"), 'console.log("29.0.0-stand-in");\n');
const built = spawnSync(
  process.execPath,
  [
    "build",
    "--compile",
    join(tree, "docker.ts"),
    "--outfile",
    join(bin, process.platform === "win32" ? "docker.exe" : "docker"),
  ],
  { encoding: "utf8" },
);
if (built.status !== 0) throw new Error(`stand-in docker: ${built.stderr}`);
const pathName =
  Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
process.env[pathName] = `${bin}${delimiter}${process.env[pathName] ?? ""}`;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");

const ownEnv: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
};
for (const name of ["HERDR_APP_HOME", "XDG_STATE_HOME"]) delete ownEnv[name];
const fc = (args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: ownEnv,
  });
  const text = `${r.stdout}${r.stderr}`.trim();
  note(`$ fleetctl ${args.join(" ")} -> ${r.status}: ${text.slice(0, 300)}`);
  if (r.status !== 0) throw new Error(`fleetctl ${args[0]}: ${text}`);
  return text;
};
const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (rel: string, text: string) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
  git("add", rel);
  git("commit", "-q", "-m", `change ${rel}`);
};

const docsHolds = (): PlanItem[] =>
  (readPlan(repo, {})?.items ?? []).filter((i) =>
    i.hold?.source?.startsWith("docs-publish:"),
  );
const openDocs = () => docsHolds().filter((i) => i.hold?.state !== "answered");
const openAll = () =>
  (readPlan(repo, {})?.items ?? []).filter(
    (i) => i.hold !== undefined && i.hold.state !== "answered",
  );
const publishLines = () => {
  try {
    return readFileSync(join(repo, ".fleet", "ledger", "events.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.includes('"docs.publish"'));
  } catch {
    return [];
  }
};

/**
 * A Task whose branch changes a manual lands on main, and `fleetctl bearings` (which the page reads) sees
 * main moved. Agents are refused `task accept` and `ship merge`, so the branch is merged with git.
 */
function land(file: string): void {
  const added = fc(["task", "add", "--adhoc", "--desc", `change ${file}`]);
  const id = /P\d+\.SS\d+\.SH\d+\.T\d+/.exec(added)?.[0] as string;
  git("checkout", "-q", "-b", `fleet/cmd/${id}`);
  write(file, `${file}\n`);
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", `land ${id}`, `fleet/cmd/${id}`);
  fc(["bearings"]);
}

const appHome = mkdtempSync(join(tmpdir(), "fh-t6-"));
let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (n: string) => {
  const f = join(out, `${n}.png`);
  const r = run(["shot", f]);
  note(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const shared = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
async function until(f: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  let poked = t0;
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`${what}: not within ${ms} ms`);
    if (Date.now() - poked > 3000) {
      run(["do", `fleet-view.go:project:local:${SD}`]);
      poked = Date.now();
    }
    await sleep(250);
  }
  check(true, `${what} (${Date.now() - t0} ms)`);
}
const stop = () => {
  try {
    kid?.close();
  } catch (e) {
    note(`close error: ${e}`);
  }
  core?.stop();
  kid = undefined;
  core = undefined;
};
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    stop();
    process.exit(2);
  });

try {
  git("init", "-q", "-b", "main");
  git("config", "user.name", "proof");
  git("config", "user.email", "proof@example.invalid");
  write(
    "package.json",
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo published" } })}\n`,
  );
  commission(repo, { fleetHome: home });
  write(".gitignore", ".fleet/\n.fleet-decisions/\n");
  fc(["bearings"]); // the first look sets where counting starts
  land("docs/one.md");
  check(openDocs().length === 1, `one question is open (${openDocs().length})`);
  const id = openDocs()[0]?.id as string;

  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  const lines: string[] = [];
  const installed = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repoRoot, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (installed !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": `local:${SD}`,
      "mp.chatHidden": false,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30-t6-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  run(["do", `fleet-view.go:project:local:${SD}`]);
  await until(
    () => shared("mp.decisions")?.n === 1,
    300_000,
    "the window shows one waiting decision",
  );
  run(["do", "fleet-view.go:decisions"]);
  await sleep(5000);
  shot("1-question-waiting");
  run(["do", `fleet-view.decide:${id}`]);
  await sleep(6000);
  shot("2-answer-dialog");
  run(["do", "fleet-view.form-submit"]);
  await until(
    () => docsHolds()[0]?.hold?.publish?.state === "published",
    180_000,
    "the answer is stored and its publish (stand-in) finished",
  );
  note(`answer: ${JSON.stringify(docsHolds()[0]?.hold?.answer)}`);
  const before = openAll().length;
  note(`waiting decisions after the answer: ${before}`);

  let n = 0;
  for (const file of ["docs/two.md", "docs/three.md"]) {
    land(file);
    n++;
    await until(
      () => publishLines().length >= n,
      180_000,
      `${file} is published with no question`,
    );
    check(openDocs().length === 0, `no open docs question after ${file}`);
  }
  check(docsHolds().length === 1, `one question ever (${docsHolds().length})`);
  check(
    openAll().length === before,
    `waiting decisions stay ${before} (${openAll().length})`,
  );
  run(["do", `fleet-view.go:project:local:${SD}`]);
  await sleep(3000);
  run(["do", "fleet-view.go:decisions"]);
  // A loaded machine re-reads the answered decision late; the shot wants its publish line.
  await sleep(45_000);
  shot("3-after-two-landings");
  note(`window's waiting count: ${JSON.stringify(shared("mp.decisions")?.n)}`);
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  for (const d of [appHome, tree])
    try {
      rmSync(d, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 1000,
      });
    } catch (e) {
      note(`left behind: ${d} (${e})`);
    }
}
process.exit(failed ? 1 : 0);
