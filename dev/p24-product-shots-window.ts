// Task P24.SS2.SH1.T9: the home page's product shots, taken from the real Herdr window with this checkout's FleetView
// and fleetctl, on the sample fleet (assets/demo/sample-fleet.json). Real screens only: nothing is drawn or edited.
// Everything runs on a throwaway fleet: a temporary repository named after the sample project, a fleet home inside it, a
// home folder of its own (so the Spend page reads the sample session logs written here, never this machine's own),
// a private herdr-core and a Herdr home of its own. The window is hidden (dev/proof-window.ts): off every screen on a
// Mac, a desktop never shown on Windows. Three sample agents run as terminals in the private core, each replaying
// lines of the real recorded run (assets/demo/run.json). Frames come from `herdr-app shot`:
//   shot-dashboard, shot-plans, shot-decisions, shot-spend, shot-agents, shot-map
//   bun dev/p24-product-shots-window.ts <out folder> [--wait <s>]
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const args = process.argv.slice(2);
const out = resolve(args[0] ?? "p24-shots");
mkdirSync(out, { recursive: true });
const wi = args.indexOf("--wait");
const wait = Number(wi >= 0 ? args[wi + 1] : "10") * 1000;
const here = resolve(import.meta.dir, "..");

type Agent = {
  name: string;
  task: string;
  class: string;
  model: string;
  state: string;
  tokens: number;
};
const sample = JSON.parse(
  readFileSync(join(here, "assets/demo/sample-fleet.json"), "utf8"),
) as {
  plan: { project: string };
  agents: Agent[];
  ledger: Record<string, unknown>[];
};
const run = JSON.parse(
  readFileSync(join(here, "assets/demo/run.json"), "utf8"),
) as { lines: { k: string; s: string }[] };

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { planPath } = await import("../src/plan-store.ts");

const win = process.platform === "win32";
const which = (p: string) =>
  spawnSync(win ? "where" : "sh", win ? [p] : ["-c", `command -v ${p}`], {
    encoding: "utf8",
  })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
// A short tree, so the paths the window shows are short and say nothing of this computer.
const tree = mkdtempSync(join(win ? tmpdir() : "/tmp", "fc-p24-"));
const fakeHome = join(tree, "home");
const appHome = join(tree, "herdr");
const project = sample.plan.project;
const repo = join(fakeHome, project);
const fleetHome = join(repo, ".fleet", "home");
for (const d of [fakeHome, appHome, fleetHome])
  mkdirSync(d, { recursive: true });

const git = (...a: string[]) =>
  spawnSync("git", ["-c", "user.email=s@x", "-c", "user.name=s", ...a], {
    cwd: repo,
    encoding: "utf8",
  });
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "start");
const baseEnv = { ...process.env, FLEET_HOME: fleetHome, HOME: fakeHome };
const fleetctl = (...a: string[]) =>
  spawnSync(process.execPath, [join(here, "src", "cli.ts"), ...a], {
    cwd: repo,
    encoding: "utf8",
    env: baseEnv,
  });
const commission = fleetctl("commission", repo);
if (commission.status !== 0)
  throw new Error(`commission: ${commission.stderr}`);

// The sample plan and its ledger. The page's sample is shaped for reading, so here it is made a plan fleetctl accepts:
// each item gets its number (`ref`) and an empty `after`, and the agent's name moves off `agent` (a template slug).
// The sample's one decision is shown as it stood before it was answered, so the Decisions page has a question open.
type Item = Record<string, unknown> & {
  id: string;
  hold?: Record<string, unknown>;
};
const plan = structuredClone(sample.plan) as unknown as { items: Item[] };
let ref = 0;
plan.items.forEach((it) => {
  delete it.agent;
  delete it.machine;
  if (it.level === "task") {
    it.ref = ++ref;
    it.after ??= [];
  }
  if (it.hold) {
    it.status = "blocked";
    it.hold.state = "open";
    delete it.hold.answer;
  }
});
const { validatePlan } = await import("../src/plan-store.ts");
const bad = validatePlan(plan);
if (bad.length) throw new Error(`sample plan: ${bad.join("; ")}`);
writeFileSync(planPath(repo), JSON.stringify(plan, null, 1));
// StarFleet Command: a stand-in with no usage rows, so the Spend page shows only the sample session logs and never asks
// the service this machine really runs (its default address is on this machine).
const gateway = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://127.0.0.1");
  res.setHeader("content-type", "application/json");
  if (u.pathname === "/api/usage/history") res.end('{"history":[]}');
  else if (u.pathname === "/api/keys") res.end('{"keys":[]}');
  else {
    res.statusCode = 404;
    res.end("{}");
  }
});
await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
const gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
// The fleet carries the sample's machine name, never this computer's.
const settingsFile = join(fleetHome, "settings.json");
const settings = existsSync(settingsFile)
  ? JSON.parse(readFileSync(settingsFile, "utf8"))
  : { schema_version: 1 };
writeFileSync(
  settingsFile,
  JSON.stringify(
    {
      ...settings,
      fleet_name: "sample-mac",
      name: "sample-mac",
      starfleet_command: gatewayUrl,
    },
    null,
    2,
  ),
);
writeFileSync(join(fleetHome, "fleet.name"), "sample-mac\n");
mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
writeFileSync(
  join(repo, ".fleet", "ledger", "events.jsonl"),
  `${sample.ledger.map((e) => JSON.stringify(e)).join("\n")}\n`,
);

