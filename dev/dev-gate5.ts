// `fleetctl dev gate 5` (plan task 103): the phase 5 gate as a command. It checks the fleet
// topology, the tactical board, the blocked alert, spend, the fleet selector and pull request
// approval and merge, and repeats the dry run of each migration (StarFleet Command and Memory
// Alpha), printing one PASS or FAIL line per step.
//
// Nothing here touches the default herdr-core session, a real service, a real archive, a real
// remote or the OS secret store. Two fleets are made on this machine, each with its own fleet
// home and a scratch repository; the second is answered through a stand-in for herdr-core's
// machine exec that runs the real fleetctl against that fleet's home. StarFleet Command is a
// fake on a local port, `gh` is a stateful fake program, and the migration Sectors are stand-in
// agent environments (a fake program, a free-disk figure and a memory secret store).
// The panels are checked through the data they draw from (the same `fleetctl` commands and
// arguments the FleetView screens run). `--shot <folder>` adds a ninth step that opens the real
// window in a Herdr home of its own against a private core, shows each panel on the first fleet,
// requires that the window reports no error, and saves one screenshot per panel in the folder.
// A PASS line names no machine-specific path. Standard library only; paths go through ./paths.ts.

import { spawn, spawnSync } from "node:child_process";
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
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { resolve as resolvePath } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type AlertCommand, handleRecord } from "../src/alerts.ts";
import { runBoardCommand } from "../src/board-cli.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  defaultFleetSettings,
  listSpacedocks,
  readFleetSettings,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import { extractFleetFlag, runInFleet } from "../src/fleets.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { type AgentEnv, localEndpoint, runMigrate } from "../src/migrate.ts";
import type { MemoryAgentEnv } from "../src/migrate-memory.ts";
import { holdForOwner } from "../src/owner-wait.ts";
import {
  fsIsFile,
  joinPath,
  type Platform,
  resolveProgram,
} from "../src/paths.ts";
import { addItem, type Plan, readPlan } from "../src/plan-store.ts";
import { verifyItem } from "../src/pr-verify.ts";
import { processAlive, processEnd } from "../src/proc.ts";
import { hardenDataFolder } from "../src/route-access.ts";
import { scratchDir } from "../src/scratch.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";
import { selfCommand } from "../src/self-command.ts";
import { launchShip } from "../src/ship.ts";
import { runSpendCommand } from "../src/spend.ts";
import { buildSpendPanel, type SpendPanel } from "../src/spend-panel.ts";
import type { TopologyFleet } from "../src/topology.ts";
import { gatherLocalFleet, runTopologyCommand } from "../src/topology.ts";
import type { Exec } from "../src/verify-sectors.ts";
import { getVersion } from "../src/version.ts";
import { runWatcher } from "../src/watcher.ts";
import { firstLine, type GateCore, startCore } from "./dev-gate.ts";
import { gateSlack } from "./dev-gate2.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

export const GATE5_USAGE = "Usage: fleetctl dev gate 5 [--shot <folder>]";

