// Task P30.SS2.SH4.T4 proof: the real Herdr window, hidden, with a made-up project, a Herdr home, a fleet home and a
// herdr-core of its own, and a store in this program's memory (test/fake-live-store.ts). Nothing of the owner's is touched.
//   1. The chat: a status line that says what to type in a terminal, and a question no yes answers, have no buttons; a line
//      that asks for a yes has them.
//   2. An agent that stopped on an error gets the message that `fleetctl inbox send` leaves for it; one at a sign-in does not.
//   3. The store takes connections, keeps them and says nothing. For the first minute and a half the window says that the
//      store does not answer and does not read this machine's own records yet (dev/t32-store-away-window.ts plays what
//      comes after). A decision is answered then: how long from the press until it shows answered, by what the window says
//      and by a picture taken at once; `fleetctl hold list` has it no more.
//   bun dev/p30-f4-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-f4-shots");
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const top = resolve(import.meta.dir, "..");
const HERE = "harbour-mac";
const DOCK = "Harbour";
const TASK = "P1.SS1.SH1.T1";
const OTHER = "P1.SS1.SH1.T2";
const SLUG = `local:${DOCK}`;
/** More decisions, answered one after the other with no picture taken meanwhile: one time says little. */
const MORE = ["gate", "bridge", "boat house", "flag"];
const ALL = MORE.length + 1;
/** `--down`: the answers are given once the window has called the store down and reads this machine's own records. */
const DOWN = process.argv.includes("--down");

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const tree = mkdtempSync(join(tmpdir(), "fc-f4-"));
const home = join(tree, "home");
const repo = join(tree, DOCK);
const appHome = join(tree, "herdr");
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: join(tree, "second-machine"),
};
process.env.FLEET_OWNER_INPUTS_COPY_DIR = env.FLEET_OWNER_INPUTS_COPY_DIR;
const fc = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...args], {
    cwd: repo,
    encoding: "utf8",
    env,
    timeout: 30_000,
    windowsHide: true,
  });
  return `${r.stdout}${r.stderr}`.trim();
};
const run = (...a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const act = (cmd: string) => run("do", `fleet-view.${cmd}`);
const shot = (name: string) => run("shot", join(out, `${name}.png`));
/** A picture of what is there now: a window nobody sees draws when it is asked to, so the first one may be a draw late. */
const settledShot = async (name: string) => {
  shot(name);
  await sleep(400);
  shot(name);
};
// biome-ignore lint/suspicious/noExplicitAny: what the window saved, of any shape
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const open = () => shared()["mp.decisions"];
/** Waits for `f`; how long it took from `from`, or an error that ends the run. */
async function until(
  f: () => boolean,
  ms: number,
  what: string,
  from = Date.now(),
) {
  while (!f()) {
    if (Date.now() - from > ms) {
      check(false, `${what}: not within ${ms} ms`);
      throw new Error("stopped at the first step that failed");
    }
    await sleep(20);
  }
  check(true, `${what} (${Date.now() - from} ms)`);
}

// ---- the store: away, it takes the connection and says nothing, as a machine that dropped off the network
const store = new FakeStore();
let answers = true;
const sockets = new Set<{ close: () => void }>();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: DOWN ? 10 : 120,
  async fetch(req, srv) {
    if (!answers) await sleep(100_000);
    if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
    return new Response("a store for a proof", { status: 400 });
  },
  websocket: {
    open(ws) {
      sockets.add(ws);
      void (async () => {
        for (;;) {
          const b = await ws.data.s.read();
          if (b === null) return;
          if (answers) ws.send(b);
        }
      })();
    },
    message(ws, m) {
      if (answers)
        void ws.data.s.write(
          typeof m === "string" ? m : new TextDecoder().decode(m),
        );
    },
    close(ws) {
      sockets.delete(ws);
      ws.data.s.close();
    },
  },
});
const beat = () =>
  store.put("fleet", `${HERE}._.machine`, {
    reachable: true,
    version: getVersion(),
    os: "x",
    watcher: { lastPassAt: new Date().toISOString() },
  });

