// Task P10.SS1.SH1.T164: the try-it in the real Herdr window, with a Herdr home, a private core and a fleet home of
// its own (never the owner's). A line goes through the chat's First Mate pill to a stand-in First Mate
// (dev/t164-fake-first-mate.ts) that answers with 3,000 characters across a Stop-hook continuation and runs the real
// Stop hook as Claude Code would. The run log lists the ledger's chat messages and checks the whole answer is there
// once; frames show the conversation before and after the window is started again.
//
//   bun dev/t164-chat-window.ts <out> [--mod <fleet-view folder>] [--say <text>]
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
const out = resolve(args[0] ?? "t164-shots");
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ft164-"));
const fleetHome = join(root, "fh");
mkdirSync(fleetHome, { recursive: true });
process.env.FLEET_HOME = fleetHome;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { registerSpacedock } = await import("../src/fleet-home.ts");
const { commission } = await import("../src/commission.ts");
const { withClient } = await import("../src/sector.ts");

const repo = join(root, "FleetCommand");
mkdirSync(repo, { recursive: true });
spawnSync("git", ["init", "-q", repo]);
await commission(repo, { allowNested: true });
const ledger = join(repo, ".fleet", "ledger", "events.jsonl");

const hc = spawnSync("sh", ["-c", "command -v hc"], {
  encoding: "utf8",
}).stdout.trim();
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh164-"));
const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  say(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const messages = () => {
  try {
    return readFileSync(ledger, "utf8")
      .split("\n")
      .filter((l) => l.includes('"message.say"'))
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
// Task P10.SS1.SH1.T171: the window never shows on the owner's desktop (dev/proof-window.ts).
let win: ProofWindow | undefined;
const openWindow = async () => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t164-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(6000);
  run(["do", "fleet-view.go:project:FleetCommand@overview"]);
  await sleep(20000);
};
const closeWindow = async () => {
  win?.close();
  win = undefined;
  await sleep(2000);
};
const LONG = Array.from(
  { length: 30 },
  (_, i) =>
    `Item ${i + 1}: the berth for task T${100 + i} is working and its last report came in on time.`,
)
  .join("\n\n")
  .padEnd(3000, " more.");
let failed = false;
try {
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: repo },
  } as Parameters<typeof registerSpacedock>[0]);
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
    say(`FleetView from ${mod}`);
  }
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1300] }),
  );
  await withClient(
    { out: say, err: say },
    false,
    async (client) => {
      await client.call("terminal.run", {
        argv: [
          "/usr/bin/env",
          `FLEET_HOME=${fleetHome}`,
          process.execPath,
          resolve(import.meta.dir, "t164-fake-first-mate.ts"),
        ],
        name: "first-mate",
        labels: { "fleet.role": "first-mate" },
        no_parent: true,
      });
      return 0;
    },
    "terminal.run",
  );
  await openWindow();
  const text = flag("say") ?? "I Need A status update.";
  run(["do", `fleet-view.first-mate-say:${text}`]);
  for (const n of [1, 2, 3]) {
    await sleep(8000);
    shot(`1-first-mate-pill-after-${n * 8}s`);
  }
  await sleep(10000);
  const all = messages();
  say(`chat messages in the ledger: ${all.length}`);
  for (const m of all)
    say(
      `  ${m.ts} ${m.data?.from} -> ${m.data?.to} [${m.data?.delivered ?? ""}] thread ${String(m.data?.thread ?? m.id).slice(0, 8)} ${String(m.data?.text).slice(0, 70)}… (${String(m.data?.text).length} chars)`,
    );
  const owner = all.find((m) => m.data?.from === "ty");
  const answers = all.filter((m) => m.data?.from === "first-mate");
  const whole =
    answers.map((m) => m.data?.text).join(" ") ===
    LONG.replace(/\s+/g, " ").trim();
  const inThread =
    owner !== undefined &&
    answers.every((m) => (m.data?.thread ?? m.id) === owner.id);
  say(`owner's line kept: ${owner !== undefined}`);
  say(
    `answer whole, once: ${whole} (${answers.length} ledger lines, ${answers.map((m) => m.data?.text).join(" ").length} chars)`,
  );
  say(`answer in the thread of the line: ${inThread}`);
  failed = !(owner && whole && inThread);
  await closeWindow();
  await openWindow();
  run(["do", "fleet-view.chat-pick:first-mate"]);
  await sleep(6000);
  shot("2-after-window-restart");
  say(`ledger unchanged by the restart: ${messages().length === all.length}`);
  say(
    `hook log: ${spawnSync("sh", ["-c", `cat ${tmpdir()}/ft164-fm-*/hook.log 2>/dev/null | tail -8`], { encoding: "utf8" }).stdout}`,
  );
} finally {
  await closeWindow();
  core.stop();
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
say(failed ? "T164 try-it: FAILED" : "T164 try-it: passed");
process.exit(failed ? 1 : 0);
