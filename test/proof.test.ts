// Task P29.SS2.SH1.T1: "I don't know" and proof on done. A build Task's `report done` needs the proof
// `fleetctl proof run` wrote; every accept needs it to hold in a second run, and asks the First Mate when it does
// not; `report unknown` holds a question with three fixed options.
// The same command on macOS and Windows: bun test test/proof.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertFromRecord } from "../src/alerts.ts";
import { getBerth } from "../src/berth.ts";
import { renderBrief, UNKNOWN_LINE } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  type PlanItem,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import {
  isTestCommand,
  type Proof,
  proofEnv,
  proofFile,
  runShellCommand,
  tryItCommands,
  whyNotRun,
} from "../src/proof.ts";
import { acceptProof, runProofCommand } from "../src/proof-cli.ts";
import { ReportError, report, shownState } from "../src/report.ts";
import { settleReviews } from "../src/review-close.ts";
import { readStatus } from "../src/status.ts";
import { statusIsTerminalVerb } from "../src/wake.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";
import { commitBerthWork } from "./berth-work.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-proof-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

const CHECK = "cat check.txt && grep -qw ok check.txt";
const TRY = `Build it. Try it: (1) Run \`${CHECK}\`: it says ok. (2) Look.`;
let n = 0;
/** A repository with build Task T1, its berth, and a committed `check.txt` that says ok. */
async function sample(desc = TRY) {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, {
    level: "task",
    id: "T1",
    parent: "S1",
    title: "T",
    desc,
  });
  const berth = getBerth(repo, "T1").berth.path;
  writeFileSync(join(berth, "check.txt"), "all ok\n");
  git(berth, "add", "check.txt");
  commitBerthWork(berth);
  return { repo, berth };
}

async function proof(args: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProofCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function accept(cwd: string, ...flags: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "seen", "working", ...flags], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    // As the First Mate runs it, from an agent's terminal; the owner's own hand is test/proof-gate.test.ts.
    env: flags.includes("--owner-override") ? {} : { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const opts = (cwd: string) => ({
  cwd,
  mirrorDir: null,
  push: false,
  transcripts: null,
  heredocScan: null,
  pane: null,
  fleetHome: join(base, "home"),
});
const done = (cwd: string, file?: string) =>
  report(
    {
      state: "done",
      line: "finished",
      ...(file === undefined ? {} : { proof: file }),
    },
    opts(cwd),
  );
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ReportError) return e.message;
    throw e;
  }
  throw new Error("not refused");
}
const reports = (repo: string) =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === "ship.report");
const status = (repo: string) => findItem(requirePlan(repo), "T1").status;
const FILE = ".fleet/proof/T1.json";

describe("the try-it commands of a description", () => {
  test("commands in backticks run; file names, labels and unknown placeholders are said, not run", () => {
    const r = tryItCommands(
      'Adds `git gone` and the try-it steps. Try it: (1) Run `git status <task>`: fine. (2) Open `a.txt` and press `Go on`. (3) Run `git show <commit>`. (4) Run `fleetctl report done "x"`. Ticket: `git log`',
      "T9",
    );
    expect(r.commands).toEqual([{ step: 1, command: "git status T9" }]);
    expect(r.notRun.map((x) => x.command)).toEqual([
      "a.txt",
      "Go on",
      "git show <commit>",
      'fleetctl report done "x"',
    ]);
  });

  test("numbered lines under a heading, and a step in prose only", () => {
    const r = tryItCommands(
      "What.\n\n## Try it\n\n1. Run `git status`.\n2. Look at the page.\n\n## Notes\n\nRun `git log`.",
      "T9",
    );
    expect(r.commands).toEqual([{ step: 1, command: "git status" }]);
    expect(r.notRun).toEqual([{ step: 2, why: "it names no command" }]);
  });

  test("a description with no try-it steps has none", () => {
    expect(tryItCommands("Run `git status`.", "T9").commands).toEqual([]);
  });
});

