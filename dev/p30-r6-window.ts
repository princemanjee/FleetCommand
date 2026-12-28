// Task P30.SS2.SH4.T6 proof: the real Herdr window, hidden, with a made-up project, a Herdr home, a fleet home and a
// herdr-core of its own, and a store in this program's memory (test/fake-live-store.ts). Nothing of the owner's is touched.
// The plan is the one of dev/t72-hand-block-window.ts (two Tasks blocked by hand, one blocked by its agent, one with an open
// decision, one ready), with a finished Task whose proof was made, a started one whose proof was refused, one that comes after
// it, and one blocked about outside work, which waits on the owner (task P10.SS1.SH1.T74).
//   1. Tokens & Access with 33 made-up secrets while fleetctl takes SLOW_MS for each answer, and once it answers.
//   2. Every count of what waits on the owner, on each page, in both looks: an open decision and the outside work, so 2.
//   3. The dollars wasted on a machine without a failure log: the other machine's total, from the store.
//   4. A new message and a Task newly blocked by hand: what the notice says.
//   5. (`--steps 5`) A fleet without any project.
//   bun dev/p30-r6-window.ts <out folder> [--steps 1,2,3,4,5]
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
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-r6-shots");
mkdirSync(out, { recursive: true });
const at = process.argv.indexOf("--steps");
const STEPS = (at > 0 ? (process.argv[at + 1] ?? "") : "1,2,3,4,5").split(",");
const HERE = "harbour-rog";
const AWAY = "harbour-pc";
const DOCK = "BlockDemo";
const SLUG = `local:${DOCK}`;
const SECRETS = 33;
const SLOW_MS = 12_000;

const tree = mkdtempSync(join(tmpdir(), "fc-r6-"));
const home = join(tree, "home");
const repo = join(tree, DOCK);
const slow = join(tree, "slow.ms");
for (const d of [home, repo, join(home, "live-store")])
  mkdirSync(d, { recursive: true });
process.env.FLEET_HOME = home;
process.env.FLEET_OWNER_INPUTS_COPY_DIR = join(tree, "second-machine");
for (const n of [
  "FLEETCTL_NO_BG_SUGGEST",
  "FLEETCTL_NO_HINDSIGHT",
  "FLEETCTL_NO_ALERTS",
  "FLEETCTL_NO_ICON",
  "FLEETCTL_NO_ROSTER_SYNC",
])
  process.env[n] = "1";
// The commands below are the First Mate's, not this agent's.
delete process.env.FLEET_COMMANDER_TASK;
delete process.env.HC_TERMINAL_ID;

const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { appendEvent } = await import("../src/ledger.ts");
const { writeJoin } = await import("../src/livestore-health.ts");
const { desiredState } = await import("../src/livestore-rebuild.ts");
const { fsIsFile, resolveProgram } = await import("../src/paths.ts");
const { getVersion } = await import("../src/version.ts");
const { FakeStore } = await import("../test/fake-live-store.ts");
const { Summaries } = await import("../src/livestore-summary.ts");
const { startCore } = await import("./dev-gate.ts");

