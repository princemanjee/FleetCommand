// Task P30.SS1.SH1.T62 proof: the real Herdr window, never shown, on a throwaway fleet with one throwaway project, worked
// with real clicks, drags and keys (dev/hidden-input.ps1, Windows). The owner's window, plan and pointer are not touched.
//   bun dev/p30-t62-plan-edit-window.ts <out folder> <steps folder>
// It opens the window, then runs each <steps folder>/<n>.steps in turn (n from 1) and writes what came of it to <n>.done,
// until a line says `end` or ten minutes pass with nothing to do. A line is one step:
//   do <command>          a command of the app, as `herdr-app do` takes it
//   shot <name>           the window's frame, to <out>/<name>.png
//   wait <ms>             with a frame asked for meanwhile: a window nobody sees draws only when asked
//   fc <args as JSON>     fleetctl on the throwaway fleet; the project's folder is {root}
//   expect <id> <field> <JSON value>   what the plan's own file holds
//   order <parent or -> <ids,...>      the siblings as `plan list` gives them
//   restart               the window closed and opened again
//   install               the mods as they are now put in (then restart)
//   away | back          the plan's folder taken away, and put back
//   anything else         goes to the mouse and keyboard: click, drag, hold, drop, wheel, key, type
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

if (process.platform !== "win32")
  throw new Error("its mouse and keyboard are the Windows ones");
const out = resolve(process.argv[2] ?? "p30-t62-shots");
const steps = resolve(process.argv[3] ?? join(out, "steps"));
mkdirSync(out, { recursive: true });
mkdirSync(steps, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "ft62-")));
const appHome = mkdtempSync(join(tmpdir(), "fh-t62-"));
const input = join(root, "input");
const fleetHome = join(root, "fh");
const proj = join(root, "Harbour");
for (const d of [input, fleetHome, proj]) mkdirSync(d);

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const top = resolve(import.meta.dir, "..");
const hc = spawnSync("where", ["hc"], { encoding: "utf8" })
  .stdout.split(/\r?\n/)[0]
  ?.trim() as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, fleetHome);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const fleetctl = (...a: string[]) => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...a], {
    cwd: root,
    encoding: "utf8",
    env: core.env,
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const must = (...a: string[]) => {
  const r = fleetctl(...a);
  if (r.code !== 0) throw new Error(`fleetctl ${a.join(" ")}: ${r.text}`);
  return r.text;
};

/** The throwaway plan: three Planets; the first with two Space Stations, three Ships, Tasks and a work item. */
function plan(): void {
  const items: Record<string, unknown>[] = [];
  let ref = 0;
  const add = (id: string, level: string, title: string, desc: string) => {
    const cut = id.lastIndexOf(".");
    items.push({
      id,
      level,
      parent: cut < 0 ? null : id.slice(0, cut),
      title,
      status: "backlog",
      desc,
      ...(level === "task"
        ? { ref: ++ref, after: [], priority: "normal" }
        : {}),
    });
  };
  add("P1", "epic", "Harbour lights", "Every lamp on the quay.\nOwner asked.");
  add("P1.SS1", "feature", "Moorings", "Where the boats tie up.");
  for (const [n, name] of ["First pier", "Second pier", "Third pier"].entries())
    add(`P1.SS1.SH${n + 1}`, "sprint", name, `The ${name.toLowerCase()}.`);
  add("P1.SS1.SH1.T1", "task", "Draw the pier", "Try it: 1. Look at it.");
  add("P1.SS1.SH1.T1.TG1", "item", "Measure the depth", "With a line.");
  add("P1.SS1.SH1.T2", "task", "Paint the pier", "Try it: 1. Touch it.");
  add("P1.SS2", "feature", "Signals", "Flags and lamps.");
  add("P2", "epic", "Boat house", "Where the boats sleep.");
  add("P3", "epic", "Tea room", "Tea for the crew.");
  const file = join(root, "plan-in.json");
  writeFileSync(
    file,
    JSON.stringify({
      project: "Harbour",
      title: "Harbour",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Work item",
      },
      items,
    }),
  );
  must("plan", "import", file, "--root", proj);
}
const planFile = join(proj, ".fleet", "ledger", "plan.json");
const inPlan = (id: string): Record<string, unknown> =>
  JSON.parse(readFileSync(planFile, "utf8")).items.find(
    (x: { id: string }) => x.id === id,
  ) ?? {};

function install(): void {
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
}

