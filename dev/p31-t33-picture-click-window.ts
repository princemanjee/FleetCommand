// Task P31.SS1.SH1.T33 and T35 proof: the real Herdr window with this checkout's FleetView, on a throwaway fleet with a
// private core, a Herdr home and a fleet home of its own. One chat line carries two pictures, both outside every folder
// the mod was granted: one whose file is there, one whose file is gone. All names and files are made up. The window is
// driven by a command file, so a reader can look at a frame before each real click:
//   bun dev/p31-t33-picture-click-window.ts <out folder>
// then write one line at a time to <out>/cmd.txt:  shot <name> | click <x> <y> <frame width> | remove | quit
// On Windows the window is SHOWN and the clicks are made by dev/p31-t33-click.ps1 (not by `click`). On a Mac the window
// is hidden, `click` uses dev/p31-t35-click.swift, and `open` is a stand-in that writes what it was called with to
// <out>/opened.txt, so no viewer comes up.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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

// A picture (a 64 x 64 red square) in a folder the mod was not granted; and the path of one that is not there.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQ0AAAgEIPcvfRoYwwOa6Hr9JkA0JSEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISHhA/wA7Twm6g6mS4wAAAAASUVORK5CYII=",
  "base64",
);
const there = join(tree, "outside", "shot.png");
const gone = join(tree, "outside", "lost.png");
mkdirSync(join(tree, "outside"), {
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
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const win = process.platform === "win32";
const opened = join(out, "opened.txt");
writeFileSync(opened, "");
if (!win) {
  const bin = join(tree, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "open"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${opened}'\n`,
  );
  chmodSync(join(bin, "open"), 0o755);
  env.PATH = `${bin}:${env.PATH ?? ""}`;
}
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
    show: win,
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
  if (!win) {
    // The hidden instance is started by `open`, so its id is found by its own mark.
    const ps = spawnSync("ps", ["-axEww", "-o", "pid=,command="], {
      encoding: "utf8",
    }).stdout.split("\n");
    const line = ps.find(
      (l) =>
        l.includes(`HERDR_APP_HOME=${appHome}`) &&
        l.includes("MacOS/herdr-app"),
    );
    pw.pid = Number(line?.trim().split(" ")[0]) || pw.pid;
    writeFileSync(join(out, "pid.txt"), String(pw.pid ?? ""));
  }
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
      const [verb, arg, ...rest] = (lines[done++] as string).split(" ");
      if (verb === "quit") throw new Error("quit");
      if (verb === "remove") {
        rmSync(there);
        console.log("removed the picture");
      }
      if (verb === "click" && !win) {
        const r = spawnSync(
          "swift",
          [
            resolve(import.meta.dir, "p31-t35-click.swift"),
            String(pw.pid),
            arg as string,
            ...rest,
          ],
          { encoding: "utf8" },
        );
        console.log(`${r.stdout}${r.stderr}`.trim());
        await sleep(3000);
        console.log(`opened: ${JSON.stringify(readFileSync(opened, "utf8"))}`);
      }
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
