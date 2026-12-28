// Task P30.SS2.SH4.T3 proof: the real Herdr window with this checkout's FleetView, hidden (dev/proof-window.ts), on a
// throwaway fleet with a private core, a Herdr home and a fleet home of its own. Nothing of the owner's is read or written;
// this computer's name is replaced by a made-up one (dev/window-check-preload.ts), so it is in no picture.
//
// The task's "try it" steps, and the two faults behind them:
//   1. A page name with a hyphen opens its page (go:tasks-page, go:projects-page); an unknown name says so.
//   2. Ctrl+K, "tasks", Enter opens the Tasks page.
//   3. Agents > Templates > New agent opens the builder within 3 seconds, measured from the press, with no "driver:" line.
//   bun dev/p30-f3-window.ts <out folder> [fleet-view | fleet-view-lcars]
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
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { preloadOption } from "./window-check-preload.ts";

const out = resolve(process.argv[2] ?? "p30-f3-shots");
const look = process.argv[3] ?? "fleet-view";
mkdirSync(out, { recursive: true });
// On a Mac the folder every account shares: its path holds no person's name, and FleetView takes it for a Mac.
const tree = realpathSync(
  mkdtempSync(
    join(
      process.platform === "darwin" ? join("/", "Users", "Shared") : tmpdir(),
      "fc-f3-",
    ),
  ),
);
const user = join(tree, "user");
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const repo = join(user, "FleetCommand");
for (const d of [user, home, appHome, repo]) mkdirSync(d, { recursive: true });
process.env.HOME = user;
process.env.USERPROFILE = user;
process.env.FLEET_HOME = home;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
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
const git = (...a: string[]) => spawnSync("git", a, { cwd: repo });
const fc = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, FLEET_HOME: home },
  });
  if (r.status !== 0)
    note(`fleetctl ${args.slice(0, 2).join(" ")}: ${r.stderr}`);
};
git("init", "-q");
git("remote", "add", "origin", "https://example.invalid/FleetCommand.git");
git(
  "-c",
  "user.name=proof",
  "-c",
  "user.email=proof@example.invalid",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "init",
);
fc("commission", ".");
// The fleet's name is this computer's unless it is given, and pages show it: a made-up one.
writeFileSync(
  join(home, "settings.json"),
  JSON.stringify({
    schema_version: 1,
    fleet_name: "proof-one",
    name: "proof-one",
  }),
);
writeFileSync(join(home, "fleet.name"), "proof-one\n");
fc("plan", "init");
fc("plan", "add", "--level", "epic", "--title", "Harbour lights");
fc("plan", "add", "--level", "feature", "--title", "Signals", "--parent", "P1");
fc("plan", "add", "--level", "sprint", "--title", "Pier", "--parent", "P1.SS1");
fc(
  "plan",
  "add",
  "--level",
  "task",
  "--title",
  "Draw the pier",
  "--parent",
  "P1.SS1.SH1",
);

