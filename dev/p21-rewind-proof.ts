// Real-machine proof of rewind (plan task P21.SS3.SH1.T2, ticket 17).
//
// A private herdr-core (its own session name and state folder, never the default session) and a
// throwaway fleet home, sample repository and bare origin in a temporary folder. It dispatches a
// real Claude Code Commander on its cheapest model and tells it a first code word; the Berth gets a
// commit; then, a moment later, a second code word and a second commit, plus uncommitted work.
//   1. `fleetctl rewind <task> --to <the time just before the second word was sent>`, the way the
//      Chat tab's "Rewind to here" on that message runs it. The agent is asked to quote the last
//      message it was sent before the question: it must give the first word and not the second.
//      The Berth must be unchanged (same commit, same uncommitted work).
//   2. The same with `--berth`: the agent again knows only the first word, the Berth is at the first
//      commit with no changes, and `fleet/backup/<task>-<time>` holds the second commit and the work,
//      on origin too.
// Everything it started is torn down and the core stopped, pass or fail.
//
// Usage (from a source checkout): bun dev/p21-rewind-proof.ts [--model M]
// Prints one line per step and `RESULT PASS` or `RESULT FAIL`; exits 0 only on PASS.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { findShipClass, listAgents } from "../src/adapters.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { scratchDir } from "../src/scratch.ts";
import { selfCommand } from "../src/self-command.ts";
import { claudeProjectFolder } from "../src/teleport-paths.ts";
import {
  type GateCore,
  SAMPLE_PLAN,
  SHIP,
  startCore,
  TASK,
} from "./dev-gate.ts";

// A Claude Code session running this proof passes this on, and the Commander then saves no
// transcript (found in the fork proof's first run).
delete process.env.CLAUDE_CODE_CHILD_SESSION;

const PLATFORM = process.platform as Platform;
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const cls = findShipClass("claude-code");
const model = arg("model") ?? cls.cheapModel;
const started = Date.now();
const stamp = (): string => `+${Math.round((Date.now() - started) / 1000)}s`;
const say = (line: string): void => console.log(`${stamp()} ${line}`);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const n4 = (): number => Math.floor(1000 + Math.random() * 9000);
const first = `lantern${n4()}`;
const second = `harbor${n4()}`;
const TELL1 = `The first code word is ${first}. Reply with only the word noted.`;
const TELL2 = `The second code word is ${second}. Reply with only the word noted.`;
const QUESTION =
  "Quote, word for word, the last message I sent you before this one. Reply with only that quote.";

const root = realpathSync(scratchDir("p21rewind-"));
const fleetHome = join(root, "fleet-home");
const repo = join(root, "dock");
const origin = join(root, "origin.git");
mkdirSync(fleetHome);
mkdirSync(repo);
process.env.FLEET_HOME = fleetHome;

interface Run {
  code: number;
  out: string;
  err: string;
}
let core: GateCore | undefined;
let session: HcSession | undefined;
let client: HcClient | undefined;
const run = (program: string, args: string[], cwd = repo): Run => {
  const r = spawnSync(program, args, {
    cwd,
    env: core?.env ?? process.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 300_000,
  });
  return {
    code: r.status ?? 1,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
  };
};
const fleetctl = (args: string[], cwd = repo): Run => {
  const [p, ...lead] = selfCommand();
  return run(p as string, [...lead, ...args], cwd);
};
const must = (r: Run, what: string): Run => {
  if (r.code !== 0)
    throw new Error(
      `${what} exited ${r.code}: ${(r.err || r.out).split("\n").slice(-3).join(" / ")}`,
    );
  return r;
};
const git = (args: string[], cwd: string): string =>
  must(run("git", args, cwd), `git ${args[0]}`).out;
const connect = async (): Promise<HcClient> => {
  session?.close();
  session = await connectHc({
    env: core?.env as Record<string, string | undefined>,
    timeoutMs: 120_000,
  });
  const c = createHcClient(session);
  await c.hello();
  client = c;
  return c;
};

/** Wait until the agent at `address` is idle with a turn past `afterTurn`; Escape any permission prompt. */
async function waitTurn(
  address: string,
  afterTurn: number,
  ms: number,
): Promise<number> {
  const deadline = Date.now() + ms;
  const seen: string[] = [];
  for (;;) {
    const row = (await listAgents(client as HcClient)).find(
      (x) => x.address === address,
    );
    const state = row?.state ?? "gone";
    if (seen.at(-1) !== state) {
      seen.push(state);
      say(
        `  ${address} is ${state} (status ${row?.status ?? "none"}, turn ${row?.turn ?? 0})`,
      );
    }
    if (state === "idle" && (row?.turn ?? 0) > afterTurn) return row?.turn ?? 0;
    if (state === "blocked") {
      say(`  the agent is blocked (a prompt); pressing esc`);
      await createTerminalOps(client as HcClient).keys(address, ["esc"]);
      await pause(2000);
    }
    if (state === "exited" || state === "error" || state === "gone")
      throw new Error(`the agent went ${seen.join(" -> ")}`);
    if (Date.now() > deadline)
      throw new Error(
        `still ${seen.join(" -> ")} after ${ms / 1000} s (the core says ${JSON.stringify(row)})`,
      );
    await pause(500);
  }
}

