// Task P30.SS1.SH1.T91 proof: the First Mate's own space in the real Herdr window, never on the owner's screen
// (dev/proof-window.ts), with a Herdr home, a private core and a fleet home of its own. FleetCommand is a throwaway
// copy with a filled ledger; a stand-in First Mate (dev/p30-t91-fake-first-mate.ts) runs in the space fleet-hq.
//
//   bun dev/p30-t91-first-mate-space-window.ts [.fleet/shots/P30.SS1.SH1.T91] [--mod <fleet-view folder>]
//
// In both looks (fleet-view, fleet-view-lcars): the First Mate's space open, no project open, a line typed there with
// its answer, and the same after the window is started again. The run log lists what the window wrote to the ledger.
// --mod draws with another FleetView (main's, to see the window before the fix).
import { spawnSync } from "node:child_process";
import {
  cpSync,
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
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(
  args[0] && !args[0].startsWith("--")
    ? args[0]
    : ".fleet/shots/P30.SS1.SH1.T91",
);
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "ft91-")));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { registerSpacedock } = await import("../src/fleet-home.ts");
const { commission } = await import("../src/commission.ts");
const { withClient } = await import("../src/sector.ts");
const { say: sayLine } = await import("../src/mailbox.ts");
const { ledgerPath } = await import("../src/ledger.ts");
const { holdPermission } = await import("../src/permission.ts");
const { planPath } = await import("../src/plan-store.ts");

const SPACE = "herdr-fleet-hq";
const LOOKS = ["fleet-view", "fleet-view-lcars"];

const repo = join(root, "FleetCommand");
mkdirSync(repo, { recursive: true });
spawnSync("git", ["init", "-q", repo]);
await commission(repo);
const ledger = ledgerPath(repo);

const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = realpathSync(mkdtempSync(join(tmpdir(), "fh91-")));
const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const log: string[] = [];
const t0 = Date.now();
const note = (l: string) => {
  const s = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`;
  log.push(s);
  console.log(s);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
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
  note(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const messages = () =>
  readFileSync(ledger, "utf8")
    .split("\n")
    .filter((l) => l.includes('"message.say"'))
    .map((l) => JSON.parse(l));

let win: ProofWindow | undefined;
let opened = 0;
const openWindow = async (look: string) => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t91-${process.pid}-${++opened}`,
    show: showWindowFlag(),
  });
  note(`window ${win.how}${win.pid ? ` pid ${win.pid}` : ""}, look ${look}`);
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", look]);
  // A window's first reads take a while on a busy machine (the pictures of 25 Dec: 20 seconds after its start the first
  // window still said "reading" everywhere).
  await sleep(22000);
};
const closeWindow = async () => {
  win?.close();
  win = undefined;
  await sleep(3000);
};
const openSpace = async () => {
  run(["do", `fleet-view.go:project:${SPACE}@overview`]);
  await sleep(12000);
};

