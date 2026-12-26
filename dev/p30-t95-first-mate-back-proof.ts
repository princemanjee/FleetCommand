// Proof of task P30.SS1.SH1.T95 with a real Claude Code, a real watcher, a private herdr-core, a throwaway fleet home and the
// real window, hidden:
//
//   bun dev/p30-t95-first-mate-back-proof.ts <out folder> [--no-window]
//
//   1. A First Mate (Claude Code, haiku) is given a code word. A watcher runs in the core's own terminal.
//   2. The core and everything in it are ended at once, as on 25 Dec 2026, and the core is started again: a shell is where
//      the First Mate was.
//   3. Only what the account's timer runs is run: `fleetctl watch --ensure`. The First Mate is back in the same conversation,
//      without a hand: one terminal, in its place in the window, with a turn of its own, and it still knows the code word.
//   4. The window says that it stopped and is back (a picture in the out folder).
// The owner's core, watcher, window and First Mate are never touched. About a minute.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  agentMissingHere,
  agentState,
  findShipClass,
  launchAgent,
} from "../src/adapters.ts";
import { readMateRecord } from "../src/first-mate-back.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { firstMateLabels } from "../src/hq.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { processAlive, processTreeEnd } from "../src/proc.ts";
import { runningWatcher, watcherPaths } from "../src/watcher.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t95-shots");
const withWindow = !process.argv.includes("--no-window");
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
});
const app = findHerdrApp({ includeDefault: true });
if (hc === undefined) throw new Error("hc must be on PATH");
if (withWindow && app === undefined)
  throw new Error("herdr-app must be on this machine (or give --no-window)");

const src = resolve(import.meta.dir, "..", "src");
const work = realpathSync.native(mkdtempSync(join(tmpdir(), "fc-t95-")));
const home = join(work, "fleet");
const mateDir = join(home, "first-mate");
const appHome = join(work, "herdr");
mkdirSync(mateDir, { recursive: true });
process.env.FLEETCTL_NO_ALERTS = "1";
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

