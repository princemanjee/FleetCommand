// Task P10.SS1.SH1.T234 proof: the real Herdr window with this checkout's FleetView keeps every owner input. The owner,
// 21 Dec 2026: "FROM NOW ON EVERY MESSAGE I SEND GETS TREATED LIKE GOLD AND HAS A BACK UP, A REDUNDANCY TO THE BACK UP,
// AND A CONTINGENCY TO THE REDUNDANCY".
// A private herdr-core, a Herdr home and a fleet home of their own, and a throwaway spacedock with one test decision,
// so the owner's window, fleet home, store and projects are never touched. The window sits off every screen. The
// "second machine" (the contingency copy) is a folder of the proof (FLEET_OWNER_INPUTS_COPY_DIR).
//   1. The live store is down (join.json names a port nobody listens on) and the spacedock's ledger cannot be
//      written (its events.jsonl is a folder), so nothing can be delivered. A chat line is sent (`chat-say:`) and the
//      decision answered (`decide:<id>`, `form-submit`). Both must be in the window's backup at once, marked
//      "Not yet delivered, retrying". A draft is typed (`chat-type:`), the page switched and back.
//   2. The window is closed. The ledger is put back (the store "is back"), the window opened again on the same home:
//      both inputs must reach the ledger once each, marked delivered and kept, the draft still in its box, and
//      `fleetctl owner-inputs --since today` must list both with all three copies.
//   bun dev/t234-owner-inputs-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t234-shots");
mkdirSync(out, { recursive: true });

const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

// A Windows path, not Git Bash's `command -v` (/c/...), which Windows cannot spawn.
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
const log: string[] = [];
const note = (s: string) => {
  log.push(s);
  console.log(s);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const tree = mkdtempSync(join(tmpdir(), "fc-t234-"));
const home = join(tree, "home");
const second = join(tree, "second-machine");
mkdirSync(join(home, "live-store"), { recursive: true });
const SD = "T234proof";
const SLUG = `local:${SD}`;
const repo = join(tree, SD);
const ID = "P1.SS1.SH1.T1.D1";
const TASK = "P1.SS1.SH1.T1";
const CHAT = "T234 proof: a chat line sent while the store is down";
const CHAT2 = "T234 proof: a second chat line, also while the store is down";
const DRAFT = "T234 proof: typed, not sent";
// The window's fleetctl runs through the private core, which takes this process's environment: the second machine's
// stand-in must be set here, not only in the window's.
process.env.FLEET_OWNER_INPUTS_COPY_DIR = second;
const fcEnv = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: second,
};
const fc = (args: string[], cwd = repo) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: fcEnv,
  });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
};

mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
spawnSync(
  "git",
  [
    "-c",
    "user.name=proof",
    "-c",
    "user.email=proof@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  ],
  { cwd: repo },
);
note(`commission: ${fc(["commission", "."]).out.split("\n").pop()}`);
note(
  `task: ${fc(["task", "add", "--adhoc", "--desc", "T234 proof task"]).out}`,
);
note(
  `hold: ${
    fc([
      "hold",
      TASK,
      "--prompt",
      "T234 proof: answer this with the store down",
      "--option",
      "Keep it",
      "--reason",
      "Proves the answer is kept.",
      "--option",
      "Drop it",
      "--reason",
      "Nothing changes.",
      "--recommend",
      "1",
      "--no-suggest",
      "--no-auto",
    ]).out
  }`,
);

note(
  `say: ${fc(["say", "admiral", "T234 proof: the ledger's first line", "--from", "first-mate"]).out}`,
);

// The store down. `fleetctl say` and `answer` write the spacedock's ledger, not the live store, so "down" here is the
// ledger that cannot be written: nothing the owner sends can be delivered. (A window joined to a store that is down and
// holding no earlier values shows no project or decision at all; the owner's window holds them.) The window reads the
// spacedock without a store (no join.json), as a window not joined to one does.

const ledger = join(repo, ".fleet", "ledger", "events.jsonl");
const ledgerAside = `${ledger}.aside`;
const breakLedger = () => {
  renameSync(ledger, ledgerAside);
  mkdirSync(ledger);
};
const mendLedger = () => {
  rmSync(ledger, { recursive: true, force: true });
  renameSync(ledgerAside, ledger);
};
const ledgerEvents = () =>
  readFileSync(ledger, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(
      (l) => JSON.parse(l) as { kind: string; data?: Record<string, unknown> },
    );

const appHome = mkdtempSync(join(tmpdir(), "fh-t234-"));
const backup = join(appHome, "mods", "fleet-view", ".gen", "owner-inputs");
const backupLines = (): Record<string, unknown>[] =>
  existsSync(backup)
    ? readdirSync(backup)
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) =>
          readFileSync(join(backup, f), "utf8")
            .split("\n")
            .filter(Boolean)
            .flatMap((l) => {
              try {
                return [JSON.parse(l)];
              } catch {
                return [];
              }
            }),
        )
    : [];