const RULE = "─".repeat(70);
/** A stand-in for Claude Code after an error: its screen, the state `error`, and it says back what it is sent. */
const stopped = (name: string, task: string, said: string) => {
  const screen = `${said}\n\n${RULE}\n❯ \n${RULE}\n  auto mode on\n`;
  const code = `process.stdout.write(${JSON.stringify(`${screen}\x1b]7501;state=error:app=claude-code\x1b\\`)});process.stdin.on("data",(d)=>process.stdout.write("\\nGOT "+d+"\\n"));setTimeout(()=>{},600000);`;
  const r = spawnSync(
    hc,
    [
      "run",
      "--bg",
      "--no-parent",
      "--name",
      name,
      ...["class=claude-code", `task=${task}`, `spacedock=${DOCK}`].flatMap(
        (l) => ["--label", `fleet.${l}`],
      ),
      "--label",
      "fleet.role=commander",
      "--cwd",
      repo,
      "--",
      process.execPath,
      "-e",
      code,
    ],
    { env, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`agent ${name}: ${r.stderr}`);
};
const screenOf = (name: string) =>
  spawnSync(hc, ["read", name], { env, encoding: "utf8", windowsHide: true })
    .stdout;

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
async function stop() {
  try {
    win?.close();
  } catch {}
  await sleep(500);
  core?.stop();
  void server.stop(true);
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(repo);
  // The name of the window's password, made up here; this program's store asks for none.
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify([
      {
        name: "livestore-window",
        kind: "password",
        owned_by: "proof",
        shared_with: [],
        created_at: new Date().toISOString(),
      },
    ]),
  );
  writeJoin(home, {
    machine: HERE,
    hub: HERE,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  spawnSync("git", ["init", "-q"], { cwd: repo, windowsHide: true });
  spawnSync(
    "git",
    "-c user.name=proof -c user.email=proof@example.invalid commit -q --allow-empty -m init".split(
      " ",
    ),
    { cwd: repo, windowsHide: true },
  );
  fc("commission", ".");
  fc("task", "add", "--adhoc", "--desc", "Light the pier");
  fc("task", "add", "--adhoc", "--desc", "Paint the boat house");
  const hold = (text: string) =>
    fc(
      "hold",
      TASK,
      ..."--option|Red|--reason|Seen from afar.|--option|Green|--reason|Kind to the eye.|--recommend|1|--no-suggest|--no-auto|--prompt".split(
        "|",
      ),
      text,
    );
  hold("Which colour do the pier lamps get?");
  for (const what of MORE) hold(`Which colour does the ${what} get?`);
  const say = (text: string) =>
    fc("say", "admiral", text, "--from", "first-mate");
  say("The lamp agent waits for your OK: type 1 in its terminal.");
  say("Which lamp do we buy, the red one or the green one?");
  say("The new lamps are tested. Shall I light the pier now?");

  core = startCore(hc, home);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  stopped(
    "lamps",
    TASK,
    "● API Error: The response stopped arriving.\n\n✻ Cooked for 4m 10s",
  );
  stopped("paint", OTHER, "● Please run /login · API Error: 401");
  beat();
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
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.chatHidden": false,
      "mp.project": SLUG,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-f4-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run("status").status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run("do", "layout.switch", "--name", "fleet-view");

  note("---- 1. the chat");
  act(`go:project:${SLUG}`);
  await until(
    () => shared()["mp.live"]?.phase === "live" && open()?.n >= 1,
    60_000,
    "live, one decision waits",
  );
  await sleep(2500);
  await settledShot("1-chat-column"); // read, in both: buttons under the last line alone
  act("chat-full");
  await sleep(1500);
  await settledShot("1-chat-wide");
  act("chat-full");

  note("---- 2. agents that stopped on an error");
  note(fc("inbox", "send", TASK, "carry on with the lamps"));
  note(fc("inbox", "send", OTHER, "carry on with the paint"));
  await until(
    () => /GOT [\s\S]*carry on with the lamps/.test(screenOf("lamps")),
    5000,
    "the agent that stopped on an error has its message",
  );
  check(!screenOf("paint").includes("GOT"), "the one at a sign-in has not");

  note("---- 3. the store is away");
  check(shared()["mp.live"]?.quiet !== true, "until now the store answers");
  answers = false;
  for (const s of [...sockets]) s.close();
  act("go:machines"); // a page change asks the store at once
  await until(
    () =>
      DOWN
        ? shared()["mp.live"]?.phase === "down" &&
          shared()["mp.liveOwn"]?.on === true
        : shared()["mp.live"]?.quiet === true,
    60_000,
    "the window says that the store does not answer",
  );
  act("go:decisions");
  await until(
    () => open()?.n === ALL && !open()?.old,
    30_000,
    "the decisions are counted",
  );
  await sleep(1500);
  await settledShot("2-decision-waits");
  const ids = (
    JSON.parse(fc("hold", "list", "--json")) as { id: string }[]
  ).map((h) => h.id);
  const times: number[] = [];
  for (const [k, id] of ids.entries()) {
    act(`decide:${id}`);
    await sleep(1500);
    if (k === 0) await settledShot("3-dialog");
    const pressed = Date.now();
    act("form-submit");
    // The saved count is written a moment after the draw, so the pictures say when it was seen: read them for "Decided".
    let counted = 0;
    for (let next = 200; Date.now() - pressed < 1500; ) {
      if (counted === 0 && open()?.n === ALL - 1 - k)
        counted = Date.now() - pressed;
      if (k === 0 && next <= 1000 && Date.now() - pressed >= next) {
        shot(`4-after-${next}ms`);
        next += 200;
      }
      await sleep(10);
    }
    times.push(counted || 9999);
    const steps = (shared()["mp.decSave"] ?? []) as {
      id: string;
      step: string;
      at: number;
    }[];
    note(
      `${id}: ${steps
        .filter((x) => x.id === id)
        .map((x) => `${x.at - pressed} ms ${x.step.slice(0, 40)}`)
        .join(" | ")}`,
    );
    await until(
      () => !fc("hold", "list", "--json").includes(id),
      10_000,
      `fleetctl hold list has ${id} no more`,
    );
  }
  check(
    times.every((x) => x <= 1000),
    `from each press until it counts as answered: ${times.join(", ")} ms`,
  );
  await sleep(4000);
  check(open()?.n === 0, "they stay answered after the next reads");
  await settledShot("5-answered");
  const errors = run("status").stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(errors === '"errors": []', `the window reports ${errors}`);
} catch (e) {
  failed++;
  shot("error");
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(tree, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