describe("what a proof runs", () => {
  test("only commands that read or test; one that changes something is listed as not run", () => {
    for (const c of [
      "bun test test/a.test.ts",
      "bun run check",
      "bun run lint && git status --short",
      "! grep -rq TODO src",
      "git log --oneline | head -3 2>&1",
      "test -f a.txt",
      "bunx tsc --noEmit",
      "echo 'a > b; rm -rf x'",
    ])
      expect([c, whyNotRun(c)]).toEqual([c, undefined]);
    for (const c of [
      "hq",
      "fleetctl dispatch T2",
      "fleetctl decommission .",
      "git push origin main",
      "git -C .. push",
      "rm -rf dist",
      "mkdir out",
      "ls && rm -rf dist",
      "ls; git push",
      "cat a > b",
      "echo $(rm -rf x)",
      'echo "`rm -rf x`"',
      "ls & rm x",
      "bun run deploy",
      "bun run test:deploy",
      "bun src/cli.ts dispatch T2",
      "bunx eslint --fix .",
      "find . -delete",
      "git diff --output=x",
      "FLEET_HOME=/x bun test",
    ])
      expect([c, whyNotRun(c) === undefined]).toEqual([c, false]);
  });

  test("a named command must be able to fail", () => {
    expect(isTestCommand("true")).toBe(false);
    expect(isTestCommand("git --version")).toBe(false);
    expect(isTestCommand("cat a && grep -q ok a")).toBe(true);
    expect(isTestCommand("! git cat-file -e HEAD:gone.txt")).toBe(true);
  });

  test("a command with a secret is not run, and is not kept", () => {
    const secret = `password=${"hunter2".repeat(3)}`;
    const r = tryItCommands(`Try it: \`grep ${secret} a.txt\``, "T9");
    expect(r.commands).toEqual([]);
    expect(r.notRun[0]?.why).toContain("secret");
    expect(JSON.stringify(r.notRun)).not.toContain("hunter2");
  });

  test("its environment is a clean one, with a fleet home of its own", () => {
    process.env.PROOF_TEST_TOKEN = "t0p";
    try {
      const env = proofEnv("T1", base, join(base, "copy"));
      expect(JSON.stringify(env)).not.toContain("t0p");
      expect(env.HC_SESSION).toBeUndefined();
      expect(env.FLEET_HOME).toBe(join(base, "copy", ".fleet", "home"));
      expect(env.FLEET_COMMANDER_TASK).toBe("T1");
    } finally {
      delete process.env.PROOF_TEST_TOKEN;
    }
  });
});

describe("running a command", () => {
  test("keeps the end of a long output and the exit code, quotes intact", async () => {
    const r = await runShellCommand(
      `bun -e "console.log('x'.repeat(9000)); console.log('the end'); process.exit(3)"`,
      { cwd: base },
    );
    expect(r.exit).toBe(3);
    expect(r.output.endsWith("the end")).toBe(true);
    expect(r.output.length).toBeLessThan(5000);
  });

  test("a command past its time is ended and says so", async () => {
    const r = await runShellCommand(`bun -e "setTimeout(() => {}, 60000)"`, {
      cwd: base,
      timeoutMs: 1500,
    });
    expect(r.exit).toBe(124);
    expect(r.output).toContain("ended after");
  });
});