let win: ProofWindow | undefined;
let inputs = 0;
async function open(): Promise<void> {
  const name = `fc-proof-t62-${process.pid}-${Date.now().toString(36)}`;
  win = openProofWindow({ app, env, appHome, name });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 100) throw new Error("no window");
    await sleep(300);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  const folder = join(input, name);
  mkdirSync(folder);
  inputs = 0;
  inputTo = folder;
  const r = spawnSync(
    "pwsh",
    [
      "-NoProfile",
      "-File",
      join(top, "dev", "hidden-desktop.ps1"),
      "start",
      name,
      "pwsh",
      "-NoProfile",
      "-File",
      join(top, "dev", "hidden-input.ps1"),
      String(win.pid),
      folder,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 30_000 },
  );
  if (r.status !== 0) throw new Error(`input: ${r.stderr}`);
}
let inputTo = "";
async function hand(line: string): Promise<string> {
  const n = ++inputs;
  const tmp = join(inputTo, `${n}.tmp`);
  writeFileSync(tmp, `${line}\n`);
  renameSync(tmp, join(inputTo, `${n}.in`));
  for (let i = 0; i < 300; i++) {
    const f = join(inputTo, `${n}.out`);
    if (existsSync(f)) return readFileSync(f, "utf8").trim();
    await sleep(60);
  }
  return "no answer from the input helper";
}
async function close(): Promise<void> {
  if (inputTo) await hand("quit");
  inputTo = "";
  win?.close();
  win = undefined;
  await sleep(500);
}
const frame = () => run(["shot", join(root, "scratch.png")]);
async function wait(ms: number): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) frame();
}

let failed = 0;
const check = (ok: boolean, line: string) => {
  if (!ok) failed++;
  return `${ok ? "OK  " : "FAIL"} ${line}`;
};
async function step(line: string): Promise<string> {
  const [op, ...more] = line.split(" ");
  const rest = more.join(" ");
  switch (op) {
    case "do": {
      const r = run(["do", ...rest.split(" ")]);
      return r.status === 0 ? "" : `${r.stdout}${r.stderr}`.trim();
    }
    case "shot": {
      frame();
      const r = run(["shot", join(out, `${rest}.png`)]);
      return r.status === 0 ? "" : r.stderr;
    }
    case "wait":
      await wait(Number(rest));
      return "";
    case "fc":
      return fleetctl(
        ...(JSON.parse(rest) as string[]).map((a) => a.replace("{root}", proj)),
      ).text;
    case "expect": {
      const [id, field, ...v] = more;
      const want = JSON.parse(v.join(" "));
      const have = inPlan(id as string)[field as string] ?? null;
      return check(
        JSON.stringify(have) === JSON.stringify(want),
        `${id} ${field} = ${JSON.stringify(have)}`,
      );
    }
    case "order": {
      const [parent, want] = more;
      const rows = JSON.parse(must("plan", "list", "--json", "--root", proj));
      const have = rows
        .filter((x: { parent: string | null }) => (x.parent ?? "-") === parent)
        .map((x: { id: string }) => x.id)
        .join(",");
      return check(have === want, `under ${parent}: ${have}`);
    }
    case "install":
      install();
      return "";
    case "restart":
      await close();
      await open();
      return "";
    case "away":
      renameSync(planFile, `${planFile}.away`);
      mkdirSync(planFile); // a folder of its name: neither read nor written
      return "";
    case "back":
      rmSync(planFile, { recursive: true });
      renameSync(`${planFile}.away`, planFile);
      return "";
    default: {
      const said = await hand(line);
      await wait(300); // a field takes text only once it was drawn with the focus
      return /^\d+x\d+$/.test(said) ? "" : check(false, said);
    }
  }
}

try {
  const git = (...a: string[]) =>
    spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
      cwd: proj,
      windowsHide: true,
    });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "start");
  must("commission", proj);
  plan();
  install();
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1200] }),
  );
  await open();
  console.log(`ready ${root} ${appHome}`);
  let idle = Date.now();
  for (let n = 1, on = true; on && Date.now() - idle < 600_000; ) {
    const f = join(steps, `${n}.steps`);
    if (!existsSync(f)) {
      await sleep(150);
      continue;
    }
    const said: string[] = [];
    for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
      if (!line.trim() || line.startsWith("#")) {
        if (line.trim()) said.push(line);
        continue;
      }
      if (line.trim() === "end") {
        on = false;
        break;
      }
      const r = await step(line).catch((e) => check(false, String(e)));
      said.push(`${line}${r ? `\n    ${r}` : ""}`);
    }
    if (!on) said.push(failed ? `${failed} wrong` : "every check as expected");
    console.log(said.join("\n"));
    writeFileSync(join(steps, `${n}.done`), `${said.join("\n")}\n`);
    n++;
    idle = Date.now();
  }
} finally {
  await close().catch(() => {});
  core.stop();
  for (const d of [appHome, root])
    rmSync(d, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
