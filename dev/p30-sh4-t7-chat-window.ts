// Task P30.SS2.SH4.T7 proof: the chat used as the owner uses it, in the real Herdr window, hidden (dev/proof-window.ts),
// with real clicks and keys posted to that window alone (dev/hidden-input.ps1, Windows). A private herdr-core, a Herdr home
// and a fleet home of its own, a made-up project, a made-up machine name; nothing of the owner's is read or written.
//   bun dev/p30-sh4-t7-chat-window.ts <out folder> <steps folder> [fleet-view | fleet-view-lcars]
// It opens the window, then runs each <steps folder>/<n>.steps in turn (n from 1) and writes what came of it to <n>.done,
// until a line says `end` or six minutes pass with nothing to do. A line is one step:
//   do <command>       a command of the app, as `herdr-app do` takes it
//   shot <name>        the window's frame, to <out>/<name>.png
//   wait <ms>          with a frame asked for meanwhile: a window nobody sees draws only when asked
//   shared <key>       what the window saved under that key
//   says               the ledger's messages, one line each
//   inputs             the owner's kept inputs (fleetctl owner-inputs)
//   hand <who> <text>  typed into that agent's own terminal, as the owner types there (first-mate, orchestrator)
//   answer <who> <file>      that agent's next answer is what stands in <steps folder>/<file> (task P30.SS2.SH4.T10)
//   say <from> <to> <text>   a line one agent writes to another
//   screen <who>       what stands in that agent's terminal
//   tab <who>         that agent's terminal on show
//   restart            the window closed and opened again; the agents keep running
//   expect <text>      a ledger message with these words is there exactly once
//   anything else      goes to the mouse and keyboard: click, wheel, key, type
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

if (process.platform !== "win32")
  throw new Error("its mouse and keyboard are the Windows ones");
const out = resolve(process.argv[2] ?? "p30-sh4-t7-shots");
const steps = resolve(process.argv[3] ?? join(out, "steps"));
const look = process.argv[4] ?? "fleet-view-lcars";
mkdirSync(out, { recursive: true });
mkdirSync(steps, { recursive: true });

const top = resolve(import.meta.dir, "..");
const cli = join(top, "src", "cli.ts");
const tree = mkdtempSync(join(tmpdir(), "fc-p30t7-"));
const user = join(tree, "user");
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const repo = join(user, "FleetCommand");
const other = join(user, "Harbour");
const bin = join(tree, "bin");
const input = join(tree, "input");
for (const d of [user, home, appHome, repo, other, bin, input])
  mkdirSync(d, { recursive: true });
// No picture shows this computer's name or the owner's home folder.
const MACHINE = "proof-pc";
process.env.USERPROFILE = user;
process.env.HOME = user;
for (const k of [
  "COMPUTERNAME",
  "_CLUSTER_NETWORK_NAME_",
  "_CLUSTER_NETWORK_HOSTNAME_",
  "_CLUSTER_NETWORK_FQDN_",
])
  process.env[k] = MACHINE;
process.env.FLEET_HOME = home;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");
// `fleetctl` in a hook is this checkout's.
writeFileSync(
  join(bin, "fleetctl.cmd"),
  `@"${process.execPath}" "${cli}" %*\r\n`,
);

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { prepareOrchestratorFolder } = await import("../src/orchestrator.ts");
const { installFirstMateHook } = await import("../src/hq.ts");
const { ledgerPath, makeRecord, readLedger } = await import("../src/ledger.ts");
const { chatFromLedger, chatLogPath } = await import("../src/chat-log.ts");
const hc = spawnSync("where", ["hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const t0 = Date.now();
const note = (l: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`);
const fc = (args: string[], cwd = repo) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env },
  });
  return `${r.stdout}${r.stderr}`.trim();
};
for (const dir of [repo, other]) {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync(
    "git",
    [
      "remote",
      "add",
      "origin",
      `https://example.invalid/${dir === repo ? "FleetCommand" : "Harbour"}.git`,
    ],
    { cwd: dir },
  );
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
  note(fc(["commission", "."], dir).split("\n").pop() ?? "");
}
{
  const file = join(home, "settings.json");
  const had = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { schema_version: 1 };
  // With no log named, the Dashboard reads the one on this computer: its figures are the owner's, not made up.
  const failures = join(tree, "failures.md");
  writeFileSync(failures, "# Failures\n");
  writeFileSync(
    file,
    JSON.stringify(
      { ...had, fleet_name: MACHINE, name: MACHINE, failure_log: failures },
      null,
      2,
    ),
  );
  writeFileSync(join(home, "fleet.name"), `${MACHINE}\n`);
}
for (const a of [
  ["init"],
  ["add", "--level", "epic", "--title", "Harbour lights"],
  ["add", "--level", "feature", "--parent", "P1", "--title", "Signals"],
  ["add", "--level", "sprint", "--parent", "P1.SS1", "--title", "First pier"],
  [
    "add",
    "--level",
    "task",
    "--parent",
    "P1.SS1.SH1",
    "--title",
    "Draw the pier",
  ],
])
  fc(["plan", ...a]);
