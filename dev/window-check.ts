// `fleetctl window check` (task P30.SS2.SH1.T1, ticket G1 of the FleetView fix plan): the real Herdr window, hidden, on
// a throwaway fleet, every page visited and recorded.
//
// Nothing of the real fleet is read or touched. The run has one folder of its own holding two sample machines. Each
// has a home folder (so the Spend page reads the sample session logs written here, never this machine's), a fleet
// home, its projects and a private herdr-core named after it; the first core reaches the second as another machine
// (`hc machine add --via`), so a page that asks the other machine gets a real answer. Secrets are made-up values in a
// file in the folder (FLEET_WINDOW_CHECK_SECRETS), never the system's store. The live store is in memory on 127.0.0.1
// (test/fake-live-store.ts) and is filled by the watcher's own feed code (src/livestore-feed.ts), one feed for each
// machine.
//
// It runs as three programs:
//   1. the first makes the folder, starts the second with the throwaway home and fleet home as its environment from
//      its first line, so nothing in it can read the real ones, and afterwards takes away whatever is left;
//   2. the second builds the fleet, opens the window, visits every page and writes the report;
//   3. the third holds the store and the feeds, so the store answers while the second waits on a program.
//
// Built on dev/proof-window.ts (the hidden window), dev/p24-product-shots-window.ts (the sample fleet) and
// dev/t32-store-away-window.ts (a store of its own).
import { spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  cpus,
  homedir,
  hostname,
  loadavg,
  version as osVersion,
  release,
  tmpdir,
  totalmem,
  userInfo,
} from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import sampleFleet from "../assets/demo/sample-fleet.json" with {
  type: "json",
};
import { modelCapKey } from "../src/director.ts";
import { listSpacedocks } from "../src/fleet-home.ts";
import { checkMod, findHerdrApp, runInstallCommand } from "../src/install.ts";
import { appendEvent } from "../src/ledger.ts";
import { terminalAgentPass } from "../src/livestore-agents.ts";
import { createFeed } from "../src/livestore-feed.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { type AgentValue, liveKey } from "../src/livestore-keys.ts";
import { readSpendValues } from "../src/livestore-spend.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { planPath, readPlan, validatePlan } from "../src/plan-store.ts";
import { localSectorName } from "../src/sector-names.ts";
import { selfCommand } from "../src/self-command.ts";
import { statsSampler } from "../src/stats.ts";
import { COMMENT_NOT_SENT } from "../src/task-comments.ts";
import { getVersion } from "../src/version.ts";
import {
  appHomeIn,
  type Capture,
  countRows,
  gatherLooks,
  heldPasses,
  holdKnown,
  inLook,
  judgeRun,
  type Known,
  type KnownFault,
  LIMITS,
  LOOKS,
  machineRunOn,
  needsSecondLook,
  type PageSpec,
  type Part,
  partName,
  READ_LIMIT,
  type Read,
  refusedReads,
  renderReport,
  rowVerdict,
  SECONDS,
  SIDE_LIST,
  sameTwice,
  sampleLogTimes,
  showing,
  spendTile,
  stillReading,
  stoppedShort,
  type Truth,
  terminalOver,
  type UsageDay,
  waitingValues,
} from "../src/window-check.ts";
import { PLAYS, type PlayId } from "../src/window-check-bad.ts";
import { selfTest } from "../src/window-check-breaks.ts";
import {
  type ButtonRule,
  type ButtonsRow,
  buttonFindings,
  type Control,
  chatBacks,
  DIALOGS,
  findAll,
  judgePress,
  lookedFor,
  named,
  type Pressed,
  REFUSED_STEP,
  RULES,
  ruleFor,
  SETTLE,
  type Step,
  takes,
  unwritten,
  WINDOW,
  wordsOn,
} from "../src/window-check-buttons.ts";
import {
  putFault,
  sawFault,
  WINDOW_FAULTS,
  type WindowFault,
} from "../src/window-check-faults.ts";
import {
  type AppPages,
  DONE_PARENT,
  type PlanRow,
  pagesFor,
  planFacts,
  uncovered,
} from "../src/window-check-pages.ts";
import { isLongPage, isWidePage } from "../src/window-check-whole.ts";
import { interruptedIn } from "../src/window-proof.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";
import { playBadDays } from "./window-check-bad.ts";
import { runLiveCheck } from "./window-check-live.ts";
import {
  nameNotHidden,
  preloadOption,
  VM_STAT,
} from "./window-check-preload.ts";
import {
  LOOK_AGAIN,
  pictureReader,
  readLimitMs,
  readMissed,
  readParts,
  takeParts,
} from "./window-check-read.ts";
import {
  frameRules,
  joinRecords,
  RECORD,
  type RunRecord,
  readRecord,
  SHARE,
  type Share,
  shareOut,
  thisShare,
  writeRecord,
} from "./window-check-split.ts";
import { feedStoreOver } from "./window-check-store.ts";
import { viaCommand } from "./window-check-via.ts";

/** The sample machine the window runs on, and the second machine. */
export const HERE = "sample-mac";
export const AWAY = "sample-pc";
export const SHOP = "sample-shop";
export const DOCS = "sample-docs";
/** The agent of DOCS that ended with its Task open. */
const ENDED = "cmd-docs-2";
export const SITE = "sample-site";
/** The Task whose agent sleeps. */
const SLEEPING = "P1.SS2.SH1.T3";
/** The throwaway fleet's failure log: one made-up entry, for the Dashboard's "Dollars wasted". */
const FAILURE_LOG = `# Failure log

Estimated dollars wasted: $1.50

# Part 1. Central log

## 2026-12-24, ${SHOP}: the order page went out with the wrong date

- What happened: the date was a day early.
- Est. cost: $1.50 (half an hour)
`;
const INNER = "FLEET_WINDOW_CHECK_TREE";
const STORE = "FLEET_WINDOW_CHECK_STORE";
const win = process.platform === "win32";

export interface CheckIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

const USAGE =
  "Usage: bun src/cli.ts window check [--out <folder>] [--page <id>[,<id>...]] [--look plain,dark|none] [--press page|frame|all|none] [--button <name>[,<name>...]] [--split <windows>] [--bad-days [<day>,...]] [--keep]  (opens the real FleetView, hidden, on a throwaway fleet, visits every page in the LCARS look, the plain look and the dark mode, presses every button, and writes report.html; exits 1 when a page is red or not proven. --live [--page <id>[,<id>...]] [--out <ignored folder>] instead only reads: a hidden window on the real fleet, each page's numbers and names held against fleetctl's. --split shares the pages out over that many hidden windows side by side, each on a fleet of its own, and judges them together. --bad-days plays instead a slow, silent and returning store, a restart, load, a busy First Mate and a message to an idle agent)";

function option(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

type Env = Record<string, string | undefined>;

/** The days named after --bad-days (none: all of them), or undefined without it. */
export function badDaysAsked(argv: string[]): string[] | undefined {
  const i = argv.indexOf("--bad-days");
  if (i < 0) return undefined;
  const next = argv[i + 1];
  return next === undefined || next.startsWith("--")
    ? []
    : next.split(",").filter(Boolean);
}

/** What must be in no picture and no report: this computer's name, and the person's name and home folder. */
const neverShown = (): string[] =>
  [
    ...new Set([
      hostname(),
      hostname().split(".")[0] ?? "",
      userInfo().username,
      homedir(),
    ]),
  ].filter((s) => s.trim().length >= 4);

/** Nothing of this computer goes into a report: the run's folder is named as such. */
function cleaned(text: string, tree: string, never: string[]): string {
  let t = text.split(tree).join("<run folder>");
  for (const n of never)
    t = t.replace(
      new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      "<withheld>",
    );
  return t;
}

/** The second machine's environment: the first one's, with its own home, fleet home and core. */
/** The router's address in the throwaway fleet before its stand-in store answers: a port nothing listens on. */
const NO_ROUTER = "http://127.0.0.1:1";

function awayEnv(env: Env, tree: string): Env {
  const pc = join(tree, "pc");
  return {
    ...env,
    HOME: join(pc, "home"),
    USERPROFILE: join(pc, "home"),
    FLEET_HOME: join(pc, "fleet"),
    FLEET_WINDOW_CHECK_HOST: AWAY,
    HC_SESSION: `${env.HC_SESSION}b`,
    ...(win
      ? { LOCALAPPDATA: join(pc, "state") }
      : { XDG_STATE_HOME: join(pc, "state") }),
  };
}

/**
 * Where the run's folder is made. On a Mac in the folder every account shares ("Shared" under the users' folder): FleetView
 * tells a Mac from Linux by a home folder under the users' folder (lib.js hostOs), so a home in /tmp would show this Mac
 * as "Linux" on every page. The path is short (a socket's path may be 104 bytes) and holds no person's name. On Windows
 * it is the same shared folder ("Public"): the temporary folder there lies in the person's home folder, and the pages
 * that show a path (Artifacts, Limits, Settings) then showed the person's name, so their pictures were withheld.
 */
function treeParent(): string {
  if (win) {
    const shared = process.env.PUBLIC;
    try {
      if (shared) {
        accessSync(shared, constants.W_OK);
        return shared;
      }
    } catch {}
    return tmpdir();
  }
  if (process.platform === "darwin") {
    // Joined from its two parts: the commit check takes any path under the users' folder for a person's home.
    const shared = join("/Users", "Shared");
    try {
      accessSync(shared, constants.W_OK);
      return shared;
    } catch {}
  }
  return "/tmp";
}

/**
 * Takes away the file that names a process once that process is gone. The first program ends whatever these files still
 * name when the second is over, minutes later (the pictures are read last), and Windows gives a number to another
 * program soon: with the file left, a stranger's program could be ended.
 */
export async function forgetWhenGone(
  file: string,
  waitMs = 5000,
): Promise<boolean> {
  if (!existsSync(file)) return true;
  const pid = Number(readFileSync(file, "utf8"));
  for (const until = Date.now() + waitMs; ; await sleep(100)) {
    try {
      process.kill(pid, 0);
    } catch {
      rmSync(file, { force: true });
      return true;
    }
    if (Date.now() >= until) return false;
  }
}

/** The first program: makes the run's folder, starts the second inside it, and leaves nothing behind. */
export async function runWindowCheck(
  argv: string[],
  io: CheckIo,
): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    io.out(USAGE);
    return 0;
  }
  // The real fleet, read only, nothing pressed (dev/window-check-live.ts).
  if (argv.includes("--live")) return runLiveCheck(argv, io);
  // A word the command does not know is refused before anything is started.
  const known = [
    "--out",
    "--page",
    "--look",
    "--press",
    "--button",
    "--keep",
    "--bad-days",
    "--split",
  ];
  const unknown = argv.find(
    (a, i) =>
      !known.includes(a) &&
      (argv[i - 1] === "--keep" || !known.includes(argv[i - 1] as string)),
  );
  // The days after --bad-days, all of them when none is named.
  const strangeDay = badDaysAsked(argv)?.find(
    (d) => !PLAYS.some((p) => p.id === d),
  );
  if (strangeDay !== undefined) {
    io.err(
      `window check: --bad-days takes ${PLAYS.map((p) => p.id).join(", ")}`,
    );
    return 2;
  }
  if (unknown !== undefined) {
    io.err(`window check: ${unknown} is not an option`);
    io.err(USAGE);
    return 2;
  }
  // A page the check does not know, or no page at all, is refused: a run that looks at nothing must not end well.
  const asked = option(argv, "--page");
  if (argv.includes("--page")) {
    const ids = pagesFor({ shop: SHOP, here: HERE }).map((p) => p.id);
    const want = (asked ?? "").split(",").filter((s) => s !== "");
    const strange = want.filter((p) => !ids.includes(p));
    if (want.length === 0 || strange.length > 0) {
      io.err(
        want.length === 0
          ? "window check: --page names no page"
          : `window check: no page named ${strange.join(", ")}; the pages are: ${ids.join(", ")}`,
      );
      return 2;
    }
  }
  // The looks after the LCARS one: both when nothing is said, "none" for none.
  if (argv.includes("--look")) {
    const want = (option(argv, "--look") ?? "").split(",");
    const ids = LOOKS.map((l) => l.id);
    if (
      !(want.length === 1 && want[0] === "none") &&
      !want.every((l) => ids.includes(l))
    ) {
      io.err(
        `window check: --look takes ${ids.join(", ")} or none (the LCARS look is always visited)`,
      );
      return 2;
    }
  }
  // What is pressed: "page" the pages' own buttons, "all" also those of the frame around them, "none" nothing.
  if (
    argv.includes("--press") &&
    !["page", "frame", "all", "none"].includes(option(argv, "--press") ?? "")
  ) {
    io.err("window check: --press takes page, frame, all or none");
    return 2;
  }
  // Only some of the buttons, by the names the report gives them (`*` for any text): to look again at one that was wrong.
  if (argv.includes("--button")) {
    const names = (option(argv, "--button") ?? "").split(",").filter(Boolean);
    const strange = names.filter(
      (n) => !RULES.some((r) => r.name === n || named(n, r.name)),
    );
    if (names.length === 0 || strange.length > 0) {
      io.err(
        names.length === 0
          ? "window check: --button names no button"
          : `window check: no written expectation is named ${strange.join(", ")}`,
      );
      return 2;
    }
  }
  if (process.env[STORE] || process.env[INNER]) {
    const named = nameNotHidden();
    if (named !== null) {
      io.err(named);
      return 1;
    }
    return process.env[STORE] ? storeProgram() : inner(argv, io);
  }
  if (argv.includes("--split")) {
    const n = Number(option(argv, "--split"));
    if (
      !Number.isInteger(n) ||
      n < 1 ||
      n > 16 ||
      argv.includes("--bad-days")
    ) {
      io.err(
        "window check: --split takes a number of windows from 1 to 16, and does not go with --bad-days",
      );
      return 2;
    }
    return runSplit(argv, n, io);
  }
  const platform = process.platform as Platform;
  const hc = resolveProgram("hc", {
    platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(platform),
  });
  const app = findHerdrApp({ includeDefault: true });
  if (!hc || !app) {
    io.err(
      `window check: ${!app ? "herdr-app" : "hc"} was not found on this machine`,
    );
    return 1;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve(
    option(argv, "--out") ?? join(".fleet", "window-check", stamp),
  );
  mkdirSync(out, { recursive: true });
  const tree = mkdtempSync(join(treeParent(), "fc-wc-"));
  const home = join(tree, "home");
  const fleetHome = join(tree, "fleet");
  const state = join(tree, "state");
  const bin = join(tree, "bin");
  for (const d of [home, fleetHome, state, bin])
    mkdirSync(d, { recursive: true });
  // This fleetctl under a name inside the folder: both machines find it first on PATH, and no page shows where this
  // checkout is.
  const self = selfCommand();
  if (win)
    writeFileSync(
      join(bin, "fleetctl.cmd"),
      `@echo off\r\n${self.map((a) => `"${a}"`).join(" ")} %*\r\n`,
    );
  else {
    writeFileSync(
      join(bin, "fleetctl"),
      `#!/bin/sh\nexec ${self.map((a) => `'${a}'`).join(" ")} "$@"\n`,
    );
    chmodSync(join(bin, "fleetctl"), 0o755);
    // Each is a stand-in that writes down what it was given, for the run's own programs. The window does not find
    // them: Herdr gives its scripts the system's PATH. So a control that opens a link or a folder is not pressed at
    // all (`skip` in src/window-check-buttons.ts), and the press command refuses one it can tell (press.js).
    for (const opener of ["open", "xdg-open", "osascript", "pbcopy"]) {
      writeFileSync(
        join(bin, opener),
        `#!/bin/sh\necho "$*" >> '${join(tree, "opened.log")}'\n`,
      );
      chmodSync(join(bin, opener), 0o755);
    }
    // A Mac's free memory is read from this program: the made-up machine's, not this computer's.
    writeFileSync(join(tree, "vm_stat.txt"), VM_STAT);
    writeFileSync(
      join(bin, "vm_stat"),
      `#!/bin/sh\ncat '${join(tree, "vm_stat.txt")}'\n`,
    );
    chmodSync(join(bin, "vm_stat"), 0o755);
  }
  const env: Env = { ...process.env };
  for (const name of [
    "HC_SOCKET",
    "HC_TERMINAL_SOCKET",
    "HC_TERMINAL_ID",
    "HC_SCOPE",
    "FLEET_COMMANDER_TASK",
    "FLEET_OWNER_INPUTS_COPY_DIR",
    "CLAUDE_CONFIG_DIR",
  ])
    delete env[name];
  Object.assign(env, {
    [INNER]: tree,
    FLEET_WINDOW_CHECK_OUT: out,
    FLEET_WINDOW_CHECK_HC: hc,
    FLEET_WINDOW_CHECK_COMMIT: commitOf(),
    FLEET_WINDOW_CHECK_SECRETS: join(tree, "secret-values.json"),
    // Every program of the throwaway fleet loads the stand-ins first (dev/window-check-preload.ts): this computer goes
    // by the sample name, and secrets go to the file above, never to the system's store. None of it is in the product.
    BUN_OPTIONS: preloadOption(),
    FLEET_WINDOW_CHECK_HOST: HERE,
    // What must be in no picture: this computer's name and the person's name and home folder. The driver looks for
    // them in every page's words.
    FLEET_WINDOW_CHECK_NEVER: JSON.stringify(neverShown()),
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    USERPROFILE: home,
    FLEET_HOME: fleetHome,
    HC_SESSION: `wc${process.pid.toString(36)}${Date.now().toString(36)}`,
    HERDR_APP_HOME: appHomeIn(home),
    HERDR_APP_PATH: app,
    FLEETCTL_NO_ICON: "1",
    FLEETCTL_NO_ROSTER_SYNC: "1",
    FLEETCTL_NO_HOME_PULL: "1",
    FLEETCTL_NO_SIGNING_CHECK: "1",
    // The real Claude Code and Codex are not asked for their limits: Codex answers with the real account's figures
    // even with a made-up home folder, and they would be in the pictures.
    FLEETCTL_NO_LIMITS: "1",
  });
  if (win) env.LOCALAPPDATA = state;
  else env.XDG_STATE_HOME = state;
  const [cmd, ...pre] = self as [string, ...string[]];
  const code = await new Promise<number>((done) => {
    const kid = spawn(cmd, [...pre, "window", "check", ...argv], {
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    const pass = (sig: NodeJS.Signals) => () => kid.kill(sig);
    process.on("SIGINT", pass("SIGINT"));
    process.on("SIGTERM", pass("SIGTERM"));
    kid.on("exit", (c) => done(c ?? 1));
    kid.on("error", (e) => {
      io.err(`window check: ${e.message}`);
      done(1);
    });
  });
  // Whatever the second program left: its window, its store, its cores, its folder.
  const left: string[] = [];
  for (const [file, what] of [
    ["window.pid", "the window"],
    ["store.pid", "the store"],
  ] as const) {
    const pidFile = join(tree, file);
    if (!existsSync(pidFile)) continue;
    const pid = Number(readFileSync(pidFile, "utf8"));
    try {
      process.kill(pid, 0);
      process.kill(pid);
      left.push(`${what} (process ${pid})`);
    } catch {}
  }
  for (const e of [env, awayEnv(env, tree)]) {
    const root = (win ? e.LOCALAPPDATA : e.XDG_STATE_HOME) as string;
    if (existsSync(join(root, "herdr-core", e.HC_SESSION as string)))
      spawnSync(hc, ["server", "stop"], {
        env: e,
        windowsHide: true,
        timeout: 30_000,
      });
  }
  if (argv.includes("--keep")) io.out(`Kept: the run's folder ${tree}`);
  else
    try {
      rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      left.push(`the folder ${tree}`);
    }
  if (left.length) io.err(`window check: ended by force: ${left.join(", ")}`);
  if (existsSync(join(out, "report.html")))
    io.out(`Report: ${join(out, "report.html")}`);
  return code;
}

/**
 * The plan's Tasks and the status of each, to look up the Task a known-faults line names. The plan is a file of the
 * repo's main copy (`.fleet-plan/plan.json`); an isolated copy has none of its own. It is only read. Undefined when no
 * plan can be read: then no line of the known-faults file can be used.
 */
function readPlanTasks(): Record<string, string> | undefined {
  const root = join(import.meta.dir, "..");
  const common = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root, encoding: "utf8" },
  );
  const places = [
    root,
    ...(common.status === 0 ? [dirname(common.stdout.trim())] : []),
  ];
  for (const place of places) {
    try {
      const plan = JSON.parse(
        readFileSync(join(place, ".fleet-plan", "plan.json"), "utf8"),
      ) as { items?: { id?: string; status?: string }[] };
      if (!Array.isArray(plan.items)) continue;
      return Object.fromEntries(
        plan.items
          .filter((i) => typeof i.id === "string")
          .map((i) => [i.id as string, String(i.status ?? "")]),
      );
    } catch {}
  }
  return undefined;
}

