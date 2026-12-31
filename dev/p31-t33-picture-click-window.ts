// Task P31.SS1.SH1.T33 proof (Windows): the real Herdr window, SHOWN, with this checkout's FleetView, on a throwaway fleet with a
// private core, a Herdr home and a fleet home of its own. One chat line carries two pictures: one whose file is there, one
// whose file is gone. All names and files are made up. The window is driven by a command file, so a reader can look at a
// frame before each real click:
//   bun dev/p31-t33-picture-click-window.ts <out folder>
// then write one line at a time to <out>/cmd.txt:  shot <name> | quit
// The real clicks are made by dev/p31-t33-click.ps1 (it reads the idle time first and refuses when someone is at the machine).
import { spawnSync } from "node:child_process";
import {
  existsSync,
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
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p31-t33-shots");
mkdirSync(out, { recursive: true });
const tree = realpathSync(mkdtempSync(join(tmpdir(), "fc-p31t33-")));
const home = join(tree, "home");
const appHome = join(tree, "herdr");
const proj = join(tree, "FleetDemo");
for (const d of [home, appHome, proj]) mkdirSync(d, { recursive: true });
process.env.FLEET_HOME = home;

const { commission } = await import("../src/commission.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { appendEvent } = await import("../src/ledger.ts");

spawnSync("git", ["init", "-q", proj]);
spawnSync("git", [
  "-C",
  proj,
  "-c",
  "user.email=p@x",
  "-c",
  "user.name=p",
  "commit",
  "-q",
  "--allow-empty",
  "-m",
  "start",
]);
commission(proj);

// A picture (a 64 x 64 red square) in the fleet home's chat-files, as staging keeps it; and the path of one that is not there.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQ0AAAgEIPcvfRoYwwOa6Hr9JkA0JSEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISHhA/wA7Twm6g6mS4wAAAAASUVORK5CYII=",
  "base64",
);
const there = join(home, "chat-files", "20261230-120000-abcdef01", "shot.png");
const gone = join(home, "chat-files", "20261230-120001-abcdef02", "lost.png");
mkdirSync(join(home, "chat-files", "20261230-120000-abcdef01"), {
  recursive: true,
});
writeFileSync(there, png);
await appendEvent(proj, {
  kind: "message.say",
  actor: "first-mate",
  data: {
    from: "first-mate",
    to: "admiral",
    text: `Here are two pictures. [attached] shot.png (${png.length} B): ${there} [attached] lost.png (900 B): ${gone}`,
  },
});

const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, home);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
let pw: ProofWindow | undefined;
try {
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
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1500, 1000] }),
  );
  pw = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t33-${process.pid}`,
    show: true,
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(5000);
  run(["do", "fleet-view.go:project:FleetDemo@overview"]);
  await sleep(8000);
  writeFileSync(join(out, "pid.txt"), String(pw.pid ?? ""));
  console.log(
    `READY pid=${pw.pid} how=${pw.how} file-there=${there} file-gone=${gone}`,
  );
  const cmdFile = join(out, "cmd.txt");
  writeFileSync(cmdFile, "");
  let done = 0;
  for (;;) {
    await sleep(500);
    const lines = readFileSync(cmdFile, "utf8").split(/\r?\n/).filter(Boolean);
    while (done < lines.length) {
      const [verb, arg] = (lines[done++] as string).split(" ");
      if (verb === "quit") throw new Error("quit");
      if (verb === "shot") {
        run(["shot", join(out, `${arg}.png`)]);
        console.log(`frame ${arg}`);
      }
    }
  }
} catch (e) {
  if ((e as Error).message !== "quit") console.log(`FAILED ${e}`);
} finally {
  run(["do", "app.quit"]);
  await sleep(1500);
  pw?.close();
  core.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
  console.log(`closed; tree removed: ${!existsSync(tree)}`);
}