try {
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: repo },
  } as Parameters<typeof registerSpacedock>[0]);
  // A filled ledger: the owner's lines, the First Mate's, and a Commander's (never in the main chat).
  for (let i = 1; i <= 6; i++) {
    await sayLine(
      repo,
      "ty",
      "first-mate",
      `Proof question ${i}: what is running?`,
    );
    await sayLine(
      repo,
      "first-mate",
      "admiral",
      `Proof answer ${i}: three agents are working, Fleet Admiral.`,
    );
  }
  await sayLine(
    repo,
    "cmd-P1.SS1.SH1.T1",
    "first-mate",
    "A Commander's line: it belongs in that Commander's own box.",
  );
  // The Decisions page with only a permission prompt open: a plan with one Task, and a prompt held on it.
  const TASK = "P1.SS1.SH1.T1";
  const item = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  writeFileSync(
    planPath(repo),
    `${JSON.stringify(
      {
        title: "Proof",
        project: "FleetCommand",
        labels: {
          epic: "Planet",
          feature: "Space Station",
          sprint: "Ship",
          task: "Task",
          item: "Target",
        },
        items: [
          item("P1", "epic", null),
          item("P1.SS1", "feature", "P1"),
          item("P1.SS1.SH1", "sprint", "P1.SS1"),
          {
            ...item(TASK, "task", "P1.SS1.SH1"),
            title: "Proof task",
            ref: 1,
            after: [],
            priority: "normal",
          },
        ],
      },
      null,
      1,
    )}\n`,
  );
  await holdPermission(
    repo,
    {
      origin: TASK,
      prompt: "A proof agent asks permission: Bash: ls",
      reasons: "Requested by a proof agent on the proof task.",
      source: `proof:t91-${process.pid}`,
      expiryMin: 600,
    },
    { home: fleetHome },
  );
  const before = messages();
  note(`the copy's ledger holds ${before.length} chat messages`);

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
  const mod = flag("mod");
  if (mod) {
    rmSync(join(appHome, "mods", "fleet-view"), {
      recursive: true,
      force: true,
    });
    cpSync(mod, join(appHome, "mods", "fleet-view"), { recursive: true });
    note(`FleetView from ${mod}`);
  }
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1300] }),
  );
  // A line typed in the First Mate's space before the fix: only the owner-input backup holds it.
  const inputs = join(appHome, "mods", "fleet-view", ".gen", "owner-inputs");
  mkdirSync(inputs, { recursive: true });
  const at = new Date();
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  const typedId = `oi-proof-t91-${process.pid}`;
  writeFileSync(join(inputs, "parts.txt"), `${day}.jsonl\n`);
  writeFileSync(
    join(inputs, `${day}.jsonl`),
    `${JSON.stringify({ v: 1, id: typedId, at: at.toISOString(), kind: "terminal", where: SPACE, to: "first-mate", text: "Proof: a line typed in this space before the fix.", proof: true })}\n${JSON.stringify({ v: 1, receipt: typedId, step: "delivered", at: at.toISOString() })}\n`,
  );

  // The stand-in First Mate, in the space and tab `fleetctl hq` gives it.
  await withClient(
    { out: note, err: note },
    false,
    async (client) => {
      await client.call("terminal.run", {
        argv: [
          process.execPath,
          resolve(import.meta.dir, "p30-t91-fake-first-mate.ts"),
        ],
        name: "first-mate",
        labels: {
          "fleet.role": "first-mate",
          "herdr.space": "fleet-hq",
          "herdr.tab": "first-mate",
        },
        no_parent: true,
      });
      return 0;
    },
    "terminal.run",
  );

  for (const [n, look] of LOOKS.entries()) {
    const tag = `${n + 1}-${look}`;
    const text = `Proof line typed in the First Mate's space (${look}).`;
    // Each look starts as a window that has never had a project open (the dashboard hides the chat column, so the page
    // of templates is shown: it belongs to no project and keeps the chat open).
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({ "frame.welcomed": "finished" }),
    );
    await openWindow(look);
    run(["do", "fleet-view.go:templates"]);
    await sleep(8000);
    shot(`${tag}-01-no-project`);
    await closeWindow();
    await openWindow(look);
    // Nothing is opened after a restart before the first picture: it shows the window as it came back.
    shot(`${tag}-02-restart-as-it-came-back`);
    run(["do", "fleet-view.go:templates"]);
    await sleep(8000);
    shot(`${tag}-03-no-project-after-restart`);
    // Try it 1 and 2: the First Mate's space open, its chat shows the First Mate's last messages.
    await openSpace();
    shot(`${tag}-04-space-open`);
    // Its agent page: the same conversation.
    run(["do", `fleet-view.go-agent:${SPACE}|first-mate`]);
    await sleep(8000);
    shot(`${tag}-05-space-agent-page`);
    // FleetCommand itself: the same list.
    run(["do", "fleet-view.go:project:FleetCommand@overview"]);
    await sleep(12000);
    shot(`${tag}-06-fleetcommand`);
    // The Decisions page with only a permission prompt open.
    run(["do", "fleet-view.go:decisions"]);
    await sleep(12000);
    shot(`${tag}-07-decisions-only-a-prompt`);
    await openSpace();
    // Try it 3: the window is started again.
    await closeWindow();
    await openWindow(look);
    shot(`${tag}-08-space-after-restart-as-it-came-back`);
    await openSpace();
    shot(`${tag}-09-space-after-restart`);
    // Try it 4: a line typed there, and its answer.
    const had = messages().length;
    run(["do", `fleet-view.first-mate-say:${text}`]);
    await sleep(25000);
    shot(`${tag}-10-line-and-answer`);
    // What the stand-in's terminal shows: the answer that only went there.
    const ls = spawnSync(hc, ["ls", "--all", "--json"], {
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    const address = /"address"\s*:\s*"([^"]+)"/.exec(ls.stdout ?? "")?.[1];
    if (address) {
      const rd = spawnSync(hc, ["read", "--json", "--lines", "40", address], {
        env,
        encoding: "utf8",
        windowsHide: true,
      });
      let text = rd.stdout ?? "";
      try {
        text = JSON.parse(text).text ?? text;
      } catch {}
      note(`the First Mate's terminal (${address}) shows:`);
      for (const l of String(text).split(/\r?\n/).slice(-14)) note(`  | ${l}`);
    } else note(`no terminal found in the core: ${ls.stderr}`);
    const wrote = messages().slice(had);
    for (const m of wrote)
      note(`  ledger: ${m.data?.from} -> ${m.data?.to}: ${m.data?.text}`);
    check(
      wrote.some((m) => m.data?.from === "ty" && m.data?.text === text),
      `${look}: the typed line is in FleetCommand's ledger`,
    );
    check(
      wrote.some((m) => m.data?.from === "first-mate"),
      `${look}: the First Mate's answer is in FleetCommand's ledger`,
    );
    await closeWindow();
    await openWindow(look);
    shot(`${tag}-11-line-and-answer-after-restart-as-it-came-back`);
    run(["do", `fleet-view.go-agent:${SPACE}|first-mate`]);
    await sleep(8000);
    shot(`${tag}-12-agent-page-after-restart`);
    run(["do", "fleet-view.go:project:FleetCommand@overview"]);
    await sleep(12000);
    shot(`${tag}-13-fleetcommand-after-restart`);
    // What the chat itself logged at its first draws in these windows.
    try {
      cpSync(
        join(appHome, "mods", "fleet-view", ".gen", "chat-first.log"),
        join(out, `${tag}-chat-first-log.txt`),
      );
    } catch {}
    await closeWindow();
  }
} finally {
  await closeWindow();
  core.stop();
  note(failed ? `${failed} check(s) FAILED` : "every check passed");
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