// The conversation he has had: his lines, the First Mate's answers, what the First Mate and the Orchestrator said to
// each other, the Orchestrator's words to him, and an agent's report.
// Written in one go: a program for each line took minutes.
{
  const talk: [string, string, string][] = [];
  for (let i = 1; i <= 45; i++)
    talk.push(
      ["ty", "first-mate", `Made-up question ${i}: is pier ${i} lit?`],
      [
        "first-mate",
        "admiral",
        `Made-up answer ${i}: pier ${i} is lit, Fleet Admiral.`,
      ],
    );
  talk.push(
    [
      "orchestrator",
      "first-mate",
      "Order: light the east quay before the west one.",
    ],
    [
      "first-mate",
      "orchestrator",
      "Report: the east quay is lit, the west one is next.",
    ],
    [
      "orchestrator",
      "admiral",
      "The Orchestrator's own words to you: both quays are on the list for tonight.",
    ],
    ["first-mate", "orchestrator", "Report: the west quay is lit too."],
    [
      "cmd-P1.SS1.SH1.T1",
      "first-mate",
      "An agent's report: the pier is drawn.",
    ],
  );
  const file = ledgerPath(repo);
  const had = existsSync(file) ? readFileSync(file, "utf8") : "";
  const text =
    had +
    talk
      .map(([from, to, words], i) =>
        JSON.stringify({
          ...makeRecord({
            kind: "message.say",
            actor: from,
            data: { from, to, text: words, delivered: "terminal" },
          }),
          ts: new Date(Date.now() - (talk.length - i) * 60_000).toISOString(),
        }),
      )
      .join("\n") +
    "\n";
  writeFileSync(file, text);
  writeFileSync(chatLogPath(file), chatFromLedger(text));
}