/** Wait until the agent at `address` is idle (any turn), as after a quiet resume. */
async function waitIdle(address: string, ms: number): Promise<number> {
  const deadline = Date.now() + ms;
  for (;;) {
    const row = (await listAgents(client as HcClient)).find(
      (x) => x.address === address,
    );
    if (row?.state === "idle") return row.turn ?? 0;
    if (Date.now() > deadline)
      throw new Error(`${address} not idle after ${ms / 1000} s`);
    await pause(500);
  }
}

const tail = (text: string, n: number): string =>
  text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .slice(-n)
    .map((l) => `  | ${l}`)
    .join("\n");

/** Ask the agent the question; its answer must hold the first word and not the second. */
async function askLast(address: string, label: string): Promise<void> {
  const c = await connect();
  const turn = await waitIdle(address, 120_000);
  await createTerminalOps(c).send(address, QUESTION);
  await waitTurn(address, turn, 300_000);
  const screen = await createTerminalOps(c).read(address, 60);
  say(
    `${label}: after the question, the screen ends:\n${tail(screen.text, 10)}`,
  );
  const at = screen.text.lastIndexOf(QUESTION.slice(0, 40));
  if (at < 0) throw new Error("the question is not on the screen");
  const answer = screen.text.slice(at + QUESTION.length).toLowerCase();
  if (!answer.includes(first))
    throw new Error(`${label}: the answer does not hold ${first}`);
  if (answer.includes(second))
    throw new Error(`${label}: the agent still knows ${second}`);
  say(`${label}: the agent quoted ${first} and knows nothing of ${second}`);
}

