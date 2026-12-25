// Task P30.SS1.SH1.T40 proof: the Task's four try-it steps through the real `fleetctl` command, then the real window on the
// same throwaway fleet, showing what each project's card and Overview say. Three commissioned repositories, a fleet home of
// their own, a private herdr-core and a Herdr home of its own; the coding program is the stand-in harness, so no model is
// used. The owner's window, fleet and repositories are never touched, and the window opens off every screen.
//   bun dev/p30-t40-plan-gate-window.ts <out folder> [--no-window]
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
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
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-t40-shots");
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "ft40-")));
const appHome = mkdtempSync(join(tmpdir(), "fh-t40-"));
const fleetHome = join(root, "fh");
const bin = join(root, "bin");
mkdirSync(fleetHome);
mkdirSync(bin);
const top = resolve(import.meta.dir, "..");
// `claude` on this PATH is the stand-in harness.
writeFileSync(
  join(bin, "claude"),
  `#!/bin/sh\nexec node "${join(top, "test", "fixtures", "fake-harness.mjs")}"\n`,
);
chmodSync(join(bin, "claude"), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const hc = spawnSync("sh", ["-c", "command -v hc"], {
  encoding: "utf8",
}).stdout.trim();
const app = findHerdrApp({ includeDefault: true }) as string;

const log: string[] = [];
const say = (l: string) => {
  const t = l.split(root).join("<tmp>").trimEnd();
  log.push(t);
  console.log(t);
};
let failed = 0;
const expectThat = (what: string, ok: boolean) => {
  if (!ok) failed++;
  say(`${ok ? "OK  " : "FAIL"} ${what}`);
};

const core = startCore(hc, fleetHome);
const fc = (
  env: Record<string, string | undefined>,
  ...a: string[]
): { code: number | null; text: string } => {
  const r = spawnSync(process.execPath, [join(top, "src", "cli.ts"), ...a], {
    cwd: root,
    encoding: "utf8",
    env,
    timeout: 120_000,
  });
  return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
};
const fleetctl = (...a: string[]) => fc(core.env, ...a);
const must = (...a: string[]) => {
  const r = fleetctl(...a);
  if (r.code !== 0) throw new Error(`fleetctl ${a.join(" ")}: ${r.text}`);
  return r.text;
};
/** The owner's own terminal: this fleet home, outside the private core, so his answer is not a proof window's. */
const ownerEnv = { ...process.env, FLEET_HOME: fleetHome };

function project(name: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "docs"), { recursive: true });
  const git = (...a: string[]) =>
    spawnSync("git", ["-c", "user.email=p@x", "-c", "user.name=p", ...a], {
      cwd: dir,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "docs", "spec.md"), `# ${name}\n`);
  git("add", ".");
  git("commit", "-q", "-m", "init");
  must("commission", dir);
  return dir;
}
const idIn = (text: string) =>
  /added (\S+)/.exec(text)?.[1] ?? /(P\S+\.D\d+)/.exec(text)?.[1] ?? "";
const TRY = "Try it: 1. Open it.";
const addTask = (dir: string, title: string) =>
  idIn(must("task", "add", title, "--desc", TRY, "--root", dir));

let pw: ProofWindow | undefined;
const run = (a: string[]) =>
  spawnSync(app, a, {
    env: { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app },
    encoding: "utf8",
    timeout: 30_000,
  });