/** The panels the `--shot` step shows, in order: the screenshot's name and the FleetView command that opens it. */
export function gate5Panels(
  spacedock: string,
): { name: string; command: string }[] {
  return [
    { name: "topology", command: "fleet-view.topology" },
    { name: "board", command: `fleet-view.go:project:${spacedock}@board` },
    { name: "spend", command: "fleet-view.spend" },
    { name: "decisions", command: "fleet-view.decisions" },
    {
      name: "pull-requests",
      command: `fleet-view.go:project:${spacedock}@prs`,
    },
  ];
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Open the real window on one fleet and save a screenshot of each panel. The window gets a Herdr
 * home of its own and a private core, so the window and the core in use are never reached. Throws
 * with the reason when a program is missing, the window reports an error or a picture is not saved.
 */
export async function shootGate5Window(o: {
  fleetHome: string;
  spacedock: string;
  shotDir: string;
}): Promise<string[]> {
  const hc = resolveProgram("hc", {
    platform: PLAT.platform,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLAT.platform),
  });
  if (hc === undefined)
    throw new Error("no hc program on PATH: install herdr-core");
  const app = findHerdrApp({ includeDefault: true });
  if (app === undefined)
    throw new Error(
      "no herdr-app program: set HERDR_APP_PATH or install herdr-app",
    );
  await holdForOwner("the dev gate 5 screenshots (opens a Herdr window)");
  mkdirSync(o.shotDir, { recursive: true });
  // A short path: the window's socket lives in its home, and macOS sockets allow 104 bytes.
  const appHome = mkdtempSync(
    p(PLAT.platform === "win32" ? tmpdir() : "/tmp", "fg5-"),
  );
  let core: GateCore | undefined;
  let win: ProofWindow | undefined;
  let env: Record<string, string | undefined> = {};
  const run = (args: string[], timeout = 30_000) =>
    spawnSync(app, args, { env, encoding: "utf8", windowsHide: true, timeout });
  const status = (): { layout?: string; errors?: string[] } | undefined => {
    const r = run(["status"]);
    if (r.status !== 0) return undefined;
    try {
      return JSON.parse(r.stdout ?? "");
    } catch {
      return undefined;
    }
  };
  try {
    core = startCore(hc, o.fleetHome);
    env = { ...core.env, HERDR_APP_HOME: appHome };
    // The private core moves LOCALAPPDATA, so the install cannot find herdr-app by its default spot: say where it is.
    env.HERDR_APP_PATH = app;
    const lines: string[] = [];
    const installed = runInstallCommand(["ui"], {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
      herdrHome: appHome,
      env,
      srcDir: resolvePath(import.meta.dir, "..", "src"),
      execPath: process.execPath,
      ask: () => false,
    });
    if (installed !== 0)
      throw new Error(
        `fleetctl install ui failed: ${firstLine(lines.join("\n"))}`,
      );
    // A new Herdr home opens its welcome over the window, and no command closes it: say it was read.
    writeFileSync(
      p(appHome, "shared.json"),
      JSON.stringify({ "frame.welcomed": "finished" }),
    );
    // Task P10.SS1.SH1.T171: never on the owner's desktop (dev/proof-window.ts).
    win = openProofWindow({
      app,
      env,
      appHome,
      name: `fc-gate5-${process.pid}`,
      show: showWindowFlag(),
    });

    const limit = 60_000 * gateSlack();
    let up = Date.now();
    while (status() === undefined) {
      if (Date.now() - up > limit) throw new Error("the window did not open");
      await sleep(500);
    }
    if (run(["do", "layout.switch", "--name", "fleet-view"]).status !== 0)
      throw new Error("the window did not switch to the fleet-view layout");
    up = Date.now();
    while (status()?.layout !== "fleet-view") {
      if (Date.now() - up > limit)
        throw new Error("the fleet-view layout did not show");
      await sleep(400);
    }

    const saved: string[] = [];
    for (const panel of gate5Panels(o.spacedock)) {
      const r = run(["do", panel.command]);
      if (r.status !== 0)
        throw new Error(
          `the ${panel.name} panel did not open: ${firstLine(`${r.stderr}${r.stdout}`)}`,
        );
      // The panel reads its data from fleetctl after it opens; an error shows in the window's status.
      await sleep(3_000);
      const s = status();
      if (s === undefined)
        throw new Error(
          `the window stopped answering on the ${panel.name} panel`,
        );
      if ((s.errors ?? []).length > 0)
        throw new Error(
          `the window reports an error on the ${panel.name} panel: ${firstLine((s.errors ?? []).join("; "))}`,
        );
      const file = p(o.shotDir, `gate5-${panel.name}.png`);
      rmSync(file, { force: true });
      const shot = run(["shot", file]);
      const bytes = existsSync(file) ? readFileSync(file) : undefined;
      if (
        shot.status !== 0 ||
        bytes === undefined ||
        bytes.length < 2_000 ||
        !PNG_MAGIC.every((b, i) => bytes[i] === b)
      )
        throw new Error(`no screenshot of the ${panel.name} panel was saved`);
      saved.push(file);
    }
    return saved;
  } finally {
    if (win !== undefined) {
      run(["do", "window.close"], 5_000);
      win.close();
      try {
        if (win.pid !== undefined && processAlive(win.pid)) {
          processEnd(win.pid);
        }
      } catch {
        // already gone
      }
    }
    core?.stop();
    try {
      rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // the temporary home is left for system cleanup
    }
  }
}

const PLAT = { platform: process.platform as Platform };
const PLANET = "P1";
const STATION = "P1.SS1";
const SHIP_A = "SH-G1";
const TASK_A = "T-G1";
const TARGET = "TG-1";
const SHIP_B = "SH-H1";
const TASK_B = "T-H1";
const PR_TASK = "P1.SS1.SH1.T1";
const PR_URL = "https://github.com/scratch/demo/pull/7";
const LABELS = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Task",
  item: "Target",
};