let ok = false;
const claudeFolders: string[] = [];
say(
  `p21 rewind proof: class ${cls.name}, model ${model}, machine ${hostname()} (${PLATFORM})`,
);
say(`code words ${first} (kept) and ${second} (after the rewind point)`);
try {
  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });
  if (hc === undefined) throw new Error("no hc on PATH");
  core = startCore(hc, fleetHome);
  say(`private core ${core.env.HC_SESSION} started; fleet home ${fleetHome}`);

  git(["init", "-q", "--bare", origin], root);
  git(["init", "-q"], repo);
  git(["config", "user.email", "proof@example.invalid"], repo);
  git(["config", "user.name", "proof"], repo);
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n.remember/\n");
  git(["add", "a.txt", ".gitignore"], repo);
  git(["commit", "-q", "-m", "init"], repo);
  git(["remote", "add", "origin", origin], repo);
  must(fleetctl(["commission", repo]), "fleetctl commission");
  const plan = join(root, "plan.json");
  writeFileSync(plan, JSON.stringify(SAMPLE_PLAN));
  must(fleetctl(["plan", "import", plan]), "fleetctl plan import");
  must(
    fleetctl([
      "task",
      "add",
      "--parent",
      SHIP,
      "--id",
      TASK,
      "--title",
      "Remember code words",
      "--desc",
      "This is a rewind proof. You will be told code words; remember each. Reply with the single word noted. Do not run any command, read any file or change anything, now or later.",
    ]),
    "fleetctl task add",
  );
  say(`sample repository commissioned and task ${TASK} added`);

  const c = await connect();
  const d = await dispatchTask(
    c,
    {
      task: TASK,
      repo,
      kind: "build",
      shipClass: cls,
      model,
      readyTimeoutMs: 180_000,
    },
    { home: undefined },
  );
  const berth = d.berth.path;
  claudeFolders.push(claudeProjectFolder(berth));
  say(`dispatched ${cls.name} at ${d.address} in ${berth}`);
  let turn = await waitTurn(d.address, 0, 120_000);
  await createTerminalOps(c).send(d.address, TELL1);
  turn = await waitTurn(d.address, turn, 120_000);
  writeFileSync(join(berth, "work.txt"), "first\n");
  git(["add", "work.txt"], berth);
  git(["commit", "-q", "-m", "first work"], berth);
  const firstCommit = git(["rev-parse", "HEAD"], berth);
  // Commit times have one-second steps: keep the rewind point clear of both commits.
  await pause(2500);
  const point = new Date().toISOString();
  await pause(2500);
  await createTerminalOps(c).send(d.address, TELL2);
  turn = await waitTurn(d.address, turn, 120_000);
  writeFileSync(join(berth, "work.txt"), "second\n");
  git(["commit", "-q", "-am", "second work"], berth);
  const secondCommit = git(["rev-parse", "HEAD"], berth);
  git(["push", "-q", "origin", `HEAD:fleet/cmd/${TASK}`], berth);
  git(["fetch", "-q", "origin"], berth);
  writeFileSync(join(berth, "work.txt"), "uncommitted\n");
  say(
    `told both words; commits ${firstCommit.slice(0, 12)} (first) and ${secondCommit.slice(0, 12)} (second, pushed), work left uncommitted; rewind point ${point}`,
  );

  // 1. Without --berth.
  const statusBefore = git(["status", "--porcelain"], berth);
  const r1 = JSON.parse(
    must(fleetctl(["rewind", TASK, "--to", point, "--json"]), "fleetctl rewind")
      .out,
  ) as {
    to: string;
    session: string;
    source: string;
    berth: null;
    resumed: { address: string };
  };
  say(
    `fleetctl rewind: to ${r1.to}, session ${r1.session} (from ${r1.source}), agent at ${r1.resumed.address}`,
  );
  await askLast(r1.resumed.address, "rewind");
  if (git(["rev-parse", "HEAD"], berth) !== secondCommit)
    throw new Error("rewind without --berth moved the Berth");
  if (git(["status", "--porcelain"], berth) !== statusBefore)
    throw new Error("rewind without --berth changed the Berth's files");
  if (git(["branch", "--list", "fleet/backup/*"], berth) !== "")
    throw new Error("rewind without --berth made a backup branch");
  say(
    "without --berth the Berth is unchanged (same commit, same uncommitted work)",
  );

  // 2. With --berth.
  const r2 = JSON.parse(
    must(
      fleetctl(["rewind", TASK, "--to", point, "--berth", "--json"]),
      "fleetctl rewind --berth",
    ).out,
  ) as {
    to: string;
    session: string;
    berth: { backup: string; to: string; from: string; pushed: string[] };
    resumed: { address: string };
    warnings: string[];
  };
  say(
    `fleetctl rewind --berth: to ${r2.to}, Berth ${r2.berth.from.slice(0, 12)} -> ${r2.berth.to.slice(0, 12)}, backup ${r2.berth.backup}, pushed ${r2.berth.pushed.join(", ")}, agent at ${r2.resumed.address}`,
  );
  await askLast(r2.resumed.address, "rewind --berth");
  if (git(["rev-parse", "HEAD"], berth) !== firstCommit)
    throw new Error("the Berth is not at the first commit");
  if (git(["status", "--porcelain"], berth) !== "")
    throw new Error("the Berth still has changes after the reset");
  if (git(["rev-parse", `${r2.berth.backup}^`], berth) !== secondCommit)
    throw new Error("the backup branch does not hold the second commit");
  if (git(["show", `${r2.berth.backup}:work.txt`], berth) !== "uncommitted")
    throw new Error("the backup branch does not hold the uncommitted work");
  const remote = git(["ls-remote", "origin"], berth);
  if (!remote.includes(`refs/heads/${r2.berth.backup}`))
    throw new Error("origin has no backup branch");
  if (!remote.includes(`${firstCommit}\trefs/heads/fleet/cmd/${TASK}`))
    throw new Error("origin's Task branch was not moved back");
  say(
    "with --berth the Berth is at the first commit; the backup branch holds the second commit and the work, on origin too",
  );

  const recs = readLedger(ledgerPath(repo)).records.filter(
    (r) => r.kind === "ship.rewind",
  );
  for (const r of recs) say(`ledger: ${JSON.stringify(r.data)}`);
  if (recs.length !== 2) throw new Error("two ship.rewind records expected");
  ok = true;
} catch (e) {
  say(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  if (core !== undefined) {
    const r = fleetctl(["teardown", TASK, "--force"]);
    say(
      `teardown ${TASK} exited ${r.code}: ${(r.out || r.err).split("\n").slice(-1)[0] ?? ""}`,
    );
    session?.close();
    core.stop();
    say("private core stopped");
  }
  for (const folder of claudeFolders)
    rmSync(join(homedir(), ".claude", "projects", folder), {
      recursive: true,
      force: true,
    });
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
      break;
    } catch (e) {
      if (i === 9) say(`could not remove ${root}: ${String(e)}`);
      else await pause(2000);
    }
  }
  say(`RESULT ${ok ? "PASS" : "FAIL"}`);
}
process.exit(ok ? 0 : 1);
