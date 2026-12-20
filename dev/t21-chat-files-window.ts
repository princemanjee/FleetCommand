// Task P4.SS1.SH1.T21 proof: the real Herdr window, on a Herdr home, a private core and a fleet home of its own (the
// window and core in use are never reached), with this checkout's FleetView. A real screenshot is put on the clipboard
// (`screencapture -c`), pasted into the team chat (`chat-paste`, the code Ctrl+V runs), a file is attached
// (`chat-attach:<path>`, the code the paperclip and a drop run) and the message is sent (`chat-send:<text>`, Enter).
// It then prints the ledger line the First Mate reads, checks each path in it, prints the nudge the watcher would
// type into the First Mate's terminal, and saves window frames in <out>.
//   bun dev/t21-chat-files-window.ts <out folder>          (macOS)
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t21-shots");
mkdirSync(out, { recursive: true });
const root = mkdtempSync("/tmp/ft21-");
const fleetHome = `${root}/fh`;
const proj = `${root}/FleetDemo`;
process.env.FLEET_HOME = fleetHome;
mkdirSync(fleetHome, { recursive: true });
mkdirSync(proj, { recursive: true });

const { commission } = await import("../src/commission.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { readLedger, ledgerPath, appendEvent } = await import(
  "../src/ledger.ts"
);
const { chatNudgeText } = await import("../src/supervisor.ts");

spawnSync("git", ["init", "-q", proj]);
spawnSync("git", ["-C", proj, "commit", "-q", "--allow-empty", "-m", "start"]);
commission(proj);
await appendEvent(proj, {
  kind: "message.say",
  actor: "first-mate",
  data: {
    from: "first-mate",
    to: "admiral",
    text: "Ready when you are, Fleet Admiral.",
  },
});

const file = `${root}/release-notes.md`;
writeFileSync(
  file,
  "# Release notes\n\nThe team chat takes files and pasted pictures.\n",
);

const hc = spawnSync("sh", ["-c", "command -v hc"], {
  encoding: "utf8",
}).stdout.trim();
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync("/tmp/fh21-");
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (args: string[]) =>
  spawnSync(app, args, { env, encoding: "utf8", timeout: 30_000 });
const shot = (name: string) => {
  const f = `${out}/${name}.png`;
  run(["shot", f]);
  console.log(`frame: ${f}`);
};
// Task P10.SS1.SH1.T171: the window never shows on the owner's desktop (dev/proof-window.ts).
let win: ProofWindow | undefined;
try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    `${appHome}/shared.json`,
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t21-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(4000);
  run(["do", "fleet-view.go:project:FleetDemo@overview"]);
  await sleep(6000);
  // A real screenshot of this screen, on the clipboard, as Cmd+Shift+Ctrl+4 / Win+Shift+S would leave it.
  spawnSync("screencapture", ["-c", "-x"]);
  run(["do", "fleet-view.chat-paste"]);
  await sleep(4000); // each palette command is read by the next draw: one at a time
  run(["do", `fleet-view.chat-attach:${file}`]);
  await sleep(5000);
  shot("1-staged");
  run([
    "do",
    "fleet-view.chat-send:What do you make of this screen? The notes are attached too.",
  ]);
  await sleep(8000);
  shot("2-sent");
  const say = readLedger(ledgerPath(proj))
    .records.filter((r) => r.kind === "message.say")
    .at(-1);
  const text = String(say?.data?.text ?? "");
  console.log(
    `\nledger line (from ${say?.data?.from} to ${say?.data?.to}):\n${text}\n`,
  );
  for (const m of text.matchAll(
    /\[attached\] .+? \(\d[^)]*\): (.+?)(?= \[attached\] |$)/g,
  ))
    console.log(
      `${existsSync(m[1] as string) ? "present" : "MISSING"}: ${m[1]}`,
    );
  console.log(
    `\nnudge to the First Mate:\n${chatNudgeText({ dockName: "FleetDemo", dockPath: proj, agent: "first-mate", why: "lead", text })}`,
  );
  const st = run(["status"]).stdout;
  console.log(
    `\nwindow errors: ${JSON.stringify(JSON.parse(st || "{}").errors ?? [])}`,
  );
  const trace = `${fleetHome}/fleet-view-chat-trace.log`;
  if (existsSync(trace))
    console.log(
      `\ndraw trace:\n${spawnSync("tail", ["-5", trace], { encoding: "utf8" }).stdout}`,
    );
} finally {
  win?.close();
  core.stop();
  rmSync(appHome, { recursive: true, force: true });
  console.log(`scratch kept: ${root}`);
}
