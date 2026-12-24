// Task P30.SS1.SH1.T24 proof: the real Herdr window with this checkout's FleetView and fleetctl, on a Herdr home, a
// fleet home, a herdr-core and a spacedock of its own (nothing of the owner's is read or written).
//   1. The backup cannot be written (a file stands where its folder goes). Decision 1 is answered with own words: the
//      whole answer must be in `<fleet home>/owner-inputs/first.jsonl`, and the answer must land.
//   2. The file is taken away: the same window writes the answer into its backup by itself.
//   3. Decisions 2, 3 and 4 are answered in a row: all four are in the ledger, once each.
//   bun dev/t24-first-write-window.ts <out folder>
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { startCore } from "./dev-gate.ts";
import {
  openProofWindow,
  type ProofWindow,
  showWindowFlag,
} from "./proof-window.ts";

const out = resolve(process.argv[2] ?? "t24-shots");
mkdirSync(out, { recursive: true });
const hc = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
}) as string;
const app = findHerdrApp({ includeDefault: true }) as string;
const repoRoot = resolve(import.meta.dir, "..");
const t0 = Date.now();
const log: string[] = [];
const note = (s: string) => {
  const l = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`;
  log.push(l);
  console.log(l);
};
let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failed++;
  note(`${ok ? "PASS" : "FAIL"} ${what}`);
};

const tree = mkdtempSync(join(tmpdir(), "fc-t24-"));
const home = join(tree, "home");
const second = join(tree, "second-machine");
const repo = join(tree, "T24proof");
const appHome = join(tree, "herdr");
const gen = join(appHome, "mods", "fleet-view", ".gen");
const backup = join(gen, "owner-inputs");
const first = join(home, "owner-inputs", "first.jsonl");
const TASK = "P1.SS1.SH1.T1";
const IDS = [1, 2, 3, 4].map((n) => `${TASK}.D${n}`);
const WORDS = IDS.map(
  (id) => `T24 proof words for ${id}: kept whole, to the last word.`,
);
process.env.FLEET_OWNER_INPUTS_COPY_DIR = second;
const baseEnv = {
  ...process.env,
  FLEET_HOME: home,
  FLEET_OWNER_INPUTS_COPY_DIR: second,
};
const fc = (args: string[]) => {
  const r = spawnSync(
    process.execPath,
    [join(repoRoot, "src", "cli.ts"), ...args],
    { cwd: repo, encoding: "utf8", env: baseEnv },
  );
  return `${r.stdout}${r.stderr}`.trim();
};
type Row = Record<string, unknown>;
const jsonl = (f: string): Row[] =>
  existsSync(f)
    ? readFileSync(f, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Row)
    : [];
const backedUp = () =>
  existsSync(backup) && statSync(backup).isDirectory()
    ? readdirSync(backup)
        .filter((f) => f.endsWith(".jsonl"))
        .flatMap((f) => jsonl(join(backup, f)))
    : [];
const ledger = (kind: string) =>
  jsonl(join(repo, ".fleet", "ledger", "events.jsonl")).filter(
    (e) => e.kind === kind,
  );
const traceText = () => {
  const f = join(gen, "owner-inputs.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};

let kid: ProofWindow | undefined;
let core: ReturnType<typeof startCore> | undefined;
let env: Record<string, string | undefined> = {};
const run = (a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
// `poke`: a window kept off every screen reads only while something drives it, so its page is shown again every 3 s.
async function until(
  f: () => boolean,
  ms: number,
  what: string,
  poke?: string,
) {
  const from = Date.now();
  let poked = from;
  while (!f()) {
    if (poke && Date.now() - poked > 3000) {
      run(["do", poke]);
      poked = Date.now();
    }
    // The first step that fails ends the run: every later one builds on it.
    if (Date.now() - from > ms) throw new Error(`${what}: not within ${ms} ms`);
    await sleep(200);
  }
  check(true, `${what} (${Date.now() - from} ms)`);
}
async function stop() {
  try {
    kid?.close();
  } catch {}
  await sleep(1000);
  core?.stop();
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void stop().then(() => process.exit(2)));

try {
  mkdirSync(join(home, "live-store"), { recursive: true });
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  spawnSync(
    "git",
    "-c user.name=proof -c user.email=proof@example.invalid commit -q --allow-empty -m init".split(
      " ",
    ),
    { cwd: repo },
  );
  note(fc(["commission", "."]).split("\n").pop() as string);
  fc(["task", "add", "--adhoc", "--desc", "T24 proof task"]);
  for (const id of IDS)
    note(
      fc(
        `hold|${TASK}|--prompt|T24 proof question ${id}|--option|Keep it|--reason|Kept.|--option|Drop it|--reason|Dropped.|--recommend|1|--no-suggest|--no-auto`.split(
          "|",
        ),
      )
        .split("\n")
        .pop() as string,
    );

  core = startCore(hc, home);
  env = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
    FLEET_HOME: home,
    FLEET_OWNER_INPUTS_COPY_DIR: second,
  };
  mkdirSync(appHome, { recursive: true });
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
      "mp.project": "local:T24proof",
      layout: "fleet-view",
    }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1900, 1100] }),
  );
  mkdirSync(gen, { recursive: true });
  // The own words of each answer, as a draft typed earlier: the dialog opens holding them.
  writeFileSync(
    join(gen, "drafts.json"),
    JSON.stringify(
      Object.fromEntries(
        IDS.map((id, i) => [`form:decision:${id}:text`, WORDS[i]]),
      ),
    ),
  );
  writeFileSync(backup, "a file where the backup's folder goes");
  kid = openProofWindow({
    app,
    env,
    appHome,
    name: `fc-proof-t24-${process.pid}`,
    show: showWindowFlag(),
  });
  for (let i = 0; run(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  run(["do", "layout.switch", "--name", "fleet-view"]);
  run(["do", "fleet-view.go:decisions"]);
  await until(
    () => {
      try {
        return (
          JSON.parse(readFileSync(join(appHome, "shared.json"), "utf8"))[
            "mp.decisions"
          ]?.n === 4
        );
      } catch {
        return false;
      }
    },
    180_000,
    "the window shows four decisions waiting",
    "fleet-view.go:decisions",
  );

  const inFirst = (i: number) =>
    jsonl(first).find((x) => x.where === IDS[i] && !x.receipt);
  const submit = async (i: number) => {
    run(["do", `fleet-view.decide:${IDS[i]}`]);
    await sleep(2500);
    run(["shot", join(out, `dialog-${i + 1}.png`)]);
    run(["do", "fleet-view.form-submit"]);
    await until(
      () => inFirst(i) !== undefined,
      30_000,
      `answer ${i + 1} is in first.jsonl`,
    );
    const x = inFirst(i);
    check(
      x?.choice === "Keep it" && x?.words === WORDS[i],
      `answer ${i + 1} is whole there: where, choice and words`,
    );
  };
  const delivered = (i: number) =>
    jsonl(first)
      .concat(backedUp())
      .some((r) => r.receipt === inFirst(i)?.id && r.step === "delivered");

  note("---- 1. the backup cannot be written");
  await submit(0);
  await until(
    () =>
      traceText().includes(
        `${inFirst(0)?.id} (decision): the backup could not be written`,
      ),
    30_000,
    "the backup step failed for it",
  );
  await until(() => delivered(0), 60_000, "answer 1 landed all the same");
  run(["shot", join(out, "after-1.png")]);

  note("---- 2. the backup can be written again");
  rmSync(backup);
  await until(
    () => backedUp().some((x) => x.id === inFirst(0)?.id),
    60_000,
    "the window wrote answer 1 into its backup by itself",
  );

  note("---- 3. three more answers in a row");
  await submit(1);
  await submit(2);
  await submit(3);
  await until(
    () => delivered(1) && delivered(2) && delivered(3),
    60_000,
    "answers 2, 3 and 4 landed",
  );
  await until(
    () => ledger("owner.input").length >= 4,
    60_000,
    "the ledger holds the four answers",
  );
  await sleep(3000);
  const rows = ledger("owner.input").map((e) => e.data as Row);
  check(
    rows.length === 4 &&
      IDS.every((id, i) =>
        rows.some((r) => r.where === id && r.words === WORDS[i]),
      ),
    `each is in the ledger once, whole (${rows.length} records)`,
  );
  const open = JSON.parse(fc(["hold", "list", "--json"]) || "[]") as Row[];
  check(open.length === 0, `no decision is left open (${open.length})`);
  run(["shot", join(out, "after-4.png")]);
  const listed = fc(
    `owner-inputs --since today --dir ${backup} --root ${repo}`.split(" "),
  );
  note(listed);
  check(
    (listed.match(/backup ✓ +ledger ✓ +copy ✓ +delivered/g) ?? []).length === 4,
    "fleetctl owner-inputs lists all four, every copy made and delivered",
  );
} catch (e) {
  failed++;
  note(`ERROR ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
} finally {
  await stop();
  note(`first.jsonl:\n${existsSync(first) ? readFileSync(first, "utf8") : ""}`);
  note(`trace:\n${traceText()}`);
  note(failed ? `${failed} check(s) FAILED` : "all checks passed");
  writeFileSync(join(out, "checks.txt"), `${log.join("\n")}\n`);
  try {
    rmSync(tree, { recursive: true, force: true });
  } catch {
    note(`left in place: ${tree}`);
  }
}
process.exit(failed ? 1 : 0);