const inputs = () => backupLines().filter((x) => x.id && !x.receipt);
const receipts = (id: unknown) =>
  backupLines()
    .filter((x) => x.receipt === id)
    .map((x) => x.step);

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
const shot = (n: string) => {
  const f = join(out, `${n}.png`);
  const r = run(["shot", f]);
  note(`frame: ${f} ${r.status === 0 ? "" : r.stderr}`);
};
const drafts = (): Record<string, string> => {
  try {
    return JSON.parse(
      readFileSync(
        join(appHome, "mods", "fleet-view", ".gen", "drafts.json"),
        "utf8",
      ),
    ) as Record<string, string>;
  } catch {
    return {};
  }
};
const traceText = () => {
  try {
    return readFileSync(
      join(appHome, "mods", "fleet-view", ".gen", "owner-inputs.log"),
      "utf8",
    );
  } catch {
    return "";
  }
};
const chatFirst = () => {
  try {
    return readFileSync(
      join(appHome, "mods", "fleet-view", ".gen", "chat-first.log"),
      "utf8",
    );
  } catch {
    return "";
  }
};
const sharedOf = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
// A window kept off every screen runs a page's timers and the work they start only while something drives it; a shot
// repaints without running the chat's code, a palette command runs it (the owner's window runs it whenever something
// changes). While waiting, the project page is shown again every 3 s, which changes nothing on screen.
async function until(f: () => boolean, ms: number, what: string, poke = true) {
  const t0 = Date.now();
  let poked = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) {
      check(false, `${what} (not within ${ms} ms)`);
      return false;
    }
    if (kid && poke && Date.now() - poked > 3000) {
      run(["do", `fleet-view.go:project:${SLUG}`]);
      poked = Date.now();
    }
    await sleep(250);
  }
  check(true, `${what} (${Date.now() - t0} ms)`);
  return true;
}

async function openWindow(tag: string, first: boolean) {
  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
    FLEET_OWNER_INPUTS_COPY_DIR: second,
  };
  if (first) {
    const il: string[] = [];
    const ic = runInstallCommand(["ui"], {
      out: (l) => il.push(l),
      err: (l) => il.push(l),
      herdrHome: appHome,
      env,
      srcDir: join(repoRoot, "src"),
      execPath: process.execPath,
      ask: () => false,
    });
    if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
    writeFileSync(
      join(appHome, "shared.json"),
      JSON.stringify({
        "frame.welcomed": "finished",
        "mp.project": SLUG,
        "mp.chatHidden": false,
        layout: "fleet-view",
      }),
    );
    writeFileSync(
      join(appHome, "window.json"),
      JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
    );
  }
  // Hidden, never on the owner's desktop (dev/proof-window.ts, task P10.SS1.SH1.T171).
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t234-${tag}-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  run(["do", `fleet-view.go:project:${SLUG}`]);
}

// Stopped from outside (Ctrl+C, a time limit): the window and the core it started are closed all the same.
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    try {
      kid?.close();
    } catch {}
    try {
      core?.stop();
    } catch {}
    if (existsSync(ledgerAside)) mendLedger();
    process.exit(2);
  });

async function closeWindow() {
  try {
    kid?.close();
  } catch {}
  for (let i = 0; i < 60 && run(["status"]).status === 0; i++) await sleep(500);
  await sleep(1500);
  core?.stop();
  kid = undefined;
  core = undefined;
}

