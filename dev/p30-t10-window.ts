// Task P30.SS1.SH1.T10 proof: the real FleetView window (hidden, off screen, through dev/proof-window.ts) against a throwaway
// live store whose agents are this Mac's own `fleetctl agent ls --json` rows, each put under FOUR spacedocks (every
// spacedock of a fleet lists the same agents; that is what made "Agents working" read 31 beside 1 running agent).
// For each of the Dashboard, the Agent map, the Topology and the Agents explorer: a frame while the store is live, then the
// store stopped and a frame under the "not answering" banner (the values must hold, never blank or zero).
// Also records: fleetctl agent ls rows / working, and the Map's own "<n> working" line (shared mp.mapSub).
//   bun dev/p30-t10-window.ts <out folder>      (run on the Mac; Docker and the store tools are there)
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t10-shots");
mkdirSync(out, { recursive: true });
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { renderUsersConf } = await import("../src/livestore-users.ts");
const { connectNats, ensureBucket, kvPut } = await import(
  "../src/livestore-nats.ts"
);
const { getFleetHome } = await import("../src/fleet-home.ts");
if (process.platform !== "darwin")
  throw new Error("run this on the Mac (Docker and the store are there)");
const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const realHome = getFleetHome({});
const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log(s);
};
const freePort = () =>
  new Promise<number>((res) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

// ---- what fleetctl agent ls says right now: the numbers the screens must match
type Row = {
  address?: string;
  name: string;
  class?: string;
  status?: string;
  task?: string;
};
const ls = spawnSync(process.execPath, [cli, "agent", "ls", "--json"], {
  encoding: "utf8",
  timeout: 60_000,
});
const rows = (JSON.parse(ls.stdout || "[]") as Row[]).filter(
  (r) => r.address && r.address !== "-",
);
const lsWorking = rows.filter((r) => r.status === "working").length;
note(`fleetctl agent ls: ${rows.length} running agents, ${lsWorking} working`);
for (const r of rows) note(`  ${r.address} ${r.name} ${r.status}`);

const tree = mkdtempSync(join(tmpdir(), "fc-t10-"));
const home = join(tree, "home");
mkdirSync(join(home, "live-store"), { recursive: true });
const records = JSON.parse(
  readFileSync(join(realHome, "secrets.json"), "utf8"),
) as { name: string }[];
writeFileSync(
  join(home, "secrets.json"),
  JSON.stringify(records.filter((r) => r.name === "livestore-window")),
);
const realJoin = JSON.parse(
  readFileSync(join(realHome, "live-store", "join.json"), "utf8"),
) as { machine: string };
const machine = realJoin.machine;
const pw = spawnSync(
  process.execPath,
  [cli, "secret", "get", "livestore-window"],
  {
    encoding: "utf8",
  },
);
if (pw.status !== 0)
  throw new Error("no livestore-window secret on this machine");
const windowPw = pw.stdout.replace(/\r?\n$/, "");
const feedPw = `feed-${Math.random().toString(36).slice(2)}`;
const users = mkdtempSync(join(tmpdir(), "t10-users-"));
writeFileSync(
  join(users, "users.conf"),
  renderUsersConf([
    {
      machine,
      feedHash: await Bun.password.hash(feedPw, {
        algorithm: "bcrypt",
        cost: 6,
      }),
      windowHash: await Bun.password.hash(windowPw, {
        algorithm: "bcrypt",
        cost: 6,
      }),
    },
  ]),
);
const tcp = await freePort();
const wsp = await freePort();
const name = `fleet-live-store-t10-proof-${tcp}`;
const conf = resolve(
  import.meta.dir,
  "..",
  "containers",
  "live-store",
  "nats.conf",
);

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let appHome = "";
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (n: string) => {
  const f = join(out, `${n}.png`);
  const r = run(["shot", f]);
  note(`frame: ${n}.png ${r.status === 0 ? "" : r.stderr}`);
};
const shared = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
async function until(f: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) {
      note(`NOT SEEN within ${ms} ms: ${what}`);
      return false;
    }
    await sleep(250);
  }
  note(`seen after ${Date.now() - t0} ms: ${what}`);
  return true;
}
async function openWindow(tag: string, pageView: Record<string, string>) {
  appHome = mkdtempSync(join(tmpdir(), `fh-t10-${tag}-`));
  core = startCore(hc, home);
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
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
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished", "mp.view": pageView }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t10-${tag}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  await sleep(1500);
  core?.stop();
  kid = undefined;
  core = undefined;
}
const phase = () => String(shared("mp.live")?.phase);

