// Task P30.SS1.SH1.T98 proof: the chat over a full-size copy of a real conversation, in the real Herdr window, never on
// the owner's screen (dev/proof-window.ts), with a Herdr home, a private core and a fleet home of its own.
//
//   bun dev/p30-t98-full-chat-window.ts <out folder> --from <repo> [--inputs <owner-inputs folder>] [--times 10]
//       [--mod <fleet-view folder>] [--look standard] [--parts] [--pages [--half 0|1] [--only plan,epics]] [--say]
//
// The ledger, the plan and the owner-input backup are only read where they are and copied into a temporary folder, which
// goes at the end. They are private: <out folder> must be outside the repository (it is public), or under .fleet/.
//   --times  the conversation that many times over      --parts  what the chat's draw spends its time on
//   --mod    another FleetView (main's, to see the fault) --pages  every page of the window, in place of the chat's steps
//   --store  <fleet home>/live of the real fleet: a stand-in live store with what it holds (agents, plans, decisions)
//   --until  <time> the conversation as it stood then
//   --say    a line is sent in the First Mate's space, with a stand-in First Mate there
// It prints how many draws were cut off by the runtime (each one is a red line) and the longest draw of each view.
import { spawnSync } from "node:child_process";
import {
  cpSync,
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
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (n: string) => args.includes(`--${n}`);
const from = flag("from");
if (args[0] === undefined || args[0].startsWith("--") || from === undefined)
  throw new Error("give an out folder and --from <repo>");
const out = resolve(args[0]);
mkdirSync(out, { recursive: true });
const times = Number(flag("times") ?? 1);
const root = realpathSync(mkdtempSync(join(tmpdir(), "ft98-")));
const appHome = realpathSync(mkdtempSync(join(tmpdir(), "fh98-")));
const fleetHome = join(root, "fh");
const repo = join(root, "FleetCommand");
mkdirSync(fleetHome);
mkdirSync(repo);
process.env.FLEET_HOME = fleetHome;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { registerSpacedock } = await import("../src/fleet-home.ts");
const { commission } = await import("../src/commission.ts");
const { withClient } = await import("../src/sector.ts");

const SPACE = "herdr-fleet-hq";
const t0 = Date.now();
const log: string[] = [];
const note = (l: string) => {
  const s = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`;
  log.push(s);
  console.log(s);
};
type Rec = Record<string, unknown>;
const rows = (file: string): Rec[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as Rec] : [];
      } catch {
        return [];
      }
    });
const text = (list: Rec[]) =>
  list.map((x) => `${JSON.stringify(x)}\n`).join("");

/** The copy: nothing in it names a way to send anything again, and no Director starts work from its plan. */
function copy(): void {
  const at = join(from as string, ".fleet", "ledger");
  const to = join(repo, ".fleet", "ledger");
  for (const f of ["chat.jsonl", "events.jsonl", "plan.json"])
    if (existsSync(join(at, f))) cpSync(join(at, f), join(to, f));
  const until = flag("until");
  if (until !== undefined)
    for (const f of ["chat.jsonl", "events.jsonl"])
      writeFileSync(
        join(to, f),
        text(
          rows(join(to, f)).filter(
            (r) => Date.parse(String(r.ts)) <= Date.parse(until),
          ),
        ),
      );
  writeFileSync(
    join(repo, ".fleet", "ops.toml"),
    "schema_version = 1\nland = { auto = false }\n[director]\nstart = false\n",
  );
  if (times > 1) {
    // Each further copy a day earlier, under ids of its own. The chat file never holds that many (src/chat-log.ts), so
    // the window reads them from the ledger.
    const chat = rows(join(to, "chat.jsonl"));
    const older: Rec[] = [];
    for (let k = times - 1; k > 0; k--)
      for (const r of chat) {
        const d = (r.data ?? {}) as Rec;
        const own = (id: unknown) => (id ? `${k}x${String(id)}` : id);
        older.push({
          ...r,
          id: own(r.id),
          ts: new Date(
            Date.parse(String(r.ts)) - k * 24 * 3600_000,
          ).toISOString(),
          data: { ...d, ...(d.thread ? { thread: own(d.thread) } : {}) },
        });
      }
    const events = join(to, "events.jsonl");
    writeFileSync(events, text(older) + readFileSync(events, "utf8"));
    rmSync(join(to, "chat.jsonl"));
  }
  const inputs = flag("inputs");
  const box = join(appHome, "mods", "fleet-view", ".gen", "owner-inputs");
  mkdirSync(box, { recursive: true });
  if (inputs === undefined) return;
  // What the window read of the agents' sessions, beside the inputs: a project's page lists it with the messages.
  for (const f of readdirSync(join(inputs, "..")))
    if (/^activity-cache-(local-FleetCommand|herdr-fleet-hq)\.json$/.test(f))
      cpSync(join(inputs, "..", f), join(box, "..", f));
  for (const f of readdirSync(inputs)) {
    if (!f.endsWith(".jsonl")) {
      cpSync(join(inputs, f), join(box, f));
      continue;
    }
    const all = rows(join(inputs, f)).map(({ act: _act, ...x }) => x as Rec);
    const now = new Date().toISOString();
    const done = all
      .filter((x) => x.id !== undefined)
      .flatMap((x) =>
        ["delivered", "kept"].map((step) => ({
          v: 1,
          receipt: x.id,
          step,
          at: now,
        })),
      );
    writeFileSync(join(box, f), text([...all, ...done]));
  }
}

const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;

/** This window's own copy of the chat adds up the time in each of its parts (--parts). */
function timeParts(): void {
  const f = join(appHome, "mods", "fleet-view", "chat.js");
  // What the parts call, each call timed where it stands (a call inside another counts in both).
  const calls =
    /(?<![.\w]|function )(liveAgent|agentAvatar|relTime|splitAttachments|asksSomething|sentLineState|withSent|decisionsNow|decisionsPageAnswer|questionAnswer|supersededInThread|wrapText|typedLines|stripAgents|sideAgents|boxTask|crewOfProject|shortLabel|agentTip|stripLive|syncOwnerLines|mainVoices|leadOf|iconButton)\((?!\))/g;
  writeFileSync(
    f,
    `${readFileSync(f, "utf8").replace(calls, (_m, k) => `globalThis.__t98.f("${k}", ${k})(`)}
{
  const T = (globalThis.__t98 = { slowest: 0, parts: {}, now: {}, depth: {} });
  T.f = (k, was) => (...a) => {
    const at = Date.now();
    const r = was(...a);
    const p = (T.now[k] ??= { ms: 0, n: 0 });
    p.ms += Date.now() - at;
    p.n++;
    return r;
  };
  for (const k of ["draw", "visible", "lines", "conversationBody", "agentStrip", "item", "questionState", "teamHint", "note"]) {
    const was = Chat.prototype[k];
    if (was) Chat.prototype[k] = function (...a) {
      if (k === "draw") { T.now = {}; T.depth = {}; }
      const at = Date.now(), n = (T.depth[k] = (T.depth[k] ?? 0) + 1);
      const r = was.apply(this, a);
      T.depth[k]--;
      if (n === 1) { const p = (T.now[k] ??= { ms: 0, n: 0 }); p.ms += Date.now() - at; p.n++; }
      // A draw that is cut off never gets here: what it had done by then stands in "now".
      if (k === "draw" && T.now.draw.ms >= T.slowest) { T.slowest = T.now.draw.ms; T.parts = T.now; }
      return r;
    };
  }
}
`,
  );
  // The same for every page beside it: each function of the files a page is made in, by page, with what each draw that was cut
  // off had done by then.
  const dir = join(appHome, "mods", "fleet-view");
  const files =
    "workspace agentsview projectactivity activityview planview planeditview planedit planmodel artifacts tasksview dashboard"
      .split(" ")
      .map((x) => join(dir, `${x}.js`))
      .filter((x) => existsSync(x));
  const names = [
    ...new Set(
      files.flatMap((x) =>
        [
          ...readFileSync(x, "utf8").matchAll(
            /^(?:export )?(?:function (\w+)\(|const (\w+) = \([^)]*\) =>)/gm,
          ),
        ].map((m) => (m[1] ?? m[2]) as string),
      ),
    ),
  ];
  // Made by whichever file is loaded first: they use each other's functions while they load.
  const timer =
    "globalThis.__t98p ??= { now: {}, pages: {}, cuts: [], f(k, was) { return (...a) => { const at = Date.now(), r = was(...a); const p = (this.now[k] ??= [0, 0]); p[0] += Date.now() - at; p[1]++; return r; }; } };";
  for (const x of files.filter((x) => !/plan(edit|model)\.js$/.test(x))) {
    const js = readFileSync(x, "utf8");
    const here = names.filter(
      (n) => !new RegExp(`^  (async )?${n}\\([^\\n]*\\) \\{`, "m").test(js),
    );
    writeFileSync(
      x,
      `${timer}${js.replace(new RegExp(`(?<![.\\w"'\`/-]|function |function\\* )(${here.join("|")})\\((?!\\))`, "g"), (_m, k) => `globalThis.__t98p.f("${k}", ${k})(`)}\n`,
    );
  }
  const v = join(appHome, "mods", "fleet-view", "views.js");
  const was = readFileSync(v, "utf8");
  const line = "slowestMs: { ...DRAWS.slow } }";
  if (was.split(line).length !== 2)
    throw new Error("views.js says its draws in another way");
  writeFileSync(
    v,
    was
      .replace(
        line,
        "slowestMs: { ...DRAWS.slow }, t98: { slowest: globalThis.__t98.slowest, parts: globalThis.__t98.parts, now: globalThis.__t98.now, pages: globalThis.__t98p.pages, cuts: globalThis.__t98p.cuts } }",
      )
      .replace(
        "const DRAWS =",
        `const P98 = globalThis.__t98p;
const top98 = (ms) => [ms, ...Object.entries(P98.now).sort((a, b) => b[1][0] - a[1][0]).slice(0, 16).map(([k, [m, n]]) => k + " " + m + "/" + n)].join("  ");
const DRAWS =`,
      )
      .replace(
        "  if (v.drawing) DRAWS.cut",
        '  if (v.drawing && v.roleName === "view") P98.cuts.push(v.drawing + " " + new Date().toISOString().slice(14, 23) + " " + top98(""));\n  if (v.roleName === "view") P98.now = {};\n  if (v.drawing) DRAWS.cut',
      )
      .replace(
        "  if (ms > (DRAWS.slow[name] ?? 0))",
        '  if (v.roleName === "view" && ms > (DRAWS.slow[name] ?? 0)) P98.pages[name] = top98(ms);\n  if (ms > (DRAWS.slow[name] ?? 0))',
      )
      .replace("if (text === DRAWS.said) return;", ""),
  );
}

/**
 * (--store) A stand-in live store in this program, holding what the real one held when a window last saved it whole
 * (<fleet home>/live): every machine's agents, plans and decisions, with the copy's own plan and ledger over them.
 */
async function startStore(saved: string): Promise<void> {
  const { FakeStore } = await import("../test/fake-live-store.ts");
  const { dockPassChanges, planChanges, recordChanges, liveKey } = await import(
    "../src/livestore-keys.ts"
  );
  const { writeJoin } = await import("../src/livestore-health.ts");
  const { ledgerPath, readLedger } = await import("../src/ledger.ts");
  const last = JSON.parse(readFileSync(join(saved, "last.json"), "utf8"));
  let whole = "";
  for (let i = 0; i < last.liveParts; i++)
    whole += readFileSync(join(saved, `part.${last.id}.${i}.json`), "utf8");
  // No path of the real projects goes into the window: each becomes one under the throwaway folder.
  const real = resolve(from as string);
  const above = real.slice(
    0,
    real.lastIndexOf(process.platform === "win32" ? "\\" : "/"),
  );
  const inJson = (p: string) => JSON.stringify(p).slice(1, -1);
  for (const [a, b] of [
    [inJson(above), inJson(root)],
    [above.replaceAll("\\", "/"), root.replaceAll("\\", "/")],
  ] as [string, string][])
    whole = whole.replaceAll(a, b);
  const machine = JSON.parse(
    readFileSync(join(saved, "..", "live-store", "join.json"), "utf8"),
  ).machine as string;
  const store = new FakeStore();
  const values = JSON.parse(whole).buckets as Record<
    string,
    Record<string, Rec>
  >;
  const now = new Date().toISOString();
  for (const [bucket, all] of Object.entries(values)) {
    const at = store.stream(bucket);
    for (const [key, v] of Object.entries(all)) {
      // As if every machine had been heard from just now, and its agents too.
      const live = (v as { live?: Rec } | null)?.live;
      if (bucket === "agents" && live) live.at = now;
      const beat = v?.watcher as Rec | undefined;
      if (bucket === "fleet" && beat) beat.lastPassAt = now;
      at.msgs.push({
        seq: ++at.last,
        subject: `$KV.${bucket}.${key}`,
        data: JSON.stringify(v),
        del: false,
      });
    }
  }
  const where = { machine, spacedock: "FleetCommand" };
  const plan = JSON.parse(
    readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8"),
  );
  const over = new Map<string, { bucket: string; value: unknown }>();
  for (const c of [
    ...dockPassChanges(where, {
      name: "FleetCommand",
      path: repo,
      portable: "~/FleetCommand",
      remote: "",
    } as Parameters<typeof dockPassChanges>[1]),
    ...planChanges(where, null, plan),
  ])
    if (c.op === "put")
      over.set(`${c.bucket} ${c.key}`, { bucket: c.bucket, value: c.value });
  for (const [b, at] of store.streams)
    at.msgs = at.msgs.filter(
      (m) =>
        !over.has(`${b.slice(3)} ${m.subject.split(".").slice(2).join(".")}`),
    );
  for (const [k, { bucket, value }] of over) {
    const at = store.stream(bucket);
    at.msgs.push({
      seq: ++at.last,
      subject: `$KV.${bucket}.${k.slice(bucket.length + 1)}`,
      data: JSON.stringify(value),
      del: false,
    });
  }
  for (const r of readLedger(ledgerPath(repo)).records)
    if (/^(message|approval|ship)\./.test(r.kind))
      for (const c of recordChanges(where, r))
        if (c.op === "append") store.log(liveKey(where, r.id), c.value);
  const server = Bun.serve<{ s: ReturnType<typeof store.connect> }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, srv) =>
      srv.upgrade(req, { data: { s: store.connect() } })
        ? undefined
        : new Response("a store for a proof", { status: 400 }),
    websocket: {
      backpressureLimit: 64 * 1024 * 1024,
      open(ws) {
        void (async () => {
          // All that is ready goes in one frame, as the real store's server sends it. A frame for each value took the window
          // 5 to 12 s a poll, past its limit with the real store's size: it said the store does not answer (T64).
          let ready: Uint8Array[] = [];
          for (;;) {
            const b = await ws.data.s.read();
            if (b === null) return;
            ready.push(b);
            if (ready.length > 1) continue;
            setImmediate(() => {
              ws.send(Buffer.concat(ready));
              ready = [];
            });
          }
        })();
      },
      message(ws, m) {
        ws.data.s
          .write(typeof m === "string" ? m : new TextDecoder().decode(m))
          .catch(() => {});
      },
      close: (ws) => ws.data.s.close(),
    },
  });
  writeJoin(fleetHome, {
    machine,
    hub: machine,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: now,
  });
  // The private core says the name the values are kept under.
  const state = join(
    (core?.env.LOCALAPPDATA ?? core?.env.XDG_STATE_HOME) as string,
    "herdr-core",
  );
  const file = readdirSync(state, { recursive: true })
    .map((x) => join(state, String(x)))
    .find((x) => basename(x) === "core.json");
  if (file === undefined) throw new Error("no core.json");
  const hc = which("hc");
  spawnSync(hc, ["server", "stop"], { env: core?.env, windowsHide: true });
  writeFileSync(
    file,
    JSON.stringify({
      ...JSON.parse(readFileSync(file, "utf8")),
      name: machine,
    }),
  );
  spawnSync(hc, ["server", "start"], { env: core?.env, windowsHide: true });
  // The stand-in asks for no password, so this window never reads the owner's.
  const f = join(appHome, "mods", "fleet-view", "livestart.js");
  const ask =
    "password: () => readSecretValue(SECRET_WINDOW, undefined, { urgent: true })";
  const js = readFileSync(f, "utf8");
  if (!js.includes(ask))
    throw new Error("livestart.js asks for its password in another way now");
  writeFileSync(
    f,
    js.replace(ask, 'password: async () => ({ ok: true, value: "made-up" })'),
  );
  note(
    `the stand-in store holds ${[...store.streams].map(([b, x]) => `${b} ${x.msgs.length}`).join(", ")}`,
  );
}

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
/** Never waited for with the thread held: the stand-in store in this program answers the window meanwhile. */
const run = (a: string[]) =>
  Bun.spawn([app, ...a], {
    env: env as Record<string, string>,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    timeout: 30_000,
  }).exited;
const shot = async (name: string) => {
  if ((await run(["shot", join(out, `${name}.png`)])) !== 0)
    note(`no picture ${name}`);
};
let opened = 0;
const LOOK = flag("look") === "standard" ? "fleet-view" : "fleet-view-lcars";
async function open(): Promise<void> {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t98-${process.pid}-${++opened}`,
  });
  for (let i = 0; (await run(["status"])) !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(250);
  }
  await run(["do", "layout.switch", "--name", LOOK]);
}
async function close(): Promise<void> {
  win?.close();
  win = undefined;
  await sleep(1500);
}
/** `ms`, with a frame asked for meanwhile: a window nobody sees draws only when asked. */
async function wait(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(300))
    await run(["shot", join(root, "scratch.png")]);
}
const kept = (): Rec => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
let cuts = 0;
const draws = (what: string) => {
  const d = kept()["mp.drawCuts"] as
    | {
        cut: Record<string, number>;
        slowestMs: Record<string, number>;
        t98?: unknown;
      }
    | undefined;
  const cut = Object.values(d?.cut ?? {}).reduce((n, x) => n + x, 0);
  cuts = Math.max(cuts, cut);
  note(
    `${what}: cut off ${cut ? JSON.stringify(d?.cut) : "none"}; longest draws (ms) ${JSON.stringify(d?.slowestMs ?? null)}`,
  );
  const link = kept()["mp.live"] as Rec | undefined;
  note(
    `  the live store: ${String(link?.phase ?? "none joined")}${link?.error ? `, ${String(link.error)}` : ""}`,
  );
  if (d?.t98) note(`  the chat's parts: ${JSON.stringify(d.t98)}`);
};
const go = (page: string) => run(["do", `fleet-view.${page}`]);

