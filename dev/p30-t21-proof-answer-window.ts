// Task P30.SS1.SH1.T21 proof: a decision answered in a real, hidden Herdr window on a throwaway home and core is
// stored `by: proof`, wakes nobody and stays out of the owner-input store. The fleet home and the project lie under
// this checkout's ignored `.fleet/`, not in the temporary folder: only the window is a proof's, as on 23 Dec, when
// proof windows answered real projects' decisions as the Fleet Admiral. The owner's window, fleet home, store and
// projects are never touched. A second decision is then answered as his own window does it, with no proof window
// around it: it must stay `by: fleet-admiral` and queue one wake, so the first result is not an empty pass.
//   bun dev/p30-t21-proof-answer-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { answerWakePass } from "../src/answer-wakes.ts";
import { commission } from "../src/commission.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { readPlan } from "../src/plan-store.ts";
import { temporaryFolder } from "../src/proof-source.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "p30-t21-shots");
mkdirSync(out, { recursive: true });
const repoRoot = resolve(import.meta.dir, "..");
const cli = join(repoRoot, "src", "cli.ts");
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;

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

mkdirSync(join(repoRoot, ".fleet"), { recursive: true });
const tree = mkdtempSync(join(repoRoot, ".fleet", "t21-proof-"));
const home = join(tree, "home");
const second = join(tree, "second-machine");
const SD = "T21proof";
const repo = join(tree, SD);
const TASK = "P1.SS1.SH1.T1";
const first = join(home, "owner-inputs", "first.jsonl");
const CHAT = "T21 proof: a chat line from the proof window";
const PROOF = `${TASK}.D1`;
const OWN = `${TASK}.D2`;
mkdirSync(home);
mkdirSync(repo);
// The window's fleetctl runs through the private core, which takes this process's environment.
process.env.FLEET_OWNER_INPUTS_COPY_DIR = second;

// The owner's own side: his fleetctl, with no proof window's home or core around it.
const ownEnv: Record<string, string | undefined> = {
  ...process.env,
  FLEET_HOME: home,
};
for (const name of ["HERDR_APP_HOME", "XDG_STATE_HOME"]) delete ownEnv[name];
const fc = (args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: ownEnv,
  });
  const text = `${r.stdout}${r.stderr}`.trim();
  if (r.status !== 0)
    throw new Error(`fleetctl ${args.slice(0, 2).join(" ")}: ${text}`);
  return text;
};
const ask = (prompt: string) =>
  fc([
    "hold",
    TASK,
    "--prompt",
    prompt,
    "--option",
    "Keep it",
    "--reason",
    "Proves who the answer is by.",
    "--option",
    "Drop it",
    "--reason",
    "Nothing changes.",
    "--recommend",
    "1",
    "--no-suggest",
    "--no-auto",
  ]);
const events = (kind: string) => {
  const f = join(repo, ".fleet", "ledger", "events.jsonl");
  return (existsSync(f) ? readFileSync(f, "utf8") : "")
    .split("\n")
    .filter(Boolean)
    .map(
      (l) => JSON.parse(l) as { kind: string; data?: Record<string, unknown> },
    )
    .filter((e) => e.kind === kind);
};
const answerOf = (id: string) =>
  readPlan(repo)?.items.find((i) => i.id === id)?.hold?.answer;
const wakes = () =>
  answerWakePass(home, [{ name: SD, path: repo }]).map((w) => w.id);

const appHome = mkdtempSync(join(tmpdir(), "fh-t21-"));
const backup = join(appHome, "mods", "fleet-view", ".gen", "owner-inputs");
const backupLines = (): Record<string, unknown>[] =>
  existsSync(backup)
    ? readdirSync(backup)
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) =>
          readFileSync(join(backup, f), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l) as Record<string, unknown>),
        )
    : [];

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
const shared = (k: string) => {
  try {
    return JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[k];
  } catch {
    return undefined;
  }
};
// A window kept off every screen runs a page's timers only while something drives it.
async function until(f: () => boolean, ms: number, what: string, poke = true) {
  const t0 = Date.now();
  let poked = t0;
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error(`${what}: not within ${ms} ms`);
    if (poke && Date.now() - poked > 3000) {
      run(["do", `fleet-view.go:project:local:${SD}`]);
      poked = Date.now();
    }
    await sleep(250);
  }
  check(true, `${what} (${Date.now() - t0} ms)`);
}
const stop = () => {
  try {
    kid?.close();
  } catch (e) {
    note(`close error: ${e}`);
  }
  core?.stop();
  kid = undefined;
  core = undefined;
};
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    stop();
    process.exit(2);
  });

