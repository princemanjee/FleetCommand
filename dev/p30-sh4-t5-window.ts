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
import { join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { planPath, readPlan, serializePlan } from "../src/plan-store.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-sh4-t5-shots");
const look =
  process.argv[3] === "fleet-view-lcars" ? "fleet-view-lcars" : "fleet-view";
const lcars = look === "fleet-view-lcars";
// Only the pictures of three pages (chat, dashboard, plan), and no checks file: `P30T5_PAGES=1`. This run makes no
// second copy of the project: the Dashboard lists a stray copy's folder in full, and the temporary folder holds this
// PC's home path.
const PAGES = process.env.P30T5_PAGES === "1";
const PAGES_DONE = new Error("pages done");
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
// The checks file is committed to a public repository: no line of it names this PC's home or its temporary folder.
const HOME_PATH =
  /[A-Za-z]:[\\/]+Users[\\/]+[^\\/"\s]+([\\/]+AppData[\\/]+Local[\\/]+Temp[\\/]+fc-p30t5-\w+)?/g;
/** The time `days` from now (before it when negative), as the limits file writes one. */
const isoAt = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString();
const note = (line: string) => {
  const s = line.replace(HOME_PATH, "<proof>");
  log.push(s);
  console.log(s);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

// The pictures go into a public repo, so they show no real home folder and no real machine name (review point 7). The
// throwaway tree is in the temporary folder (a spacedock is refused inside another repository), which on this PC is
// inside the owner's home. So everything in it runs with a made-up home folder, `user`, and the spacedocks stand
// inside that: FleetView shows a spacedock's folder in its portable form, "~/FleetCommand". The fleet is "proof-pc".
const tree = mkdtempSync(join(tmpdir(), "fc-p30t5-"));
const user = join(tree, "user");
mkdirSync(user, { recursive: true });
process.env.USERPROFILE = user;
process.env.HOME = user;
const MACHINE = "proof-pc";
// The private core names itself after the computer, and FleetView shows that name. On Windows a program that has these
// set in its own environment is told this name when it asks for the computer's (they are Windows' own, made for
// clustered services); nothing on the computer changes. The core, the window and fleetctl all start from here.
for (const k of [
  // What the core reads (tried: with this alone set, `hc server status` names the core "proof-pc").
  "COMPUTERNAME",
  "_CLUSTER_NETWORK_NAME_",
  "_CLUSTER_NETWORK_HOSTNAME_",
  "_CLUSTER_NETWORK_FQDN_",
])
  process.env[k] = MACHINE;
const REMOTE = "https://example.invalid/proof/FleetCommand.git";
// An agent whose Task is done and that no longer runs: it spoke in the team chat, and gets no icon in the chat strip.
const ENDED = "cmd-p1.ss1.sh1.t1";
const home = join(tree, "home");
const appHome = join(tree, "herdr");
mkdirSync(home, { recursive: true });
mkdirSync(appHome, { recursive: true });
const repo = join(user, "FleetCommand");
// A second copy of the same project in a folder of another name (the owner's window had a group "repo").
const copy = join(user, "repo");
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

for (const dir of PAGES ? [repo] : [repo, copy]) {
  mkdirSync(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["remote", "add", "origin", REMOTE], { cwd: dir });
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
    { cwd: dir },
  );
  note(
    `commission ${dir === repo ? "FleetCommand" : "repo"}: ${fc(["commission", "."], dir).out.split("\n").pop()}`,
  );
}
// Each copy's remote is what makes the two one project. A plain listing reads it from the record a scan left
// (`fleetctl doctor` in a copy, or this listing with --strays), so the scan is run once, as on the owner's machines.
note(
  `spacedock ls --strays: ${fc(["spacedock", "ls", "--strays"]).ok ? "ok" : "failed"}`,
);
// The fleet carries a made-up machine name, never this computer's (as dev/p24-product-shots-window.ts does).
{
  const file = join(home, "settings.json");
  const had = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)
    : { schema_version: 1 };
  writeFileSync(
    file,
    JSON.stringify({ ...had, fleet_name: MACHINE, name: MACHINE }, null, 2),
  );
  writeFileSync(join(home, "fleet.name"), `${MACHINE}\n`);
}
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
// The first task is done, and its agent's line is in the team chat: an ended agent (point 5).
for (const a of [
  [
    "say",
    "all",
    "P30 T5 proof: a line from an agent that has ended",
    "--from",
    ENDED,
  ],
]) {
  const r = fc(a);
  note(`${a.slice(0, 2).join(" ")}: ${r.ok ? "ok" : r.out.split("\n").pop()}`);
}
// The made-up plan is test data: its first Task is written as done into the plan file itself, before any window
// starts, the way the tests do (test/bugs.test.ts). Never through `fleetctl plan done` or `--status done`, which an
// agent is rightly refused, and only in the throwaway folder made above: anywhere else this stops.
{
  const file = planPath(repo);
  const inside = (p: string) =>
    resolve(p)
      .toLowerCase()
      .startsWith(`${resolve(tree).toLowerCase()}${sep}`);
  if (!inside(file) || !inside(repo) || !/fc-p30t5-/.test(resolve(tree)))
    throw new Error(`refused: ${file} is not inside the proof's own folder`);
  const plan = readPlan(repo);
  if (plan === undefined) throw new Error("the proof's plan was not made");
  writeFileSync(
    file,
    serializePlan({
      ...plan,
      items: plan.items.map((i) =>
        i.id === "P1.SS1.SH1.T1"
          ? { ...i, status: "done", completed: new Date().toISOString() }
          : i,
      ),
    }),
  );
  note("the made-up plan's first Task is written as done (test data)");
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
// What each part of the window last drew (mods/fleet-view/lib.js `seen`): the palette command "probe" copies it to
// the saved state, where it is read. A check reads what the window showed, never the source text (review point 5).
interface Seen {
  header?: string[];
  explorer?: {
    sec: string;
    rows: { key: string; level: number; label: string | null; sel: boolean }[];
  };
  explorerCount?: string;
  status?: { cells: { id: string; text: string }[]; noteRoom: number };
  lcarsNoteRoom?: number;
  strip?: string[];
  panes?: Record<string, string>;
  chatScreen?: string;
  brand?: { tour: boolean; size: number };
  at?: number;
}
async function probe(): Promise<Seen> {
  const before = (sharedOf("mp.devSeen") as Seen | undefined)?.at ?? 0;
  for (let i = 0; i < 20; i++) {
    run(["do", "fleet-view.probe"]);
    await sleep(1500);
    const now = sharedOf("mp.devSeen") as Seen | undefined;
    if (now?.at && now.at > before) return now;
  }
  return (sharedOf("mp.devSeen") as Seen | undefined) ?? {};
}
const cellsOf = (s: Seen) => (s.status?.cells ?? []).map((c) => c.text);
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
function agent(
  name: string,
  labels: Record<string, string>,
  argv: string[],
  cwd: string,
): string {
  // Its folder is one of the made-up ones: the window names a space after its terminal's folder.
  mkdirSync(cwd, { recursive: true });
  const r = hcRun([
    "run",
    "--cwd",
    cwd,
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
  try {
    return String(JSON.parse(r.stdout).address ?? "");
  } catch {
    return "";
  }
}
// A stand-in agent's terminal says what it is: a picture of it is not a bare shell (review point 4).
const standIn = (line: string) => [
  process.execPath,
  "-e",
  `console.log(${JSON.stringify(line)}); setInterval(() => {}, 1e6)`,
];
/** The address of the agent whose terminal has a tab in the window. */
let shownAgent = "";
function startAgents() {
  // The First Mate and the first agent carry herdr.space and herdr.tab, as `fleetctl hq` and a shown dispatch give
  // them: the window gives each its tab, so their terminals can be on show. The others run without a tab.
  agent(
    "first-mate",
    {
      "fleet.role": "first-mate",
      "fleet.class": "claude-code",
      "herdr.space": "fleet-hq",
      "herdr.tab": "first-mate",
    },
    [process.execPath, resolve(import.meta.dir, "t132-fake-first-mate.ts")],
    join(user, "fleet-hq"),
  );
  for (const [task, dock, tab] of [
    ["P28.SS1.SH1.T2", "FleetCommand", true],
    ["P28.SS2.SH1.T2", "FleetCommand", false],
    // The agent of the copy in the folder "repo": it belongs under FleetCommand, the project of its remote (point 8).
    ["P28.SS3.SH1.T2", "repo", false],
  ] as const) {
    if (PAGES && dock === "repo") continue;
    const name = `cmd-${task.toLowerCase()}`;
    const address = agent(
      name,
      {
        "fleet.class": "claude-code",
        "fleet.role": "commander",
        "fleet.task": task,
        "fleet.spacedock": dock,
        ...(tab ? { "herdr.space": dock, "herdr.tab": `${dock}:${task}` } : {}),
      },
      standIn(`P30 T5 proof: a stand-in for the agent of ${task}`),
      join(user, dock),
    );
    if (tab) shownAgent = address;
  }
}

async function openWindow(tag: string, first: boolean) {
  // The pictures are committed to a public repo: the window and the fleetctl it runs get a home folder of their own,
  // so no page reads the owner's session logs (the spend figures) or anything else of his.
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
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        layout: look,
        // The Dashboard's lower part, where the limits stand beside the machines, without the page's tiles above it.
        ...(PAGES ? { "mp.devDashSkip": 2 } : {}),
        // A saved limits reading (message 19), as the owner's window held one: Claude's week ended since it was read,
        // Codex's month was read six days ago. Nothing on this machine reads the limits again, so they stay as saved.
        "mp.limits": {
          claude: {
            ok: true,
            five_hour: null,
            seven_day: { used: 65, resets_at: isoAt(-2) },
            at: isoAt(-3),
          },
          codex: {
            ok: true,
            primary: {
              used: 1,
              window_minutes: 43200,
              resets_at: isoAt(24),
            },
            secondary: null,
            at: isoAt(-6),
          },
          checked: Date.now() - 3 * 86400000,
        },
      }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
    );
    // Herdr's own "Updated to <version>" note shows in a Herdr home that has not run this version, as this new home has
    // not. It is left to show (review point 1: a fault is never hidden from a picture): the pictures prove that the
    // status bar, and in the LCARS look the frame's bottom strip, keep out from under it (updatenote.js).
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
  for (let i = 0; i < 4; i++) {
    run(["do", "fleet-view.first-mate"]);
    await sleep(8000);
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
  if (PAGES) {
    // Message 23: three pages only, named as the merge asks for them: chat, dashboard, plan.
    shot("chat");
    for (const [name, cmd] of [
      ["dashboard", "fleet-view.dashboard"],
      ["plan", "fleet-view.go:project:FleetCommand@plan"],
    ] as const) {
      for (let i = 0; i < 3; i++) {
        run(["do", cmd]);
        await sleep(8000);
      }
      shot(name);
    }
    throw PAGES_DONE;
  }
  shot("1-first-mate-chat-history");
  // Herdr's own "Updated to" note shows on this first launch of a new Herdr home, over the window's bottom right
  // corner. The status bar (standard look) or the frame's bottom strip (LCARS look) leaves that corner free.
  {
    const s = await probe();
    note(`status bar: ${JSON.stringify(s.status)}`);
    const room = lcars ? s.lcarsNoteRoom : s.status?.noteRoom;
    check(
      Number(room) > 0,
      `1 (review): on a launch that shows Herdr's Updated note, the ${lcars ? "bottom strip" : "status bar"} leaves ${room} wide free under it`,
    );
    const cells = cellsOf(s);
    check(
      cells.includes("Claude limit: not read") &&
        cells.includes("Codex month 99% left, read 6 d ago"),
      `4 (message 17): the status bar shows both limits, worded: a window that ended is "not read", a saved figure says what it is of and its age (${cells.filter((c) => /claude|codex/i.test(c)).join(" | ") || "none"})`,
    );
    check(
      cells.some((c) => /^\d+ waiting for orders/.test(c)) &&
        !cells.some((c) => /reading/.test(c)),
      `9: the status bar counts the agents waiting for orders, and nothing still says reading (${cells.find((c) => /waiting/.test(c)) ?? "not found"})`,
    );
  }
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
  await sleep(10_000);
  check(
    !drafts()["chat:first-mate"],
    "after the restart no draft is saved for the box",
  );
  await settle();
  shot("4-after-restart-box-empty-line-in-chat");
  {
    // Herdr shows its note once for a version: on this second launch the room is given back.
    const s = await probe();
    const room = lcars ? s.lcarsNoteRoom : s.status?.noteRoom;
    check(
      room === 0,
      `1 (review): on a later launch no room is kept for the note (${room})`,
    );
  }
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
  await sleep(10_000);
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
    for (let i = 0; i < 2; i++) {
      run(["do", cmd]);
      await sleep(8000);
    }
    shot(name);
  }

  // ---- 5. The project's chat: the agent whose Task is done and that no longer runs has no icon in the strip.
  note("---- 5. the chat strip");
  for (let i = 0; i < 2; i++) {
    // The Plan tab, not the Overview: with two copies of one project the Overview lists each copy's own folder in
    // full (the owner needs it to remove a stray one), and the temporary folder holds this PC's home path.
    run(["do", "fleet-view.go:project:FleetCommand@plan"]);
    await sleep(4000);
    run(["do", "fleet-view.chat-pick:all"]);
    await sleep(6000);
  }
  {
    const s = await probe();
    const strip = (s.strip ?? []).map((n) => n.toLowerCase());
    note(`chat strip: ${JSON.stringify(s.strip)}`);
    check(
      strip.includes("cmd-p28.ss1.sh1.t2") && !strip.includes(ENDED),
      `5: the chat strip lists the running agents and not ${ENDED}, whose Task is done`,
    );
  }
  shot("11-chat-strip-without-the-ended-agent");

  // ---- 3 (before 2, so the explorer is open under both): the Agents explorer.
  note("---- 3. the Agents explorer");
  for (let i = 0; i < 2; i++) {
    run(["do", "fleet-view.explorer-agents"]);
    await sleep(6000);
  }
  {
    const s = await probe();
    const rows = s.explorer?.rows ?? [];
    note(
      `explorer (${s.explorer?.sec}, ${s.explorerCount}): ${JSON.stringify(rows.map((r) => [r.level, r.label, r.key]))}`,
    );
    const labels = rows.map((r) => r.label ?? "");
    check(
      ["P28.1.1 T2", "P28.2.1 T2", "P28.3.1 T2"].every((l) =>
        labels.includes(l),
      ),
      "3: the Agents explorer names every agent by its short id in full (P28.1.1 T2, P28.2.1 T2, P28.3.1 T2)",
    );
    check(
      !labels.some((l) => /cmd-|…|\.\.\./.test(l)),
      "3: no agent name in the explorer is cut or carries the cmd- form",
    );
    const groups = rows.filter((r) => r.level < 2).map((r) => r.label);
    check(
      groups.includes("FleetCommand") && !groups.includes("repo"),
      `8: the agent of the copy in the folder "repo" stands under FleetCommand; no group is named repo (${groups.join(", ")})`,
    );
  }
  shot("12-agents-explorer");

  // ---- 2. Templates, then a terminal.
  note("---- 2. Templates, then a terminal");
  run(["do", "fleet-view.templates"]);
  await sleep(6000);
  check(
    sharedOf("mp.view")?.kind === "templates",
    "the Templates page is open",
  );
  shot("6-templates-page");
  // The stand-in First Mate's own terminal has a tab in the window (its herdr.space and herdr.tab labels), as the
  // owner's has. The header's First Mate terminal button shows it, as the owner pressed it over Templates.
  note(`spaces: ${run(["ls"]).stdout.replace(/\s+/g, " ").slice(0, 400)}`);
  for (let i = 0; i < 2; i++) {
    run(["do", "fleet-view.first-mate-terminal"]);
    await sleep(8000);
  }
  check(sharedOf("mp.center") === "mp-terms", "a terminal is on show");
  check(
    sharedOf("mp.view")?.kind === "templates",
    "the page under it is still Templates",
  );
  {
    const s = await probe();
    note(
      `over Templates: header ${JSON.stringify(s.header)}, panes ${JSON.stringify(s.panes)}, chat ${s.chatScreen}`,
    );
    check(
      s.header?.length === 3 &&
        s.header[0] === "Terminals" &&
        s.header[1] === "fleet-hq",
      `2: the header names the terminal on show (${(s.header ?? []).join(" › ")})`,
    );
    const marked = (s.explorer?.rows ?? []).filter((r) => r.sel);
    check(
      !marked.some((r) => /templates/i.test(`${r.key} ${r.label}`)),
      `2: Templates is not marked in the explorer (marked: ${marked.map((r) => r.label).join(", ") || "none"})`,
    );
    check(
      Object.values(s.panes ?? {}).includes("First Mate"),
      "4 (message 6): the pane's header names the First Mate, not a program's path",
    );
    check(
      (s.header ?? []).length === 3 &&
        String(s.chatScreen ?? "").includes(
          `terminal ${(s.header ?? []).slice(1).join(" › ")}`,
        ),
      `3 (review): the chat's screen line names the same terminal (${s.chatScreen})`,
    );
  }
  shot("7-terminal-over-templates");
  // An agent's terminal, shown the same way.
  for (let i = 0; i < 2; i++) {
    run(["do", "agent.focus", "--terminal", shownAgent]);
    await sleep(6000);
  }
  {
    const s = await probe();
    note(
      `an agent's terminal: header ${JSON.stringify(s.header)}, panes ${JSON.stringify(s.panes)}, chat ${s.chatScreen}`,
    );
    check(
      s.header?.[0] === "Terminals" && s.header?.[1] === "FleetCommand",
      `4 (review): the header names the agent's terminal (${(s.header ?? []).join(" › ")})`,
    );
    check(
      Object.values(s.panes ?? {}).includes("P28.1.1 T2"),
      "4 (review): the pane's header names the agent by its short id",
    );
    const marked = (s.explorer?.rows ?? []).filter((r) => r.sel);
    check(
      marked.length === 1 && marked[0]?.label === "P28.1.1 T2",
      `2: the explorer marks the agent whose terminal is on show (${marked.map((r) => r.label).join(", ") || "none"})`,
    );
  }
  shot("13-an-agents-terminal");
  note(`\nwindow status: ${run(["status"]).stdout.slice(0, 1200)}`);
} catch (e) {
  if (e !== PAGES_DONE)
    check(
      false,
      `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
    );
} finally {
  await closeWindow().catch(() => {});
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  if (!PAGES)
    writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
