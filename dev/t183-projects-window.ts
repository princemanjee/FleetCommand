// Task P10.SS1.SH1.T183 try-it: the real Herdr window with this checkout's FleetView, started `--runs` times (default 6:
// the first start with nothing saved, then 5 more) straight onto the Projects page, against the real fleet: the real
// fleet home's registry and plan home (read only, nothing written there), the real machines (each added to a private
// herdr-core, so the owner's own core, window and settings are never touched) and the ROG as it is (offline when it is
// off). Each start is read from the window's own `.gen/projects-first.log` (projectsview.js traceCounted): when its
// first cards were drawn and when every card showed a count read in that start. The counts are checked against each
// project's plan file read here, from the plan home. A frame of each start is saved 3 s after the window answered.
// On Windows the window runs on a desktop of its own that is never shown (dev/hidden-desktop.ps1); on macOS it opens
// off every screen and is never brought to the front.
//   bun dev/t183-projects-window.ts <out folder> [--runs 6] [--fleet-home <the real fleet home>]
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const args = process.argv.slice(2);
const flag = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = resolve(args[0] ?? "t183-shots");
const runs = Number(flag("runs") ?? "6");
mkdirSync(out, { recursive: true });
const realHome =
  flag("fleet-home") ??
  (process.platform === "win32"
    ? join(
        process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
        "FleetCommand",
      )
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "FleetCommand")
      : join(homedir(), ".local", "share", "fleetcommand"));

