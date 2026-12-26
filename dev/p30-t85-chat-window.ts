// Task P30.SS1.SH1.T85 window proof: an order carried to its agent's machine is in both machines' inboxes, and the
// agent's chat must show it once, on the machine that sent it and on the one that got it. The real herdr-app, hidden and off screen (dev/proof-window.ts), with a
// Herdr home, a fleet home, a private core and a throwaway project of its own, joined to a store in this program's
// memory. The store holds what the watchers of two machines put for four orders: two carried to the other machine, one
// only there, one carried here. The window signs in with this machine's own window password, as the other
// proofs do: only the secret's name record is copied, and the store here is the only one it is given to.
//   bun dev/p30-t85-chat-window.ts <out folder>
// Takes one picture in each layout, chat-fleet-view.png and chat-lcars.png. Under a minute.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { selfCore } from "../src/fleet-roster.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { sendInbox } from "../src/inbox.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { SECRET_WINDOW, writeJoin } from "../src/livestore-health.ts";
import { nameToken, recordChanges } from "../src/livestore-keys.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import { FakeStore } from "../test/fake-live-store.ts";
import { SAMPLE_PLAN, SHIP, startCore, TASK } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t85-chat");
mkdirSync(out, { recursive: true });
const platform = process.platform as Platform;
const hc = resolveProgram("hc", {
  platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const FAR = "farbox";
const DOCK = "demo-dock";

const t0 = Date.now();
const note = (s: string) =>
  console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-t85-win-")));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const dock = join(tree, DOCK);
for (const d of [join(home, "live-store"), appHome, dock])
  mkdirSync(d, { recursive: true });
const names = JSON.parse(
  readFileSync(join(getFleetHome({}), "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(names.filter((x) => x.name === SECRET_WINDOW)),
);
let env: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
};

function call(program: string, args: string[], cwd = dock): string {
  const r = spawnSync(program, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  if (r.status !== 0)
    throw new Error(`${args.slice(0, 4).join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}
const status = () =>
  spawnSync(app, ["status"], {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });

const store = new FakeStore();
const server = Bun.serve<{ s: ReturnType<FakeStore["connect"]> }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (req, srv) =>
    srv.upgrade(req, { data: { s: store.connect() } })
      ? undefined
      : new Response("t85 proof store", { status: 400 }),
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
    close: (ws) => ws.data.s.close(),
  },
});

let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let ok = false;
try {
  call("git", ["init", "-q", "-b", "main"]);
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  call("git", [...who, "commit", "-q", "--allow-empty", "-m", "init"]);
  const fleetctl = (...a: string[]) => call(process.execPath, [cli, ...a]);
  fleetctl("commission", dock);
  writeFileSync(join(tree, "plan.json"), JSON.stringify(SAMPLE_PLAN));
  fleetctl("plan", "import", join(tree, "plan.json"));
  fleetctl(
    ...["task", "add", "--parent", SHIP, "--id", TASK],
    ...["--title", "A job on another machine", "--desc", "Try it: read it."],
  );

  core = startCore(hc, home);
  env = {
    ...env,
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
  };
  const session = await connectHc({ env });
  const self = await selfCore(createHcClient(session));
  session.close();
  if (self === null) throw new Error("the private core says no name");
  const here = nameToken(self.name);
  writeJoin(home, {
    machine: here,
    hub: here,
    host: "127.0.0.1",
    tcpPort: 1,
    wsPort: server.port as number,
    joinedAt: new Date().toISOString(),
  });
  for (const m of [here, FAR])
    store.put("fleet", `${m}._.machine`, {
      reachable: true,
      version: getVersion(),
      os: "x",
      watcher: { lastPassAt: new Date().toISOString() },
    });

  // What each machine's watcher puts for its own ledger's records.
  let n = 0;
  const put = (machine: string, kind: string, data: object) => {
    const record = {
      v: 1,
      id: `t85-${++n}`,
      ts: new Date(Date.now() - 600_000 + n * 1000).toISOString(),
      kind,
      actor: "supervisor",
      data: { task: TASK, ...data },
    };
    for (const c of recordChanges(
      { machine, spacedock: DOCK } as never,
      record as never,
    ))
      if (c.bucket === "log" && c.op === "append") store.log(c.key, c.value);
  };
  // This machine's own inbox too, as the window reads it beside the store.
  const own = (o: { request: string; text: string }, origin?: string) =>
    sendInbox(dock, TASK, o.text, {
      request: o.request,
      from: "captain",
      ...(origin === undefined ? {} : { origin }),
    });
  const one = { request: "q1", text: "ORDER ONE: sent here, read there" };
  const two = { request: "q2", text: "ORDER TWO: sent here, not read yet" };
  const three = { request: "q3", text: "ORDER THREE: only on the other one" };
  const four = { request: "q4", text: "ORDER FOUR: sent there, carried here" };
  for (const o of [one, two]) {
    put(here, "inbox.accepted", o);
    put(FAR, "inbox.accepted", o);
    await own(o);
  }
  put(FAR, "inbox.delivered", { request: "q1", by: "hook" });
  put(here, "inbox.delivered", { request: "q1", by: "carry" });
  put(FAR, "inbox.accepted", three);
  put(FAR, "inbox.accepted", four);
  put(here, "inbox.accepted", four);
  await own(four, FAR);

  const said: string[] = [];
  const installed = runInstallCommand(["ui"], {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (installed !== 0) throw new Error(`install ui: ${said.join("\n")}`);
  const slug = `local:${DOCK}`;
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  for (const layout of ["fleet-view", "fleet-view-lcars"]) {
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        "mp.project": slug,
        "fv.copyHome": home,
        layout,
      }),
    );
    win = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-proof-t85-${layout}-${process.pid}`,
      show: showWindowFlag(),
    });
    for (let i = 0; status().status !== 0; i++) {
      if (i > 60) throw new Error("no window");
      await sleep(300);
    }
    call(app, ["do", `fleet-view.go:project:${slug}`]);
    const phase = () =>
      (
        JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
          "mp.live"
        ] as { phase?: string } | undefined
      )?.phase;
    for (let i = 0; phase() !== "live"; i++) {
      if (i > 80) throw new Error(`the store was not read: ${phase()}`);
      await sleep(250);
    }
    call(app, ["do", `fleet-view.chat-pick:cmd-${TASK}`]);
    await sleep(5000);
    const name = `chat-${layout.replace("fleet-view-", "")}.png`;
    call(app, ["shot", join(out, name)]);
    const errors = status().stdout.match(/"errors": \[[^\]]*\]/)?.[0];
    note(`${name}; the window reports ${errors}`);
    if (errors !== '"errors": []') throw new Error("the window has errors");
    win.close();
    win = undefined;
    await sleep(1500);
  }
  ok = true;
} catch (e) {
  note(`FAIL ${e instanceof Error ? e.message : String(e)}`);
} finally {
  win?.close();
  await sleep(500);
  core?.stop();
  void server.stop(true);
  await sleep(1000);
  try {
    rmSync(tree, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 250,
    });
  } catch {
    note(`left behind: ${tree}`);
  }
}
note(ok ? "pictures taken: look at them" : "FAILED");
process.exit(ok ? 0 : 1);
