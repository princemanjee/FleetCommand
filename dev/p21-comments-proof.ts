// Real proof of a card's comments in the window (plan task P21.SS2.SH1.T2, ticket 15).
//
// The real Herdr window with this checkout's FleetView, hidden (dev/proof-window.ts), on a throwaway Herdr home, fleet
// home, herdr-core and repository. A second private core, linked to the first as the machine `far`, stands for another
// machine. A real Claude Code Commander on its cheapest model works on a Task on each. FleetView has no command that
// writes or sends a comment, and nothing can press a hidden window's keys, so the proof adds one to its own throwaway
// copy of the mod (`addTyping`): the words go in the card's box, and the button's own function sends them. Pictures, in
// the out folder:
//   1-sent                  before the watcher runs: the comment is in the inbox
//   2-delivered             the watcher typed it to the agent
//   3-answered              the agent's answer on the card
//   4-finished-agent        the agent's terminal has ended: saved, not sent
//   5-other-machine         sent to the agent on `far`
//   6-other-machine-done    that agent took it and answered, on its own card there (no plan home joins the two here)
//   7-other-machine-ended   that agent has ended too: not sent, and why
//   8-error                 the plan file is damaged, so fleetctl fails: said in plain words, and the words stay in the box
//   8b-error-details        the same with Details open: the raw message; sent again, the comment is on the card once
//   9-tasks                 the Tasks page, which reads the same plan
//   10-changes              a line comment on the Changes tab: a note that is not sent a second time
//   11 to 11e               the number on a card whose tab is closed: before, after a comment, after a report (which is in
//                           the ledger alone), after a comment was deleted, after a move to Review
// The number the window draws is also read back: `addTyping` has the throwaway copy write it down.
// The window reads its projects from a stand-in live store on 127.0.0.1, filled by the watcher's own feed, so no real
// secret, store or home is touched.
//
// While the Mac's screen is locked a hidden window is given no frames: it draws only when a picture is asked for, and
// what a draw starts (a read, a command) shows at the next. So a frame is asked for every second while the proof waits.
//
// Usage (from a source checkout, on a Mac): bun dev/p21-comments-proof.ts <out folder> [numbers | pictures [lcars]]
// `numbers` takes only 11 to 11e, with no agent, in about a minute.
// `pictures` takes the pages for review in one look, with one real agent: plan, tasks and changes in <out>/comments, and the
// dashboard with a notice over the full chat and after leaving it in <out>/dashboard. The window has a made-up, empty home.
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { listBerths } from "../src/berth.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { selfCore } from "../src/fleet-roster.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { appendEvent } from "../src/ledger.ts";
import { createFeed } from "../src/livestore-feed.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { nameToken } from "../src/livestore-keys.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import type { TaskComment } from "../src/task-comments.ts";
import { getVersion } from "../src/version.ts";
import { runWatcher } from "../src/watcher.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import {
  type GateCore,
  SAMPLE_PLAN,
  SHIP,
  startCore,
  TASK,
} from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p21-comments");
mkdirSync(out, { recursive: true });
/** Only pictures 11 to 11e, with no agent, in about a minute. */
const onlyNumbers = process.argv[3] === "numbers";
/** Only the pages for review, in one look. */
const onlyPictures = process.argv[3] === "pictures";
const look = process.argv[4] === "lcars" ? "fleet-view-lcars" : "fleet-view";
const FAR_TASK = `${SHIP}.T7`;
const started = Date.now();
const say = (l: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${l}`);
const word = `lantern${Math.floor(1000 + Math.random() * 9000)}`;
const cls = findShipClass("claude-code");
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
});
const root = realpathSync(scratchDir("p21ln-"));
// Every agent's `fleetctl` is this checkout's, not the installed one.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(
  join(bin, "fleetctl"),
  `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`,
);
chmodSync(join(bin, "fleetctl"), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";
for (const k of [
  "HC_SOCKET",
  "HC_TERMINAL_SOCKET",
  "HC_TERMINAL_ID",
  "HC_SCOPE",
  "FLEET_COMMANDER_TASK",
  "FLEET_AGENT",
])
  delete process.env[k];

interface Machine {
  core: GateCore;
  repo: string;
  run(program: string, ...args: string[]): string;
  fleetctl(...args: string[]): string;
}
const machines: Machine[] = [];
function machine(name: string): Machine {
  if (hc === undefined) throw new Error("no hc");
  const home = join(root, name, "home");
  const repo = join(root, name, "dock");
  for (const d of [home, repo]) mkdirSync(d, { recursive: true });
  const core = startCore(hc, home);
  const run = (program: string, ...args: string[]): string => {
    const r = spawnSync(program, args, {
      cwd: repo,
      env: core.env,
      encoding: "utf8",
      timeout: 120_000,
    });
    if (r.status !== 0)
      throw new Error(`${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  };
  const m: Machine = {
    core,
    repo,
    run,
    fleetctl: (...a) => run(process.execPath, cli, ...a),
  };
  machines.push(m);
  run("git", "init", "-q", "-b", "main");
  run("git", "config", "user.email", "proof@example.invalid");
  run("git", "config", "user.name", "proof");
  run("git", "commit", "-q", "--allow-empty", "-m", "init");
  m.fleetctl("commission", repo);
  const plan = join(root, name, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  m.fleetctl("plan", "import", plan);
  for (const [id, title] of [
    [TASK, "Answer the owner's comments"],
    [FAR_TASK, "The same, on another machine"],
  ] as const)
    m.fleetctl(
      ...["task", "add", "--parent", SHIP, "--id", id],
      ...["--title", title, "--desc"],
      "This is a proof run. Wait for a message. When a comment on the card comes, do only what it asks, with fleetctl, and change no file. Do not run fleetctl report.",
    );
  return m;
}
const use = (m: Machine) => {
  for (const [k, v] of Object.entries(m.core.env))
    if (v !== undefined) process.env[k] = v;
};
const comments = (m: Machine, task: string): TaskComment[] =>
  JSON.parse(m.fleetctl("task", "comments", task, "--json"));

// The window reads its projects from a live store, as a real one does: a FakeStore on 127.0.0.1 holding this proof's
// plan (as dev/t230-stand-in-plan-window.ts).
const store = new FakeStore();
/** What the feed put there, by `<bucket>/<key>`. */
const held = new Map<string, unknown>();
const serveStore = () =>
  Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, srv) =>
      srv.upgrade(req, { data: { s: store.connect() } })
        ? undefined
        : new Response("a store for a proof", { status: 400 }),
    websocket: {
      open(ws) {
        void (async () => {
          for (;;) {
            const b = await ws.data.s.read();
            if (b === null) return;
            ws.send(b);
          }
        })();
      },
      message(ws, m) {
        const text = typeof m === "string" ? m : new TextDecoder().decode(m);
        ws.data.s.write(text).catch(() => {});
      },
      close: (ws) => ws.data.s.close(),
    },
  });
