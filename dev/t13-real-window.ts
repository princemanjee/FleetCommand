// Task P30.SS1.SH1.T13 proof on the Mac's REAL fleet home: a VISIBLE herdr-app window with this checkout's FleetView
// (a Herdr home of its own, so the installed FleetView is never touched) reading the Mac's own fleet home, its real
// spacedocks and its real live store. Nothing is seeded.
//   A. store up: every page pictured once the window has read the store; `fleetctl agent ls` written beside the counts.
//   B. store stopped (`fleetctl livestore down`): the window opened again; every page pictured 1 s after it is shown and
//      again a few seconds on: the saved copy, never blank.
//   C. store started again (`fleetctl livestore up`) with the same window open: a click polls; every page pictured again.
// The store is always started again, also when the run fails.
//   D. three proof decisions answered in a row in the window (--decisions id,id,id), as the owner answers them.
//   bun dev/t13-real-window.ts <out folder> --herdr-home <new folder> [--decisions id,id,id] [--reach name=ssh-target]      (run on the Mac)
//   on the PC add --store-ssh <the Mac's ssh target>: the store is stopped and started there
// The pictures hold real values: never commit them.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { interruptedIn } from "../src/window-proof.ts";
import { openProofWindow, type ProofWindow } from "./proof-window.ts";

// The PC too (supervisor's message 8): a separate visible window, never the owner's; the store on the Mac is stopped over ssh
// (--store-ssh <target>).
if (process.platform !== "darwin" && process.platform !== "win32")
  throw new Error("run this on the Mac or the PC");
const out = resolve(process.argv[2] ?? "t13-real-shots");
mkdirSync(out, { recursive: true });
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { getFleetHome } = await import("../src/fleet-home.ts");
const which = (p: string) =>
  process.platform === "win32"
    ? (spawnSync("where", [p], { encoding: "utf8" })
        .stdout.split(/\r?\n/)[0]
        ?.trim() as string)
    : (spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
        .stdout.split(/\r?\n/)[0]
        ?.trim() as string);
const hc = which("hc");
const fleetctl = which("fleetctl");
const app = findHerdrApp({ includeDefault: true }) as string;
const realHome = getFleetHome({});