try {
  say("== 1. A new project, one build Task, dispatch");
  const lantern = project("Lantern");
  const build = addTask(lantern, "Lantern v1");
  let r = fleetctl("dispatch", build, "--root", lantern);
  say(r.text);
  expectThat(
    "refused, with both reasons",
    r.code !== 0 &&
      r.text.includes("no spec the owner approved") &&
      r.text.includes("names of their own") &&
      r.text.includes("no work item"),
  );
  const doctor = fleetctl("doctor", lantern).text;
  const planLine = doctor.split("\n").find((l) => l.startsWith("plan:")) ?? "";
  say(planLine);
  expectThat(
    "doctor says so",
    planLine.includes("no spec the owner approved") &&
      planLine.includes("no real breakdown"),
  );
  r = fleetctl("dispatch", build, "--root", lantern, "--owner-override", "go");
  say(r.text);

  say("== 2. A scout Task there");
  const scout = addTask(lantern, "Which camera to use");
  r = fleetctl("dispatch", scout, "--kind", "scout", "--root", lantern);
  say(r.text);
  expectThat("starts", r.code === 0 && r.text.includes("dispatched"));

  say("== 3. Named levels, a work item and an approved spec");
  const harbour = project("Harbour");
  const task = addTask(harbour, "Harbour v1");
  for (const [id, title] of [
    ["P1", "Harbour"],
    ["P1.SS1", "Moorings"],
    ["P1.SS1.SH1", "First mooring"],
  ] as const)
    must("plan", "set", id, "--title", title, "--root", harbour);
  must(
    "plan",
    "add",
    "--level",
    "item",
    "--parent",
    task,
    "--title",
    "Draw the pier",
    "--root",
    harbour,
  );
  r = fleetctl("dispatch", task, "--root", harbour);
  say(r.text);
  expectThat(
    "still refused for the spec alone",
    r.code !== 0 && !r.text.includes("work item"),
  );
  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: harbour,
    encoding: "utf8",
  }).stdout.trim();
  const held = must(
    "hold",
    task,
    "--prompt",
    `Approve the spec docs/spec.md at commit ${commit}?`,
    "--option",
    "Approve the spec",
    "--reason",
    "It says what to build",
    "--option",
    "Change it first",
    "--reason",
    "Something is missing",
    "--recommend",
    "1",
    "--root",
    harbour,
  );
  say(held);
  const decision = /(P\S+\.D\d+)/.exec(held)?.[1] ?? "";
  r = fc(
    ownerEnv,
    "answer",
    decision,
    "--option",
    "1",
    "--by",
    "fleet-admiral",
    "--root",
    harbour,
  );
  say(r.text);
  r = fleetctl("dispatch", task, "--root", harbour);
  say(r.text);
  expectThat("starts", r.code === 0 && r.text.includes("dispatched"));

  say("== 4. A project with accepted build work");
  const orchard = project("Orchard");
  const first = addTask(orchard, "Orchard v1");
  // The owner's accept; an agent's environment is refused it, so it is given without one.
  const { acceptItem } = await import("../src/plan-store.ts");
  await acceptItem(orchard, first, "it works");
  const next = addTask(orchard, "Orchard v2");
  r = fleetctl("dispatch", next, "--root", orchard);
  say(r.text);
  expectThat("starts as before", r.code === 0 && r.text.includes("dispatched"));
  must("plan", "needs-plan", "--why", "it had no plan", "--root", orchard);
  const third = addTask(orchard, "Orchard v3");
  r = fleetctl("dispatch", third, "--root", orchard);
  say(r.text);
  expectThat(
    "marked as needing its plan, it is held",
    r.code !== 0 && r.text.includes("marked as needing its plan"),
  );
  must("plan", "needs-plan", "--off", "--root", orchard);

  if (!process.argv.includes("--no-window")) {
    say("== 5. The real window");
    const il: string[] = [];
    const ic = runInstallCommand(["ui"], {
      out: (l) => il.push(l),
      err: (l) => il.push(l),
      herdrHome: appHome,
      env: { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app },
      srcDir: join(top, "src"),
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
      JSON.stringify({
        state: "windowed",
        bounds: [30000, 30000, 1700, 1200],
      }),
    );
    pw = openProofWindow({
      app,
      env: { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app },
      appHome,
      name: `fc-proof-t40-${process.pid}`,
      show: showWindowFlag(),
    });
    for (let i = 0; run(["status"]).status !== 0; i++) {
      if (i > 120) throw new Error("no window");
      await sleep(500);
    }
    run(["do", "layout.switch", "--name", "fleet-view"]);
    // A window off every screen draws a frame only when one is asked for, and its pages read as they are drawn: frames
    // are asked for all along, into a scratch file.
    const drawFor = async (ms: number) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(400))
        run(["shot", join(root, "scratch.png")]);
    };
    await drawFor(135_000); // a window out of focus asks for the fleet-wide list every 2 minutes (lib.js BACKGROUND_FACTOR)
    const shot = (name: string) => {
      const s = run(["shot", join(out, `${name}.png`)]);
      say(`frame ${name}.png ${s.status === 0 ? "" : s.stderr}`);
    };
    // What the pages read, asked as the window asks it: through the private core, with the program the install recorded.
    const rec = JSON.parse(
      readFileSync(
        join(appHome, "mods", "fleet-view", "fleetctl.json"),
        "utf8",
      ),
    ) as { command: string; args?: string[] };
    const t0 = Date.now();
    const asked = spawnSync(
      hc,
      [
        "exec",
        "--timeout",
        "30",
        "--",
        rec.command,
        ...(rec.args ?? []),
        "screen",
        "fleet",
        "--snapshots",
        "--json",
      ],
      { env: core.env, encoding: "utf8" },
    );
    say(
      `the window's fleetctl (${Date.now() - t0} ms, exit ${asked.status}): ${asked.stdout.split('"planGate":{').length - 1} projects with a plan line ${asked.stderr.trim().slice(0, 400)}`,
    );
    for (const [cmd, name] of [
      ["projects-page", "1-projects"],
      ["go:project:local:Lantern", "2-lantern-overview-held"],
      ["go:project:local:Orchard", "3-orchard-overview-goes-on"],
      ["go:project:local:Harbour", "4-harbour-overview-has-its-plan"],
    ] as const) {
      const d = run(["do", `fleet-view.${cmd}`]);
      if (d.status !== 0) say(`do ${cmd}: ${d.stderr || d.stdout}`);
      await drawFor(6000);
      shot(name);
    }
  }
} finally {
  if (pw !== undefined) {
    run(["do", "app.quit"]);
    await sleep(1500);
    pw.close();
  }
  core.stop();
  // `--keep-traces <folder>`: the window's own traces and shared values, to see why a page has no data.
  const at = process.argv.indexOf("--keep-traces");
  if (at > 0) {
    const to = resolve(process.argv[at + 1] as string);
    mkdirSync(to, { recursive: true });
    for (const f of [
      "shared.json",
      "logs",
      "herdr-app.log",
      join("mods", "fleet-view", ".gen"),
      join("mods", "fleet-view", "fleetctl.json"),
    ])
      if (existsSync(join(appHome, f)))
        cpSync(join(appHome, f), join(to, f), { recursive: true });
  }
  writeFileSync(join(out, "run-log.txt"), `${log.join("\n")}\n`);
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
say(failed === 0 ? "every step as expected" : `${failed} step(s) wrong`);
process.exit(failed === 0 ? 0 : 1);
