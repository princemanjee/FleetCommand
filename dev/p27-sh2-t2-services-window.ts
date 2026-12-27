// Task P27.SS1.SH2.T2 proof: the real Herdr window, never shown, on Machines > Services while the live store's primary is
// killed and comes back. The stores are two throwaway containers and the machines are made up (test/two-stores.ts); the
// window has a Herdr home, a terminal core and a fleet home of its own. Its fleetctl is this checkout's, except that the
// store's password is the throwaway one, so no secret of this machine is read.
//   bun dev/p27-sh2-t2-services-window.ts <out folder>          (on the Mac; about a minute)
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
import { createFeed } from "../src/livestore-feed.ts";
import { readCharge } from "../src/livestore-health.ts";
import {
  docker,
  freePort,
  MACHINES,
  makeMachine,
  PASSWORD,
  startKeepers,
  startStore,
} from "../test/two-stores.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p27-sh2-t2-shots");
mkdirSync(out, { recursive: true });
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const which = (p: string) =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split("\n")[0]
    ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;

const root = mkdtempSync(join(tmpdir(), "p27bk-window-"));
const appHome = mkdtempSync(join(tmpdir(), "fh-p27bk-"));
const home = (m: string) => join(root, m);
const ports = {
  ...{ mac: await freePort(), rog: await freePort() },
  ...{ macWs: await freePort(), rogWs: await freePort() },
};
for (const m of MACHINES) {
  mkdirSync(home(m));
  makeMachine(home(m), m, ports);
}
const boxes: string[] = [];
let win: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let keepers: ReturnType<typeof startKeepers> = [];
const feed = createFeed({
  fleetHome: home("pc"),
  password: async () => PASSWORD,
  spacedocks: () => [],
  machinePass: () => ({ version: "0", os: "darwin", reachable: true }) as never,
});
let feeding = true;
const until = async (what: string, f: () => boolean, ms = 60_000) => {
  for (const end = Date.now() + ms; !f(); await Bun.sleep(200))
    if (Date.now() > end) throw new Error(`waited too long for: ${what}`);
};
try {
  boxes.push(await startStore(home("mac"), "mac", ports.mac, ports.macWs));
  boxes.push(await startStore(home("rog"), "rog", ports.rog, ports.rogWs));
  keepers = startKeepers(home);
  void (async () => {
    while (feeding) {
      await feed?.pass();
      await Bun.sleep(500);
    }
  })();
  core = startCore(which("hc"), home("pc"));
  const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  const run = (a: string[]) =>
    spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(top, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  const cli = join(root, "fleetctl");
  writeFileSync(
    cli,
    `#!/bin/sh\ncase "$*" in *"secret get"*) echo ${PASSWORD}; exit 0;; esac\nexec "${process.execPath}" "${join(top, "src", "cli.ts")}" "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(appHome, "mods", "fleet-view", "fleetctl.json"),
    JSON.stringify({ command: cli, args: [] }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  await until("mac leads", () => readCharge(home("pc"))?.holder === "mac");
  const name = `fc-proof-p27bk-${process.pid}`;
  win = openProofWindow({ app, env, appHome, name });
  await until("the window", () => run(["status"]).status === 0);
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await Bun.sleep(4_000);
  const link = () => {
    try {
      return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
        "mp.live"
      ];
    } catch {
      return undefined;
    }
  };
  const shot = async (n: string, holder: string) => {
    await until(
      `${holder} leads`,
      () => readCharge(home("pc"))?.holder === holder,
    );
    // The window looks every 12 s whether the store moved.
    const port = holder === "mac" ? ports.macWs : ports.rogWs;
    await until(
      `the window's link at ${holder}`,
      () =>
        link()?.phase === "live" && String(link()?.host).endsWith(`:${port}`),
      40_000,
    ).catch((e) => console.log(`${e.message}: ${JSON.stringify(link())}`));
    // The page stays open and nothing presses Refresh: it has to follow the store by itself.
    if (holder === "mac" && n.startsWith("1"))
      run(["do", "fleet-view.services:all"]);
    // A window nobody sees draws only when a frame is asked for.
    for (let i = 0; i < 6; i++, await Bun.sleep(1_000))
      run(["shot", join(root, "scratch.png")]);
    const r = run(["shot", join(out, `${n}.png`)]);
    console.log(
      `${n}: ${r.status === 0 ? "ok" : r.stderr}; the link: ${JSON.stringify({ phase: link()?.phase, host: link()?.host })}`,
    );
  };
  await shot("1-primary-in-charge", "mac");
  docker("kill", boxes[0] as string);
  await shot("2-backup-in-charge", "rog");
  docker("start", boxes[0] as string);
  await shot("3-primary-again", "mac");
} finally {
  feeding = false;
  win?.close();
  await Promise.all(keepers.map((k) => k.stop()));
  feed?.close();
  core?.stop();
  for (const b of boxes) spawnSync("docker", ["rm", "-f", "-v", b]);
  for (const d of [root, appHome])
    rmSync(d, { recursive: true, force: true, maxRetries: 5 });
}