let server: ReturnType<typeof serveStore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
let win: ProofWindow | undefined;
const appHome = join(root, "herdr");
const shared = (): Record<string, unknown> =>
  JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
const app = findHerdrApp({ includeDefault: true }) ?? "";

/** Put `proof-type:<task>|<words>` in the throwaway copy of FleetView at `mod`; the shipped files are not touched. */
function addTyping(mod: string) {
  const put = (file: string, before: string, add: string) => {
    const f = join(mod, file);
    const text = readFileSync(f, "utf8");
    if (text.split(before).length !== 2)
      throw new Error(`${file} has no one place for the proof's typing`);
    writeFileSync(
      f,
      text.replace(before, () => add + before),
    );
  };
  put(
    "palette.js",
    "  const ps = /^plan-(select",
    `  const typed = /^proof-type:([^|]+)\\|(.+)$/.exec(String(c));
  if (typed) { setShared("mp.planCmd", { id: typed[1], at: Date.now(), tab: "comments", typed: typed[2] }); const v = shared("mp.view"); setShared("mp.view", { ...v, at: Date.now() }); showCenter("mp-view"); return; }
`,
  );
  // A notice, raised by FleetView's own function, to see where it stands.
  put(
    "palette.js",
    "  const ps = /^plan-(select",
    `  if (c === "proof-notice") { toast("Comment sent", "Sent to T1's agent as message 0001", "success"); return; }
`,
  );
  put(
    "planview.js",
    "        if (pc.details)",
    "        if (pc.typed) { s.commentBoxes[pc.id].set_value(pc.typed); sendComment(p, s, pc.id, cx); }\n",
  );
  // A window that is not in front draws its page again only every 30 s (`refreshPaused` in lib.js), and a hidden one never
  // is in front. The throwaway copy counts as in front, as the window the owner looks at is.
  put(
    "lib.js",
    "try { return herdrApp.window?.().active === false; }",
    "return false; ",
  );
  put(
    "planview.js",
    "  return button(t, `mp-plan-comments-",
    `  { const was = shared("mp.proofCounts") ?? {}; if (was[x.id] !== n) setShared("mp.proofCounts", { ...was, [x.id]: n }); }
`,
  );
}