const p = (...parts: string[]): string => joinPath(PLAT, ...parts);

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${firstLine(r.stderr)}`);
  return r.stdout.trim();
}

function memoryBackend(): SecretBackend {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(JSON.stringify(k)) ?? null,
    set: async (k, v) => {
      m.set(JSON.stringify(k), v);
    },
    remove: async (k) => m.delete(JSON.stringify(k)),
  };
}

function scratchRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "gate@example.invalid"]);
  git(dir, ["config", "user.name", "Gate"]);
  writeFileSync(p(dir, "README.md"), "# scratch\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-q", "-m", "init"]);
}

function emptyPlan(project: string): string {
  return `${JSON.stringify({ title: project, project, labels: LABELS, items: [] })}\n`;
}

/** A fake StarFleet Command that serves the given usage rows. */
async function fakeGateway(
  rows: unknown[],
): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/api/usage/history") {
      res.end(JSON.stringify({ history: rows }));
      return;
    }
    if (u.pathname === "/api/keys") {
      res.end(JSON.stringify({ keys: [] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, server };
}

/** A stateful stand-in for the GitHub command line: one scratch pull request, OPEN until merged. */
function fakeGh(dir: string): { program: string; state: string } {
  mkdirSync(dir, { recursive: true });
  const state = p(dir, "pr-state.json");
  writeFileSync(state, JSON.stringify({ state: "OPEN", reviews: [] }));
  const js = p(dir, "gh.js");
  writeFileSync(
    js,
    `const fs = require("node:fs");
