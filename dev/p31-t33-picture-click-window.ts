// Task P31.SS1.SH1.T33 and T35 proof: the real Herdr window with this checkout's FleetView, on a throwaway fleet with a
// private core, a Herdr home and a fleet home of its own. One chat line carries two pictures, both outside every folder
// the mod was granted: one whose file is there, one whose file is gone. All names and files are made up. The window is
// driven by a command file, so a reader can look at a frame before each step:
//   bun dev/p31-t33-picture-click-window.ts <out folder>
// then write one line at a time to <out>/cmd.txt:  shot <name> | press <file name> | remove | quit
// `press` presses the picture by command, as `fleetctl window check` presses a button (mods/fleet-view/press.js): the
// page's own click handler runs. On Windows the window is SHOWN and a real click is made by dev/p31-t33-click.ps1. On a
// Mac the window is hidden, but pressing a picture that is there brings up the real viewer (the app finds `open` by its
// own path, so no stand-in reaches it): say so before running, and close the viewer afterwards.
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
import type { GateCore } from "./dev-gate.ts";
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
// Task P31.SS1.SH1.T36: full paths in a message's words, plain and in an answer with marks, are links.
for (const text of [
  "The report is at /srv/demo/report.md and the plan is not written yet.",
  "**Done.**\n\n- the picture: `/srv/demo/a_b.png`\n- run `cat /srv/demo/x.txt` to read it\n\n| File | State |\n|---|---|\n| /srv/demo/c.png | new |",
])
  await appendEvent(proj, {
    kind: "message.say",
    actor: "first-mate",
    data: { from: "first-mate", to: "admiral", text },
  });

const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
// On a Mac or Linux a second private core, named "far", stands for another machine: a file that is not here is asked of it.
let far: GateCore | undefined;
if (process.platform !== "win32") {
  const program = join(tree, "fleetctl");
  writeFileSync(
    program,
    `#!/bin/sh\nexec '${process.execPath}' '${resolve(import.meta.dir, "../src/cli.ts")}' "$@"\n`,
    { mode: 0o755 },
  );
  process.env.FLEETCTL_REMOTE_PROGRAM = program;
  far = startCore(hc, join(tree, "far-home"));
  await sleep(5); // a session's name has the time in it
}
const core = startCore(hc, home);
if (far) {
  const via = join(tree, "to-far");
  writeFileSync(
    via,
    `#!/bin/sh\nunset HC_SOCKET HC_TERMINAL_SOCKET\nexport XDG_STATE_HOME='${far.env.XDG_STATE_HOME}' HC_SESSION='${far.env.HC_SESSION}'\nexec sh -c "$1"\n`,
    { mode: 0o755 },
  );
  const session = far.env.HC_SESSION as string;
  const added = spawnSync(
    hc,
    ["machine", "add", "--via", via, "--name", "far", "--session", session],
    { env: core.env, encoding: "utf8", timeout: 60_000 },
  );
  if (added.status !== 0) console.log(`machine add: ${added.stderr}`);
}
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const win = process.platform === "win32";
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
interface Said {
  tag: string;
  ok?: boolean;
  error?: string;
  parts?: {
    part: string;
    words: string[];
    controls?: { name: string; label?: string }[];
  }[];
}
// What the window answered to the command tagged `tag`, from the file it writes in its own Herdr home.
async function answer(file: string, tag: string): Promise<Said> {
  for (let i = 0; i < 60; i++) {
    try {
      const got = JSON.parse(
        readFileSync(join(appHome, "mods", "fleet-view", ".gen", file), "utf8"),
      ) as Said;
      if (got.tag === tag) return got;
    } catch {}
    await sleep(250);
  }
  throw new Error(`no answer in ${file} for ${tag}`);
}
let asked = 0;
async function words() {
  // As the check does: a picture asked for first makes a hidden window run its waiting draws.
  run(["shot", join(out, "drawn.png")]);
  await sleep(1000);
  const tag = `w${++asked}`;
  run(["do", `fleet-view.words:${tag}`]);
  return (await answer("window-words.json", tag)).parts ?? [];
}
async function press(picture: string) {
  const parts = await words();
  // The picture's own box: its words begin with the file's name (a page's row that quotes the message does not).
  const box = (c: { label?: string }) => c.label?.startsWith(picture);
  const part = parts.find((p) => p.controls?.some(box));
  const name = part?.controls?.find(box)?.name;
  if (!part || !name)
    throw new Error(
      `no control for ${picture} among ${JSON.stringify(parts.map((p) => [p.part, p.controls?.map((c) => c.name)]))}`,
    );
  const tag = `p${++asked}`;
  const job = { tag, part: part.part, name };
  run(["do", `fleet-view.words:press:${JSON.stringify(job)}`]);
  const how = await answer("window-press.json", tag);
  await sleep(3000);
  const line = (await words())
    .flatMap((p) => p.words)
    .filter((w) => w.startsWith(`${picture} `) || /^Fetching /.test(w));
  console.log(
    `pressed ${picture} (${name} on ${part.part}) ok=${how.ok} ${how.error ?? ""}`,
  );
  // The files of this run that the Mac's viewer holds open: the path the system's opener was given.
  if (!win) {
    const held = spawnSync("lsof", ["-c", "Preview"], { encoding: "utf8" })
      .stdout.split("\n")
      .filter((l) => l.includes(tree))
      .map((l) => l.slice(l.indexOf(tree)));
    console.log(`viewer holds: ${JSON.stringify(held)}`);
  }
  console.log(`line: ${JSON.stringify(line)}`);
}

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
    // mp.windowCheck: the window takes the check's own commands, which say its words and press a control.
    JSON.stringify({ "frame.welcomed": "finished", "mp.windowCheck": true }),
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
      if (verb === "press") await press(arg as string);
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
  far?.stop();
  rmSync(tree, { recursive: true, force: true, maxRetries: 5 });
  console.log(`closed; tree removed: ${!existsSync(tree)}`);
}
