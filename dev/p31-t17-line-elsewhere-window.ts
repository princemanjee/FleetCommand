// Task P31.SS1.SH1.T17 proof: the real Herdr window with this checkout's FleetView, hidden (dev/proof-window.ts), on a
// throwaway fleet with private cores, a Herdr home and a fleet home of its own. Nothing of the owner's is read or written; all
// names and words are made up. The window is machine B's (proof-two): only a Commander runs there. The stand-in First Mate and
// Orchestrator run in a second core, machine A (proof-one), which the first one reaches as another machine.
//
// The task's "try it" steps:
//   3. A line kept before the mend is in B's backup as the window starts: it is shown as not delivered, and never sent.
//   1. Approve is pressed in the chat of B's window: the line arrives at A, with the message it answers. So for the Orchestrator.
//   2. A is off: the window says at once that the line was not delivered.
//   bun dev/p31-t17-line-elsewhere-window.ts <out folder> [fleet-view | fleet-view-lcars]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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

const out = resolve(process.argv[2] ?? "p31-t17-shots");
const look = process.argv[3] ?? "fleet-view";
mkdirSync(out, { recursive: true });
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-p31t17-")));
const user = join(tree, "user");
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const got = join(tree, "got");
const repo = join(user, "FleetCommand");
for (const d of [user, home, appHome, got, repo])
  mkdirSync(d, { recursive: true });