try {
  // ---- 1. Store down, ledger unwritable: send a chat line and a decision answer.
  note("---- 1. the window open; then the ledger cannot be written");
  await openWindow("1", true);
  // A loaded machine takes minutes for the first read (the Mac, 21 Dec: the chat's first lines after 183 s).
  await until(
    () => sharedOf("mp.decisions")?.n === 1,
    300_000,
    "the window has read the spacedock (one decision waiting)",
  );
  await until(
    () => chatFirst().includes(" from conversation"),
    900_000,
    "the chat shows the project's lines",
  );
  breakLedger();
  note("ledger broken: nothing can be written to it now");
  run(["do", `fleet-view.chat-say:${CHAT}`]);
  await until(
    () => inputs().some((x) => x.text === CHAT),
    120_000,
    "the chat line is in the window's backup",
  );
  await until(
    () => traceText().includes("(chat): not delivered"),
    120_000,
    "its send failed (the ledger cannot be written)",
  );
  shot("1-1-chat-not-yet-delivered");
  // A second chat line, sent while the first is still held: several owner messages, each kept on its own.
  run(["do", `fleet-view.chat-say:${CHAT2}`]);
  await until(
    () => inputs().some((x) => x.text === CHAT2),
    120_000,
    "the second chat line is in the window's backup",
  );
  run(["do", `fleet-view.decide:${ID}`]);
  await sleep(6000);
  shot("1-2-decision-dialog");
  run(["do", "fleet-view.form-submit"]);
  await until(
    () => inputs().some((x) => x.kind === "decision"),
    60_000,
    "the decision answer is in the window's backup",
    false,
  );
  await sleep(6000);
  const chatIn = inputs().find((x) => x.text === CHAT);
  const decIn = inputs().find((x) => x.kind === "decision");
  check(
    !receipts(chatIn?.id).includes("delivered"),
    "the chat line is not marked delivered while the ledger cannot be written",
  );
  check(
    !receipts(chatIn?.id).includes("kept") &&
      !receipts(decIn?.id).includes("kept"),
    "neither is marked kept (the ledger copy cannot be written)",
  );
  note(
    `the decision answer: ${receipts(decIn?.id).join(", ") || "no receipt"} (fleetctl answer writes the plan, not the ledger)`,
  );
  run(["do", `fleet-view.go:project:${SLUG}`]);
  await sleep(3000);
  shot("1-3-after-the-decision");
  // A draft: typed, the page switched and back.
  run(["do", `fleet-view.chat-type:${DRAFT}`]);
  await until(
    () => drafts()["chat:team"] === DRAFT,
    60_000,
    "the draft is kept on disk",
  );
  run(["do", "fleet-view.go:dashboard"]);
  await sleep(2500);
  run(["do", `fleet-view.go:project:${SLUG}`]);
  await sleep(3000);
  shot("1-4-draft-after-page-switch");
  note(`backup before the restart: ${JSON.stringify(backupLines())}`);
  await closeWindow();
  note("window closed");

  // ---- 2. The store back: the same home, a new window.
  note("---- 2. the ledger back, the window opened again");
  mendLedger();
  await openWindow("2", false);
  await until(
    () => traceText().split("start: reading").length - 1 >= 2,
    300_000,
    "the new window reads the backup",
  );
  await until(
    () =>
      receipts(chatIn?.id).includes("delivered") &&
      receipts(decIn?.id).includes("delivered"),
    600_000,
    "both are marked delivered after the restart",
  );
  await until(
    () =>
      receipts(chatIn?.id).includes("kept") &&
      receipts(decIn?.id).includes("kept"),
    300_000,
    "both are kept in the ledger and on the second machine",
  );
  await until(
    // The chat saves what it shows after each read (chatsaved.js): once that holds the line, the frame shows it.
    () =>
      Boolean(
        (
          sharedOf("mp.chatLast") as { events?: { text?: string }[] }
        )?.events?.some((e) => e.text === CHAT),
      ),
    900_000,
    "the new window's chat has read the line from the ledger",
  );
  await sleep(3000);
  shot("2-1-chat-delivered");
  shot("2-2-draft-after-restart");
  const evs = ledgerEvents();
  const says = evs.filter(
    (e) => e.kind === "message.say" && e.data?.text === CHAT,
  );
  check(
    says.length === 1,
    `the chat line is in the ledger once (${says.length})`,
  );
  check(
    says[0]?.data?.input === chatIn?.id,
    "the ledger line carries its input id",
  );
  const says2 = evs.filter(
    (e) => e.kind === "message.say" && e.data?.text === CHAT2,
  );
  check(
    says2.length === 1,
    `the second chat line is in the ledger once (${says2.length})`,
  );
  const holds = JSON.parse(fc(["hold", "list", "--json"]).out || "[]") as {
    id: string;
  }[];
  check(!holds.some((h) => h.id === ID), "the decision is answered");
  check(
    evs.filter((e) => e.kind === "owner.input").length === 3,
    "the ledger holds all three inputs as owner.input",
  );
  run(["do", `fleet-view.decide:${ID}`]);
  await sleep(3000);
  shot("2-3-decisions-page");
  const listed = fc(["owner-inputs", "--since", "today", "--dir", backup]);
  note(`$ fleetctl owner-inputs --since today\n${listed.out}`);
  check(
    listed.out.split("\n").filter((l) => /backup ✓ +ledger ✓ +copy ✓/.test(l))
      .length === 3,
    "fleetctl owner-inputs lists all three with all three copies",
  );
  check(drafts()["chat:team"] === DRAFT, "the draft survived the restart");
} catch (e) {
  // A thrown error is a failed proof, never a pass: it is noted and counted before the cleanup runs.
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  try {
    if (kid) await closeWindow();
  } catch (e) {
    note(`close error: ${e}`);
  }
  if (existsSync(ledgerAside)) mendLedger();
  writeFileSync(join(out, "owner-inputs.log"), traceText());
  note(`backup at the end: ${JSON.stringify(backupLines())}`);
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  if (!process.argv.includes("--keep")) {
    // Windows keeps a file locked for a moment after the window and core close: retry, then note what is left.
    for (const d of [appHome, tree]) {
      let ok = false;
      for (let i = 0; i < 10 && !ok; i++) {
        try {
          rmSync(d, { recursive: true, force: true });
          ok = true;
        } catch {
          await sleep(1000);
        }
      }
      if (!ok) note(`left in place (locked): ${d}`);
    }
  } else note(`kept: ${appHome} ${tree}`);
}
process.exit(failed ? 1 : 0);
