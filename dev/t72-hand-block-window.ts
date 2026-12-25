// Task P30.SS1.SH1.T72 proof: the real Herdr window, hidden, on a Herdr home, a private core and a fleet home of its
// own, with this checkout's FleetView and made-up data. A Task is blocked by hand with no reason, one by hand with a
// reason, one by an agent; the watcher's own pass (`autoUnblockPass`) runs three times. The first two stay blocked, the
// third is reopened. Then the Decisions, Mailbox and Tasks pages are pictured.
//   bun dev/t72-hand-block-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t72-shots");
mkdirSync(out, { recursive: true });
const tree = mkdtempSync(join(tmpdir(), "fc-t72w-"));
const home = join(tree, "home");
const repo = join(tree, "BlockDemo");
const appHome = join(tree, "herdr");
for (const d of [home, repo, appHome]) mkdirSync(d);
process.env.FLEET_HOME = home;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");
process.env.FLEETCTL_NO_BG_SUGGEST = "1";
process.env.FLEETCTL_NO_HINDSIGHT = "1";
// The commands below are the First Mate's, not this agent's.
delete process.env.FLEET_COMMANDER_TASK;
delete process.env.HC_TERMINAL_ID;

const { autoUnblockPass } = await import("../src/auto-unblock.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { appendEvent } = await import("../src/ledger.ts");
const { moveItem, readPlan } = await import("../src/plan-store.ts");
const { fsIsFile, resolveProgram } = await import("../src/paths.ts");
const { startCore } = await import("./dev-gate.ts");

let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const root = resolve(import.meta.dir, "..");
const fc = (...args: string[]) => {
  const r = spawnSync(
    process.execPath,
    [join(root, "src", "cli.ts"), ...args],
    {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env },
      windowsHide: true,
    },
  );
  if (r.status !== 0)
    throw new Error(`fleetctl ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
try {
  const git = ["-c", "user.name=proof", "-c", "user.email=p@example.invalid"];
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  spawnSync("git", [...git, "commit", "-q", "--allow-empty", "-m", "start"], {
    cwd: repo,
  });
  fc("commission", ".");
  const add = (title: string) =>
    fc("task", "add", "--adhoc", "--title", title, "--desc", "Made-up work.")
      .split("\n")
      .pop()
      ?.replace("added ", "") as string;
  const byHand = add("Paint the hull (blocked by hand, no reason)");
  const withReason = add("Refit the galley (blocked by hand, with a reason)");
  const byAgent = add("Chart the nebula (blocked by its agent)");
  const asks = add("Choose the paint colour (has an open decision)");
  add("Polish the bridge (ready to start)");
  fc("plan", "start", byAgent);
  fc("plan", "block", byHand);
  fc("plan", "block", withReason, "--reason", "the galley parts are late");
  // What `plan block` stores when an agent runs it: no reason, nothing said about a hand.
  await moveItem(repo, byAgent, "block");
  fc(
    ...`hold|${asks}|--prompt|Which colour for the hull?|--option|Grey|--reason|It hides scratches.|--option|White|--reason|It stays cool.|--recommend|1|--no-suggest|--no-auto`.split(
      "|",
    ),
  );
  for (const text of [
    "The galley parts are late; the refit waits for them.",
    "The hull stays as it is until I lift the block.",
  ])
    await appendEvent(repo, {
      kind: "message.say",
      actor: "first-mate",
      data: { from: "first-mate", to: "admiral", text },
    });
  delete process.env.FLEETCTL_NO_AUTO_APPROVE;
  for (let i = 0; i < 3; i++)
    await autoUnblockPass(repo, {
      hasBerth: () => false,
      steer: async () => "none",
      dispatch: async () => {},
      firstMate: () => {},
    });
  const status = (id: string) =>
    readPlan(repo)?.items.find((i) => i.id === id)?.status;
  check(status(byHand) === "blocked", `${byHand} by hand: ${status(byHand)}`);
  check(
    status(withReason) === "blocked",
    `${withReason} by hand with a reason: ${status(withReason)}`,
  );
  check(status(byAgent) === "doing", `${byAgent} by agent: ${status(byAgent)}`);

  const hc = resolveProgram("hc", {
    platform: process.platform as "win32",
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(process.platform as "win32"),
  }) as string;
  const app = findHerdrApp({ includeDefault: true }) as string;
  core = startCore(hc, home);
  const env = {
    ...process.env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(root, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": "local:BlockDemo",
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  const run = (...a: string[]) =>
    spawnSync(app, a, {
      env,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t72-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run("status").status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run("do", "layout.switch", "--name", "fleet-view");
  // The first draw on a new home comes before its data ("local: not listed"), and a window kept off every screen runs
  // its timers only while something drives it: go to the page again until the window counts the open decision.
  const waiting = (): number => {
    try {
      const shared = readFileSync(join(appHome, "shared.json"), "utf8");
      return JSON.parse(shared)["mp.decisions"]?.n ?? 0;
    } catch {
      return 0;
    }
  };
  for (let i = 0; i < 20 && waiting() === 0; i++) {
    run("do", "fleet-view.go:project:local:BlockDemo");
    await sleep(1500);
    run("do", "fleet-view.go:decisions");
    await sleep(1500);
  }
  check(waiting() > 0, `the window counts ${waiting()} open decision(s)`);
  for (const [page, command] of [
    ["decisions", "fleet-view.go:decisions"],
    ["mailbox", "fleet-view.go:mailbox"],
    ["tasks", "fleet-view.tasks-page"],
  ] as const) {
    run("do", command);
    await sleep(5000);
    const file = join(out, `${page}.png`);
    let r = run("shot", file);
    if (page === "tasks") {
      // It says "Reading fleetctl…" until its programs have answered. The window cannot be asked for its text, but the
      // list makes a far bigger picture than the nearly empty Mailbox.
      const drawn = () =>
        statSync(file).size > 1.2 * statSync(join(out, "mailbox.png")).size;
      for (let i = 0; i < 20 && !drawn(); i++) {
        run("do", command);
        await sleep(3000);
        r = run("shot", file);
      }
      check(drawn(), "the Tasks page has drawn its list");
    }
    check(r.status === 0, `picture of ${page} ${r.stderr.trim()}`);
  }
  const errors = run("status").stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} finally {
  win?.close();
  await sleep(1000);
  core?.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed === 0 ? 0 : 1);