try {
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: repo },
  } as Parameters<typeof registerSpacedock>[0]);
  core = startCore(which("hc"), fleetHome);
  Object.assign(process.env, core.env);
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const said: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  const mod = flag("mod");
  if (mod)
    cpSync(mod, join(appHome, "mods", "fleet-view"), {
      recursive: true,
      force: true,
    });
  copy();
  if (has("parts")) timeParts();
  const saved = flag("store");
  if (saved) await startStore(saved);
  // The window comes up with the First Mate's own space open, as the owner's did.
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": SPACE,
      "mp.view": { kind: "project", slug: SPACE, tab: "overview" },
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 2000, 1300] }),
  );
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
  await open();
  if (has("pages")) {
    await wait(8000);
    const tabs =
      "overview tasks epics plan board agents activity prs machines settings";
    const kinds =
      "decisions mailbox spend map shipslog assimilations bugs templates limits topology machines services secrets settings clipboard artifacts dashboard";
    const pages = [
      ...tabs.split(" ").map((x) => `go:project:FleetCommand@${x}`),
      ...kinds.split(" ").map((x) => `go:${x}`),
      "projects-page",
      "tasks-page",
    ];
    const half = flag("half");
    const only = flag("only")?.split(",");
    for (const [i, p] of pages.entries()) {
      if (half !== undefined && i % 2 !== Number(half)) continue;
      if (only && !only.some((x) => p.endsWith(x))) continue;
      await go(p);
      await wait(4000);
      await shot(`page-${p.replace(/[^a-z-]+/gi, "-")}`);
    }
    await wait(5500);
    draws("every page");
  } else {
    await wait(5000);
    await shot("1-space-5s");
    // The owner's window holds the plan's decisions (hundreds), and the chat looks each question up in them: here they
    // are read by opening their page once.
    await go("go:decisions");
    await wait(9000);
    await go(`go:project:${SPACE}@overview`);
    await wait(8000);
    await shot("2-space-decisions-read");
    if (has("say")) {
      await go(
        "first-mate-say:Proof line of T98, typed in the First Mate's space.",
      );
      await wait(8000);
      await shot("2-space-line-sent-8s");
    }
    draws("the First Mate's space");
    if (!has("parts")) {
      await close();
      await open();
      await wait(5000);
      await shot("3-space-restart-5s");
      await wait(25000);
      await shot("4-space-restart-30s");
      draws("after a restart");
    }
    await go("go:project:FleetCommand@overview");
    await wait(5000);
    await shot("5-fleetcommand-5s");
    await wait(8000);
    draws("the FleetCommand space");
    if (!has("parts")) {
      await close();
      await open();
      await wait(5000);
      await shot("6-fleetcommand-restart-5s");
      await wait(25000);
      await shot("7-fleetcommand-restart-30s");
      draws("the FleetCommand space after a restart");
    }
  }
} finally {
  await close();
  core?.stop();
  // A program the window had started may hold a folder some seconds more, or end later and write its cache back into it
  // (the token counts did): the folders are looked at until they have stayed away for 6 s. Nothing private stays behind.
  for (let i = 0, away = 0; away < 12 && i < 60; i++) {
    for (const dir of [appHome, root])
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
      } catch {}
    away = existsSync(appHome) || existsSync(root) ? 0 : away + 1;
    await sleep(500);
  }
  note(`the copy is gone: ${!existsSync(root) && !existsSync(appHome)}`);
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
}
process.exit(cuts ? 1 : 0);