const root = resolve(import.meta.dir, "..");
const platform = process.platform as "darwin";
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const t0 = Date.now();
const log: string[] = [];
let failed = 0;
const note = (s: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
  console.log(log.at(-1));
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
};
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const fc = (...args: string[]) => {
  const r = spawnSync(
    process.execPath,
    [join(root, "src", "cli.ts"), ...args],
    { cwd: repo, encoding: "utf8", env: { ...process.env }, windowsHide: true },
  );
  if (r.status !== 0)
    throw new Error(`fleetctl ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

// ---- the store: this machine's values as its watcher puts them, and the other machine's failure log
const store = new FakeStore();
const server = Bun.serve<{ s: ReturnType<typeof store.connect> }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, srv) {
    if (srv.upgrade(req, { data: { s: store.connect() } })) return undefined;
    return new Response("a store for a proof", { status: 400 });
  },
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
      void ws.data.s.write(
        typeof m === "string" ? m : new TextDecoder().decode(m),
      );
    },
    close(ws) {
      ws.data.s.close();
    },
  },
});
const summaries = new Summaries();
const given = new Map<string, string>();
const put = (id: string, v: unknown) => {
  const text = JSON.stringify(v);
  if (given.get(id) === text) return;
  given.set(id, text);
  const cut = id.indexOf("/");
  store.put(id.slice(0, cut), id.slice(cut + 1), v);
};
let empty = false;
function pass() {
  if (!empty) {
    const { values, log: lines } = desiredState(HERE, [
      { name: DOCK, path: repo },
    ]);
    for (const [id, v] of values) put(id, v);
    // As the watcher does: a page that does not list the Tasks follows the project's summary.
    for (const [id, v] of values) {
      const cut = id.indexOf("/");
      summaries.note(id.slice(0, cut), id.slice(cut + 1), v);
    }
    for (const c of summaries.changes())
      if (c.op === "put") put(`${c.bucket}/${c.key}`, c.value);
    // Each line once: the log is only added to.
    for (const [key, v] of lines)
      if (!given.has(`log/${key}`)) {
        given.set(`log/${key}`, "");
        store.log(key, v);
      }
  }
  for (const m of [HERE, AWAY])
    put(`fleet/${m}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "x",
      watcher: { lastPassAt: new Date().toISOString() },
    });
  const waste = (file: string | null, total: number | null) => ({
    ok: true,
    json: {
      total: total ?? 0,
      logTotal: total,
      count: total === null ? 0 : 7,
      costed: total === null ? 0 : 7,
      newest: null,
      entries: [],
      file,
      ...(file === null ? { note: "no failure log on this machine" } : {}),
    },
  });
  put(`spend/${HERE}._.waste`, waste(null, null));
  put(`spend/${AWAY}._.waste`, waste("/made-up/failure-log.md", 1234.5));
}