function commitOf(): string {
  const r = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return r.status === 0 ? r.stdout.trim() : "unknown";
}

// ---------------------------------------------------------------------------------------------------------------
// The third program: the store and the two feeds.

/** Run fleetctl without holding this program up (the store must go on answering). */
function runAsync(
  args: string[],
  env: Env,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const [cmd, ...pre] = selfCommand() as [string, ...string[]];
  return new Promise((done) => {
    const kid = spawn(cmd, [...pre, ...args], { env, windowsHide: true });
    let stdout = "";
    kid.stdout.on("data", (b) => {
      stdout += b;
    });
    kid.on("error", () => done({ code: 1, stdout, stderr: "" }));
    kid.on("exit", (c) => done({ code: c ?? 1, stdout, stderr: "" }));
  });
}

async function storeProgram(): Promise<number> {
  const tree = process.env[INNER] as string;
  const env1 = process.env as Env;
  const store = new FakeStore();
  // How the store answers, set by the bad days (--bad-days) at /mood: at once, each answer 4 s late, or not at all.
  let mood = "normal";
  const sockets = new Set<{ close: () => void }>();
  // Said at /named once the machines' settings hold this store's address as their router.
  let isNamed = () => {};
  const named = new Promise<void>((done) => {
    isNamed = done;
  });
  const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, srv) {
      const u = new URL(req.url);
      if (u.pathname === "/mood") {
        mood = u.searchParams.get("to") ?? "normal";
        if (mood === "silent") for (const s of [...sockets]) s.close();
        return new Response(mood);
      }
      if (u.pathname === "/named") {
        isNamed();
        return new Response("ok");
      }
      // The agent of DOCS whose terminal is gone while the store still shows its last live status, as an earlier watcher
      // leaves one (src/livestore-feed.ts seedLiveAgents). This store's feed never saw it live, so it stays: said once the
      // pages were read, for the side lists' "Ended".
      if (u.pathname === "/ended") {
        const task = u.searchParams.get("task") ?? "";
        const at = new Date(Date.now() - 60 * 60_000).toISOString();
        const value: AgentValue = {
          task,
          name: ENDED,
          ship: task.replace(/\.T\d+$/, ""),
          rank: "build",
          class: "claude-code",
          model: "sonnet",
          dispatchedAt: at,
          live: { status: "idle", at },
          at,
        };
        store.put(
          "agents",
          liveKey({ machine: HERE, spacedock: DOCS }, task),
          value,
        );
        return new Response("ok");
      }
      // What the store holds, by kind, for the report.
      if (u.pathname === "/stats")
        return Response.json(
          Object.fromEntries(
            [...store.streams].map(([name, s]) => [
              name.replace(/^KV_/, ""),
              s.msgs.filter((m) => !m.del).length,
            ]),
          ),
        );
      // The keys it holds, for the bound on the window's count of values.
      if (u.pathname === "/keys")
        return Response.json(
          [...store.streams].flatMap(([name, s]) =>
            name.startsWith("KV_")
              ? s.msgs
                  .filter((m) => !m.del)
                  .map(
                    (m) =>
                      `${name.slice(3)} ${m.subject.replace(/^\$KV\.[^.]+\./, "")}`,
                  )
              : [],
          ),
        );
      // The stand-in for StarFleet Command (no usage rows), and a sample service that answers.
      // The stand-in for StarFleet Command: three requests of today, two for one Task and one for another, so the
      // pages that show spend through the router have something. `fleetctl spend` reads them as it reads the real one.
      if (u.pathname === "/api/usage/history") {
        // Never before the day began: the router's day is a UTC day, and minutes after its start "three minutes ago"
        // was yesterday, so "today" was short of one request.
        const began = new Date().setUTCHours(0, 0, 0, 0);
        const at = (minutes: number) =>
          new Date(
            Math.max(began, Date.now() - minutes * 60_000),
          ).toISOString();
        const row = (
          n: number,
          task: string,
          cost: number,
          minutes: number,
        ) => ({
          id: `sample-request-${n}`,
          apiKeyName: "sample-key",
          model: "anthropic/claude-sonnet-4-5",
          session: task,
          ship: task.split(".").slice(0, 3).join("."),
          rank: "commander",
          spacedock: SHOP,
          tokens: { input: 12_000 * n, output: 800 * n },
          cost,
          timestamp: at(minutes),
        });
        return Response.json({
          history: [
            row(1, "P1.SS1.SH1.T3", 0.31, 3),
            row(2, "P1.SS1.SH1.T3", 0.17, 2),
            row(3, "P1.SS2.SH1.T1", 0.52, 1),
          ],
        });
      }
      if (u.pathname === "/api/keys") return Response.json({ keys: [] });
      if (u.pathname === "/health") return new Response("ok");
      // Silent: the connection is taken and nothing comes back, as from a machine that dropped off the network.
      if (mood === "silent") await sleep(200_000);
      if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
      return new Response("the store of a window check", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        void (async () => {
          for (;;) {
            const b = await ws.data.s.read();
            if (b === null) return;
            if (mood !== "silent") ws.send(b);
          }
        })();
      },
      message(ws, m) {
        const text = typeof m === "string" ? m : new TextDecoder().decode(m);
        if (mood === "silent") return;
        if (mood === "slow") setTimeout(() => void ws.data.s.write(text), 4000);
        else void ws.data.s.write(text);
      },
      close(ws) {
        sockets.delete(ws);
        ws.data.s.close();
      },
    },
  });
  const startedAt = new Date().toISOString();
  const feedOf = (machine: string, env: Env, spend: boolean) => {
    const fleetHome = env.FLEET_HOME as string;
    const stats = statsSampler(fleetHome);
    let spendAt = 0;
    let held: ReturnType<typeof readSpendValues> | undefined;
    const feed = createFeed({
      fleetHome,
      to: {
        machine,
        dir: join(fleetHome, "live-store"),
        open: async () => feedStoreOver(store),
      },
      spacedocks: () => listSpacedocks({ fleetHome }),
      agentPass: () =>
        terminalAgentPass(
          { env },
          listSpacedocks({ fleetHome }).map((s) => s.name),
        ),
      ...(spend
        ? {
            spendPass: () => {
              if (!held || Date.now() - spendAt > 50_000) {
                spendAt = Date.now();
                // Not before the router's address is written: a read from before it says "no router", and its
                // figures then stood on every page for the first minute.
                held = named.then(() =>
                  readSpendValues((args) => runAsync(args, env), new Date()),
                );
              }
              return held;
            },
          }
        : {}),
      machinePass: () => ({
        version: getVersion(),
        // The second machine is a Windows computer: the pages must name it so.
        os: machine === AWAY ? "win32" : process.platform,
        reachable: true,
        watcher: { pid: process.pid, startedAt },
        stats: stats(),
      }),
    });
    if (feed === null) throw new Error(`the feed of ${machine} did not start`);
    return feed;
  };
  const feeds = [
    feedOf(HERE, env1, true),
    feedOf(AWAY, awayEnv(env1, tree), true),
  ];
  let passing = false;
  const pass = async () => {
    if (passing) return;
    passing = true;
    try {
      for (const f of feeds) await f.pass();
    } finally {
      passing = false;
    }
  };
  await pass();
  const timer = setInterval(() => void pass(), 2000);
  // One line for the second program: where the store listens.
  console.log(JSON.stringify({ port: server.port }));
  await new Promise<void>((done) => {
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, done);
    process.stdin.on("end", done);
    process.stdin.resume();
  });
  clearInterval(timer);
  void server.stop(true);
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// The second program. Its home and fleet home are the throwaway ones.

