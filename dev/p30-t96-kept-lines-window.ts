// Task P30.SS1.SH1.T96 proof, in the real Herdr window, never on the owner's screen (dev/proof-window.ts), with a Herdr home, a
// private core, a fleet home and a stand-in live store of its own:
//
//   bun dev/p30-t96-kept-lines-window.ts [.fleet/shots/P30.SS1.SH1.T96] [--mod <fleet-view folder>]
//
//   1. FleetCommand on three machines, at the size of 26 Dec 2026 (this one 201 main lines and 2000 reports, the others 36
//      and 24), every word made up: the First Mate's space lists the lines of all three.
//   2. The First Mate ends and leaves its shell. Three lines are sent: none is typed into the shell, all are shown as kept.
//   3. The live store is gone and the window starts again: every line still stands, and the note says why none is new.
//   4. The First Mate is started in that shell: it gets the three lines once, in order.
// --mod draws with another FleetView (main's, to see the fault). About 105 s.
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
const out = resolve(
  args[0] && !args[0].startsWith("--")
    ? args[0]
    : ".fleet/shots/P30.SS1.SH1.T96",
);
mkdirSync(out, { recursive: true });
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ft96-")));
const appHome = realpathSync.native(mkdtempSync(join(tmpdir(), "fh96-")));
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
const { chatLogPath, chatFromLedger } = await import("../src/chat-log.ts");
const { ledgerPath } = await import("../src/ledger.ts");
const { writeJoin } = await import("../src/livestore-health.ts");
const { dockPassChanges, recordChanges, liveKey } = await import(
  "../src/livestore-keys.ts"
);
const { FakeStore } = await import("../test/fake-live-store.ts");

const SPACE = "herdr-fleet-hq";
const HERE = "pc";
const OTHERS = ["macstudio", "rog"];
const LINES = ["Kept line one?", "Kept line two?", "Kept line three?"];
const t0 = Date.now();
const log: string[] = [];
const note = (l: string) => {
  log.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l}`);
  console.log(log.at(-1));
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};
const which = (name: string) =>
  spawnSync(
    process.platform === "win32" ? "where" : "sh",
    process.platform === "win32" ? [name] : ["-c", `command -v ${name}`],
    { encoding: "utf8" },
  )
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, fleetHome);
Object.assign(process.env, core.env);
const env = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
} as Record<string, string>;
/** Never waited for with the thread held: the stand-in store in this program answers the window meanwhile. */
const run = async (program: string, a: string[]) => {
  const p = Bun.spawn([program, ...a], {
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const text = await new Response(p.stdout).text();
  return { code: await p.exited, text };
};
const act = (a: string) => run(app, ["do", a]);
const shot = async (name: string) => {
  const r = await run(app, ["shot", join(out, `${name}.png`)]);
  note(`picture ${name}: ${r.code === 0 ? "made" : "FAILED"}`);
};

type Rec = {
  v: number;
  id: string;
  ts: string;
  kind: string;
  actor: string;
  data: Record<string, unknown>;
};
let n = 0;
const rec = (kind: string, minutesAgo: number, data: Rec["data"]): Rec => ({
  v: 1,
  id: `t96-${++n}`,
  ts: new Date(t0 - minutesAgo * 60_000).toISOString(),
  kind,
  actor: String(data.from ?? "proof"),
  data,
});
/** One machine's ledger: `main` lines of the owner and the First Mate in turn, spread over a day, and `reports`. */
const ledgerOf = (machine: string, main: number, reports: number): Rec[] => {
  const all: Rec[] = [];
  for (let i = 0; i < main; i++)
    all.push(
      rec("message.say", 30 + (1400 * (main - i)) / main, {
        from: i % 4 === 0 ? "ty" : "first-mate",
        to: i % 4 === 0 ? "first-mate" : "admiral",
        text: `Proof line ${i + 1} written on ${machine}.`,
      }),
    );
  for (let i = 0; i < reports; i++)
    all.push(
      rec("ship.report", 5 + (1400 * (reports - i)) / reports, {
        from: "cmd-P1.SS1.SH1.T1",
        task: "P1.SS1.SH1.T1",
        state: "working",
        line: `Proof report ${i + 1}: ${"made-up words ".repeat(8)}`,
      }),
    );
  return all.sort((a, b) => a.ts.localeCompare(b.ts));
};

let win: ProofWindow | undefined;
let opened = 0;
const openWindow = async (look: string) => {
  win = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t96-${process.pid}-${++opened}`,
    show: false,
  });
  for (let i = 0; (await run(app, ["status"])).code !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  await run(app, ["do", "layout.switch", "--name", look]);
  await sleep(7000);
  await act(`fleet-view.go:project:${SPACE}@overview`);
  await sleep(9000);
};
const closeWindow = async () => {
  win?.close();
  win = undefined;
  await sleep(2500);
};
const gen = join(appHome, "mods", "fleet-view", ".gen");
/** The list the chat drew and saved last: how many lines of each machine are in it. */
const listed = () => {
  const f = join(gen, "chat-last", "local_first-mate-chat.json");
  const events = existsSync(f)
    ? (JSON.parse(readFileSync(f, "utf8")).events as { text?: string }[])
    : [];
  return Object.fromEntries(
    [HERE, ...OTHERS].map((m) => [
      m,
      events.filter((e) => String(e.text).endsWith(`written on ${m}.`)).length,
    ]),
  );
};
const got = join(root, "received.txt");
const end = join(root, "end");
const received = () =>
  existsSync(got) ? readFileSync(got, "utf8").split("\n").filter(Boolean) : [];