let env: Record<string, string | undefined> = { ...process.env };
let win: ProofWindow | undefined;
let appHome = "";
let openedAt = 0;
const run = (...a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
const go = (to: string) => run("do", `fleet-view.${to}`);
// biome-ignore lint/suspicious/noExplicitAny: the window's shared values, of any shape
const shared = (): Record<string, any> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
/** A hidden window draws when a picture is taken: some frames nobody keeps, then the one that is kept. */
const shot = async (name: string, ms = 2500) => {
  for (const to = Date.now() + ms; Date.now() < to; await sleep(300))
    run("shot", join(tree, "frame.png"));
  const r = run("shot", join(out, `${name}.png`));
  if (r.status !== 0) check(false, `picture ${name}: ${r.stderr.trim()}`);
};
/** `quiet`: no pictures while it waits. Each one stops this program, and with it the store, which then tells the window of no change. */
async function until(
  f: () => boolean,
  ms: number,
  what: string,
  quiet = false,
) {
  const from = Date.now();
  while (!f() && Date.now() - from < ms) {
    if (!quiet) run("shot", join(tree, "frame.png"));
    await sleep(300);
  }
  check(f(), `${what} (${Date.now() - from} ms)`);
}
async function open(tag: string, look: string) {
  appHome = join(tree, `herdr-${tag}`);
  mkdirSync(appHome, { recursive: true });
  env = {
    ...process.env,
    ...core?.env,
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
  // The window's fleetctl is this copy's, each answer as late as `slow.ms` says.
  const standIn = join(tree, "fleetctl.ts");
  writeFileSync(
    standIn,
    `import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const a = process.argv.slice(2);
if (a.includes("secret") && a.includes("get")) console.log("made-up");
else {
  await Bun.sleep(Number(readFileSync(${JSON.stringify(slow)}, "utf8")));
  process.exit(spawnSync(process.execPath, [${JSON.stringify(join(root, "src", "cli.ts"))}, ...a], { stdio: "inherit", windowsHide: true }).status ?? 1);
}
`,
  );
  writeFileSync(
    join(appHome, "mods", "fleet-view", "fleetctl.json"),
    JSON.stringify({ command: process.execPath, args: [standIn] }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      ...(empty ? {} : { "mp.project": SLUG }),
      layout: look,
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
    name: `fc-proof-r6-${tag}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run("status").status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run("do", "layout.switch", "--name", look);
  openedAt = Date.now();
}
/** Every window: a part that could not be drawn is a failed check, whichever page it was on. */
const close = async () => {
  const said = run("status").stdout.match(/"errors": \[[^\]]*\]/)?.[0];
  check(said === '"errors": []', `the window reports ${said}`);
  win?.close();
  win = undefined;
  await sleep(1500);
};

let core: ReturnType<typeof startCore> | undefined;
let feeding: ReturnType<typeof setInterval> | undefined;
async function stop() {
  clearInterval(feeding);
  try {
    win?.close();
  } catch {}
  await sleep(1000);
  core?.stop();
  void server.stop(true);
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

try {
  writeFileSync(slow, "0");
  // The window's own password is one of the 33: every name is made up.
  const kinds = ["api-token", "password", "ssh-key"];
  writeFileSync(
    join(home, "secrets.json"),
    JSON.stringify(
      Array.from({ length: SECRETS }, (_, i) => ({
        name:
          i === 0
            ? "livestore-window"
            : `made-up-key-${String(i).padStart(2, "0")}`,
        kind: i === 0 ? "password" : kinds[i % kinds.length],
        owned_by: "proof",
        shared_with: i % 4 === 0 ? ["harbour-agent"] : [],
        created_at: new Date(t0 - i * 86_400_000).toISOString(),
      })),
    ),
  );
  writeJoin(home, {
    machine: HERE,
    hub: AWAY,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  const git = ["-c", "user.name=proof", "-c", "user.email=p@example.invalid"];
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  spawnSync("git", [...git, "commit", "-q", "--allow-empty", "-m", "start"], {
    cwd: repo,
  });
  core = startCore(hc, home);

  // ---- 5 first: before there is a project
  if (STEPS.includes("5")) {
    note("---- 5. a fleet without any project");
    empty = true;
    pass();
    feeding = setInterval(pass, 3000);
    for (const [tag, look] of [
      ["empty", "fleet-view"],
      ["empty-lcars", "fleet-view-lcars"],
    ] as const) {
      await open(tag, look);
      go("go:dashboard");
      await until(
        () => shared()["mp.live"]?.phase === "live",
        60_000,
        "the window is live",
      );
      await shot(`5-${tag}-dashboard`, 15_000);
      go("go:decisions");
      await shot(`5-${tag}-decisions`);
      go("go:mailbox");
      await shot(`5-${tag}-mailbox`);
      go("tasks-page");
      await shot(`5-${tag}-tasks`);
      await close();
    }
    clearInterval(feeding);
    empty = false;
  }

  fc("commission", ".");
  const add = (title: string) =>
    fc("task", "add", "--adhoc", "--title", title, "--desc", "Made-up work.")
      .split("\n")
      .pop()
      ?.replace("added ", "") as string;
  const byHand = add("Paint the hull (blocked by hand, no reason)");
  const withReason = add("Refit the galley (blocked by hand, with a reason)");
  const started = add("Chart the nebula (started, no agent on it)");
  const asks = add("Choose the paint colour (has an open decision)");
  const ready = add("Polish the bridge (ready to start)");
  const finished = add("Clean the lamps (finished, its proof was made)");
  const refused = add("Mend the sail (reported done, its proof was refused)");
  const later = add(`Hoist the sail (comes after ${refused})`);
  fc("plan", "set", later, "--after", refused);
  const outside = add("Release the star charts (blocked, outside work)");
  fc("plan", "block", outside, "--reason", "the printer waits for your go");
  for (const id of [started, finished, refused]) fc("plan", "start", id);
  fc("plan", "block", byHand);
  fc("plan", "block", withReason, "--reason", "the galley parts are late");
  fc(
    ...`hold|${asks}|--prompt|Which colour for the hull?|--option|Grey|--reason|It hides scratches.|--option|White|--reason|It stays cool.|--recommend|1|--no-suggest|--no-auto`.split(
      "|",
    ),
  );
  fc("plan", "set", finished, "--status", "review");
  const agentOf = (id: string) => `cmd-${id.toLowerCase()}`;
  for (const [id, passes] of [
    [finished, true],
    [refused, false],
  ] as const) {
    await appendEvent(repo, {
      kind: "ship.report",
      actor: agentOf(id),
      data: { state: "done", line: `${id} is ready to look at`, task: id },
    });
    await appendEvent(repo, {
      kind: "task.proof_run",
      actor: agentOf(id),
      data: {
        task: id,
        passes,
        commit: "abcdef1234567",
        ...(passes
          ? {}
          : { why: "the test it names fails without the change" }),
      },
    });
  }
  for (const text of [
    "The galley parts are late; the refit waits for them.",
    "The hull stays as it is until I lift the block.",
  ])
    await appendEvent(repo, {
      kind: "message.say",
      actor: "first-mate",
      data: { from: "first-mate", to: "admiral", text },
    });
  pass();
  feeding = setInterval(pass, 3000);
  note(
    `the plan: ${byHand} and ${withReason} blocked by hand, ${started} started, ${asks} with the decision, ${ready} ready, ${finished} finished, ${refused} refused`,
  );

  // ---- 1. the secrets, in a window that has read nothing yet
  if (STEPS.includes("1")) {
    note(`---- 1. ${SECRETS} secrets, each answer ${SLOW_MS} ms late`);
    writeFileSync(slow, String(SLOW_MS));
    await open("secrets", "fleet-view");
    go("go:secrets");
    for (const s of [1, 4]) await shot(`1-secrets-reading-${s}`, s * 700);
    writeFileSync(slow, "0");
    await shot("1-secrets-read", SLOW_MS + 4000);
    await close();
  }

  // ---- 2 and 3. the counts, page by page
  if (STEPS.some((s) => ["2", "3", "4"].includes(s))) {
    for (const [tag, look] of [
      ["plain", "fleet-view"],
      ["lcars", "fleet-view-lcars"],
    ] as const) {
      note(`---- 2. the counts, ${tag}`);
      await open(tag, look);
      go(`go:project:${SLUG}`);
      await until(
        () =>
          shared()["mp.live"]?.phase === "live" &&
          (shared()["mp.decisions"]?.n ?? 0) > 0,
        90_000,
        "the window is live and counts a decision",
      );
      for (const [page, to] of [
        ["decisions", "go:decisions"],
        ["mailbox", "go:mailbox"],
        ["tasks", "tasks-page"],
        ["projects", "projects-page"],
        ["overview", `go:project:${SLUG}`],
        ["map", "go:map"],
        ["spend", "go:spend"],
        ["dashboard", "go:dashboard"],
      ] as const) {
        go(to);
        await shot(`2-${tag}-${page}`, page === "dashboard" ? 9000 : 3500);
      }
      const s = shared();
      check(
        s["mp.decisions"]?.n === 2 && (s["mp.mailboxN"] ?? 0) === 0,
        `one question and one blocked Task about outside work wait: decisions ${s["mp.decisions"]?.n}, the Mailbox's own part ${s["mp.mailboxN"]}`,
      );
      if (STEPS.includes("4")) {
        note("---- 4. the notice");
        // A hidden window looks once a minute, the first time after a minute; that look only learns what is there already.
        await sleep(Math.max(0, openedAt + 75_000 - Date.now()));
        const had = shared()["mp.notice"]?.at ?? 0;
        fc(
          "say",
          "admiral",
          `The ${tag} lamps are lit.`,
          "--from",
          "first-mate",
        );
        // Plain: a Task that does not wait on the owner. LCARS: one about outside work, which does.
        fc(
          "plan",
          "block",
          tag === "plain" ? ready : add("Publish the star map"),
        );
        pass();
        await until(
          () => (shared()["mp.notice"]?.at ?? 0) > had,
          150_000, // a hidden window looks once a minute, and its first look is silent
          "the notice came",
          true,
        );
        note(`the notice says: ${JSON.stringify(shared()["mp.notice"])}`);
        if ((shared()["mp.notice"]?.at ?? 0) <= had)
          note(
            `no notice: the window's link ${JSON.stringify(shared()["mp.live"])}; told of ${JSON.stringify(store.notices.slice(-8))}; it waits for ${JSON.stringify(store.waitingDoors())}; the store has ${JSON.stringify(
              store
                .stream("tasks")
                .msgs.filter((m) => m.data.includes('"blocked"'))
                .map((m) => [m.seq, m.subject]),
            )}; asked last ${JSON.stringify(store.asked.slice(-8))}`,
          );
        await shot(`4-${tag}-notice`, 600);
      }
      if (tag === "plain") {
        go("shortcuts"); // last: the sheet stays open over the page
        await shot("2-plain-shortcuts");
      }
      await close();
    }
  }
} catch (e) {
  failed++;
  if (win) run("shot", join(out, "error.png"));
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
}
process.exit(failed ? 1 : 0);