async function inner(argv: string[], io: CheckIo): Promise<number> {
  const tree = process.env[INNER] as string;
  const out = process.env.FLEET_WINDOW_CHECK_OUT as string;
  // Read once and taken out of the environment: no program started from here is handed it.
  const never = (
    JSON.parse(process.env.FLEET_WINDOW_CHECK_NEVER ?? "[]") as string[]
  ).map((s) => s.toLowerCase());
  delete process.env.FLEET_WINDOW_CHECK_NEVER;
  const hc = process.env.FLEET_WINDOW_CHECK_HC as string;
  const app = process.env.HERDR_APP_PATH as string;
  const appHome = process.env.HERDR_APP_HOME as string;
  const only = option(argv, "--page")?.split(",");
  // One window of several (--split): it does its share, and does not judge.
  const share = thisShare();
  const looks = (option(argv, "--look") ?? "plain,dark").split(",");
  const onlyButtons = option(argv, "--button")?.split(",").filter(Boolean);
  const pressing = option(argv, "--press") ?? (only ? "page" : "all");
  const t0 = Date.now();
  const notes: string[] = [];
  const note = (s: string) => {
    notes.push(s);
    io.out(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  };
  const env1 = process.env as Env;
  const env2 = awayEnv(env1, tree);
  const home = env1.HOME as string;
  const fleetHome = env1.FLEET_HOME as string;
  const [selfCmd, ...selfPre] = selfCommand() as [string, ...string[]];
  const shop = join(home, SHOP);
  const docs = join(home, DOCS);
  const site = join(env2.HOME as string, SITE);
  const fc = (args: string[], cwd = shop, env = env1) => {
    const r = spawnSync(selfCmd, [...selfPre, ...args], {
      cwd,
      encoding: "utf8",
      env,
      windowsHide: true,
      timeout: 120_000,
    });
    return {
      code: r.status ?? 1,
      out: r.stdout ?? "",
      text: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(),
    };
  };
  const must = (args: string[], cwd = shop, env = env1) => {
    const r = fc(args, cwd, env);
    if (r.code !== 0)
      throw new Error(`fleetctl ${args.join(" ")}: ${r.text.slice(0, 400)}`);
    return r;
  };
  const sh = (bin: string, a: string[], env = env1) =>
    spawnSync(bin, a, {
      env,
      encoding: "utf8",
      timeout: 60_000,
      windowsHide: true,
    });
  // What makes the run itself fail, whatever the pages show: a picture that was not taken, words that were not said,
  // a true value that could not be read. Each is a red line in the frame's row.
  const runFaults: string[] = [];
  /** While the true values are read, a fleetctl answer that cannot be read fails the run. */
  let readingTruth = false;
  const json = <T>(args: string[], fallback: T, cwd = shop, env = env1): T => {
    const r = fc(args, cwd, env);
    try {
      return JSON.parse(r.out) as T;
    } catch {
      if (readingTruth)
        runFaults.push(
          `a true value could not be read: fleetctl ${args.join(" ")} ${r.code === 0 ? "gave no JSON" : `ended with ${r.code}`}`,
        );
      return fallback;
    }
  };

  let pw: ProofWindow | undefined;
  let storeKid: ReturnType<typeof spawn> | undefined;
  const coresUp: Env[] = [];
  let ended = false;
  const end = async () => {
    if (ended) return;
    ended = true;
    try {
      pw?.close();
    } catch {}
    await sleep(500);
    storeKid?.kill();
    for (const file of ["window.pid", "store.pid"])
      await forgetWhenGone(join(tree, file));
    for (const e of coresUp.reverse()) sh(hc, ["server", "stop"], e);
  };
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.on(sig, () => void end().then(() => process.exit(2)));

  let failed = 0;
  try {
    // A slow page on a busy machine is still slow, but the reader should know how busy it was.
    note(
      `this computer when the run began: load ${loadavg()[0]?.toFixed(1)} on ${cpus().length} cores`,
    );
    const repoAt = (repo: string, env: Env) => {
      mkdirSync(repo, { recursive: true });
      const git = (...a: string[]) =>
        spawnSync("git", ["-c", "user.email=s@x", "-c", "user.name=s", ...a], {
          cwd: repo,
          env,
          windowsHide: true,
        });
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "start");
      must(["commission", repo], repo, env);
    };
    const hold = (task: string, prompt: string, cwd: string, env: Env) =>
      must(
        [
          "hold",
          task,
          "--prompt",
          prompt,
          "--option",
          "Yes",
          "--reason",
          "It is the safer choice.",
          "--option",
          "No",
          "--reason",
          "It is the quicker choice.",
          "--recommend",
          "1",
          "--no-suggest",
          "--no-auto",
        ],
        cwd,
        env,
      );
    const nameMachine = (env: Env, name: string, more: object = {}) => {
      const dir = env.FLEET_HOME as string;
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "settings.json");
      const failures = join(dir, "FAILURE-LOG.md");
      writeFileSync(failures, FAILURE_LOG);
      const settings = existsSync(file)
        ? JSON.parse(readFileSync(file, "utf8"))
        : { schema_version: 1 };
      writeFileSync(
        file,
        JSON.stringify(
          // Never the default router address: on this computer that is the real fleet's router. Until the stand-in
          // store is up, a port nothing listens on.
          {
            starfleet_command: NO_ROUTER,
            ...settings,
            fleet_name: name,
            name,
            // A made-up failure log. Unset, fleetctl on Windows reads the owner's real one at its fixed path: private
            // lines in the pictures, and a value of 1.6 MB, past which the window read nothing more from the store.
            failure_log: failures,
            ...more,
          },
          null,
          2,
        ),
      );
      writeFileSync(join(dir, "fleet.name"), `${name}\n`);
    };
    /** A private core for one machine, named after it, never after this computer. */
    const core = (env: Env, name: string) => {
      const started = sh(hc, ["server", "start"], env);
      if (started.status !== 0)
        throw new Error(`cannot start a private core: ${started.stderr}`);
      coresUp.push(env);
      const root = (win ? env.LOCALAPPDATA : env.XDG_STATE_HOME) as string;
      const dir = join(root, "herdr-core", env.HC_SESSION as string);
      if (!existsSync(dir))
        throw new Error(
          "a private core did not keep its state in its own folder",
        );
      sh(hc, ["server", "stop"], env);
      const file = join(dir, "core.json");
      writeFileSync(
        file,
        JSON.stringify(
          { ...JSON.parse(readFileSync(file, "utf8")), name },
          null,
          2,
        ),
      );
      sh(hc, ["server", "start"], env);
      const named = JSON.parse(
        sh(hc, ["server", "status", "--json"], env).stdout,
      ).core?.name;
      if (named !== name) throw new Error(`the core is named ${named}`);
    };
    /** A stand-in agent: a terminal that says its state to the core as a real agent program does (OSC 7501). */
    const say = (state: string) =>
      `process.stdout.write("\\x1b]7501;state=${state}\\x07");`;
    const WORK = `${say("working")} let n = 0; setInterval(() => { ${say("working")} console.log(\`step \${++n}: running the tests\`); }, 400);`;
    /** The screen of an agent whose step the safety check refused (task P31.SS1.SH1.T27). */
    const refusedScreen = (step: string) =>
      `console.log(${JSON.stringify(`Bash(${step})\n${REFUSED_STEP.said}`)}); `;
    // It prints nothing more, so the refused lines stay on screen.
    const REFUSED_AWAY = `${refusedScreen(REFUSED_STEP.away)}${say("working")} setInterval(() => { ${say("working")} }, 2000);`;
    const WAIT = `${refusedScreen(REFUSED_STEP.here)}console.log("Deploy to staging on every merge, or once an hour?"); ${say("blocked")} setInterval(() => { ${say("blocked")} }, 2000);`;
    const IDLE = `console.log("Ready for orders."); ${say("idle")} setInterval(() => { ${say("idle")} }, 2000);`;
    const agent = (
      env: Env,
      dock: string,
      cwd: string,
      name: string,
      task: string,
      cls: string,
      script: string,
    ) => {
      const file = join(tree, `${name}.mjs`);
      writeFileSync(file, script);
      const r = sh(
        hc,
        [
          "run",
          "--bg",
          "--no-parent",
          "--name",
          name,
          ...[
            `fleet.class=${cls}`,
            `fleet.task=${task}`,
            `fleet.spacedock=${dock}`,
            "fleet.role=commander",
            "fleet.kind=build",
          ].flatMap((l) => ["--label", l]),
          "--cwd",
          cwd,
          "--",
          process.execPath,
          file,
        ],
        env,
      );
      if (r.status !== 0) throw new Error(`agent ${name}: ${r.stderr}`);
    };
    const firstTask = (cwd: string, env: Env) =>
      json<{ id: string }[]>(["task", "list", "--json"], [], cwd, env)[0]?.id;

    // ---- the first machine's two projects
    const sample = sampleFleet as unknown as {
      plan: { items: Record<string, unknown>[] };
      agents: {
        name: string;
        class: string;
        model: string;
        tokens: number;
      }[];
      ledger: Record<string, unknown>[];
    };
    nameMachine(env1, HERE);
    repoAt(shop, env1);
    repoAt(docs, env1);
    // The sample plan, made one fleetctl accepts (as dev/p24-product-shots-window.ts does); its decision is open again.
    const plan = structuredClone(sample.plan) as {
      items: (Record<string, unknown> & {
        hold?: Record<string, unknown>;
      })[];
    };
    // Task P31.SS1.SH1.T27: a Space Station whose Tasks are all done while its own status is open, first in the file:
    // the plan shows it as done, so below the open ones. Its Task stands last, so no other Task's number changes.
    plan.items.splice(
      plan.items.findIndex((i) => i.id === "P1") + 1,
      0,
      {
        id: "P1.SS0",
        level: "feature",
        parent: "P1",
        title: DONE_PARENT,
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS0.SH1",
        level: "sprint",
        parent: "P1.SS0",
        title: "Groundwork sprint",
        // Done itself: the app calls a Ship ready only when its own status is done (src/vice-admiral.ts).
        status: "done",
        desc: "",
      },
    );
    plan.items.push({
      id: "P1.SS0.SH1.T1",
      level: "task",
      parent: "P1.SS0.SH1",
      title: "Set up the shop's repository",
      status: "done",
      desc: "",
    });
    let ref = 0;
    let askedPr = false;
    for (const it of plan.items) {
      delete it.agent;
      delete it.machine;
      if (it.level === "task") {
        it.ref = ++ref;
        it.after ??= [];
        // One open pull request, for the PRs page: the first Task in work.
        if (it.status === "doing" && !askedPr) {
          askedPr = true;
          it.pr = "https://example.com/sample-shop/pull/12";
        }
      }
      if (it.hold) {
        it.status = "blocked";
        it.hold.state = "open";
        delete it.hold.answer;
      }
    }
    const bad = validatePlan(plan);
    if (bad.length) throw new Error(`sample plan: ${bad.join("; ")}`);
    writeFileSync(planPath(shop), JSON.stringify(plan, null, 1));
    mkdirSync(join(shop, ".fleet", "ledger"), { recursive: true });
    const sampleLast = sample.ledger[sample.ledger.length - 1]?.ts;
    // A sleeping agent: dispatched on the plan's last Task, then put to sleep (src/idle-sleep.ts).
    const recs = [
      ...sample.ledger,
      {
        v: 1,
        id: "sample-sleep-1",
        ts: sampleLast,
        kind: "ship.dispatch",
        data: {
          task: SLEEPING,
          ship: "P1.SS2.SH1",
          spacedock: SHOP,
          class: "claude-code",
          kind: "build",
          name: "cmd-p1.ss2.sh1.t3",
          model: "sonnet",
          machine: HERE,
        },
      },
      {
        v: 1,
        id: "sample-sleep-2",
        ts: sampleLast,
        kind: "ship.sleep",
        data: {
          task: SLEEPING,
          name: "cmd-p1.ss2.sh1.t3",
          class: "claude-code",
          session: "sample-session",
          idle_ms: 1_800_000,
          after_ms: 1_800_000,
        },
      },
    ];
    // The sample's records, moved to the last hours so "today" has something.
    const shift = Date.now() - 10 * 60_000 - Date.parse(String(sampleLast));
    writeFileSync(
      join(shop, ".fleet", "ledger", "events.jsonl"),
      `${recs.map((e) => JSON.stringify({ ...e, ts: new Date(Date.parse(String(e.ts)) + shift).toISOString() })).join("\n")}\n`,
    );
    // The caps the Limits page shows. `core` is what fleetctl calls this computer ("macos" on a Mac): without it the
    // Director finds no such machine, and counts no agent on it.
    writeFileSync(
      join(shop, ".fleet", "ops.toml"),
      `schema_version = 1

[director]

[director.caps]
claude-code = 10
codex = 3
opencode = 2

[director.model_caps]
"claude-code.opus" = 5
"claude-code.sonnet" = 7

[[director.machines]]
name = "${HERE}"
core = "${localSectorName({ settings: { name: HERE } })}"
max_cloud = 5
max_local = 1

[[director.machines]]
name = "${AWAY}"
max_cloud = 3
max_local = 1
local_allowed = false
`,
    );
    for (const title of [
      "Write the getting-started page",
      "Check every link in the manual",
    ])
      must(["task", "add", "--adhoc", "--desc", title], docs);
    hold(
      "P1.SS2.SH1.T1",
      "Deploy to staging on every merge, or once an hour?",
      shop,
      env1,
    );
    for (const [title, happens] of [
      ["The cart total ignores the delivery cost", "The total is too low."],
      ["The order page shows no date on a phone", "The date is cut off."],
    ] as const)
      must([
        "bug",
        "add",
        "--project",
        SHOP,
        "--title",
        title,
        "--happens",
        happens,
        "--should",
        "It should be right.",
      ]);
    // Secrets: names with made-up values, kept in the run's own value file (FLEET_WINDOW_CHECK_SECRETS), never in the
    // system's store. The window's password for the store is one of them; this store asks for none.
    for (const name of [
      "livestore-window",
      "sample-courier-token",
      "sample-payments-key",
      "sample-staging-ssh",
    ])
      must(["secret", "set", name, `made-up-${name}`, "--kind", "token"]);
    // An owner's comment that was not sent: the program's message is behind "Details" (mp-plan-comment-raw-*).
    must(
      [
        "task",
        "note",
        "P2.SS1.SH1.T1",
        "Keep the date under the total.",
        "--by",
        "admiral",
        "--no-send",
      ],
      shop,
    );
    // From the plan's own file: no fleetctl list gives a comment's time.
    const unsent = readPlan(shop)
      ?.items.find((i) => i.id === "P2.SS1.SH1.T1")
      ?.notes?.at(-1)?.ts;
    if (unsent === undefined)
      throw new Error("the owner's unsent comment is not in the plan");
    await appendEvent(
      shop,
      {
        kind: COMMENT_NOT_SENT,
        data: {
          task: "P2.SS1.SH1.T1",
          note: unsent,
          why: "the message could not be written (EACCES: permission denied)",
        },
      },
      { mirrorDir: null },
    );
    // Chat and mail: a line to the team, and two that wait on the owner.
    const said = [
      // The team chat lists the owner's lines and the First Mate's; an agent's lines are in its own box.
      fc([
        "say",
        "all",
        "When will the delivery date show on the order page?",
        "--from",
        "ty",
      ]),
      // The strip's own "team" list holds the lines sent to team, the full chat those sent to all: each has its line.
      fc([
        "say",
        "team",
        "When will the delivery date show on the order page?",
        "--from",
        "ty",
      ]),
      fc([
        "say",
        "team",
        "The courier's date is read; the order page shows it by Friday.",
        "--from",
        "first-mate",
      ]),
      fc([
        "say",
        "team",
        "Staging is ready for the delivery date work.",
        "--from",
        "cmd-p1.ss1.sh1.t3",
      ]),
      // Two more questions, so that "Reject" and "Wait" have one left when "Approve" has taken another; said before the
      // certificate's, which stays the newest.
      ...[
        "The order page is ready on staging. May I merge it?",
        "The courier test failed once. May I run it again?",
      ].map((text) =>
        fc(["say", "admiral", text, "--from", "cmd-p1.ss2.sh1.t1"]),
      ),
      fc([
        "say",
        "admiral",
        "The staging certificate ends on Friday. May I renew it?",
        "--from",
        "cmd-p1.ss2.sh1.t1",
      ]),
      fc([
        "say",
        "admiral",
        "The install notes are ready for your read.",
        "--from",
        "cmd-p1.ss2.sh1.t2",
      ]),
    ];
    for (const r of said)
      if (r.code !== 0) note(`say: ${r.text.slice(0, 200)}`);
    writeFileSync(
      join(fleetHome, "clipboard.json"),
      JSON.stringify({
        items: [
          {
            id: "c1",
            kind: "prompt",
            title: "Review checklist",
            text: "Review the diff for missing tests, error handling and naming.",
            pinned: true,
            updated: new Date().toISOString(),
          },
          {
            id: "c2",
            kind: "note",
            title: "Staging rule",
            text: "Never deploy to staging without a passing check.",
            pinned: false,
            updated: new Date().toISOString(),
          },
        ],
      }),
    );
    // Sample Claude Code session logs: each sample agent's tokens over the last seven days (Spend).
    const logs = join(home, ".claude", "projects", `-sample-${SHOP}`);
    mkdirSync(logs, { recursive: true });
    const models: Record<string, string> = {
      opus: "claude-opus-4-1",
      sonnet: "claude-sonnet-4-5",
      haiku: "claude-haiku-4-5",
    };
    let mid = 0;
    for (const a of sample.agents.filter((x) => x.class === "claude-code")) {
      const lines: string[] = [];
      for (const at of sampleLogTimes(new Date())) {
        const share = Math.round(a.tokens / 7);
        lines.push(
          JSON.stringify({
            type: "assistant",
            cwd: shop,
            timestamp: at.toISOString(),
            message: {
              id: `sample-msg-${++mid}`,
              model: models[a.model] ?? a.model,
              usage: {
                input_tokens: Math.round(share * 0.01),
                output_tokens: Math.round(share * 0.01),
                cache_read_input_tokens: Math.round(share * 0.96),
                cache_creation_input_tokens: Math.round(share * 0.02),
              },
            },
          }),
        );
      }
      writeFileSync(join(logs, `${a.name}.jsonl`), `${lines.join("\n")}\n`);
    }
    note(
      `${HERE}: ${SHOP} (a plan of ${plan.items.length} items) and ${DOCS}; 2 bugs, 4 secrets by name, 2 open decisions`,
    );

    // ---- the second machine: one project, one open decision, one working agent
    nameMachine(env2, AWAY);
    repoAt(site, env2);
    for (const title of [
      "Move the home page to the new layout",
      "Add the contact form",
    ])
      must(["task", "add", "--adhoc", "--desc", title], site, env2);
    const t = firstTask(site, env2);
    if (t) hold(t, "Keep the old home page for a week?", site, env2);
    core(env2, AWAY);
    if (t)
      agent(env2, SITE, site, "cmd-site-1", t, "claude-code", REFUSED_AWAY);
    note(`${AWAY}: ${SITE}, 2 open decisions, 1 working agent`);

    // ---- the first machine's core and agents: two working, one waiting on the owner, one waiting for orders; one
    // sleeps and two have finished (the plan and its records say so)
    core(env1, HERE);
    agent(
      env1,
      SHOP,
      shop,
      "cmd-p1.ss1.sh1.t3",
      "P1.SS1.SH1.T3",
      "codex",
      WORK,
    );
    agent(
      env1,
      SHOP,
      shop,
      "cmd-p1.ss2.sh1.t2",
      "P1.SS2.SH1.T2",
      "opencode",
      WORK,
    );
    agent(
      env1,
      SHOP,
      shop,
      "cmd-p1.ss2.sh1.t1",
      "P1.SS2.SH1.T1",
      "claude-code",
      WAIT,
    );
    const docTask = firstTask(docs, env1);
    if (docTask)
      agent(env1, DOCS, docs, "cmd-docs-1", docTask, "claude-code", IDLE);
    // An agent that has lost its terminal (it ends at once), with its Task open. Nothing says that it was sent out until
    // the side lists are pressed (/ended in storeProgram): no page counts it before.
    const second = json<{ id: string }[]>(
      ["task", "list", "--json"],
      [],
      docs,
      env1,
    )[1]?.id;
    if (!second)
      throw new Error(`${DOCS} has no second Task for the agent that ended`);
    agent(env1, DOCS, docs, ENDED, second, "claude-code", "process.exit(0);\n");
    // Task P31.SS1.SH1.T27: the supervisor's own question about a refused step, on both machines, worded and marked as
    // src/supervisor.ts writes it (its terminal is named as the machine's own core names it).
    const refusedHold = (
      name: string,
      task: string,
      step: string,
      cwd: string,
      env: Env,
    ) => {
      const listed = JSON.parse(sh(hc, ["ls", "--json"], env).stdout) as {
        terminals: { name?: string; address: string }[];
      };
      const at = listed.terminals.find((x) => x.name === name)?.address;
      if (at === undefined) throw new Error(`no terminal of ${name}`);
      const prompt = `The safety check refused the last step of ${name} on ${task}, so nothing is typed to it automatically.`;
      must(
        [
          "hold",
          task,
          "--prompt",
          prompt,
          "--option",
          "I will look at its terminal and tell it what to do",
          "--reason",
          "It may need your leave.",
          "--option",
          "Leave it waiting",
          "--reason",
          "Nothing is lost by waiting.",
          "--recommend",
          "1",
          "--no-suggest",
          "--no-auto",
        ],
        cwd,
        env,
      );
      const held = JSON.parse(readFileSync(planPath(cwd), "utf8")) as {
        items: { hold?: Record<string, unknown> }[];
      };
      const own = held.items.find((i) => i.hold?.prompt === prompt)?.hold;
      if (own === undefined) throw new Error(`no question about ${name}`);
      own.source = `held-back:${name}:${at}:abcd1234abcd1234`;
      own.reasons = `A typed line would look like your own words and could be taken as leave to go on.\nWanted: Bash(${step})\nIt says: Bash(${step}) ${REFUSED_STEP.said}`;
      writeFileSync(planPath(cwd), JSON.stringify(held, null, 1));
    };
    refusedHold(
      "cmd-p1.ss2.sh1.t1",
      "P1.SS2.SH1.T1",
      REFUSED_STEP.here,
      shop,
      env1,
    );
    if (t) refusedHold("cmd-site-1", t, REFUSED_STEP.away, site, env2);
    const theirs = Object.fromEntries(
      [
        "HOME",
        "USERPROFILE",
        "FLEET_HOME",
        win ? "LOCALAPPDATA" : "XDG_STATE_HOME",
        "HC_SESSION",
        "FLEET_WINDOW_CHECK_SECRETS",
        "FLEET_WINDOW_CHECK_HOST",
        "BUN_OPTIONS",
        "PATH",
      ].map((k) => [k, env2[k] as string]),
    );
    // How the first core starts the second machine's end: an `env ... sh -c` line, and on Windows, which has neither,
    // dev/window-check-via.ts with the same variables in a file.
    let via = `env ${Object.entries(theirs)
      .map(([k, v]) => `${k}='${v}'`)
      .join(" ")} sh -c`;
    if (win) {
      const file = join(tree, "second-machine.json");
      writeFileSync(file, JSON.stringify(theirs));
      via = viaCommand(process.execPath, file);
    }
    const r = sh(hc, [
      "machine",
      "add",
      "--via",
      via,
      "--name",
      AWAY,
      "--session",
      env2.HC_SESSION as string,
      "--json",
    ]);
    if (r.status !== 0)
      throw new Error(`the second machine was not added: ${r.stderr}`);

    // ---- the store and the feeds, in a program of their own
    const [storeCmd, ...storePre] = selfCommand() as [string, ...string[]];
    const kid = spawn(storeCmd, [...storePre, "window", "check"], {
      env: { ...env1, [STORE]: "1" },
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    });
    storeKid = kid;
    if (kid.pid !== undefined)
      writeFileSync(join(tree, "store.pid"), String(kid.pid));
    const port = await new Promise<number>((done, fail) => {
      let buf = "";
      kid.stdout?.on("data", (b) => {
        buf += b;
        const line = buf.split("\n").find((l) => l.startsWith("{"));
        if (line) done(JSON.parse(line).port as number);
      });
      kid.on("exit", (c) => fail(new Error(`the store ended (${c})`)));
      setTimeout(() => fail(new Error("the store did not start")), 120_000);
    });
    const storeUrl = `http://127.0.0.1:${port}`;
    for (const env of [env1, env2])
      writeJoin(env.FLEET_HOME as string, {
        machine: env === env1 ? HERE : AWAY,
        hub: HERE,
        host: "127.0.0.1",
        tcpPort: 1,
        wsPort: port,
        joinedAt: new Date().toISOString(),
      });
    nameMachine(env1, HERE, { starfleet_command: storeUrl });
    nameMachine(env2, AWAY, { starfleet_command: storeUrl });
    await fetch(`${storeUrl}/named`);
    // Two sample services: one that answers (the store's own /health), one that is the link to the second machine.
    writeFileSync(
      join(fleetHome, "services.json"),
      JSON.stringify({
        chat: SHOP,
        services: [
          {
            name: "sample-gateway",
            what: "the sample shop's gateway",
            probe: { http: `${storeUrl}/health`, codes: [200] },
            keeper: "the window check itself",
            host: HERE,
          },
          {
            name: "sample-pc-link",
            what: "the link to the second machine",
            probe: { machine: AWAY },
            keeper: "herdr-core reconnects",
            host: HERE,
          },
        ],
      }),
    );
    // ---- one Assimilation, for its page. Its one program to study is on the second machine, so no Scan starts here
    // (fleetctl starts a worker for a Scan on this machine). It is made now, when this machine's core knows the second.
    const old = join(tree, "old-shop");
    mkdirSync(old, { recursive: true });
    const made = fc(
      [
        "assimilation",
        "new",
        "--species",
        `${old}@${AWAY}`,
        "--understand",
        "How the old shop takes payments",
        "--project",
        DOCS,
      ],
      docs,
    );
    if (made.code === 0) note(`${DOCS}: 1 Assimilation, not started`);
    else
      runFaults.push(
        `the made-up fleet has no Assimilation: fleetctl assimilation new answered ${made.text.slice(0, 300)}`,
      );
    await sleep(6000); // two more passes of the feeds: the agents' states have settled
    const stats = async (): Promise<Record<string, number>> => {
      try {
        return (await (await fetch(`${storeUrl}/stats`)).json()) as Record<
          string,
          number
        >;
      } catch {
        return {};
      }
    };
    // The window counts the values it holds: those of the store, and those it reads from this machine's own records until
    // the store has caught up (mods/fleet-view/ownread.js), some of which the store does not have.
    let ownKeys: string[] | undefined;
    const mostValues = async (): Promise<number> => {
      ownKeys ??= fc(["screen", "own", "--id", "window-check", "--view", SHOP])
        .out.split("\n")
        .filter((l) => l.startsWith("["))
        .map((l) => (JSON.parse(l) as string[]).slice(0, 2).join(" "));
      try {
        const r = await fetch(`${storeUrl}/keys`);
        return new Set([...((await r.json()) as string[]), ...ownKeys]).size;
      } catch {
        return 0;
      }
    };
    const s0 = await stats();
    note(
      `the store holds ${Object.values(s0).reduce((a, b) => a + b, 0)} values, put by the watcher's own feed code`,
    );

    // ---- the window
    const il: string[] = [];
    const ic = runInstallCommand(["ui"], {
      out: (l) => il.push(l),
      err: (l) => il.push(l),
      herdrHome: appHome,
      env: env1,
      srcDir: resolve(import.meta.dir, "..", "src"),
      execPath: process.execPath,
      ask: () => false,
      // Herdr's own check of the mod took 38 s on a busy Mac (load 100 on 28 cores); the default limit is 60 s.
      check: (program, folder) =>
        checkMod(program, folder, { timeoutMs: 300_000, env: env1 }),
    });
    if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
    // The mod runs the fleetctl inside the run's folder, so no page shows this checkout's path.
    writeFileSync(
      join(appHome, "mods", "fleet-view", "fleetctl.json"),
      JSON.stringify({
        command: join(tree, "bin", win ? "fleetctl.cmd" : "fleetctl"),
        args: [],
      }),
    );
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        "mp.windowCheck": true,
        "mp.project": `local:${SHOP}`,
        layout: "fleet-view-lcars",
      }),
    );
    const version = (sh(app, ["--version"]).stdout.match(/\d+\.\d+\.\d+/) ?? [
      "",
    ])[0];
    writeFileSync(
      join(appHome, "update-notes.json"),
      JSON.stringify({ last_run: version, presented: [version] }),
    );
    // FleetView's own word for the same (updatenote.js): without it the status bar left room for a note that never
    // came, in the windows where Herdr knew its version early enough, and its texts were cut for want of that room.
    mkdirSync(join(appHome, "mods", "fleet-view", ".gen"), { recursive: true });
    writeFileSync(
      join(appHome, "mods", "fleet-view", ".gen", "herdr-version.json"),
      JSON.stringify({ version }),
    );
    writeFileSync(
      join(appHome, "settings.json"),
      JSON.stringify({ sounds: { enabled: false } }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1100] }),
    );
    // The run's own `open` is a stand-in that opens nothing (see above); the window itself needs the real one.
    const realOpen = ((program: string, ...rest: [string[], object]) =>
      spawnSync(
        program === "open" ? "/usr/bin/open" : program,
        ...rest,
      )) as unknown as typeof spawnSync;
    pw = openProofWindow({
      spawnSync: realOpen,
      app,
      env: env1,
      appHome,
      name: `fc-wc-${process.pid}`,
      log: join(out, "window-output.log"),
    });
    if (pw.pid !== undefined)
      writeFileSync(join(tree, "window.pid"), String(pw.pid));
    for (let i = 0; sh(app, ["status"]).status !== 0; i++) {
      if (i > 360) throw new Error("the window did not start");
      await sleep(500);
    }
    note(`the window is open (${pw.how}): nothing is on the screen`);
    const shared = (): Record<string, unknown> => {
      try {
        return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
      } catch {
        return {};
      }
    };
    const cuts = (): Record<string, number> => ({
      ...((shared()["mp.drawCuts"] as { cut?: Record<string, number> })?.cut ??
        {}),
    });
    // Where the window writes its words (mods/fleet-view/words.js wordsFile).
    const wordsFile = join(
      appHome,
      "mods",
      "fleet-view",
      ".gen",
      "window-words.json",
    );
    let tagN = 0;
    /** The app's own list of pages, as the window says it with its words (palette.js). */
    let appPages: AppPages | undefined;
    let wordsAt: number | undefined;
    /** How wide the side list's column was at its last draw (words.js). */
    let leftWidth: number | undefined;
    const words = async (): Promise<Part[]> => {
      // Asked up to four times: on a busy machine an answer was now and then not written within three seconds. The
      // last two times a picture is asked for first, which makes the hidden window run its waiting work.
      for (let ask = 1; ask <= 4; ask++) {
        const tag = `w${++tagN}`;
        if (ask > 2) sh(app, ["shot", join(tree, "first-draw.png")]);
        sh(app, ["do", `fleet-view.words:${tag}`]);
        for (let i = 0; i < 60; i++) {
          try {
            const w = JSON.parse(readFileSync(wordsFile, "utf8")) as {
              tag?: string;
              at?: number;
              parts?: Part[];
              pages?: AppPages;
              left?: number;
            };
            if (w.tag === tag) {
              leftWidth = w.left;
              wordsAt = w.at;
              appPages = w.pages ?? appPages;
              return w.parts ?? [];
            }
          } catch {
            // not written yet, or half written
          }
          await sleep(50);
        }
        note(`the window did not say its words within 3 s (asked ${ask}x)`);
      }
      wordsAt = undefined;
      // A window that is gone answers nothing for the rest of the run: that is no check, and it ends here.
      if (sh(app, ["status"]).status !== 0)
        throw new Error("the window is gone: it ended while it was checked");
      runFaults.push("the window did not say its words, asked four times");
      return [];
    };
    await sleep(10_000); // the window's first read of the store, as after a start

    // ---- every page
    const allPages = allRows();
    const pages = allPages.filter(
      (p) =>
        (!only || only.includes(p.id)) &&
        (share === undefined || share.pages.includes(p.id)),
    );
    const results: { spec: (typeof pages)[number]; captures: Capture[] }[] = [];
    type PageOf = (typeof pages)[number];
    /** What Herdr has open over the window (dialogs, menus, notices), by the name of the mod that draws it. */
    const overlaysNow = (): string[] => {
      try {
        return (
          (JSON.parse(sh(app, ["status"]).stdout) as { overlays?: string[] })
            .overlays ?? []
        );
      } catch {
        return [];
      }
    };
    /** Record the window as it is now: a picture, and the words and controls of every part after it. */
    const take = async (
      second: number,
      picture: string,
      from = Date.now(),
    ): Promise<Capture> => {
      const r = sh(app, ["shot", join(out, picture)]);
      const tookAt = Math.round((Date.now() - from) / 100) / 10;
      const taken = r.status === 0 && existsSync(join(out, picture));
      if (!taken) {
        note(`${picture}: no picture: ${r.stderr.trim()}`);
        runFaults.push(`${picture} was not taken`);
      }
      const all = await words();
      const clock = wordsAt;
      // The chat column is hidden on the full-width pages (toolbar.js MODES); what it drew before is not on the page.
      const noChat = Boolean(shared()["mp.chatHidden"]);
      const parts = noChat ? all.filter((p) => p.part !== "chat") : all;
      // This repo is public: a page that shows this computer's name, the person's name or home folder gets no
      // picture, and those words are blanked. The page's row says so, in red.
      let withheld: string | undefined;
      const blank = (w: string, p: Part) => {
        const low = w.toLowerCase();
        if (!never.some((s) => low.includes(s))) return w;
        withheld ??= `the ${partName(p.part)} showed this computer's name, or the name or home folder of the person using it`;
        return "<withheld>";
      };
      for (const p of parts) {
        p.words = p.words.map((w) => blank(w, p));
        for (const c of p.controls ?? []) {
          c.name = blank(c.name, p);
          if (c.label !== undefined) c.label = blank(c.label, p);
          if (c.tip !== undefined) c.tip = blank(c.tip, p);
          if (c.value !== undefined) c.value = blank(c.value, p);
        }
      }
      if (withheld !== undefined) rmSync(join(out, picture), { force: true });
      return {
        second,
        at: tookAt,
        picture: withheld === undefined && taken ? picture : "",
        ...(withheld === undefined ? {} : { withheld }),
        ...(clock === undefined ? {} : { clock }),
        parts,
        cut: [],
        overlays: overlaysNow(),
        ...(noChat ? { hidden: ["chat"] } : {}),
      };
    };
    /** Open one page and record it at each second. `name` begins the pictures' file names. */
    const visit = async (spec: PageOf, name = spec.id): Promise<Capture[]> => {
      for (const c of spec.first ?? []) {
        sh(app, ["do", c]);
        await sleep(2000);
      }
      // The chat left at full width covers the page that opens: a switch of the look brings it back so now and then.
      if (!spec.full && shared()["mp.chatFull"]) {
        note(`${name}: the chat was at full width before this page; put back`);
        sh(app, ["do", "fleet-view.chat-full"]);
        await sleep(1000);
      }
      // The full-width chat is the team's: a press before may have left the First Mate's conversation or an agent's
      // filter in it, which the page then rightly shows (task P31.SS1.SH1.T11). It is put back by its ×.
      if (spec.full) {
        sh(app, ["shot", join(tree, "first-draw.png")]);
        for (const back of chatBacks(await words())) {
          const a = await press(back);
          note(
            `${name}: the chat was not the team's before this page (${back.name}); put back${a.error ? `, but ${a.error}` : ""}`,
          );
          await sleep(1000);
        }
      }
      const before = cuts();
      sh(app, ["do", spec.go]);
      // The clock starts when the window has the command: on a busy machine handing it over takes a second by itself.
      let from = Date.now();
      // A hidden window draws nothing by itself: it draws when a picture is asked for. A window on a screen draws a
      // page the moment it is opened, and the page starts to read then, so one picture is asked for here and thrown
      // away. Each picture below is taken first and the words read after it: they are the words of that picture.
      sh(app, ["shot", join(tree, "first-draw.png")]);
      // A page whose numbers say "not read yet" until a read of its own is in: the read is waited for, with a limit,
      // and the page's clock starts then. Past the limit it is judged as it is, and the mark is found.
      if (spec.waits !== undefined) {
        const end = Date.now() + READ_LIMIT * 1000;
        while (stillReading(await words(), spec.waits) && Date.now() < end) {
          await sleep(1000);
          sh(app, ["shot", join(tree, "first-draw.png")]);
        }
        from = Date.now();
      }
      if (spec.drawn !== undefined) {
        sh(app, ["do", spec.drawn.run]);
        sh(app, ["shot", join(tree, "first-draw.png")]);
        const end = Date.now() + READ_LIMIT * 1000;
        while (!showing(await words(), spec.drawn.shows) && Date.now() < end) {
          await sleep(1000);
          sh(app, ["shot", join(tree, "first-draw.png")]);
        }
        from = Date.now();
      }
      const captures: Capture[] = [];
      for (const second of SECONDS) {
        const wait = from + second * 1000 - Date.now();
        if (wait > 0) await sleep(wait);
        const file = `${name}-${second}s.png`;
        let shot = await take(second, file, from);
        // A page that is still all grey bars at the limit has nothing to hold against the fleet: it is waited for, for
        // half a minute more, and judged as it then is. That it was late is said by itself.
        const grey = (c: Capture) =>
          c.parts.some(
            (p) => p.part.startsWith("view") && p.marks?.includes("skeleton"),
          );
        // Windows side by side share the computer: a page that is there before 3 seconds in a check of one window or
        // two was now and then there just after them in one of six. It has a second and a half more, and the notes say so.
        // Not the Dashboard: it is late in a check of one window too, so that is its own fault and not the split's.
        if (
          share !== undefined &&
          second === LIMITS.content &&
          spec.id.split("@")[0] !== "dashboard" &&
          grey(shot)
        ) {
          const first = shot;
          while (grey(shot) && Date.now() - from < (second + 1.5) * 1000) {
            await sleep(200);
            shot = await take(second, file, from);
          }
          if (grey(shot)) shot = first;
          else
            note(
              `${name}: no words after ${first.at} seconds, and there after ${shot.at}, with ${share.of} windows side by side`,
            );
        }
        const late = second >= LIMITS.complete && grey(shot);
        while (late && grey(shot) && Date.now() - from < 40_000) {
          await sleep(1000);
          shot = await take(second, file, from);
        }
        // A value that still says "…" is waited for in the same way: whether it is there at second 10 or 11 is chance,
        // and what the page says with it is what is held against the fleet.
        let lateValue =
          second >= LIMITS.complete ? waitingValues(shot.parts) : undefined;
        if (lateValue !== undefined) {
          while (waitingValues(shot.parts) && Date.now() - from < 40_000) {
            await sleep(1000);
            shot = await take(second, file, from);
          }
          // It never came: the page's words say so themselves.
          if (waitingValues(shot.parts)) lateValue = undefined;
        }
        // After a draw that Herdr stopped, the page draws only its first rows for ten seconds (drawpace.js LIGHT_MS), then
        // all of them: judged is what it then shows.
        // The first whole draw after them may be stopped as well: three times at most.
        let was = before;
        const cutHere = () =>
          Object.entries(cuts()).some(
            ([k, n]) => k.startsWith("view") && n > (was[k] ?? 0),
          ) || shot.parts.some((p) => p.part.startsWith("view") && p.drawing);
        for (let t = 0; t < 3 && second >= LIMITS.complete && cutHere(); t++) {
          was = cuts();
          await sleep(11_000);
          shot = await take(second, file, from);
        }
        // The side list slides open in ten timed steps, and on a busy machine it now and then stops before its full
        // width (toolbar.js slidePx). That is said by itself; the page is judged with the list as wide as it should be.
        let narrow: number | undefined;
        if (second >= LIMITS.complete && stoppedShort(leftWidth)) {
          narrow = leftWidth;
          note(
            `${name}: the side list stopped at ${narrow} of ${SIDE_LIST.open}: folded and unfolded`,
          );
          // That slide may stop short as well: three times at most.
          for (let t = 0; t < 3 && stoppedShort(leftWidth); t++) {
            for (let i = 0; i < 2; i++) {
              sh(app, ["do", "fleet-view.toggle-sidebar"]);
              sh(app, ["shot", join(tree, "first-draw.png")]);
              await sleep(1500);
            }
            shot = await take(second, file, from);
          }
          if (stoppedShort(leftWidth))
            note(`${name}: the side list still stands at ${leftWidth}`);
        }
        const now = cuts();
        captures.push({
          ...shot,
          ...(late ? { late: true } : {}),
          ...(narrow === undefined ? {} : { narrow }),
          ...(lateValue === undefined ? {} : { lateValue }),
          // The status bar counts the values this window holds. It reads some kinds only for the page that is open
          // (mods/fleet-view/livestore.js, the scoped reads), so there is no one right number: it is held to a bound,
          // at least one and at most what the store holds at this moment (the Ship's Log is a stream of its own).
          ...(second >= LIMITS.complete
            ? {
                truth: {
                  storeValues: `range:1..${await mostValues()}`,
                },
              }
            : {}),
          cut: Object.keys(now).filter((k) => (now[k] ?? 0) > (before[k] ?? 0)),
        });
      }
      // A page longer than the window is scrolled, and a picture is taken of each further part of it.
      const whole = captures.at(-1);
      if (whole !== undefined && !spec.full && isLongPage(spec.id)) {
        const draw = () => sh(app, ["shot", join(tree, "first-draw.png")]);
        /** Fold the chat or open it again, with the chat's own buttons. */
        const chat = async (to: "fold" | "open") => {
          const a = await press({
            part: "chat",
            name: to === "fold" ? "mp-chat-collapse" : "mp-chat-expand",
          });
          // The page has its new width in the draw after the one that moves the chat.
          draw();
          await sleep(1000);
          draw();
          if (a.error !== undefined) note(`${spec.id}, the chat: ${a.error}`);
          return a.error === undefined;
        };
        whole.rest = await takeParts({
          picture: whole.picture,
          run: (c) => sh(app, ["do", c]),
          draw,
          take: (file) => take(whole.second, file, from),
          sleep,
          ...(isWidePage(spec.id) ? { chat } : {}),
        });
      }
      for (const undo of spec.after ?? []) sh(app, ["do", undo]);
      return captures;
    };
    const pressFile = join(dirname(wordsFile), "window-press.json");
    type Answer = {
      tag?: string;
      ok?: boolean;
      error?: string;
      out?: { url?: string; clipboard?: string }[];
    };
    /** Press one control of the window. The window answers once the page's own code has run. */
    const press = async (step: Step): Promise<Answer> => {
      const tag = `p${++tagN}`;
      sh(app, [
        "do",
        `fleet-view.words:press:${JSON.stringify({ ...step, tag })}`,
      ]);
      for (let i = 0; i < 160; i++) {
        try {
          const a = JSON.parse(readFileSync(pressFile, "utf8")) as Answer;
          if (a.tag === tag) return a;
        } catch {
          // not written yet, or half written
        }
        // A hidden window now and then lets its work wait until a picture is asked for.
        if (i % 40 === 39) sh(app, ["shot", join(tree, "first-draw.png")]);
        await sleep(50);
      }
      return { error: "the window did not answer the press within 8 s" };
    };
    const openWindow = async () => {
      pw = openProofWindow({
        spawnSync: realOpen,
        app,
        env: env1,
        appHome,
        name: `fc-wc-${process.pid}`,
        log: join(out, "window-output.log"),
      });
      if (pw.pid !== undefined)
        writeFileSync(join(tree, "window.pid"), String(pw.pid));
      for (let i = 0; sh(app, ["status"]).status !== 0; i++) {
        if (i > 360) throw new Error("the window did not start again");
        await sleep(500);
      }
      await sleep(10_000); // the first read of the store, as after a start
    };
    const closeWindow = async () => {
      if (pw === undefined) return;
      try {
        pw.close();
      } catch {}
      pw = undefined;
      for (let i = 0; i < 40 && sh(app, ["status"]).status === 0; i++)
        await sleep(250);
    };

    const days = badDaysAsked(argv);
    if (days !== undefined) {
      const code = await playBadDays(
        {
          pages,
          out,
          tree,
          run: (a) => sh(app, a),
          take,
          words,
          wordsFile,
          shared,
          cuts,
          mood: async (to) => {
            await fetch(`${storeUrl}/mood?to=${to}`);
          },
          closeWindow,
          openWindow,
          agent: (name, labels, cwd, script) => {
            const file = join(tree, `${name}.mjs`);
            writeFileSync(file, script);
            const r = sh(hc, [
              "run",
              "--bg",
              "--no-parent",
              "--name",
              name,
              ...Object.entries(labels).flatMap(([k, v]) => [
                "--label",
                `${k}=${v}`,
              ]),
              "--cwd",
              cwd,
              "--",
              process.execPath,
              file,
            ]);
            if (r.status !== 0) throw new Error(`agent ${name}: ${r.stderr}`);
          },
          kill: (name) => void sh(hc, ["kill", name]),
          fleetctl: (a, cwd) => fc(a, cwd),
          docs: { path: docs, name: DOCS },
          fleetHome,
          env: env1,
          note,
          out_: io.out,
          clean: (text) => cleaned(text, tree, never),
          commit: process.env.FLEET_WINDOW_CHECK_COMMIT ?? "unknown",
        },
        days.length ? (days as PlayId[]) : undefined,
      );
      await end();
      note("closed: the window, the store and both cores");
      const log = join(out, "window-output.log");
      if (existsSync(log))
        writeFileSync(log, cleaned(readFileSync(log, "utf8"), tree, never));
      return code;
    }

    /**
     * CPU, RAM and Disk in the status bar come some seconds after a window or a look is new, whatever page is open.
     * They are waited for before the first page, for a minute at most; a dash that is still there is a finding.
     */
    const readingsThere = async () => {
      for (const until = Date.now() + 60_000; Date.now() < until; ) {
        sh(app, ["shot", join(tree, "first-draw.png")]);
        const bar = (await words()).find((p) => p.part === "status");
        if (bar && !bar.words.some((w) => /^(CPU|RAM|Disk) [–—…-]$/.test(w)))
          return;
        await sleep(1000);
      }
      note("CPU, RAM and Disk were not in the status bar after a minute");
    };
    /**
     * The first page of a window that just started, or of a new look, is the slow one: the first reads of everything are
     * in it. In a check of one window that is the Dashboard. A window that has other pages opens the Dashboard first
     * too, so that no page is slow only because the pages were shared out.
     */
    const dashboardFirst = async () => {
      const dash = allPages.find((p) => p.id === "dashboard");
      if (share === undefined || dash === undefined) return;
      if (pages[0]?.id === dash.id) return;
      sh(app, ["do", dash.go]);
      for (const until = Date.now() + 40_000; Date.now() < until; ) {
        sh(app, ["shot", join(tree, "first-draw.png")]);
        const page = (await words()).find((p) => p.part === "view dashboard");
        if (page && page.words.length > 5 && !page.marks?.includes("skeleton"))
          return;
        await sleep(1000);
      }
    };
    await readingsThere();
    await dashboardFirst();
    for (const spec of pages) {
      results.push({ spec, captures: await visit(spec) });
      io.out(`  ${spec.title}`);
    }

    // ---- the check tested on itself, in the window: each fault is put into the throwaway copy of FleetView's code,
    // one at a time, the window is opened again and the fault's page is visited. Judged below, with the rest.
    const broken: {
      fault: WindowFault;
      spec?: PageOf;
      captures: Capture[];
      no?: string;
    }[] = [];
    const modDir = join(appHome, "mods", "fleet-view");
    const faults = WINDOW_FAULTS.filter((f) =>
      share === undefined
        ? !only || only.includes(f.page)
        : share.faults.includes(f.id),
    );
    for (const fault of faults) {
      const spec = allPages.find((p) => p.id === fault.page);
      const file = join(modDir, fault.file);
      const was = readFileSync(file, "utf8");
      const now = putFault(was, fault);
      if (spec === undefined || typeof now !== "string") {
        broken.push({
          fault,
          captures: [],
          no:
            spec === undefined
              ? `no row ${fault.page}`
              : (now as { no: string }).no,
        });
        continue;
      }
      await closeWindow();
      writeFileSync(file, now);
      try {
        await openWindow();
        broken.push({
          fault,
          spec,
          captures: await visit(spec, `selftest-${fault.id}`),
        });
      } finally {
        await closeWindow();
        writeFileSync(file, was);
      }
      io.out(`  self-test: ${fault.what}`);
    }
    // The window as it was, for what is read from it below.
    if (faults.length > 0) await openWindow();

    // ---- the other looks: the plain look, and the plain look in the dark mode. Every page is visited again in each.
    const inLooks: { spec: PageOf; captures: Capture[] }[][] = [];
    for (const look of LOOKS.filter((l) => looks.includes(l.id))) {
      // The plain layout takes its colours from the system's light or dark setting, which a check must not depend on
      // or change. So the throwaway home's copy of it is made to name one theme. It keeps its name: FleetView knows
      // its own two layouts by name, and under another name its parts stopped reading. The window goes to the
      // LCARS layout first, so that the switch is a switch and the file is read again.
      const file = join(appHome, "layouts", `${look.layout}.json`);
      const plain = JSON.parse(readFileSync(file, "utf8")) as Record<
        string,
        unknown
      >;
      writeFileSync(file, JSON.stringify({ ...plain, theme: look.theme }));
      sh(app, ["do", "layout.switch", "--name", "fleet-view-lcars"]);
      await sleep(5000);
      const sw = sh(app, ["do", "layout.switch", "--name", look.layout]);
      if (sw.status !== 0)
        runFaults.push(
          `the window did not switch to the ${look.name}: ${sw.stderr.trim().slice(0, 200)}`,
        );
      // A layout switch builds every part again and each reads again. Nothing more is waited for than these ten
      // seconds: a part that still says "reading…" after them is seen by the rules, on the page where it is.
      await sleep(10_000);
      await readingsThere();
      await dashboardFirst();
      const rows: { spec: PageOf; captures: Capture[] }[] = [];
      for (const spec of pages) {
        rows.push({
          spec: inLook(spec, look),
          captures: await visit(spec, `${spec.id}-${look.id}`),
        });
        io.out(`  ${spec.title} (${look.name})`);
      }
      inLooks.push(rows);
    }

    // ---- the truth, from fleetctl on each machine of the throwaway fleet. An answer that cannot be read fails the run.
    readingTruth = true;
    type AgentRow = {
      address?: string;
      status?: string;
      name?: string;
      cwd?: string;
      class?: string;
      model?: string;
    };
    const count = (v: unknown, key: string) =>
      Array.isArray(v)
        ? v.length
        : Array.isArray((v as Record<string, unknown>)?.[key])
          ? ((v as Record<string, unknown[]>)[key] as unknown[]).length
          : 0;
    const both = <T>(read: (cwd: string, env: Env) => T[]): T[] => [
      ...read(shop, env1),
      ...read(site, env2),
    ];
    // The first machine's list holds the second machine's agents too (as "<machine>/<terminal>"), so one agent read
    // on both machines is counted once: an agent is its name and the folder it works in.
    const seenAgent = new Set<string>();
    const agents = both((cwd, env) =>
      json<AgentRow[]>(["agent", "ls", "--json"], [], cwd, env).filter(
        (a) => a.address && a.address !== "-",
      ),
    ).filter((a) => {
      const k = `${a.name}|${a.cwd}`;
      if (seenAgent.has(k)) return false;
      seenAgent.add(k);
      return true;
    });
    const holds = both((cwd, env) =>
      json<unknown[]>(["hold", "list", "--json"], [], cwd, env),
    );
    const docks = both((cwd, env) =>
      json<unknown[]>(["spacedock", "ls", "--json"], [], cwd, env),
    );
    const machines = json<{ machines?: unknown[] }>(
      ["fleet", "ls", "--json"],
      {},
    );
    // The made-up agents run until the check ends them: fewer here means a core ended under the run, and every count
    // of agents on the pages would be judged against the wrong fleet.
    const started = 5;
    if (agents.length < started)
      runFaults.push(
        `the made-up fleet lost agents during the run: ${agents.length} of ${started} are left, so the counts of agents are not to be trusted`,
      );
    const studies = json<{ stage: string; species: unknown[] }[]>(
      ["assimilation", "list", "--json"],
      [],
    );
    const truth: Truth = {
      agents: agents.length,
      working: agents.filter((a) => a.status === "working").length,
      decisions: holds.length,
      bugs: count(json<unknown>(["bug", "list", "--json"], []), "bugs"),
      prs: count(json<unknown>(["pr", "list", "--json"], []), "prs"),
      assimilations: studies.length,
      assimilationsScanning: studies.filter((a) => a.stage === "Scanning")
        .length,
      assimilationSpecies: studies.reduce((n, a) => n + a.species.length, 0),
      secrets: count(
        json<unknown>(["secret", "list", "--json"], []),
        "secrets",
      ),
      projects: docks.length,
      machines:
        Math.max(count(machines, "machines"), count(machines, "fleets")) || 2,
      services: count(
        json<unknown>(["services", "list", "--json"], []),
        "services",
      ),
      clips: 2,
      chatLines: 2, // the owner's line to the team and the First Mate's answer, written above
    };
    // More of the same fleet, for the numbers the pages show: agents by state, the open project's own, tasks by
    // status, spend by day (fleetctl usage), and the machines that answer.
    type TaskRow = { id?: string; title?: string; status?: string };
    const tasksOf = (cwd: string, env: Env) =>
      json<TaskRow[]>(["task", "list", "--json"], [], cwd, env);
    const shopTasks = tasksOf(shop, env1);
    const allTasks = [
      ...shopTasks,
      ...tasksOf(docs, env1),
      ...tasksOf(site, env2),
    ];
    const state = (s: string, list = agents) =>
      list.filter((a) => a.status === s).length;
    const inShop = agents.filter((a) => (a.cwd ?? "").endsWith(SHOP));
    const usage = json<{ days?: UsageDay[] }>(["usage", "--json"], {});
    const today = new Date();
    const dayOf = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const since = (days: number) => {
      const from = new Date(today);
      from.setDate(from.getDate() - days + 1);
      return dayOf(from);
    };
    const cost = (from: string) =>
      (usage.days ?? [])
        .filter((d) => (d.day ?? "") >= from)
        .reduce((n, d) => n + (d.costUsd ?? 0), 0)
        .toFixed(2);
    // Projects with something waiting on the owner (an open decision, or an agent stopped at a question), and
    // projects with a working agent.
    const last = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? "";
    const holdsIn = (cwd: string, env: Env) =>
      json<unknown[]>(["hold", "list", "--json"], [], cwd, env).length;
    const waitingIn = new Set(
      agents
        .filter((a) => a.status === "blocked")
        .map((a) => last(a.cwd ?? "")),
    );
    if (holdsIn(shop, env1) > 0) waitingIn.add(SHOP);
    if (holdsIn(docs, env1) > 0) waitingIn.add(DOCS);
    if (holdsIn(site, env2) > 0) waitingIn.add(SITE);
    Object.assign(truth, {
      projectsWaiting: waitingIn.size,
      projectsWorking: new Set(
        agents
          .filter((a) => a.status === "working")
          .map((a) => last(a.cwd ?? "")),
      ).size,
      logLines: (await stats()).LOG ?? 0,
      decisionsShop: holdsIn(shop, env1),
      // With the two more questions said to the owner above, asked in this project.
      needYouShop:
        holdsIn(shop, env1) +
        2 +
        agents.filter(
          (a) => a.status === "blocked" && last(a.cwd ?? "") === SHOP,
        ).length,
      decisionsHere: holdsIn(shop, env1) + holdsIn(docs, env1),
      decisionsSite: holdsIn(site, env2),
      decisionsAway: holdsIn(site, env2),
      // No decision of the made-up fleet is answered.
      decided: 0,
      // This computer's own.
      cores: cpus().length,
      projectsHere: json<unknown[]>(["spacedock", "ls", "--json"], [], shop)
        .length,
      projectsAway: json<unknown[]>(
        ["spacedock", "ls", "--json"],
        [],
        site,
        env2,
      ).length,
      agentsDocs: agents.filter((a) => last(a.cwd ?? "") === DOCS).length,
      agentsSite: agents.filter((a) => last(a.cwd ?? "") === SITE).length,
      idle: state("idle"),
      agentsDone: state("done"),
      notWorking: agents.length - state("working"),
      workingHere: state(
        "working",
        agents.filter((a) => last(a.cwd ?? "") !== SITE),
      ),
      // The made-up machines have room to spare (MACHINE in dev/window-check-preload.ts).
      degraded: 0,
      templates: count(
        json<unknown>(["agent", "template", "list", "--json"], [], shop),
        "templates",
      ),
      // The machines in the spawn order: the two the driver wrote into ops.toml, also where the second does not run.
      spawnOrder: 2,
      // The services this machine hosts (by its sample name, or as fleetctl calls this computer), and how many are up
      // or have no check yet, from fleetctl's own list.
      ...(() => {
        type Row = { host?: string | null; state?: string };
        const list = json<{ this_host?: string; services?: Row[] }>(
          ["services", "list", "--json"],
          {},
        );
        const rows = list.services ?? [];
        return {
          servicesHere: rows.filter((s) =>
            [HERE, list.this_host].includes(s.host ?? ""),
          ).length,
          servicesUp: rows.filter((s) => s.state === "up").length,
          servicesUnknown: rows.filter((s) => s.state === "unknown").length,
        };
      })(),
      blocked: state("blocked"),
      agentsShop: inShop.length,
      blockedDocs: state(
        "blocked",
        agents.filter((a) => last(a.cwd ?? "") === DOCS),
      ),
      blockedSite: state(
        "blocked",
        agents.filter((a) => last(a.cwd ?? "") === SITE),
      ),
      workingShop: state("working", inShop),
      // The side list of agents says how many of a project's agents work (task P32.SS1.SH2.T51).
      workingDocs: state(
        "working",
        agents.filter((a) => last(a.cwd ?? "") === DOCS),
      ),
      workingSite: state(
        "working",
        agents.filter((a) => last(a.cwd ?? "") === SITE),
      ),
      online: 2,
      // The two more questions said to the owner above (ruling 1) need them too.
      needYou: holds.length + state("blocked") + 2,
      // The Dashboard's "asking": the agent that waits at its terminal, and those two questions.
      asking: state("blocked") + 2,
      // All that is open for the owner: what needs them, and the one message that wants no answer ("The install notes …").
      mailOpen: holds.length + state("blocked") + 2 + 1,
      // Reported and not looked at: the mark is in the plan's file only (src/unhandled-work.ts), no list says it.
      unseen: [shop, docs, site]
        .flatMap((p) => readPlan(p)?.items ?? [])
        .filter((i) => i.status !== "done" && !i.accepted)
        .reduce((n, i) => n + (i.unhandled?.length ?? 0), 0),
      tasks: allTasks.length,
      tasksDone: allTasks.filter((t) => t.status === "done").length,
      // Each finished Task of the made-up fleet was built by one Commander, whose terminal is closed.
      // The finished Space Station's Task had none (task P31.SS1.SH1.T27).
      ended: allTasks.filter(
        (t) => t.status === "done" && t.id !== "P1.SS0.SH1.T1",
      ).length,
      tasksOpen: allTasks.filter((t) => t.status !== "done").length,
      tasksShop: shopTasks.length,
      tasksShopDone: shopTasks.filter((t) => t.status === "done").length,
      tasksShopDoing: shopTasks.filter((t) => t.status === "doing").length,
      tasksShopTodo: shopTasks.filter((t) => t.status === "todo").length,
      tasksShopBlocked: shopTasks.filter((t) => t.status === "blocked").length,
      // The open project's plan, item by item, as fleetctl lists it (src/window-check-pages.ts planFacts).
      ...planFacts(json<PlanRow[]>(["plan", "list", "--json"], [], shop, env1)),
      // Each project's own plan under its name: "plan:task@sample-docs".
      ...Object.fromEntries(
        (
          [
            [SHOP, shop, env1],
            [DOCS, docs, env1],
            [SITE, site, env2] as const,
          ] as [string, string, Env][]
        ).flatMap(([name, cwd, env]) =>
          Object.entries(
            planFacts(
              json<PlanRow[]>(["plan", "list", "--json"], [], cwd, env),
            ),
          ).map(([k, v]) => [`${k}@${name}`, v]),
        ),
      ),
      // The stand-in router's own figures (above): each machine asks it, so the fleet's are once for each machine.
      ...(() => {
        const m = 2;
        return {
          routerIn: `${12 * (1 + 2 + 3) * m}K`,
          routerOut: `${(8 * (1 + 2 + 3) * m) / 10}K`,
          "router:P1.SS1.SH1": ((0.31 + 0.17) * m).toFixed(2),
          "router:P1.SS2.SH1": (0.52 * m).toFixed(2),
        };
      })(),
      // The sample plan's finished Tasks carry no date, so none was finished in the last seven days; one agent was
      // put to sleep.
      done7: 0,
      stoodDown: 1,
      // A project waits on something else than the owner where none of its agents works and one waits for orders.
      projectsBlocked: new Set(
        agents
          .filter((a) => a.status === "idle")
          .map((a) => last(a.cwd ?? ""))
          .filter(
            (p) =>
              !waitingIn.has(p) &&
              !agents.some(
                (a) => a.status === "working" && last(a.cwd ?? "") === p,
              ),
          ),
      ).size,
      // The open project's agents: those fleetctl lists, and the one the driver put to sleep above (it has no
      // terminal, so the list of agents does not hold it).
      agentsShopAll: inShop.length + 1,
      stoppedShop: 1,
      // Limits and a machine's Settings: the caps by `director show`, and what runs on a machine by `director plan` (a dry run).
      ...(() => {
        const show = json<{
          caps?: Record<string, number>;
          model_caps?: Record<string, number>;
          machines?: { name: string; max_cloud?: number; max_local?: number }[];
        }>(["director", "show", "--json"], {});
        const plan = json<{
          machines?: {
            def: { name: string };
            running: { cloud: number; local: number };
          }[];
        }>(["director", "plan", "--json"], {});
        const most = show.machines?.find((m) => m.name === HERE);
        const now = plan.machines?.find((m) => m.def.name === HERE)?.running;
        // Held against the list of agents, which the Director's count does not come from.
        const here = agents.filter((a) => last(a.cwd ?? "") !== SITE).length;
        if (now === undefined || now.cloud + now.local !== here)
          runFaults.push(
            `the Director counts ${now === undefined ? "no" : now.cloud + now.local} agents on ${HERE}, and ${here} run there`,
          );
        const under = (key: string, of: [string, number][]) =>
          Object.fromEntries(of.map(([k, n]) => [`${key}:${k}`, n]));
        return {
          ...under("cap", [
            ...Object.entries(show.caps ?? {}),
            ...Object.entries(show.model_caps ?? {}),
          ]),
          // By the list of agents: `director plan` leaves these out where automatic starts are off, as they are here.
          ...under("now", [
            ...Object.keys(show.caps ?? {}).map((cls): [string, number] => [
              cls,
              agents.filter((a) => a.class === cls).length,
            ]),
            ...Object.keys(show.model_caps ?? {}).map(
              (key): [string, number] => [
                key,
                agents.filter(
                  (a) =>
                    modelCapKey(
                      { model_caps: show.model_caps ?? {} },
                      a.class ?? "",
                      a.model,
                    ) === key,
                ).length,
              ],
            ),
          ]),
          ...(most?.max_cloud === undefined
            ? {}
            : { cloudMostHere: most.max_cloud }),
          ...(most?.max_local === undefined
            ? {}
            : { localMostHere: most.max_local }),
          ...(now === undefined
            ? {}
            : { cloudHere: now.cloud, localHere: now.local }),
        };
      })(),
      blockedShop: state("blocked", inShop),
      // What the driver wrote none of, or one of: no snoozed or finished mail, no prompt, one question; one source
      // of session logs; no machine locked. Each agent runs on one machine.
      mailSnoozed: 0,
      mailDone: 0,
      mailQuestions: 3,
      prompts: 0,
      spendSources: 1,
      locked: 0,
      agentMachines: 1,
      // Figures of this computer itself have no one right value: a share is between 0 and 100, and a count of
      // machines is at most the two there are.
      percent: "range:0..100",
      highCpu: "range:0..2",
      fullDisks: "range:0..2",
      // Each machine's own counts, as fleetctl topology gives them: "topology:sample-mac:commanders".
      ...Object.fromEntries(
        (
          json<{
            fleets?: { name?: string; counts?: Record<string, number> }[];
          }>(["topology", "--json"], {}, shop, env1).fleets ?? []
        ).flatMap((f) =>
          Object.entries(f.counts ?? {}).map(([k, v]) => [
            `topology:${f.name}:${k}`,
            v,
          ]),
        ),
      ),
      spendToday: cost(dayOf(today)),
      // spendWeek and spendMonth are set below, with the router's numbers.
      spendAll: cost(""),
      // What went through the stand-in router, as fleetctl reads it on each machine (both ask the same stand-in, so
      // the fleet's figure is twice one machine's). Where the router has spend the tiles show its dollars; where it
      // has none they show the estimate from the session logs.
      ...(() => {
        type Totals = { requests?: number; cost_usd?: number };
        type Panel = {
          day?: string;
          agents?: { agent?: string; gateway_tokens?: number }[];
          total?: Totals;
          week?: { total?: Totals } | null;
          month?: { total?: Totals } | null;
        };
        const panels = [
          json<Panel>(["spend", "panel", "--json"], {}, shop, env1),
          json<Panel>(["spend", "panel", "--json"], {}, site, env2),
        ];
        // The agents the gateway carried any of today: the session logs of today do not count them again.
        const routedAgents = panels.flatMap((p) =>
          (p.agents ?? [])
            .filter((a) => (a.gateway_tokens ?? 0) > 0)
            .map((a) => a.agent ?? ""),
        );
        const sum = (of: (p: Panel) => Totals | undefined, k: keyof Totals) =>
          panels.reduce((n, p) => n + (of(p)?.[k] ?? 0), 0);
        const day = (p: Panel) => p.total;
        const week = (p: Panel) => p.week?.total;
        const month = (p: Panel) => p.month?.total;
        const some = sum(day, "requests") > 0;
        return {
          // What the line under a week's or a month's tile gives as routed, beside the estimate from the logs.
          routerWeek: sum(week, "cost_usd").toFixed(2),
          routerMonth: sum(month, "cost_usd").toFixed(2),
          routerRequests: sum(day, "requests"),
          routerWeekRequests: sum(week, "requests"),
          routerMonthRequests: sum(month, "requests"),
          // The UTC day the gateway counts: in the evening here it is tomorrow's.
          routerDay: panels[0]?.day ?? "",
          routerToday: sum(day, "cost_usd").toFixed(2),
          spendTileToday: some
            ? sum(day, "cost_usd").toFixed(2)
            : cost(dayOf(today)),
          // "From session logs": the logs alone, with the agents routed today taken out of today's (the page's line under
          // its tile; the tiles themselves add the routed cost, below).
          spendWeek: spendTile({
            routedRequests: sum(week, "requests"),
            routedCost: 0,
            days: usage.days ?? [],
            routedAgents,
            today: dayOf(today),
            from: since(7),
          }),
          spendMonth: spendTile({
            routedRequests: sum(month, "requests"),
            routedCost: 0,
            days: usage.days ?? [],
            routedAgents,
            today: dayOf(today),
            from: `${dayOf(today).slice(0, 8)}01`,
          }),
          // The routed cost plus the session logs of the earlier days (spendTile): not the routed sum alone.
          spendTileWeek: spendTile({
            routedRequests: sum(week, "requests"),
            routedCost: sum(week, "cost_usd"),
            days: usage.days ?? [],
            routedAgents,
            today: dayOf(today),
            from: since(7),
          }),
          spendTileMonth: spendTile({
            routedRequests: sum(month, "requests"),
            routedCost: sum(month, "cost_usd"),
            days: usage.days ?? [],
            routedAgents,
            today: dayOf(today),
            from: `${dayOf(today).slice(0, 8)}01`,
          }),
        };
      })(),
      bugsOpen: (
        json<{ bugs?: { status?: string }[] }>(["bug", "list", "--json"], {})
          .bugs ?? []
      ).filter((b) => b.status === undefined || b.status === "open").length,
      ...(() => {
        const bugs =
          json<{ bugs?: { status?: string }[] }>(["bug", "list", "--json"], {})
            .bugs ?? [];
        return {
          bugsFixing: bugs.filter((b) => b.status === "fixing").length,
          bugsClosed: bugs.filter((b) => b.status === "closed").length,
        };
      })(),
    } satisfies Truth);
    // Machines that do not answer, and the projects of this machine after the first one named in its row.
    truth.offline = Number(truth.machines) - Number(truth.online);
    truth.projectsHereMore = Number(truth.projectsHere) - 1;
    // The same of every project together: "status:todo@all" is the Tasks to do in the whole fleet.
    for (const [k, v] of Object.entries(truth)) {
      const m = /^((?:plan|status|priority):[^@]+)@/.exec(k);
      if (m)
        truth[`${m[1]}@all`] = Number(truth[`${m[1]}@all`] ?? 0) + Number(v);
    }
    // A project no agent is in.
    truth.projectsIdle =
      Number(truth.projects) - new Set(agents.map((a) => a.cwd ?? "")).size;
    // The window's own list of spaces and terminals, for SPACES and CREW in the frame's side.
    const own = sh(app, ["ls"]);
    try {
      const ls = JSON.parse(own.stdout ?? "") as { spaces?: unknown[] };
      if (own.status !== 0 || !Array.isArray(ls.spaces))
        throw new Error("no list of spaces");
      truth.herdrSpaces = ls.spaces.length;
      // The window of the check opens no space, so it has no terminal of its own. With a space open the count of
      // its terminals is not read here: CREW is then left unproven.
      if (ls.spaces.length === 0) truth.herdrCrew = 0;
    } catch (e) {
      runFaults.push(
        `the window's own list of spaces could not be read: herdr-app ls answered ${`${own.stdout ?? ""}${own.stderr ?? ""}`.slice(0, 200)} (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    readingTruth = false;
    // What the driver wrote itself: a number inside one of these texts is accounted for.
    const known: Known = {
      // The oldest thing the made-up fleet holds: its sample session logs and ledger go back 6 days and an hour.
      began: t0 - 7 * 86_400_000,
      texts: [
        // The run's own folder as Windows' pages write it, with either slash.
        tree.replaceAll("\\", "/"),
        ...new Set(
          [
            ...allTasks.flatMap((t) => [t.id ?? "", t.title ?? ""]),
            // An id as the pages also write it: in small letters, as its Commander's name ("cmd-p1.ss1.sh1.t1"), and
            // short, on an avatar ("P1.1.1" and "T1" for P1.SS1.SH1.T1).
            ...plan.items.flatMap((it) => {
              const id = String(it.id ?? "");
              const m = /^P(\d+)\.SS(\d+)\.SH(\d+)\.T(\d+)$/.exec(id);
              return [
                id.toLowerCase(),
                `cmd-${id.toLowerCase()}`,
                `cmd-${id}`,
                ...(m
                  ? [
                      `P${m[1]}.${m[2]}.${m[3]}`,
                      `T${m[4]}`,
                      // a Task's first decision, short ("T2·D1")
                      `T${m[4]}·D1`,
                    ]
                  : []),
              ];
            }),
            // the sample pull request's number, and the lines of the sample ledger (the Ship's Log shows them)
            "#12",
            ...sample.ledger.flatMap((e) =>
              Object.values(
                (e as { data?: Record<string, unknown> }).data ?? {},
              ).filter((v): v is string => typeof v === "string"),
            ),
            // the frame writes names in capitals
            ...agents.flatMap((a) => [
              a.name ?? "",
              (a.name ?? "").toUpperCase(),
            ]),
            // every item of the sample plan, and each id's parents ("P1", "P1.SS1")
            ...plan.items.flatMap((it) => {
              const id = String(it.id ?? "");
              const up = id
                .split(".")
                .map((_, i, a) => a.slice(0, i + 1).join("."));
              return [...up, String(it.title ?? "")];
            }),
            // the days of the sample session logs, as the pages write them: "2026-12-19", "19 Dec 2026", "Dec 19",
            // "Dec 2026", "DEC 2026"
            ...(usage.days ?? []).flatMap((d) => {
              const iso = d.day ?? "";
              const at = new Date(`${iso}T12:00:00`);
              if (Number.isNaN(at.getTime())) return [];
              const mon = at.toLocaleString("en-US", { month: "short" });
              return [
                iso,
                `${at.getDate()} ${mon} ${at.getFullYear()}`,
                `${mon} ${at.getDate()}`,
                `${mon} ${at.getFullYear()}`,
                `${mon.toUpperCase()} ${at.getFullYear()}`,
              ];
            }),
            tree,
            HERE,
            AWAY,
            SHOP,
            DOCS,
            SITE,
          ].filter((s) => s.trim().length >= 2),
        ),
      ],
    };
    // Herdr stops a part's draw after about 50 ms of script time (docs/development.md, "A draw has about 50 ms"): a
    // draw that "began and never ended" is one it stopped. The longest draws that did end say how near each part is.
    const draws = shared()["mp.drawCuts"] as
      | { cut?: Record<string, number>; slowestMs?: Record<string, number> }
      | undefined;
    const slow = Object.entries(draws?.slowestMs ?? {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    note(
      `the longest draws that ended, of about 50 ms each part has before Herdr stops it: ${slow.map(([k, v]) => `${k} ${v} ms`).join(", ") || "none was said"}; draws that were stopped: ${
        Object.entries(draws?.cut ?? {})
          .map(([k, v]) => `${k} ${v}`)
          .join(", ") || "none"
      }; load ${loadavg()[0]?.toFixed(1)} on ${cpus().length} cores`,
    );
    note(
      `fleetctl says: ${Object.entries(truth)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
    );
    const s1 = await stats();
    note(
      `the store holds, by kind: ${Object.entries(s1)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
    );

    // ---- every button. Last in the window: a press changes the made-up fleet (a decision is answered, a bug is
    // closed), and everything above was read before that.
    const buttons = new Map<string, ButtonsRow>();
    if (pressing !== "none") {
      // In a window just opened, not in one whose look was switched back: after a switch the pages that keep a text
      // box (Limits, a machine's Settings) could not be drawn, and none of their buttons could be pressed.
      if (looks.some((l) => LOOKS.some((x) => x.id === l))) {
        sh(app, ["do", "layout.switch", "--name", "fleet-view-lcars"]);
        await sleep(5000);
        await closeWindow();
        await openWindow();
      }
      const openedFile = join(tree, "opened.log");
      const opened = () =>
        existsSync(openedFile)
          ? readFileSync(openedFile, "utf8").split("\n").filter(Boolean)
          : [];
      /** The parts as they are drawn now; the picture is thrown away. */
      const look = async () => {
        sh(app, ["shot", join(tree, "first-draw.png")]);
        return words();
      };
      /** The controls a step names, waited for: a page may still be reading. */
      const waitFor = async (step: Step): Promise<Control[]> => {
        for (const until = Date.now() + 5000; ; await sleep(250)) {
          const found = findAll(await look(), step);
          if (found.length > 0 || Date.now() > until) return found;
        }
      };
      /** Pressed before a press, where they are on the screen: each puts one part back as a project's page has it. */
      const AS_OPENED: {
        part: string;
        name: string;
        tip?: string;
        unless?: string;
        filled?: string;
        /** The page it is on; a project's page when left out. */
        page?: string;
        label?: string;
      }[] = [
        // What a page keeps open when it is left and opened again.
        { page: "templates", part: "view", name: "mp-bld-back" },
        ...["project-plan", "project-epics", "plan-tree", "plan-map"].flatMap(
          (page) => [
            { page, part: "view", name: "mp-pe-*-cancel" },
            { page, part: "view", name: "mp-pe-*-close" },
          ],
        ),
        { page: "dashboard", part: "view", name: "mp-dk-none-act" },
        { page: "dashboard", part: "view", name: "mp-dk-act-all" },
        { page: "machines", part: "view", name: "mp-mo-none-act" },
        { page: "project-agents", part: "view", name: "mp-agb-clear" },
        { page: "project-plan", part: "view", name: "mp-plan-dno-*" },
        { page: "project-tasks", part: "view", name: "mp-tm-kanban" },
        { page: "map", part: "view", name: "mp-map-card-x" },
        { page: "map", part: "view", name: "mp-map-past-x" },
        { page: "map", part: "view", name: "mp-map-legend-x" },
        { part: "lights", name: "mp-logo-rail" },
        // Escape empties the side list's filter, where something stands in it.
        {
          part: "sidebar",
          name: "key:hv_tree_esc",
          filled: "field:Filter",
        },
        { part: "chat", name: "mp-tp-back" },
        { part: "chat", name: "mp-chat-expand" },
        { part: "chat", name: "mp-chat-full", tip: "Restore width" },
        { part: "chat", name: "mp-chat-filter" },
        { part: "chat", name: "mp-chat-fm" },
        // Pressed on its own list it would fold it.
        { part: "sidebar", name: "mp-act-projects", unless: "Again:" },
      ];
      /** The page as it is when it is opened, with no dialog over it. */
      const reset = async (spec: PageOf) => {
        let escaped = false;
        // A terminal opened by an earlier press may still be connecting and then takes longer to close.
        for (let i = 0; i < 10; i++) {
          const parts = await look();
          // The tour is ended by its own ×: closed any other way, its made-up projects stay in the window.
          if (parts.some((p) => p.part === "tour")) {
            await press({ part: "tour", name: "mp-tour-x" });
            await sleep(1000);
            continue;
          }
          const over =
            parts.some((p) => DIALOGS.includes(p.part)) ||
            overlaysNow().some((o) => o !== "fleet-view");
          if (!over) {
            // A plan's right-click menu: Escape closes it, and its row is drawn without it a few pictures later.
            const menu = { part: "view", name: "mp-pe-*-ctx-open" };
            if (findAll(parts, menu).length === 0) break;
            if (!escaped) {
              await press({
                part: "view",
                name: "keys:HvView",
                key: "escape",
              });
              escaped = true;
            }
            await sleep(100);
            continue;
          }
          sh(app, ["do", "overlay.close"]);
          await sleep(parts.some((p) => terminalOver([p])) ? 600 : 200);
        }
        sh(app, ["do", spec.go]);
        await sleep(300);
        // An earlier press may have folded the side list or the chat, or left another conversation or a filter in it.
        const backs = AS_OPENED.filter((b) =>
          b.page === undefined
            ? spec.id.startsWith("project-")
            : b.page === spec.id,
        );
        if (backs.length > 0) await sleep(300);
        for (const back of backs) {
          const now = await look();
          const found = findAll(now, back)[0];
          if (
            found === undefined ||
            (back.tip && found.tip !== back.tip) ||
            (back.label && !found.label?.includes(back.label)) ||
            (back.unless && found.tip?.includes(back.unless)) ||
            (back.filled &&
              !findAll(now, { part: back.part, name: back.filled })[0]?.value)
          )
            continue;
          await press({ part: back.part, name: found.name });
          await sleep(300);
        }
      };
      const at = {
        shop: [shop, env1],
        docs: [docs, env1],
        site: [site, env2],
      } as const;
      const errorsNow = () => {
        try {
          return (
            (JSON.parse(sh(app, ["status"]).stdout) as { errors?: unknown[] })
              .errors ?? []
          ).map((e) => (typeof e === "string" ? e : JSON.stringify(e)));
        } catch {
          return [];
        }
      };
      // Each window's pictures have numbers of their own: the pictures of all of them end in one folder.
      let shotN = (share === undefined ? 0 : share.n) * 1000;
      const pressAll = async (
        id: string,
        spec: PageOf,
        captures: Capture[],
      ) => {
        const row: ButtonsRow = {
          pressed: [],
          skipped: [],
          alike: new Map(),
          unwritten: [],
          notSeen: [],
        };
        buttons.set(id, row);
        const shots: Capture[] = [...captures];
        const once = async (rule: ButtonRule, name: string): Promise<void> => {
          await reset(spec);
          const steps: Step[] = [
            ...(rule.first ?? []),
            {
              part: rule.part,
              name,
              ...(rule.label === undefined ? {} : { label: rule.label }),
              ...(rule.text === undefined ? {} : { text: rule.text }),
              ...(rule.key === undefined ? {} : { key: rule.key }),
            },
          ];
          for (const [i, step] of steps.entries()) {
            const last = i === steps.length - 1;
            if (step.part === WINDOW) {
              sh(app, ["do", step.name]);
              // The page opens and the chat follows it: two draws.
              for (let n = 0; n < 2; n++) await look();
              await sleep(1000);
              continue;
            }
            // Asked before the step's own control is waited for: that one may never come.
            if (
              step.unless !== undefined &&
              findAll(await look(), { part: step.part, name: step.unless })
                .length > 0
            )
              continue;
            // A name with `*` also fits controls that have a line of their own: those are not this line's.
            const there = await waitFor(step);
            const found = there.filter(
              (c) => !last || takes(rule, id, step.part, c),
            );
            const control = found[0];
            // One of a kind that is numbered by its place: another one stands there now, and has its own line.
            if (last && name !== rule.name && !control && there.length > 0)
              return;
            if (control === undefined && !last && step.maybe) continue;
            if (control === undefined) {
              const covered = terminalOver(await look());
              if (last) row.notSeen.push(rule);
              else
                row.pressed.push({
                  rule,
                  control: { kind: "control", name: rule.name },
                  out: [],
                  wrong: [
                    covered === undefined
                      ? `"${step.name}", which is pressed before it, is not on the ${step.part}`
                      : `"${step.name}", which is pressed before it, cannot be reached: ${covered}`,
                  ],
                });
              return;
            }
            if (!last) {
              const a = await press({ ...step, name: control.name });
              if (a.error !== undefined)
                note(`${id}: "${control.name}" before ${name}: ${a.error}`);
              if (step.note !== undefined)
                note(`${id}: before ${name}: ${step.note}`);
              await sleep(step.wait === undefined ? 300 : step.wait * 1000);
              // The Dashboard is drawn in parts, a picture or more after the press: the picture before the next press
              // showed it as it was before this one.
              // `looks`: what this press asks the store for is read and drawn only while the hidden window is drawn.
              if (id === "dashboard" || step.looks)
                for (let n = 0; n < (step.looks ?? 4); n++) {
                  await look();
                  await sleep(200);
                }
              continue;
            }
            if (rule.each && name === rule.name && found.length > 1) {
              // Each of the kind by its own name; the page is opened again for each.
              for (const c of found) await once(rule, c.name);
              return;
            }
            if (!rule.each && found.length > 1)
              row.alike.set(rule, found.length - 1);
            const stem = `press-${id}-${String(++shotN).padStart(3, "0")}`;
            const had = errorsNow();
            const was = opened().length;
            const before = await take(0, `${stem}-before.png`);
            // A move is judged by the order in the plan's file, not by the view.
            const orders = () =>
              [shop, docs].map((cwd) => readPlan(cwd)?.items ?? []);
            const ordered = rule.after?.moves ? orders() : undefined;
            const said = await press({ ...step, name: control.name });
            const from = Date.now();
            await sleep((rule.wait === undefined ? SETTLE : 0.5) * 1000);
            let after: Capture;
            let wrong: string[];
            // What must hold may take a moment (a dialog that reads, an answer fleetctl writes down): the window is
            // looked at until it does, or until the rule's time is over.
            for (;;) {
              after = await take(
                Math.round((Date.now() - from) / 1000),
                `${stem}-after.png`,
                from,
              );
              const f = rule.after?.fleetctl;
              const where = at[f?.at ?? "shop"];
              const answer = f
                ? fc(f.args, where[0], where[1]).text
                : undefined;
              const out = [
                ...(said.out ?? []),
                ...opened()
                  .slice(was)
                  .map((url) => ({ url })),
              ];
              wrong = [
                ...(said.error === undefined ? [] : [said.error]),
                ...judgePress(
                  rule,
                  before,
                  after,
                  out,
                  answer,
                  control.name,
                  ordered && { before: ordered, after: orders() },
                ),
                ...errorsNow()
                  .filter((e) => !had.includes(e))
                  .map((e) => `the window says an error: ${e.slice(0, 200)}`),
              ];
              row.pressed = row.pressed.filter((p) => p.before !== before);
              row.pressed.push({ rule, control, before, after, out, wrong });
              if (wrong.length === 0) break;
              if (Date.now() - from > (rule.wait ?? 3) * 1000) break;
              await sleep(400);
            }
            shots.push(before, after);
          }
        };
        const lines =
          id === "frame"
            ? frameRules().slice(...(share?.frame ?? [0]))
            : RULES.filter((r) => r.page === id);
        const mine = lines.filter(
          (r) =>
            onlyButtons === undefined ||
            onlyButtons.some((n) => n === r.name || named(n, r.name)),
        );
        // What uses itself up or stays open is pressed after the others.
        mine.sort((a, b) => (a.late ?? 0) - (b.late ?? 0));
        for (const rule of mine) {
          if (rule.skip !== undefined) continue;
          const n = row.pressed.length;
          const gone = row.notSeen.length;
          await once(rule, rule.name);
          const failed = () =>
            row.pressed.slice(n).some((p) => p.wrong.length > 0) ||
            row.notSeen.length > gone;
          if (!failed()) continue;
          // Pressed once more, from the start: a press that fails twice is the finding, as it was seen the first time.
          // One that works the second time is said in the notes, so it is not lost.
          const first = row.pressed.splice(n);
          const missing = row.notSeen.splice(gone);
          await once(rule, rule.name);
          if (failed()) {
            row.pressed.splice(n, row.pressed.length, ...first);
            row.notSeen.splice(gone, row.notSeen.length, ...missing);
          } else
            note(
              `${id}: "${rule.name}" worked only the second time; the first: ${first.flatMap((p) => p.wrong).join("; ") || "it was not on the page"}`,
            );
        }
        // What the last press left open would lie over the next page.
        await reset(spec);
        // What is drawn and not pressed, with the reason that is written for it.
        const seen = new Set<string>();
        for (const c of shots)
          for (const p of c.parts)
            for (const control of p.controls ?? []) {
              const rule = ruleFor(id, p.part, control);
              const key = `${p.part.split(" ")[0]}|${control.name}`;
              if (rule?.skip === undefined || rule.page !== id || seen.has(key))
                continue;
              seen.add(key);
              if (row.skipped.some((s) => s.rule === rule)) {
                row.alike.set(rule, (row.alike.get(rule) ?? 0) + 1);
                continue;
              }
              row.skipped.push({ rule, control });
            }
        for (const rule of RULES)
          if (
            rule.page === id &&
            lookedFor(rule) &&
            !row.skipped.some((s) => s.rule === rule)
          )
            row.notSeen.push(rule);
        // The frame's presses are judged by the frame's lines: what the page under it draws is that page's row's.
        const own =
          id === "frame"
            ? "none"
            : captures[0]?.parts.find((p) => p.part.startsWith("view "))?.part;
        row.unwritten = unwritten(id, shots, RULES, own);
        const wrong = row.pressed.filter((p: Pressed) => p.wrong.length > 0);
        note(
          `${id}: ${row.pressed.length} controls pressed, ${wrong.length} did not do what is written; ${row.skipped.length} kinds not pressed; ${row.unwritten.length} with no written expectation`,
        );
      };
      for (const r of pressing === "frame" ? [] : [...results])
        await pressAll(r.spec.id, r.spec as PageOf, r.captures);
      // What stands around every page is pressed on a project's page: there the side list and the chat are open.
      const project = allPages.find((p) => p.id === "project-overview");
      const [from, to] = share?.frame ?? [0, 1];
      if (pressing !== "page" && project !== undefined && to > from) {
        // The agent that ended with its Task open. Every page was read and pressed before this, so their counts are
        // without it; it stays while the side lists are pressed.
        const put = await fetch(`${storeUrl}/ended?task=${second}`);
        if (!put.ok) throw new Error("the ended agent was not put");
        // One more question, for the chat's "Wait": where the Mailbox was pressed too, its "Approve" took the third one.
        const asked = fc([
          "say",
          "admiral",
          "The nightly backup takes an hour. May I move it to three o'clock?",
          "--from",
          "cmd-p1.ss2.sh1.t1",
        ]);
        if (asked.code !== 0)
          throw new Error(`the question was not asked: ${asked.text}`);
        await sleep(6000); // two passes of the feeds, as above
        // In a window just opened: what the pages' own presses left (a filter, a folded list) is not in its way.
        if (pressing !== "frame") {
          await closeWindow();
          await openWindow();
        }
        await pressAll("frame", project, []);
      }
    }

    // A read the app refused is a fault of the run, not a dash on a page.
    const gen = join(appHome, "mods", "fleet-view", ".gen");
    runFaults.push(
      ...refusedReads(
        existsSync(gen)
          ? readdirSync(gen)
              .filter((f) => f.endsWith("-error.txt"))
              .map((f) => readFileSync(join(gen, f), "utf8"))
          : [],
      ).map((said) => cleaned(said, tree, never)),
    );
    await end();
    note("closed: the window, the store and both cores");
    // ---- the pictures are read: a page may not be green over a picture of another page, or of text over text
    const reader = pictureReader(tree);
    if ("none" in reader)
      note(`the pictures were not read: ${reader.none}. No page can be green.`);
    else {
      const visits = [...results, ...broken, ...inLooks.flat()];
      const last = visits.flatMap((r) =>
        r.captures.filter((c) => c.second >= LIMITS.complete && c.picture),
      );
      // A reading has a time for its pictures and readers (readLimitMs). One that does not end in it is ended and named;
      // what it read is kept, and the run goes on with the rest unread (task P31.SS1.SH1.T11: the ROG's 900 s threw
      // away every picture read).
      const readers = reader.readers ?? 1;
      const limited = (pictures: number) => {
        const ms = readLimitMs(pictures, readers);
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(), ms);
        return {
          ms,
          stop: stop.signal,
          /** Whether the reading was ended at its limit. */
          ended: () => {
            clearTimeout(timer);
            return stop.signal.aborted;
          },
        };
      };
      note(
        `the text reader reads ${readers} pictures at once, ${Math.round((reader.pictureMs ?? 0) / 1000)} s a picture at most`,
      );
      const lastWord = last.at(-1)?.picture ?? "none";
      const firstLimit = limited(last.length);
      let n = 0;
      const read = await reader.read(
        last.map((c) => join(out, c.picture)),
        1,
        (f, ms, ok) =>
          note(
            `picture ${++n} of ${last.length}: ${f.split(/[\\/]/).pop()} ${ok ? "read" : "NOT read"} in ${Math.round(ms / 1000)} s`,
          ),
        firstLimit.stop,
      );
      if (firstLimit.ended())
        runFaults.push(
          `the reading of ${last.length} pictures (the last: ${lastWord}) did not end in ${firstLimit.ms / 1000} s: it was ended, and the ${last.length - read.size} it had not read are not read`,
        );
      for (const c of last) {
        const r = read.get(join(out, c.picture));
        if (r) c.read = r;
        else runFaults.push(`${c.picture} could not be read`);
      }
      note(`the text reader read ${read.size} of ${last.length} pictures`);
      // A cut or covered text is a finding only when the picture shows it at other sizes too: the reader makes the same
      // mistake each time in the same pixels, so another picture of the same page would say nothing new.
      const doubtful = visits.flatMap(({ spec, captures }) =>
        spec === undefined
          ? []
          : captures.filter(
              (c) => last.includes(c) && c.read && needsSecondLook(spec, c),
            ),
      );
      const files = doubtful.map((c) => join(out, c.picture));
      for (const scale of files.length > 0 ? LOOK_AGAIN : []) {
        const againLimit = limited(files.length);
        const more = await reader.read(
          files,
          scale,
          undefined,
          againLimit.stop,
        );
        if (againLimit.ended())
          runFaults.push(
            `the second reading at ${scale} times (${files.length} pictures, the last: ${doubtful.at(-1)?.picture ?? "none"}) did not end in ${againLimit.ms / 1000} s: it was ended`,
          );
        for (const c of doubtful) {
          const r = more.get(join(out, c.picture));
          if (r) c.again = [...(c.again ?? []), r];
        }
      }
      // A size that could not be read leaves no second look, and every finding stands.
      for (const c of doubtful)
        if (c.again?.length !== LOOK_AGAIN.length) delete c.again;
      note(
        `${doubtful.length} pictures with a cut or covered text were read again at ${LOOK_AGAIN.join(" and ")} times their size`,
      );
      // The further parts of the long pages.
      const parts = visits.flatMap(({ spec, captures }) =>
        captures.flatMap((c) =>
          (c.rest ?? []).map((part) => ({
            part,
            doubtful: (read: Read) =>
              spec !== undefined && needsSecondLook(spec, { ...c, read }),
          })),
        ),
      );
      // Each part is read once, and a doubtful one at each size of LOOK_AGAIN too.
      const restLimit = limited(parts.length * (1 + LOOK_AGAIN.length));
      const unread = await readParts(
        reader,
        (f) => join(out, f),
        parts,
        note,
        restLimit.stop,
      );
      if (restLimit.ended())
        runFaults.push(
          `the reading of ${parts.length} further parts of long pages did not end in ${restLimit.ms / 1000} s: it was ended`,
        );
      for (const p of unread) runFaults.push(`${p} could not be read`);
      note(`${parts.length} further parts of long pages were read`);
      // One or two texts of a part that were missed: small letters, which a larger reading has.
      const shots = visits.flatMap(({ spec, captures }) =>
        spec === undefined
          ? []
          : captures
              .filter((c) => last.includes(c))
              .map((capture) => ({ spec, capture })),
      );
      const missedLimit = limited(last.length * LOOK_AGAIN.length);
      const missed = await readMissed(
        reader,
        (f) => join(out, f),
        shots,
        missedLimit.stop,
      );
      if (missedLimit.ended())
        runFaults.push(
          `the reading of ${missed.length} pictures with a text the reader had missed did not end in ${missedLimit.ms / 1000} s: it was ended`,
        );
      note(
        `${missed.length} pictures in which the reader missed one or two texts were read again at ${LOOK_AGAIN.join(" and ")} times their size`,
      );
    }
    if (appPages === undefined)
      runFaults.push("the window did not say which pages the app has");
    const record: RunRecord = {
      tree,
      notes,
      runFaults,
      ...(appPages === undefined ? {} : { appPages }),
      truth,
      known,
      agents,
      results,
      inLooks,
      broken,
      buttons,
    };
    // One window of several says what it saw, and the first program judges them all together.
    if (share !== undefined) writeRecord(join(out, RECORD), record);
    else failed = judge([record], { argv, out, never, io, note });
  } catch (e) {
    failed = failed || 1;
    io.err(
      `window check: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
    );
  } finally {
    await end();
  }
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// The judgement, of one window's record or of several.

/** Every page the check has a row for, in the order they are visited. */
const allRows = () =>
  pagesFor({
    shop: SHOP,
    here: HERE,
    kind: wordsOn(process.platform).computer,
  });

/** Judge what the windows saw, write the report, and say how many findings no line covers. */
function judge(
  records: RunRecord[],
  o: {
    argv: string[];
    out: string;
    never: string[];
    io: CheckIo;
    note: (s: string) => void;
    /** What failed outside every window: a share that gave no record. */
    faults?: string[];
  },
): number {
  const { out, never, io, note } = o;
  const only = option(o.argv, "--page")?.split(",");
  const allPages = allRows();
  const pages = allPages.filter((p) => !only || only.includes(p.id));
  const {
    trees,
    notes,
    appPages,
    truth,
    known,
    agents,
    results,
    inLooks,
    broken,
    buttons,
    ...rest
  } = joinRecords(
    records,
    allPages.map((p) => p.id),
  );
  const runFaults = [...(o.faults ?? []), ...rest.runFaults];
  let failed = 0;
  {
    // ---- the app's own list of pages: one it has and the check has no row for is a red row
    const noRow = only ? [] : uncovered(appPages, pages);
    for (const p of noRow)
      results.push({
        spec: {
          id: `app-${p.key.replace(":", "-")}`,
          title: `${p.title} (no row)`,
          go: "",
        },
        captures: [],
        truth,
        known,
      });
    const report = judgeRun(results, truth, known);
    // Each other look is judged by itself, with a frame row of its own.
    // The same page must give the same answer twice: each visit in another look is held against the first.
    const firstRows = [...report.rows];
    for (const rows of inLooks) {
      const again = judgeRun(rows, truth, known).rows;
      sameTwice(firstRows, again);
      report.rows.push(...again);
    }
    gatherLooks(report.rows);
    for (const [id, b] of buttons) {
      const row = report.rows.find((r) => r.spec.id === id);
      if (row === undefined) continue;
      row.buttons = b;
      row.findings.push(...buttonFindings(b));
    }
    for (const p of noRow) {
      const row = report.rows.find(
        (r) => r.spec.id === `app-${p.key.replace(":", "-")}`,
      );
      if (row)
        row.findings = [
          {
            rule: "missing",
            second: 0,
            part: "view",
            text: `the app has the page ${p.key} and the check has no row for it: nothing about it was looked at`,
          },
        ];
    }
    for (const f of runFaults)
      report.rows[0]?.findings.push({
        rule: "missing",
        second: 0,
        part: "run",
        text: f,
      });
    // The runtime writes "interrupted" into the window's own log when it ends a step of FleetView: the red bar's cause.
    const cutLines = interruptedIn(out);
    if (cutLines.length > 0)
      report.rows[0]?.findings.push({
        rule: "interrupted",
        second: 0,
        part: "log",
        text: `the window's log says "interrupted"`,
        detail: `${cutLines.length} time${cutLines.length === 1 ? "" : "s"} during the run; the first: ${cutLines[0]}`,
      });
    // The check, tested on itself: the reviewer's breaks are put into the record of every page, one at a time, and
    // the check must turn red for each. A break it does not see fails the run.
    const self = results
      // A page whose words were not said at the limit has no record to break: that is a fault of the run already.
      .filter((r) =>
        r.captures.some(
          (c) => c.second >= LIMITS.complete && c.parts.length > 0,
        ),
      )
      .map((r) => ({
        page: r.spec.title,
        // A break a page has nothing for (a header, where the chat covers it) is left out: neither seen nor missed.
        breaks: selfTest(r.spec, r.captures, r.truth, r.known).filter(
          (b) => !b.skipped,
        ),
      }));
    const unseen = self.flatMap((s) =>
      s.breaks.filter((b) => !b.red).map((b) => `${s.page}: ${b.what}`),
    );
    note(
      `the check tested on itself: ${self.reduce((n, s) => n + s.breaks.filter((b) => b.red).length, 0)} of ${self.reduce((n, s) => n + s.breaks.length, 0)} breaks seen on ${self.length} pages`,
    );
    if (unseen.length > 0)
      report.rows[0]?.findings.push({
        rule: "missing",
        second: 0,
        part: "run",
        text: `the check did not see ${unseen.length} break${unseen.length === 1 ? "" : "s"} put into the record: ${unseen.slice(0, 6).join("; ")}${unseen.length > 6 ? ` and ${unseen.length - 6} more` : ""}`,
      });
    // The faults that were put into the window's own code: each must have turned its page red, with a finding the
    // page did not have without the fault.
    const inWindow = broken.map(
      (
        b,
      ): NonNullable<
        Parameters<typeof renderReport>[0]["inWindow"]
      >[number] => {
        const picture = b.captures.find(
          (c) => c.second >= LIMITS.complete,
        )?.picture;
        const base = {
          what: b.fault.what,
          page: b.spec?.title ?? b.fault.page,
        };
        if (b.spec === undefined)
          return {
            ...base,
            red: false,
            ...(b.no ? { no: b.no } : {}),
            ...(b.fault.notChecked && !b.no
              ? { notChecked: b.fault.notChecked }
              : {}),
          };
        const id = b.spec.id;
        const of = (rows: typeof report.rows) =>
          rows.find((r) => r.spec.id === id)?.findings ?? [];
        const seen = sawFault(
          b.fault,
          of(report.rows),
          of(
            judgeRun([{ spec: b.spec, captures: b.captures }], b.truth, b.known)
              .rows,
          ),
        );
        return {
          ...base,
          red: seen !== undefined,
          ...(seen ? { says: seen.text } : {}),
          ...(picture ? { picture } : {}),
          ...(b.fault.notChecked && seen === undefined
            ? { notChecked: b.fault.notChecked }
            : {}),
        };
      },
    );
    const missed = inWindow.filter((b) => !b.red && !b.notChecked);
    const notChecked = inWindow.filter((b) => b.notChecked);
    const due = inWindow.length - notChecked.length;
    if (broken.length > 0)
      note(
        `the check tested on itself in the window: ${due - missed.length} of ${due} faults put into FleetView's code were seen${notChecked.length ? `; ${notChecked.length} more not checked, as expected: ${notChecked.map((b) => b.what).join("; ")}` : ""}`,
      );
    if (missed.length > 0)
      report.rows[0]?.findings.push({
        rule: "missing",
        second: 0,
        part: "run",
        text: `the check did not see ${missed.length} fault${missed.length === 1 ? "" : "s"} put into the window's own code: ${missed.map((b) => `${b.what} (${b.page})${b.no ? `: ${b.no}` : ""}`).join("; ")}`,
      });
    // A row that is red or not proven fails the run: a page is green only when everything on it was proven.
    const rowsOf = countRows(report.rows);
    // The known-faults file: a finding it lists stays as it is and does not fail the run; a new one fails it. A line
    // whose fault is gone is named. With --page only some pages were visited, so no line is called gone.
    let listed: KnownFault[] = [];
    const listFile = join(import.meta.dir, "window-check-known-faults.json");
    try {
      listed = JSON.parse(readFileSync(listFile, "utf8")) as KnownFault[];
      if (!Array.isArray(listed)) throw new Error("not a list");
    } catch (e) {
      listed = [];
      report.rows[0]?.findings.push({
        rule: "missing",
        second: 0,
        part: "run",
        text: `the known-faults file could not be read (${e instanceof Error ? e.message : String(e)})`,
      });
    }
    const held = holdKnown(report.rows, listed, readPlanTasks());
    if (only) held.gone = [];
    failed = heldPasses(held) ? 0 : held.fresh.length + held.unproven.length;
    const clean = (s: string) =>
      trees.reduce((t, tree) => cleaned(t, tree, never), s);
    // The window's own log lies beside the report: the same goes for it.
    const logFile = join(out, "window-output.log");
    if (existsSync(logFile))
      writeFileSync(logFile, clean(readFileSync(logFile, "utf8")));
    writeFileSync(
      join(out, "report.html"),
      clean(
        renderReport({
          at: new Date().toISOString(),
          // The kind of computer and its parts, never its name: the report's pictures go into a public repository.
          machine: `${machineRunOn({
            system:
              process.platform === "darwin"
                ? `macOS (Darwin ${release()})`
                : osVersion(),
            arch: process.arch,
            cpu: cpus()[0]?.model ?? "unknown processor",
            cores: cpus().length,
            bytes: totalmem(),
          })}; throwaway machines ${HERE} and ${AWAY}`,
          commit: process.env.FLEET_WINDOW_CHECK_COMMIT ?? "unknown",
          truth,
          pages: report.rows,
          notes,
          held,
          self,
          inWindow,
        }),
      ),
    );
    writeFileSync(
      join(out, "report.json"),
      clean(
        JSON.stringify(
          { truth, known, agents, held, pages: report.rows },
          null,
          1,
        ),
      ),
    );
    const MARK = {
      red: "RED       ",
      "not proven": "NOT PROVEN",
      green: "GREEN     ",
    };
    for (const p of report.rows) {
      const wrong = p.findings.filter((f) => f.level !== "unproven");
      const open = p.findings.length - wrong.length;
      io.out(
        `${MARK[rowVerdict(p)]} ${p.spec.title}${wrong.length ? `: ${wrong.map((f) => f.text).join("; ")}` : ""}${open ? `${wrong.length ? "; and" : ":"} ${open} not proven` : ""}${p.frame || p.frameOpen ? `${p.findings.length ? ";" : ":"} the frame around it ${p.frame ? "has faults" : "is not proven"}` : ""}`,
      );
    }
    io.out(rowsOf.line);
    for (const f of held.fresh)
      io.out(
        `NEW, not in the known-faults file: ${f.page}, ${f.part}: ${f.text}`,
      );
    for (const g of held.gone)
      io.out(
        `GONE, take the line out of the known-faults file: ${g.page}, ${g.task}, ${g.part}: ${g.text}`,
      );
    for (const b of held.bad) io.out(`BAD LINE in the known-faults file: ${b}`);
    io.out(
      heldPasses(held)
        ? `the run passes: every fault, and everything not proven, is named in the known-faults file with an open Task (${held.used.length} lines used, ${held.gone.length} gone, ${held.bad.length} bad lines)`
        : `the run fails: ${held.fresh.length} new faults, ${held.unproven.length} not proven and not listed (${held.gone.length} lines gone, ${held.bad.length} bad lines)`,
    );
  }
  return failed;
}

// ---------------------------------------------------------------------------------------------------------------
// One check in several windows side by side.

async function runSplit(
  argv: string[],
  n: number,
  io: CheckIo,
): Promise<number> {
  const t0 = Date.now();
  const only = option(argv, "--page")?.split(",").filter(Boolean);
  const press = (option(argv, "--press") ?? (only ? "page" : "all")) as
    | "page"
    | "frame"
    | "all"
    | "none";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve(
    option(argv, "--out") ?? join(".fleet", "window-check", stamp),
  );
  mkdirSync(out, { recursive: true });
  const shares = shareOut(
    n,
    allRows()
      .map((p) => p.id)
      .filter((id) => !only || only.includes(id)),
    {
      press,
      faults: WINDOW_FAULTS.filter((f) => !only || only.includes(f.page)).map(
        (f) => f.id,
      ),
    },
  );
  // What each window is asked: the same as the whole check, without the split and with a folder of its own.
  const rest = argv.filter(
    (a, i) =>
      !["--split", "--out"].includes(a) &&
      !["--split", "--out"].includes(argv[i - 1] ?? ""),
  );
  const notes: string[] = [];
  const note = (s: string) => {
    notes.push(s);
    io.out(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  };
  const [cmd, ...pre] = selfCommand() as [string, ...string[]];
  const kids = new Set<ReturnType<typeof spawn>>();
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.on(sig, () => {
      for (const k of kids) k.kill(sig);
    });
  const dirOf = (s: Share) => join(out, `window-${s.n}`);
  await Promise.all(
    shares.map(
      (share) =>
        new Promise<void>((done) => {
          note(
            `window ${share.n} of ${share.of}: ${share.pages.length} pages, ${share.frame[1] - share.frame[0]} buttons of the frame, ${share.faults.length} faults put in`,
          );
          const kid = spawn(
            cmd,
            [...pre, "window", "check", ...rest, "--out", dirOf(share)],
            {
              env: { ...process.env, [SHARE]: JSON.stringify(share) },
              stdio: ["ignore", "pipe", "pipe"],
              windowsHide: true,
            },
          );
          kids.add(kid);
          const say = (to: (l: string) => void) => {
            let left = "";
            return (b: Buffer) => {
              const lines = `${left}${b}`.split("\n");
              left = lines.pop() ?? "";
              for (const l of lines) to(`${share.n}| ${l}`);
            };
          };
          kid.stdout.on("data", say(io.out));
          kid.stderr.on("data", say(io.err));
          const over = (how: string) => {
            kids.delete(kid);
            note(`window ${share.n} of ${share.of} is over: ${how}`);
            done();
          };
          kid.on("close", (c) => over(`it ended with ${c}`));
          kid.on("error", (e) => over(e.message));
        }),
    ),
  );
  // Everything the windows saw goes into one folder: the pictures, the logs, and one report.
  const specs = new Map<string, PageSpec>();
  for (const p of allRows()) {
    specs.set(p.id, p);
    for (const l of LOOKS) specs.set(`${p.id}@${l.id}`, inLook(p, l));
  }
  const records: RunRecord[] = [];
  const faults: string[] = [];
  let log = "";
  for (const share of shares) {
    const dir = dirOf(share);
    try {
      records.push(readRecord(join(dir, RECORD), specs));
    } catch (e) {
      faults.push(
        `window ${share.n} of ${share.of} gave no record, so its pages were not checked: ${share.pages.join(", ")} (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    if (!existsSync(dir)) continue;
    const own = join(dir, "window-output.log");
    if (existsSync(own)) log += readFileSync(own, "utf8");
    for (const f of readdirSync(dir))
      if (f.endsWith(".png")) renameSync(join(dir, f), join(out, f));
    rmSync(dir, { recursive: true, force: true });
  }
  writeFileSync(join(out, "window-output.log"), log);
  if (records.length === 0) {
    for (const f of faults) io.err(`window check: ${f}`);
    return 1;
  }
  const first = records[0] as RunRecord;
  first.notes.unshift(...notes);
  const failed = judge(records, {
    argv,
    out,
    never: neverShown().map((s) => s.toLowerCase()),
    io,
    note,
    faults,
  });
  note(`the check in ${shares.length} windows is over`);
  io.out(`Report: ${join(out, "report.html")}`);
  return failed ? 1 : 0;
}

if (import.meta.main)
  process.exit(
    await runWindowCheck(process.argv.slice(2), {
      out: (l) => console.log(l),
      err: (l) => console.error(l),
    }),
  );
