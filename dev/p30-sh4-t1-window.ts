// Task P30.SS2.SH4.T1 proof: Agents > Templates, "This project" saves in that project, in the real Herdr window,
// hidden (dev/proof-window.ts), on a throwaway fleet with a private core, a Herdr home and a fleet home of its own.
// Nothing of the owner's is read or written; this computer's name is replaced (dev/window-check-preload.ts).
//
// Two saves: one straight after a start (no project picked, Templates opened at once), one after the project is known.
// Each is checked in the file the save says it wrote, and again after the template is opened anew.
//   bun dev/p30-sh4-t1-window.ts <out folder> [fleet-view | fleet-view-lcars]
import { spawnSync } from "node:child_process";
import {
  existsSync,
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

const out = resolve(process.argv[2] ?? "p30-sh4-t1-shots");
const look = process.argv[3] ?? "fleet-view";
mkdirSync(out, { recursive: true });
// On a Mac the folder every account shares: its path holds no person's name, and FleetView takes it for a Mac.
const tree = realpathSync(
  mkdtempSync(
    join(
      process.platform === "darwin" ? join("/", "Users", "Shared") : tmpdir(),
      "fc-t1-",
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
/** Waits with a frame asked for now and then: a hidden window draws only when asked. */
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
    run(["shot", join(tree, "frame.png")]);
}
const gen = join(appHome, "mods/fleet-view/.gen");
type Said = { part: string; words: string[] };
let asked = 0;
async function words(): Promise<Said[]> {
  const tag = `t1w-${++asked}`;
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
/** Waits until the page's words hold `want`; gives back what it drew last. */
async function until(want: RegExp, ms = 30_000) {
  let text = "";
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    run(["shot", join(tree, "frame.png")]);
    text = await viewText();
    if (want.test(text)) break;
  }
  return text;
}

let pressed = 0;
/** Presses a control of the page by name, waiting for it to be drawn. */
async function press(name: string) {
  let said = "no answer";
  for (const end = Date.now() + 30_000; Date.now() < end; ) {
    const tag = `t1p-${++pressed}`;
    doIt(
      `fleet-view.words:press:${JSON.stringify({ part: "view", name, tag })}`,
    );
    for (let i = 0; i < 40; i++) {
      try {
        const a = JSON.parse(
          readFileSync(join(gen, "window-press.json"), "utf8"),
        );
        if (a.tag === tag) {
          if (a.error === undefined) return;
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
}

// code-search needs no skill, so its check passes on a throwaway machine; its effort starts at low.
const file = join(repo, ".fleet", "agents", "code-search.toml");
const saved = () => (existsSync(file) ? readFileSync(file, "utf8") : "");

/** Changes the effort of the open template, chooses "This project", presses Save and checks what the page and file say. */
async function changeAndSave(n: string, effort: string) {
  await press("mp-tpl-code-search");
  await until(/code-search: /);
  await press(`mp-tpl-effort-${effort}`);
  await press("mp-tpl-scope-project");
  await frames(1500);
  await press("mp-tpl-save-btn");
  const text = await until(/Saved to this project|Not saved/);
  check(
    text.includes(`Saved to this project: ${file}`),
    `${n}: the page says Saved with the project's full path (${/(Saved to this project|Not saved)[^|]*/.exec(text)?.[0]?.replaceAll(tree, "<proof>") ?? "nothing said"})`,
  );
  check(
    saved().includes(`effort = "${effort}"`),
    `${n}: the project's file holds effort ${effort}`,
  );
  await frames(2000);
  shot(`${n}-saved`);
  // Open the template again: from another page, then Templates.
  doIt("fleet-view.dashboard");
  await frames(2000);
  doIt("fleet-view.templates");
  const row = new RegExp(`claude-code · haiku · ${effort}`);
  const again = await until(row);
  check(row.test(again), `${n}: opened again, code-search shows ${effort}`);
  await frames(2000);
  shot(`${n}-opened-again`);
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
      name: `fc-proof-p30t1-${process.pid}-${launch}`,
      log: join(tree, "window.log"),
    });
    for (let i = 0; run(["status"]).status !== 0; i++) {
      if (i > 240) throw new Error("no window");
      await sleep(500);
    }
    doIt("layout.switch", "--name", look);
    if (launch === 2) {
      // The LCARS frame takes height: zoomed out, so the Save box is in the picture there too.
      if (look === "fleet-view-lcars")
        for (let i = 0; i < 2; i++) doIt("app.zoom_out");
      break;
    }
    await frames(4000);
    win.close();
    for (let i = 0; i < 40 && run(["status"]).status === 0; i++)
      await sleep(250);
  }

  note("---- straight after a start");
  doIt("fleet-view.templates");
  await frames(1000);
  shot("1-straight-after-start");
  const first = await until(/Save for/, 60_000);
  check(/Save for/.test(first), "straight after a start: a template is open");
  // Not the first template for the picture: its check names this computer (the preload does not reach that line),
  // and this repo is public.
  await press("mp-tpl-code-search");
  await until(/code-search: /);
  await frames(2000);
  shot("2-template-open");
  await changeAndSave("3-after-start", "high");

  note("---- after the project is known");
  doIt("fleet-view.dashboard");
  await frames(8000);
  doIt("fleet-view.templates:FleetCommand|open");
  await until(/Save for/);
  await changeAndSave("4-project-known", "medium");

  check(
    !existsSync(join(appHome, ".fleet", "agents")) &&
      !existsSync(join(appHome, "mods", "fleet-view", ".fleet")),
    "no template was written in FleetView's own folders",
  );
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
