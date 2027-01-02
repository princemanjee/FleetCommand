// `fleetctl window check --live` (task P32.SS1.SH2.T52): the driver. It opens a FleetView of its own, hidden, on this
// machine's real fleet, and reads it. It presses nothing and types nothing.
//
// What keeps it from writing: the window's fleetctl is this file run as a guard, which runs only what only reads
// (src/window-check-live.ts readAllowed); the fleet home the window itself writes files to is a folder of the run's
// own, holding copies of the three files it reads there; its Herdr home is its own too, so no window in use changes.
// The words and pictures hold real values: they go to a git-ignored folder, never into a commit or a report.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getFleetHome } from "../src/fleet-home.ts";
import { checkMod, findHerdrApp, runInstallCommand } from "../src/install.ts";
import type { Part } from "../src/window-check.ts";
import {
  comparesFor,
  factsFor,
  type LivePage,
  readAllowed,
  runLive,
  subjectOf,
  windowTree,
} from "../src/window-check-live.ts";
import { pagesFor } from "../src/window-check-pages.ts";
import { findProgram } from "./find-program.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

type Io = { out: (line: string) => void; err: (line: string) => void };
type Env = Record<string, string | undefined>;

const CLI = resolve(import.meta.dir, "..", "src", "cli.ts");

/** The environment of the real fleet's own commands, without what ties this process to its terminal or its task. */
function realEnv(): Env {
  const env: Env = { ...process.env };
  for (const name of [
    "HC_TERMINAL_SOCKET",
    "HC_TERMINAL_ID",
    "HC_SCOPE",
    "FLEET_COMMANDER_TASK",
  ])
    delete env[name];
  return {
    ...env,
    FLEET_HOME: getFleetHome({}),
    FLEETCTL_NO_ICON: "1",
    FLEETCTL_NO_ROSTER_SYNC: "1",
    FLEETCTL_NO_HOME_PULL: "1",
    FLEETCTL_NO_RETRO: "1",
  };
}

interface Guard {
  env: Env;
  /** The fleet home the window is told of: the run's own folder. */
  home: string;
  /** The run's own folder: the only place a file may be written for the window. */
  tree: string;
  /** Where refused commands are written down. */
  refused: string;
}

/** The window's fleetctl: `bun dev/window-check-live.ts --guard <file> <words>`. */
async function guard(file: string, argv: string[]): Promise<number> {
  const g = JSON.parse(readFileSync(file, "utf8")) as Guard;
  if (!readAllowed(argv, g.tree)) {
    appendFileSync(g.refused, `${argv.slice(0, 3).join(" ")}\n`);
    console.error("fleetctl: the live window check only reads; not run");
    return 1;
  }
  if (argv.join(" ").startsWith("fleet home")) {
    console.log(JSON.stringify({ home: g.home }));
    return 0;
  }
  const kid = spawn(process.execPath, [CLI, ...argv], {
    env: g.env as NodeJS.ProcessEnv,
    stdio: "inherit",
  });
  return new Promise((done) => kid.on("exit", (c) => done(c ?? 1)));
}

/** A read of the real fleet through this checkout's fleetctl; throws with what it said when it does not answer. */
export function asker(env: Env) {
  return async (argv: string[]): Promise<unknown> => {
    if (!readAllowed(argv)) throw new Error(`not a read: ${argv.join(" ")}`);
    const kid = Bun.spawn([process.execPath, CLI, ...argv, "--json"], {
      env: env as Record<string, string>,
      stdout: "pipe",
      stderr: "pipe",
    });
    const limit = setTimeout(() => kid.kill(), 120_000);
    const [said, erred] = await Promise.all([
      new Response(kid.stdout).text(),
      new Response(kid.stderr).text(),
    ]);
    const code = await kid.exited;
    clearTimeout(limit);
    // The last line it wrote is why: a warning may stand above it.
    if (code !== 0)
      throw new Error(erred.trim().split("\n").at(-1) || `it ended ${code}`);
    try {
      return JSON.parse(said);
    } catch {
      throw new Error("its answer is not JSON");
    }
  };
}

/** Every terminal of the real core with its size, to see that the run changed none. */
function terminalsNow(hc: string, env: Env): string {
  const r = spawnSync(hc, ["ls", "--json"], { env, encoding: "utf8" });
  try {
    const rows = (JSON.parse(r.stdout) as { terminals: { address: string }[] })
      .terminals;
    return rows
      .map((t) => {
        const got = spawnSync(hc, ["get", "--json", t.address], {
          env,
          encoding: "utf8",
        }).stdout;
        const size = got.match(/"(cols|rows|width|height)":\s*\d+/g) ?? [];
        return `${t.address} ${size.join(" ")}`;
      })
      .sort()
      .join("\n");
  } catch {
    return "";
  }
}