try {
  const started = spawnSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      name,
      "-p",
      `127.0.0.1:${tcp}:4222`,
      "-p",
      `127.0.0.1:${wsp}:8080`,
      "-v",
      `${conf}:/etc/nats/nats.conf:ro`,
      "-v",
      `${users}:/etc/nats/users:ro`,
      "nats:2.15.4-alpine",
      "--config",
      "/etc/nats/nats.conf",
    ],
    { encoding: "utf8" },
  );
  if (started.status !== 0) throw new Error(`docker: ${started.stderr}`);
  let feed: Awaited<ReturnType<typeof connectNats>> | undefined;
  for (let i = 0; i < 50 && !feed; i++)
    feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
      user: `${machine}-feed`,
      pass: feedPw,
    }).catch(async () => {
      await sleep(200);
      return undefined;
    });
  if (!feed) throw new Error("the throwaway store did not start");
  for (const b of ["fleet", "decisions", "tasks", "agents", "spacedocks"])
    await ensureBucket(feed, b);
  await kvPut(
    feed,
    "fleet",
    `${machine}._.machine`,
    JSON.stringify({ reachable: true, name: machine }),
  );
  const token = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
  const SD = ["ProofAlpha", "ProofBeta", "ProofGamma", "ProofDelta"];
  for (const sd of SD) {
    await kvPut(
      feed,
      "spacedocks",
      `${machine}.${sd}.listing`,
      JSON.stringify({
        name: sd,
        path: `/proof/${sd}`,
        remote: `github.com/x/${sd}`,
      }),
    );
    await kvPut(
      feed,
      "tasks",
      `${machine}.${sd}.plan`,
      JSON.stringify({ title: `${sd} plan` }),
    );
    // The same agents under every spacedock, as the fleet-wide registry lists them.
    for (const r of rows)
      await kvPut(
        feed,
        "agents",
        `${machine}.${sd}.${token(r.name)}`,
        JSON.stringify({
          name: r.name,
          rank: r.name === "first-mate" ? "first-mate" : "commander",
          task: r.task ?? "",
          terminal: String(r.address),
          live: {
            status:
              r.status === "working"
                ? "working"
                : r.status === "done"
                  ? "done"
                  : "idle",
          },
        }),
      );
  }
  note(
    `seeded: ${rows.length} agents under each of ${SD.length} spacedocks = ${rows.length * SD.length} agent records`,
  );
  writeFileSync(
    join(home, "live-store", "join.json"),
    JSON.stringify({
      machine,
      hub: "local",
      host: "127.0.0.1",
      tcpPort: tcp,
      wsPort: wsp,
      joinedAt: new Date().toISOString(),
    }),
  );

  for (const [tag, view] of [
    ["dashboard", { kind: "dashboard" }],
    ["map", { kind: "map" }],
    ["topology", { kind: "topology" }],
    ["agents", { kind: "templates" }],
  ] as const) {
    await openWindow(tag, view);
    await until(() => phase() === "live", 60_000, `${tag}: the window is live`);
    await sleep(75_000);
    shot(`${tag}-1-live`);
    note(
      `${tag}: Map line (shared mp.mapSub) = ${JSON.stringify(shared("mp.mapSub"))} (agent ls working = ${lsWorking})`,
    );
    feed.close();
    spawnSync("docker", ["stop", "-t", "1", name]);
    await until(
      () => phase() === "down",
      170_000,
      `${tag}: the window saw the store stop`,
    );
    await sleep(6000);
    shot(`${tag}-2-store-stopped-banner`);
    note(
      `${tag}: after the stop mp.mapSub = ${JSON.stringify(shared("mp.mapSub"))}`,
    );
    await closeWindow();
    spawnSync("docker", ["start", name]);
    feed = undefined;
    for (let i = 0; i < 50 && !feed; i++)
      feed = await connectNats(`nats://127.0.0.1:${tcp}`, {
        user: `${machine}-feed`,
        pass: feedPw,
      }).catch(async () => {
        await sleep(200);
        return undefined;
      });
    if (!feed) throw new Error("the store did not come back");
  }
} finally {
  if (kid) await closeWindow();
  spawnSync("docker", ["rm", "-f", name]);
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  rmSync(users, { recursive: true, force: true });
  rmSync(tree, { recursive: true, force: true });
}
