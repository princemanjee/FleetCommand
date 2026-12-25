// Task P30.SS2.SH4.T5 proof: the real Herdr window with this checkout's FleetView, on a throwaway home, for the faults
// read in the owner's own PC window on 25 Dec 2026. The window is hidden (dev/proof-window.ts); a private herdr-core, a
// Herdr home and a fleet home of their own, and a throwaway "FleetCommand" spacedock, so nothing of the owner's is read
// or written. A stand-in First Mate (dev/t132-fake-first-mate.ts) and two stand-in Commanders run in the private core.
//
// The task's "try it" steps, in order:
//   1. A line is sent to the First Mate with a file (typed, attached, Enter). Its saved draft must be gone and the
//      line in the window's backup. The window is closed and opened: the box is empty and the line is in the chat.
//      Then a line is typed and not sent, the window closed and opened: it is back in the box.
//   2. Templates is opened, then a terminal: the header names the terminal, and Templates is not marked.
//   3. The Agents explorer: every agent has its short id in full (P28.1.1 T2 and P28.2.1 T2 differ).
//   4. The status bar says what the Claude and Codex figures are (the values are the stale ones the owner's window held).
// Also on the pictures: the First Mate's chat lists its history with no project open (7), one pill names it (6), and
// the status bar says who is idle and who needs the owner (9).
//   bun dev/p30-sh4-t5-window.ts <out folder> [fleet-view | fleet-view-lcars]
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
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-sh4-t5-shots");
const look =
  process.argv[3] === "fleet-view-lcars" ? "fleet-view-lcars" : "fleet-view";
mkdirSync(out, { recursive: true });

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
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

const tree = mkdtempSync(join(tmpdir(), "fc-p30t5-"));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
mkdirSync(home, { recursive: true });
mkdirSync(appHome, { recursive: true });
const repo = join(tree, "FleetCommand");
const SENT = "P30 T5 proof: sent with a file, must not come back";
const UNSENT = "P30 T5 proof: typed and not sent, must come back";
const FILE = join(tree, "notes.txt");
writeFileSync(FILE, "a file that goes with the line\n");
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");
const fcEnv = { ...process.env, FLEET_HOME: home };
const fc = (args: string[], cwd = repo) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: fcEnv,
  });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
};

mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
spawnSync(
  "git",
  [
    "-c",
    "user.name=proof",
    "-c",
    "user.email=proof@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ],
  { cwd: repo },
);
note(`commission: ${fc(["commission", "."]).out.split("\n").pop()}`);
// A small plan, so the Plan tab, the Epics page and Artifacts have the same items to name (messages 2 and 7).
for (const a of [
  ["plan", "init"],
  ["plan", "add", "--level", "epic", "--title", "Proof planet"],
  [
    "plan",
    "add",
    "--level",
    "feature",
    "--parent",
    "P1",
    "--title",
    "Proof station",
  ],
  [
    "plan",
    "add",
    "--level",
    "sprint",
    "--parent",
    "P1.SS1",
    "--title",
    "Proof ship",
  ],
  [
    "plan",
    "add",
    "--level",
    "task",
    "--parent",
    "P1.SS1.SH1",
    "--title",
    "First proof task",
  ],
  [
    "plan",
    "add",
    "--level",
    "task",
    "--parent",
    "P1.SS1.SH1",
    "--title",
    "Second proof task",
  ],
]) {
  const r = fc(a);
  note(`${a.slice(0, 4).join(" ")}: ${r.ok ? "ok" : r.out.split("\n").pop()}`);
}
// The First Mate's history, as the ledger keeps it: what the owner wrote to it and what it answered.
for (const [to, text, from] of [
  ["first-mate", "P30 T5 proof: an earlier line to the First Mate", "admiral"],
  ["admiral", "P30 T5 proof: the First Mate's earlier answer", "first-mate"],
  ["first-mate", "P30 T5 proof: a second earlier line", "admiral"],
] as const)
  note(`say: ${fc(["say", to, text, "--from", from]).out.split("\n").pop()}`);

const backup = join(appHome, "mods", "fleet-view", ".gen", "owner-inputs");
const inputs = (): Record<string, unknown>[] =>
  existsSync(backup)
    ? readdirSync(backup)
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) =>
          readFileSync(join(backup, f), "utf8")
            .split("\n")
            .filter(Boolean)
            .flatMap((l) => {
              try {
                return [JSON.parse(l)];
              } catch {
                return [];
              }
            }),
        )
        .filter((x) => x.id && !x.receipt)
    : [];
const drafts = (): Record<string, string> => {
  try {
    return JSON.parse(
      readFileSync(
        join(appHome, "mods", "fleet-view", ".gen", "drafts.json"),
        "utf8",
      ),
    ) as Record<string, string>;
  } catch {
    return {};
  }
};
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const hcRun = (a: string[]) =>
  spawnSync(hc, a, { env, encoding: "utf8", timeout: 60_000 });