describe("report done on a build Task", () => {
  test("is refused without proof, names proof run and records no report", async () => {
    const s = await sample();
    expect(await refusal(done(s.berth))).toContain("fleetctl proof run");
    expect(reports(s.repo)).toEqual([]);
    expect(status(s.repo)).not.toBe("review");
  });

  test("proof run writes the proof, and done with it is taken", async () => {
    const s = await sample();
    const r = await proof(["run"], s.berth);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`ran \`${CHECK}\`: exit 0`);
    expect(r.out).toContain("not run step 2");
    const p = JSON.parse(readFileSync(join(s.berth, FILE), "utf8")) as Proof;
    expect(p.task).toBe("T1");
    expect(p.commands).toEqual([
      {
        step: 1,
        command: CHECK,
        exit: 0,
        output: "all ok",
        main: 1,
        counts: true,
        shows: "work",
      },
    ]);
    expect(git(s.berth, "status", "--porcelain")).not.toContain("copy-");
    expect(git(s.repo, "worktree", "list")).not.toContain("copy-");
    const d = await done(s.berth, FILE);
    expect(d.ready).toBe("T1");
    expect(reports(s.repo)[0]?.data?.proof).toMatchObject({
      file: FILE,
      commands: 1,
      commit: git(s.berth, "rev-parse", "HEAD").trim(),
    });
  });

  test("a missing, broken or other Task's proof is refused", async () => {
    const s = await sample();
    expect(await refusal(done(s.berth, FILE))).toContain("fleetctl proof run");
    mkdirSync(join(s.berth, ".fleet", "proof"), { recursive: true });
    writeFileSync(join(s.berth, FILE), "{}");
    expect(await refusal(done(s.berth, FILE))).toContain("fleetctl proof run");
    await proof(["run"], s.berth);
    const p = JSON.parse(readFileSync(join(s.berth, FILE), "utf8"));
    writeFileSync(join(s.berth, FILE), JSON.stringify({ ...p, task: "T2" }));
    expect(await refusal(done(s.berth, FILE))).toContain("T2");
    expect(
      await refusal(
        report({ state: "working", line: "x", proof: FILE }, opts(s.berth)),
      ),
    ).toContain("done");
  });

  test("a scout Task reports done without proof", async () => {
    const s = await sample();
    await appendEvent(
      s.repo,
      { kind: "ship.dispatch", data: { task: "T1", kind: "scout" } },
      { mirrorDir: null },
    );
    expect((await done(s.berth)).ready).toBe("T1");
  });

  test("a catch-up worker on an accepted Task reports done without it", async () => {
    const s = await sample();
    await acceptItem(s.repo, "T1", "good");
    await done(s.berth);
    expect(reports(s.repo)).toHaveLength(1);
  });

  test("steps with no command: proof run says to name one that tests the work", async () => {
    const s = await sample("Try it: open the page and look.");
    const none = await proof(["run"], s.berth);
    expect(none.code).toBe(1);
    expect(none.err).toContain("--command");
    for (const c of ["true", "git status", "fleetctl task accept T1 ok"])
      expect((await proof(["run", "--command", c], s.berth)).code).toBe(1);
    expect(existsSync(join(s.berth, FILE))).toBe(false);
    writeFileSync(
      join(s.berth, "check.test.ts"),
      `import { expect, test } from "bun:test";\nimport { existsSync } from "node:fs";\ntest("t", () => expect(existsSync(import.meta.dir + "/check.txt")).toBe(true));\n`,
    );
    git(s.berth, "add", "check.test.ts");
    git(s.berth, "commit", "-qm", "a test of it");
    const named = ["run", "--command", "bun test ./check.test.ts"];
    expect((await proof(named, s.berth)).code).toBe(0);
    expect((await done(s.berth, FILE)).ready).toBe("T1");
  });

  test("a named command is run beside the try-it commands, never instead of them", async () => {
    const s = await sample();
    const r = await proof(["run", "--command", "test -f README.md"], s.berth);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`ran \`${CHECK}\``);
    expect(r.out).toContain("ran `test -f README.md`");
  });

  test("a proof that fails, was written by hand, or was changed after proof run is refused", async () => {
    const s = await sample();
    writeFileSync(join(s.berth, "check.txt"), "broken\n");
    git(s.berth, "commit", "-qam", "break");
    expect((await proof(["run"], s.berth)).code).toBe(1);
    expect(await refusal(done(s.berth, FILE))).toContain("exit 1");
    const p = JSON.parse(readFileSync(join(s.berth, FILE), "utf8")) as Proof;
    for (const c of p.commands) c.exit = 0;
    writeFileSync(join(s.berth, FILE), JSON.stringify(p));
    expect(await refusal(done(s.berth, FILE))).toContain("not the one");
    expect(reports(s.repo)).toEqual([]);
  });

  test("a proof of an older commit, or with changes not committed, is refused", async () => {
    const s = await sample();
    writeFileSync(join(s.berth, "more.txt"), "x\n");
    expect((await proof(["run"], s.berth)).err).toContain("commit your");
    rmSync(join(s.berth, "more.txt"));
    await proof(["run"], s.berth);
    writeFileSync(join(s.berth, "more.txt"), "x\n");
    expect(await refusal(done(s.berth, FILE))).toContain("not committed");
    git(s.berth, "add", "more.txt");
    git(s.berth, "commit", "-qm", "more");
    expect(await refusal(done(s.berth, FILE))).toContain("is of commit");
  });

  test("a try-it step added after the proof is not covered by it", async () => {
    const s = await sample();
    await proof(["run"], s.berth);
    await setItem(s.repo, "T1", {
      desc: `Try it: (1) \`${CHECK}\`. (2) \`test -f README.md\`.`,
    });
    expect(await refusal(done(s.berth, FILE))).toContain("leaves out step 2");
  });
});