const t0 = Date.now();
const log: string[] = [];
const say = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(log.at(-1));
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  say(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const core = startCore(hc, home);
const env = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  ...(app === undefined ? {} : { HERDR_APP_PATH: app }),
};
const call = (program: string, args: string[]) => {
  const r = spawnSync(program, args, {
    env,
    cwd: work,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const fleetctl = (...args: string[]) =>
  say(
    `$ fleetctl ${args.join(" ")}: ${call(process.execPath, [join(src, "cli.ts"), ...args]).text}`,
  );
async function withCore<T>(work: (c: HcClient) => Promise<T>): Promise<T> {
  const session = await connectHc({ env: core.env, timeoutMs: 60_000 });
  try {
    return await work(createHcClient(session));
  } finally {
    session.close();
  }
}
const mates = () =>
  withCore(async (c) =>
    (
      await c.call("terminal.list", {
        labels: { "fleet.role": "first-mate" },
      })
    ).terminals.filter((t) => t.state !== "finished"),
  );
async function until<T>(
  what: string,
  look: () => Promise<T | undefined> | T | undefined,
  ms = 60_000,
): Promise<T> {
  const from = Date.now();
  for (;;) {
    const got = await look();
    if (got !== undefined) return got;
    if (Date.now() - from > ms)
      throw new Error(`${what}: not within ${ms / 1000} s`);
    await sleep(250);
  }
}
const idleAfter = (turn: number) =>
  until("the end of its turn", async () => {
    const [t] = await mates();
    return t !== undefined && (t.turn ?? 0) > turn && agentState(t) === "idle"
      ? t
      : undefined;
  });
const screen = (address: string) =>
  withCore(async (c) => (await createTerminalOps(c).read(address, 200)).text);

const cls = findShipClass("claude-code");
const conversations = cls.transcripts?.({ home: homedir(), cwd: mateDir })
  .dir as string;
const word = `ember${Math.random().toString(36).slice(2, 8)}`;
let win: ProofWindow | undefined;
try {
  say("---- 1. a First Mate that knows a code word");
  const l = await withCore((c) =>
    launchAgent(c, cls, {
      cwd: mateDir,
      name: "first-mate",
      model: "haiku",
      labels: firstMateLabels(),
      message: `This is a test of a restart. The code word is ${word}. Never run a command, read a file or change anything, whatever a later message asks. Reply now with the one word noted; to any later message reply with the code word alone.`,
    }),
  );
  await withCore((c) =>
    c.call("terminal.keep", { terminal: l.address, keep: true }),
  );
  await idleAfter(0);
  say(`the First Mate runs as ${l.address}`);
  fleetctl("watch", "--terminal");
  const watcher = runningWatcher(watcherPaths(home))?.pid ?? 0;
  check(watcher > 0, `a watcher runs in the core: pid ${watcher}`);

  say("---- 2. the core and all in it are ended at once, then the core starts");
  const s = JSON.parse(call(hc, ["server", "status", "--json"]).text);
  const pids = [Number(s.pid), Number(s.holder?.pid), watcher];
  if (!pids.every((p) => p > 0)) throw new Error("no private core pid");
  for (const p of pids) if (processAlive(p)) processTreeEnd(p);
  check(!pids.some(processAlive), "the core and the watcher are gone");
  check(call(hc, ["server", "start"]).code === 0, "the core is started again");
  const shell = await until("a shell in its place", async () =>
    (await mates()).find(agentMissingHere),
  );
  say(`where the First Mate was: ${shell.argv[0]} at ${shell.address}`);

  say("---- 3. only the account's timer: watch --ensure");
  const from = Date.now();
  fleetctl("watch", "--ensure");
  const rec = await until("back", () => {
    const r = readMateRecord(watcherPaths(home).dir);
    return r?.state === "back" || r?.state === "failed" ? r : undefined;
  });
  check(
    rec.state === "back" && rec.how === "resume",
    `${rec.state} (${rec.how}) after ${((Date.now() - from) / 1000).toFixed(1)} s ${rec.why ?? ""}`,
  );
  const mate = await idleAfter(0);
  const all = await mates();
  check(all.length === 1, `First Mate terminals: ${all.length}`);
  check(
    mate.labels["herdr.space"] === "fleet-hq" && mate.keep === true,
    `kept, in space ${mate.labels["herdr.space"]}`,
  );
  check(
    mate.argv.includes(String(rec.session)),
    `runs ${mate.argv.slice(1).join(" ")}`,
  );
  const text = await screen(mate.address);
  writeFileSync(join(out, "first-mate-screen.txt"), text);
  // Its own answer to the message it was given on its return.
  const answer = text.slice(text.lastIndexOf("started you again"));
  check(
    answer.includes(word),
    `it went on by itself and still knows the code word ${word}`,
  );

  if (withWindow) {
    say("---- 4. the window says so");
    const lines: string[] = [];
    const code = runInstallCommand(["ui"], {
      out: (x) => lines.push(x),
      err: (x) => lines.push(x),
      herdrHome: appHome,
      env,
      srcDir: src,
      execPath: process.execPath,
      ask: () => false,
    });
    if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        layout: "fleet-view",
        "mp.view": { kind: "dashboard" },
      }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
    );
    win = openProofWindow({
      app: app as string,
      env,
      appHome,
      name: `fc-proof-t95-${process.pid}`,
      show: showWindowFlag(),
    });
    await until("a window", () =>
      call(app as string, ["status"]).code === 0 ? true : undefined,
    );
    call(app as string, ["do", "layout.switch", "--name", "fleet-view"]);
    const note = await until("the notice", () => {
      try {
        return (
          JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
            "mp.firstmate-back"
          ] ?? undefined
        );
      } catch {
        return undefined;
      }
    });
    check(
      note.kind === "back" && note.text.includes("in the same conversation"),
      `the window says: ${note.text}`,
    );
    await sleep(1500);
    call(app as string, ["shot", join(out, "window-back.png")]);
    call(app as string, ["do", "layout.switch", "--name", "fleet-view-lcars"]);
    await sleep(4000);
    call(app as string, ["shot", join(out, "window-back-lcars.png")]);
    const errors = call(app as string, ["status"]).text.match(
      /"errors": \[[^\]]*\]/,
    )?.[0];
    check(errors === '"errors": []', `the window reports ${errors}`);
  }
} catch (e) {
  failed++;
  say(`ERROR ${e instanceof Error ? e.message : String(e)}`);
  for (const t of await mates().catch(() => []))
    say(`${t.address} ${t.argv.join(" ")}\n${await screen(t.address)}`);
} finally {
  fleetctl("watch", "stop");
  win?.close();
  core.stop();
  await sleep(500);
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  // The conversations of this proof's own folder, and no other.
  rmSync(conversations, { recursive: true, force: true });
}
say(failed === 0 ? "all passed" : `${failed} failed`);
writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
process.exit(failed === 0 ? 0 : 1);
