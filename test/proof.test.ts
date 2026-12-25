// Task P29.SS2.SH1.T1: "I don't know" and proof on done. A build Task's `report done` needs the proof
// `fleetctl proof run` wrote; `task accept` runs the proof's commands again and rejects the Task when one
// now ends otherwise; `report unknown` holds a question with three fixed options.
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
import { inboxHistory } from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  type PlanItem,
  requirePlan,
} from "../src/plan-store.ts";
import {
  type Proof,
  proofFile,
  runShellCommand,
  tryItCommands,
} from "../src/proof.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { ReportError, report } from "../src/report.ts";
import { statusIsTerminalVerb } from "../src/wake.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";
import { commitBerthWork } from "./berth-work.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-proof-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const TRY = "Build it. Try it: (1) Run `bun check.js`: it says ok. (2) Look.";
let n = 0;
/** A repository with build Task T1, its berth, and a committed `check.js` that says ok. */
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
  writeFileSync(join(berth, "check.js"), 'console.log("all ok");\n');
  git(berth, "add", "check.js");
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

async function accept(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "seen", "working"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: {},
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
    expect(r.out).toContain("ran `bun check.js`: exit 0");
    expect(r.out).toContain("not run step 2");
    const p = JSON.parse(readFileSync(join(s.berth, FILE), "utf8")) as Proof;
    expect(p.task).toBe("T1");
    expect(p.commands).toEqual([
      { step: 1, command: "bun check.js", exit: 0, output: "all ok" },
    ]);
    const d = await done(s.berth, FILE);
    expect(d.ready).toBe("T1");
    expect(reports(s.repo)[0]?.data?.proof).toEqual({
      file: FILE,
      commands: 1,
      nonzero: 0,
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

  test("steps with no command: proof run says to name one, and --command does", async () => {
    const s = await sample("Try it: open the page and look.");
    const none = await proof(["run"], s.berth);
    expect(none.code).toBe(1);
    expect(none.err).toContain("--command");
    expect(existsSync(join(s.berth, FILE))).toBe(false);
    const named = await proof(["run", "--command", "bun check.js"], s.berth);
    expect(named.code).toBe(0);
    const own = await proof(
      ["run", "--command", "fleetctl task accept T1 ok"],
      s.berth,
    );
    expect(own.code).toBe(1);
  });

  test("a try-it command left out for --command stays on the proof as not run", async () => {
    const s = await sample();
    const r = await proof(["run", "--command", "git status"], s.berth);
    expect(r.out).toContain("not run `bun check.js`");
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
    writeFileSync(
      join(berth, "check.js"),
      'console.log("it broke"); process.exit(2);\n',
    );

  test("proof check passes while the code works and fails with both outputs once it is broken", async () => {
    const s = await proved();
    expect((await proof(["check", "T1"], s.repo)).code).toBe(0);
    breakIt(s.berth);
    const r = await proof(["check", "T1"], s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("all ok");
    expect(r.err).toContain("it broke");
    expect(r.err).toContain("exit 2");
    expect(status(s.repo)).toBe("review"); // check alone rejects nothing
  });

  test("task accept accepts a proof that still holds", async () => {
    const s = await proved();
    const r = await accept(s.repo);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("`bun check.js`: exit 0");
    expect(findItem(requirePlan(s.repo), "T1").accepted?.words).toBe(
      "seen working",
    );
  });

  test("task accept refuses a proof that fails now, and rejects the Task with both outputs", async () => {
    const s = await proved();
    breakIt(s.berth);
    const r = await accept(s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("all ok");
    expect(r.err).toContain("it broke");
    expect(r.err).toContain("rejected T1");
    const t = findItem(requirePlan(s.repo), "T1");
    expect(t.status).toBe("doing");
    expect(t.accepted).toBeUndefined();
    expect(inboxHistory(s.repo, "T1").at(-1)?.line).toContain("bun check.js");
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

  test("a Task with no proof on record, or no isolated copy here, is accepted, and the second is said", async () => {
    const old = await sample();
    expect((await accept(old.repo)).code).toBe(0);
    const s = await proved();
    git(s.repo, "worktree", "remove", "--force", s.berth);
    const r = await accept(s.repo);
    expect(r.code).toBe(0);
    expect(r.err).toContain("not run again");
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
    expect(r.record.data).toMatchObject({ state: "unknown", status: "open" });
    expect(alertFromRecord("s", r.record)?.kind).toBe("decision");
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