const log: string[] = [];
const say = (l: string) => {
  log.push(l);
  console.log(l);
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
const fleetctl = which("fleetctl");

// What the real fleet holds, read before anything starts (the owner's core and fleetctl, reads only).
const json = (cmd: string, a: string[], env = process.env) => {
  const r = spawnSync(cmd, a, {
    encoding: "utf8",
    env,
    timeout: 60_000,
    windowsHide: true,
    maxBuffer: 64 << 20,
  });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
};
const settings = JSON.parse(
  readFileSync(join(realHome, "settings.json"), "utf8"),
);
const home: string | undefined = settings.plan_home_sector;
const machines = (json(hc, ["machine", "ls", "--json"])?.machines ?? []) as {
  name: string;
  target: string;
  state: string;
}[];
const homeIsRemote = Boolean(home && machines.some((m) => m.name === home));
say(
  `fleet home: ${realHome} · plan home: ${home ?? "none"}${homeIsRemote ? "" : " (this machine)"}`,
);
say(`machines: ${machines.map((m) => `${m.name} ${m.state}`).join(", ")}`);
type Dock = { name: string; path: string };
const local = (json(fleetctl, ["spacedock", "ls", "--json"]) ?? []) as Dock[];
const atHome = homeIsRemote
  ? ((json(fleetctl, ["--fleet", String(home), "spacedock", "ls", "--json"]) ??
      []) as Dock[])
  : local;
// Every registered project, and its done/total from the plan home's plan file (else this machine's copy).
const isTask = (x: { level?: string; hold?: unknown }) =>
  (!x.level || x.level === "task") && x.hold === undefined;
const countOf = (text: string | null) => {
  if (!text) return null;
  try {
    const j = JSON.parse(text.replace(/^\uFEFF/, ""));
    const items = (Array.isArray(j) ? j : j.items)
      .filter((x: unknown) => x && typeof x === "object")
      .filter(isTask);
    return `${items.filter((t: { status?: string }) => t.status === "done").length}/${items.length}`;
  } catch {
    return null;
  }
};
const readOn = (machine: string | null, path: string) => {
  const r = spawnSync(
    hc,
    ["file", "read", ...(machine ? ["--on", machine] : []), path],
    {
      encoding: "utf8",
      maxBuffer: 64 << 20,
      timeout: 30_000,
    },
  );
  return r.status === 0 ? r.stdout : null;
};
const scratch = (p: string) => /[\\/]fc-live-[^\\/]+[\\/]/.test(p);
const expected = new Map<string, string | null>();
for (const d of atHome.filter((x) => !scratch(x.path)))
  expected.set(
    d.name,
    countOf(
      readOn(
        homeIsRemote ? String(home) : null,
        `${d.path.replace(/\\/g, "/")}/.fleet/ledger/plan.json`,
      ),
    ),
  );
for (const d of local.filter((x) => !scratch(x.path)))
  if (!expected.has(d.name))
    expected.set(
      d.name,
      countOf(readOn(null, `${d.path}/.fleet/ledger/plan.json`)),
    );
// Every other real machine's own projects (not a test container's, not an offline machine's): the Mac's, seen from the PC.
const loop = /(^|@|\/\/)(127\.|localhost)/i;
for (const m of machines.filter(
  (x) => x.name !== home && x.state === "connected" && !loop.test(x.target),
)) {
  const list = (json(fleetctl, [
    "--fleet",
    m.name,
    "spacedock",
    "ls",
    "--json",
  ]) ?? []) as Dock[];
  for (const d of list.filter((x) => !scratch(x.path)))
    if (!expected.has(d.name))
      expected.set(
        d.name,
        countOf(
          readOn(
            m.name,
            `${d.path.replace(/\\/g, "/")}/.fleet/ledger/plan.json`,
          ),
        ),
      );
}
say(
  `registered projects (${expected.size}): ${[...expected].map(([n, c]) => `${n} ${c ?? "no plan"}`).join(", ")}`,
);

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const app = findHerdrApp({ includeDefault: true }) as string;
const appHome = mkdtempSync(join(tmpdir(), "fh183-"));
const core = startCore(hc, realHome);
// The real machines, added to the private core as the owner's core reaches them.
for (const m of machines) {
  const target = m.target.replace(/^ssh:\/\//, "");
  const r = spawnSync(hc, ["machine", "add", target, "--name", m.name], {
    env: core.env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  say(
    `  hc machine add ${m.name} -> ${r.status} ${
      String(r.stderr || r.stdout)
        .trim()
        .split("\n")[0]
        ?.slice(0, 160) ?? ""
    }`,
  );
  // A machine that is off (the ROG) cannot be added (herdr-core refuses an unreachable machine, also through --via): the
  // private core does not list it, and nothing is asked of it, as the owner's core asks nothing of it while it is off.
}
say(
  `private core machines: ${(json(hc, ["machine", "ls", "--json"], core.env)?.machines ?? []).map((m: { name: string; state: string }) => `${m.name} ${m.state}`).join(", ")}`,
);
const env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const run = (a: string[]) =>
  spawnSync(app, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = run(["shot", f]);
  say(`   frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const traceFile = join(
  appHome,
  "mods",
  "fleet-view",
  ".gen",
  "projects-first.log",
);
const traceLines = () => {
  try {
    return readFileSync(traceFile, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
const shell =
  process.platform === "win32" &&
  spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0
    ? "pwsh"
    : "powershell";
let kid: ReturnType<typeof spawn> | undefined;
let pid: number | undefined;
let desk = "";
const stopWindow = async () => {
  run(["do", "app.quit"]);
  await sleep(1500);
  try {
    if (pid) process.kill(pid);
  } catch {}
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  if (process.platform === "win32" && desk)
    spawnSync(
      shell,
      [
        "-NoProfile",
        "-File",
        resolve(import.meta.dir, "hidden-desktop.ps1"),
        "stop",
        desk,
      ],
      {
        windowsHide: true,
      },
    );
  pid = undefined;
  kid = undefined;
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(2000);
};
// The counts a trace line gives: "Name d/t" per card.
const cardsOf = (line: string) => {
  const m = new Map<string, string>();
  for (const part of line.replace(/^.*?: /, "").split(", ")) {
    const x = /^(.*) (\d+\/\d+|\?)( \(saved\))?$/.exec(part);
    if (x?.[1]) m.set(x[1], x[2] ?? "?");
  }
  return m;
};
const results: string[] = [];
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
  const bounds =
    process.platform === "win32"
      ? [0, 0, 1600, 1300]
      : [-4000, -3000, 1600, 1300];
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds }),
  );
  for (let n = 1; n <= runs; n++) {
    // Each start opens on the Projects page; later starts keep what the window saved (its shared store), as the
    // owner's window does across restarts.
    if (n === 1)
      writeFileSync(
        join(appHome, "shared.json"),
        JSON.stringify({
          "frame.welcomed": "finished",
          "mp.view": { kind: "projects-page" },
          layout: "fleet-view",
        }),
      );
    else {
      const s = JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
      writeFileSync(
        join(appHome, "shared.json"),
        JSON.stringify({
          ...s,
          "mp.view": { kind: "projects-page" },
          layout: "fleet-view",
        }),
      );
    }
    const before = traceLines().length;
    const t0 = Date.now();
    desk = `fc-proof-t183-${process.pid}-${n}`;
    if (process.platform === "win32") {
      const r = spawnSync(
        shell,
        [
          "-NoProfile",
          "-File",
          resolve(import.meta.dir, "hidden-desktop.ps1"),
          "start",
          desk,
          app,
        ],
        { env, encoding: "utf8", windowsHide: true },
      );
      if (r.status !== 0)
        throw new Error(`hidden desktop: ${r.error?.message ?? r.stderr}`);
      pid = Number(r.stdout.trim());
    } else if (process.platform === "darwin") {
      const bundle = realpathSync(app).replace(/\/Contents\/MacOS\/[^/]+$/, "");
      const keep = Object.entries(env).filter(
        ([k, v]) =>
          typeof v === "string" &&
          /^(HERDR_|HC_|FLEET_HOME$|XDG_STATE_HOME$|PATH$|HOME$)/.test(k),
      );
      spawnSync("open", [
        "-n",
        "-g",
        "-j",
        "-a",
        bundle,
        ...keep.flatMap(([k, v]) => ["--env", `${k}=${v}`]),
      ]);
    } else {
      kid = spawn(app, [], { env, stdio: "ignore", detached: true });
      kid.unref();
    }
    let answering = false;
    for (let i = 0; i < 240 && !answering; i++) {
      answering = run(["status"]).status === 0;
      if (!answering) await sleep(250);
    }
    if (!answering) {
      const r = `start ${n}: the window did not open within 60 s`;
      results.push(r);
      say(r);
      await stopWindow();
      continue;
    }
    const ready = Date.now();
    let first: string | undefined;
    let counted: string | undefined;
    let shotTaken = false;
    for (let i = 0; i < 240 && !counted; i++) {
      const fresh = traceLines().slice(before);
      first ??= fresh.find((l) => l.includes(" first cards "));
      counted = fresh.filter((l) => l.includes(" every card counted ")).at(-1);
      if (i % 20 === 0 && !first)
        run(["do", "layout.switch", "--name", "fleet-view"]);
      if (!shotTaken && Date.now() - ready >= 3000) {
        shot(`run-${n}-3s`);
        shotTaken = true;
      }
      if (!counted) await sleep(250);
    }
    // Let a project the full listing adds be counted too, then the last frame.
    await sleep(Math.max(0, 3500 - (Date.now() - ready)));
    // `--linger <s>`: keep the window up longer (the full fleet listing comes after 20 s and more), then a last frame.
    if (flag("linger")) {
      await sleep(Number(flag("linger")) * 1000);
      shot(`run-${n}-after-${flag("linger")}s`);
    }
    if (!shotTaken) shot(`run-${n}-3s`);
    counted =
      traceLines()
        .slice(before)
        .filter((l) => l.includes(" every card counted "))
        .at(-1) ?? counted;
    const ms = (l?: string) =>
      l ? Number(/\+(\d+) ms/.exec(l)?.[1]) : Number.NaN;
    const cards = counted ? cardsOf(counted) : new Map<string, string>();
    const missing = [...expected.keys()].filter((nm) => !cards.has(nm));
    const wrong = [...expected]
      .filter(([nm, c]) => c && cards.has(nm) && cards.get(nm) !== c)
      .map(([nm, c]) => `${nm} ${cards.get(nm)} (plan file ${c})`);
    const r = `start ${n}: window answering after ${ready - t0} ms · first cards +${ms(first)} ms (${first ? cardsOf(first).size : 0}${first?.includes("(saved)") ? ", saved as of" : ""}) · every card counted +${ms(counted)} ms (${cards.size} cards)${missing.length ? ` · MISSING ${missing.join(", ")}` : ""}${wrong.length ? ` · DIFFERENT ${wrong.join("; ")}` : ""}`;
    results.push(r);
    say(r);
    say(`   ${counted ?? "(no line: not every card was counted)"}`);
    await stopWindow();
  }
  say("\nResults:");
  for (const r of results) say(r);
} finally {
  await stopWindow();
  core.stop();
  // The logs are kept beside the frames: the home folder is written `~` (never a home path in the repository).
  const tilde = (s: string) =>
    [homedir(), homedir().replace(/\\/g, "/"), realpathSync(tmpdir())].reduce(
      (t, h, i) => t.split(h).join(i === 2 ? "<tmp>" : "~"),
      s,
    );
  writeFileSync(join(out, "run-log.txt"), tilde(`${log.join("\n")}\n`));
  try {
    writeFileSync(
      join(out, "projects-first.log"),
      tilde(readFileSync(traceFile, "utf8")),
    );
  } catch {}
  if (args.includes("--keep")) say(`kept the window's app home: ${appHome}`);
  else if (existsSync(appHome))
    rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
