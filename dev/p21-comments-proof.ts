// Real-machine proof of a card's comments (plan task P21.SS2.SH1.T2, ticket 15).
//
// The real Herdr window with this checkout's FleetView, on a private herdr-core, a Herdr home, a fleet home and a sample
// repository of its own in a temporary folder. A real Claude Code Commander on its cheapest model is dispatched on a
// Task. A comment holding a word the agent has never seen is typed on the Task's card (`plan-comment:<task>|<words>`
// puts it in the card's box and sends it, as the button does). The watcher delivers it; the agent answers with
// `fleetctl task note`, then reports. The answer and the report must show on the card, and the comment must carry its
// receipts. Frames: 0 the board, 1 the comment as sent, 2 the card with the agent's answer. Nothing real is read or changed.
//
// The two halves can also run apart:
//   --no-window     the agent's half. The comment is sent with the very call the card makes. The plan and the ledger
//                   of the run are kept in the out folder.
//   --from <dir>    the window's half, for a Linux container's virtual display: the card shows the records of that run
//                   (frame 2), then a comment is typed on it (frame 3) and, no agent running there, must say it was not sent.
//
// Usage (from a source checkout): bun dev/p21-comments-proof.ts <out folder> [--model M] [--no-window | --from <dir>]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { selfCore } from "../src/fleet-roster.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import {
  dockPassChanges,
  type KeyChange,
  nameToken,
  planChanges,
} from "../src/livestore-keys.ts";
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

const PLATFORM = process.platform as Platform;
const out = resolve(process.argv[2] ?? "p21-comments");
mkdirSync(out, { recursive: true });
const cls = findShipClass("claude-code");
const mi = process.argv.indexOf("--model");
const model = mi < 0 ? cls.cheapModel : process.argv[mi + 1];
const noWindow = process.argv.includes("--no-window");
const fi = process.argv.indexOf("--from");
const from = fi < 0 ? undefined : resolve(process.argv[fi + 1] as string);
const started = Date.now();
const say = (l: string): void =>
  console.log(`+${Math.round((Date.now() - started) / 1000)}s ${l}`);
const word = `lantern${Math.floor(1000 + Math.random() * 9000)}`;

const root = realpathSync(scratchDir("p21cm-"));
const fleetHome = join(root, "fleet-home");
const appHome = join(root, "herdr-home");
const repo = join(root, "dock");
const bin = join(root, "bin");
for (const d of [fleetHome, appHome, repo, bin]) mkdirSync(d);
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
// The agent's `fleetctl` is this checkout's, not the installed one.
if (PLATFORM === "win32")
  writeFileSync(
    join(bin, "fleetctl.cmd"),
    `@"${process.execPath}" "${cli}" %*\r\n`,
  );
else {
  writeFileSync(
    join(bin, "fleetctl"),
    `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`,
  );
  chmodSync(join(bin, "fleetctl"), 0o755);
}
process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;
process.env.FLEET_HOME = fleetHome;
process.env.FLEETCTL_NO_ICON = "1";
process.env.FLEETCTL_NO_ROSTER_SYNC = "1";

let core: GateCore | undefined;
let session: Awaited<ReturnType<typeof connectHc>> | undefined;
let win: ProofWindow | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;