const core = startCore(hc, home);
const env = {
  ...core.env,
  USERPROFILE: user,
  HOME: user,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
} as Record<string, string | undefined>;
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const hcRun = (a: string[]) =>
  spawnSync(hc, a, {
    env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
const address: Record<string, string> = {};
function agent(name: string, role: string) {
  const cwd = join(user, role);
  mkdirSync(cwd, { recursive: true });
  if (role === "orchestrator") prepareOrchestratorFolder(cwd);
  else installFirstMateHook(cwd);
  const r = hcRun([
    "run",
    "--cwd",
    cwd,
    "--bg",
    "--json",
    "--no-parent",
    "--name",
    name,
    "--label",
    `fleet.role=${role}`,
    "--label",
    "fleet.class=claude-code",
    "--label",
    "herdr.space=fleet-hq",
    "--label",
    `herdr.tab=${role}`,
    "--",
    process.execPath,
    join(import.meta.dir, "p30-sh4-t7-fake-agent.ts"),
    role,
    join(cwd, "transcript.jsonl"),
    home,
    bin,
  ]);
  if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}${r.stdout}`);
  address[role] = String(JSON.parse(r.stdout).address);
}

let win: ProofWindow | undefined;
let opened = 0;
let asked = 0;
/** Lines for the mouse and the keyboard, given to the program that stands on the hidden desktop. */
async function hand(lines: string[]) {
  const n = ++asked;
  const folder = join(input, String(opened));
  writeFileSync(join(folder, `${n}.in`), lines.join("\n"));
  for (let i = 0; !existsSync(join(folder, `${n}.out`)); i++) {
    if (i > 300) return "no answer from the mouse";
    await sleep(100);
  }
  await sleep(50);
  return readFileSync(join(folder, `${n}.out`), "utf8").trim();
}
async function openWindow() {
  const desktop = `fc-proof-p30t7-${process.pid}-${++opened}`;
  asked = 0;
  win = openProofWindow({ app, env, appHome, name: desktop, show: false });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 360) throw new Error("no window");
    await sleep(500);
  }
  if (opened === 1) {
    run(["do", "layout.switch", "--name", look]);
    // The owner's window is 4096x2112 at 150%.
    for (let i = 0; i < 8; i++) {
      const z = Number(JSON.parse(run(["status"]).stdout || "{}").zoom);
      if (!(z < 1.45)) break;
      run(["do", "app.zoom_in"]);
      await sleep(300);
    }
    note(`zoom ${JSON.parse(run(["status"]).stdout || "{}").zoom}`);
  }
  const folder = join(input, String(opened));
  mkdirSync(folder, { recursive: true });
  note("the window answers");
  // Its output is not read: the helper holds on to it for as long as it runs, and a wait for its end would never be over.
  Bun.spawn(
    [
      "pwsh",
      "-NoProfile",
      "-File",
      join(import.meta.dir, "hidden-desktop.ps1"),
      "start",
      desktop,
      "pwsh",
      "-NoProfile",
      "-File",
      join(import.meta.dir, "hidden-input.ps1"),
      String(win.pid),
      folder,
    ],
    { env, windowsHide: true, stdio: ["ignore", "ignore", "ignore"] },
  );
  await frames(9000);
}
async function closeWindow() {
  if (!win) return;
  await hand(["quit"]).catch(() => "");
  win.close();
  win = undefined;
  await sleep(2500);
}
/** Waits with a frame asked for now and then. */
async function frames(ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    run(["shot", join(tree, "frame.png")]);
    await sleep(Math.min(700, Math.max(0, until - Date.now())));
  }
}
const says = () =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === "message.say");
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};

async function step(line: string): Promise<string> {
  const [op, ...r] = line.split(" ");
  const rest = r.join(" ");
  if (op === "do") {
    const d = run([
      "do",
      ...(rest.startsWith("agent.focus ") ? rest.split(" ") : [rest]),
    ]);
    return d.status === 0 ? "ok" : `${d.stderr}${d.stdout}`.trim();
  }
  if (op === "shot") {
    run(["shot", join(tree, "frame.png")]);
    await sleep(500);
    const d = run(["shot", join(out, `${rest}.png`)]);
    return d.status === 0 ? "ok" : d.stderr;
  }
  if (op === "wait") return frames(Number(rest)).then(() => "ok");
  if (op === "shared") return JSON.stringify(sharedOf(rest));
  if (op === "says")
    return says()
      .slice(-Number(rest || 20))
      .map(
        (x) =>
          `${x.id.slice(0, 8)} <${String(x.data?.thread ?? "").slice(0, 8)}> ${x.data?.from} -> ${x.data?.to}: ${x.data?.text}${x.data?.input ? ` [${x.data.input}]` : ""}`,
      )
      .join("\n");
  if (op === "expect") {
    const n = says().filter((x) => String(x.data?.text).includes(rest)).length;
    return `${n === 1 ? "PASS" : "FAIL"} ${n} time(s) in the ledger`;
  }
  if (op === "inputs") return fc(["owner-inputs"]);
  if (op === "hand") {
    const d = hcRun([
      "send",
      address[r[0] as string] as string,
      r.slice(1).join(" "),
    ]);
    return d.status === 0 ? "typed" : d.stderr;
  }
  if (op === "answer") {
    writeFileSync(
      join(user, r[0] as string, "next-answer.md"),
      readFileSync(join(steps, r[1] as string)),
    );
    return "ready";
  }
  if (op === "say")
    return fc([
      "say",
      r[1] as string,
      r.slice(2).join(" "),
      "--from",
      r[0] as string,
    ]);
  if (op === "screen")
    return hcRun(["read", address[rest] as string]).stdout.trimEnd();
  if (op === "tab") {
    const d = run(["do", "agent.focus", "--terminal", address[rest] as string]);
    run(["do", "layout.select", "--id", "mp-terms"]);
    return `${d.status === 0 ? "ok" : d.stderr} center ${sharedOf("mp.center")}`;
  }
  if (op === "restart") {
    await closeWindow();
    await openWindow();
    return "ok";
  }
  return hand([line]);
}

try {
  agent("first-mate", "first-mate");
  agent("orchestrator", "orchestrator");
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished", layout: look }),
  );
  const [w, h] = (process.env.T7_SIZE ?? "4096x2112").split("x").map(Number);
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, w, h] }),
  );
  // The layouts follow the system's light or dark; the owner's window is dark, so the theme is named.
  for (const f of ["fleet-view-lcars.json", "fleet-view.json"]) {
    const file = join(appHome, "layouts", f);
    const layout = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({ ...layout, theme: "hyper-view-dark" }),
    );
  }
  await openWindow();
  note(`open; steps are read from ${steps}`);
  let idle = Date.now();
  for (let n = 1, over = false; !over; ) {
    const file = join(steps, `${n}.steps`);
    if (!existsSync(file)) {
      if (Date.now() - idle > 6 * 60_000) break;
      await sleep(300);
      continue;
    }
    await sleep(100);
    const done: string[] = [];
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (line.trim() === "end") {
        over = true;
        break;
      }
      const r = await step(line).catch((e) => `FAILED ${e}`);
      done.push(`${line}\n  ${r.replaceAll("\n", "\n  ")}`);
      note(done.at(-1) as string);
    }
    writeFileSync(join(steps, `${n}.done`), done.join("\n"));
    idle = Date.now();
    n++;
  }
} finally {
  await closeWindow().catch(() => {});
  core.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