try {
  check(
    !temporaryFolder(tree),
    `the project is not in a temporary folder: ${tree}`,
  );
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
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
  // Nested in this checkout on purpose: no agent ever starts in it, so none loads the wrong contract.
  commission(repo, { fleetHome: home, allowNested: true });
  fc(["task", "add", "--adhoc", "--desc", "T21 proof task"]);
  ask("T21 proof: answered in the proof window");
  wakes(); // from here on answers are told
  // What the owner's home already holds: an input of his not sent yet, and a line an earlier proof window left.
  const line = (id: string, extra = {}) => ({
    v: 1,
    id,
    at: new Date().toISOString(),
    kind: "chat",
    text: `T21 ${id}`,
    act: {
      type: "fleetctl",
      argv: ["say", "all", `T21 ${id}`, "--from", "ty", "--root", repo],
    },
    ...extra,
  });
  mkdirSync(join(home, "owner-inputs"), { recursive: true });
  const firstBefore = [line("his-own"), line("old-proof", { proof: true })]
    .map((x) => `${JSON.stringify(x)}\n`)
    .join("");
  writeFileSync(first, firstBefore);

  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
  };
  const lines: string[] = [];
  const installed = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: join(repoRoot, "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (installed !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({
      "frame.welcomed": "finished",
      "mp.project": `local:${SD}`,
      "mp.chatHidden": false,
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-p30-t21-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  run(["do", `fleet-view.go:project:local:${SD}`]);
  await until(
    () => shared("mp.decisions")?.n === 1,
    300_000,
    "the window has read the project's one open decision",
  );
  run(["do", `fleet-view.decide:${PROOF}`]);
  await sleep(6000);
  shot("1-decision-dialog");
  run(["do", "fleet-view.form-submit"]);
  await until(
    () => answerOf(PROOF) !== undefined,
    120_000,
    "the window's answer is stored",
    false,
  );
  note(`stored: ${JSON.stringify(answerOf(PROOF))}`);
  check(answerOf(PROOF)?.by === "proof", "it is stored by: proof");
  const woken = wakes();
  check(woken.length === 0, `it raises no wake (${JSON.stringify(woken)})`);

  run(["do", `fleet-view.chat-say:${CHAT}`]);
  await until(
    () => events("message.say").some((e) => e.data?.text === CHAT),
    180_000,
    "the window's chat line is sent",
  );
  await until(
    () =>
      ["decision", "chat"].every((kind) => {
        const id = backupLines().find((x) => x.kind === kind)?.id;
        return (
          id !== undefined &&
          backupLines().some((x) => x.receipt === id && x.step === "kept")
        );
      }),
    180_000,
    "the window has asked fleetctl to keep both",
  );
  const says = events("message.say").map((e) => [e.data?.from, e.data?.text]);
  check(
    JSON.stringify(says) === JSON.stringify([["proof", CHAT]]),
    `the chat line is from proof, and the owner's unsent input was not sent by this window (${JSON.stringify(says)})`,
  );
  check(
    readFileSync(first, "utf8") === firstBefore,
    "first.jsonl is as it was: nothing added, nothing removed",
  );
  const ledgerHolds = () => events("owner.input").length > 0;
  check(!ledgerHolds(), "the project's ledger holds no owner input");
  check(
    !existsSync(second) || readdirSync(second).length === 0,
    "the second machine holds no owner input",
  );
  run(["do", "fleet-view.go:decisions"]);
  await sleep(4000);
  shot("2-after-the-answer");

  ask("T21 proof: answered as the owner's own window does");
  fc(["answer", OWN, "--option", "1", "--by", "fleet-admiral"]);
  // The owner's own window on the same home: it reads the proof window's lines too, and only his input counts.
  const ownBackup = join(tree, "own-backup");
  cpSync(backup, ownBackup, { recursive: true });
  const at = ["--dir", ownBackup, "--root", repo];
  const missing = JSON.parse(fc(["owner-inputs", "first", "--missing", ...at]));
  check(
    missing.inputs.length === 1 && missing.inputs[0].id === "his-own",
    "the owner's window is given his own input from first.jsonl, not the proof's",
  );
  fc(["owner-inputs", "keep", ...at]);
  const inLedger = events("owner.input").map((e) => e.data?.id);
  const inCopy = readFileSync(join(second, "copies.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l).id);
  check(
    `${inLedger}` === "his-own" && `${inCopy}` === "his-own",
    `his input alone is kept in the ledger and on the second machine (${inLedger}; ${inCopy})`,
  );
  check(
    answerOf(OWN)?.by === "fleet-admiral",
    "a real owner answer is still by: fleet-admiral",
  );
  const own = wakes();
  check(
    own.length === 1 && own[0] === `answer-${SD}-${OWN}`,
    `and queues one wake (${JSON.stringify(own)})`,
  );
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  stop();
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  if (process.argv.includes("--keep")) note(`kept: ${appHome} ${tree}`);
  else
    for (const d of [appHome, tree])
      rmSync(d, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 1000,
      });
}
process.exit(failed ? 1 : 0);