// The window reads its projects from a live store, as a real one does: a FakeStore on 127.0.0.1 holding this proof's
// plan (as dev/t230-stand-in-plan-window.ts).
const store = new FakeStore();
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
let watching: Promise<unknown> | undefined;
const stop = new AbortController();
let ok = false;
const must = (program: string, args: string[], cwd = repo): string => {
  const r = spawnSync(program, args, {
    cwd,
    env: core?.env ?? process.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  if (r.status !== 0)
    throw new Error(`${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
};
const fleetctl = (...a: string[]) => must(process.execPath, [cli, ...a]);
const comments = (): TaskComment[] =>
  JSON.parse(fleetctl("task", "comments", TASK, "--json"));
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  const app = findHerdrApp({ includeDefault: true }) ?? "";
  if (hc === undefined || (!noWindow && app === ""))
    throw new Error("no hc or no herdr-app");
  core = startCore(hc, fleetHome);
  for (const k of [
    "HC_SOCKET",
    "HC_TERMINAL_SOCKET",
    "HC_TERMINAL_ID",
    "HC_SCOPE",
    "FLEET_COMMANDER_TASK",
    "FLEET_AGENT",
  ])
    delete process.env[k];
  for (const [k, v] of Object.entries(core.env))
    if (v !== undefined) process.env[k] = v;

  must("git", ["init", "-q", "-b", "main"]);
  must("git", ["config", "user.email", "proof@example.invalid"]);
  must("git", ["config", "user.name", "proof"]);
  must("git", ["commit", "-q", "--allow-empty", "-m", "init"]);
  fleetctl("commission", repo);
  const ledgerDir = join(repo, ".fleet", "ledger");
  const records = ["plan.json", "events.jsonl"];
  const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const run = (a: string[]) =>
    spawnSync(app, a, {
      env,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
  const shot = (name: string) => {
    if (noWindow) return;
    const f = join(out, `${name}.png`);
    const r = run(["shot", f]);
    say(`frame ${f} ${r.status === 0 ? "" : r.stderr}`);
  };
  // A window kept off every screen runs a page's timers only while something drives it, so it is driven while it waits.
  const drive = async (ms: number) => {
    if (noWindow) return sleep(ms);
    for (const end = Date.now() + ms; Date.now() < end; await sleep(1500))
      run(["do", "fleet-view.go:project:dock@plan"]);
  };
  const openWindow = async () => {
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
    writeFileSync(
      join(appHome, "mods", "fleet-view", "fleetctl.json"),
      JSON.stringify({ command: process.execPath, args: [asks] }),
    );
    const s = await connectHc({ env: core?.env });
    const self = await selfCore(createHcClient(s));
    s.close();
    if (self === null) throw new Error("the private core says no name");
    const here = nameToken(self.name);
    server = serveStore();
    writeJoin(fleetHome, {
      machine: here,
      hub: "mac",
      host: "127.0.0.1",
      tcpPort: 1,
      wsPort: server.port as number,
      joinedAt: new Date().toISOString(),
    });
    const w = { machine: here, spacedock: "dock" };
    const apply = (changes: KeyChange[]) => {
      for (const c of changes)
        if (c.op === "put") store.put(c.bucket, c.key, c.value);
        else if (c.op === "delete") store.del(c.bucket, c.key);
    };
    let before: unknown = null;
    // What the watcher puts: this machine is here, and the plan as it stands.
    const pass = () => {
      store.put("fleet", `${here}._.machine`, {
        reachable: true,
        version: getVersion(),
        os: PLATFORM === "darwin" ? "macos" : PLATFORM,
        watcher: { lastPassAt: new Date().toISOString() },
      });
      const now = JSON.parse(
        readFileSync(join(ledgerDir, "plan.json"), "utf8"),
      );
      apply(planChanges(w, before, now));
      before = now;
    };
    apply(
      dockPassChanges(w, {
        name: "dock",
        path: repo,
        portable: repo,
        remote: "",
      }),
    );
    pass();
    feeding = setInterval(pass, 3000);
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({ "frame.welcomed": "finished" }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1300] }),
    );
    win = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-proof-p21c-${process.pid}`,
      show: showWindowFlag(),
    });
    for (let i = 0; run(["status"]).status !== 0; i++) {
      if (i > 120) throw new Error("no window");
      await sleep(500);
    }
    run(["do", "layout.switch", "--name", "fleet-view"]);
    const drawn = () =>
      readFileSync(join(appHome, "shared.json"), "utf8").includes(
        '"mp.planDraw"',
      );
    for (const end = Date.now() + 40_000; !drawn(); await drive(1000))
      if (Date.now() > end) {
        shot("0-no-plan");
        throw new Error("the window never drew the plan");
      }
    say("the window drew the plan");
    await drive(3000);
  };
  // The comment as the card's box sends it (commentCall in planmodel.js).
  const type = async (text: string): Promise<TaskComment> => {
    if (noWindow) fleetctl("task", "note", TASK, text, "--by", "admiral");
    else run(["do", `fleet-view.plan-comment:${TASK}|${text}`]);
    for (let i = 0; i < 40; i++) {
      const c = comments().find((x) => x.text === text);
      // The window's half runs no agent, so there the card must say that it was not sent.
      const settled =
        from === undefined ? c?.receipt?.state === "accepted" : c?.notSent;
      if (c?.kind === "owner" && settled) return c;
      await drive(500);
    }
    shot("0-no-comment");
    throw new Error(
      "the comment never became the owner's note with what became of it",
    );
  };
  if (from !== undefined) {
    for (const f of records) copyFileSync(join(from, f), join(ledgerDir, f));
    await openWindow();
    run(["do", `fleet-view.plan-comments:${TASK}`]);
    await drive(8000);
    shot("2-agent-answered");
    const c = await type("Thank you. Typed on the card in the window.");
    say(`the comment typed on the card: ${JSON.stringify(c)}`);
    await drive(8000);
    shot("3-comment-typed");
    ok = true;
  } else {
    const plan = join(root, "plan.json");
    writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
    fleetctl("plan", "import", plan);
    fleetctl(
      ...["task", "add", "--parent", SHIP, "--id", TASK],
      ...["--title", "Answer the owner's comments"],
      "--desc",
      "This is a proof run. Wait for a message. When a comment on the card comes, do only what it asks, with fleetctl, and change no file.",
    );
    // An old note, written before this Task: it must show as it is.
    fleetctl(
      "task",
      "note",
      TASK,
      "An older note of an agent",
      "--by",
      "alice",
    );

    session = await connectHc({ env: core.env, timeoutMs: 120_000 });
    const client = createHcClient(session);
    await client.hello();
    const d = await dispatchTask(
      client,
      {
        task: TASK,
        repo,
        kind: "scout",
        shipClass: cls,
        model,
        readyTimeoutMs: 180_000,
      },
      {},
    );
    say(`dispatched ${cls.name} (${model}) at ${d.address}`);

    if (!noWindow) await openWindow();
    shot("0-board");

    // The comment goes out while no watcher runs, so frame 1 shows it accepted and not yet delivered.
    const ask = `Please answer this comment on the card with the word ${word}, then run: fleetctl report done "answered the comment"`;
    // Sent once its first turn is over, so the watcher must type it: an agent still starting reads its inbox itself.
    for (let i = 0; ; i++) {
      const row = (await listAgents(client)).find(
        (x) => x.address === d.address,
      );
      if (row?.state === "blocked")
        await createTerminalOps(client).keys(d.address, ["enter"]);
      if (row?.state !== "working" && (row?.turn ?? 0) > 0) break;
      if (i > 120) throw new Error("the agent never finished its first turn");
      await sleep(500);
    }
    say("the agent's first turn is over");
    say(`the comment is a note: ${JSON.stringify(await type(ask))}`);
    await drive(8000);
    shot("1-comment-sent");

    const off = {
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
      sleepAfterMs: null,
      landMs: null,
    };
    watching = runWatcher({
      fleetHome,
      connect: { env: core.env },
      signal: stop.signal,
      log: (l) => say(`  watcher: ${l}`),
      ...off,
    });
    const find = () => {
      const all = comments();
      return {
        note: all.find(
          (c) =>
            c.source === "note" && c.kind === "agent" && c.text.includes(word),
        ),
        report: all.find((c) => c.source === "report" && c.state === "done"),
        receipt: all.find((c) => c.text === ask)?.receipt,
      };
    };
    const deadline = Date.now() + 4 * 60_000;
    let got = find();
    let last = "";
    while (!got.note || !got.report || got.receipt?.state !== "completed") {
      if (Date.now() > deadline) {
        shot("2-timed-out");
        throw new Error(`not all seen in time: ${JSON.stringify(got)}`);
      }
      for (const a of await listAgents(client))
        if (a.state === "blocked") {
          say("the agent is at a permission prompt; pressing enter");
          await createTerminalOps(client).keys(a.address, ["enter"]);
        }
      if (got.receipt?.state !== last) {
        last = got.receipt?.state ?? "";
        say(`the comment's receipt: ${last}`);
      }
      await sleep(1500);
      got = find();
    }
    say(`the agent's answer: ${JSON.stringify(got.note)}`);
    say(`the agent's report: ${JSON.stringify(got.report)}`);
    say(`the comment's receipts: ${JSON.stringify(got.receipt)}`);
    // Nothing is pressed: the open card reads its comments again by itself.
    await drive(9000);
    shot("2-agent-answered");
    const all = fleetctl("task", "comments", TASK);
    writeFileSync(join(out, "comments.txt"), `${all}\n`);
    console.log(all);
    for (const f of records) copyFileSync(join(ledgerDir, f), join(out, f));
    ok = true;
  }
} catch (e) {
  say(`FAILED: ${(e as Error).message}`);
} finally {
  stop.abort();
  clearInterval(feeding);
  await Promise.race([watching, sleep(5000)]).catch(() => {});
  win?.close();
  session?.close();
  void server?.stop(true);
  core?.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
console.log(ok ? "RESULT PASS" : "RESULT FAIL");
process.exit(ok ? 0 : 1);