// Sample Claude Code session logs in the throwaway home: each sample agent's tokens over the last seven days, most of
// them cache reads, so the Spend page has a week to draw. Sample figures, never this machine's.
const logs = join(fakeHome, ".claude", "projects", `-sample-${project}`);
mkdirSync(logs, { recursive: true });
const models: Record<string, string> = {
  opus: "claude-opus-4-1",
  sonnet: "claude-sonnet-4-5",
  haiku: "claude-haiku-4-5",
};
let mid = 0;
for (const a of sample.agents.filter((x) => x.class === "claude-code")) {
  const lines: string[] = [];
  for (let day = 6; day >= 0; day--) {
    const ts = new Date(Date.now() - day * 86_400_000 - 3_600_000);
    const share = Math.round(a.tokens / 7);
    lines.push(
      JSON.stringify({
        type: "assistant",
        cwd: repo,
        timestamp: ts.toISOString(),
        message: {
          id: `sample-msg-${++mid}`,
          model: models[a.model] ?? a.model,
          usage: {
            input_tokens: Math.round(share * 0.01),
            output_tokens: Math.round(share * 0.01),
            cache_read_input_tokens: Math.round(share * 0.96),
            cache_creation_input_tokens: Math.round(share * 0.02),
          },
        },
      }),
    );
  }
  writeFileSync(join(logs, `${a.name}.jsonl`), `${lines.join("\n")}\n`);
}

const core = startCore(hc, fleetHome);
const env: Record<string, string | undefined> = {
  ...core.env,
  HOME: fakeHome,
  FLEET_HOME: fleetHome,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const sh = (bin: string, a: string[]) =>
  spawnSync(bin, a, {
    env,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
// The private core calls itself by this computer's host name. It is stopped, renamed to the sample's machine in its
// own core.json, and started again, so no frame carries the real name.
const stateRoot = (win ? env.LOCALAPPDATA : env.XDG_STATE_HOME) as string;
const coreJson = join(
  stateRoot,
  "herdr-core",
  env.HC_SESSION as string,
  "core.json",
);
sh(hc, ["server", "stop"]);
const cj = JSON.parse(readFileSync(coreJson, "utf8"));
writeFileSync(coreJson, JSON.stringify({ ...cj, name: "sample-mac" }, null, 2));
sh(hc, ["server", "start"]);
const named = JSON.parse(sh(hc, ["server", "status", "--json"]).stdout).core
  ?.name;
if (named !== "sample-mac") throw new Error(`the core is named ${named}`);
console.log("core renamed sample-mac");
const shot = (name: string) => {
  const f = join(out, `${name}.png`);
  const r = sh(app, ["shot", f]);
  console.log(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const go = (cmd: string) => sh(app, ["do", `fleet-view.${cmd}`]);

let pw: ProofWindow | undefined;
const terms: string[] = [];
try {
  const il: string[] = [];
  const ic = runInstallCommand(["ui"], {
    out: (l) => il.push(l),
    err: (l) => il.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(here, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished" }),
  );
  // No "Updated to" notice over the frames (Herdr shows it when its version differs from the last run), and no sound.
  const version = (sh(app, ["--version"]).stdout.match(/\d+\.\d+\.\d+/) ?? [
    "",
  ])[0];
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  writeFileSync(
    join(appHome, "settings.json"),
    JSON.stringify({ sounds: { enabled: false } }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({
      state: "windowed",
      bounds: win ? [0, 0, 1760, 1100] : [30000, 30000, 1760, 1100],
    }),
  );

  // The working sample agents as terminals, each replaying lines of the real recorded run, then waiting.
  const replay = run.lines.map((l) => (l.k === "cmd" ? `$ ${l.s}` : l.s));
  const working = sample.agents.filter((a) => a.state !== "done").slice(0, 3);
  working.forEach((a, i) => {
    const file = join(tree, `${a.name}.txt`);
    writeFileSync(file, `${replay.slice(i * 8, i * 8 + 24).join("\n")}\n`);
    const cmd = win
      ? `powershell -NoProfile -Command "Get-Content '${file}' | ForEach-Object { $_; Start-Sleep -Milliseconds 150 }; Start-Sleep 3600"`
      : `sh -c 'while IFS= read -r l; do printf "%s\\n" "$l"; sleep 0.15; done < "${file}"; sleep 3600'`;
    const made = sh(hc, ["run", "--bg", cmd]);
    const addr = JSON.parse(made.stdout).address as string;
    terms.push(addr);
    sh(hc, [
      "label",
      addr,
      `fleet.task=${a.task}`,
      `fleet.spacedock=${project}`,
      "fleet.role=commander",
      "fleet.kind=build",
      `fleet.class=${a.class}`,
      `herdr.space=${project}`,
      `herdr.tab=${project}:${a.task}`,
    ]);
    console.log(`agent terminal ${a.name} ${addr}`);
  });

  pw = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p24-${process.pid}`,
    show: showWindowFlag(),
  });
  console.log(`window opened ${pw.how}`);
  for (let i = 0; sh(app, ["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  sh(app, ["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(6000);

  go("go:dashboard");
  await sleep(wait);
  shot("shot-dashboard");
  go(`go:project:${project}@board`);
  await sleep(wait);
  shot("shot-plans");
  go("go:decisions");
  await sleep(wait);
  shot("shot-decisions");
  go("go:spend");
  await sleep(wait * 1.5);
  shot("shot-spend");
  go("go:map");
  await sleep(wait);
  shot("shot-map");
  // An agent's own terminal, opened over the Map as the owner opens it (FleetView's peek).
  go(`peek:${terms[1] ?? terms[0]}`);
  await sleep(wait);
  shot("shot-agents");
} finally {
  pw?.close();
  gateway.close();
  for (const t of terms) sh(hc, ["close", t]);
  core.stop();
  if (!args.includes("--keep")) rmSync(tree, { recursive: true, force: true });
}