const mate = `& '${process.execPath}' '${resolve(import.meta.dir, "p30-t96-fake-first-mate.ts")}' '${got}' '${end}'`;
let address = "";
const screen = async () =>
  (await run(hc, ["read", "--lines", "200", address])).text;
let server: ReturnType<typeof Bun.serve> | undefined;

try {
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
  registerSpacedock({
    spacedock: { name: "FleetCommand", path: repo },
  } as Parameters<typeof registerSpacedock>[0]);
  const own = ledgerOf(HERE, 201, 2000);
  const text = own.map((r) => `${JSON.stringify(r)}\n`).join("");
  writeFileSync(ledgerPath(repo), text);
  writeFileSync(chatLogPath(ledgerPath(repo)), chatFromLedger(text));

  const store = new FakeStore();
  const now = new Date().toISOString();
  for (const machine of [HERE, ...OTHERS]) {
    const where = { machine, spacedock: "FleetCommand" };
    store.put("fleet", `${machine}._.machine`, {
      name: machine,
      version: "0.0.0",
      watcher: { lastPassAt: now },
    });
    for (const c of dockPassChanges(where, {
      name: "FleetCommand",
      path: machine === HERE ? repo : "/proof/FleetCommand",
      portable: "~/FleetCommand",
      remote: "",
    } as Parameters<typeof dockPassChanges>[1]))
      if (c.op === "put") store.put(c.bucket, c.key, c.value);
    const rows =
      machine === HERE
        ? own
        : ledgerOf(machine, machine === "rog" ? 24 : 36, 60);
    for (const r of rows)
      for (const c of recordChanges(where, r as never))
        if (c.op === "append") store.log(liveKey(where, r.id), c.value);
  }
  // The newest lines of the log are this machine's reports, as on 26 Dec.
  const logs = store.streams.get("LOG");
  logs?.msgs.sort(
    (a, b) =>
      Number(a.subject.startsWith(`log.${HERE}.`)) -
      Number(b.subject.startsWith(`log.${HERE}.`)),
  );
  for (const [i, m] of (logs?.msgs ?? []).entries()) m.seq = i + 1;
  const srv = Bun.serve<{ s: ReturnType<typeof store.connect> }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, s) =>
      s.upgrade(req, { data: { s: store.connect() } })
        ? undefined
        : new Response("a store for a proof", { status: 400 }),
    websocket: {
      backpressureLimit: 64 * 1024 * 1024,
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
        ws.data.s
          .write(typeof m === "string" ? m : new TextDecoder().decode(m))
          .catch(() => {});
      },
      close: (ws) => ws.data.s.close(),
    },
  });
  server = srv;
  writeJoin(fleetHome, {
    machine: HERE,
    hub: HERE,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: srv.port as number,
    joinedAt: now,
  });
  // The private core says the name the values are kept under.
  const state = join(
    (core.env.LOCALAPPDATA ?? core.env.XDG_STATE_HOME) as string,
    "herdr-core",
  );
  const file = readdirSync(state, { recursive: true })
    .map((x) => join(state, String(x)))
    .find((x) => basename(x) === "core.json");
  if (file === undefined) throw new Error("no core.json");
  spawnSync(hc, ["server", "stop"], { env, windowsHide: true });
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), name: HERE }),
  );
  spawnSync(hc, ["server", "start"], { env, windowsHide: true });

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
  if (mod) {
    rmSync(join(appHome, "mods", "fleet-view"), { recursive: true });
    cpSync(mod, join(appHome, "mods", "fleet-view"), { recursive: true });
    note(`FleetView from ${mod}`);
  }
  // The stand-in store asks for no password, so this window never reads the owner's.
  const f = join(appHome, "mods", "fleet-view", "livestart.js");
  const ask = "password: () => readSecretValue(SECRET_WINDOW)";
  const js = readFileSync(f, "utf8");
  if (!js.includes(ask))
    throw new Error("livestart.js asks for its password in another way now");
  writeFileSync(
    f,
    js.replace(ask, 'password: async () => ({ ok: true, value: "made-up" })'),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      // The fleet home of an earlier window: the first one guesses, and finds the real FleetCommand.
      "fv.copyHome": fleetHome.replaceAll("\\", "/"),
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
      const t = await client.call("terminal.run", {
        argv: [which("pwsh"), "-NoLogo", "-NoProfile", "-NoExit"],
        name: "first-mate",
        cwd: root,
        labels: {
          "fleet.role": "first-mate",
          "fleet.class": "claude-code",
          "herdr.space": "fleet-hq",
          "herdr.tab": "first-mate",
        },
        no_parent: true,
      } as never);
      address = (t as { address: string }).address;
      return 0;
    },
    "terminal.run",
  );
  await sleep(2500);
  await run(hc, ["send", address, mate]);
  await sleep(2500);

  note("---- 1. three machines");
  await openWindow("fleet-view");
  for (let i = 0; i < 60 && listed().rog === 0; i++) await sleep(500);
  await sleep(1500);
  await shot("1-three-machines");
  const first = listed();
  note(`lines listed: ${JSON.stringify(first)}`);
  check(
    first.macstudio === 36 && first.rog === 24,
    "every main line of the two other machines is listed",
  );
  await act("fleet-view.first-mate-say:Is it there?");
  await sleep(6000);
  check(
    received().length === 1 && received()[0]?.endsWith("Is it there?") === true,
    "a line to a running First Mate arrives",
  );

  note("---- 2. the First Mate ends, three lines are sent");
  writeFileSync(end, "");
  await sleep(2500);
  const left = JSON.parse((await run(hc, ["get", "--json", address])).text);
  note(
    `its terminal ${address}: ${basename(left.argv[0])}, status ${JSON.stringify(left.status?.state ?? null)}`,
  );
  const before = received().length;
  for (const l of LINES) {
    await act(`fleet-view.first-mate-say:${l}`);
    await sleep(2500);
  }
  await sleep(4000);
  await shot("2-first-mate-ended");
  check(
    !/Kept line/.test(await screen()) && received().length === before,
    "none of the three was typed into the shell",
  );

  note("---- 3. the live store is gone and the window starts again");
  srv.stop(true);
  await closeWindow();
  await openWindow("fleet-view");
  await shot("3-restarted-others-away");
  const again = listed();
  note(`lines listed: ${JSON.stringify(again)}`);
  check(
    again.macstudio === 36 && again.rog === 24,
    "the other machines' lines still stand after the restart",
  );
  check(!/Kept line/.test(await screen()), "still nothing in the shell");

  note("---- 4. the First Mate is started again in that shell");
  rmSync(end);
  await run(hc, ["send", address, mate]);
  for (let i = 0; i < 60 && received().length < before + 3; i++)
    await sleep(500);
  await sleep(4000); // and none a second time
  await shot("4-first-mate-back");
  const after = received().slice(before);
  for (const l of after) note(`  received: ${l}`);
  check(
    after.length === 3 && LINES.every((l, i) => after[i]?.endsWith(l)),
    "all three arrived once, in order",
  );
  await closeWindow();
  await openWindow("fleet-view-lcars");
  await shot("5-lcars");
  check(received().length === before + 3, "a restart sends none again");
} finally {
  await closeWindow();
  server?.stop(true);
  core.stop();
  note(failed ? `${failed} check(s) FAILED` : "every check passed");
  writeFileSync(join(out, "run-log.txt"), log.join("\n"));
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
