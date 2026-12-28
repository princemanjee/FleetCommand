// Task P30.SS2.SH1.T5 proof: the three try-it steps of the landing gate in the real Herdr window with this checkout's
// FleetView, hidden (dev/proof-window.ts), on a throwaway fleet with a private core, a Herdr home and a fleet home of its
// own. The project is a throwaway clone of this repository with its own made-up origin; nothing of the owner's is read
// or written, and this computer's name is replaced by a made-up one (dev/window-check-preload.ts).
//
//   1. A Task that changes the Bugs page has hand-made pictures only. Merge in its panel is refused, and the refusal
//      names the pages and the buttons that were not checked.
//   2. The real `fleetctl window check --page bugs` runs in the Task's isolated copy. Merge again: it lands.
//   3. The Task's panel holds the check's result and says where its pictures are.
//
// The Task is accepted through the plan store: only the owner accepts, and `task accept` asks the same gate.
//   bun dev/p30-g5-merge-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { faultKey, type KnownFault } from "../src/window-check.ts";
import { findProgram } from "./find-program.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { preloadOption } from "./window-check-preload.ts";

const out = resolve(process.argv[2] ?? "p30-g5-shots");
mkdirSync(out, { recursive: true });
const wasHome = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};
// On a Mac the folder every account shares: its path holds no person's name, and FleetView takes it for a Mac.
const tree = realpathSync(
  mkdtempSync(
    join(
      process.platform === "darwin" ? join("/", "Users", "Shared") : tmpdir(),
      "fc-g5-",
    ),
  ),
);
// Also when the setup below fails.
process.on("exit", () =>
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 }),
);
const user = join(tree, "user");
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const repo = join(user, "FleetCommand");
const origin = join(tree, "origin.git");
for (const d of [user, home, appHome]) mkdirSync(d, { recursive: true });
process.env.HOME = user;
process.env.USERPROFILE = user;
process.env.FLEET_HOME = home;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { acceptItem, addItem, readPlan } = await import("../src/plan-store.ts");
const { KNOWN_FAULTS_FILE, resultsDir } = await import(
  "../src/window-check-result.ts"
);
const top = resolve(import.meta.dir, "..");
const hc = findProgram("hc") as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const TASK = "P1.SS1.SH1.T1";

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
const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync(
    "git",
    ["-c", "user.name=proof", "-c", "user.email=p@example.invalid", ...a],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const fc = (args: string[], cwd = repo, env = process.env) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...args], {
    cwd,
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const must = (...args: string[]) => {
  const r = fc(args);
  if (r.code !== 0) throw new Error(`fleetctl ${args.join(" ")}: ${r.text}`);
  return r.text;
};

// ---- the project: this checkout's commit is its main
git(top, "clone", "-q", "--bare", top, origin);
git(origin, "update-ref", "refs/heads/main", git(top, "rev-parse", "HEAD"));
git(origin, "symbolic-ref", "HEAD", "refs/heads/main");
git(tree, "clone", "-q", "--branch", "main", origin, repo);
// The merge runs the project's own check: here one that is over at once.
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
pkg.scripts.check = "bun --version";
writeFileSync(join(repo, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
git(repo, "commit", "-qam", "a short check for the proof");
git(repo, "push", "-q", "origin", "main");
writeFileSync(
  join(home, "settings.json"),
  JSON.stringify({
    schema_version: 1,
    fleet_name: "proof-one",
    name: "proof-one",
  }),
);
writeFileSync(join(home, "fleet.name"), "proof-one\n");
must("commission", ".");
{
  // The merge rule of this repository itself: main may have moved on since the branch started.
  const ops = join(repo, ".fleet", "ops.toml");
  const now = existsSync(ops) ? readFileSync(ops, "utf8") : "";
  if (/^\[merge\]/m.test(now)) throw new Error("ops.toml has a [merge] part");
  mkdirSync(join(repo, ".fleet"), { recursive: true });
  writeFileSync(ops, `${now}\n[merge]\npolicy = "merge-commit"\n`);
}
must("plan", "init");
await addItem(repo, { level: "epic", id: "P1", title: "Harbour lights" });
await addItem(repo, {
  level: "feature",
  id: "P1.SS1",
  parent: "P1",
  title: "Signals",
});
await addItem(repo, {
  level: "sprint",
  id: "P1.SS1.SH1",
  parent: "P1.SS1",
  title: "Pier",
});
await addItem(repo, {
  level: "task",
  id: TASK,
  parent: "P1.SS1.SH1",
  title: "A word on the Bugs page",
  status: "review",
});
// The Tasks the known-faults file names are open in this plan too, as in the real one.
const listed = [
  ...new Set(
    (
      JSON.parse(readFileSync(join(repo, KNOWN_FAULTS_FILE), "utf8")) as {
        task: string;
      }[]
    ).map((l) => l.task),
  ),
];
for (const id of listed)
  await addItem(repo, {
    level: "task",
    id,
    parent: "P1.SS1.SH1",
    title: `Known fault ${id}`,
  });
must("berth", "get", TASK);
const berth = join(repo, ".fleet", "spacedock", `cmd-${TASK}`);
appendFileSync(
  join(berth, "mods", "fleet-view", "bugsview.js"),
  "\n// A change of the proof's own.\n",
);
git(berth, "commit", "-qam", "a word on the Bugs page");
const head = git(berth, "rev-parse", "HEAD");

const core = startCore(hc, home);
{
  // A core is named after this computer unless its core.json says otherwise (as dev/window-check.ts does).
  const hcRun = (...a: string[]) =>
    spawnSync(hc, a, { env: core.env, encoding: "utf8", timeout: 60_000 });
  const state = (
    process.platform === "win32"
      ? core.env.LOCALAPPDATA
      : core.env.XDG_STATE_HOME
  ) as string;
  const file = join(
    state,
    "herdr-core",
    core.env.HC_SESSION as string,
    "core.json",
  );
  hcRun("server", "stop");
  writeFileSync(
    file,
    JSON.stringify({
      ...JSON.parse(readFileSync(file, "utf8")),
      name: "proof-one",
    }),
  );
  hcRun("server", "start");
}
const env: Record<string, string | undefined> = {
  ...core.env,
  HOME: user,
  USERPROFILE: user,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
  BUN_OPTIONS: preloadOption(join(import.meta.dir, "window-check-preload.ts")),
  FLEET_WINDOW_CHECK_HOST: "proof-one",
  FLEET_WINDOW_CHECK_SECRETS: join(tree, "secret-values.json"),
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const doIt = (...a: string[]) => {
  const r = run(["do", ...a]);
  if (r.status !== 0) note(`do ${a.join(" ")}: ${r.stderr}${r.stdout}`);
};
const shot = (n: string) => {
  const r = run(["shot", join(out, `${n}.png`)]);
  note(`picture ${n}.png ${r.status === 0 ? "" : r.stderr}`);
};
/** Waits with a frame asked for now and then: a hidden window draws only when asked. */
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
    run(["shot", join(tree, "frame.png")]);
}
const gen = join(appHome, "mods/fleet-view/.gen");
type Said = { part: string; words: string[]; controls?: { name: string }[] };
let asked = 0;
/** What every part of the window draws now. */
async function words(): Promise<Said[]> {
  const tag = `g5w-${++asked}`;
  doIt(`fleet-view.words:${tag}`);
  for (let i = 0; i < 60; i++) {
    try {
      const w = JSON.parse(
        readFileSync(join(gen, "window-words.json"), "utf8"),
      );
      if (w.tag === tag) return w.parts;
    } catch {}
    if (i % 10 === 9) run(["shot", join(tree, "frame.png")]);
    await sleep(50);
  }
  return [];
}
const allText = async () => (await words()).flatMap((p) => p.words).join(" ");
let pressed = 0;
/** Press the control of this name, once; the error, or undefined. */
async function press(name: string): Promise<string | undefined> {
  const part = (await words()).find((p) =>
    p.controls?.some((c) => c.name === name),
  )?.part;
  if (part === undefined) return "it is not drawn";
  const tag = `g5p-${++pressed}`;
  doIt(`fleet-view.words:press:${JSON.stringify({ part, name, tag })}`);
  for (let i = 0; i < 60; i++) {
    try {
      const a = JSON.parse(
        readFileSync(join(gen, "window-press.json"), "utf8"),
      );
      if (a.tag === tag) return a.error;
    } catch {}
    if (i % 10 === 9) run(["shot", join(tree, "frame.png")]);
    await sleep(50);
  }
  return "no answer";
}
/** Merge asks for a second press within three seconds. Then the window's words are read until `until` is there. */
async function merge(until: RegExp): Promise<string> {
  let error: string | undefined = "never drawn";
  for (let i = 0; i < 40 && error !== undefined; i++) {
    error = await press("mp-tp-merge");
    if (error !== undefined) await frames(1500);
  }
  error ??= await press("mp-tp-merge");
  if (error !== undefined) note(`Merge: ${error}`);
  let text = "";
  for (const end = Date.now() + 180_000; Date.now() < end; await frames(400)) {
    text = await allText();
    if (until.test(text)) break;
  }
  return text;
}
/** What the check says when it runs, and the window with the Task's panel open. */
async function openPanel(): Promise<ProofWindow> {
  const w = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-g5-${process.pid}-${asked}`,
    log: join(tree, "window.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(500);
  }
  doIt("layout.switch", "--name", "fleet-view");
  await frames(8000);
  doIt(`fleet-view.task:FleetCommand|${TASK}`);
  await frames(5000);
  return w;
}
async function closed(w: ProofWindow) {
  w.close();
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(250);
}

let win: ProofWindow | undefined;
try {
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
      "mp.chatHidden": false,
      layout: "fleet-view",
      "mp.windowCheck": true, // its controls can be pressed by name (mods/fleet-view/press.js)
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1200] }),
  );
  // Opened twice: Herdr shows its "Updated to" notice for a new home's whole first launch.
  win = await openPanel();
  shot("0-hand-made");
  await closed(win);

  note("== 1. Hand-made pictures only, then Merge");
  const hand = join(tree, "hand-made");
  mkdirSync(hand);
  copyFileSync(join(out, "0-hand-made.png"), join(hand, "bugs.png"));
  note(must("task", "proof", TASK, "--pictures", hand, "--pages", "bugs"));
  const accept = fc(["task", "accept", TASK, "seen"]);
  note(`task accept: ${accept.text.slice(0, 1200)}`);
  check(
    accept.code !== 0 && accept.text.includes("pages not checked: Bugs"),
    "task accept is refused too, by the same gate",
  );
  await acceptItem(repo, TASK, "accepted for the proof");
  const main = () => git(repo, "rev-parse", "main");
  const before = main();
  win = await openPanel();
  let text = await merge(/Refused/);
  shot("1-merge-refused");
  check(
    text.includes("Refused") &&
      text.includes("pages not checked") &&
      text.includes("buttons not pressed"),
    "Merge is refused and names the pages and buttons not checked",
  );
  check(main() === before, "main has not moved");
  await closed(win);

  note("== 2. The real check on that branch, then Merge again");
  spawnSync(process.execPath, ["install", "--frozen-lockfile"], {
    cwd: berth,
    env: { ...process.env, ...wasHome },
  });
  const t0 = Date.now();
  const r = spawnSync(
    process.execPath,
    ["src/cli.ts", "window", "check", "--page", "bugs"],
    {
      cwd: berth,
      encoding: "utf8",
      env: { ...process.env, ...wasHome, FLEET_HOME: home },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  writeFileSync(join(out, "check.log"), `${r.stdout}${r.stderr}`);
  note(
    `window check --page bugs: exit ${r.status} in ${Math.round((Date.now() - t0) / 1000)} s`,
  );
  for (const l of r.stdout.split("\n").slice(-6)) note(`  ${l}`);
  const dir = resultsDir(repo, head);
  check(
    existsSync(dir) && readdirSync(dir).some((f) => f.endsWith(".json")),
    "the check recorded its own result for the branch's commit",
  );
  // What of this run no line of the real list covers. The gate must refuse for it; then this throwaway project's own main
  // gets the lines, with an open Task of its own, as the First Mate would land them. The real list is not touched.
  const found = JSON.parse(
    readFileSync(
      join(dir, readdirSync(dir).find((f) => f.endsWith(".json")) as string),
      "utf8",
    ),
  ) as { rows: { id: string; findings: { part: string; text: string }[] }[] };
  const listFile = join(repo, KNOWN_FAULTS_FILE);
  const known = JSON.parse(readFileSync(listFile, "utf8")) as KnownFault[];
  const have = new Set(known.map(faultKey));
  const more = found.rows
    .flatMap((row) =>
      row.findings.map((f) => ({ page: row.id, part: f.part, text: f.text })),
    )
    .filter((l) => !have.has(faultKey(l)));
  note(
    `findings of this run that the real list does not cover: ${more.length}`,
  );
  for (const l of more) note(`  ${l.page} | ${l.part} | ${l.text}`);
  let base = before;
  if (more.length > 0) {
    win = await openPanel();
    text = await merge(/Merged|Refused/);
    shot("2a-merge-refused-for-new-faults");
    check(
      text.includes("Refused") && main() === before,
      "with a fault the list does not name, Merge is still refused",
    );
    await closed(win);
    const id = "P1.SS1.SH1.T2";
    await addItem(repo, {
      level: "task",
      id,
      parent: "P1.SS1.SH1",
      title: "What this run found",
    });
    writeFileSync(
      listFile,
      `${JSON.stringify([...known, ...more.map((l) => ({ ...l, task: id }))], null, 2)}\n`,
    );
    git(repo, "commit", "-qam", "the proof's own list of known faults");
    git(repo, "push", "-q", "origin", "main");
    base = main();
  }
  win = await openPanel();
  text = await merge(/Merged|Refused/);
  shot("2-merged");
  if (text.includes("Refused"))
    note(text.slice(text.indexOf("Refused")).slice(0, 900));
  check(!text.includes("Refused") && text.includes("Merged"), "Merge lands");
  check(
    main() !== base &&
      spawnSync("git", ["merge-base", "--is-ancestor", head, "main"], {
        cwd: repo,
      }).status === 0,
    "the branch's commit is on main",
  );

  note("== 3. The Task holds the result and its pictures");
  doIt("fleet-view.dashboard");
  await frames(2000);
  doIt(`fleet-view.task:FleetCommand|${TASK}`);
  await frames(5000);
  shot("3-task-overview");
  const tab = (await words())
    .flatMap((p) => p.controls ?? [])
    .map((c) => c.name)
    .filter((c) => c.startsWith("mp-tp-"));
  note(`the panel's controls: ${tab.join(", ")}`);
  const chat = tab.find((c) => /chat|activity/.test(c));
  if (chat !== undefined) await press(chat);
  await frames(4000);
  text = await allText();
  shot("3-task-result");
  check(
    text.includes("Whole-app check: commit") && text.includes("Pictures:"),
    "the panel says the check's result and where its pictures are",
  );
  const notes = readPlan(repo)?.items.find((i) => i.id === TASK)?.notes ?? [];
  for (const x of notes) note(`note: ${x.text}`);
  const run1 = readdirSync(dir).find((f) => !f.includes("."));
  const pictures = run1 === undefined ? [] : readdirSync(join(dir, run1));
  note(`pictures kept: ${pictures.join(", ")}`);
  check(
    ["bugs-10s", "bugs-plain-", "bugs-dark-"].every((p) =>
      pictures.some((f) => f.startsWith(p)),
    ),
    "a picture of the page in each of its three looks is kept",
  );
  if (run1 !== undefined)
    for (const f of pictures)
      if (f.startsWith("bugs"))
        copyFileSync(join(dir, run1, f), join(out, `kept-${f}`));
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.stack ?? e)})`,
  );
} finally {
  win?.close();
  core.stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