process.env.HOME = user;
process.env.USERPROFILE = user;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");
const B = "proof-two";
const A = "proof-one";

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const cli = join(top, "src", "cli.ts");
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
  const r = spawnSync(process.execPath, [cli, ...args], {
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
{
  const file = join(home, "settings.json");
  const had = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { schema_version: 1 };
  writeFileSync(file, JSON.stringify({ ...had, fleet_name: B, name: B }));
  writeFileSync(join(home, "fleet.name"), `${B}\n`);
}
fc("plan", "init");
// Asked before the window opens: a new window's first read of the messages takes a while.
const WHO = ["first-mate", "orchestrator"];
const question = (who: string) =>
  `Do you approve the made-up landing of the ${who}?`;
for (const who of WHO) fc("say", "admiral", question(who), "--from", who);

const core = startCore(hc, home);
const away = startCore(hc, join(tree, "home-two"));
let awayOn = true;
const env: Record<string, string | undefined> = {
  ...core.env,
  HOME: user,
  USERPROFILE: user,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
  FLEET_HOME: home,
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
/** Starts a stand-in agent; what it is given goes to `<got>/<name>`. */
function agent(
  at: Record<string, string | undefined>,
  name: string,
  labels: Record<string, string>,
) {
  const cwd = join(user, labels["herdr.space"] ?? "x");
  mkdirSync(cwd, { recursive: true });
  const r = spawnSync(
    hc,
    [
      "run",
      "--cwd",
      cwd,
      "--bg",
      "--json",
      "--no-parent",
      "--name",
      name,
      ...Object.entries({ "fleet.class": "claude-code", ...labels }).flatMap(
        ([k, v]) => ["--label", `${k}=${v}`],
      ),
      "--",
      process.execPath,
      join(import.meta.dir, "p30-t96-fake-first-mate.ts"),
      join(got, name),
      join(tree, "end"),
    ],
    { env: at, encoding: "utf8", timeout: 60_000 },
  );
  if (r.status !== 0) throw new Error(`run ${name}: ${r.stderr}`);
}
const reads = (who: string) => {
  const f = join(got, who);
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
/** Waits with a frame asked for now and then: a hidden window draws only when asked. */
async function frames(ms: number) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
    run(["shot", join(tree, "frame.png")]);
}
/** Goes on as soon as `f` holds; one that never does is a failure. Resolves to how long it took (ms). */
async function until(f: () => boolean, what: string, ms = 12_000) {
  const from = Date.now();
  for (; !f(); await frames(300))
    if (Date.now() - from > ms) {
      check(false, what);
      return Number.POSITIVE_INFINITY;
    }
  check(true, `${what} (${((Date.now() - from) / 1000).toFixed(1)} s)`);
  return Date.now() - from;
}
const kept = join(appHome, "mods/fleet-view/.gen/owner-inputs");
/** What the window's backup says of the lines: its inputs and receipts, as text. */
const backup = () =>
  existsSync(kept)
    ? readdirSync(kept)
        .filter((n) => n.endsWith(".jsonl"))
        .map((n) => readFileSync(join(kept, n), "utf8"))
        .join("\n")
    : "";
/** Why the line with these words was refused, from the backup; null while it was not. */
const refusal = (words: string) => {
  const rows = [
    ...new Set(
      backup()
        .split("\n")
        .filter((l) => l.trim()),
    ),
  ].map((l) => JSON.parse(l));
  const ids = rows.filter((r) => r.text === words).map((r) => r.id);
  const r = rows.find(
    (x) => x.step === "superseded" && ids.includes(x.receipt),
  );
  return r ? String(r.err) : null;
};

let pressed = 0;
/** Presses a control of the chat by name, waiting for it to be drawn. */
async function press(name: string) {
  const file = join(appHome, "mods/fleet-view/.gen/window-press.json");
  let said = "no answer";
  for (const end = Date.now() + 40_000; Date.now() < end; ) {
    const tag = `t17-${++pressed}`;
    doIt(
      `fleet-view.words:press:${JSON.stringify({ part: "chat", name, tag })}`,
    );
    await frames(1000);
    try {
      const a = JSON.parse(readFileSync(file, "utf8"));
      if (a.tag === tag && a.error === undefined)
        return check(true, `${name} was pressed`);
      said = a.error ?? said;
    } catch {}
  }
  shot(`failed-${name}`);
  check(false, `${name} was pressed (${said})`);
}

const OLD = "Approved, the made-up line of before";
let win: ProofWindow | undefined;
try {
  for (const who of ["first-mate", "orchestrator"])
    agent(away.env, who, {
      "herdr.space": "fleet-hq",
      "herdr.tab": who,
      "fleet.role": who,
    });
  agent(core.env, "cmd-p1", {
    "herdr.space": "FleetCommand",
    "herdr.tab": "cmd-p1",
    "fleet.role": "commander",
  });
  const keep = ["HOME", "XDG_STATE_HOME", "HC_SESSION", "PATH"]
    .map((k) => `${k}='${away.env[k]}'`)
    .join(" ");
  const m = spawnSync(
    hc,
    [
      "machine",
      "add",
      "--via",
      `env ${keep} sh -c`,
      "--name",
      A,
      "--session",
      away.env.HC_SESSION as string,
      "--json",
    ],
    { env: core.env, encoding: "utf8", timeout: 60_000 },
  );
  if (m.status !== 0) throw new Error(`second machine: ${m.stderr}`);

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
  // The line of before, as the window of before kept it: for a First Mate of this machine, which has none.
  mkdirSync(kept, { recursive: true });
  const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const part = `${at.slice(0, 10)}.jsonl`;
  writeFileSync(
    join(kept, part),
    `${JSON.stringify({ v: 1, id: "oi-made-up-before", at, kind: "first-mate", where: null, to: "first-mate", machine: null, text: OLD, act: { type: "first-mate", context: "[Screen: page dashboard]" } })}\n`,
  );
  writeFileSync(join(kept, "parts.txt"), `${part}\n`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      layout: look,
      // Lets this window's controls be pressed by name (mods/fleet-view/press.js), as the window check does.
      "mp.windowCheck": true,
      // The conversation as the window of 30 Dec had kept it: with a First Mate of no named machine.
      "mp.fmTalk": {
        address: null,
        name: "first-mate",
        machine: null,
        label: "First Mate",
        at: 1,
      },
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1200] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p31t17-${process.pid}`,
    log: join(tree, "window.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(500);
  }
  doIt("layout.switch", "--name", look);

  note("---- 3. a line kept before the mend");
  await until(
    () => refusal(OLD) !== null,
    "the line of before is marked as not delivered",
  );
  note(`     why: ${refusal(OLD)}`);
  doIt("fleet-view.chat-full");
  await frames(3000);
  shot("1-line-of-before");

  // A question's place in the chat is in the name of its Approve: the line of before is 0, the two questions 1 and 2.
  for (const [i, who] of WHO.entries()) {
    note(`---- 1. Approve for the ${who}, who runs on machine A`);
    const words = question(who);
    await press(`mp-c-qa-${i + 1}`);
    await until(
      () => reads(who).includes("Approved"),
      `the line arrived at the ${who} on machine A`,
    );
    check(
      reads(who).includes(words),
      `it came with the message it answers: ${reads(who).split("\n").slice(0, 2).join(" / ")}`,
    );
    await frames(3000);
    shot(`3-${who}-approved`);
  }

  note("---- 2. machine A is off");
  away.stop();
  awayOn = false;
  await frames(8000);
  await press("mp-chat-to-first-mate");
  doIt("fleet-view.chat-send:words while machine A is off");
  const took = await until(
    () => refusal("words while machine A is off") !== null,
    "the window says that the line was not delivered",
  );
  check(took < 10_000, "it says so at once (under 10 s)");
  note(`     why: ${refusal("words while machine A is off")}`);
  await frames(2000);
  shot("4-machine-a-off");
  check(
    !reads("first-mate").includes(OLD) &&
      !reads("first-mate").includes("machine A is off"),
    "neither the line of before nor this one was ever typed",
  );
} catch (e) {
  check(
    false,
    `the proof ran to its end (${String((e as Error)?.message ?? e)})`,
  );
} finally {
  win?.close();
  core.stop();
  if (awayOn) away.stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, `checks-${look}.txt`), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