const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s ${new Date().toISOString().slice(11, 23)}] ${s}`;
  log.push(l);
  console.log(l);
};

// Another machine's agent, `--agent <machine>:<project>|<name>`, so the chat after it is that agent's (message 29).
const agentArg = process.argv.indexOf("--agent");
const OTHER_AGENT = agentArg > 0 ? String(process.argv[agentArg + 1]) : null;
const PAGES: [string, string][] = [
  ["dashboard", "fleet-view.dashboard"],
  ["agents", "fleet-view.explorer-agents"],
  ...(OTHER_AGENT
    ? ([["agent-other", `fleet-view.go-agent:${OTHER_AGENT}`]] as [
        string,
        string,
      ][])
    : []),
  ["chat", "fleet-view.chat-full"], // the opened agent's conversation, full width; the same command puts it back
  ["map", "fleet-view.go:map"],
  ["topology", "fleet-view.go:topology"],
  ["machines", "fleet-view.go:machines"],
  ["spend", "fleet-view.go:spend"],
  ["plans", "fleet-view.go:artifacts"],
  ["mailbox", "fleet-view.mailbox"],
  ["shipslog", "fleet-view.go:shipslog"],
  ["decisions", "fleet-view.go:decisions"],
  ["tasks", "fleet-view.tasks-page"],
  ["activity", "fleet-view.go:project:FleetCommand@activity"],
  ["board", "fleet-view.go:project:FleetCommand@board"],
  ["plan", "fleet-view.go:project:FleetCommand@plan"],
  ["projects", "fleet-view.projects-page"],
  ["assimilations", "fleet-view.assimilations"],
  ["bugs", "fleet-view.bugs"],
  ["services", "fleet-view.services:all"],
  [
    "vm",
    `fleet-view.go:vm:${process.platform === "win32" ? "prince-desktop" : "macstudios-mac-studio"}`,
  ],
  ["limits", "fleet-view.limits"],
  ["templates", "fleet-view.templates"],
  ["builder", "fleet-view.templates:FleetCommand|new"], // a blank draft; nothing is saved
  ["re", "fleet-view.changes:FleetCommand|P30.SS1.SH1.T24|open"], // review.js, the Changes tab: the panel stays open, so last
];
// The owner's own layout (message 30): every run before used the plain one.
const LAYOUT = "fleet-view-lcars";
/** A program that prints all the time, so a terminal is open and changing while the pages draw, as in the owner's window. */
const TICKER = "setInterval(() => console.log(new Date().toISOString()), 250);";

const fc = (a: string[], timeout = 120_000) =>
  spawnSync(fleetctl, a, { encoding: "utf8", timeout });
type Row = { address?: string; name: string; status?: string };
const agentLs = () => {
  const r = fc(["agent", "ls", "--json"], 60_000);
  try {
    const rows = (JSON.parse(r.stdout || "[]") as Row[]).filter(
      (x) => x.address && x.address !== "-",
    );
    return `${rows.length} running, ${rows.filter((x) => x.status === "working").length} working: ${rows.map((x) => `${x.address} ${x.name} ${x.status}`).join("; ")}`;
  } catch {
    return `not read: ${(r.stderr || r.stdout).slice(0, 200)}`;
  }
};

// The window's own Herdr home: a folder this run makes outside the temporary folders (a window in a temporary one never
// signs in to the real store, task P10.SS1.SH1.T231), named with --herdr-home, new, and deleted at the end; only it.
const hhArg = process.argv.indexOf("--herdr-home");
if (hhArg < 0)
  throw new Error("name the window's Herdr home: --herdr-home <new folder>");
const appHome = resolve(String(process.argv[hhArg + 1]));
if (existsSync(appHome))
  throw new Error(`${appHome} is there already: name a new folder`);
mkdirSync(appHome, { recursive: true });
// The decisions answered in a row (proof decisions this task raised): --decisions <id,id,id>.
const decArg = process.argv.indexOf("--decisions");
const DECISIONS = decArg > 0 ? String(process.argv[decArg + 1]).split(",") : [];
// --no-outage: only the live pictures and the answers; the store is never stopped.
const NO_OUTAGE = process.argv.includes("--no-outage");
// --cache-round: every page opened cold (no page cache yet), then again in a new window from its cache, the store left up
// (the owner's order of 23 Dec); pictures after 1 s, and what each window loaded.
// --project <name>: the project in view while the pages are pictured. --chat-line <text>: afterwards, in a window with no
// project open, that line is sent from the First Mate chat and pictured (needs a First Mate in the window's own core).
const CACHE_ROUND = process.argv.includes("--cache-round");
// --only <page,page>: a short run to look into those pages; never a proof.
const onlyArg = process.argv.indexOf("--only");
const ONLY = onlyArg > 0 ? String(process.argv[onlyArg + 1]).split(",") : null;
const optionOf = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? String(process.argv[i + 1]) : null;
};
const PROJECT = optionOf("--project");
const CHAT_LINE = optionOf("--chat-line");
const HOLD = Number(optionOf("--hold") ?? 0); // minutes the last window stays on the Dashboard, pictured each minute
// --keep-pages: the fleet home's page caches stay where they are (every window saves there now), so nothing opens cold.
const KEEP_PAGES = process.argv.includes("--keep-pages");
// --size <width>x<height>: the window's size, to picture a page in a narrow window.
const [WIDTH, HEIGHT] = (optionOf("--size") ?? "1900x1100")
  .split("x")
  .map(Number) as [number, number];
class Done extends Error {}
const REACH = process.argv
  .flatMap((a, i) => (a === "--reach" ? [String(process.argv[i + 1])] : []))
  .map(
    (s) => [s.slice(0, s.indexOf("=")), s.slice(s.indexOf("=") + 1)] as const,
  );
// The store's own container is stopped and started again as it is: the built fleetctl lacks the compose file, the Mac
// checkout's branch has none, and `livestore up` from another compose file would make the container again from that
// file. `docker stop` / `docker start` keep the same container, its settings and its data.
// On the PC the store is the Mac's: --store-ssh <target> runs the same docker command there.
const storeSshArg = process.argv.indexOf("--store-ssh");
const storeSsh = storeSshArg > 0 ? String(process.argv[storeSshArg + 1]) : null;
const docker = storeSsh
  ? "/usr/local/bin/docker"
  : existsSync("/usr/local/bin/docker")
    ? "/usr/local/bin/docker"
    : which("docker");
const store = (op: "down" | "up") => {
  const a = [docker, op === "down" ? "stop" : "start", "fleet-live-store"];
  return storeSsh
    ? spawnSync("ssh", ["-o", "BatchMode=yes", storeSsh, a.join(" ")], {
        encoding: "utf8",
        timeout: 300_000,
      })
    : spawnSync(a[0] as string, a.slice(1), {
        encoding: "utf8",
        timeout: 300_000,
      });
};
const storeAnswers = () => {
  const r = storeSsh
    ? spawnSync(
        "ssh",
        [
          "-o",
          "BatchMode=yes",
          storeSsh,
          'export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"; fleetctl livestore status',
        ],
        { encoding: "utf8", timeout: 60_000 },
      )
    : fc(["livestore", "status"], 60_000);
  return `${r.status} ${(r.stdout + r.stderr).trim().split("\n").slice(0, 3).join(" | ")}`;
};
let env: Record<string, string | undefined> = {};
let core: ReturnType<typeof startCore> | undefined;
let kid: ProofWindow | undefined;
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shared = (): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"));
  } catch {
    return {};
  }
};
const shot = (name: string) => {
  const r = run(["shot", join(out, `${name}.png`)]);
  note(`picture ${name}.png${r.status === 0 ? "" : ` failed: ${r.stderr}`}`);
};
const errors = () =>
  run(["status"]).stdout.match(/"errors": \[[^\]]*\]/)?.[0] ?? "?";

/** Change the closed window's kept values: the next window starts with them. */
const keep = (change: (s: Record<string, unknown>) => void) => {
  const s = shared();
  change(s);
  writeFileSync(join(appHome, "shared.json"), JSON.stringify(s));
};

async function openWindow(first: boolean) {
  core = startCore(hc, realHome); // the real fleet home: its registry, its join.json, its secrets
  env = { ...core.env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
  // The private core knows no other machine; an answer to a decision held on another machine goes there through it, so
  // that machine is added to this core alone (its own state folder): --reach <name>=<ssh target>, as the Mac's core has it.
  for (const [name, target] of REACH) {
    const r = spawnSync(
      hc,
      ["machine", "add", target, "--name", name, "--json"],
      {
        env: core.env,
        encoding: "utf8",
        timeout: 120_000,
      },
    );
    note(
      `the run's core reaches ${name}: ${r.status} ${(r.stdout + r.stderr).trim().slice(0, 200)}`,
    );
  }
  const ticker = join(appHome, "ticker.mjs");
  writeFileSync(ticker, TICKER);
  if (first) {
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
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.chatHidden": false,
        layout: LAYOUT,
        ...(PROJECT ? { "mp.project": `local:${PROJECT}` } : {}),
      }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [40, 40, WIDTH, HEIGHT] }),
    );
    // Herdr's own "Updated to <version>" note shows once in a Herdr home that has not run this version; the owner's home
    // has (its update-notes.json names it), so this new home says so too, as his does.
    const ver = /(\d+\.\d+\.\d+)/.exec(
      spawnSync(app, ["--version"], { encoding: "utf8" }).stdout ?? "",
    )?.[1];
    if (ver)
      writeFileSync(
        join(appHome, "update-notes.json"),
        JSON.stringify({ last_run: ver, presented: [ver] }),
      );
  }
  const opened = Date.now();
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t13r-${process.pid}`,
    show: true,
    log: join(out, "window-output.log"),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 240) throw new Error("no window");
    await sleep(250);
  }
  note(`window answers after ${Date.now() - opened} ms`);
  // A space with a live terminal in it, as the owner has open: made by the window, so the terminal has a pane there.
  const space = run([
    "do",
    "space.new",
    JSON.stringify({
      name: "proof",
      folder: appHome.replaceAll("\\", "/"),
      argv: [process.execPath, ticker.replaceAll("\\", "/")],
    }),
  ]);
  note(
    `terminal opened: ${space.status} ${(space.stdout + space.stderr).trim().replace(/\s+/g, " ").slice(0, 160)}`,
  );
}
async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(1000);
  core?.stop();
  kid = undefined;
  core = undefined;
}

// The page caches (live/pages) are this branch's own; main's window saves beside them (live/last.json and its parts), which
// this run never touches. Caches already there are kept aside, so the first opening is cold, and put back at the end.
const pagesDir = join(realHome, "live", "pages");
const pagesBefore = join(out, "pages-before");
if (!KEEP_PAGES && existsSync(pagesDir)) {
  cpSync(pagesDir, pagesBefore, { recursive: true });
  rmSync(pagesDir, { recursive: true, force: true });
}
/** What the window on screen says of itself: its page's cache, and how often the mod's core was loaded (must be 1). */
const loads = (round: string) => {
  const s = shared();
  for (const k of ["mp.liveSeed", "mp.libBuilds", "mp.drawCuts", "mp.decSave"])
    note(`${round}: ${k} ${JSON.stringify(s[k])}`);
  // A draw cut off is in no log; the mod counts it (views.js).
  const cut = (s["mp.drawCuts"] as { cut?: Record<string, number> })?.cut;
  if (!cut || Object.keys(cut).length > 0) {
    note(
      `FAILED ${round}: draws cut off ${JSON.stringify(cut ?? "not counted")}`,
    );
    process.exitCode = 1;
  }
};
let storeDown = false;
try {
  note(
    `fleet home ${realHome}; store: ${fc(["livestore", "status"]).stdout.trim().split("\n")[0]}`,
  );

  if (CACHE_ROUND) {
    for (const round of ["cold", "cached"]) {
      // The task panel the last page left open would hide the chat in the next window.
      if (round !== "cold")
        keep((s) => {
          delete s["mp.taskPanel"];
        });
      await openWindow(round === "cold");
      for (const [page, cmd] of PAGES) {
        if (ONLY && !ONLY.includes(page)) continue;
        run(["do", cmd]);
        await sleep(1000);
        shot(`${round}-${page}-1s`);
        await sleep(4000);
        shot(`${round}-${page}-5s`);
        if (page === "chat") run(["do", cmd]);
        // A notification loads main.js again: it once brought a second copy of the mod and froze every view, so two are
        // raised in each window ("Not in any plan"), and the pages after them must still draw.
        if (page === "map" || page === "shipslog") {
          run(["do", `fleet-view.plan-open:T13-proof-${round}-${page}`]);
          await sleep(1500);
          shot(`${round}-notice-${page}`);
        }
      }
      // The terminal shown in the middle, the side column, chat and bars around it, as in the owner's picture.
      const center = (child: string) =>
        run([
          "do",
          "layout.select",
          JSON.stringify({ stack: "mp-center", child }),
        ]);
      center("mp-terms");
      await sleep(3000);
      shot(`${round}-terminal`);
      center("mp-view");
      if (round === "cached")
        for (const [i, id] of DECISIONS.entries()) {
          run(["do", "fleet-view.go:decisions"]);
          await sleep(2000);
          run(["do", `fleet-view.decide:${id}`]);
          await sleep(3000);
          shot(`decision-${i + 1}-dialog`);
          run(["do", "fleet-view.form-submit"]);
          await sleep(1000);
          shot(`decision-${i + 1}-after-1s`);
          await sleep(6000);
          shot(`decision-${i + 1}-after-7s`);
        }
      run(["do", "fleet-view.dashboard"]);
      await sleep(3000);
      shot(`${round}-dashboard-end`);
      // The Dashboard left open: its refresh runs again and again there, and one cut off shows only in the window's log.
      if (round === "cached")
        for (let m = 1; m <= HOLD; m++) {
          await sleep(60_000);
          shot(`dashboard-held-${m}min`);
        }
      note(`${round}: fleetctl agent ls = ${agentLs()}`);
      note(`${round} errors: ${errors()}`);
      await closeWindow();
      loads(round);
    }
    if (CHAT_LINE) {
      keep((s) => {
        delete s["mp.project"];
        s["mp.view"] = { kind: "dashboard" };
      });
      await openWindow(false);
      await sleep(8000);
      shot("chat-no-project");
      // Opens the chat as the First Mate button does (the Dashboard keeps it hidden), then sends the line.
      run(["do", `fleet-view.first-mate-say:${CHAT_LINE}`]);
      await sleep(5000);
      shot("chat-sent-5s");
      await sleep(25_000);
      shot("chat-sent-30s");
      note(`chat errors: ${errors()}`);
      await closeWindow();
      loads("chat");
    }
    throw new Done();
  }

  // A. store up
  await openWindow(true);
  await sleep(60_000); // the first poll of the whole store
  note(`A: fleetctl agent ls = ${agentLs()}`);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(4000);
    shot(`A-up-${page}`);
  }
  // Three decisions answered in a row, each as the owner answers one: its Decide dialog (recommended option chosen),
  // then Record decision; the page is pictured after each.
  // Each answer is pictured 3 s after Record decision and again 30 s after, before the next dialog opens, so one answer
  // never runs into the next (run 2 opened the third dialog over the second's "Working…").
  for (const [i, id] of DECISIONS.entries()) {
    run(["do", `fleet-view.decide:${id}`]);
    await sleep(4000);
    shot(`A-decision-${i + 1}-dialog`);
    run(["do", "fleet-view.form-submit"]);
    await sleep(3000);
    shot(`A-decision-${i + 1}-saved-3s`);
    await sleep(27_000);
    shot(`A-decision-${i + 1}-saved-30s`);
  }
  if (DECISIONS.length) {
    await sleep(20_000);
    run(["do", "fleet-view.go:decisions"]);
    await sleep(4000);
    shot("A-decisions-after-three");
  }
  note(`A errors: ${errors()}`);
  await closeWindow();
  const sa = shared();
  for (const k of [
    "mp.live",
    "mp.projBuilt",
    "mp.dashRefresh",
    "mp.decisions",
    "mp.decSave",
    "mp.backupSteps",
  ])
    note(`A: ${k} ${JSON.stringify(sa[k])}`);
  if (NO_OUTAGE) throw new Done();

  // B. store stopped
  const down = store("down");
  storeDown = true;
  note(
    `B: livestore down: ${down.status} ${(down.stdout + down.stderr).trim().slice(0, 300)}`,
  );
  note(`B: store answers: ${storeAnswers()}`);
  await openWindow(false);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(1000);
    shot(`B-down-${page}-1s`);
  }
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]);
    await sleep(3000);
    shot(`B-down-${page}-later`);
  }
  note(`B errors: ${errors()}`);

  // C. store started again, same window
  const up = store("up");
  storeDown = up.status !== 0;
  note(
    `C: livestore up: ${up.status} ${(up.stdout + up.stderr).trim().slice(0, 300)}`,
  );
  note(`C: store answers: ${storeAnswers()}`);
  await sleep(10_000);
  for (const [page, cmd] of PAGES) {
    run(["do", cmd]); // a click polls the store
    await sleep(page === "dashboard" ? 40_000 : 4000);
    shot(`C-back-${page}`);
  }
  note(`C: fleetctl agent ls = ${agentLs()}`);
  note(`C errors: ${errors()}`);
  await closeWindow();
  const sc = shared();
  for (const k of [
    "mp.live",
    "mp.copyTrace",
    "mp.liveSeed",
    "mp.projBuilt",
    "mp.dashRefresh",
    "mp.decisions",
    "mp.decSave",
  ])
    note(`C: ${k} ${JSON.stringify(sc[k])}`);
} catch (e) {
  if (!(e instanceof Done)) throw e;
  note("the store was left up; no outage pictures");
} finally {
  if (kid) await closeWindow().catch(() => {});
  // The window's own notes, kept with the pictures before its folder goes: shared.json and the owner-inputs trace.
  for (const f of ["shared.json", "mods/fleet-view/.gen/owner-inputs.log"])
    try {
      cpSync(join(appHome, f), join(out, `window-${f.split("/").pop()}`));
    } catch {}
  if (storeDown) {
    const up = store("up");
    note(
      `finally: livestore up: ${up.status} ${(up.stdout + up.stderr).trim().slice(0, 300)}`,
    );
  }
  note(`store answers: ${storeAnswers()}`);
  // The window's own log, not its status: a step cut off by the runtime is named only there (the supervisor's message 24).
  const cut = interruptedIn(out);
  note(`steps cut off, by the window's log: ${cut.length}`);
  for (const l of cut) note(`FAILED ${l}`);
  if (cut.length > 0) process.exitCode = 1;
  // Take the run's own page caches away, put back any that were there.
  if (!KEEP_PAGES) {
    rmSync(pagesDir, { recursive: true, force: true });
    if (existsSync(pagesBefore)) {
      cpSync(pagesBefore, pagesDir, { recursive: true });
      rmSync(pagesBefore, { recursive: true, force: true });
    }
    note("the fleet home's page caches are as they were");
  }
  rmSync(appHome, { recursive: true, force: true }); // the folder this run made, and only it
  note(
    `Herdr home of the run deleted: ${appHome} (${existsSync(appHome) ? "STILL THERE" : "gone"})`,
  );
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
}