/** The number the window drew last on a card. */
const drawn = (task: string): number | null | undefined =>
  (shared()["mp.proofCounts"] as Record<string, number | null> | undefined)?.[
    task
  ];

/** Open the window on `m`'s project and wait until it has drawn the plan and measured this computer. */
async function openWindow(m: Machine) {
  mkdirSync(appHome);
  // The window reads a made-up, empty home, so no page shows this computer's own sessions or spending.
  const user = join(root, "user");
  mkdirSync(user, { recursive: true });
  // No update is offered in the pictures, and the running version's notes count as read.
  const env = {
    ...m.core.env,
    ...(onlyPictures ? { HOME: user } : {}),
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    HERDR_APP_NO_UPDATE: "1",
  };
  const version = /\d+\.\d+\.\d+/.exec(
    spawnSync(app, ["--version"], { env, encoding: "utf8" }).stdout,
  )?.[0];
  const lines: string[] = [];
  const code = await runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  const json = (f: string, v: unknown) =>
    writeFileSync(join(appHome, f), JSON.stringify(v));
  addTyping(join(appHome, "mods", "fleet-view"));
  json("update-notes.json", { last_run: version, presented: [version] });
  json("shared.json", { "frame.welcomed": "finished" });
  json("window.json", { state: "windowed", bounds: [0, 0, 1900, 1300] });
  // The window's own fleetctl answers the store's password itself, so no real secret is ever read.
  const asks = join(bin, "window-fleetctl.ts");
  writeFileSync(
    asks,
    `const a = process.argv.slice(2);
if (a[0] === "secret" && a[1] === "get") { console.log("proof"); process.exit(0); }
process.argv = [process.argv[0], ${JSON.stringify(cli)}, ...a];
const { main } = await import(${JSON.stringify(cli)});
process.exit(await main(a));
`,
  );
  json(join("mods", "fleet-view", "fleetctl.json"), {
    command: process.execPath,
    args: [asks],
  });
  const s = await connectHc({ env: m.core.env });
  const self = await selfCore(createHcClient(s));
  s.close();
  if (self === null) throw new Error("the private core says no name");
  const here = nameToken(self.name);
  server = serveStore();
  writeJoin(m.core.env.FLEET_HOME as string, {
    machine: here,
    hub: "mac",
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  // The watcher's own feed, into the stand-in store: the plan's rows with their comment counts, and the agents' copies,
  // from which the Changes tab reads its files.
  if (!onlyNumbers && !listBerths(m.repo).some((b) => b.task === TASK))
    throw new Error("the agent's copy is not listed");
  const feed = createFeed({
    fleetHome: m.core.env.FLEET_HOME as string,
    spacedocks: () => [{ name: "dock", path: m.repo, portable: m.repo }],
    machinePass: () => ({
      reachable: true,
      version: getVersion(),
      os: "macos",
    }),
    log: (l) => say(`  feed: ${l}`),
    to: {
      machine: here,
      dir: join(root, "feed"),
      open: async () => ({
        get: async (b, k) => held.get(`${b}/${k}`) ?? null,
        values: async () => new Map(),
        put: async (b, k, v) => {
          held.set(`${b}/${k}`, v);
          store.put(b, k, v);
        },
        delete: async (b, k) => {
          held.delete(`${b}/${k}`);
          store.del(b, k);
        },
        append: async () => {},
        confirm: async () => {},
        close: () => {},
      }),
    },
  });
  await feed?.pass();
  feeding = setInterval(() => void feed?.pass(), 1000);
  const run = (...a: string[]) =>
    spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p21c-${process.pid}`,
    show: showWindowFlag(),
  });
  say(`the window is opened (${win.how}), herdr-app ${version}`);
  await until("the window", 60, () => run("status").status === 0);
  run("do", "layout.switch", "--name", look);
  draw = () => void run("shot", join(root, "frame.png"));
  // Opened once: each opening of a page starts its read again.
  run("do", "fleet-view.go:project:dock@plan");
  await until("the plan drawn", 60, () => "mp.planDraw" in shared());
  const measured = () =>
    Object.values(
      (shared()["mp.vmstats"] ?? {}) as Record<string, { ok?: boolean }>,
    ).some((x) => x?.ok);
  return {
    measured: () => until("CPU, RAM and Disk measured", 60, measured),
    do: (c: string) => run("do", `fleet-view.${c}`),
    errors: () => /"errors": \[[^\]]*\]/.exec(run("status").stdout)?.[0],
    shot: (name: string) => {
      const f = join(out, `${name}.png`);
      const r = run("shot", f);
      if (r.status !== 0) throw new Error(`${name}: ${r.stderr}`);
      say(`picture ${name}`);
    },
  };
}
/** What the window shows when a step fails. */
const failed = (): void => {
  if (win !== undefined) draw();
  try {
    copyFileSync(join(root, "frame.png"), join(out, "failed.png"));
  } catch {
    // it never drew
  }
};
const planOf = (m: Machine) => join(m.repo, ".fleet", "ledger", "plan.json");
/** Has the window draw a frame; nothing before it is open. */
let draw = (): void => {};
/** Wait `ms` with the window drawing. */
async function wait(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(700)) draw();
}
async function until(
  what: string,
  seconds: number,
  ok: () => boolean | Promise<boolean>,
): Promise<void> {
  for (const end = Date.now() + seconds * 1000; !(await ok()); ) {
    if (Date.now() > end) throw new Error(`not in ${seconds} s: ${what}`);
    draw();
    await sleep(500);
  }
}

const stop = new AbortController();
let watching: Promise<unknown> | undefined;
const sessions: Awaited<ReturnType<typeof connectHc>>[] = [];
/** Close every program the proof started and remove its folder. */
function cleanUp() {
  draw = () => {};
  clearInterval(feeding);
  win?.close();
  for (const x of sessions) x.close();
  void server?.stop(true);
  for (const m of machines) m.core.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
// Stopped by hand it leaves nothing running either.
for (const s of ["SIGINT", "SIGTERM"] as const)
  process.on(s, () => {
    cleanUp();
    process.exit(1);
  });
let ok = false;
/** Start a real agent on `task` on `m`. */
async function agentOn(m: Machine, task: string) {
  use(m);
  const session = await connectHc({ env: m.core.env, timeoutMs: 120_000 });
  sessions.push(session);
  const client = createHcClient(session);
  await client.hello();
  const { address } = await dispatchTask(
    client,
    {
      task,
      repo: m.repo,
      kind: "scout",
      shipClass: cls,
      model: cls.cheapModel,
      readyTimeoutMs: 180_000,
    },
    {},
  );
  const row = async () =>
    (await listAgents(client)).find((x) => x.address === address);
  // A permission prompt is answered as the owner would, so the agent goes on.
  const nudge = async () => {
    if ((await row())?.state === "blocked")
      await createTerminalOps(client).keys(address, ["enter"]);
  };
  return {
    address,
    nudge,
    firstTurn: () =>
      until(`the first turn of ${address}`, 90, async () => {
        await nudge();
        const r = await row();
        return r?.state !== "working" && (r?.turn ?? 0) > 0;
      }),
    end: async () => {
      m.run(hc as string, "kill", address);
      await until(`${address} ended`, 20, async () => {
        const r = await row();
        return r === undefined || r.state === "exited";
      });
    },
  };
}
/** The watcher on `m`, doing only what types a message to its agent. */
const watch = (m: Machine) =>
  runWatcher({
    fleetHome: m.core.env.FLEET_HOME as string,
    connect: { env: m.core.env },
    signal: stop.signal,
    log: (l) => say(`  watcher here: ${l}`),
    verifyMs: null,
    monitorMs: null,
    tokensMs: null,
    rosterMs: null,
    clonesMs: null,
    providerMs: null,
    routeMs: null,
    memoryMs: null,
    kernelMs: null,
    macSecurityMs: null,
    brandMs: null,
    servicesMs: null,
    fleetMainMs: null,
    unblockMs: null,
    liveFeed: null,
    deltaSync: null,
    loopsMs: null,
    answerMs: null,
    standingMs: null,
    sleepAfterMs: null,
    landMs: null,
  });
async function everything() {
  const near = machine("near");
  const far = machine("far");
  const e = far.core.env;
  near.run(
    hc as string,
    ...["machine", "add", "--name", "far", "--session", String(e.HC_SESSION)],
    ...["--via", `env XDG_STATE_HOME='${e.XDG_STATE_HOME}' sh -c`, "--json"],
  );
  say("two private cores run; the first is linked to the second as `far`");

  const farAgent = await agentOn(far, FAR_TASK);
  const nearAgent = await agentOn(near, TASK);
  say("a real agent is dispatched on each");
  // The shared plan names the machine the work runs on, as a dispatch there writes it.
  near.fleetctl(
    "plan",
    "set",
    FAR_TASK,
    "--machine",
    "far",
    "--status",
    "doing",
  );
  const w = await openWindow(near);
  await Promise.all([
    farAgent.firstTurn(),
    nearAgent.firstTurn(),
    w.measured(),
  ]);
  say("both agents wait; the window has drawn the plan");

  const find = (task: string, text: string) =>
    comments(near, task).find((c) => c.text === text);
  /** Type `text` in the card's box and send it, as the button does; resolves once it is on the card. */
  const type = async (task: string, text: string) => {
    w.do(`proof-type:${task}|${text}`);
    await until(`"${text}" on the card`, 20, () => {
      const c = find(task, text);
      return c?.receipt !== undefined || c?.notSent !== undefined;
    });
    const c = find(task, text);
    say(`${task}: ${JSON.stringify(c?.receipt ?? c?.notSent)}`);
    await wait(1500);
    return c;
  };
  const answered = (m: Machine, task: string) =>
    comments(m, task).some((c) => c.kind === "agent" && c.text.includes(word));
  const REREAD = 7000; // the open tab reads again every 5 s

  const ask = `Please run "sleep 15", then answer this comment on the card with the word ${word}`;
  w.do(`plan-comments:${TASK}`);
  await wait(2000);
  await type(TASK, ask);
  w.shot("1-sent");
  watching = watch(near);
  await until("the comment delivered", 60, () =>
    ["delivered", "completed"].includes(find(TASK, ask)?.receipt?.state ?? ""),
  );
  await wait(REREAD);
  w.shot("2-delivered");
  await until("the agent's answer and the last receipt", 120, async () => {
    await nearAgent.nudge();
    return (
      answered(near, TASK) && find(TASK, ask)?.receipt?.state === "completed"
    );
  });
  await wait(REREAD);
  w.shot("3-answered");

  await nearAgent.end();
  const late = await type(TASK, "One more thing");
  if (late?.notSent !== "no agent is running on this Task")
    throw new Error("the ended agent was not said");
  w.shot("4-finished-agent");

  w.do(`plan-comments:${FAR_TASK}`);
  await wait(2000);
  await type(FAR_TASK, ask);
  w.shot("5-other-machine");
  await until("the answer on far, and its receipt here", 120, async () => {
    await farAgent.nudge();
    return (
      answered(far, FAR_TASK) &&
      find(FAR_TASK, ask)?.receipt?.state === "completed"
    );
  });
  say("the agent on far answered on its card there");
  await wait(REREAD);
  w.shot("6-other-machine-done");
  await farAgent.end();
  await sleep(1000);
  const gone = await type(FAR_TASK, "And one more");
  if (!gone?.notSent?.startsWith("its agent was started on far"))
    throw new Error("the ended agent on far was not said");
  w.shot("7-other-machine-ended");

  const lost = "Words that must not be lost";
  const good = readFileSync(planOf(near));
  writeFileSync(planOf(near), "{ half");
  w.do(`proof-type:${FAR_TASK}|${lost}`);
  await wait(3000);
  w.shot("8-error");
  w.do(`plan-comment-details:${FAR_TASK}`);
  await wait(2000);
  w.shot("8b-error-details");
  writeFileSync(planOf(near), good);
  if (find(FAR_TASK, lost)) throw new Error("the send did not fail");
  await type(FAR_TASK, lost);
  const n = comments(near, FAR_TASK).filter((c) => c.text === lost).length;
  if (n !== 1) throw new Error(`sent again, the comment is there ${n} times`);
  say("sent again after the error, it is on the card once");

  const copy = join(near.repo, ".fleet", "spacedock", `cmd-${TASK}`);
  writeFileSync(join(copy, "lantern.txt"), "a lantern\nits light\n");
  const line = "Comment on lantern.txt:2: Which light?";
  // As review.js keeps it, after the words were said to the agent.
  const kept = near.fleetctl(
    ...["task", "note", TASK, line, "--by", "ty", "--no-send"],
  );
  if (kept !== "ok") throw new Error(`the line comment was sent too: ${kept}`);
  // The Task's panel reads the plan when it opens, so the store has the note first (a pass is 3 s).
  w.do("go:project:dock@tasks");
  await wait(7000);
  w.shot("9-tasks");
  w.do(`changes:dock|${TASK}|open`);
  await wait(6000);
  w.do(`changes:dock|${TASK}|pick|lantern.txt`);
  await wait(4000);
  w.shot("10-changes");

  await numbers(near, w);
}

/** The pages for review: see the head. */
async function pictures() {
  for (const d of ["comments", "dashboard"])
    mkdirSync(join(out, d), { recursive: true });
  const near = machine("near");
  // The fleet is shown under a made-up name, never this computer's.
  const home = near.core.env.FLEET_HOME as string;
  const settings = join(home, "settings.json");
  const had = existsSync(settings)
    ? JSON.parse(readFileSync(settings, "utf8"))
    : { schema_version: 1 };
  writeFileSync(
    settings,
    JSON.stringify({ ...had, fleet_name: "proof-mac", name: "proof-mac" }),
  );
  writeFileSync(join(home, "fleet.name"), "proof-mac\n");
  const agent = await agentOn(near, TASK);
  const w = await openWindow(near);
  await Promise.all([agent.firstTurn(), w.measured()]);
  watching = watch(near);
  const name = (page: string) =>
    `${page}-${look === "fleet-view" ? "plain" : "lcars"}`;
  const find = (text: string) =>
    comments(near, TASK).find((c) => c.text === text);
  const type = async (text: string) => {
    w.do(`proof-type:${TASK}|${text}`);
    await until(`"${text}" on the card`, 20, () => {
      const c = find(text);
      return c?.receipt !== undefined || c?.notSent !== undefined;
    });
  };
  w.do(`plan-comments:${TASK}`);
  await wait(2000);
  const ask = `Please answer this comment on the card with the word ${word}`;
  await type(ask);
  await until("the agent's answer and the last receipt", 120, async () => {
    await agent.nudge();
    return (
      comments(near, TASK).some(
        (c) => c.kind === "agent" && c.text.includes(word),
      ) && find(ask)?.receipt?.state === "completed"
    );
  });
  // The watcher would start the ended agent again.
  stop.abort();
  await watching;
  await agent.end();
  await type("One more thing");
  if (find("One more thing")?.notSent === undefined)
    throw new Error("the ended agent was not said");
  await wait(7000);
  w.shot(join("comments", name("plan")));
  const copy = join(near.repo, ".fleet", "spacedock", `cmd-${TASK}`);
  writeFileSync(join(copy, "lantern.txt"), "a lantern\nits light\n");
  near.fleetctl(
    ...["task", "note", TASK, "Comment on lantern.txt:2: Which light?"],
    ...["--by", "ty", "--no-send"],
  );
  w.do("go:project:dock@tasks");
  await wait(7000);
  w.shot(join("comments", name("tasks")));
  w.do(`changes:dock|${TASK}|open`);
  await wait(6000);
  w.do(`changes:dock|${TASK}|pick|lantern.txt`);
  await wait(4000);
  w.shot(join("comments", name("changes")));

  w.do("dashboard");
  await wait(5000);
  w.do("chat-full");
  await wait(3000);
  w.do("proof-notice");
  await wait(2000);
  w.shot(join("dashboard", name("notice-over-full-chat")));
  w.do("chat-full");
  await wait(2000);
  w.shot(join("dashboard", name("after-leaving-full-chat")));
  const errors = w.errors();
  say(`the window reports ${errors}`);
  if (errors !== '"errors": []') throw new Error("the window has errors");
}

/**
 * The number on a card whose tab is closed: the other card's tab is the open one. The window reads the store every 5
 * minutes and at once on a click, so the other card is clicked again after each change.
 */
async function numbers(
  near: Machine,
  w: Awaited<ReturnType<typeof openWindow>>,
) {
  // In a column that the picture holds.
  near.fleetctl("plan", "set", TASK, "--status", "doing");
  w.do("go:project:dock@plan");
  await wait(1500);
  const stored = () =>
    [...held].find(([k]) => k.startsWith("tasks/") && k.endsWith(TASK))?.[1] as
      | { comments?: number; status?: string }
      | undefined;
  const number = async (when: string, name: string) => {
    const want = comments(near, TASK).length;
    const from = Date.now();
    await until(
      `${want} in the store ${when}`,
      10,
      () => stored()?.comments === want,
    );
    const inStore = Date.now() - from;
    w.do(`plan-comments:${FAR_TASK}`);
    await until(`${want} on the card ${when}`, 20, () => drawn(TASK) === want);
    say(
      `${when}: the card says ${want}, as its list; in the store after ${inStore} ms, on the card after ${Date.now() - from} ms`,
    );
    await wait(1500);
    w.shot(name);
    return want;
  };
  const extra = "One comment more";
  const counts = [await number("before", "11-number-before")];
  near.fleetctl("task", "note", TASK, extra, "--by", "proof");
  counts.push(await number("after a comment", "11b-number-comment"));
  await appendEvent(near.repo, {
    kind: "ship.report",
    actor: `cmd-${TASK}`,
    data: { state: "working", line: "A report, in the ledger alone" },
  });
  counts.push(await number("after a report", "11c-number-report"));
  // fleetctl has no verb that deletes a note, so it is taken out of the plan file, as a merged plan would lack it.
  const plan = JSON.parse(readFileSync(planOf(near), "utf8"));
  const card = plan.items.find((x: { id: string }) => x.id === TASK);
  card.notes = card.notes.filter((x: { text: string }) => x.text !== extra);
  writeFileSync(planOf(near), JSON.stringify(plan, null, 2));
  counts.push(await number("after a delete", "11d-number-delete"));
  near.fleetctl("plan", "set", TASK, "--status", "review");
  // The number stays, so the picture waits for the card to have moved: a click, and time for the page to draw it.
  await until("the move in the store", 10, () => stored()?.status === "review");
  w.do(`plan-comments:${FAR_TASK}`);
  await wait(6000);
  counts.push(await number("after a move to Review", "11e-number-move"));
  const steps = counts.slice(1).map((x, i) => x - (counts[i] ?? 0));
  if (steps.join() !== "1,1,-1,0")
    throw new Error(`the number moved by ${steps.join()}`);
  const errors = w.errors();
  say(`the window reports ${errors}`);
  if (errors !== '"errors": []') throw new Error("the window has errors");
}

try {
  if (onlyNumbers) {
    const near = machine("near");
    near.fleetctl("task", "note", TASK, "The first comment", "--by", "proof");
    await numbers(near, await openWindow(near));
  } else if (onlyPictures) await pictures();
  else await everything();
  ok = true;
} catch (e) {
  say(`FAILED: ${(e as Error).message}`);
  failed();
} finally {
  stop.abort();
  await Promise.race([watching, sleep(5000)]).catch(() => {});
  cleanUp();
}
console.log(ok ? "RESULT PASS" : "RESULT FAIL");
process.exit(ok ? 0 : 1);