const a = process.argv.slice(2);
const f = ${JSON.stringify(state)};
const s = JSON.parse(fs.readFileSync(f, "utf8"));
if (a[0] === "pr" && a[1] === "review" && a.includes("--approve")) s.reviews.push("APPROVED");
else if (a[0] === "pr" && a[1] === "merge") s.state = "MERGED";
else { console.error("unexpected: " + a.join(" ")); process.exit(2); }
fs.writeFileSync(f, JSON.stringify(s));
`,
  );
  const exe = JSON.stringify(process.execPath);
  let program: string;
  if (process.platform === "win32") {
    program = p(dir, "gh.cmd");
    writeFileSync(program, `@echo off\r\n${exe} "${js}" %*\r\n`);
  } else {
    program = p(dir, "gh");
    writeFileSync(program, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
    chmodSync(program, 0o755);
  }
  return { program, state };
}

interface Group {
  id: string;
  cost_usd: number;
}

const sumGroup = (g: Group[]): number =>
  Math.round(g.reduce((a, x) => a + x.cost_usd, 0) * 1e4) / 1e4;

/** Run the real fleetctl against another fleet's home and return what it printed. */
function otherFleetctl(
  home: string,
  userHome: string,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  const [cmd, ...pre] = selfCommand() as [string, ...string[]];
  return new Promise((resolve) => {
    const kid = spawn(cmd, [...pre, ...args], {
      env: {
        ...process.env,
        FLEET_HOME: home,
        HOME: userHome,
        USERPROFILE: userHome,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    kid.stdout.on("data", (b: Buffer) => {
      out += b.toString("utf8");
    });
    kid.stderr.on("data", (b: Buffer) => {
      err += b.toString("utf8");
    });
    kid.on("error", (e) => resolve({ code: 1, out, err: String(e) }));
    kid.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

/** The core's answers as the Sector "pc" gives them: its own fleetctl, run for real against its own fleet home. */
function standInCore(o: {
  terminals: unknown[];
  otherHome: string;
  userHome: string;
}): HcSession {
  const exec = async (argv: string[]) => {
    const rest = argv.slice(1);
    let out: string;
    let err = "";
    let code = 0;
    if (rest.length === 1 && rest[0] === "--version") out = getVersion();
    else if (rest.join(" ") === "topology --local --json")
      out = JSON.stringify(
        await gatherLocalFleet(null, {
          fleetHome: o.otherHome,
          home: o.userHome,
        }),
      );
    else {
      const r = await otherFleetctl(o.otherHome, o.userHome, rest);
      out = r.out;
      err = r.err;
      code = r.code;
    }
    return {
      code,
      signal: null,
      ms: 1,
      stdout: b64(out),
      stderr: b64(err),
      timed_out: false,
      truncated: false,
    };
  };
  return {
    request: async (method: string, params: unknown) => {
      if (method === "hello") return { generation: 1 };
      if (method === "terminal.list") return { terminals: o.terminals };
      if (method === "machine.list")
        return {
          machines: [
            {
              host: "pc",
              id: "pc",
              name: "pc",
              state: "connected",
              target: "pc",
            },
          ],
        };
      if (method === "machine.exec")
        return exec((params as { argv: string[] }).argv);
      throw new Error(`unexpected core call ${method}`);
    },
    close: () => {},
  } as unknown as HcSession;
}

/** A stand-in Sector for a migration: a fake program, a free-disk figure and its own secret store. */
function migrationSector(
  root: string,
  name: string,
  o: { version: string; archive: boolean },
): { name: string; agent: AgentEnv; fleetHome: string } {
  const dir = p(root, `sector-${name}`);
  const fleetHome = p(dir, "fleet-home");
  const userHome = p(dir, "user");
  const data = p(dir, "data");
  const archive = p(userHome, ".mempalace", "palace");
  mkdirSync(fleetHome, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  writeFileSync(
    p(fleetHome, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      fleet_name: name,
      memory_alpha_sector: "source",
      starfleet_command: null,
    }),
  );
  if (name === "source") {
    // StarFleet Command's data folder with its access checks on, and a Memory Alpha archive.
    mkdirSync(data, { recursive: true });
    writeFileSync(p(data, "storage.bin"), "service data\n");
    hardenDataFolder(data);
    mkdirSync(p(archive, "seg-01"), { recursive: true });
    writeFileSync(p(archive, "seg-01", "vectors.bin"), "vectors\n");
    writeFileSync(
      p(userHome, ".mempalace", "config.json"),
      JSON.stringify({ palace_path: archive }),
    );
  }
  const secrets = memoryBackend();
  const memory: MemoryAgentEnv = {
    home: userHome,
    fleetHome,
    env: { FLEET_HOME: fleetHome, PATH: "" },
    archiveDir: archive,
    names: [name],
    secrets: { backend: secrets },
    mempalace: () => ({
      path: `${name}-mempalace`,
      version: o.version,
    }),
    freeBytes: () => 50 * 1024 ** 3,
    hub: {
      start: async () => ({ address: "http://127.0.0.1:9" }),
      stop: async () => {},
      health: async () => false,
    },
  };
  const agent: AgentEnv = {
    home: userHome,
    fleetHome,
    env: { FLEET_HOME: fleetHome, PATH: "" },
    dataDir: data,
    names: [name],
    secrets: { backend: secrets },
    program: () => ({ path: `${name}-omniroute`, version: o.version }),
    freeBytes: () => 50 * 1024 ** 3,
    health: async () => false,
    service: { start: async () => {}, stop: async () => {} },
    memory,
  };
  return { name, agent, fleetHome };
}

export async function runGate5(o: {
  out: (line: string) => void;
  /** Also open the real window and save a screenshot of each panel in this folder. */
  shotDir?: string;
}): Promise<number> {
  const root = realpathSync(scratchDir("fc-g5-"));
  const homeA = p(root, "fleet-a");
  const homeB = p(root, "fleet-b");
  const userHome = p(root, "user");
  const repoA = p(root, "alpha");
  const repoB = p(root, "beta");
  const repoP = p(root, "scratch-pr");
  for (const d of [homeA, homeB, userHome]) mkdirSync(d, { recursive: true });
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const savedHome = process.env.FLEET_HOME;
  const savedGh = process.env.FLEETCTL_GH;
  const servers: Server[] = [];
  let gwA = "";
  let gwB = "";
  let passed = 0;
  let total = 0;
  let broken: string | undefined;

  const step = async (
    name: string,
    detail: string,
    fn: () => void | Promise<void>,
    needs = false,
  ): Promise<void> => {
    total++;
    let line: string;
    if (broken !== undefined) line = `FAIL ${name}: not run, ${broken} failed`;
    else {
      try {
        await fn();
        passed++;
        line = `PASS ${name}: ${detail}`;
      } catch (e) {
        line = `FAIL ${name}: ${firstLine(e instanceof Error ? e.message : String(e))}`;
        if (needs) broken = name;
      }
    }
    o.out(line);
  };
  const check = (ok: boolean, why: string): void => {
    if (!ok) throw new Error(why);
  };
  const clean = (dir: string): void => {
    const s = git(dir, ["status", "--porcelain"]);
    check(
      s === "",
      `the Planetary Surface is no longer clean: ${firstLine(s)}`,
    );
  };

  o.out("fleetctl dev gate 5");
  try {
    process.env.FLEET_HOME = homeA;

    await step(
      "setup",
      "two fleets, each with a commissioned scratch spacedock, a Ship and a StarFleet Command stand-in",
      async () => {
        const rows = (cost: number[], ship: string, task: string) =>
          cost.map((c, i) => ({
            id: `${ship}-${i}`,
            timestamp: now.toISOString(),
            apiKeyName: `fleet-${ship}-commander`,
            session: task,
            provider: "anthropic",
            model: "claude-sonnet",
            promptTokens: 1000 * (i + 1),
            completionTokens: 100 * (i + 1),
            costUsd: c,
          }));
        const a = await fakeGateway(rows([0.0123, 0.0377], SHIP_A, TASK_A));
        const b = await fakeGateway(rows([0.4, 0.15, 0.2], SHIP_B, TASK_B));
        servers.push(a.server, b.server);
        gwA = a.url;
        gwB = b.url;
        for (const [repo, home, ship, task, budget] of [
          [repoA, homeA, SHIP_A, TASK_A, 5],
          [repoB, homeB, SHIP_B, TASK_B, 8],
        ] as const) {
          scratchRepo(repo);
          commission(repo, { home: userHome, fleetHome: home });
          writeFileSync(
            p(repo, ".fleet", "ledger", "plan.json"),
            emptyPlan("gate5"),
          );
          const opt = { home: userHome };
          await addItem(
            repo,
            { level: "epic", id: PLANET, title: "Planet" },
            opt,
          );
          await addItem(
            repo,
            { level: "feature", id: STATION, parent: PLANET, title: "Station" },
            opt,
          );
          await addItem(
            repo,
            { level: "sprint", id: ship, parent: STATION, title: ship },
            opt,
          );
          await addItem(
            repo,
            { level: "task", id: task, parent: ship, title: task },
            opt,
          );
          await launchShip(repo, ship, { home: userHome, budgetUsd: budget });
        }
        // Targets on the first spacedock for the tactical board.
        await addItem(
          repoA,
          { level: "item", id: TARGET, parent: TASK_A, title: "Target" },
          { home: userHome },
        );
        check(
          listSpacedocks({ fleetHome: homeA, home: userHome }).length === 1 &&
            listSpacedocks({ fleetHome: homeB, home: userHome }).length === 1,
          "each fleet should list its one spacedock",
        );
      },
      true,
    );

    await step(
      "topology",
      "two fleet groups, each with the spacedock count of its own spacedock list, and the blocked Commander shown",
      async () => {
        const core = standInCore({
          otherHome: homeB,
          userHome,
          terminals: [
            {
              address: "t-cmd",
              name: "cmd",
              labels: {
                "fleet.class": "claude-code",
                "fleet.role": "commander",
                "fleet.spacedock": "alpha",
                "fleet.ship": SHIP_A,
                "fleet.task": TASK_A,
              },
              state: "live",
              status: { state: "blocked" },
            },
          ],
        });
        const opts = (out: string[]) => ({
          out: (l: string) => out.push(l),
          err: (l: string) => out.push(l),
          connect: async () => core,
          fleetHome: homeA,
          home: userHome,
        });
        const js: string[] = [];
        check(
          (await runTopologyCommand(["--json"], opts(js))) === 0,
          "fleetctl topology failed",
        );
        const t = JSON.parse(js[0] as string) as { fleets: TopologyFleet[] };
        check(
          t.fleets.length === 2 && t.fleets.every((f) => f.reachable),
          `expected two reachable fleet groups, got ${t.fleets.map((f) => f.name).join(",")}`,
        );
        const mine = listSpacedocks({ fleetHome: homeA, home: userHome });
        const theirs = JSON.parse(
          (await otherFleetctl(homeB, userHome, ["spacedock", "ls", "--json"]))
            .out,
        ) as unknown[];
        const [local, pc] = t.fleets as [TopologyFleet, TopologyFleet];
        check(
          local.counts.spacedocks === mine.length &&
            pc.counts.spacedocks === theirs.length,
          "a fleet group's spacedock count differs from its spacedock list",
        );
        check(
          local.counts.ships === 1 &&
            pc.counts.ships === 1 &&
            local.counts.commanders === 1,
          "the Ships or the Commander are missing from the topology",
        );
        const text: string[] = [];
        await runTopologyCommand([], opts(text));
        const frame = text.join("\n");
        check(
          /^local$/m.test(frame) &&
            /^pc$/m.test(frame) &&
            /commander .*blocked/.test(frame),
          "the rendered topology does not show both fleet groups and the blocked Commander",
        );
        clean(repoA);
        clean(repoB);
      },
    );

    await step(
      "board",
      "the tactical board's counts equal plan health, and a Target held by a working Fighter is locked",
      async () => {
        const lines: string[] = [];
        check(
          (await main(["plan", "health", "--json", "--root", repoA], (l) =>
            lines.push(l),
          )) === 0,
          "fleetctl plan health failed",
        );
        const health = JSON.parse(lines.join("\n")) as {
          items: { rank: string; ready: boolean }[];
          targets: { total: number; done: number };
        };
        const core = standInCore({
          otherHome: homeB,
          userHome,
          terminals: [
            {
              address: "t-fighter",
              labels: {
                "fleet.target": TARGET,
                "fleet.class": "codex",
                "fleet.role": "fighter",
              },
              state: "running",
              status: { state: "working" },
              cwd: ".",
            },
          ],
        });
        const out: string[] = [];
        const code = await runBoardCommand(["--json", "--root", repoA], {
          out: (l) => out.push(l),
          err: (l) => out.push(l),
          connect: async () => core,
          home: userHome,
        });
        check(code === 0, "fleetctl board failed");
        const board = JSON.parse(out.join("\n")) as {
          counts: {
            readyStations: number;
            doneTargets: number;
            targets: number;
            lockedTargets: number;
          };
        };
        check(
          board.counts.readyStations ===
            health.items.filter((i) => i.rank === "space-station" && i.ready)
              .length,
          "ready Space Stations differ from plan health",
        );
        check(
          board.counts.doneTargets === health.targets.done &&
            board.counts.targets === health.targets.total,
          "Target counts differ from plan health",
        );
        check(
          board.counts.targets === 1 && board.counts.lockedTargets === 1,
          "the working Fighter's Target is not shown as locked",
        );
        clean(repoA);
      },
    );

    await step(
      "alert",
      "one alert for a blocked Commander, raised within 5 seconds and not raised again",
      async () => {
        const ran: AlertCommand[] = [];
        const skipped: string[] = [];
        let raised = 0;
        const stop = new AbortController();
        const watching = runWatcher({
          fleetHome: homeA,
          connect: null,
          pollMs: 100,
          wakeIdleMs: 0,
          verifyMs: null,
          monitorMs: null,
          providerMs: null,
          routeMs: null,
          memoryMs: null,
          budgetCheckMs: null,
          signal: stop.signal,
          alerts: (n, r) => {
            const a = handleRecord(n, r, {
              fleetHome: homeA,
              run: (c) => void ran.push(c),
              log: (l) => void skipped.push(l),
            });
            if (a !== undefined) raised++;
          },
        });
        try {
          await sleep(300);
          const t0 = Date.now();
          await appendEvent(
            repoA,
            {
              kind: "ship.report",
              actor: "berth-a",
              data: { state: "blocked", line: "waiting on a decision" },
            },
            { home: userHome },
          );
          const limit = 5000 * gateSlack();
          while (raised === 0 && Date.now() - t0 < limit) await sleep(50);
          check(raised === 1, "no alert was raised within 5 seconds");
          await sleep(600);
        } finally {
          stop.abort();
          await watching;
        }
        check(raised === 1, `${raised} alerts were raised, expected one`);
        // On Linux without notify-send the alert is one plain skip line instead.
        check(
          ran.length > 0 || skipped.length === 1,
          "the alert ran no notification command and logged no skip line",
        );
        const state = JSON.parse(
          readFileSync(p(homeA, "watcher", "alerts.json"), "utf8"),
        ) as { open: Record<string, string> };
        check(
          Object.keys(state.open).length === 1,
          "the blocked alert is not the one open alert",
        );
        clean(repoA);
      },
    );

    await step(
      "spend",
      "the spend panel's total equals the command line's, and each grouping adds up to it",
      async () => {
        const common = {
          home: userHome,
          fleetHome: homeA,
          env: {},
          now,
          cwd: repoA,
          secrets: { home: userHome, fleetHome: homeA, env: {} },
        };
        const out: string[] = [];
        const code = await runSpendCommand(
          [
            "--since",
            day,
            "--until",
            day,
            "--url",
            gwA,
            "--repo",
            repoA,
            "--json",
          ],
          { ...common, out: (l) => out.push(l), err: (l) => out.push(l) },
        );
        check(
          code === 0,
          `fleetctl spend failed: ${firstLine(out.join("\n"))}`,
        );
        const cli = JSON.parse(out[0] as string) as {
          total: SpendPanel["total"];
        };
        const panel = await buildSpendPanel({
          ...common,
          url: gwA,
          repo: repoA,
          date: day,
        });
        check(
          JSON.stringify(panel.total) === JSON.stringify(cli.total),
          "the panel's total differs from fleetctl spend",
        );
        check(
          panel.total.requests === 2 && panel.total.cost_cents === 5,
          `unexpected total ${panel.total.requests} requests, ${panel.total.cost_cents} cents`,
        );
        for (const d of ["spacedock", "ship", "rank", "task"] as const)
          check(
            sumGroup(panel.by[d]) === panel.total.cost_usd,
            `the ${d} groups do not add up to the total`,
          );
        const ship = panel.ships.find((s) => s.ship === SHIP_A);
        check(
          ship?.shield_usd === 5 && ship.spent_usd === 0.05,
          "the Ship's shield is not shown with its spend",
        );
      },
    );

    await step(
      "selector",
      "choosing the other fleet shows its own spend panel, and this fleet's stays its own",
      async () => {
        const flag = extractFleetFlag([
          "--fleet",
          "pc",
          "spend",
          "panel",
          "--json",
        ]);
        check(
          flag.fleet === "pc" && flag.rest.join(" ") === "spend panel --json",
          "--fleet <fleet> was not taken out of the command",
        );
        const core = standInCore({ otherHome: homeB, userHome, terminals: [] });
        const panelArgs = ["--date", day, "--repo", repoB, "--json"];
        const chunks: Uint8Array[] = [];
        const errs: string[] = [];
        const code = await runInFleet(
          "pc",
          ["spend", "panel", "--url", gwB, ...panelArgs],
          {
            out: () => {},
            err: (l) => errs.push(l),
            connect: async () => core,
            writeOut: (b) => void chunks.push(b),
            writeErr: (b) => void errs.push(Buffer.from(b).toString("utf8")),
          },
        );
        check(
          code === 0,
          `--fleet pc spend panel failed: ${firstLine(errs.join("\n"))}`,
        );
        const chosen = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        ) as SpendPanel;
        const own = JSON.parse(
          (
            await otherFleetctl(homeB, userHome, [
              "spend",
              "panel",
              "--url",
              gwB,
              ...panelArgs,
            ])
          ).out,
        ) as SpendPanel;
        check(
          JSON.stringify(chosen) === JSON.stringify(own),
          "the chosen fleet's panel differs from that fleet's own",
        );
        check(
          chosen.total.requests === 3 && chosen.total.cost_cents === 75,
          "the chosen fleet did not show its own spend",
        );
        const here = await buildSpendPanel({
          home: userHome,
          fleetHome: homeA,
          env: {},
          now,
          cwd: repoA,
          secrets: { home: userHome, fleetHome: homeA, env: {} },
          url: gwA,
          repo: repoA,
          date: day,
        });
        check(
          here.total.requests === 2 &&
            here.total.cost_usd !== chosen.total.cost_usd,
          "this fleet's panel should stay its own",
        );
        check(
          chosen.ships.some((s) => s.ship === SHIP_B) &&
            !chosen.ships.some((s) => s.ship === SHIP_A),
          "the chosen fleet shows the other fleet's Ship",
        );
      },
    );

    await step(
      "migrate-dry-run",
      "migrate --dry-run prints its steps for StarFleet Command and for Memory Alpha, and changes nothing",
      async () => {
        const source = migrationSector(root, "source", {
          version: "3.8.0",
          archive: true,
        });
        const dest = migrationSector(root, "dest", {
          version: "3.8.0",
          archive: false,
        });
        const opts = () => {
          const out: string[] = [];
          const err: string[] = [];
          return {
            out,
            err,
            o: {
              out: (l: string) => void out.push(l),
              err: (l: string) => void err.push(l),
              home: source.agent.home,
              env: { FLEET_HOME: source.fleetHome, PATH: "" },
              self: { name: "source", agent: source.agent },
              endpoint: async (n: string) =>
                n === "dest" ? localEndpoint("dest", dest.agent) : null,
              fleetNames: ["dest"],
            } as Parameters<typeof runMigrate>[1],
          };
        };
        // The source holds the secret the move reads; the dry run only checks it is there.
        await storeSecret("API_KEY_SECRET", "gate5-key-secret-value-0001", {
          backend: source.agent.secrets?.backend,
          home: source.agent.home,
          env: { FLEET_HOME: source.fleetHome },
        });
        const before = (d: string): string =>
          existsSync(d) ? readFileSync(p(d, "settings.json"), "utf8") : "";
        const settingsBefore = before(source.fleetHome);
        for (const [service, mark] of [
          ["starfleet-command", "hold the Ships"],
          ["memory-alpha", "hold filing"],
        ] as const) {
          const r = opts();
          const code = await runMigrate(
            [service, "--to", "dest", "--dry-run"],
            r.o,
          );
          check(
            code === 0,
            `${service} --dry-run exited ${code}: ${firstLine(r.err.join("\n"))}`,
          );
          const text = r.out.join("\n");
          check(
            text.includes("nothing is changed") && text.includes(mark),
            `${service} --dry-run did not print its steps`,
          );
          check(
            (text.match(/^ {2}\d+\. /gm) ?? []).length >= 6,
            `${service} --dry-run printed too few steps`,
          );
        }
        check(
          existsSync(dest.agent.dataDir as string) === false,
          "the dry run made the destination's data folder",
        );
        check(
          before(source.fleetHome) === settingsBefore &&
            !existsSync(p(source.fleetHome, "migrate.json")),
          "the dry run changed the source fleet",
        );
      },
    );

    await step(
      "pull-request",
      "a scratch pull request is approved and merged the way the panel does, ending MERGED with two ledger records",
      async () => {
        scratchRepo(repoP);
        commission(repoP, { home: userHome, fleetHome: homeA });
        git(repoP, ["branch", `fleet/cmd/${PR_TASK}`]);
        writeFileSync(
          p(repoP, ".fleet", "ops.toml"),
          'schema_version = 1\n[merge]\npolicy = "squash"\n[verify]\ncheck = "step-one"\n',
        );
        const plan: Plan = {
          title: "pr",
          project: "pr",
          labels: LABELS,
          items: [
            ["P1", "epic", null],
            ["P1.SS1", "feature", "P1"],
            ["P1.SS1.SH1", "sprint", "P1.SS1"],
          ]
            .map(
              ([id, level, parent]) =>
                ({
                  id,
                  level,
                  parent,
                  title: id,
                  status: "doing",
                  desc: "",
                }) as Plan["items"][number],
            )
            .concat({
              id: PR_TASK,
              level: "task",
              parent: "P1.SS1.SH1",
              title: "Do it",
              status: "review",
              desc: "",
              ref: 1,
              after: [],
              priority: "normal",
              pr: PR_URL,
            } as Plan["items"][number]),
        };
        writeFileSync(
          p(repoP, ".fleet", "ledger", "plan.json"),
          JSON.stringify(plan),
        );
        const gh = fakeGh(p(root, "gh"));
        process.env.FLEETCTL_GH = gh.program;
        const item = readPlan(repoP, { home: userHome })?.items.find(
          (i) => i.id === PR_TASK,
        );
        check(
          item !== undefined,
          "the scratch pull request is not in the plan",
        );
        const runStep: Exec = async (cmd, args, opts) => {
          // git runs for real; the check steps and the paired machine's probe pass.
          if (cmd !== "git") return { code: 0, output: "ok\n" };
          const r = spawnSync(cmd, args, { cwd: opts?.cwd, encoding: "utf8" });
          return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
        };
        const read = (): { state: string; reviews: string[] } =>
          JSON.parse(readFileSync(gh.state, "utf8"));
        const cli = async (args: string[]) => {
          const out: string[] = [];
          const err: string[] = [];
          const code = await main(
            args,
            (l) => out.push(l),
            (l) => err.push(l),
          );
          return { code, out, err };
        };
        // The panel runs `pr approve` and then `pr merge` with these arguments.
        const target = ["--task", PR_TASK, "--root", repoP];
        let r = await cli(["pr", "merge", ...target]);
        check(
          r.code === 1 && read().state === "OPEN",
          "merge went ahead before approval and verification",
        );
        r = await cli(["pr", "approve", ...target]);
        check(
          r.code === 0 && read().reviews[0] === "APPROVED",
          `approve failed: ${firstLine(r.err.join("\n"))}`,
        );
        check(read().state === "OPEN", "approval merged the pull request");
        r = await cli(["pr", "merge", ...target]);
        check(
          r.code === 1 && read().state === "OPEN",
          "merge went ahead without a pass on both machines",
        );
        await verifyItem(repoP, item as Plan["items"][number], {
          home: userHome,
          exec: runStep,
          // Both machines are run here: the paired machine's check is the same stand-in.
          config: { machine: "peer", remotePath: "unused" },
        });
        r = await cli(["pr", "merge", ...target]);
        check(
          r.code === 0 && read().state === "MERGED",
          `merge failed: ${firstLine(r.err.join("\n"))}`,
        );
        const list = await cli(["pr", "list", "--json", "--root", repoP]);
        const row = (
          JSON.parse(list.out.join("\n")) as {
            item: string;
            approved: boolean;
            merged: boolean;
          }[]
        ).find((x) => x.item === PR_TASK);
        check(
          row?.approved === true && row.merged === true,
          "the pull request list does not show it approved and merged",
        );
        const kinds = readLedger(ledgerPath(repoP, { home: userHome }))
          .records.map((x) => x.kind)
          .filter((k) => k === "pr.approve" || k === "pr.merge");
        check(
          kinds.join(",") === "pr.approve,pr.merge",
          `the ledger holds ${kinds.join(",") || "no"} approval and merge records`,
        );
        clean(repoP);
      },
    );

    if (o.shotDir !== undefined) {
      const shotDir = o.shotDir;
      await step(
        "window",
        "the open window shows the topology, board, spend, decisions and pull request panels with no error, and a screenshot of each is saved",
        async () => {
          // The window's fleetctl reads the service address from the fleet's settings: name the
          // stand-in there, or the Spend panel would ask the service this machine really runs.
          writeFleetSettings(homeA, {
            ...(readFleetSettings(homeA) ?? defaultFleetSettings()),
            starfleet_command: gwA,
          });
          const saved = await shootGate5Window({
            fleetHome: homeA,
            spacedock:
              listSpacedocks({ fleetHome: homeA, home: userHome })[0]?.name ??
              "alpha",
            shotDir,
          });
          check(
            saved.length === gate5Panels("x").length,
            "a panel has no screenshot",
          );
        },
      );
    }
  } finally {
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
    if (savedHome === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = savedHome;
    if (savedGh === undefined) delete process.env.FLEETCTL_GH;
    else process.env.FLEETCTL_GH = savedGh;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // the temporary folder is left for system cleanup
    }
  }
  o.out(
    passed === total
      ? `gate 5: PASS (${passed} of ${total} steps)`
      : `gate 5: FAIL (${passed} of ${total} steps passed)`,
  );
  return passed === total ? 0 : 1;
}

/** `fleetctl dev gate 5`. */
export async function runGate5Command(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  let shotDir: string | undefined;
  if (args.length === 2 && args[0] === "--shot" && args[1] !== "")
    shotDir = resolvePath(args[1] as string);
  else if (args.length > 0) {
    o.err(GATE5_USAGE);
    return 1;
  }
  try {
    return await runGate5({ out: o.out, shotDir });
  } catch (e) {
    o.err(`fleetctl dev gate: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