const shot = (n: string) => {
  const f = join(out, `${n}-${look}.png`);
  const r = run(["shot", f]);
  note(`frame: ${n}-${look}.png ${r.status === 0 ? "" : r.stderr}`);
};
// A window kept off every screen runs its timers only while something drives it: a palette command does.
async function until(f: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  let poked = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) {
      check(false, `${what} (not within ${ms} ms)`);
      return false;
    }
    if (kid && Date.now() - poked > 3000) {
      run(["do", "fleet-view.chat-pick:all"]);
      poked = Date.now();
    }
    await sleep(250);
  }
  check(true, `${what} (${Date.now() - t0} ms)`);
  return true;
}

/** A stand-in agent: a real process in the private core with the labels a dispatch gives. */
function agent(name: string, labels: Record<string, string>, argv: string[]) {
  const r = hcRun([
    "run",
    "--bg",
    "--json",
    "--no-parent",
    "--name",
    name,
    ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
    "--",
    ...argv,
  ]);
  if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}${r.stdout}`);
}
function startAgents() {
  agent(
    "first-mate",
    { "fleet.role": "first-mate", "fleet.class": "claude-code" },
    [process.execPath, resolve(import.meta.dir, "t132-fake-first-mate.ts")],
  );
  for (const task of ["P28.SS1.SH1.T2", "P28.SS2.SH1.T2"])
    agent(
      `cmd-${task.toLowerCase()}`,
      {
        "fleet.class": "claude-code",
        "fleet.role": "commander",
        "fleet.task": task,
        "fleet.spacedock": "FleetCommand",
      },
      [process.execPath, "-e", "setInterval(() => {}, 1e6)"],
    );
}

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
async function openWindow(tag: string, first: boolean) {
  // The pictures are committed to a public repo: the window and the fleetctl it runs get a home folder of their own,
  // so no page reads the owner's session logs (the spend figures) or anything else of his.
  const user = join(tree, "user");
  mkdirSync(user, { recursive: true });
  process.env.USERPROFILE = user;
  process.env.HOME = user;
  core = startCore(hc, home);
  env = {
    ...core.env,
    USERPROFILE: user,
    HOME: user,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
    FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
  };
  startAgents();
  if (first) {
    const il: string[] = [];
    const ic = runInstallCommand(["ui"], {
      out: (l) => il.push(l),
      err: (l) => il.push(l),
      herdrHome: appHome,
      env,
      srcDir: join(repoRoot, "src"),
      execPath: process.execPath,
      ask: () => false,
    });
    if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
    const now = Date.now();
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        layout: look,
        // As the owner's window held them: Claude's week ended since it was read, Codex's month was read six days ago.
        "mp.limits": {
          claude: {
            ok: true,
            five_hour: null,
            seven_day: { used: 65, resets_at: iso(now - 2 * DAY) },
            at: iso(now - 3 * DAY),
          },
          codex: {
            ok: true,
            primary: {
              used: 1,
              window_minutes: 43200,
              resets_at: iso(now + 24 * DAY),
            },
            secondary: null,
            at: iso(now - 6 * DAY),
          },
          checked: now - 3 * DAY,
        },
      }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
    );
    // Herdr's own "Updated to <version>" note shows once in a Herdr home that has not run this version, over the status
    // bar's right end. The owner's home has run it, so this new home says so too (as dev/t13-real-window.ts does).
    const ver = /(\d+\.\d+\.\d+)/.exec(
      spawnSync(app, ["--version"], { encoding: "utf8" }).stdout ?? "",
    )?.[1];
    if (ver)
      writeFileSync(
        join(appHome, "update-notes.json"),
        JSON.stringify({ last_run: ver, presented: [ver] }),
      );
  }
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30t5-${tag}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    // Three minutes: on a loaded PC a window after a restart took over one.
    if (i > 360) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", look]);
  await sleep(8000);
  // A page that shows nothing of this computer's own, with no project open.
  run(["do", "fleet-view.templates"]);
  await sleep(2000);
  // The First Mate's conversation, as the header's button opens it.
  run(["do", "fleet-view.first-mate"]);
  await sleep(6000);
}
// The window has read its lists (fleetctl's first answer takes over half a minute on a loaded PC): a picture that is
// to show a list or a conversation is taken after this. A hidden window reads only while something drives it.
async function settle() {
  for (let i = 0; i < 5; i++) {
    run(["do", "fleet-view.first-mate"]);
    await sleep(10_000);
  }
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(1500);
  core?.stop();
  kid = undefined;
  core = undefined;
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    try {
      kid?.close();
    } catch {}
    try {
      core?.stop();
    } catch {}
    process.exit(2);
  });

try {
  // ---- 1a. A line sent to the First Mate with a file.
  note(`---- 1. a line sent to the First Mate (${look})`);
  await openWindow("1", true);
  await until(
    () => sharedOf("mp.fmTalk") != null,
    180_000,
    "the First Mate's conversation is open",
  );
  await sleep(10_000);
  // The first seconds: every list says it is being read, never 0 and never the empty words.
  shot("0-first-seconds-reading");
  await settle();
  shot("1-first-mate-chat-history");
  run(["do", `fleet-view.chat-type:${SENT}`]);
  await until(
    () => drafts()["chat:first-mate"] === SENT,
    60_000,
    "the typed line is saved as the box's draft",
  );
  run(["do", `fleet-view.chat-attach:${FILE}`]);
  await sleep(4000);
  shot("2-typed-with-a-file");
  run(["do", `fleet-view.chat-send:${SENT}`]);
  await until(
    () => inputs().some((x) => String(x.text ?? "").includes(SENT)),
    120_000,
    "the sent line is in the window's backup",
  );
  const kept = inputs().find((x) => String(x.text ?? "").includes(SENT));
  check(
    String(kept?.text ?? "").includes("notes.txt"),
    "the line went with its file",
  );
  await until(
    () => !drafts()["chat:first-mate"],
    30_000,
    "the sent line's saved draft is cleared",
  );
  await sleep(8000);
  shot("3-sent");
  await closeWindow();
  note("window closed");

  // ---- 1b. Opened again: the box is empty and the line is in the chat.
  await openWindow("2", false);
  await sleep(20_000);
  check(
    !drafts()["chat:first-mate"],
    "after the restart no draft is saved for the box",
  );
  await settle();
  shot("4-after-restart-box-empty-line-in-chat");
  // An unsent line must come back.
  run(["do", `fleet-view.chat-type:${UNSENT}`]);
  await until(
    () => drafts()["chat:first-mate"] === UNSENT,
    60_000,
    "an unsent line is saved as the box's draft",
  );
  await closeWindow();
  note("window closed");
  await openWindow("3", false);
  await sleep(20_000);
  check(
    drafts()["chat:first-mate"] === UNSENT,
    "after the restart the unsent line is still saved",
  );
  await settle();
  shot("5-after-restart-unsent-line-back");

  // ---- The same items on the Plan tab, the Epics page and Artifacts: one set of words, and a board that says it scrolls.
  note("---- the plan's words");
  for (const [name, cmd] of [
    ["8-plan-tab-board", "fleet-view.go:project:FleetCommand@plan"],
    ["9-epics-page", "fleet-view.go:project:FleetCommand@epics"],
    // The breakdown, not the plan's text: the text names the plan's folder, which on this PC holds a home path.
    ["10-artifacts", "fleet-view.plan-tree"],
  ] as const) {
    for (let i = 0; i < 3; i++) {
      run(["do", cmd]);
      await sleep(8000);
    }
    shot(name);
  }

  // ---- 3 (before 2, so the explorer is open under both): the Agents explorer.
  note("---- 3. the Agents explorer");
  run(["do", "fleet-view.explorer-agents"]);
  await sleep(8000);

  // ---- 2. Templates, then a terminal.
  note("---- 2. Templates, then a terminal");
  run(["do", "fleet-view.templates"]);
  await sleep(6000);
  check(
    sharedOf("mp.view")?.kind === "templates",
    "the Templates page is open",
  );
  shot("6-templates-page");
  // A space with one terminal in a tab, so there is a terminal to show (a process that prints nothing).
  run([
    "do",
    "space.new",
    "--name",
    "fleet-hq",
    "--folder",
    // The terminal's title shows its folder: this checkout's, never a temporary one inside the home folder.
    repoRoot,
    // A plain terminal, and named so: the window's own terminal is not one of the private core's, so it cannot be made
    // an agent's here. Its pane's header shows the program's name ("Bun"), where Herdr's own showed the program's
    // path; an agent's pane shows the agent's name (test/p30-sh4-t5-window-faults.test.ts, 6.4).
    "--tab",
    "shell",
    "--argv",
    JSON.stringify([process.execPath, "-e", "setInterval(() => {}, 1e6)"]),
  ]);
  await sleep(6000);
  note(`spaces: ${run(["ls"]).stdout.replace(/\s+/g, " ").slice(0, 400)}`);
  run(["do", "fleet-view.templates"]);
  await sleep(4000);
  // The header's First Mate terminal button, as the owner pressed it over Templates.
  run(["do", "fleet-view.first-mate-terminal"]);
  await sleep(8000);
  check(sharedOf("mp.center") === "mp-terms", "a terminal is on show");
  check(
    sharedOf("mp.view")?.kind === "templates",
    "the page under it is still Templates",
  );
  shot("7-terminal-over-templates");
  note(`\nwindow status: ${run(["status"]).stdout.slice(0, 1200)}`);
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
  );
} finally {
  await closeWindow().catch(() => {});
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