const core = startCore(hc, home);
// A core is named after this computer unless its core.json says otherwise (as dev/window-check.ts does).
{
  const hcRun = (...a: string[]) =>
    spawnSync(hc, a, { env: core.env, encoding: "utf8", timeout: 60_000 });
  const root = (
    process.platform === "win32"
      ? core.env.LOCALAPPDATA
      : core.env.XDG_STATE_HOME
  ) as string;
  const file = join(
    root,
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
  const r = run(["shot", join(out, `${n}-${look}.png`)]);
  note(`picture ${n}-${look}.png ${r.status === 0 ? "" : r.stderr}`);
};
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
/** Waits with a frame asked for now and then: a hidden window draws only when asked. */
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
    run(["shot", join(tree, "frame.png")]);
}
const gen = join(appHome, "mods/fleet-view/.gen");
type Said = {
  part: string;
  words: string[];
  controls?: { name: string; label?: string }[];
};
let asked = 0;
/** What every part of the window draws now. */
async function words(): Promise<Said[]> {
  const tag = `f3w-${++asked}`;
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
const viewText = async () =>
  (await words())
    .filter((p) => p.part.startsWith("view"))
    .flatMap((p) => p.words)
    .join(" | ");
const allText = async () => (await words()).flatMap((p) => p.words).join(" | ");

let pressed = 0;
/** Presses a control by name, waiting for it to be drawn. Gives back when the press was carried out. */
async function press(
  part: string,
  name: string,
  more: { text?: string; key?: string } = {},
) {
  let said = "no answer";
  for (const end = Date.now() + 30_000; Date.now() < end; ) {
    const tag = `f3p-${++pressed}`;
    const at = Date.now();
    doIt(
      `fleet-view.words:press:${JSON.stringify({ part, name, tag, ...more })}`,
    );
    for (let i = 0; i < 40; i++) {
      try {
        const a = JSON.parse(
          readFileSync(join(gen, "window-press.json"), "utf8"),
        );
        if (a.tag === tag) {
          if (a.error === undefined) return at;
          said = a.error;
          break;
        }
      } catch {}
      if (i % 10 === 9) run(["shot", join(tree, "frame.png")]);
      await sleep(50);
    }
    await frames(600);
  }
  check(false, `${name} was pressed (${said})`);
  return Date.now();
}

/** From `from`, until the builder is drawn. */
async function builderDrawn(from: number) {
  let text = "";
  while (Date.now() - from < 20_000) {
    // A hidden window draws only for a frame, so one is asked before the words are read.
    run(["shot", join(tree, "frame.png")]);
    text = await viewText();
    if (text.includes("Every way fills one draft")) break;
    await sleep(100);
  }
  return { ms: Date.now() - from, text };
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
      layout: look,
      // Lets this window's controls be pressed by name (mods/fleet-view/press.js), as the window check does.
      "mp.windowCheck": true,
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1200] }),
  );
  // Opened twice: Herdr shows its "Updated to" notice for a new home's whole first launch.
  for (const launch of [1, 2]) {
    win = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-proof-p30f3-${process.pid}-${launch}`,
      log: join(tree, "window.log"),
    });
    for (let i = 0; run(["status"]).status !== 0; i++) {
      if (i > 240) throw new Error("no window");
      await sleep(500);
    }
    doIt("layout.switch", "--name", look);
    await frames(4000);
    if (launch === 2) break;
    win.close();
    for (let i = 0; i < 40 && run(["status"]).status === 0; i++)
      await sleep(250);
  }

  note("---- page names with a hyphen");
  for (const [name, title] of [
    ["tasks-page", "tasks-page"],
    ["projects-page", "projects-page"],
  ] as const) {
    doIt("fleet-view.dashboard");
    await frames(3000);
    doIt(`fleet-view.go:${name}`);
    await frames(3000);
    check(
      sharedOf("mp.view")?.kind === title,
      `go:${name} opens it (${sharedOf("mp.view")?.kind})`,
    );
    shot(`1-go-${name}`);
  }

  note("---- an unknown name");
  for (const [n, c] of [
    ["2-unknown-page", "fleet-view.go:engine-room"],
    ["3-unknown-command", "fleet-view.engine-room"],
  ] as const) {
    doIt("fleet-view.dashboard");
    await frames(3000);
    doIt(c);
    await frames(1500);
    const text = await allText();
    check(/no such (page|command)/i.test(text), `${c} is answered in words`);
    shot(n);
    await frames(6000);
  }

  note('---- Ctrl+K, "tasks", Enter');
  doIt("fleet-view.dashboard");
  await frames(3000);
  doIt("fleet-view.palette");
  await frames(2000);
  const palette = (await words()).find((p) => p.part === "palette");
  const field = palette?.controls?.find((c) => c.name.startsWith("field:"));
  check(Boolean(field), "the command list opened");
  await press("palette", field?.name ?? "field:text", { text: "tasks" });
  await frames(1000);
  shot("4-palette-tasks-typed");
  await press("palette", field?.name ?? "field:text", { key: "enter" });
  await frames(3000);
  check(
    sharedOf("mp.view")?.kind === "tasks-page",
    `Enter opens the Tasks page (${sharedOf("mp.view")?.kind})`,
  );
  shot("5-tasks-page");

  // No project has been picked in this window, as after a start: the page must still offer New agent.
  note("---- New agent");
  doIt("fleet-view.templates");
  await frames(6000);
  shot("6-templates");
  const from = await press("view", "mp-tpl-new");
  const made = await builderDrawn(from);
  check(
    made.ms <= 3000 && made.text.includes("Every way fills one draft"),
    `the builder is drawn ${made.ms} ms after the press`,
  );
  await frames(5000);
  shot("7-builder");
  check(!(await allText()).includes("driver:"), 'no "driver:" line');

  note("---- the builder asked for by command, straight from another page");
  doIt("fleet-view.dashboard");
  await frames(3000);
  const at = Date.now();
  doIt("fleet-view.templates:FleetCommand|new");
  const driven = await builderDrawn(at);
  check(driven.ms <= 3000, `the builder is drawn ${driven.ms} ms after`);
  await frames(3000);
  shot("8-builder-by-command");
  check(!(await allText()).includes("driver:"), 'no "driver:" line');
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
  );
} finally {
  win?.close();
  core.stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