describe("the proof is run again", () => {
  async function proved() {
    const s = await sample();
    await proof(["run"], s.berth);
    await done(s.berth, FILE);
    return s;
  }
  const breakIt = (berth: string) =>
    writeFileSync(join(berth, "check.txt"), "it broke\n");

  test("proof check passes while the code works and fails with both outputs once it is broken", async () => {
    const s = await proved();
    expect((await proof(["check", "T1"], s.repo)).code).toBe(0);
    breakIt(s.berth);
    const r = await proof(["check", "T1"], s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("all ok");
    expect(r.err).toContain("it broke");
    expect(r.err).toContain("exit 1");
    expect(status(s.repo)).toBe("review");
  });

  test("task accept accepts a proof that still holds", async () => {
    const s = await proved();
    const r = await accept(s.repo);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`\`${CHECK}\`: exit 0`);
    expect(findItem(requirePlan(s.repo), "T1").accepted?.words).toBe(
      "seen working",
    );
  });

  test("task accept refuses a proof that fails now, shows both outputs and asks; it rejects nothing", async () => {
    const s = await proved();
    breakIt(s.berth);
    git(s.berth, "commit", "-qam", "break");
    const r = await accept(s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("all ok");
    expect(r.err).toContain("it broke");
    expect(r.err).toContain("fleetctl task reject T1");
    expect(r.err).toContain("--proof-override");
    const t = findItem(requirePlan(s.repo), "T1");
    expect(t.status).toBe("review");
    expect(t.accepted).toBeUndefined();
  });

  test("a reason passes it, and the reason is in the ledger", async () => {
    const s = await proved();
    breakIt(s.berth);
    expect((await accept(s.repo, "--proof-override", " ")).code).toBe(1);
    const r = await accept(s.repo, "--proof-override", "the step is outdated");
    expect(r.code).toBe(0);
    expect(findItem(requirePlan(s.repo), "T1").accepted).toBeDefined();
    const kept = readLedger(ledgerPath(s.repo)).records.find(
      (x) => x.kind === "task.proof_passed_over",
    );
    expect(kept?.data?.why).toContain("the step is outdated");
  });

  test("the owner's own override passes it too", async () => {
    const s = await proved();
    breakIt(s.berth);
    expect((await accept(s.repo, "--owner-override", "go")).code).toBe(0);
  });

  test("the file swapped after the done report is refused without running it", async () => {
    const s = await proved();
    await proof(["run", "--command", "test -f README.md"], s.berth);
    const r = await accept(s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not the one it was reported done with");
    expect(r.out).not.toContain("ran `");
  });

  test("an automatic accept waits until the same proof has held in a second run", async () => {
    const s = await proved();
    const io = { out: () => {}, err: () => {}, run: false };
    const first = await acceptProof(s.repo, "T1", io);
    expect(first.ok).toBe(false);
    const was = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    const settled = await settleReviews(s.repo).finally(() => {
      if (was !== undefined) process.env.FLEETCTL_NO_AUTO_APPROVE = was;
    });
    expect(settled.accepted).toEqual([]);
    expect(settled.waiting.map((w) => w.task)).toEqual(["T1"]);
    expect((await proof(["check", "T1"], s.repo)).code).toBe(0);
    expect((await acceptProof(s.repo, "T1", io)).ok).toBe(true);
    git(s.berth, "commit", "-q", "--allow-empty", "-m", "later");
    expect((await acceptProof(s.repo, "T1", io)).ok).toBe(false);
  });

  test("an agent's own task accept runs nothing and rejects nothing", async () => {
    const s = await proved();
    breakIt(s.berth);
    const r = await accept(s.berth);
    expect(r.code).toBe(1);
    expect(r.err).not.toContain("it broke");
    expect(status(s.repo)).toBe("review");
  });

  test("a proof that is gone from the isolated copy refuses the accept and rejects nothing", async () => {
    const s = await proved();
    rmSync(join(s.berth, FILE));
    const r = await accept(s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("fleetctl proof run");
    expect(status(s.repo)).toBe("review");
  });
});

describe("report unknown", () => {
  test("holds a question with the three fixed options, open until answered", async () => {
    const s = await sample();
    const r = await report(
      { state: "unknown", line: "why the page is slow", key: "slow" },
      opts(s.berth),
    );
    expect(r.held).toHaveLength(1);
    const hold = findItem(requirePlan(s.repo), r.held?.[0] as string).hold;
    expect(hold?.state).toBe("open");
    expect(hold?.prompt).toBe("why the page is slow");
    const o = hold?.options as { text: string; recommended: boolean }[];
    expect(o).toHaveLength(3);
    expect(o[0]?.text).toStartWith("look further with ");
    expect(o[1]?.text).toBe("stop here");
    expect(o[2]).toMatchObject({
      text: "ask the level above",
      recommended: true,
    });
    // Stored as an open question, which a machine on an older version counts too, and shown as unknown.
    expect(r.record.data).toMatchObject({
      state: "needs-decision",
      unknown: true,
      status: "open",
    });
    expect(shownState(r.record.data)).toBe("unknown");
    const task = (dock: ReturnType<typeof readStatus>) =>
      dock.inFlight.find((t) => t.id === "T1");
    await setItem(s.repo, "T1", { status: "doing" });
    expect(task(readStatus(s.repo))?.open[0]?.state).toBe("unknown");
    // Message 0008: the First Mate is woken, the owner gets no alert (test/report-unknown.test.ts).
    expect(alertFromRecord("s", r.record)).toBeUndefined();
    expect(statusIsTerminalVerb("unknown: why")).toBe(true);
  });

  test("a named step is in the first option, and recommended", async () => {
    const s = await sample();
    const r = await report(
      { state: "unknown", line: "why", key: "w", step: "a CPU profile" },
      opts(s.berth),
    );
    const o = r.record.data?.options as {
      text: string;
      recommended: boolean;
    }[];
    expect(o[0]).toMatchObject({
      text: "look further with a CPU profile",
      recommended: true,
    });
    expect(o.filter((x) => x.recommended)).toHaveLength(1);
    const closed = await report(
      { state: "resolved", line: "found it", key: "w" },
      opts(s.berth),
    );
    expect(closed.closed).toEqual(r.held as string[]);
  });
});

test("every brief carries the I don't know line; only a build brief asks for proof", async () => {
  expect(UNKNOWN_LINE).toBe(
    "If you cannot establish something, say so with `fleetctl report unknown`; a guess reported as fact is a failure.",
  );
  const s = await sample();
  const plan = requirePlan(s.repo);
  const charter = parseCharter("schema_version = 1\n");
  const item = findItem(plan, "T1");
  const of = (kind: "build" | "scout", more: Partial<PlanItem> = {}) =>
    renderBrief({ kind, plan, charter, item: { ...item, ...more } });
  const others = [
    of("scout"),
    of("build", { kind: "rea" }),
    of("build", { kind: "rea", findings: "docs/f/findings-x.md" }),
    of("build", { title: "Grill, spec and tickets: x" }),
  ];
  for (const b of [of("build"), ...others]) expect(b).toContain(UNKNOWN_LINE);
  expect(of("build")).toContain(`--proof ${FILE}`);
  for (const b of others) expect(b).not.toContain("--proof");
});

test("the proof file is the Task's own", () => {
  expect(proofFile("P1.SS1.SH1.T1")).toBe(".fleet/proof/P1.SS1.SH1.T1.json");
});

test("a prepared Task is judged by the steps it was prepared with, not by its description's", () => {
  const desc = "Build it. Try it: (1) Run `git status`.";
  const names = (by: Parameters<typeof tryItCommands>[0]) =>
    tryItCommands(by, "T1").commands.map((c) => [c.step, c.command]);
  expect(names({ desc })).toEqual([[1, "git status"]]);
  const prepared = {
    try: ["Look at it.", "Run `git diff --stat`, Spec: none"],
  };
  expect(names({ desc, prepared })).toEqual([[2, "git diff --stat"]]);
  expect(tryItCommands({ desc, prepared }, "T1").notRun).toEqual([
    { step: 1, why: "it names no command" },
  ]);
});