export async function runLiveCheck(argv: string[], io: Io): Promise<number> {
  const strange = argv.find(
    (a, i) =>
      !["--live", "--page", "--out"].includes(a) &&
      !["--page", "--out"].includes(argv[i - 1] ?? ""),
  );
  const option = (name: string) => {
    const i = argv.indexOf(name);
    return i < 0 ? undefined : (argv[i + 1] ?? "");
  };
  if (strange !== undefined) {
    io.err(`window check --live: ${strange} does not go with --live`);
    return 2;
  }
  // Only the ids are used here, whatever the names.
  const ids = pagesFor({ shop: "s", here: "h" }).map((p) => p.id);
  const only = option("--page")?.split(",").filter(Boolean);
  const unknown = only?.filter((p) => !ids.includes(p));
  if (only !== undefined && (only.length === 0 || unknown?.length)) {
    io.err(`window check: --page takes ${ids.join(", ")}`);
    return 2;
  }
  const hc = findProgram("hc");
  const app = findHerdrApp({ includeDefault: true });
  if (!hc || !app) {
    io.err(`window check: ${!app ? "herdr-app" : "hc"} was not found`);
    return 1;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = resolve(
    option("--out") ?? join(".fleet", "window-check-live", stamp),
  );
  mkdirSync(out, { recursive: true });
  // A folder git does not ignore would put real values one `git add` from a commit.
  const inGit = spawnSync("git", ["-C", out, "rev-parse", "--git-dir"]);
  if (inGit.status === 0) {
    const ignored = spawnSync("git", ["-C", out, "check-ignore", "-q", out]);
    if (ignored.status !== 0) {
      io.err(
        "window check --live: --out must be a folder git ignores: the run holds real data",
      );
      return 2;
    }
  }

  const real = realEnv();
  const ask = asker(real);
  const subject = await subjectOf(ask);
  const tree = windowTree(homedir(), process.pid);
  rmSync(tree, { recursive: true, force: true });
  const appHome = join(tree, "app");
  const home = join(tree, "fleet");
  // The guard's file holds this process's environment: it stays in the system's temporary folder.
  const own = mkdtempSync(join(tmpdir(), "fc-wcl-"));
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(appHome, { recursive: true });
  for (const f of [
    "settings.json",
    "fleet.name",
    "live-store/join.json",
    "live-store/charge.json",
  ])
    if (existsSync(join(real.FLEET_HOME as string, f)))
      copyFileSync(join(real.FLEET_HOME as string, f), join(home, f));
  const guardFile = join(own, "guard.json");
  const refused = join(out, "refused.log");
  writeFileSync(
    guardFile,
    JSON.stringify({ env: real, home, tree, refused } satisfies Guard),
    { mode: 0o600 },
  );

  const env: Env = {
    ...real,
    FLEET_HOME: home,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
  };
  let window: ProofWindow | undefined;
  const end = () => {
    try {
      window?.close();
    } catch {}
    window = undefined;
    rmSync(tree, { recursive: true, force: true });
    rmSync(own, { recursive: true, force: true });
  };
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.once(sig, () => {
      end();
      process.exit(2);
    });
  const before = terminalsNow(hc, real);
  try {
    const log: string[] = [];
    const installed = runInstallCommand(["ui"], {
      out: (l) => log.push(l),
      err: (l) => log.push(l),
      herdrHome: appHome,
      env: env as NodeJS.ProcessEnv,
      srcDir: resolve(import.meta.dir, "..", "src"),
      execPath: process.execPath,
      ask: () => false,
      check: (program, folder) =>
        checkMod(program, folder, {
          timeoutMs: 300_000,
          env: env as NodeJS.ProcessEnv,
        }),
    });
    if (installed !== 0) throw new Error(`install ui: ${log.join("\n")}`);
    const mod = join(appHome, "mods", "fleet-view");
    writeFileSync(
      join(mod, "fleetctl.json"),
      JSON.stringify({
        command: process.execPath,
        args: [import.meta.path, "--guard", guardFile],
      }),
    );
    // The spacedock the project pages show is the one with the most agents at work.
    const shop = subject.shop?.name ?? "";
    const here = subject.here ?? "";
    const agent = subject.agent;
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        "mp.windowCheck": true,
        "mp.project": `local:${shop}`,
        // Its row of the side list stands open, so that the number beside "Agents" is read.
        "mp.expanded": [`local:${shop}`],
        layout: "fleet-view-lcars",
      }),
    );
    writeFileSync(
      join(appHome, "settings.json"),
      JSON.stringify({ sounds: { enabled: false } }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [0, 0, 1900, 1100] }),
    );
    const sh = (a: string[]) =>
      spawnSync(app, a, { env, encoding: "utf8", timeout: 60_000 });
    const wordsFile = join(mod, ".gen", "window-words.json");
    let opened = 0;
    const start = async () => {
      window?.close();
      rmSync(wordsFile, { force: true });
      window = openProofWindow({
        app,
        env,
        appHome,
        name: `fc-wcl-${process.pid}`,
        log: join(out, `window-output-${++opened}.log`),
      });
      for (let i = 0; sh(["status"]).status !== 0; i++) {
        if (i > 360) throw new Error("the window did not start");
        await sleep(500);
      }
      // The window's first read of the store, as after a start.
      await sleep(15_000);
    };
    await start();
    io.out("The window is open, hidden. Reading the real fleet.");
    const draw = () => sh(["shot", join(tree, "draw.png")]);
    let tag = 0;
    const words = async (): Promise<Part[]> => {
      for (let asked = 0; asked < 4; asked++) {
        const t = `live${++tag}`;
        draw();
        sh(["do", `fleet-view.words:${t}`]);
        for (let i = 0; i < 60; i++) {
          try {
            const w = JSON.parse(readFileSync(wordsFile, "utf8")) as {
              tag?: string;
              parts?: Part[];
            };
            if (w.tag === t) return w.parts ?? [];
          } catch {}
          await sleep(50);
        }
      }
      throw new Error("the window did not say its words");
    };
    const specs = pagesFor({ shop, here }).filter(
      (p) => !only || only.includes(p.id),
    );
    const pages: LivePage[] = specs.map((p) => ({
      id: p.id,
      title: p.title,
      compares: comparesFor(p.id),
    }));
    let on = "";
    const open = async (id: string) => {
      const spec = specs.find((p) => p.id === id);
      if (!spec || on === id) return;
      const last = specs.find((p) => p.id === on);
      for (const c of last?.after ?? []) sh(["do", c]);
      for (const c of spec.first ?? []) {
        sh(["do", c]);
        await sleep(2000);
      }
      sh([
        "do",
        spec.id === "agent" && agent
          ? `fleet-view.go-agent:${shop}|${agent}`
          : spec.go,
      ]);
      draw();
      if (spec.drawn) sh(["do", spec.drawn.run]);
      // A page reads what it shows once it is drawn: asked until it says the same twice with nothing still being read,
      // for up to a minute.
      let was = "";
      for (let i = 0; i < 30; i++) {
        await sleep(2000);
        const view = (await words()).filter((p) => p.part.startsWith("view"));
        const now = JSON.stringify(view);
        const waiting = view.some((p) =>
          p.words.some((w) => /^(…|reading\b)|not read yet/i.test(w)),
        );
        if (i > 3 && now === was && !waiting) break;
        was = now;
      }
      on = id;
    };
    const readPage = async (page: LivePage) => {
      await open(page.id);
      const parts = await words();
      // A page longer than the window is read further down too.
      for (const command of [
        "fleet-view.page:middle",
        "fleet-view.page:bottom",
      ]) {
        sh(["do", command]);
        await sleep(700);
        parts.push(...(await words()).filter((p) => p.part.startsWith("view")));
      }
      sh(["do", "fleet-view.page:top"]);
      sh(["shot", join(out, `${page.id}.png`)]);
      writeFileSync(
        join(out, `${page.id}.words.json`),
        JSON.stringify(parts, null, 1),
      );
      return parts;
    };
    const code = await runLive({
      pages,
      // A window that stops answering is opened again and the page read once more, so that one page does not take
      // the rest with it. A page that stops a fresh window too is named with what the window said.
      read: async (page) => {
        try {
          return await readPage(page);
        } catch {
          on = "";
          await start();
          try {
            return await readPage(page);
          } catch {
            const said = readFileSync(
              join(out, `window-output-${opened}.log`),
              "utf8",
            );
            const why = said.includes("out of memory")
              ? "the window ran out of memory"
              : "the window said nothing";
            on = "";
            await start();
            throw new Error(
              `the window stopped answering on this page: ${why}`,
            );
          }
        }
      },
      facts: (page) =>
        factsFor(
          page.compares.map((c) => c.fact),
          ask,
          subject,
        ),
      out: (line) => {
        appendFileSync(join(out, "result.txt"), `${line}\n`);
        io.out(line);
      },
    });
    const after = terminalsNow(hc, real);
    // Agents come and go by themselves: a terminal that stayed and changed its size is what a window could have done.
    const now = new Map(after.split("\n").map((l) => [l.split(" ")[0], l]));
    const resized = before
      .split("\n")
      .filter((l) => (now.get(l.split(" ")[0]) ?? l) !== l);
    if (resized.length)
      io.err(
        `window check --live: ${resized.length} terminals changed size during the run`,
      );
    if (existsSync(refused))
      io.out(
        `Commands the window asked for and was refused: ${[...new Set(readFileSync(refused, "utf8").trim().split("\n"))].join("; ")}`,
      );
    io.out(`Words and pictures (real data, never commit): ${out}`);
    return resized.length ? 1 : code;
  } finally {
    end();
  }
}

if (import.meta.main && process.argv[2] === "--guard")
  process.exit(await guard(process.argv[3] as string, process.argv.slice(4)));
